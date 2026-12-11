"""Score observed RAG traces against the frozen evidence and refusal labels."""

from collections import Counter
from math import isfinite
from re import fullmatch
from statistics import median


UPSTREAM_FAILURES = {
    "vector_store_unavailable",
    "retrieval_validator_unavailable",
    "answer_or_grounding_model_failure",
    "grounding_validator_empty",
}


def observe_case(label, sample, review):
    outcome = {
        "id": label["id"],
        "expectedRefusal": label["expectedRefusal"],
        "runStatus": "not_run",
        "stage": "not_run",
        "routeCorrect": None,
        "refusalSignal": None,
        "reviewCorrect": None,
        "fallbackAttempted": None,
        "fallbackFoundCandidates": None,
        "responseLatencyMs": None,
        "anchors": [],
    }
    if not sample or sample.get("status") == "not_run":
        return outcome

    reply = sample.get("reply", {})
    route = reply.get("route", {})
    meta = reply.get("meta", {})
    audit = sample.get("audit")
    status = meta.get("validationStatus")
    reason = meta.get("validationReason")
    matched_route = None
    if reply.get("done") and route.get("route") and route.get("reasonCode") != "router_unavailable":
        matched_route = route["route"] == label["expectedRoute"]

    completed = (
        reply.get("done") is True
        and matched_route is not None
        and status is not None
        and status != "SERVICE_UNAVAILABLE"
        and reason not in UPSTREAM_FAILURES
    )
    outcome.update({
        "runStatus": "completed" if completed else "unavailable",
        "routeCorrect": matched_route,
        "validationStatus": status,
        "validationReason": reason,
    })

    if completed and type(meta.get("elapsedMs")) is int and meta["elapsedMs"] >= 0:
        outcome["responseLatencyMs"] = meta["elapsedMs"]
    if matched_route is True:
        trace = (audit or {}).get("retrievalTrace", {})
        outcome["fallbackAttempted"] = trace.get("originalQueryFallbackAttempted")
        if outcome["fallbackAttempted"] is True and reason == "vector_store_unavailable":
            outcome.update(runStatus="fallback_failed", stage="fallback_failed")
            return outcome
        if (
            outcome["fallbackAttempted"] is True
            and isinstance(audit.get("retrievedChunks"), list)
            and reason != "vector_store_unavailable"
        ):
            outcome["fallbackFoundCandidates"] = bool(audit["retrievedChunks"])
        checked = {check["anchor"]: check for check in sample.get("checks", [])}
        for citation in label["expectedCitations"]:
            check = checked.get(citation["anchor"], {})
            indexed = check.get("indexed")
            retrieved = None
            if (
                indexed is True
                and audit
                and audit.get("retrievalExecuted") is True
                and isinstance(audit.get("retrievedChunks"), list)
                and reason != "vector_store_unavailable"
            ):
                retrieved = check.get("retrieved")
            retained = None
            if retrieved is True and isinstance(audit.get("validatedChunks"), list):
                if reason != "retrieval_validator_unavailable":
                    retained = check.get("validated")
            outcome["anchors"].append({
                "anchor": citation["anchor"],
                "indexed": indexed,
                "recalled": retrieved,
                "retainedAfterRerank": retained,
                "cited": check.get("cited") if indexed is True and completed else None,
            })
        if completed and label["expectedRefusal"]:
            outcome["refusalSignal"] = (
                status in {"NO_EVIDENCE", "FAILED"}
                and bool(reply.get("answer", "").strip())
                and not reply.get("citations")
            )

    if completed and review is not None:
        outcome["reviewCorrect"] = review == "correct"
    outcome["stage"] = first_stage(outcome, completed)
    return outcome


def first_stage(outcome, completed):
    if not completed:
        return "unavailable"
    if not outcome["routeCorrect"]:
        return "route_mismatch"
    if outcome["expectedRefusal"]:
        return "review_refusal"
    anchors = outcome["anchors"]
    if any(anchor["indexed"] is False for anchor in anchors):
        return "index_evidence_missing"
    if any(anchor["indexed"] is None for anchor in anchors):
        return "index_unobservable"
    if any(anchor["recalled"] is False for anchor in anchors):
        return "recall_miss"
    if any(anchor["retainedAfterRerank"] is False for anchor in anchors):
        return "rerank_loss"
    if any(anchor["retainedAfterRerank"] is None for anchor in anchors):
        return "audit_unavailable"
    if outcome["validationStatus"] != "PASSED" or any(anchor["cited"] is False for anchor in anchors):
        return "answer_or_citation"
    return "review_answer"


def rate(values):
    observed = [value for value in values if isinstance(value, bool)]
    successes = sum(observed)
    return {
        "numerator": successes,
        "denominator": len(observed),
        "rate": successes / len(observed) if observed else None,
    }


def score_run(seeds, report, reviews=None):
    if report.get("sourceSha256") != seeds["source"]["sha256"]:
        raise ValueError("报告的知识原文 SHA-256 与冻结题集不一致。")

    labels = {case["id"]: case for case in seeds["cases"]}
    samples = {}
    for sample in report["cases"]:
        case_id = sample["id"]
        if case_id not in labels or case_id in samples:
            raise ValueError(f"报告用例无效或重复：{case_id}")
        samples[case_id] = sample

    reviews = {} if reviews is None else reviews
    if not isinstance(reviews, dict):
        raise ValueError("人工复核结果必须是用例 ID 到正确性判定的对象。")
    for case_id, review in reviews.items():
        if case_id not in labels or review not in ("correct", "incorrect"):
            raise ValueError(f"人工复核项无效：{case_id}")

    cases = [observe_case(label, samples.get(case_id), reviews.get(case_id)) for case_id, label in labels.items()]
    anchors = [anchor for case in cases for anchor in case["anchors"]]
    latency = [case["responseLatencyMs"] for case in cases if case["responseLatencyMs"] is not None]
    stages = Counter(case["stage"] for case in cases)
    runs = Counter(case["runStatus"] for case in cases)
    return {
        "totalCases": len(cases),
        "runStatusCounts": {status: runs[status] for status in ("completed", "fallback_failed", "unavailable", "not_run")},
        "stageCounts": dict(sorted(stages.items())),
        "responseLatencyMs": {
            "samples": len(latency),
            "median": median(latency) if latency else None,
            "max": max(latency) if latency else None,
        },
        "metrics": {
            "routeAccuracy": rate(case["routeCorrect"] for case in cases),
            "indexAnchorCoverage": rate(anchor["indexed"] for anchor in anchors),
            "recallAnchorRate": rate(anchor["recalled"] for anchor in anchors),
            "rerankAnchorRetention": rate(anchor["retainedAfterRerank"] for anchor in anchors),
            "citationAnchorCoverage": rate(anchor["cited"] for anchor in anchors),
            "refusalSignalRate": rate(case["refusalSignal"] for case in cases),
            "fallbackAttemptRate": rate(case["fallbackAttempted"] for case in cases),
            "fallbackCandidateHitRate": rate(case["fallbackFoundCandidates"] for case in cases),
            "reviewedAnswerAccuracy": rate(case["reviewCorrect"] for case in cases if not case["expectedRefusal"]),
            "reviewedRefusalAccuracy": rate(case["reviewCorrect"] for case in cases if case["expectedRefusal"]),
        },
        "cases": cases,
    }

def paired_boolean(baseline, variant):
    if not isinstance(baseline, bool) or not isinstance(variant, bool):
        transition = "unknown"
    elif baseline == variant:
        transition = "unchanged"
    else:
        transition = "gained" if variant else "lost"
    return {"baseline": baseline, "variant": variant, "transition": transition}


def case_settings(sample):
    audit = sample.get("audit")
    settings = audit.get("ragSettings") if isinstance(audit, dict) else None
    if not isinstance(settings, dict) or type(settings.get("version")) is not int or settings["version"] != 2:
        return None
    build = settings.get("backendBuildSha256")
    if not isinstance(build, str) or not fullmatch(r"[0-9a-f]{64}", build):
        return None
    retrieval = settings.get("retrieval")
    if not isinstance(retrieval, dict) or type(retrieval.get("originalQueryFallbackEnabled")) is not bool:
        return None
    for field in ("minScore", "validationMinScore"):
        value = retrieval.get(field)
        if type(value) not in (int, float) or not isfinite(value) or not 0 <= value <= 1:
            return None
    for value in (retrieval.get("defaultTopK"), settings.get("chunkTokens"),
                  settings.get("modelMaxAttempts"), settings.get("sseTimeoutMs")):
        if type(value) is not int or value < 1:
            return None
    for name in ("chat", "embedding"):
        model = settings.get(name)
        if not isinstance(model, dict):
            return None
        for field in ("model", "providerOrigin"):
            if not isinstance(model.get(field), str) or not model[field].strip():
                return None
        endpoint = model.get("providerEndpointSha256")
        if not isinstance(endpoint, str) or not fullmatch(r"[0-9a-f]{64}", endpoint):
            return None
    collection = settings.get("qdrantCollection")
    if not isinstance(collection, str) or not collection.strip():
        return None
    return settings


def run_settings(report):
    samples = report["cases"]
    verified = [(sample["id"], settings) for sample in samples if (settings := case_settings(sample)) is not None]
    if not verified:
        return {"status": "unvalidated", "verifiedCaseIds": [], "settings": None}
    common = verified[0][1]
    if any(settings != common for _, settings in verified):
        return {"status": "inconsistent", "verifiedCaseIds": [], "settings": None}
    return {
        "status": "verified" if len(verified) == len(samples) else "partial",
        "verifiedCaseIds": [case_id for case_id, _ in verified],
        "settings": common,
    }


def comparison_settings(baseline, variant):
    summaries = [run_settings(report) for report in (baseline, variant)]
    config_without_flag = []
    for name, expected_flag, summary in zip(("baseline", "variant"), (False, True), summaries):
        if summary["status"] == "inconsistent":
            raise ValueError(f"{name} 报告同次采样中的后端配置不一致。")
        config = summary["settings"]
        if config is None:
            raise ValueError(f"{name} 报告缺少可核验的后端审计配置，无法做 A/B 对照。")
        retrieval = config["retrieval"]
        if retrieval["originalQueryFallbackEnabled"] is not expected_flag:
            raise ValueError(f"{name} 报告的实际原问回查开关应为 {str(expected_flag).lower()}。")
        config_without_flag.append({
            **config, "retrieval": {key: value for key, value in retrieval.items()
                                    if key != "originalQueryFallbackEnabled"},
        })
    if config_without_flag[0] != config_without_flag[1]:
        changed = sorted(key for key in config_without_flag[0].keys() | config_without_flag[1].keys()
                         if config_without_flag[0].get(key) != config_without_flag[1].get(key))
        raise ValueError("两份报告的后端审计配置除回查开关外还存在差异：" + "、".join(changed))
    return summaries


def verified_corpus(report, config, run_name):
    snapshots = report.get("retrievalCorpus")
    before = snapshots.get("before") if isinstance(snapshots, dict) else None
    after = snapshots.get("after") if isinstance(snapshots, dict) else None
    for snapshot in (before, after):
        if (
            not isinstance(snapshot, dict)
            or type(snapshot.get("version")) is not int
            or snapshot["version"] != 3
            or snapshot.get("collection") != config["settings"]["qdrantCollection"]
            or type(snapshot.get("pointCount")) is not int
            or snapshot["pointCount"] < 1
            or not isinstance(snapshot.get("sha256"), str)
            or not fullmatch(r"[0-9a-f]{64}", snapshot["sha256"])
        ):
            raise ValueError(f"{run_name} 报告缺少采样前后可核验的 Qdrant 完整语料指纹。")
        selected_count = report.get("indexedSourcePointCount")
        binding = report.get("indexedSourceChunkBindingSha256")
        if (type(selected_count) is not int or selected_count < 1
                or type(snapshot.get("selectedPointCount")) is not int
                or snapshot["selectedPointCount"] != selected_count
                or not isinstance(binding, str) or not fullmatch(r"[0-9a-f]{64}", binding)
                or snapshot.get("selectedChunkBindingSha256") != binding):
            raise ValueError(f"{run_name} 报告的源文档 SQL 分块与 Qdrant 分块 ID 或正文不一致。")
        config_hash = snapshot.get("searchConfigSha256")
        if not isinstance(config_hash, str) or not fullmatch(r"[0-9a-f]{64}", config_hash):
            raise ValueError(f"{run_name} 报告缺少采样前后可核验的 Qdrant 集合检索配置指纹。")
    if before["searchConfigSha256"] != after["searchConfigSha256"]:
        raise ValueError(f"{run_name} 报告的 Qdrant 集合检索配置在采样期间发生变化。")
    if before != after:
        raise ValueError(f"{run_name} 报告的 Qdrant 完整语料在采样期间发生变化。")
    return {field: before[field] for field in ("version", "collection", "pointCount", "sha256", "searchConfigSha256")}


def fallback_activation(sample):
    trace = (sample.get("audit") or {}).get("retrievalTrace") or {}
    return trace.get("originalQueryFallbackAttempted")


def initial_retrieval_inputs(sample):
    audit = sample.get("audit") or {}
    trace = audit.get("retrievalTrace")
    if audit.get("route") != "RAG" or audit.get("retrievalExecuted") is not True or not isinstance(trace, dict):
        return None
    query, top_k = trace.get("initialQuery"), trace.get("effectiveTopK")
    document_filter = audit.get("documentFilter")
    if (not isinstance(query, str) or not query.strip() or not isinstance(document_filter, str)
            or type(top_k) is not int or top_k < 1):
        return None
    return {"initialQuery": query, "documentFilter": document_filter, "effectiveTopK": top_k}


def compare_runs(seeds, baseline, variant, seed_hash):
    for report in (baseline, variant):
        if report.get("seedSha256") != seed_hash:
            raise ValueError("两份原始报告都必须来自同一冻结题集并包含相同的题集 SHA-256。")
        if report.get("indexedSourceSha256") != seeds["source"]["sha256"]:
            raise ValueError("报告缺少线上知识原文 SHA-256 或与冻结题集不一致。")
    layout = baseline.get("indexedChunkLayoutSha256")
    if (not isinstance(layout, str) or not fullmatch(r"[0-9a-f]{64}", layout)
            or layout != variant.get("indexedChunkLayoutSha256")):
        raise ValueError("两份报告必须包含一致的有序分块 SHA-256。")

    baseline_cases = score_run(seeds, baseline)["cases"]
    variant_cases = score_run(seeds, variant)["cases"]
    baseline_config, variant_config = comparison_settings(baseline, variant)
    baseline_corpus = verified_corpus(baseline, baseline_config, "baseline")
    variant_corpus = verified_corpus(variant, variant_config, "variant")
    if baseline_corpus["searchConfigSha256"] != variant_corpus["searchConfigSha256"]:
        raise ValueError("两次采样的 Qdrant 集合检索配置指纹不一致。")
    if baseline_corpus != variant_corpus:
        raise ValueError("两次采样的 Qdrant 完整语料指纹不一致。")
    baseline_verified = set(baseline_config["verifiedCaseIds"])
    variant_verified = set(variant_config["verifiedCaseIds"])
    baseline_samples = {sample["id"]: sample for sample in baseline["cases"]}
    variant_samples = {sample["id"]: sample for sample in variant["cases"]}
    evidence_fields = ("recalled", "retainedAfterRerank", "cited")
    evidence_transitions = {field: Counter() for field in evidence_fields}
    refusal_transitions = Counter()
    latency_deltas = []
    pair_status_counts = Counter()
    fallback_status_counts = Counter()
    cases = []
    for label, before, after in zip(seeds["cases"], baseline_cases, variant_cases):
        case_id = label["id"]
        baseline_inputs = initial_retrieval_inputs(baseline_samples.get(case_id, {}))
        variant_inputs = initial_retrieval_inputs(variant_samples.get(case_id, {}))
        if after["runStatus"] == "fallback_failed":
            pair_status = "fallback_failed"
        elif before["runStatus"] != "completed" or after["runStatus"] != "completed":
            pair_status = "case_unavailable"
        elif case_id not in baseline_verified or case_id not in variant_verified:
            pair_status = "settings_unverified"
        elif baseline_inputs is None or variant_inputs is None:
            pair_status = "retrieval_inputs_unverified"
        elif baseline_inputs != variant_inputs:
            pair_status = "retrieval_inputs_mismatch"
        else:
            pair_status = "paired"
        pair_status_counts[pair_status] += 1
        baseline_sample = baseline_samples.get(case_id, {})
        baseline_attempted = fallback_activation(baseline_sample)
        variant_attempted = fallback_activation(variant_samples.get(case_id, {}))
        baseline_candidates = (baseline_sample.get("audit") or {}).get("retrievedChunks")
        if pair_status == "fallback_failed":
            fallback_status = "fallback_failed"
        elif pair_status != "paired" or baseline_attempted is not False or type(variant_attempted) is not bool:
            fallback_status = "unverified"
        elif not variant_attempted:
            fallback_status = "not_activated"
        elif not isinstance(baseline_candidates, list):
            fallback_status = "unverified"
        elif baseline_candidates:
            fallback_status = "initial_candidates_mismatch"
        else:
            fallback_status = "activated"
        fallback_status_counts[fallback_status] += 1
        baseline_observed = before if pair_status == "paired" else {}
        variant_observed = after if pair_status == "paired" else {}
        baseline_anchors = {anchor["anchor"]: anchor for anchor in baseline_observed.get("anchors", [])}
        variant_anchors = {anchor["anchor"]: anchor for anchor in variant_observed.get("anchors", [])}
        paired_anchors = []
        for citation in label["expectedCitations"]:
            anchor = citation["anchor"]
            pair = {"anchor": anchor}
            for field in evidence_fields:
                pair[field] = paired_boolean(
                    baseline_anchors.get(anchor, {}).get(field),
                    variant_anchors.get(anchor, {}).get(field),
                )
                if fallback_status == "activated":
                    evidence_transitions[field][pair[field]["transition"]] += 1
            paired_anchors.append(pair)

        refusal = None
        if label["expectedRefusal"]:
            refusal = paired_boolean(
                baseline_observed.get("refusalSignal"), variant_observed.get("refusalSignal")
            )
            if fallback_status == "activated":
                refusal_transitions[refusal["transition"]] += 1

        latency = None
        baseline_ms = baseline_observed.get("responseLatencyMs")
        variant_ms = variant_observed.get("responseLatencyMs")
        if baseline_ms is not None and variant_ms is not None:
            latency = {"baseline": baseline_ms, "variant": variant_ms, "delta": variant_ms - baseline_ms}
            if fallback_status == "activated":
                latency_deltas.append(latency["delta"])

        cases.append({
            "id": case_id,
            "pairStatus": pair_status,
            "fallbackPairStatus": fallback_status,
            "baselineSettingsVerified": case_id in baseline_verified,
            "variantSettingsVerified": case_id in variant_verified,
            "baselineRetrievalInputs": baseline_inputs,
            "variantRetrievalInputs": variant_inputs,
            "baselineEffectiveTopK": (baseline_inputs or {}).get("effectiveTopK"),
            "variantEffectiveTopK": (variant_inputs or {}).get("effectiveTopK"),
            "baselineRunStatus": before["runStatus"],
            "variantRunStatus": after["runStatus"],
            "baselineStage": before["stage"],
            "variantStage": after["stage"],
            "anchors": paired_anchors,
            "refusalSignal": refusal,
            "responseLatencyMs": latency,
        })

    return {
        "seedSha256": seed_hash,
        "sourceSha256": seeds["source"]["sha256"],
        "indexedSourceSha256": {
            "baseline": baseline.get("indexedSourceSha256"), "variant": variant.get("indexedSourceSha256"),
        },
        "indexedChunkLayoutSha256": layout,
        "retrievalCorpusFingerprint": baseline_corpus,
        "pairStatusCounts": dict(sorted(pair_status_counts.items())),
        "fallbackPairStatusCounts": dict(sorted(fallback_status_counts.items())),
        "ragSettingsVerification": {"baseline": baseline_config, "variant": variant_config},
        "anchorTransitions": {field: dict(sorted(counts.items())) for field, counts in evidence_transitions.items()},
        "refusalSignalTransitions": dict(sorted(refusal_transitions.items())),
        "pairedLatencyDeltaMs": {
            "samples": len(latency_deltas),
            "median": median(latency_deltas) if latency_deltas else None,
        },
        "cases": cases,
    }
