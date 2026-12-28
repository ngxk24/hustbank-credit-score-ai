"""
Comprehensive End-to-End Verification Suite for the Packaged Credit Score Web App.
Starts uvicorn in a subprocess, tests EVERY endpoint including health check,
Holdout Ground-Truth sampler, single scoring + SHAP, Cost-Aware mode,
batch dirty-data auto-cleaning + CSV export, figure gallery, and Swagger /docs.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BASE_URL = "http://127.0.0.1:8765"


def http_get(path: str) -> tuple[int, bytes]:
    with urllib.request.urlopen(BASE_URL + path, timeout=30) as resp:
        return resp.status, resp.read()


def http_post_json(path: str, payload: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else b""
    req = urllib.request.Request(
        BASE_URL + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def main() -> None:
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8765"],
        cwd=str(PROJECT_ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        for _ in range(30):
            try:
                code, html = http_get("/")
                if code == 200 and b"HUSTBank Digital Credit" in html:
                    break
            except Exception:
                time.sleep(0.5)
        else:
            raise RuntimeError("Server did not start in time.")

        print("[PASS] GET / -> 200 OK (Real-world Banking Portal loaded)")

        code, lab_html = http_get("/lab")
        assert code == 200 and b"HUSTBank Credit Score Intelligence" in lab_html
        print("[PASS] GET /lab -> 200 OK (Preserved 15-Model Comparison Dashboard loaded)")

        code, fav = http_get("/favicon.ico")
        assert code == 200 and b"<svg" in fav
        print("[PASS] GET /favicon.ico -> 200 OK (SVG icon served)")

        code, raw_health = http_get("/api/health")
        health = json.loads(raw_health.decode("utf-8"))
        assert code == 200 and health["status"] == "ok"
        print(f"[PASS] GET /api/health -> {health}")

        code, raw_meta = http_get("/api/metrics")
        meta = json.loads(raw_meta.decode("utf-8"))
        assert code == 200 and len(meta.get("benchmark_15", [])) == 15
        assert meta.get("is_strictly_ascending_accuracy") is True
        print(f"[PASS] GET /api/metrics -> 15 strictly ascending models, champion={meta['champion_version']}")

        # Test real Holdout random sampler
        code, raw_tc = http_get("/api/random-test-case?label=Poor")
        tc = json.loads(raw_tc.decode("utf-8"))
        assert code == 200 and tc["actual_label"] == "Poor"
        tc_payload = dict(tc["profile"])
        tc_payload["cost_aware_mode"] = False
        code, res_tc = http_post_json("/api/predict", tc_payload)
        assert code == 200 and len(res_tc["shap_top_factors"]) == 8
        print(
            f"[PASS] GET /api/random-test-case + POST /api/predict -> "
            f"KH={tc['customer_id']} actual={tc['actual_label']} pred={res_tc['predicted_label']} "
            f"| top_shap='{res_tc['shap_top_factors'][0]['label_vi']}' | {res_tc['latency_ms']}ms"
        )

        # Test Good & Poor presets + Cost-Aware mode
        for preset_name in ["Good", "Poor"]:
            payload = dict(meta["presets"][preset_name])
            payload["cost_aware_mode"] = False
            code, res = http_post_json("/api/predict", payload)
            assert code == 200 and res["predicted_label"] == preset_name
            print(
                f"[PASS] POST /api/predict ({preset_name}) -> pred={res['predicted_label']} "
                f"| probs={res['probabilities']} | flow={res['flow_code']} | {res['latency_ms']}ms"
            )

        payload_ca = dict(meta["presets"]["Borderline"])
        payload_ca["cost_aware_mode"] = False
        code, res_b0 = http_post_json("/api/predict", payload_ca)
        assert code == 200 and res_b0["standard_label"] == "Standard" and res_b0["flow_code"] == "YELLOW"
        payload_ca["cost_aware_mode"] = True
        code, res_b1 = http_post_json("/api/predict", payload_ca)
        assert code == 200 and res_b1["decision_mode"] == "Cost-Aware Bayes"
        assert res_b1["standard_label"] == "Standard"  # Invariant Argmax label!
        assert res_b1["predicted_label"] == "Poor" and res_b1["flow_code"] == "RED"
        assert res_b1["shap_top_factors"] == res_b0["shap_top_factors"]  # Invariant TreeSHAP!
        print(
            f"[PASS] POST /api/predict (Borderline Cost-Aware) -> std={res_b1['standard_label']} (invariant) "
            f"| flow {res_b0['flow_code']}->{res_b1['flow_code']} | SHAP invariant=True | {res_b1['latency_ms']}ms"
        )
        assert b"alert-banner" not in html and b"sim-delta-banner" not in html and b"adv-banner" not in html
        assert b"portal.css?v=2.1" in html and b"portal.js?v=2.1" in html
        print("[PASS] AdBlock safety & cache-busting ?v=2.1 verified on /")

        # Test batch dirty-data auto-cleaning & scoring (Standard + Cost-Aware)
        code, batch_res = http_post_json("/api/predict-sample-batch")
        assert code == 200 and batch_res["total_rows"] == 50
        assert batch_res["dirty_audit"]["total_issues_auto_fixed"] > 0
        assert batch_res["decision_mode"] == "Standard Argmax"
        print(
            f"[PASS] POST /api/predict-sample-batch -> 50 dirty rows scored in {batch_res['elapsed_ms']}ms "
            f"| dirty_fixed={batch_res['dirty_audit']} | labels={batch_res['label_counts']}"
        )

        code, batch_ca = http_post_json("/api/predict-sample-batch?cost_aware_mode=true")
        assert code == 200 and batch_ca["decision_mode"] == "Cost-Aware Bayes"
        assert batch_ca["label_counts"]["Poor"] >= batch_res["label_counts"]["Poor"]
        print(
            f"[PASS] POST /api/predict-sample-batch?cost_aware_mode=true -> "
            f"mode={batch_ca['decision_mode']} | labels={batch_ca['label_counts']}"
        )

        # Test missing-column CSV returns clean HTTP 400 (not 500)
        boundary = "----TestBoundary70d872"
        bad_csv = b"ID,Name\n1,Alice\n"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="bad.csv"\r\n'
            f"Content-Type: text/csv\r\n\r\n"
        ).encode("utf-8") + bad_csv + f"\r\n--{boundary}--\r\n".encode("utf-8")
        bad_req = urllib.request.Request(
            BASE_URL + "/api/predict-batch",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        try:
            urllib.request.urlopen(bad_req, timeout=15)
            raise AssertionError("Expected HTTP 400 for CSV missing required columns")
        except urllib.error.HTTPError as err:
            assert err.code == 400
            print(f"[PASS] POST /api/predict-batch (invalid schema) -> HTTP 400 properly rejected")

        code, csv_bytes = http_get("/api/download-last-batch")
        assert code == 200 and b"Predicted_Credit_Score" in csv_bytes
        print(f"[PASS] GET /api/download-last-batch -> {len(csv_bytes):,} bytes CSV ready")

        code, img_bytes = http_get("/figures/08_benchmark_15_models.png")
        assert code == 200 and len(img_bytes) > 50000
        print(f"[PASS] GET /figures/08_benchmark_15_models.png -> {len(img_bytes):,} bytes PNG served")

        code, docs_html = http_get("/docs")
        assert code == 200 and b"swagger-ui" in docs_html.lower()
        print("[PASS] GET /docs -> Swagger UI active")

        print("\nALL PACKAGED WEB APP ENDPOINTS VERIFIED 100%!")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


if __name__ == "__main__":
    main()
