"""Capture a NovaOps RAG seed baseline without changing production code."""

import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import ProxyHandler, Request, build_opener

from score import compare_runs, run_settings, score_run


SEEDS_PATH = Path(__file__).with_name("seeds.json")
CORPUS_PATH = "/api/kb/documents/corpus-fingerprint"
OPENER = build_opener(ProxyHandler({}))


def verify_labels(source, cases, path):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != source["sha256"]:
        raise ValueError("知识原文的 SHA-256 与冻结题集不一致。")

    ids = {case["id"] for case in cases}
    if len(cases) != 10 or len(ids) != 10:
        raise ValueError("题集必须包含 10 个独立的用例。")
    if sum(case["expectedRefusal"] for case in cases) != 2:
        raise ValueError("题集必须包含 2 个拒答案例。")
    lines = raw.decode("utf-8-sig").splitlines()
    for case in cases:
        if case["expectedRefusal"] == bool(case["expectedCitations"]):
            raise ValueError(f'{case["id"]} 的拒答标注与证据标注不一致。')
        for citation in case["expectedCitations"]:
            start, end = citation["lines"]
            if citation["anchor"] not in "\n".join(lines[start - 1:end]):
                raise ValueError(f'{case["id"]} 的标注原文与指定行号不符。')


def open_request(base_url, path, token, body=None):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers.update({
            "Accept": "text/event-stream",
            "Content-Type": "application/json; charset=utf-8",
        })
    request = Request(base_url + path, data=data, headers=headers)
    if token:
        request.add_unredirected_header("Authorization", "Bearer " + token)
    timeout = 130 if body is not None or path.startswith(CORPUS_PATH + "?") else 6
    return OPENER.open(request, timeout=timeout)


def get_data(base_url, path, token):
    with open_request(base_url, path, token) as response:
        envelope = json.load(response)
    if envelope.get("code") != 0:
        raise ValueError(f'{path} 返回业务状态 {envelope.get("code")}')
    return envelope["data"]


def sse_events(response):
    event = "message"
    data = []
    for raw_line in response:
        line = raw_line.decode("utf-8").rstrip("\r\n")
        if not line:
            if data:
                yield event, json.loads("\n".join(data))
            event = "message"
            data.clear()
        elif line.startswith("event:"):
            event = line[6:].lstrip(" ")
        elif line.startswith("data:"):
            data.append(line[5:].lstrip(" "))


def chat(base_url, token, content, conversation_id=None):
    body = {"content": content}
    if conversation_id is not None:
        body["conversationId"] = conversation_id

    reply = {"conversationId": conversation_id, "answer": "", "citations": [], "done": False}
    with open_request(base_url, "/api/agent/chat", token, body) as response:
        if response.headers.get_content_type() != "text/event-stream":
            raise ValueError("问答接口未返回 SSE。")
        for event, payload in sse_events(response):
            reply["conversationId"] = payload.get("conversationId", reply["conversationId"])
            if event == "delta":
                reply["answer"] += payload.get("content", "")
            elif event in {"route", "meta", "error"}:
                reply[event] = payload
            elif event == "citation":
                reply["citations"] = payload["citations"]
            elif event == "done":
                reply["done"] = True
                break
    return reply


def matches_anchor(candidates, document_id, chunk_ids, anchor):
    for candidate in candidates:
        if candidate["documentId"] != document_id or candidate["chunkId"] not in chunk_ids:
            continue
        if normalize(anchor) in normalize(candidate.get("content", "")):
            return True
    return False


def normalize(text):
    return " ".join(text.split())


def chunk_layout_sha256(indexed):
    # 分块 API 按 chunk_index 排序。只保留原始正文和边界，迁库后生成的 ID 不影响对照。
    layout = json.dumps([chunk["content"] for chunk in indexed], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(layout.encode("utf-8")).hexdigest()


def chunk_binding_sha256(indexed):
    pairs = [
        hashlib.sha256((chunk["id"] + "\0" + chunk["content"]).encode("utf-8")).hexdigest()
        for chunk in indexed
    ]
    return hashlib.sha256("".join(sorted(pairs)).encode("ascii")).hexdigest()


def collect_audit(base_url, token, reply):
    conversation_id = quote(reply["conversationId"], safe="")
    detail = get_data(base_url, "/api/agent/conversations/" + conversation_id, token)
    for message in reversed(detail["messages"]):
        if message["role"] == "assistant" and message["content"] == reply["answer"]:
            return json.loads(message.get("executionJson") or "null")
    return None


def evaluate_case(base_url, token, document_id, indexed, case):
    conversation_id = None
    for prompt in case.get("warmup", []):
        warmup = chat(base_url, token, prompt, conversation_id)
        if not warmup["done"] or not warmup["conversationId"]:
            return {"id": case["id"], "status": "unavailable", "error": "预热轮失败", "warmup": warmup}
        conversation_id = warmup["conversationId"]

    reply = chat(base_url, token, case["question"], conversation_id)
    audit = None
    audit_error = None
    if reply["done"] and reply["conversationId"]:
        try:
            audit = collect_audit(base_url, token, reply)
        except (OSError, ValueError) as error:
            audit_error = str(error)
    checks = []
    for citation in case["expectedCitations"]:
        anchor = citation["anchor"]
        chunk_ids = {chunk["id"] for chunk in indexed if normalize(anchor) in normalize(chunk["content"])}
        checks.append({
            "anchor": anchor,
            "expectedChunkIds": sorted(chunk_ids),
            "indexed": bool(chunk_ids),
            "retrieved": None if audit is None else any(
                chunk["documentId"] == document_id and chunk["chunkId"] in chunk_ids
                for chunk in audit.get("retrievedChunks", [])
            ),
            "validated": None if audit is None else any(
                chunk["documentId"] == document_id and chunk["chunkId"] in chunk_ids
                for chunk in audit.get("validatedChunks", [])
            ),
            "cited": matches_anchor(reply["citations"], document_id, chunk_ids, anchor),
        })

    reply["citations"] = [
        {field: citation[field] for field in ("documentId", "documentName", "chunkId")}
        for citation in reply["citations"]
    ]
    return {
        "id": case["id"],
        "expectedRefusal": case["expectedRefusal"],
        "expectedRoute": case["expectedRoute"],
        "checks": checks,
        "reply": reply,
        "audit": audit,
        "auditError": audit_error,
    }


def baseline(base_url, token, seeds, document_id=None):
    document = seeds["source"]
    cases = seeds["cases"]
    document_id = document["documentId"] if document_id is None else document_id.strip()
    report = {"baseUrl": base_url, "sourceSha256": document["sha256"], "documentId": document_id}
    try:
        if not token:
            raise ValueError("缺少具有问答权限的管理员令牌 NOVAOPS_RAG_TOKEN。")
        if not document_id:
            raise ValueError("文档 ID 不能为空。")
        health = get_data(base_url, "/api/kb/documents/health", token)
        if not health.get("qdrantAvailable"):
            raise ValueError("知识库健康检查显示 Qdrant 不可用。")
        document_path = f"/api/kb/documents/{quote(document_id, safe='')}"
        indexed_document = get_data(base_url, document_path, token)
        if indexed_document.get("id") != document_id or indexed_document.get("status") != "READY":
            raise ValueError("当前知识库的源文档尚未就绪。")
        content_hash = indexed_document.get("contentHash")
        indexed_hash = content_hash.strip().lower() if isinstance(content_hash, str) else None
        report["indexedSourceSha256"] = indexed_hash or None
        if not indexed_hash:
            raise ValueError("线上源文档缺少可核验的 SHA-256，请重新索引原文。")
        if indexed_hash != document["sha256"]:
            raise ValueError("线上源文档的 SHA-256 与冻结题集不一致。")
        indexed = get_data(base_url, f"{document_path}/chunks", token)
        if not indexed:
            raise ValueError("当前知识库未返回冻结题集源文档的可用分块。")
        report["indexedChunkLayoutSha256"] = chunk_layout_sha256(indexed)
        report["indexedSourcePointCount"] = len(indexed)
        report["indexedSourceChunkBindingSha256"] = chunk_binding_sha256(indexed)
    except (OSError, ValueError) as error:
        report.update({
            "status": "blocked",
            "reason": str(error),
            "cases": [{"id": case["id"], "status": "not_run"} for case in cases],
        })
        report["ragSettingsVerification"] = run_settings(report)
        return report

    corpus = report["retrievalCorpus"] = {}
    corpus_path = CORPUS_PATH + "?" + urlencode({"documentId": document_id})
    try:
        corpus["before"] = get_data(base_url, corpus_path, token)
    except (OSError, ValueError) as error:
        corpus["beforeError"] = str(error)

    results = []
    for case in cases:
        try:
            results.append(evaluate_case(base_url, token, document_id, indexed, case))
        except (OSError, ValueError) as error:
            results.append({"id": case["id"], "status": "unavailable", "error": str(error)})
    if "before" in corpus:
        try:
            corpus["after"] = get_data(base_url, corpus_path, token)
        except (OSError, ValueError) as error:
            corpus["afterError"] = str(error)
    report.update({"status": "needs_review", "cases": results})
    report["ragSettingsVerification"] = run_settings(report)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8090", help="NovaOps Java 后端地址")
    parser.add_argument("--document-id", help="采样实例已入库的原文 ID，默认使用题集原始 ID")
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--check-labels", type=Path, metavar="SOURCE", help="核对冻结题集与原文件")
    operation.add_argument("--score", type=Path, metavar="REPORT", help="对已保存报告离线计分")
    operation.add_argument("--compare", type=Path, nargs=2, metavar=("BASELINE", "VARIANT"),
                           help="按冻结题集逐题比较两份原始报告")
    parser.add_argument("--reviews", type=Path, metavar="JSON", help="人工判定文件，用例 ID 对应 correct 或 incorrect")
    parser.add_argument("--output", type=Path, help="将基线报告保存为 UTF-8 JSON")
    args = parser.parse_args()
    if args.document_id is not None and (args.check_labels or args.score or args.compare):
        parser.error("--document-id 仅用于在线采样。")
    seed_bytes = SEEDS_PATH.read_bytes()
    seeds = json.loads(seed_bytes.decode("utf-8"))
    if args.check_labels:
        verify_labels(seeds["source"], seeds["cases"], args.check_labels)
        print("Verified {} labels against source SHA-256 and original lines.".format(len(seeds["cases"])))
        return 0

    seed_hash = hashlib.sha256(seed_bytes).hexdigest()
    try:
        if args.compare:
            if args.reviews:
                parser.error("人工复核请分别用 --score 和 --reviews 对两份报告计分。")
            baseline_report, variant_report = [json.loads(path.read_text(encoding="utf-8-sig")) for path in args.compare]
            report = compare_runs(seeds, baseline_report, variant_report, seed_hash)
        else:
            if args.score:
                report = json.loads(args.score.read_text(encoding="utf-8-sig"))
                if report.get("seedSha256", seed_hash) != seed_hash:
                    parser.error("报告的题集 SHA-256 与当前冻结题集不一致。")
                report["ragSettingsVerification"] = run_settings(report)
            else:
                report = baseline(args.base_url.rstrip("/"), os.environ.get("NOVAOPS_RAG_TOKEN"), seeds, args.document_id)
                report["seedSha256"] = seed_hash
            reviews = json.loads(args.reviews.read_text(encoding="utf-8-sig")) if args.reviews else None
            report["summary"] = score_run(seeds, report, reviews)
    except ValueError as error:
        parser.error(str(error))
    output = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(output, encoding="utf-8")
    else:
        print(output, end="")
    return int(not args.score and not args.compare and report["status"] == "blocked")


if __name__ == "__main__":
    raise SystemExit(main())
