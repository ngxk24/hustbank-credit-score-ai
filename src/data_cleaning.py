"""
Data Cleaning, Restoration, Feature Engineering, and Multi-Source Enrichment
for Credit Score Classification (Group 1 - MI4064).

Design guarantees ZERO cross-split data leakage:
- Row-level deterministic cleaning operates independently per row.
- Panel-level within-Customer_ID restoration operates ONLY inside the DataFrame
  passed in (call separately on Train and Test after GroupSplit by Customer_ID).
- Global statistical imputation & scaling are deferred to sklearn Pipelines fit on X_train.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent
EXTERNAL_DIR = PROJECT_ROOT / "external_data"

MONTH_MAP: Dict[str, int] = {
    "January": 1,
    "February": 2,
    "March": 3,
    "April": 4,
    "May": 5,
    "June": 6,
    "July": 7,
    "August": 8,
    "September": 9,
    "October": 10,
    "November": 11,
    "December": 12,
}

TARGET_MAP: Dict[str, int] = {"Poor": 0, "Standard": 1, "Good": 2}
INV_TARGET_MAP: Dict[int, str] = {v: k for k, v in TARGET_MAP.items()}

LOAN_TYPES: List[str] = [
    "Auto Loan",
    "Credit-Builder Loan",
    "Debt Consolidation Loan",
    "Home Equity Loan",
    "Mortgage Loan",
    "Not Specified",
    "Payday Loan",
    "Personal Loan",
    "Student Loan",
]

CREDIT_MIX_MAP: Dict[str, float] = {"Bad": 0.0, "Standard": 1.0, "Good": 2.0}
SPEND_LEVEL_MAP: Dict[str, float] = {"Low_spent": 0.0, "High_spent": 1.0}
PAYMENT_SIZE_MAP: Dict[str, float] = {
    "Small_value_payments": 0.0,
    "Medium_value_payments": 1.0,
    "Large_value_payments": 2.0,
}

VALID_OCCUPATIONS = {
    "Accountant",
    "Architect",
    "Developer",
    "Doctor",
    "Engineer",
    "Entrepreneur",
    "Journalist",
    "Lawyer",
    "Manager",
    "Mechanic",
    "Media_Manager",
    "Musician",
    "Scientist",
    "Teacher",
    "Writer",
}

STR_NUMERIC_COLS = [
    "Age",
    "Annual_Income",
    "Num_of_Loan",
    "Num_of_Delayed_Payment",
    "Changed_Credit_Limit",
    "Outstanding_Debt",
    "Amount_invested_monthly",
    "Monthly_Balance",
]

# Domain-valid ranges (verified from EDA on 100,000 rows of train.csv)
DOMAIN_BOUNDS: Dict[str, Tuple[Optional[float], Optional[float]]] = {
    "Age": (14.0, 100.0),
    "Annual_Income": (1000.0, 180000.0),
    "Monthly_Inhand_Salary": (100.0, 20000.0),
    "Num_Bank_Accounts": (0.0, 11.0),
    "Num_Credit_Card": (0.0, 11.0),
    "Interest_Rate": (1.0, 34.0),
    "Num_of_Loan": (0.0, 9.0),
    "Num_of_Delayed_Payment": (0.0, 28.0),
    "Num_Credit_Inquiries": (0.0, 17.0),
    "Total_EMI_per_month": (0.0, 1800.0),
    "Amount_invested_monthly": (0.0, 5000.0),
    "Monthly_Balance": (0.0, 2500.0),
}

# Static / semi-static customer columns restorable within each Customer_ID
STATIC_NUMERIC_COLS = [
    "Age",
    "Annual_Income",
    "Monthly_Inhand_Salary",
    "Num_Bank_Accounts",
    "Num_Credit_Card",
    "Interest_Rate",
    "Num_of_Loan",
    "Outstanding_Debt",
    "Total_EMI_per_month",
]

SEMI_DYNAMIC_NUMERIC_COLS = [
    "Num_of_Delayed_Payment",
    "Changed_Credit_Limit",
    "Num_Credit_Inquiries",
    "Amount_invested_monthly",
    "Monthly_Balance",
]

STATIC_CATEGORICAL_COLS = [
    "Occupation",
    "Credit_Mix",
    "Payment_of_Min_Amount",
    "Type_of_Loan",
]


def _parse_credit_history_age(series: pd.Series) -> pd.Series:
    """Parse '22 Years and 1 Months' -> 265.0 months (vectorized regex)."""
    extracted = series.astype(str).str.extract(r"(\d+)\s+Years\s+and\s+(\d+)\s+Months")
    years = pd.to_numeric(extracted[0], errors="coerce")
    months = pd.to_numeric(extracted[1], errors="coerce")
    return years * 12.0 + months


def _strip_numeric(series: pd.Series, sentinel_patterns: Optional[List[str]] = None) -> pd.Series:
    """Clean trailing underscores and sentinel garbage strings, convert to numeric."""
    s = series.astype(str).str.strip()
    if sentinel_patterns:
        for pat in sentinel_patterns:
            s = s.where(~s.str.contains(pat, regex=False, na=False), np.nan)
    s = s.replace({"_": np.nan, "nan": np.nan, "None": np.nan, "": np.nan})
    s = s.str.replace("_", "", regex=False)
    return pd.to_numeric(s, errors="coerce")


def _fast_group_mode(df: pd.DataFrame, group_col: str, target_col: str) -> pd.Series:
    """Fast vectorized per-customer mode imputation (avoids slow groupby.apply)."""
    valid = df[[group_col, target_col]].dropna()
    if valid.empty:
        return df[target_col]
    counts = valid.groupby([group_col, target_col], sort=False).size().reset_index(name="_cnt")
    modes = counts.sort_values("_cnt", ascending=False).drop_duplicates(group_col)
    mode_map = modes.set_index(group_col)[target_col]
    return df[target_col].fillna(df[group_col].map(mode_map))


def _restore_within_customer(df: pd.DataFrame) -> pd.DataFrame:
    """
    Restore missing/corrupted values using ONLY other records of the SAME Customer_ID
    within the given DataFrame. Safe when df is a single split (Train or Test) or single row.
    """
    if "Customer_ID" not in df.columns or df["Customer_ID"].nunique() == len(df):
        return df

    df = df.copy()

    # 1. Static numeric features: fill NaN with per-customer median
    for col in STATIC_NUMERIC_COLS:
        if col in df.columns and df[col].isna().any():
            med = df.groupby("Customer_ID", sort=False)[col].transform("median")
            df[col] = df[col].fillna(med)

    # 2. Semi-dynamic numeric features: interpolate along Month order within customer, then median
    if "Month_Num" in df.columns:
        orig_index = df.index
        df = df.sort_values(["Customer_ID", "Month_Num"])

        # Credit_History_Months increases by +1 month per consecutive calendar month
        if "Credit_History_Months" in df.columns and df["Credit_History_Months"].isna().any():
            # Anchor = Credit_History_Months - Month_Num is constant per customer!
            anchor = df["Credit_History_Months"] - df["Month_Num"]
            anchor_med = anchor.groupby(df["Customer_ID"], sort=False).transform("median")
            df["Credit_History_Months"] = df["Credit_History_Months"].fillna(
                anchor_med + df["Month_Num"]
            )

        for col in SEMI_DYNAMIC_NUMERIC_COLS:
            if col in df.columns and df[col].isna().any():
                med = df.groupby("Customer_ID", sort=False)[col].transform("median")
                df[col] = df[col].fillna(med)

        df = df.loc[orig_index]

    # 3. Static categorical features: fill NaN with per-customer mode
    for col in STATIC_CATEGORICAL_COLS:
        if col in df.columns and df[col].isna().any():
            df[col] = _fast_group_mode(df, "Customer_ID", col)

    # 4. Payment_Behaviour split columns: per-customer mode if missing
    for col in ["Spend_Level_Num", "Payment_Size_Num"]:
        if col in df.columns and df[col].isna().any():
            df[col] = _fast_group_mode(df, "Customer_ID", col)

    return df


def _load_external_tables() -> Tuple[pd.DataFrame, pd.DataFrame]:
    bls_path = EXTERNAL_DIR / "bls_occupation_benchmarks.csv"
    fred_path = EXTERNAL_DIR / "macro_monthly_fred_2022.csv"
    bls = pd.read_csv(bls_path)[["Occupation", "BLS_Median_Annual_Wage_USD", "Income_Stability_Score"]]
    fred = pd.read_csv(fred_path)[["Month", "US_Unemployment_Rate_Pct", "Fed_Funds_Rate_Pct"]]
    return bls, fred


CAUSAL_TRACKED_COLS = [
    "Delay_from_due_date",
    "Num_of_Delayed_Payment",
    "Credit_Utilization_Ratio",
    "Monthly_Balance",
    "Num_Credit_Inquiries",
    "Changed_Credit_Limit",
    "Outstanding_Debt",
    "Interest_Rate",
]


def add_causal_history_features(df: pd.DataFrame) -> pd.DataFrame:
    """
    Add strictly causal (months <= t) expanding customer history features within each Customer_ID.
    Guarantees ZERO cross-customer leakage and ZERO future-time leakage.
    For single-row inputs without multi-month history, falls back cleanly to current values & diff=0.
    """
    d = df.copy()
    has_panel = "Customer_ID" in d.columns and d["Customer_ID"].nunique() < len(d)
    if has_panel:
        orig_idx = d.index
        d = d.sort_values(["Customer_ID", "Month_Num"])
        g = d.groupby("Customer_ID", sort=False)
        for col in CAUSAL_TRACKED_COLS:
            d[f"{col}_cummean"] = g[col].expanding().mean().reset_index(level=0, drop=True)
            d[f"{col}_cummax"] = g[col].expanding().max().reset_index(level=0, drop=True)
            d[f"{col}_cummin"] = g[col].expanding().min().reset_index(level=0, drop=True)
            d[f"{col}_diff1"] = g[col].diff().fillna(0.0)
        d["Obs_Count_So_Far"] = (g.cumcount() + 1).astype(float)
        return d.loc[orig_idx]
    else:
        for col in CAUSAL_TRACKED_COLS:
            d[f"{col}_cummean"] = d[col]
            d[f"{col}_cummax"] = d[col]
            d[f"{col}_cummin"] = d[col]
            d[f"{col}_diff1"] = 0.0
        d["Obs_Count_So_Far"] = 1.0
        return d


def clean_credit_dataframe(
    raw_df: pd.DataFrame,
    mode: str = "enriched",
    apply_customer_restore: bool = True,
) -> pd.DataFrame:
    """
    Clean and engineer features for Credit Score data.

    Parameters
    ----------
    raw_df : pd.DataFrame
        Raw dataframe with Kaggle schema (train.csv, test.csv, or single web input).
    mode : {'basic', 'advanced', 'enriched', 'causal'}
        - 'basic': Minimal syntax cleaning only (for Baseline A 1.0).
        - 'advanced': Full domain cleaning + within-Customer_ID restoration + Feature Engineering.
        - 'enriched': 'advanced' + Multi-source enrichment (BLS OEWS + FRED 2022).
        - 'causal': 'enriched' + Strictly causal expanding customer history (months <= t).
    apply_customer_restore : bool
        Whether to run within-Customer_ID restoration (automatically skipped for 1-row inputs).
    """
    assert mode in {"basic", "advanced", "enriched", "causal"}, f"Unsupported mode: {mode}"
    df = raw_df.copy()

    # 1. Month number
    if "Month" in df.columns:
        df["Month_Num"] = df["Month"].map(MONTH_MAP).fillna(1).astype(float)
    else:
        df["Month_Num"] = 1.0

    # 2. Clean numeric-as-string columns & sentinel values
    if "Age" in df.columns:
        df["Age"] = _strip_numeric(df["Age"])
    if "Annual_Income" in df.columns:
        df["Annual_Income"] = _strip_numeric(df["Annual_Income"])
    if "Num_of_Loan" in df.columns:
        df["Num_of_Loan"] = _strip_numeric(df["Num_of_Loan"])
    if "Num_of_Delayed_Payment" in df.columns:
        df["Num_of_Delayed_Payment"] = _strip_numeric(df["Num_of_Delayed_Payment"])
    if "Changed_Credit_Limit" in df.columns:
        df["Changed_Credit_Limit"] = _strip_numeric(df["Changed_Credit_Limit"])
    if "Outstanding_Debt" in df.columns:
        df["Outstanding_Debt"] = _strip_numeric(df["Outstanding_Debt"])
    if "Amount_invested_monthly" in df.columns:
        df["Amount_invested_monthly"] = _strip_numeric(
            df["Amount_invested_monthly"], sentinel_patterns=["__10000__"]
        )
    if "Monthly_Balance" in df.columns:
        df["Monthly_Balance"] = _strip_numeric(
            df["Monthly_Balance"], sentinel_patterns=["-3333"]
        )

    # Ensure already-numeric columns are float
    for col in [
        "Monthly_Inhand_Salary",
        "Num_Bank_Accounts",
        "Num_Credit_Card",
        "Interest_Rate",
        "Delay_from_due_date",
        "Num_Credit_Inquiries",
        "Credit_Utilization_Ratio",
        "Total_EMI_per_month",
    ]:
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce")

    # 3. Parse Credit_History_Age
    if "Credit_History_Months" not in df.columns:
        if "Credit_History_Age" in df.columns:
            df["Credit_History_Months"] = _parse_credit_history_age(df["Credit_History_Age"])
        else:
            df["Credit_History_Months"] = np.nan

    # 4. Clean categorical garbage placeholders
    if "Occupation" in df.columns:
        df["Occupation"] = df["Occupation"].where(df["Occupation"].isin(VALID_OCCUPATIONS), np.nan)
    if "Credit_Mix" in df.columns:
        df["Credit_Mix"] = df["Credit_Mix"].replace({"_": np.nan, "": np.nan})
    if "Payment_Behaviour" in df.columns:
        df["Payment_Behaviour"] = df["Payment_Behaviour"].replace({"!@9#%8": np.nan, "": np.nan})
    if "Payment_of_Min_Amount" in df.columns:
        df["Payment_of_Min_Amount"] = df["Payment_of_Min_Amount"].replace({"": np.nan})

    # Basic mode stops before domain outlier masking, customer restoration, and FE
    if mode == "basic":
        return df

    # 5. Domain outlier filtering (set physically impossible values to NaN for restoration)
    for col, (lo, hi) in DOMAIN_BOUNDS.items():
        if col in df.columns:
            if lo is not None:
                df.loc[df[col] < lo, col] = np.nan
            if hi is not None:
                df.loc[df[col] > hi, col] = np.nan

    # Keep early payment indicator before clipping negative delay
    if "Delay_from_due_date" in df.columns:
        df["Paid_Early_Flag"] = (df["Delay_from_due_date"] < 0).astype(float)
        df["Delay_from_due_date"] = df["Delay_from_due_date"].clip(lower=0.0)

    # Parse Payment_Behaviour into two ordinal dimensions before restoration
    if "Payment_Behaviour" in df.columns:
        pb = df["Payment_Behaviour"].astype(str)
        df["Spend_Level_Num"] = np.where(
            pb.str.startswith("High_spent"),
            1.0,
            np.where(pb.str.startswith("Low_spent"), 0.0, np.nan),
        )
        df["Payment_Size_Num"] = np.where(
            pb.str.contains("Large_value", na=False),
            2.0,
            np.where(
                pb.str.contains("Medium_value", na=False),
                1.0,
                np.where(pb.str.contains("Small_value", na=False), 0.0, np.nan),
            ),
        )

    # Normalize Type_of_Loan: NaN corresponds to Num_of_Loan == 0 ("No Loan")
    if "Type_of_Loan" in df.columns:
        df["Type_of_Loan"] = df["Type_of_Loan"].fillna("No Loan")

    # 6. Within-Customer_ID panel restoration (only within the passed DataFrame!)
    if apply_customer_restore:
        df = _restore_within_customer(df)

    # Fallback: fill Monthly_Inhand_Salary from Annual_Income / 12 if still missing (and vice versa)
    if "Monthly_Inhand_Salary" in df.columns and "Annual_Income" in df.columns:
        df["Monthly_Inhand_Salary"] = df["Monthly_Inhand_Salary"].fillna(df["Annual_Income"] / 12.0)
        df["Annual_Income"] = df["Annual_Income"].fillna(df["Monthly_Inhand_Salary"] * 12.0)

    # 7. Feature Engineering (Financial ratios, ordinal encodings, loan breakdown)
    df["Credit_Mix_Num"] = df["Credit_Mix"].map(CREDIT_MIX_MAP)

    # Loan breakdown (count occurrences of each loan type in Type_of_Loan string)
    loan_str = df["Type_of_Loan"].fillna("No Loan").astype(str)
    for ltype in LOAN_TYPES:
        col_name = "Loan_" + re.sub(r"[^A-Za-z0-9]+", "_", ltype).strip("_")
        df[col_name] = loan_str.str.count(re.escape(ltype)).astype(float)
    df["Has_No_Loan"] = (loan_str == "No Loan").astype(float)
    df["Has_Payday_Loan"] = (df["Loan_Payday_Loan"] > 0).astype(float)

    # Financial health ratios (epsilon avoids divide-by-zero)
    eps = 1.0
    df["DTI_Ratio"] = df["Outstanding_Debt"] / (df["Annual_Income"] + eps)
    df["EMI_to_Salary_Ratio"] = df["Total_EMI_per_month"] / (df["Monthly_Inhand_Salary"] + eps)
    df["Invest_to_Salary_Ratio"] = df["Amount_invested_monthly"] / (df["Monthly_Inhand_Salary"] + eps)
    df["Balance_to_Salary_Ratio"] = df["Monthly_Balance"] / (df["Monthly_Inhand_Salary"] + eps)
    df["Delay_Severity"] = df["Delay_from_due_date"] * df["Num_of_Delayed_Payment"]
    df["Debt_per_Loan"] = df["Outstanding_Debt"] / (df["Num_of_Loan"] + 1.0)
    df["Debt_per_Card"] = df["Outstanding_Debt"] / (df["Num_Credit_Card"] + 1.0)
    df["Salary_vs_Annual_Gap"] = (df["Annual_Income"] / 12.0) - df["Monthly_Inhand_Salary"]
    df["Interest_x_Debt"] = df["Interest_Rate"] * df["Outstanding_Debt"] / 100.0
    df["Total_Credit_Lines"] = df["Num_Bank_Accounts"] + df["Num_Credit_Card"] + df["Num_of_Loan"]
    df["Net_Cashflow_Est"] = (
        df["Monthly_Inhand_Salary"]
        - df["Total_EMI_per_month"]
        - df["Amount_invested_monthly"]
    )

    # 8. Multi-source external enrichment (BLS OEWS + FRED 2022)
    if mode in {"enriched", "causal"}:
        bls, fred = _load_external_tables()
        df = df.merge(bls, on="Occupation", how="left")
        if "Month" in df.columns:
            df = df.merge(fred, on="Month", how="left")
        else:
            df["US_Unemployment_Rate_Pct"] = 3.6
            df["Fed_Funds_Rate_Pct"] = 1.68

        df["Income_vs_BLS_Ratio"] = df["Annual_Income"] / (df["BLS_Median_Annual_Wage_USD"] + eps)
        df["Interest_Spread_over_Fed"] = df["Interest_Rate"] - df["Fed_Funds_Rate_Pct"]

    # 9. Strictly causal expanding history features (months <= t within each customer)
    if mode == "causal":
        df = add_causal_history_features(df)

    return df


def get_feature_columns(mode: str = "enriched") -> Tuple[List[str], List[str]]:
    """Return (numeric_features, categorical_features) for each pipeline mode."""
    basic_num = [
        "Age",
        "Annual_Income",
        "Monthly_Inhand_Salary",
        "Num_Bank_Accounts",
        "Num_Credit_Card",
        "Interest_Rate",
        "Num_of_Loan",
        "Delay_from_due_date",
        "Num_of_Delayed_Payment",
        "Changed_Credit_Limit",
        "Num_Credit_Inquiries",
        "Outstanding_Debt",
        "Credit_Utilization_Ratio",
        "Credit_History_Months",
        "Total_EMI_per_month",
        "Amount_invested_monthly",
        "Monthly_Balance",
        "Month_Num",
    ]
    basic_cat = [
        "Occupation",
        "Credit_Mix",
        "Payment_of_Min_Amount",
        "Payment_Behaviour",
    ]
    if mode == "basic":
        return basic_num, basic_cat

    loan_cols = [
        "Loan_" + re.sub(r"[^A-Za-z0-9]+", "_", ltype).strip("_")
        for ltype in LOAN_TYPES
    ]
    adv_num = basic_num + [
        "Paid_Early_Flag",
        "Credit_Mix_Num",
        "Spend_Level_Num",
        "Payment_Size_Num",
        "Has_No_Loan",
        "Has_Payday_Loan",
        "DTI_Ratio",
        "EMI_to_Salary_Ratio",
        "Invest_to_Salary_Ratio",
        "Balance_to_Salary_Ratio",
        "Delay_Severity",
        "Debt_per_Loan",
        "Debt_per_Card",
        "Salary_vs_Annual_Gap",
        "Interest_x_Debt",
        "Total_Credit_Lines",
        "Net_Cashflow_Est",
    ] + loan_cols

    adv_cat = [
        "Occupation",
        "Payment_of_Min_Amount",
    ]

    if mode == "advanced":
        return adv_num, adv_cat

    enriched_num = adv_num + [
        "BLS_Median_Annual_Wage_USD",
        "Income_Stability_Score",
        "US_Unemployment_Rate_Pct",
        "Fed_Funds_Rate_Pct",
        "Income_vs_BLS_Ratio",
        "Interest_Spread_over_Fed",
    ]
    if mode == "enriched":
        return enriched_num, adv_cat

    causal_num = enriched_num + [
        f"{col}_{suf}"
        for col in CAUSAL_TRACKED_COLS
        for suf in ("cummean", "cummax", "cummin", "diff1")
    ] + ["Obs_Count_So_Far"]
    return causal_num, adv_cat
