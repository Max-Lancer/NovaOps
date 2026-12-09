import io
import json
import unittest
from copy import deepcopy
from email.message import Message
from unittest.mock import patch

import run
from score import compare_runs, score_run


class RagEvaluationTest(unittest.TestCase):
    def setUp(self):
        self.seeds = json.loads((run.SEEDS_PATH.parent / "smoke/seeds.json").read_text(encoding="utf-8"))
        self.document_id = self.seeds["source"]["documentId"]
        self.indexed_hash = self.seeds["source"]["sha256"]
        self.labels_by_question = {case["question"]: case for case in self.seeds["cases"]}
        self.index = [
            {"id": f"{case['id']}-{number}", "content": citation["anchor"]}
            for case in self.seeds["cases"]
            for number, citation in enumerate(case["expectedCitations"])
        ]
        self.latest_reply = {}
        self.warmup_id = None
        self.fallback_enabled = True
        self.corpus = {
            "version": 3, "collection": "novaops_kb",
            "pointCount": len(self.index) + 1, "sha256": "c" * 64, "searchConfigSha256": "e" * 64,
            "selectedPointCount": len(self.index), "selectedChunkBindingSha256": run.chunk_binding_sha256(self.index),
        }

    def test_smoke_source_matches_its_own_labels(self):
        run.verify_labels(self.seeds["source"], self.seeds["cases"], run.SEEDS_PATH.parent / "smoke/source.txt")

    def test_second_retrieval_failure_excluded_from_quality(self):
        baseline, variant, seed_hash = self.comparable_runs()
        case = variant["cases"][0]
        case["reply"]["meta"].update(validationStatus="SERVICE_UNAVAILABLE", validationReason="vector_store_unavailable")
        summary = score_run(self.seeds, variant)
        self.assertEqual({"completed": 7, "fallback_failed": 1, "unavailable": 2, "not_run": 0}, summary["runStatusCounts"])
        self.assertEqual(0, summary["metrics"]["fallbackCandidateHitRate"]["denominator"])
        compared = compare_runs(self.seeds, baseline, variant, seed_hash)
        self.assertEqual(1, compared["fallbackPairStatusCounts"]["fallback_failed"])
        self.assertEqual(0, compared["pairedLatencyDeltaMs"]["samples"])

    def test_trace_measurements_have_distinct_denominators(self):
        with patch.object(run, "open_request", side_effect=self.open_fixture):
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)

        self.assertEqual(self.indexed_hash, report["indexedSourceSha256"])
        self.assertEqual({"before": self.corpus, "after": self.corpus}, report["retrievalCorpus"])
        self.assertEqual("partial", report["ragSettingsVerification"]["status"])
        self.assertTrue(report["ragSettingsVerification"]["settings"]["retrieval"]["originalQueryFallbackEnabled"])
        summary = score_run(
            self.seeds, report, {"R01": "correct", "R07": "incorrect", "R09": "correct", "R10": "incorrect"}
        )
        self.assertEqual({"completed": 8, "fallback_failed": 0, "unavailable": 2, "not_run": 0}, summary["runStatusCounts"])
        metrics = summary["metrics"]
        self.assert_rate(metrics["routeAccuracy"], 10, 10)
        self.assert_rate(metrics["recallAnchorRate"], 6, 8)
        self.assert_rate(metrics["rerankAnchorRetention"], 4, 5)
        self.assert_rate(metrics["citationAnchorCoverage"], 5, 9)
        self.assert_rate(metrics["refusalSignalRate"], 1, 1)
        self.assert_rate(metrics["reviewedAnswerAccuracy"], 1, 2)
        self.assert_rate(metrics["reviewedRefusalAccuracy"], 1, 1)
        self.assert_rate(metrics["fallbackAttemptRate"], 1, 9)
        self.assert_rate(metrics["fallbackCandidateHitRate"], 1, 1)
        self.assertEqual({"samples": 8, "median": 50.0, "max": 50}, summary["responseLatencyMs"])

        stages = {case["id"]: case["stage"] for case in summary["cases"]}
        self.assertEqual("unavailable", stages["R02"])
        self.assertEqual("recall_miss", stages["R03"])
        self.assertEqual("rerank_loss", stages["R04"])
        self.assertEqual("answer_or_citation", stages["R05"])
        self.assertEqual("audit_unavailable", stages["R06"])
        self.assertEqual("recall_miss", stages["R07"])
        self.assertEqual("review_answer", stages["R08"])
        self.assertEqual("review_refusal", stages["R09"])
        self.assertEqual("unavailable", stages["R10"])

    def test_missing_token_does_not_send_requests_or_predict_zero_accuracy(self):
        with patch.object(run, "open_request") as request:
            report = run.baseline("http://fixture.invalid", None, self.seeds)
        self.assertEqual("blocked", report["status"])
        self.assertEqual("unvalidated", report["ragSettingsVerification"]["status"])
        request.assert_not_called()
        summary = score_run(self.seeds, report)
        self.assertEqual({"completed": 0, "fallback_failed": 0, "unavailable": 0, "not_run": 10}, summary["runStatusCounts"])
        self.assertIsNone(summary["metrics"]["recallAnchorRate"]["rate"])

    def test_changed_live_source_stops_before_sampling_questions(self):
        self.indexed_hash = "0" * 64
        with patch.object(run, "open_request", side_effect=self.open_fixture) as request:
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)
        self.assertEqual("blocked", report["status"])
        self.assertIn("SHA-256", report["reason"])
        self.assertEqual(2, request.call_count)

    def test_missing_live_hash_stops_before_sampling_questions(self):
        self.indexed_hash = None
        with patch.object(run, "open_request", side_effect=self.open_fixture) as request:
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)
        self.assertEqual("blocked", report["status"])
        self.assertIn("缺少可核验的 SHA-256", report["reason"])
        self.assertEqual(2, request.call_count)

    def test_runs_with_an_alternate_document_id_and_preserves_frozen_source(self):
        frozen_id = self.document_id
        self.document_id = "doc_restored_on_another_instance"
        with patch.object(run, "open_request", side_effect=self.open_fixture):
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds, self.document_id)
        self.assertEqual("needs_review", report["status"])
        self.assertEqual(self.document_id, report["documentId"])
        self.assertEqual(frozen_id, self.seeds["source"]["documentId"])
        check = report["cases"][0]["checks"][0]
        self.assertTrue(check["retrieved"])
        self.assertTrue(check["validated"])
        self.assertTrue(check["cited"])

    def test_comparison_pairs_observed_cases_and_excludes_unavailable_latency(self):
        baseline, variant, seed_hash = self.comparable_runs()
        improved = next(case for case in variant["cases"] if case["id"] == "R03")
        improved["checks"][0].update(retrieved=True, validated=True, cited=True)
        improved["audit"]["retrievalTrace"]["originalQueryFallbackAttempted"] = True
        improved["reply"]["meta"].update(validationStatus="PASSED", validationReason="", elapsedMs=75)
        variant["cases"] = [
            {"id": "R10", "status": "not_run"} if case["id"] == "R10" else case
            for case in variant["cases"]
        ]
        compared = compare_runs(self.seeds, baseline, variant, seed_hash)
        rows = {case["id"]: case for case in compared["cases"]}
        self.assertEqual("gained", rows["R03"]["anchors"][0]["recalled"]["transition"])
        self.assertEqual("gained", rows["R03"]["anchors"][0]["cited"]["transition"])
        self.assertEqual({"baseline": 50, "variant": 75, "delta": 25}, rows["R03"]["responseLatencyMs"])
        self.assertEqual("unknown", rows["R10"]["refusalSignal"]["transition"])
        self.assertIsNone(rows["R10"]["responseLatencyMs"])
        self.assertFalse(rows["R06"]["baselineSettingsVerified"])
        self.assertFalse(rows["R06"]["variantSettingsVerified"])
        self.assertEqual("unknown", rows["R06"]["anchors"][0]["cited"]["transition"])
        self.assertIsNone(rows["R06"]["responseLatencyMs"])
        self.assertEqual(3, rows["R01"]["baselineEffectiveTopK"])
        self.assertEqual(3, rows["R01"]["variantEffectiveTopK"])
        self.assertEqual({"samples": 2, "median": 12.5}, compared["pairedLatencyDeltaMs"])
        variant["seedSha256"] = "different"
        with self.assertRaisesRegex(ValueError, "题集 SHA-256"):
            compare_runs(self.seeds, baseline, variant, seed_hash)
        variant.update(seedSha256=seed_hash, indexedSourceSha256="different")
        with self.assertRaisesRegex(ValueError, "知识原文 SHA-256"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

    def test_comparison_requires_audited_flag_and_matching_runtime_settings(self):
        baseline, variant, seed_hash = self.comparable_runs()
        with self.assertRaisesRegex(ValueError, "实际原问回查开关"):
            compare_runs(self.seeds, baseline, baseline, seed_hash)
        missing_audits = deepcopy(variant)
        for case in missing_audits["cases"]:
            case.pop("audit", None)
        with self.assertRaisesRegex(ValueError, "缺少可核验的后端审计配置"):
            compare_runs(self.seeds, baseline, missing_audits, seed_hash)
        inconsistent = deepcopy(variant)
        inconsistent["cases"][0]["audit"]["ragSettings"]["retrieval"]["defaultTopK"] = 7
        with self.assertRaisesRegex(ValueError, "同次采样中的后端配置不一致"):
            compare_runs(self.seeds, baseline, inconsistent, seed_hash)
        for case in variant["cases"]:
            if case["audit"]:
                case["audit"]["ragSettings"]["chat"]["model"] = "other-chat-model"
        with self.assertRaisesRegex(ValueError, "还存在差异：chat"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

    def test_comparison_rejects_distinct_builds_and_distinct_model_endpoints(self):
        baseline, variant, seed_hash = self.comparable_runs()
        for changed_field, message in (("backendBuildSha256", "backendBuildSha256"), ("chat", "chat"),
                                       ("embedding", "embedding")):
            changed = deepcopy(variant)
            for case in changed["cases"]:
                if not case.get("audit"):
                    continue
                settings = case["audit"]["ragSettings"]
                if changed_field == "backendBuildSha256":
                    settings[changed_field] = "4" * 64
                else:
                    settings[changed_field]["providerEndpointSha256"] = "4" * 64
            with self.assertRaisesRegex(ValueError, message):
                compare_runs(self.seeds, baseline, changed, seed_hash)

        for case in variant["cases"]:
            if case.get("audit"):
                case["audit"]["ragSettings"]["chat"].pop("providerEndpointSha256")
        with self.assertRaisesRegex(ValueError, "缺少可核验的后端审计配置"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

    def test_ordered_chunk_fingerprint_ignores_ids_and_rejects_layout_changes(self):
        baseline, variant, seed_hash = self.comparable_runs()
        new_ids = [dict(chunk, id=f"migration_{position}", documentId="migrated")
                   for position, chunk in enumerate(self.index)]
        self.assertEqual(baseline["indexedChunkLayoutSha256"], run.chunk_layout_sha256(new_ids))
        changed_layout = run.chunk_layout_sha256(reversed(new_ids))
        self.assertNotEqual(baseline["indexedChunkLayoutSha256"], changed_layout)
        variant["indexedChunkLayoutSha256"] = changed_layout
        with self.assertRaisesRegex(ValueError, "有序分块 SHA-256"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

        baseline["indexedChunkLayoutSha256"] = variant["indexedChunkLayoutSha256"] = "unverified"
        with self.assertRaisesRegex(ValueError, "有序分块 SHA-256"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

    def test_comparison_excludes_different_or_missing_retrieval_inputs(self):
        baseline, variant, seed_hash = self.comparable_runs()
        after = {case["id"]: case for case in variant["cases"]}
        after["R01"]["audit"]["retrievalTrace"]["initialQuery"] = "different query"
        after["R03"]["audit"]["documentFilter"] = "other document"
        after["R05"]["audit"]["retrievalTrace"]["effectiveTopK"] = 8
        after["R08"]["audit"]["retrievalTrace"].pop("initialQuery")
        after["R09"]["audit"].pop("documentFilter")
        compared = compare_runs(self.seeds, baseline, variant, seed_hash)
        rows = {case["id"]: case for case in compared["cases"]}
        for case_id in ("R01", "R03", "R05", "R08", "R09"):
            row = rows[case_id]
            self.assertEqual(
                "retrieval_inputs_mismatch" if case_id in ("R01", "R03", "R05")
                else "retrieval_inputs_unverified", row["pairStatus"],
            )
            self.assertIsNone(row["responseLatencyMs"])
            for anchor in row["anchors"]:
                self.assertEqual("unknown", anchor["recalled"]["transition"])
                self.assertEqual("unknown", anchor["cited"]["transition"])
        self.assertEqual("unknown", rows["R09"]["refusalSignal"]["transition"])
        self.assertEqual(8, rows["R05"]["variantEffectiveTopK"])
        self.assertEqual("paired", rows["R07"]["pairStatus"])
        self.assertEqual(0, compared["pairedLatencyDeltaMs"]["samples"])

    def test_untreated_pairs_stay_visible_but_do_not_enter_fallback_aggregates(self):
        baseline, variant, seed_hash = self.comparable_runs()
        untreated = next(case for case in variant["cases"] if case["id"] == "R03")
        untreated["checks"][0].update(retrieved=True, validated=True, cited=True)
        untreated["reply"]["meta"].update(validationStatus="PASSED", validationReason="", elapsedMs=75)
        compared = compare_runs(self.seeds, baseline, variant, seed_hash)
        row = next(row for row in compared["cases"] if row["id"] == "R03")
        self.assertEqual("not_activated", row["fallbackPairStatus"])
        self.assertEqual("gained", row["anchors"][0]["cited"]["transition"])
        self.assertEqual({"gained": 1}, compared["anchorTransitions"]["cited"])
        self.assertEqual({"samples": 1, "median": 0}, compared["pairedLatencyDeltaMs"])
        self.assertEqual(1, compared["fallbackPairStatusCounts"]["activated"])

        baseline_r01 = next(case for case in baseline["cases"] if case["id"] == "R01")
        baseline_r01["audit"]["retrievedChunks"] = [{"chunkId": "another-candidate"}]
        compared = compare_runs(self.seeds, baseline, variant, seed_hash)
        self.assertEqual(1, compared["fallbackPairStatusCounts"]["initial_candidates_mismatch"])
        self.assertEqual({"samples": 0, "median": None}, compared["pairedLatencyDeltaMs"])

    def test_comparison_requires_seed_bindings_but_allows_ids_to_differ_between_runs(self):
        baseline, variant, seed_hash = self.comparable_runs()
        migrated_index = [dict(chunk, id="migrated-" + chunk["id"]) for chunk in self.index]
        variant["documentId"] = "migrated"
        variant["indexedSourceChunkBindingSha256"] = run.chunk_binding_sha256(migrated_index)
        with self.assertRaisesRegex(ValueError, "SQL 分块与 Qdrant 分块"):
            compare_runs(self.seeds, baseline, variant, seed_hash)
        for snapshot in variant["retrievalCorpus"].values():
            snapshot["selectedChunkBindingSha256"] = variant["indexedSourceChunkBindingSha256"]
        compare_runs(self.seeds, baseline, variant, seed_hash)
        variant["retrievalCorpus"]["after"]["selectedPointCount"] = 0
        with self.assertRaisesRegex(ValueError, "SQL 分块与 Qdrant 分块"):
            compare_runs(self.seeds, baseline, variant, seed_hash)

    def test_comparison_rejects_changed_missing_or_unstable_corpus(self):
        baseline, variant, seed_hash = self.comparable_runs()
        changed = deepcopy(variant)
        for snapshot in changed["retrievalCorpus"].values():
            snapshot.update(sha256="d" * 64)
        with self.assertRaisesRegex(ValueError, "完整语料指纹不一致"):
            compare_runs(self.seeds, baseline, changed, seed_hash)
        unstable = deepcopy(variant)
        unstable["retrievalCorpus"]["after"].update(pointCount=123)
        with self.assertRaisesRegex(ValueError, "采样期间发生变化"):
            compare_runs(self.seeds, baseline, unstable, seed_hash)
        missing = deepcopy(variant)
        missing["retrievalCorpus"].pop("after")
        with self.assertRaisesRegex(ValueError, "缺少采样前后可核验"):
            compare_runs(self.seeds, baseline, missing, seed_hash)
        wrong_collection = deepcopy(variant)
        for snapshot in wrong_collection["retrievalCorpus"].values():
            snapshot.update(collection="other_kb")
        with self.assertRaisesRegex(ValueError, "缺少采样前后可核验"):
            compare_runs(self.seeds, baseline, wrong_collection, seed_hash)

    def test_comparison_rejects_missing_or_changed_collection_search_configuration(self):
        baseline, variant, seed_hash = self.comparable_runs()
        changed = deepcopy(variant)
        for snapshot in changed["retrievalCorpus"].values():
            snapshot.update(searchConfigSha256="f" * 64)
        with self.assertRaisesRegex(ValueError, "集合检索配置指纹不一致"):
            compare_runs(self.seeds, baseline, changed, seed_hash)
        changed["retrievalCorpus"]["before"]["searchConfigSha256"] = self.corpus["searchConfigSha256"]
        with self.assertRaisesRegex(ValueError, "集合检索配置在采样期间发生变化"):
            compare_runs(self.seeds, baseline, changed, seed_hash)
        changed["retrievalCorpus"]["after"].pop("searchConfigSha256")
        with self.assertRaisesRegex(ValueError, "可核验的 Qdrant 集合检索配置指纹"):
            compare_runs(self.seeds, baseline, changed, seed_hash)

    def test_corpus_is_checked_before_and_after_questions(self):
        snapshots = [
            self.json_response(self.corpus),
            self.json_response(dict(self.corpus, sha256="d" * 64)),
        ]

        def changing_fixture(base_url, path, token, body=None):
            if path == self.corpus_path():
                return snapshots.pop(0)
            return self.open_fixture(base_url, path, token, body)

        with patch.object(run, "open_request", side_effect=changing_fixture) as request:
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)
        paths = [call.args[1] for call in request.call_args_list]
        self.assertLess(paths.index(self.corpus_path()), paths.index("/api/agent/chat"))
        self.assertEqual(self.corpus_path(), paths[-1])
        self.assertNotEqual(report["retrievalCorpus"]["before"], report["retrievalCorpus"]["after"])

    def test_corpus_endpoint_failure_preserves_the_standalone_baseline(self):
        def unavailable_corpus(base_url, path, token, body=None):
            if path == self.corpus_path():
                raise OSError("corpus scan unavailable")
            return self.open_fixture(base_url, path, token, body)

        with patch.object(run, "open_request", side_effect=unavailable_corpus):
            report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)
        self.assertEqual("needs_review", report["status"])
        self.assertEqual({"beforeError": "corpus scan unavailable"}, report["retrievalCorpus"])
        self.assertEqual(8, score_run(self.seeds, report)["runStatusCounts"]["completed"])

    def comparable_runs(self):
        seed_hash = "a" * 64
        reports = []
        for enabled in (False, True):
            self.fallback_enabled = enabled
            with patch.object(run, "open_request", side_effect=self.open_fixture):
                report = run.baseline("http://fixture.invalid", "fixture-token", self.seeds)
            report["seedSha256"] = seed_hash
            reports.append(report)
        return reports[0], reports[1], seed_hash

    def assert_rate(self, metric, numerator, denominator):
        self.assertEqual({"numerator": numerator, "denominator": denominator, "rate": numerator / denominator}, metric)

    def open_fixture(self, _base_url, path, token, body=None):
        self.assertEqual("fixture-token", token)
        if path == "/api/kb/documents/health":
            return self.json_response({"qdrantAvailable": True})
        if path == self.corpus_path():
            return self.json_response(self.corpus)
        if path == f"/api/kb/documents/{self.document_id}":
            return self.json_response({"id": self.document_id, "status": "READY", "contentHash": self.indexed_hash})
        if path == f"/api/kb/documents/{self.document_id}/chunks":
            return self.json_response(self.index)
        if path == "/api/agent/conversations/R06":
            raise OSError("audit unavailable")
        if path.startswith("/api/agent/conversations/"):
            return self.json_response({"messages": [self.latest_reply]})

        self.assertEqual("/api/agent/chat", path)
        case = self.labels_by_question.get(body["content"])
        case_id = case["id"] if case else "warmup"
        conversation_id = case_id
        if case_id == "warmup":
            self.warmup_id = conversation_id
        if case_id == "R08":
            self.assertEqual(self.warmup_id, body["conversationId"])
            conversation_id = self.warmup_id

        expected = [
            {"chunkId": chunk["id"], "documentId": self.document_id,
             "documentName": self.seeds["source"]["title"], "content": chunk["content"]}
            for chunk in self.index if chunk["id"].startswith(case_id + "-")
        ]
        retrieved = expected
        if case_id == "R03" or (case_id == "R01" and not self.fallback_enabled):
            retrieved = []
        elif case_id == "R07":
            retrieved = expected[:1]
        validated = [] if case_id in {"R02", "R04"} else retrieved
        citations = validated
        if case_id == "R05":
            citations = [dict(validated[0], chunkId="fabricated-id")]

        validation, reason = {
            "R02": ("SERVICE_UNAVAILABLE", "retrieval_validator_unavailable"),
            "R03": ("NO_EVIDENCE", "no_retrieved_chunks"),
            "R04": ("NO_EVIDENCE", "no_validated_chunks"),
            "R09": ("NO_EVIDENCE", "no_retrieved_chunks"),
            "R10": ("FAILED", "answer_or_grounding_model_failure"),
        }.get(case_id, ("PASSED", "grounding_and_citation_integrity_passed"))
        if case_id == "R01" and not self.fallback_enabled:
            validation, reason = "NO_EVIDENCE", "no_retrieved_chunks"
        answer = case["expectedAnswer"] if case else "科层制"
        self.latest_reply = {
            "role": "assistant",
            "content": answer,
            "executionJson": json.dumps({
                "route": "RAG",
                "documentFilter": "",
                "retrievalExecuted": True,
                "retrievalTrace": {
                    "initialQuery": body["content"],
                    "originalQueryFallbackAttempted": self.fallback_enabled and case_id == "R01",
                    "effectiveTopK": 3 if case_id == "R01" else 5,
                },
                "ragSettings": {
                    "version": 2,
                    "backendBuildSha256": "1" * 64,
                    "retrieval": {
                        "originalQueryFallbackEnabled": self.fallback_enabled, "defaultTopK": 5,
                        "minScore": 0.55, "validationMinScore": 0.5,
                    },
                    "chat": {
                        "model": "mock-chat", "providerOrigin": "https://provider.invalid",
                        "providerEndpointSha256": "2" * 64, "temperature": 0.2,
                    },
                    "embedding": {
                        "model": "mock-embed", "providerOrigin": "https://provider.invalid",
                        "providerEndpointSha256": "3" * 64,
                    },
                    "qdrantCollection": "novaops_kb", "chunkTokens": 600,
                    "modelMaxAttempts": 2, "sseTimeoutMs": 120000,
                },
                "retrievedChunks": retrieved,
                "validatedChunks": validated,
            }),
        }
        events = [
            ("route", {"route": "RAG"}),
            ("delta", {"content": answer}),
            ("citation", {"citations": citations}),
            ("meta", {"validationStatus": validation, "validationReason": reason, "elapsedMs": 50}),
            ("done", {}),
        ]
        sse = "".join(
            f"event:{event}\ndata:{json.dumps(dict(payload, conversationId=conversation_id))}\n\n"
            for event, payload in events
        )
        return self.response(sse, "text/event-stream")

    def corpus_path(self):
        return run.CORPUS_PATH + "?documentId=" + self.document_id

    def json_response(self, data):
        return self.response(json.dumps({"code": 0, "data": data}), "application/json")

    def response(self, body, mime_type):
        stream = io.BytesIO(body.encode("utf-8"))
        stream.headers = Message()
        stream.headers["Content-Type"] = mime_type
        return stream


if __name__ == "__main__":
    unittest.main()
