"""
Packaged Production FastAPI Application & Interactive Model Testing Interface
HUSTBank Credit Score Intelligence — Nhóm 10 · Phan Nữ Lê Vy (Đề tài 01, MI4064).

Features:
- Single-customer scoring + live TreeSHAP explanation (invariant to Cost-Aware toggle)
- Strictly decoupled Standard Argmax classification label vs Cost-Aware Bayes underwriting flow
- Real unseen Holdout Test sampler (shows Ground Truth vs Model Prediction)
- Batch CSV scoring with live Dirty-Data Auto-Cleaning telemetry & CSV export
- 15-Model Benchmark, Anti-Leakage Split Comparison & OpenAPI Swagger UI at /docs
"""

from __future__ import annotations

import io
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
import shap
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT))

from src.data_cleaning import DOMAIN_BOUNDS, INV_TARGET_MAP, clean_credit_dataframe

MOD_DIR = PROJECT_ROOT / "outputs" / "models"
OUT_DIR = PROJECT_ROOT / "outputs"
FIG_DIR = PROJECT_ROOT / "outputs" / "figures"
STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(
    title="HUSTBank Credit Score Intelligence — Packaged Model & Test UI",
    description="Hệ thống phân loại điểm tín dụng đa lớp, giải thích TreeSHAP và phân luồng phê duyệt (Đề tài 01 · Nhóm 10 · Phan Nữ Lê Vy · MI4064)",
    version="2.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

STATE: Dict[str, Any] = {}

BASE_VI_NAMES: Dict[str, str] = {
    "Outstanding_Debt": "Dư nợ hiện tại (USD)",
    "Interest_Rate": "Lãi suất (%)",
    "Interest_Spread_over_Fed": "Chênh lệch lãi suất vs Fed (%)",
    "Interest_x_Debt": "Áp lực lãi vay (Lãi suất × Dư nợ)",
    "Delay_from_due_date": "Số ngày trễ hạn",
    "Num_of_Delayed_Payment": "Số lần thanh toán chậm",
    "Delay_Severity": "Mức độ chậm trả tổng hợp",
    "Credit_Mix_Num": "Cơ cấu tín dụng (Credit Mix)",
    "Credit_History_Months": "Lịch sử tín dụng (Tháng)",
    "Num_Credit_Inquiries": "Số lượt tra cứu tín dụng",
    "Num_Credit_Card": "Số lượng thẻ tín dụng",
    "Num_Bank_Accounts": "Số tài khoản ngân hàng",
    "Changed_Credit_Limit": "Biến động hạn mức (%)",
    "Annual_Income": "Thu nhập năm (USD)",
    "Monthly_Inhand_Salary": "Lương thực nhận tháng (USD)",
    "DTI_Ratio": "Tỷ lệ Nợ / Thu nhập (DTI)",
    "EMI_to_Salary_Ratio": "Tỷ lệ Trả góp / Lương tháng",
    "Total_EMI_per_month": "Tổng trả góp tháng (USD)",
    "Monthly_Balance": "Số dư cuối tháng (USD)",
    "Balance_to_Salary_Ratio": "Tỷ lệ Số dư / Lương tháng",
    "Amount_invested_monthly": "Đầu tư hàng tháng (USD)",
    "Invest_to_Salary_Ratio": "Tỷ lệ Đầu tư / Lương tháng",
    "Credit_Utilization_Ratio": "Tỷ lệ dùng hạn mức (%)",
    "Debt_per_Loan": "Dư nợ bình quân / khoản vay",
    "Debt_per_Card": "Dư nợ bình quân / thẻ",
    "Income_vs_BLS_Ratio": "Thu nhập / Chuẩn ngành BLS",
    "BLS_Median_Annual_Wage_USD": "Lương chuẩn ngành BLS (USD)",
    "Income_Stability_Score": "Điểm ổn định thu nhập nghề",
    "Fed_Funds_Rate_Pct": "Lãi suất điều hành Fed (%)",
    "US_Unemployment_Rate_Pct": "Tỷ lệ thất nghiệp vĩ mô (%)",
    "Num_of_Loan": "Số lượng khoản vay",
    "Total_Credit_Lines": "Tổng số dòng tín dụng",
    "Age": "Tuổi khách hàng",
    "Month_Num": "Tháng trong năm",
    "Obs_Count_So_Far": "Số kỳ quan sát tích lũy",
    "Payment_of_Min_Amount_Yes": "Chỉ trả nợ tối thiểu (Yes)",
    "Payment_of_Min_Amount_No": "Trả vượt mức tối thiểu (No)",
    "Payment_of_Min_Amount_NM": "Trạng thái trả tối thiểu (Chưa rõ)",
    "Spend_Level_Num": "Mức chi tiêu (Thấp/Cao)",
    "Payment_Size_Num": "Giá trị thanh toán (Nhỏ/Vừa/Lớn)",
    "Net_Cashflow_Est": "Dòng tiền ròng ước tính/tháng",
    "Salary_vs_Annual_Gap": "Chênh lệch thu nhập năm & lương thực nhận",
    "Paid_Early_Flag": "Thanh toán trước hạn",
    "Has_No_Loan": "Không có khoản vay",
    "Has_Payday_Loan": "Có khoản vay nóng (Payday Loan)",
}

CAUSAL_SUFFIX_VI: Dict[str, str] = {
    "_cummean": " (TB tích lũy <=t)",
    "_cummax": " (Đỉnh tích lũy <=t)",
    "_cummin": " (Đáy tích lũy <=t)",
    "_diff1": " (Biến động so kỳ trước)",
}


def translate_feature_name(fname: str) -> str:
    if fname in BASE_VI_NAMES:
        return BASE_VI_NAMES[fname]
    for suf, vi_suf in CAUSAL_SUFFIX_VI.items():
        if fname.endswith(suf):
            base = fname[: -len(suf)]
            return BASE_VI_NAMES.get(base, base) + vi_suf
    if fname.startswith("Occupation_"):
        return "Nghề nghiệp: " + fname.replace("Occupation_", "")
    if fname.startswith("Loan_"):
        return "Khoản vay: " + fname.replace("Loan_", "").replace("_", " ")
    return fname


def get_bundle() -> Dict[str, Any]:
    if "bundle" not in STATE:
        bundle_path = MOD_DIR / "champion_bundle.joblib"
        if not bundle_path.exists():
            raise HTTPException(
                status_code=503,
                detail="Chưa tìm thấy champion_bundle.joblib. Hãy chạy python src/train_15_models.py trước.",
            )
        bundle = joblib.load(bundle_path)
        STATE["bundle"] = bundle
        STATE["explainer"] = shap.TreeExplainer(bundle["model"])
        meta_path = MOD_DIR / "model_metadata.json"
        STATE["metadata"] = (
            json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
        )
    return STATE["bundle"]


def get_holdout_df() -> pd.DataFrame:
    if "holdout_df" not in STATE:
        full_path = MOD_DIR / "holdout_eval_data.csv"
        slim_path = MOD_DIR / "holdout_sample_deploy.csv"
        path = full_path if full_path.exists() else slim_path
        if not path.exists():
            raise HTTPException(status_code=404, detail="Chưa có tệp dữ liệu holdout.")
        STATE["holdout_df"] = pd.read_csv(path, low_memory=False)
    return STATE["holdout_df"]


def determine_flow_and_advice(
    label: str, probs: Dict[str, float], clean_row: pd.Series
) -> Dict[str, Any]:
    p_poor = probs["Poor"]
    p_good = probs["Good"]

    if label == "Poor" or p_poor >= 0.40:
        flow_code = "RED"
        flow_title = "Luồng Đỏ — Cảnh báo Rủi ro cao / Thẩm định chuyên sâu"
        flow_action = (
            "Không duyệt tự động. Chuyển cấp kiểm soát rủi ro, yêu cầu tài sản bảo đảm "
            "hoặc giảm hạn mức đề xuất; gắn cờ giám sát nợ xấu cho khách hàng hiện hữu."
        )
    elif label == "Good" and p_good >= 0.55:
        flow_code = "GREEN"
        flow_title = "Luồng Xanh — Phê duyệt tự động (STP) & Ưu đãi"
        flow_action = (
            "Đủ điều kiện phê duyệt tự động trong vài phút, áp dụng biểu lãi suất ưu đãi "
            "và đề xuất hạn mức thẻ tín dụng cao."
        )
    else:
        flow_code = "YELLOW"
        flow_title = "Luồng Vàng — Phê duyệt Hạn mức Tiêu chuẩn / Xác minh bổ sung"
        flow_action = (
            "Cấp hạn mức tín dụng tiêu chuẩn. Kiểm tra bổ sung sao kê lương 3 tháng gần nhất "
            "nếu khách hàng đề nghị nâng hạn mức."
        )

    advice: List[str] = []
    if float(clean_row.get("Outstanding_Debt", 0) or 0) > 2000:
        advice.append("Dư nợ hiện tại cao (> 2.000 USD) — nên tất toán bớt dư nợ gốc trước khi mở thêm hạn mức.")
    if float(clean_row.get("Delay_from_due_date", 0) or 0) > 15:
        advice.append("Số ngày trễ hạn kéo dài (> 15 ngày) — cần thiết lập trích nợ tự động đúng hạn.")
    if float(clean_row.get("Interest_Rate", 0) or 0) > 20:
        advice.append("Lãi suất hiện hành cao (> 20%) — nên cơ cấu/hợp nhất khoản vay sang lãi suất thấp hơn.")
    if str(clean_row.get("Payment_of_Min_Amount", "")) == "Yes":
        advice.append("Thói quen chỉ thanh toán mức tối thiểu làm tăng rủi ro — khuyến nghị trả toàn phần kỳ sao kê.")
    if float(clean_row.get("Num_Credit_Inquiries", 0) or 0) > 6:
        advice.append("Tần suất tra cứu tín dụng cao (> 6 lượt) — hạn chế nộp hồ sơ vay đồng thời nhiều tổ chức.")
    if not advice:
        advice.append("Hồ sơ tài chính lành mạnh; tiếp tục duy trì thanh toán đúng hạn và tỷ lệ dùng hạn mức < 35%.")

    return {
        "flow_code": flow_code,
        "flow_title": flow_title,
        "flow_action": flow_action,
        "recommendations": advice,
    }


class CustomerInput(BaseModel):
    Age: float = Field(34, ge=14, le=100)
    Occupation: str = "Engineer"
    Month: str = "August"
    Annual_Income: float = Field(65000.0, ge=0)
    Monthly_Inhand_Salary: float = Field(5200.0, ge=0)
    Num_Bank_Accounts: int = Field(3, ge=0, le=20)
    Num_Credit_Card: int = Field(4, ge=0, le=20)
    Interest_Rate: float = Field(9.0, ge=0, le=50)
    Num_of_Loan: int = Field(2, ge=0, le=15)
    Type_of_Loan: str = "Auto Loan, Personal Loan"
    Delay_from_due_date: float = Field(6.0, ge=0, le=90)
    Num_of_Delayed_Payment: float = Field(4.0, ge=0, le=40)
    Changed_Credit_Limit: float = Field(8.5, ge=-20, le=50)
    Num_Credit_Inquiries: float = Field(3.0, ge=0, le=30)
    Credit_Mix: str = "Good"
    Outstanding_Debt: float = Field(780.0, ge=0)
    Credit_Utilization_Ratio: float = Field(28.5, ge=0, le=100)
    Credit_History_Months: float = Field(240.0, ge=0, le=600)
    Payment_of_Min_Amount: str = "No"
    Total_EMI_per_month: float = Field(140.0, ge=0)
    Amount_invested_monthly: float = Field(260.0, ge=0)
    Payment_Behaviour: str = "High_spent_Medium_value_payments"
    Monthly_Balance: float = Field(480.0, ge=0)
    cost_aware_mode: bool = False


@app.get("/favicon.ico", include_in_schema=False)
def favicon() -> Response:
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        '<rect width="64" height="64" rx="14" fill="#0b1f3a"/>'
        '<path d="M16 44V20h8v9h16v-9h8v24h-8v-9H24v9z" fill="#10b981"/>'
        "</svg>"
    )
    return Response(content=svg, media_type="image/svg+xml")


@app.get("/")
def serve_portal() -> FileResponse:
    """Real-world production retail banking credit scoring portal (powered by Champion I 1.1)."""
    return FileResponse(STATIC_DIR / "portal.html")


@app.get("/lab")
def serve_ml_lab() -> FileResponse:
    """Preserved ML Benchmark, 15-Model Comparison & Technical Testing Dashboard."""
    return FileResponse(STATIC_DIR / "lab.html")


@app.get("/healthz", include_in_schema=False)
@app.get("/api/health")
def health_check() -> JSONResponse:
    bundle = get_bundle()
    return JSONResponse({
        "status": "ok",
        "model_version": STATE.get("metadata", {}).get("champion_version", "I 1.1"),
        "feature_mode": bundle.get("mode", "causal"),
        "num_features_out": len(bundle.get("feature_names_out", [])),
    })


@app.get("/api/metrics")
def get_metrics() -> JSONResponse:
    get_bundle()
    return JSONResponse(STATE.get("metadata", {}))


@app.get("/api/random-test-case")
def get_random_test_case(
    label: str = Query("any", description="Filter by actual holdout label: any, Good, Standard, Poor"),
) -> JSONResponse:
    """Pull a REAL unseen customer record from the 20,000-row Holdout Test set with Ground Truth."""
    df = get_holdout_df()
    label_map = {"Poor": 0, "Standard": 1, "Good": 2}
    sub = df[df["y_true"] == label_map[label]] if label in label_map else df
    row = sub.sample(n=1).iloc[0]

    actual_label = INV_TARGET_MAP[int(row["y_true"])]
    profile = {
        "Age": int(round(row["Age"])) if pd.notna(row["Age"]) else 35,
        "Occupation": str(row["Occupation"]) if pd.notna(row["Occupation"]) else "Engineer",
        "Month": str(row["Month"]),
        "Annual_Income": round(float(row["Annual_Income"]), 2),
        "Monthly_Inhand_Salary": round(float(row["Monthly_Inhand_Salary"]), 2),
        "Num_Bank_Accounts": int(round(row["Num_Bank_Accounts"])),
        "Num_Credit_Card": int(round(row["Num_Credit_Card"])),
        "Interest_Rate": int(round(row["Interest_Rate"])),
        "Num_of_Loan": int(round(row["Num_of_Loan"])),
        "Type_of_Loan": str(row["Type_of_Loan"]) if pd.notna(row["Type_of_Loan"]) else "No Loan",
        "Delay_from_due_date": int(round(row["Delay_from_due_date"])),
        "Num_of_Delayed_Payment": int(round(row["Num_of_Delayed_Payment"])),
        "Changed_Credit_Limit": round(float(row["Changed_Credit_Limit"]), 2),
        "Num_Credit_Inquiries": int(round(row["Num_Credit_Inquiries"])),
        "Credit_Mix": str(row["Credit_Mix"]) if pd.notna(row["Credit_Mix"]) else "Standard",
        "Outstanding_Debt": round(float(row["Outstanding_Debt"]), 2),
        "Credit_Utilization_Ratio": round(float(row["Credit_Utilization_Ratio"]), 2),
        "Credit_History_Months": int(round(row["Credit_History_Months"])),
        "Payment_of_Min_Amount": str(row["Payment_of_Min_Amount"]),
        "Total_EMI_per_month": round(float(row["Total_EMI_per_month"]), 2),
        "Amount_invested_monthly": round(float(row["Amount_invested_monthly"]), 2),
        "Payment_Behaviour": str(row["Payment_Behaviour"])
        if pd.notna(row["Payment_Behaviour"])
        else "Low_spent_Medium_value_payments",
        "Monthly_Balance": round(float(row["Monthly_Balance"]), 2),
    }
    return JSONResponse({
        "customer_id": str(row["Customer_ID"]),
        "record_id": str(row["ID"]),
        "actual_label": actual_label,
        "profile": profile,
    })


@app.get("/api/sample-batch")
def download_sample_batch() -> FileResponse:
    path = OUT_DIR / "sample_batch_50_dirty.csv"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Chưa có tệp sample_batch_50_dirty.csv.")
    return FileResponse(path, media_type="text/csv", filename="sample_batch_50_dirty.csv")


@app.post("/api/predict")
def predict_single(payload: CustomerInput) -> JSONResponse:
    bundle = get_bundle()
    prep = bundle["preprocessor"]
    model = bundle["model"]
    explainer = STATE["explainer"]
    feat_cols = bundle["num_cols"] + bundle["cat_cols"]
    feat_names = [f.replace("num__", "").replace("cat__", "") for f in bundle["feature_names_out"]]

    t0 = time.perf_counter()
    raw_dict = payload.model_dump(exclude={"cost_aware_mode"})
    raw_df = pd.DataFrame([raw_dict])
    clean_df = clean_credit_dataframe(
        raw_df, mode=bundle.get("mode", "causal"), apply_customer_restore=False
    )
    X = prep.transform(clean_df[feat_cols])
    proba = model.predict_proba(X)[0]

    standard_idx = int(np.argmax(proba))
    standard_label = INV_TARGET_MAP[standard_idx]

    exp_costs = proba @ bundle["cost_matrix"]
    cost_aware_idx = int(np.argmin(exp_costs))
    cost_aware_label = INV_TARGET_MAP[cost_aware_idx]

    if payload.cost_aware_mode:
        pred_idx = cost_aware_idx
    else:
        pred_idx = standard_idx

    pred_label = INV_TARGET_MAP[pred_idx]
    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    probs_dict = {
        "Poor": round(float(proba[0]), 4),
        "Standard": round(float(proba[1]), 4),
        "Good": round(float(proba[2]), 4),
    }

    # Live exact TreeSHAP values for the INVARIANT Standard Argmax class
    # so toggling Cost-Aware Bayes never mutates the underlying model explanation
    sv = explainer.shap_values(X)
    if isinstance(sv, list):
        sv_cls = np.asarray(sv[standard_idx])[0]
    else:
        sv_arr = np.asarray(sv)
        sv_cls = sv_arr[0, :, standard_idx]

    top_idx = np.argsort(np.abs(sv_cls))[::-1][:8]
    shap_factors = []
    for idx in top_idx:
        fname = feat_names[idx]
        shap_factors.append({
            "feature": fname,
            "label_vi": translate_feature_name(fname),
            "feature_value": round(float(X[0, idx]), 3),
            "shap_value": round(float(sv_cls[idx]), 4),
        })

    row0 = clean_df.iloc[0]
    ratios = {
        "DTI_Ratio_Pct": round(float(row0.get("DTI_Ratio", 0)) * 100.0, 2),
        "EMI_to_Salary_Pct": round(float(row0.get("EMI_to_Salary_Ratio", 0)) * 100.0, 2),
        "Income_vs_BLS_Ratio": round(float(row0.get("Income_vs_BLS_Ratio", 0)), 2),
        "Interest_Spread_over_Fed": round(float(row0.get("Interest_Spread_over_Fed", 0)), 2),
        "Delay_Severity": round(float(row0.get("Delay_Severity", 0)), 1),
    }

    decision = determine_flow_and_advice(pred_label, probs_dict, row0)
    expected_costs_dict = {
        "Poor": round(float(exp_costs[0]), 3),
        "Standard": round(float(exp_costs[1]), 3),
        "Good": round(float(exp_costs[2]), 3),
    }

    return JSONResponse({
        "standard_label": standard_label,
        "predicted_label": pred_label,
        "cost_aware_label": cost_aware_label,
        "probabilities": probs_dict,
        "decision_mode": "Cost-Aware Bayes" if payload.cost_aware_mode else "Standard Argmax",
        "shap_explained_class": standard_label,
        "underwriting_decision": {
            "mode": "cost_aware" if payload.cost_aware_mode else "standard",
            "decision_label": pred_label,
            "expected_costs": expected_costs_dict,
            "min_expected_cost": round(float(exp_costs[pred_idx]), 3),
            "flow_code": decision["flow_code"],
            "flow_title": decision["flow_title"],
            "flow_action": decision["flow_action"],
        },
        "latency_ms": latency_ms,
        "financial_ratios": ratios,
        "shap_top_factors": shap_factors,
        **decision,
    })


def _count_dirty_cells(raw_df: pd.DataFrame) -> Dict[str, int]:
    """Quick telemetry counting dirty artifacts automatically cleaned during batch scoring."""
    nulls = int(raw_df.isna().sum().sum())
    underscores = 0
    sentinels = 0
    for col in raw_df.columns:
        if raw_df[col].dtype == object or str(raw_df[col].dtype) == "str":
            s = raw_df[col].dropna().astype(str)
            underscores += int(s.str.contains("_", regex=False).sum())
            sentinels += int(
                s.isin(["_______", "_", "!@9#%8", "#F%$D@*&8", "__10000__"]).sum()
                + s.str.contains("-3333", regex=False).sum()
            )
    outliers = 0
    for col, (lo, hi) in DOMAIN_BOUNDS.items():
        if col in raw_df.columns:
            num = pd.to_numeric(raw_df[col].astype(str).str.replace("_", "", regex=False), errors="coerce")
            if lo is not None:
                outliers += int((num < lo).sum())
            if hi is not None:
                outliers += int((num > hi).sum())
    return {
        "raw_null_cells": nulls,
        "underscore_cells": underscores,
        "sentinel_garbage_cells": sentinels,
        "domain_outlier_cells": outliers,
        "total_issues_auto_fixed": nulls + sentinels + outliers,
    }


REQUIRED_BATCH_COLS = {
    "Annual_Income",
    "Outstanding_Debt",
    "Interest_Rate",
    "Delay_from_due_date",
}


def _score_batch_df(raw_df: pd.DataFrame, cost_aware_mode: bool = False) -> Dict[str, Any]:
    missing_cols = sorted(REQUIRED_BATCH_COLS - set(raw_df.columns))
    if missing_cols:
        raise HTTPException(
            status_code=400,
            detail=f"Tệp CSV thiếu các cột bắt buộc để chấm điểm: {', '.join(missing_cols)}.",
        )

    bundle = get_bundle()
    prep = bundle["preprocessor"]
    model = bundle["model"]
    feat_cols = bundle["num_cols"] + bundle["cat_cols"]

    dirty_audit = _count_dirty_cells(raw_df)

    t0 = time.perf_counter()
    clean_df = clean_credit_dataframe(
        raw_df, mode=bundle.get("mode", "causal"), apply_customer_restore=True
    )
    X = prep.transform(clean_df[feat_cols])
    proba = model.predict_proba(X)
    std_preds = np.argmax(proba, axis=1)
    if cost_aware_mode:
        exp_costs = proba @ bundle["cost_matrix"]
        preds = np.argmin(exp_costs, axis=1)
    else:
        preds = std_preds
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    std_labels = [INV_TARGET_MAP[int(p)] for p in std_preds]
    labels = [INV_TARGET_MAP[int(p)] for p in preds]
    flows = []
    for lbl, p_row in zip(labels, proba):
        if lbl == "Poor" or p_row[0] >= 0.40:
            flows.append("Luồng Đỏ")
        elif lbl == "Good" and p_row[2] >= 0.55:
            flows.append("Luồng Xanh")
        else:
            flows.append("Luồng Vàng")

    out_df = pd.DataFrame({
        "ID": raw_df["ID"].astype(str) if "ID" in raw_df.columns else [f"ROW_{i+1}" for i in range(len(raw_df))],
        "Customer_ID": raw_df["Customer_ID"].astype(str) if "Customer_ID" in raw_df.columns else "N/A",
        "Month": raw_df["Month"].astype(str) if "Month" in raw_df.columns else "N/A",
        "Occupation_Cleaned": clean_df["Occupation"].fillna("Unknown").astype(str),
        "Outstanding_Debt_Cleaned": clean_df["Outstanding_Debt"].round(2),
        "Interest_Rate_Cleaned": clean_df["Interest_Rate"].round(1),
        "Standard_Label": std_labels,
        "Predicted_Credit_Score": labels,
        "Prob_Poor": np.round(proba[:, 0], 4),
        "Prob_Standard": np.round(proba[:, 1], 4),
        "Prob_Good": np.round(proba[:, 2], 4),
        "Underwriting_Flow": flows,
    })

    STATE["last_batch_csv"] = out_df.to_csv(index=False, encoding="utf-8-sig")

    return {
        "total_rows": len(out_df),
        "elapsed_ms": elapsed_ms,
        "ms_per_row": round(elapsed_ms / max(1, len(out_df)), 3),
        "decision_mode": "Cost-Aware Bayes" if cost_aware_mode else "Standard Argmax",
        "dirty_audit": dirty_audit,
        "standard_label_counts": {k: int((out_df["Standard_Label"] == k).sum()) for k in ["Poor", "Standard", "Good"]},
        "label_counts": {k: int((out_df["Predicted_Credit_Score"] == k).sum()) for k in ["Poor", "Standard", "Good"]},
        "flow_counts": {k: int((out_df["Underwriting_Flow"] == k).sum()) for k in ["Luồng Đỏ", "Luồng Vàng", "Luồng Xanh"]},
        "preview": out_df.head(50).fillna("").to_dict(orient="records"),
    }


@app.post("/api/predict-batch")
async def predict_batch(
    file: UploadFile = File(...),
    cost_aware_mode: bool = Query(False, description="Bật chế độ Cost-Aware Bayes cho chấm điểm theo lô"),
) -> JSONResponse:
    content = await file.read()
    if len(content) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Tệp CSV vượt quá giới hạn 10 MB.")
    try:
        raw_df = pd.read_csv(io.BytesIO(content), low_memory=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể đọc tệp CSV: {exc}") from exc
    if raw_df.empty:
        raise HTTPException(status_code=400, detail="Tệp CSV rỗng.")
    return JSONResponse(_score_batch_df(raw_df, cost_aware_mode=cost_aware_mode))


@app.post("/api/predict-sample-batch")
def predict_sample_batch(
    cost_aware_mode: bool = Query(False, description="Bật chế độ Cost-Aware Bayes cho 50 hồ sơ mẫu"),
) -> JSONResponse:
    path = OUT_DIR / "sample_batch_50_dirty.csv"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Chưa có tệp sample_batch_50_dirty.csv.")
    raw_df = pd.read_csv(path, low_memory=False)
    return JSONResponse(_score_batch_df(raw_df, cost_aware_mode=cost_aware_mode))


@app.get("/api/download-last-batch")
def download_last_batch() -> StreamingResponse:
    csv_text = STATE.get("last_batch_csv")
    if not csv_text:
        raise HTTPException(status_code=404, detail="Chưa có kết quả batch nào để tải xuống.")
    return StreamingResponse(
        io.BytesIO(csv_text.encode("utf-8-sig")),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=credit_score_batch_results.csv"},
    )


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if FIG_DIR.exists():
    app.mount("/figures", StaticFiles(directory=str(FIG_DIR)), name="figures")
