/* HUSTBank Digital Credit — Tier-1 Fintech Bento Portal
 * Inspired by Credit Karma, Chase Credit Journey, Capital One CreditWise & Experian.
 * Powered 100% by real Champion Model XGBoost I 1.1 + Live TreeSHAP via FastAPI.
 */

let PORTAL_META = null;
let LAST_PAYLOAD = null;
let LAST_RESULT = null;
let SIM_TIMER = null;
let CURRENCY = "USD"; // "USD" or "VND"
let ACTIVE_PRESET = null;
const USD_TO_VND = 25400;
const HISTORY_KEY = "hustbank_credit_history_v2";

const OCC_VI = {
  Accountant: "Kế toán", Architect: "Kiến trúc sư", Developer: "Lập trình viên",
  Doctor: "Bác sĩ", Engineer: "Kỹ sư", Entrepreneur: "Doanh nhân",
  Journalist: "Nhà báo", Lawyer: "Luật sư", Manager: "Quản lý",
  Mechanic: "Cơ khí", Media_Manager: "QL Truyền thông", Musician: "Nghệ sĩ",
  Scientist: "Nhà khoa học", Teacher: "Giáo viên", Writer: "Nhà văn",
};

const TIER_VI = {
  Good: "TỐT (GOOD)",
  Standard: "TIÊU CHUẨN (STANDARD)",
  Poor: "RỦI RO CAO (POOR)",
};

const MONTH_VI = {
  January: "Tháng 1", February: "Tháng 2", March: "Tháng 3", April: "Tháng 4",
  May: "Tháng 5", June: "Tháng 6", July: "Tháng 7", August: "Tháng 8",
  September: "Tháng 9", October: "Tháng 10", November: "Tháng 11", December: "Tháng 12",
};

// ===== SECURITY: XSS ESCAPING =====
function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ===== CURRENCY FORMATTING =====
function fmtMoney(usdVal, compactVnd = false) {
  const num = Number(usdVal) || 0;
  if (CURRENCY === "VND") {
    const vnd = Math.round(num * USD_TO_VND);
    if (compactVnd && vnd >= 1_000_000) {
      const tr = (vnd / 1_000_000).toFixed(vnd >= 100_000_000 ? 0 : 1).replace(".", ",");
      return `${tr} triệu ₫`;
    }
    return `${vnd.toLocaleString("vi-VN")} ₫`;
  }
  return `${Math.round(num).toLocaleString("vi-VN")} USD`;
}

function setCurrency(curr) {
  CURRENCY = curr;
  document.getElementById("curr-usd").classList.toggle("active", curr === "USD");
  document.getElementById("curr-vnd").classList.toggle("active", curr === "VND");
  if (LAST_PAYLOAD && LAST_RESULT) {
    renderAllViews(false);
  }
  renderHistory();
}

// ===== VIEW & STEPPER NAVIGATION =====
function switchView(viewName) {
  document.querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewName);
  });
  document.querySelectorAll(".view-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `view-${viewName}`);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function goStep(stepNum) {
  document.querySelectorAll(".step-tab").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.step) === stepNum);
  });
  document.querySelectorAll(".step-pane").forEach((p) => {
    p.classList.toggle("active", p.id === `step-${stepNum}`);
  });
}

// ===== LOAN CHIPS =====
function syncLoanHiddenInputs() {
  const selected = Array.from(document.querySelectorAll("#loan-chips .loan-chip.selected"))
    .map((el) => el.dataset.loan);
  document.getElementById("type-of-loan-hidden").value = selected.length ? selected.join(", ") : "No Loan";
  document.getElementById("num-of-loan-hidden").value = selected.length;
}

document.querySelectorAll("#loan-chips .loan-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    chip.classList.toggle("selected");
    syncLoanHiddenInputs();
  });
});

function setLoanChipsFromString(loanStr) {
  const s = String(loanStr || "");
  document.querySelectorAll("#loan-chips .loan-chip").forEach((chip) => {
    chip.classList.toggle("selected", s.includes(chip.dataset.loan));
  });
  syncLoanHiddenInputs();
}

// ===== SYNC COST-AWARE SWITCHES ACROSS VIEWS =====
function syncCostAware(checked) {
  const ov = document.getElementById("ov-cost-aware");
  const fm = document.getElementById("portal-cost-aware");
  if (ov) ov.checked = checked;
  if (fm) fm.checked = checked;
  runAssessment(false, false);
}

// ===== VALIDATION ACROSS ALL 3 WIZARD STEPS =====
const FIELD_RULES = [
  { name: "Age", step: 1, label: "Độ tuổi", min: 14, max: 100 },
  { name: "Annual_Income", step: 1, label: "Tổng thu nhập năm", min: 0, max: 5_000_000 },
  { name: "Monthly_Inhand_Salary", step: 1, label: "Lương thực nhận hàng tháng", min: 0, max: 500_000 },
  { name: "Monthly_Balance", step: 1, label: "Số dư cuối tháng", min: 0, max: 500_000 },
  { name: "Amount_invested_monthly", step: 1, label: "Đầu tư hàng tháng", min: 0, max: 500_000 },
  { name: "Num_Bank_Accounts", step: 2, label: "Số tài khoản ngân hàng", min: 0, max: 20 },
  { name: "Num_Credit_Card", step: 2, label: "Số thẻ tín dụng", min: 0, max: 20 },
  { name: "Total_EMI_per_month", step: 2, label: "Tổng trả góp EMI", min: 0, max: 100_000 },
  { name: "Credit_Utilization_Ratio", step: 2, label: "Tỷ lệ sử dụng hạn mức", min: 0, max: 100 },
  { name: "Outstanding_Debt", step: 3, label: "Tổng dư nợ hiện tại", min: 0, max: 1_000_000 },
  { name: "Interest_Rate", step: 3, label: "Lãi suất vay bình quân", min: 0, max: 50 },
  { name: "Delay_from_due_date", step: 3, label: "Số ngày chậm thanh toán", min: 0, max: 90 },
  { name: "Num_of_Delayed_Payment", step: 3, label: "Tổng số lần thanh toán chậm", min: 0, max: 40 },
  { name: "Num_Credit_Inquiries", step: 3, label: "Số lượt tra cứu CIC", min: 0, max: 30 },
  { name: "Changed_Credit_Limit", step: 3, label: "Biến động hạn mức gần đây", min: -20, max: 50 },
];

function showFormError(msg) {
  const el = document.getElementById("form-error-banner");
  if (!msg) {
    el.className = "alert-banner";
    el.textContent = "";
    return;
  }
  el.className = "alert-banner error";
  el.textContent = msg;
}

function validateWizardForm() {
  showFormError("");
  const form = document.getElementById("portal-form");
  form.querySelectorAll(".input-invalid").forEach((el) => el.classList.remove("input-invalid"));

  for (const rule of FIELD_RULES) {
    const input = form.elements[rule.name];
    if (!input) continue;
    const raw = String(input.value).trim();
    const val = Number(raw);
    if (raw === "" || Number.isNaN(val) || val < rule.min || val > rule.max) {
      goStep(rule.step);
      input.classList.add("input-invalid");
      input.focus();
      showFormError(
        `Bước ${rule.step} — "${rule.label}" không hợp lệ. Vui lòng nhập số trong khoảng [${rule.min} – ${rule.max}].`
      );
      return false;
    }
  }

  const yrsEl = document.getElementById("hist-years");
  const mosEl = document.getElementById("hist-months");
  const yrs = Number(yrsEl.value);
  const mos = Number(mosEl.value);
  if (Number.isNaN(yrs) || yrs < 0 || yrs > 49 || Number.isNaN(mos) || mos < 0 || mos > 11 || yrs * 12 + mos > 600) {
    goStep(3);
    yrsEl.classList.add("input-invalid");
    showFormError("Bước 3 — Lịch sử tín dụng không hợp lệ (tối đa 50 năm / 600 tháng, tháng lẻ từ 0–11).");
    return false;
  }
  return true;
}

// ===== BUILD PAYLOAD =====
function buildPayloadFromForm() {
  syncLoanHiddenInputs();
  const fd = new FormData(document.getElementById("portal-form"));
  const numericFields = new Set([
    "Age", "Annual_Income", "Monthly_Inhand_Salary", "Num_Bank_Accounts", "Num_Credit_Card",
    "Interest_Rate", "Num_of_Loan", "Delay_from_due_date", "Num_of_Delayed_Payment",
    "Changed_Credit_Limit", "Num_Credit_Inquiries", "Outstanding_Debt", "Credit_Utilization_Ratio",
    "Total_EMI_per_month", "Amount_invested_monthly", "Monthly_Balance",
  ]);
  const payload = {};
  for (const [k, v] of fd.entries()) {
    payload[k] = numericFields.has(k) ? Number(v) : v;
  }
  const yrs = Number(document.getElementById("hist-years").value) || 0;
  const mos = Number(document.getElementById("hist-months").value) || 0;
  payload.Credit_History_Months = Math.min(600, yrs * 12 + mos);
  payload.cost_aware_mode = document.getElementById("ov-cost-aware").checked;
  return payload;
}

// ===== SCORE & OFFER HELPERS =====
function probsToVisualScore(probs) {
  const idx01 = 0.0 * probs.Poor + 0.52 * probs.Standard + 1.0 * probs.Good;
  return Math.round(300 + 550 * idx01);
}

function getScoreBand(score) {
  if (score >= 800) return { label: "XUẤT SẮC", color: "#059669" };
  if (score >= 740) return { label: "RẤT TỐT", color: "#10b981" };
  if (score >= 670) return { label: "TỐT", color: "#d97706" };
  if (score >= 580) return { label: "TRUNG BÌNH", color: "#ea580c" };
  return { label: "KÉM", color: "#dc2626" };
}

function estimateOffer(label, salary, flowCode) {
  const sal = Math.max(500, Number(salary) || 3000);
  if (label === "Good") {
    const limitUsd = Math.round((sal * 5) / 500) * 500;
    const isGreen = flowCode === "GREEN";
    return {
      cardClass: "platinum",
      cardTier: "PLATINUM SIGNATURE",
      limitUsd,
      limitSuffix: "",
      aprText: "7,9% – 10,5%/năm",
      oddsLabel: isGreen ? "Tỷ lệ duyệt: Rất cao (Luồng Xanh)" : "Tỷ lệ duyệt: Cao · Cần sao kê (Luồng Vàng)",
      headline: isGreen
        ? "Đủ điều kiện Phê duyệt Tự động & Hạn mức Ưu tiên"
        : "Đạt hạng Tốt — Xác minh nhanh sao kê thu nhập",
    };
  }
  if (label === "Standard") {
    const limitUsd = Math.round((sal * 2.5) / 250) * 250;
    return {
      cardClass: "gold",
      cardTier: "CLASSIC GOLD",
      limitUsd,
      limitSuffix: "",
      aprText: "13,5% – 16,9%/năm",
      oddsLabel: "Tỷ lệ duyệt: Tiêu chuẩn (Luồng Vàng)",
      headline: "Đề xuất gói Hạn mức Tiêu chuẩn Classic Gold",
    };
  }
  const limitUsd = Math.min(1500, Math.round((sal * 0.5) / 100) * 100);
  return {
    cardClass: "secured",
    cardTier: "SECURED CREDIT BUILDER",
    limitUsd,
    limitSuffix: " (Ký quỹ)",
    aprText: "Theo TSBĐ",
    oddsLabel: "Cảnh báo rủi ro cao (Luồng Đỏ)",
    headline: "Thẩm định chuyên sâu / Đề xuất thẻ ký quỹ xây điểm",
  };
}

// ===== 5-SEGMENT EXPERIAN / CREDIT KARMA SVG GAUGE =====
function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
}

function describeArc(cx, cy, r, startDeg, endDeg) {
  // Angles: 180 (left) -> 0 (right)
  const p1 = polarToCartesian(cx, cy, r, startDeg);
  const p2 = polarToCartesian(cx, cy, r, endDeg);
  return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} A ${r} ${r} 0 0 1 ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
}

function renderFiveBandGauge(score, label) {
  const cx = 160, cy = 142, r = 112;
  const band = getScoreBand(score);
  // 5 FICO/Experian proportional segments across 180deg -> 0deg (with subtle 2.5deg gaps)
  const segments = [
    { lo: 300, hi: 579, color: "#ef4444" }, // Poor
    { lo: 580, hi: 669, color: "#f97316" }, // Fair
    { lo: 670, hi: 739, color: "#eab308" }, // Good
    { lo: 740, hi: 799, color: "#10b981" }, // Very Good
    { lo: 800, hi: 850, color: "#059669" }, // Exceptional
  ];

  const toAngle = (s) => 180 - ((Math.max(300, Math.min(850, s)) - 300) / 550) * 180;
  const paths = segments.map((seg, i) => {
    const aStart = toAngle(seg.lo) - (i === 0 ? 0 : 1.6);
    const aEnd = toAngle(seg.hi) + (i === segments.length - 1 ? 0 : 1.6);
    return `<path d="${describeArc(cx, cy, r, aStart, aEnd)}" fill="none" stroke="${seg.color}" stroke-width="16" stroke-linecap="round" opacity="0.92"/>`;
  }).join("");

  const markerAngle = toAngle(score);
  const pt = polarToCartesian(cx, cy, r, markerAngle);

  return `
    <svg class="gauge-svg" viewBox="0 0 320 174" aria-label="Điểm tín dụng ${score} trên 850">
      ${paths}
      <circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="10" fill="#ffffff" stroke="${band.color}" stroke-width="4.5" style="filter:drop-shadow(0 2px 5px rgba(15,23,42,0.28));"/>
      <text x="${cx}" y="110" text-anchor="middle" class="gauge-score-text tnum">${score}</text>
      <text x="${cx}" y="132" text-anchor="middle" class="gauge-band-text" fill="${band.color}">${band.label}</text>
      <text x="36" y="164" text-anchor="middle" class="gauge-scale-num">300</text>
      <text x="284" y="164" text-anchor="middle" class="gauge-scale-num">850</text>
    </svg>
    <div class="score-badges-row">
      <span class="tier-chip ${escapeHtml(label)}">HẠNG PHÂN LỚP AI: ${escapeHtml(TIER_VI[label] || label)}</span>
    </div>
  `;
}

// ===== MAIN ASSESSMENT CALL =====
async function runAssessment(saveToHistory = false, switchToOverview = false) {
  const payload = buildPayloadFromForm();
  LAST_PAYLOAD = payload;

  try {
    const res = await fetch("/api/predict", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      let detail = "Dữ liệu đầu vào không hợp lệ hoặc máy chủ gặp lỗi.";
      try {
        const errJson = await res.json();
        if (typeof errJson.detail === "string") {
          detail = errJson.detail;
        } else if (Array.isArray(errJson.detail) && errJson.detail.length) {
          const first = errJson.detail[0];
          const field = (first.loc || []).slice(-1)[0] || "trường dữ liệu";
          detail = `Lỗi giá trị tại "${field}": ${first.msg}`;
        }
      } catch {}
      showFormError(detail);
      return;
    }
    showFormError("");
    const data = await res.json();
    LAST_RESULT = data;
    renderAllViews(saveToHistory);
    if (switchToOverview) switchView("overview");
  } catch (err) {
    showFormError("Không thể kết nối máy chủ thẩm định AI. Vui lòng kiểm tra Uvicorn đang chạy tại cổng 8500.");
  }
}

function renderAllViews(saveToHistory) {
  const payload = LAST_PAYLOAD;
  const d = LAST_RESULT;
  const score = probsToVisualScore(d.probabilities);
  const custName = (document.getElementById("customer-name").value || "Khách hàng cá nhân").trim();
  const offer = estimateOffer(d.predicted_label, payload.Monthly_Inhand_Salary, d.flow_code);
  const limitDisplay = fmtMoney(offer.limitUsd, true) + offer.limitSuffix;

  // 1. Context Header
  document.getElementById("ov-greeting").textContent = `Hồ sơ tín dụng — ${custName}`;
  document.getElementById("ov-submeta").textContent =
    `${OCC_VI[payload.Occupation] || payload.Occupation} · ${payload.Age} tuổi · Kỳ thẩm định ${MONTH_VI[payload.Month] || payload.Month} · Thu nhập ${fmtMoney(payload.Annual_Income, true)}/năm`;

  // 2. Hero Score Tile
  const refCode = "HB-" + Math.floor(100000 + Math.random() * 900000);
  document.getElementById("ov-ref-meta").textContent =
    `Mã tra cứu: ${refCode} · Chế độ: ${d.decision_mode} · XGBoost I 1.1`;
  document.getElementById("ov-latency-badge").innerHTML =
    `<span class="pulse-dot"></span>Live AI · ${d.latency_ms} ms`;

  document.getElementById("ov-gauge-slot").innerHTML = renderFiveBandGauge(score, d.predicted_label);

  const pG = (d.probabilities.Good * 100).toFixed(1);
  const pS = (d.probabilities.Standard * 100).toFixed(1);
  const pP = (d.probabilities.Poor * 100).toFixed(1);
  document.getElementById("ov-prob-slot").innerHTML = `
    <div class="prob-header">
      <span>Phân bố xác suất 3 lớp (Multi-class Softmax Output)</span>
      <span class="tnum">Tổng = 100%</span>
    </div>
    <div class="prob-stacked-bar">
      <div class="ps-seg good" style="width:${pG}%" title="Tốt: ${pG}%"></div>
      <div class="ps-seg std" style="width:${pS}%" title="Tiêu chuẩn: ${pS}%"></div>
      <div class="ps-seg poor" style="width:${pP}%" title="Rủi ro cao: ${pP}%"></div>
    </div>
    <div class="prob-legend">
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#10b981"></span>Xác suất Tốt</div><strong>${pG}%</strong></div>
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#f59e0b"></span>Tiêu chuẩn</div><strong>${pS}%</strong></div>
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#ef4444"></span>Rủi ro cao</div><strong>${pP}%</strong></div>
    </div>
  `;

  // 3. Right Card A: Offer & Approval Odds
  document.getElementById("ov-offer-slot").innerHTML = `
    <div class="mini-bank-card ${offer.cardClass}">
      <div class="mbc-top"><span>HUSTBank</span><span>${offer.cardTier.split(" ")[0]}</span></div>
      <div>
        <div class="mbc-chip"></div>
        <div class="mbc-num tnum">4829 •••• •••• 9042</div>
      </div>
      <div class="mbc-holder">${escapeHtml(custName)}</div>
    </div>
    <div class="offer-details">
      <span class="odds-pill ${escapeHtml(d.flow_code)}">${escapeHtml(offer.oddsLabel)}</span>
      <div class="offer-headline">${escapeHtml(offer.headline)}</div>
      <div class="offer-kv-row">
        <div class="offer-kv"><span>Hạn mức đề xuất</span><strong>${escapeHtml(limitDisplay)}</strong></div>
        <div class="offer-kv"><span>Biểu lãi suất</span><strong>${escapeHtml(offer.aprText)}</strong></div>
      </div>
    </div>
  `;

  // 4. Right Card B: Helping vs Hurting (Live TreeSHAP)
  document.getElementById("ov-shap-sub").textContent =
    `Các yếu tố đẩy xác suất hạng ${d.predicted_label} tăng (+) hoặc giảm (-) tính trực tiếp cho hồ sơ này`;
  const posList = d.shap_top_factors.filter((f) => f.shap_value >= 0).slice(0, 4);
  const negList = d.shap_top_factors.filter((f) => f.shap_value < 0).slice(0, 4);
  const maxAbs = Math.max(...d.shap_top_factors.map((f) => Math.abs(f.shap_value)), 0.01);

  const renderShapList = (items, dir) => {
    if (!items.length) {
      return `<div style="font-size:0.76rem; color:var(--muted); padding:6px 0;">Không có yếu tố nổi bật chiều này trong Top 8.</div>`;
    }
    return items.map((f) => {
      const pct = Math.min(100, (Math.abs(f.shap_value) / maxAbs) * 100).toFixed(0);
      const sign = f.shap_value >= 0 ? "+" : "";
      return `
        <div class="shap-mini-item">
          <div class="smi-top">
            <span class="smi-name" title="${escapeHtml(f.label_vi)}">${escapeHtml(f.label_vi)}</span>
            <span class="smi-val ${dir} tnum">${sign}${f.shap_value.toFixed(3)}</span>
          </div>
          <div class="smi-bar-bg"><div class="smi-bar-fill ${dir}" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join("");
  };

  // 4. Right Card B: Helping vs Hurting (Live TreeSHAP — semantic colors for Poor vs Good/Standard!)
  const isPoorCls = d.predicted_label === "Poor";
  const posColor = isPoorCls ? "down" : "up";
  const negColor = isPoorCls ? "up" : "down";
  const posTitle = isPoorCls ? "▲ Yếu tố đẩy tăng rủi ro (Poor)" : `▲ Đẩy mạnh hạng ${escapeHtml(d.predicted_label)}`;
  const negTitle = isPoorCls ? "▼ Yếu tố kìm giảm rủi ro (Poor)" : `▼ Kéo giảm hạng ${escapeHtml(d.predicted_label)}`;

  document.getElementById("ov-shap-slot").innerHTML = `
    <div class="shap-col">
      <div class="shap-col-head ${posColor}">${posTitle}</div>
      ${renderShapList(posList, posColor)}
    </div>
    <div class="shap-col">
      <div class="shap-col-head ${negColor}">${negTitle}</div>
      ${renderShapList(negList, negColor)}
    </div>
  `;

  // 5. Row 2: 6 Credit Factors Bento Grid (Credit Karma × CreditWise)
  renderSixCreditFactors(payload, d);

  // 6. Row 3: 90-Day Action Plan
  document.getElementById("ov-action-list").innerHTML = d.recommendations
    .map((rec, i) => `<li><span class="act-num">${i + 1}</span><span>${escapeHtml(rec)}</span></li>`)
    .join("");

  // 7. Update Assess Tab Sticky Summary
  renderAssessSummary(custName, score, d, offer, limitDisplay);

  // 8. Sync Simulator Baseline
  syncSimulatorFromCurrent(payload, score, d.predicted_label, limitDisplay);

  // 9. Save History if requested
  if (saveToHistory) {
    pushHistory({
      time: new Date().toLocaleTimeString("vi-VN"),
      name: custName,
      occ: OCC_VI[payload.Occupation] || payload.Occupation,
      debtUsd: Number(payload.Outstanding_Debt) || 0,
      score: `${score} / 850`,
      label: d.predicted_label,
      flow: d.flow_code === "GREEN" ? "Luồng Xanh" : d.flow_code === "RED" ? "Luồng Đỏ" : "Luồng Vàng",
      limitUsd: offer.limitUsd,
      limitSuffix: offer.limitSuffix,
    });
  }
}

// ===== 6 CREDIT FACTORS BENTO GRID =====
function renderSixCreditFactors(p, d) {
  const delay = Number(p.Delay_from_due_date) || 0;
  const numDelayed = Number(p.Num_of_Delayed_Payment) || 0;
  const util = Number(p.Credit_Utilization_Ratio) || 0;
  const debt = Number(p.Outstanding_Debt) || 0;
  const dti = Number(d.financial_ratios.DTI_Ratio_Pct) || 0;
  const emiPct = Number(d.financial_ratios.EMI_to_Salary_Pct) || 0;
  const irSpread = Number(d.financial_ratios.Interest_Spread_over_Fed) || 0;
  const histMos = Number(p.Credit_History_Months) || 0;
  const histYrs = (histMos / 12).toFixed(1).replace(".", ",");
  const inq = Number(p.Num_Credit_Inquiries) || 0;
  const blsRatio = Number(d.financial_ratios.Income_vs_BLS_Ratio) || 0;
  const totalLines = (Number(p.Num_Bank_Accounts) || 0) + (Number(p.Num_Credit_Card) || 0) + (Number(p.Num_of_Loan) || 0);
  const hasPayday = String(p.Type_of_Loan || "").includes("Payday Loan");

  const factors = [
    {
      title: "Lịch sử thanh toán",
      impact: "high", impactText: "Tác động cao",
      metric: delay === 0 ? "Đúng hạn" : `${delay} ngày trễ`,
      status: delay <= 7 && numDelayed <= 5 ? "good" : delay <= 18 ? "fair" : "poor",
      statusText: delay <= 7 && numDelayed <= 5 ? "Tốt" : delay <= 18 ? "Khá" : "Cần cải thiện",
      pct: Math.max(12, Math.min(100, 100 - delay * 2.2)),
      sub: `${numDelayed} lần chậm trả ghi nhận`,
      drawer: `Ngưỡng chuẩn ngân hàng: trễ hạn dưới 7 ngày và dưới 5 lần chậm trả. Hồ sơ hiện có ${delay} ngày trễ và ${numDelayed} lần thanh toán chậm. Thiết lập trích nợ tự động giúp giữ kỷ lục 100% đúng hạn.`,
    },
    {
      title: "Dư nợ & Sử dụng hạn mức",
      impact: "high", impactText: "Tác động cao",
      metric: `${util.toFixed(1)}%`,
      status: util <= 30 && debt <= 1200 ? "good" : util <= 45 && debt <= 2200 ? "fair" : "poor",
      statusText: util <= 30 && debt <= 1200 ? "Tốt" : util <= 45 && debt <= 2200 ? "Khá" : "Cần cải thiện",
      pct: Math.max(10, Math.min(100, util)),
      sub: `Tổng dư nợ: ${fmtMoney(debt, true)}`,
      drawer: `Các tổ chức tín dụng (FICO/CreditWise) khuyến nghị giữ tỷ lệ sử dụng thẻ dưới 30% và dư nợ thấp. Hiện tỷ lệ sử dụng là ${util.toFixed(1)}% với tổng dư nợ ${fmtMoney(debt)}.`,
    },
    {
      title: "Áp lực nợ (DTI) & Lãi suất",
      impact: "high", impactText: "Tác động cao",
      metric: `DTI ${dti}%`,
      status: dti <= 8 && Number(p.Interest_Rate) <= 15 ? "good" : dti <= 20 && Number(p.Interest_Rate) <= 22 ? "fair" : "poor",
      statusText: dti <= 8 && Number(p.Interest_Rate) <= 15 ? "Tốt" : dti <= 20 && Number(p.Interest_Rate) <= 22 ? "Khá" : "Cần cải thiện",
      pct: Math.max(12, Math.min(100, 100 - dti * 2.4)),
      sub: `Lãi suất ${p.Interest_Rate}% (vượt Fed +${irSpread}%)`,
      drawer: `Tỷ lệ trả góp EMI / Lương tháng là ${emiPct}%. Lãi suất vay bình quân ${p.Interest_Rate}%/năm cao hơn lãi suất điều hành Fed (FRED) +${irSpread}%. Tái cơ cấu lãi suất xuống dưới 15% sẽ giảm mạnh rủi ro.`,
    },
    {
      title: "Tuổi lịch sử tín dụng",
      impact: "med", impactText: "Trung bình",
      metric: `${histYrs} năm`,
      status: histMos >= 180 ? "good" : histMos >= 84 ? "fair" : "poor",
      statusText: histMos >= 180 ? "Tốt" : histMos >= 84 ? "Khá" : "Ngắn",
      pct: Math.max(15, Math.min(100, (histMos / 360) * 100)),
      sub: `${histMos} tháng liên tục`,
      drawer: `Lịch sử tín dụng càng dài càng chứng minh sự ổn định tài chính (mốc tốt từ 7–15 năm trở lên). Tránh đóng thẻ tín dụng lâu đời nhất để bảo toàn độ tuổi tài khoản.`,
    },
    {
      title: "Cơ cấu tín dụng & Khoản vay",
      impact: "low", impactText: "Thấp – Vừa",
      metric: p.Credit_Mix === "Good" ? "Tốt" : p.Credit_Mix === "Standard" ? "Tiêu chuẩn" : "Kém",
      status: p.Credit_Mix === "Good" && !hasPayday ? "good" : p.Credit_Mix === "Standard" ? "fair" : "poor",
      statusText: p.Credit_Mix === "Good" && !hasPayday ? "Lành mạnh" : p.Credit_Mix === "Standard" ? "Ổn định" : "Rủi ro",
      pct: p.Credit_Mix === "Good" ? 90 : p.Credit_Mix === "Standard" ? 60 : 25,
      sub: `${totalLines} dòng tín dụng · Trả tối thiểu: ${p.Payment_of_Min_Amount}`,
      drawer: `Cơ cấu tín dụng (Credit Mix) là đặc trưng quan trọng số #1 theo TreeSHAP toàn cục. Hồ sơ có ${p.Num_Bank_Accounts} tài khoản, ${p.Num_Credit_Card} thẻ và ${p.Num_of_Loan} khoản vay${hasPayday ? " (Cảnh báo có Payday Loan)" : ""}.`,
    },
    {
      title: "Tra cứu CIC & Chuẩn ngành BLS",
      impact: "low", impactText: "Thấp – Vừa",
      metric: `${inq} lượt CIC`,
      status: inq <= 4 && blsRatio >= 0.7 ? "good" : inq <= 8 ? "fair" : "poor",
      statusText: inq <= 4 && blsRatio >= 0.7 ? "Tốt" : inq <= 8 ? "Trung bình" : "Cao",
      pct: Math.max(15, Math.min(100, 100 - inq * 7)),
      sub: `Thu nhập = ${blsRatio}x chuẩn ngành BLS`,
      drawer: `Mỗi lượt tra cứu tín dụng cứng (Hard Inquiry) tạo tín hiệu cần vốn ngắn hạn — nên giữ dưới 4 lượt/năm. Thu nhập hiện đạt ${blsRatio}x mức lương trung vị ngành ${OCC_VI[p.Occupation] || p.Occupation} theo BLS OEWS.`,
    },
  ];

  document.getElementById("ov-factors-grid").innerHTML = factors.map((f, idx) => `
    <div class="factor-card" data-factor-idx="${idx}" onclick="this.classList.toggle('expanded')">
      <div class="fc-top">
        <span class="fc-title">${escapeHtml(f.title)}</span>
        <span class="impact-tag ${f.impact}">${escapeHtml(f.impactText)}</span>
      </div>
      <div class="fc-main">
        <span class="factor-metric">${escapeHtml(f.metric)}</span>
        <span class="status-badge ${f.status}">${escapeHtml(f.statusText)}</span>
      </div>
      <div class="fc-bar-track"><div class="fc-bar-fill ${f.status}" style="width:${f.pct.toFixed(0)}%"></div></div>
      <div class="fc-foot">
        <span>${escapeHtml(f.sub)}</span>
        <span style="color:var(--brand); font-weight:700;">Chi tiết ▾</span>
      </div>
      <div class="fc-drawer">${escapeHtml(f.drawer)}</div>
    </div>
  `).join("");
}

function toggleAllFactors() {
  const cards = Array.from(document.querySelectorAll(".factor-card"));
  const anyClosed = cards.some((c) => !c.classList.contains("expanded"));
  cards.forEach((c) => c.classList.toggle("expanded", anyClosed));
}

function renderAssessSummary(custName, score, d, offer, limitDisplay) {
  const band = getScoreBand(score);
  document.getElementById("assess-live-summary").innerHTML = `
    <div style="text-align:center; padding:8px 0 12px; border-bottom:1px solid var(--border);">
      <div style="font-size:0.8rem; font-weight:700; color:var(--muted);">${escapeHtml(custName)}</div>
      <div class="tnum" style="font-size:2.8rem; font-weight:800; color:${band.color}; line-height:1.1; margin:4px 0;">${score}</div>
      <span class="tier-chip ${escapeHtml(d.predicted_label)}">${escapeHtml(TIER_VI[d.predicted_label])}</span>
    </div>
    <div class="sum-mini-grid">
      <div class="sum-tile"><span>Hạn mức dự kiến</span><strong>${escapeHtml(limitDisplay)}</strong></div>
      <div class="sum-tile"><span>Tỷ lệ DTI</span><strong>${d.financial_ratios.DTI_Ratio_Pct}%</strong></div>
      <div class="sum-tile"><span>Trả góp / Lương</span><strong>${d.financial_ratios.EMI_to_Salary_Pct}%</strong></div>
      <div class="sum-tile"><span>Thu nhập / BLS</span><strong>${d.financial_ratios.Income_vs_BLS_Ratio}x</strong></div>
    </div>
  `;
}

// ===== QUICK-FILL REAL HOLDOUT PRESETS =====
function fillRealPreset(clsName, stayOnAssess = false) {
  if (!PORTAL_META || !PORTAL_META.presets || !PORTAL_META.presets[clsName]) return;
  showFormError("");
  document.querySelectorAll("#portal-form .input-invalid").forEach((el) => el.classList.remove("input-invalid"));
  ACTIVE_PRESET = clsName;
  ["Good", "Standard", "Poor"].forEach((k) => {
    const el = document.getElementById(`pill-${k}`);
    if (el) el.classList.toggle("active-preset", k === clsName);
  });

  const p = PORTAL_META.presets[clsName];
  const sampleNames = { Good: "Trần Gia Huy", Standard: "Lê Thu Thảo", Poor: "Phạm Quốc Bảo" };
  document.getElementById("customer-name").value = sampleNames[clsName] || "Nguyễn Minh Khang";

  const form = document.getElementById("portal-form");
  Object.entries(p).forEach(([k, v]) => {
    const el = form.elements[k];
    if (el) el.value = v;
  });
  const totalMos = Number(p.Credit_History_Months) || 180;
  document.getElementById("hist-years").value = Math.floor(totalMos / 12);
  document.getElementById("hist-months").value = totalMos % 12;
  setLoanChipsFromString(p.Type_of_Loan);

  runAssessment(true, !stayOnAssess);
}

document.getElementById("portal-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!validateWizardForm()) return;
  ACTIVE_PRESET = null;
  ["Good", "Standard", "Poor"].forEach((k) => {
    const el = document.getElementById(`pill-${k}`);
    if (el) el.classList.remove("active-preset");
  });
  runAssessment(true, true);
});

// ===== CREDITWISE LIVE SIMULATOR =====
function syncSimulatorFromCurrent(payload, curScore, curLabel, limitDisplay) {
  const custName = (document.getElementById("customer-name").value || "Khách hàng").trim();
  document.getElementById("sim-customer-banner").textContent =
    `Hồ sơ gốc: ${custName} · Dư nợ ${fmtMoney(payload.Outstanding_Debt)} · Trễ hạn ${payload.Delay_from_due_date} ngày · Lãi suất ${payload.Interest_Rate}%`;

  document.getElementById("sim-debt").value = Math.min(5000, Math.round(payload.Outstanding_Debt));
  document.getElementById("sim-delay").value = Math.min(60, Math.round(payload.Delay_from_due_date));
  document.getElementById("sim-ir").value = Math.min(34, Math.max(1, Math.round(payload.Interest_Rate)));
  document.getElementById("sim-mix").value = payload.Credit_Mix;
  document.getElementById("sim-minpay").value = payload.Payment_of_Min_Amount === "Yes" ? "Yes" : "No";
  updateSimLabels();

  document.getElementById("sim-cur-score").textContent = curScore;
  document.getElementById("sim-cur-tier").innerHTML = `<span class="tag ${escapeHtml(curLabel)}">${escapeHtml(curLabel)}</span>`;
  document.getElementById("sim-cur-limit").textContent = `Hạn mức: ${limitDisplay}`;

  document.getElementById("sim-new-score").textContent = curScore;
  document.getElementById("sim-new-tier").innerHTML = `<span class="tag ${escapeHtml(curLabel)}">${escapeHtml(curLabel)}</span>`;
  document.getElementById("sim-new-limit").textContent = `Hạn mức: ${limitDisplay}`;

  const msg = document.getElementById("sim-delta-msg");
  msg.className = "sim-delta-banner";
  msg.textContent = "Chọn 1 kịch bản phía trên hoặc kéo thanh trượt bên trái để mô phỏng trực tiếp.";
  document.getElementById("sim-prob-compare").innerHTML = "";
}

function updateSimLabels() {
  document.getElementById("sim-debt-lbl").textContent = fmtMoney(document.getElementById("sim-debt").value);
  document.getElementById("sim-delay-lbl").textContent = `${document.getElementById("sim-delay").value} ngày`;
  document.getElementById("sim-ir-lbl").textContent = `${document.getElementById("sim-ir").value}%`;
}

function applySimScenario(kind) {
  if (!LAST_PAYLOAD) return;
  const curDebt = Math.min(5000, Math.round(LAST_PAYLOAD.Outstanding_Debt));
  if (kind === "half_debt") {
    document.getElementById("sim-debt").value = Math.round((curDebt * 0.5) / 50) * 50;
  } else if (kind === "zero_delay") {
    document.getElementById("sim-delay").value = 0;
  } else if (kind === "low_rate") {
    document.getElementById("sim-ir").value = 8;
  } else if (kind === "good_mix") {
    document.getElementById("sim-mix").value = "Good";
    document.getElementById("sim-minpay").value = "No";
  } else if (kind === "late_30") {
    document.getElementById("sim-delay").value = 30;
    document.getElementById("sim-minpay").value = "Yes";
  } else if (kind === "reset") {
    document.getElementById("sim-debt").value = curDebt;
    document.getElementById("sim-delay").value = Math.min(60, Math.round(LAST_PAYLOAD.Delay_from_due_date));
    document.getElementById("sim-ir").value = Math.min(34, Math.max(1, Math.round(LAST_PAYLOAD.Interest_Rate)));
    document.getElementById("sim-mix").value = LAST_PAYLOAD.Credit_Mix;
    document.getElementById("sim-minpay").value = LAST_PAYLOAD.Payment_of_Min_Amount === "Yes" ? "Yes" : "No";
  }
  updateSimLabels();
  runSimQuery();
}

function onSimSlide() {
  updateSimLabels();
  if (!LAST_PAYLOAD) return;
  clearTimeout(SIM_TIMER);
  SIM_TIMER = setTimeout(runSimQuery, 160);
}

async function runSimQuery() {
  if (!LAST_PAYLOAD || !LAST_RESULT) return;
  const simPayload = {
    ...LAST_PAYLOAD,
    Outstanding_Debt: Number(document.getElementById("sim-debt").value),
    Delay_from_due_date: Number(document.getElementById("sim-delay").value),
    Interest_Rate: Number(document.getElementById("sim-ir").value),
    Credit_Mix: document.getElementById("sim-mix").value,
    Payment_of_Min_Amount: document.getElementById("sim-minpay").value,
  };
  const res = await fetch("/api/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(simPayload),
  });
  if (!res.ok) return;
  const d = await res.json();
  const curScore = probsToVisualScore(LAST_RESULT.probabilities);
  const newScore = probsToVisualScore(d.probabilities);
  const diff = newScore - curScore;
  const newOffer = estimateOffer(d.predicted_label, simPayload.Monthly_Inhand_Salary, d.flow_code);
  const newLimit = fmtMoney(newOffer.limitUsd, true) + newOffer.limitSuffix;

  document.getElementById("sim-new-score").textContent = newScore;
  document.getElementById("sim-new-score").style.color = getScoreBand(newScore).color;
  document.getElementById("sim-new-tier").innerHTML = `<span class="tag ${escapeHtml(d.predicted_label)}">${escapeHtml(d.predicted_label)}</span>`;
  document.getElementById("sim-new-limit").textContent = `Hạn mức: ${newLimit}`;

  const msgEl = document.getElementById("sim-delta-msg");
  if (diff > 0) {
    msgEl.className = "sim-delta-banner up";
    msgEl.textContent = `▲ Dự kiến tăng +${diff} điểm (${LAST_RESULT.predicted_label} → ${d.predicted_label}) · ${d.flow_title}`;
  } else if (diff < 0) {
    msgEl.className = "sim-delta-banner down";
    msgEl.textContent = `▼ Cảnh báo giảm ${diff} điểm (${LAST_RESULT.predicted_label} → ${d.predicted_label}) · ${d.flow_title}`;
  } else {
    msgEl.className = "sim-delta-banner";
    msgEl.textContent = `Điểm không thay đổi (${newScore} điểm · Hạng ${d.predicted_label}).`;
  }

  document.getElementById("sim-prob-compare").innerHTML = `
    <div class="prob-legend">
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#10b981"></span>P(Tốt) mới</div><strong>${(d.probabilities.Good * 100).toFixed(1)}%</strong></div>
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#f59e0b"></span>P(Tiêu chuẩn) mới</div><strong>${(d.probabilities.Standard * 100).toFixed(1)}%</strong></div>
      <div class="pl-item"><div class="pl-top"><span class="pl-dot" style="background:#ef4444"></span>P(Rủi ro) mới</div><strong>${(d.probabilities.Poor * 100).toFixed(1)}%</strong></div>
    </div>
  `;
}

// ===== ENTERPRISE BATCH PORTAL (WITH COST-AWARE + VALIDATION) =====
function showBatchError(msg) {
  const el = document.getElementById("batch-error-banner");
  if (!msg) {
    el.className = "alert-banner";
    el.textContent = "";
    return;
  }
  el.className = "alert-banner error";
  el.textContent = msg;
}

async function uploadPortalBatch() {
  showBatchError("");
  const input = document.getElementById("portal-batch-file");
  if (!input.files.length) {
    showBatchError("Vui lòng chọn một tệp CSV trước khi chạy thẩm định lô.");
    return;
  }
  const ca = document.getElementById("batch-cost-aware").checked ? "true" : "false";
  const fd = new FormData();
  fd.append("file", input.files[0]);
  const res = await fetch(`/api/predict-batch?cost_aware_mode=${ca}`, { method: "POST", body: fd });
  if (!res.ok) {
    let msg = "Không thể xử lý tệp CSV tải lên.";
    try { const j = await res.json(); if (j.detail) msg = j.detail; } catch {}
    showBatchError(msg);
    return;
  }
  renderPortalBatch(await res.json());
}

async function runPortalSampleBatch() {
  showBatchError("");
  const ca = document.getElementById("batch-cost-aware").checked ? "true" : "false";
  const res = await fetch(`/api/predict-sample-batch?cost_aware_mode=${ca}`, { method: "POST" });
  if (!res.ok) {
    showBatchError("Không thể chạy lô 50 hồ sơ mẫu.");
    return;
  }
  renderPortalBatch(await res.json());
}

function renderPortalBatch(d) {
  document.getElementById("portal-batch-result").style.display = "block";
  document.getElementById("portal-batch-dl").style.display = "inline-flex";
  const da = d.dirty_audit || {};
  document.getElementById("portal-batch-kpis").innerHTML = `
    <div class="kpi-tile"><small>Tổng hồ sơ (${escapeHtml(d.decision_mode || "Argmax")})</small><strong>${d.total_rows} HS · ${d.elapsed_ms} ms</strong></div>
    <div class="kpi-tile"><small>Lỗi bẩn tự làm sạch</small><strong style="color:var(--brand)">${da.total_issues_auto_fixed ?? 0} lỗi (${da.underscore_cells ?? 0} '_')</strong></div>
    <div class="kpi-tile"><small>Luồng Xanh (Tự động)</small><strong style="color:var(--emerald)">${d.flow_counts["Luồng Xanh"]} hồ sơ</strong></div>
    <div class="kpi-tile"><small>Luồng Vàng (Tiêu chuẩn)</small><strong style="color:var(--amber)">${d.flow_counts["Luồng Vàng"]} hồ sơ</strong></div>
    <div class="kpi-tile"><small>Luồng Đỏ (Rủi ro cao)</small><strong style="color:var(--crimson)">${d.flow_counts["Luồng Đỏ"]} hồ sơ</strong></div>
  `;
  document.querySelector("#portal-batch-table tbody").innerHTML = d.preview
    .map((r) => {
      const fCls = r.Underwriting_Flow.includes("Xanh") ? "Xanh" : r.Underwriting_Flow.includes("Đỏ") ? "Do" : "Vang";
      return `<tr>
        <td>${escapeHtml(r.ID)}</td>
        <td>${escapeHtml(r.Customer_ID)}</td>
        <td>${escapeHtml(r.Month)}</td>
        <td>${escapeHtml(OCC_VI[r.Occupation_Cleaned] || r.Occupation_Cleaned)}</td>
        <td class="tnum">${escapeHtml(fmtMoney(r.Outstanding_Debt_Cleaned, true))}</td>
        <td class="tnum">${escapeHtml(r.Interest_Rate_Cleaned)}%</td>
        <td><span class="tag ${escapeHtml(r.Predicted_Credit_Score)}">${escapeHtml(r.Predicted_Credit_Score)}</span></td>
        <td class="tnum">${(Number(r.Prob_Good) * 100).toFixed(1)}%</td>
        <td class="tnum">${(Number(r.Prob_Poor) * 100).toFixed(1)}%</td>
        <td><span class="tag ${fCls}">${escapeHtml(r.Underwriting_Flow)}</span></td>
      </tr>`;
    })
    .join("");
}

// ===== XSS-SAFE SESSION HISTORY =====
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]"); }
  catch { return []; }
}

function pushHistory(item) {
  const list = loadHistory();
  list.unshift(item);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
  renderHistory();
}

function clearHistory() {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
}

function renderHistory() {
  const list = loadHistory();
  const tbody = document.querySelector("#history-table tbody");
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; color:var(--muted); padding:20px;">Chưa có hồ sơ nào được ghi nhận trong phiên.</td></tr>`;
    return;
  }
  tbody.innerHTML = list
    .map((h) => {
      const fCls = String(h.flow || "").includes("Xanh") ? "Xanh" : String(h.flow || "").includes("Đỏ") ? "Do" : "Vang";
      const debtTxt = h.debtUsd !== undefined ? fmtMoney(h.debtUsd, true) : (h.debt || "--");
      const limTxt = h.limitUsd !== undefined ? (fmtMoney(h.limitUsd, true) + (h.limitSuffix || "")) : (h.limit || "--");
      return `<tr>
        <td class="tnum">${escapeHtml(h.time)}</td>
        <td><strong>${escapeHtml(h.name)}</strong></td>
        <td>${escapeHtml(h.occ)}</td>
        <td class="tnum">${escapeHtml(debtTxt)}</td>
        <td class="tnum"><strong>${escapeHtml(h.score)}</strong></td>
        <td><span class="tag ${escapeHtml(h.label)}">${escapeHtml(h.label)}</span></td>
        <td><span class="tag ${fCls}">${escapeHtml(h.flow)}</span></td>
        <td class="tnum">${escapeHtml(limTxt)}</td>
      </tr>`;
    })
    .join("");
}

// ===== BOOTSTRAP =====
async function initPortal() {
  renderHistory();
  try {
    const res = await fetch("/api/metrics");
    if (res.ok) PORTAL_META = await res.json();
  } catch (e) {
    console.error(e);
  }
  await runAssessment(false, false);
}

initPortal();
