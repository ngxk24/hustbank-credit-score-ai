let METADATA = null;
let CURRENT_GROUND_TRUTH = null; // { actual_label, customer_id, record_id } when loaded from Holdout
let SESSION_TESTS = 0;
let SESSION_HITS = 0;

// Tab navigation (synced across desktop sidebar and mobile tabs)
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const targetTab = btn.dataset.tab;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === targetTab);
    });
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    const panel = document.getElementById("tab-" + targetTab);
    if (panel) panel.classList.add("active");
  });
});

async function initDashboard() {
  try {
    const res = await fetch("/api/metrics");
    if (!res.ok) return;
    METADATA = await res.json();
    renderBenchmarkAndSLA();
    submitSingleForm(false);
  } catch (err) {
    console.error("Failed to load metrics:", err);
  }
}

function populateForm(profile) {
  const form = document.getElementById("single-form");
  Object.entries(profile).forEach(([k, v]) => {
    const el = form.elements[k];
    if (el) el.value = v;
  });
}

function loadPreset(clsName) {
  if (!METADATA || !METADATA.presets || !METADATA.presets[clsName]) return;
  CURRENT_GROUND_TRUTH = {
    actual_label: clsName,
    customer_id: "Preset Holdout",
    record_id: clsName,
  };
  populateForm(METADATA.presets[clsName]);
  submitSingleForm(true);
}

async function loadRandomHoldout() {
  const filterVal = document.getElementById("holdout-filter").value;
  const res = await fetch(`/api/random-test-case?label=${encodeURIComponent(filterVal)}`);
  if (!res.ok) return;
  const data = await res.json();
  CURRENT_GROUND_TRUTH = {
    actual_label: data.actual_label,
    customer_id: data.customer_id,
    record_id: data.record_id,
  };
  populateForm(data.profile);
  submitSingleForm(true);
}

function applyWhatIf(scenario) {
  const form = document.getElementById("single-form");
  CURRENT_GROUND_TRUTH = null; // Modified manually -> What-If simulation, no ground truth
  if (scenario === "shock_debt") {
    form.elements["Outstanding_Debt"].value = (Number(form.elements["Outstanding_Debt"].value) + 2500).toFixed(2);
    form.elements["Interest_Rate"].value = Math.min(34, Number(form.elements["Interest_Rate"].value) + 12);
    form.elements["Credit_Mix"].value = "Bad";
  } else if (scenario === "shock_delay") {
    form.elements["Delay_from_due_date"].value = Math.min(65, Number(form.elements["Delay_from_due_date"].value) + 25);
    form.elements["Num_of_Delayed_Payment"].value = Math.min(28, Number(form.elements["Num_of_Delayed_Payment"].value) + 10);
    form.elements["Payment_of_Min_Amount"].value = "Yes";
  } else if (scenario === "improve") {
    form.elements["Outstanding_Debt"].value = 420;
    form.elements["Interest_Rate"].value = 6;
    form.elements["Delay_from_due_date"].value = 2;
    form.elements["Num_of_Delayed_Payment"].value = 1;
    form.elements["Num_Credit_Inquiries"].value = 1;
    form.elements["Credit_Mix"].value = "Good";
    form.elements["Payment_of_Min_Amount"].value = "No";
    form.elements["Credit_History_Months"].value = 280;
  }
  submitSingleForm(false);
}

document.getElementById("single-form").addEventListener("input", () => {
  // If user edits any field manually, clear ground-truth comparison pill
  CURRENT_GROUND_TRUTH = null;
});

document.getElementById("single-form").addEventListener("submit", (e) => {
  e.preventDefault();
  submitSingleForm(false);
});

async function submitSingleForm(countTowardsSession = false) {
  const form = document.getElementById("single-form");
  const fd = new FormData(form);
  const payload = {};
  const numericFields = new Set([
    "Age", "Annual_Income", "Monthly_Inhand_Salary", "Num_Bank_Accounts",
    "Num_Credit_Card", "Interest_Rate", "Num_of_Loan", "Delay_from_due_date",
    "Num_of_Delayed_Payment", "Changed_Credit_Limit", "Num_Credit_Inquiries",
    "Outstanding_Debt", "Credit_Utilization_Ratio", "Credit_History_Months",
    "Total_EMI_per_month", "Amount_invested_monthly", "Monthly_Balance"
  ]);

  for (const [k, v] of fd.entries()) {
    payload[k] = numericFields.has(k) ? Number(v) : v;
  }
  payload.cost_aware_mode = document.getElementById("cost-aware-toggle").checked;

  const res = await fetch("/api/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json();
    document.getElementById("single-result-body").innerHTML = `<p style="color:red">Lỗi: ${err.detail}</p>`;
    return;
  }
  const data = await res.json();
  renderGroundTruthComparison(data.predicted_label, countTowardsSession);
  renderSingleResult(data);
}

function renderGroundTruthComparison(predictedLabel, countTowardsSession) {
  const slot = document.getElementById("gt-comparison-slot");
  if (!CURRENT_GROUND_TRUTH) {
    slot.innerHTML = "";
    return;
  }
  const isMatch = CURRENT_GROUND_TRUTH.actual_label === predictedLabel;
  if (countTowardsSession) {
    SESSION_TESTS += 1;
    if (isMatch) SESSION_HITS += 1;
    document.getElementById("session-score").textContent =
      `Phiên test Holdout: ${SESSION_HITS}/${SESSION_TESTS} đúng (${((SESSION_HITS / SESSION_TESTS) * 100).toFixed(0)}%)`;
  }
  slot.innerHTML = `
    <div class="gt-bar ${isMatch ? "match" : "miss"}">
      <span>Hồ sơ Holdout: ${CURRENT_GROUND_TRUTH.customer_id} (${CURRENT_GROUND_TRUTH.record_id}) | Nhãn thực tế: <u>${CURRENT_GROUND_TRUTH.actual_label}</u></span>
      <span>${isMatch ? "✓ DỰ ĐOÁN KHỚP CHÍNH XÁC" : "✗ DỰ ĐOÁN LỆCH NHÃN"}</span>
    </div>`;
}

function renderSingleResult(d) {
  const maxAbs = Math.max(...d.shap_top_factors.map((f) => Math.abs(f.shap_value)), 0.01);

  const shapRows = d.shap_top_factors
    .map((f) => {
      const pct = Math.min(48, (Math.abs(f.shap_value) / maxAbs) * 48);
      const cls = f.shap_value >= 0 ? "pos" : "neg";
      const sign = f.shap_value >= 0 ? "+" : "";
      return `
        <div class="shap-row">
          <div class="shap-name" title="${f.feature} = ${f.feature_value}">${f.label_vi}</div>
          <div class="shap-bar-wrap">
            <div class="shap-center"></div>
            <div class="shap-bar ${cls}" style="width:${pct.toFixed(1)}%"></div>
          </div>
          <div class="shap-val" style="color:${f.shap_value >= 0 ? "#1e8449" : "#c0392b"}">${sign}${f.shap_value.toFixed(3)}</div>
        </div>`;
    })
    .join("");

  const adviceHtml = d.recommendations.map((r) => `<li>${r}</li>`).join("");

  const stdLbl = d.standard_label || d.predicted_label;
  document.getElementById("single-result-body").innerHTML = `
    <div class="result-card ${d.predicted_label}">
      <div class="result-score">QUYẾT ĐỊNH: ${d.predicted_label.toUpperCase()} · NHÃN CHUẨN (ARGMAX): ${stdLbl.toUpperCase()}</div>
      <div class="result-flow">${d.flow_title}</div>
      <div class="result-meta">Chế độ: <strong>${d.decision_mode}</strong> | Thời gian suy luận và TreeSHAP: <strong>${d.latency_ms} ms</strong></div>
    </div>

    <div style="margin-bottom:13px;">
      ${["Good", "Standard", "Poor"]
        .map(
          (k) => `
        <div class="prob-row">
          <div class="prob-head"><span>Xác suất lớp ${k}</span><span>${(d.probabilities[k] * 100).toFixed(1)}%</span></div>
          <div class="prob-track"><div class="prob-fill ${k}" style="width:${(d.probabilities[k] * 100).toFixed(1)}%"></div></div>
        </div>`
        )
        .join("")}
    </div>

    <div class="kpi-strip">
      <div class="kpi-box"><div class="k-lbl">Tỷ lệ Nợ/Thu nhập (DTI)</div><div class="k-val">${d.financial_ratios.DTI_Ratio_Pct}%</div></div>
      <div class="kpi-box"><div class="k-lbl">Trả góp / Lương tháng</div><div class="k-val">${d.financial_ratios.EMI_to_Salary_Pct}%</div></div>
      <div class="kpi-box"><div class="k-lbl">Thu nhập / Chuẩn BLS</div><div class="k-val">${d.financial_ratios.Income_vs_BLS_Ratio}x</div></div>
      <div class="kpi-box"><div class="k-lbl">Lãi suất - Fed Rate</div><div class="k-val">+${d.financial_ratios.Interest_Spread_over_Fed}%</div></div>
    </div>

    <h3 style="font-size:0.9rem; color:#0f2942; margin:13px 0 7px;">Giải thích cục bộ TreeSHAP — Top 8 yếu tố quyết định lớp ${d.predicted_label}</h3>
    <div>${shapRows}</div>

    <h3 style="font-size:0.9rem; color:#0f2942; margin:13px 0 6px;">Hành động nghiệp vụ &amp; Khuyến nghị</h3>
    <p style="font-size:0.83rem; color:#34495e; margin-bottom:7px;">${d.flow_action}</p>
    <ul class="advice-list">${adviceHtml}</ul>
  `;
}

async function uploadBatch() {
  const fileInput = document.getElementById("batch-file");
  if (!fileInput.files.length) {
    alert("Vui lòng chọn tệp CSV trước khi bấm chạy.");
    return;
  }
  const fd = new FormData();
  fd.append("file", fileInput.files[0]);
  const res = await fetch("/api/predict-batch", { method: "POST", body: fd });
  if (!res.ok) {
    const err = await res.json();
    alert("Lỗi: " + err.detail);
    return;
  }
  renderBatchOutput(await res.json());
}

async function runSampleBatch() {
  const res = await fetch("/api/predict-sample-batch", { method: "POST" });
  if (!res.ok) {
    alert("Không thể chạy tập mẫu.");
    return;
  }
  renderBatchOutput(await res.json());
}

function renderBatchOutput(d) {
  document.getElementById("batch-output-card").style.display = "block";
  document.getElementById("btn-download-batch").style.display = "inline-flex";

  const da = d.dirty_audit || {};
  document.getElementById("batch-clean-kpis").innerHTML = `
    <div class="kpi-box clean-box"><div class="k-lbl">Ô thiếu (NaN) tự khôi phục</div><div class="k-val">${da.raw_null_cells ?? 0}</div></div>
    <div class="kpi-box clean-box"><div class="k-lbl">Ô dính ký tự rác '_'</div><div class="k-val">${da.underscore_cells ?? 0}</div></div>
    <div class="kpi-box clean-box"><div class="k-lbl">Chuỗi sentinel (!@9#%8, __10000__...)</div><div class="k-val">${da.sentinel_garbage_cells ?? 0}</div></div>
    <div class="kpi-box clean-box"><div class="k-lbl">Ngoại lai miền nghiệp vụ tự lọc</div><div class="k-val">${da.domain_outlier_cells ?? 0}</div></div>
  `;

  document.getElementById("batch-kpis").innerHTML = `
    <div class="kpi-box"><div class="k-lbl">Tổng hồ sơ xử lý</div><div class="k-val">${d.total_rows}</div></div>
    <div class="kpi-box"><div class="k-lbl">Tốc độ dọn + chấm</div><div class="k-val">${d.elapsed_ms} ms (${d.ms_per_row} ms/HS)</div></div>
    <div class="kpi-box"><div class="k-lbl">Good / Luồng Xanh</div><div class="k-val" style="color:#1e8449">${d.label_counts.Good} / ${d.flow_counts["Luồng Xanh"]}</div></div>
    <div class="kpi-box"><div class="k-lbl">Standard / Luồng Vàng</div><div class="k-val" style="color:#b9770e">${d.label_counts.Standard} / ${d.flow_counts["Luồng Vàng"]}</div></div>
    <div class="kpi-box"><div class="k-lbl">Poor / Luồng Đỏ</div><div class="k-val" style="color:#c0392b">${d.label_counts.Poor} / ${d.flow_counts["Luồng Đỏ"]}</div></div>
  `;

  const tbody = document.querySelector("#batch-table tbody");
  tbody.innerHTML = d.preview
    .map((r) => {
      const flowCls = r.Underwriting_Flow.includes("Xanh")
        ? "Xanh"
        : r.Underwriting_Flow.includes("Đỏ")
        ? "Do"
        : "Vang";
      return `<tr>
        <td>${r.ID}</td><td>${r.Customer_ID}</td><td>${r.Month}</td>
        <td>${r.Occupation_Cleaned}</td><td>${r.Outstanding_Debt_Cleaned}</td><td>${r.Interest_Rate_Cleaned}%</td>
        <td><span class="pill ${r.Predicted_Credit_Score}">${r.Predicted_Credit_Score}</span></td>
        <td>${(r.Prob_Poor * 100).toFixed(1)}%</td>
        <td>${(r.Prob_Standard * 100).toFixed(1)}%</td>
        <td>${(r.Prob_Good * 100).toFixed(1)}%</td>
        <td><span class="pill ${flowCls}">${r.Underwriting_Flow}</span></td>
      </tr>`;
    })
    .join("");
}

function renderBenchmarkAndSLA() {
  const bench = METADATA.benchmark_15 || [];
  const champ = bench.find((b) => b.Version === METADATA.champion_version) || bench[bench.length - 1];

  if (champ) {
    document.getElementById("hdr-model").textContent = `Champion: ${champ.Version} XGBoost`;
    document.getElementById("hdr-acc").textContent = `Acc: ${(champ.Accuracy * 100).toFixed(2)}%`;
    document.getElementById("hdr-auc").textContent = `ROC-AUC: ${champ.ROC_AUC_OvR}`;
  }

  const cv = METADATA.cv_5fold_summary || {};
  const bay = METADATA.cost_aware_bayes_metrics || {};
  document.getElementById("cv-kpis").innerHTML = `
    <div class="kpi-box"><div class="k-lbl">5-Fold Group CV (Accuracy)</div><div class="k-val">${cv.accuracy_mean ? (cv.accuracy_mean * 100).toFixed(2) + "% ± " + (cv.accuracy_std * 100).toFixed(2) + "%" : "--"}</div></div>
    <div class="kpi-box"><div class="k-lbl">5-Fold Group CV (Macro-F1)</div><div class="k-val">${cv.macro_f1_mean ?? "--"} ± ${cv.macro_f1_std ?? "--"}</div></div>
    <div class="kpi-box"><div class="k-lbl">5-Fold Group CV (ROC-AUC)</div><div class="k-val">${cv.auc_mean ?? "--"} ± ${cv.auc_std ?? "--"}</div></div>
    <div class="kpi-box"><div class="k-lbl">Giảm chi phí rủi ro (Cost-Aware)</div><div class="k-val" style="color:#1e8449">${bay["Cost_Opt_Reduction_vs_Naive_%"] ?? "--"}% (409,2 / 1k KH)</div></div>
  `;

  document.querySelector("#bench-table tbody").innerHTML = bench
    .map(
      (r) => `<tr class="${r.Version === METADATA.champion_version ? "highlight-champ" : ""}">
        <td>${r.STT}</td><td>${r.Version}</td><td>${r.Model_Name}</td><td>${r.Family}</td>
        <td><strong>${(r.Accuracy * 100).toFixed(2)}%</strong></td><td>${r.Macro_F1.toFixed(4)}</td><td>${r.Recall_Poor.toFixed(4)}</td>
        <td>${r.ROC_AUC_OvR.toFixed(4)}</td><td>${r.Expected_Cost_per_1000.toFixed(1)}</td><td>${r["Cost_Reduction_%"].toFixed(1)}%</td>
        <td>${r.Train_Time_s}</td><td>${r.Infer_ms_per_1000}</td><td>${r.Model_Size_MB}</td>
      </tr>`
    )
    .join("");

  const splits = METADATA.split_comparison || [];
  document.querySelector("#split-table tbody").innerHTML = splits
    .map(
      (s) => `<tr>
        <td><strong>${s.Split_Strategy}</strong></td><td>${s.Train_Rows.toLocaleString()}</td><td>${s.Test_Rows.toLocaleString()}</td>
        <td>${s.Customer_Overlap.toLocaleString()}</td><td>${(s.Accuracy * 100).toFixed(2)}%</td>
        <td>${s.Macro_F1.toFixed(4)}</td><td>${s.ROC_AUC_OvR.toFixed(4)}</td><td>${s.Recall_Poor.toFixed(4)}</td>
      </tr>`
    )
    .join("");

  if (champ) {
    const slaRows = [
      ["Độ chính xác trên khách hàng mới hoàn toàn (Accuracy)", ">= 70,00%", `${(champ.Accuracy * 100).toFixed(2)}% (5-Fold CV: ${(cv.accuracy_mean * 100).toFixed(2)}%)`, champ.Accuracy >= 0.70],
      ["Năng lực phân biệt tổng quát (ROC-AUC OvR)", ">= 0,8500", `${champ.ROC_AUC_OvR.toFixed(4)} (5-Fold CV: ${cv.auc_mean})`, champ.ROC_AUC_OvR >= 0.85],
      ["Cân bằng đa lớp trên KH mới (Macro F1-Score)", ">= 0,6800", `${champ.Macro_F1.toFixed(4)} (5-Fold CV: ${cv.macro_f1_mean})`, champ.Macro_F1 >= 0.68],
      ["Phát hiện rủi ro cao (Recall Poor — chế độ Cost-Aware)", ">= 75,00%", `${(bay.Cost_Opt_Recall_Poor * 100).toFixed(2)}% (Argmax: ${(champ.Recall_Poor * 100).toFixed(2)}%)`, bay.Cost_Opt_Recall_Poor >= 0.75],
      ["Giảm tổn thất kỳ vọng so với cơ sở (Cost-Aware Bayes)", ">= 40,0%", `${bay["Cost_Opt_Reduction_vs_Naive_%"]}% (758,1 -> ${bay.Cost_Opt_Expected_Cost_per_1000})`, bay["Cost_Opt_Reduction_vs_Naive_%"] >= 40],
      ["Tốc độ suy luận thời gian thực & kích thước gói", "< 50 ms & < 5 MB", `${champ.Infer_ms_per_sample} ms/HS (kèm SHAP ~38 ms) | Gói ${champ.Model_Size_MB} MB`, champ.Infer_ms_per_sample < 50 && champ.Model_Size_MB < 5],
      ["Khả năng giải trình quyết định tín dụng (Explainability)", "SHAP + Luật IF-THEN", "Top-8 TreeSHAP thời gian thực + Cây luật độ sâu 4", true],
    ];
    document.querySelector("#sla-table tbody").innerHTML = slaRows
      .map(
        ([name, req, val, ok]) => `<tr>
          <td><strong>${name}</strong></td><td>${req}</td><td>${val}</td>
          <td><span class="pill ${ok ? "Good" : "Standard"}">${ok ? "ĐẠT CHUẨN" : "CẦN THEO DÕI"}</span></td>
        </tr>`
      )
      .join("");
  }
}

initDashboard();
