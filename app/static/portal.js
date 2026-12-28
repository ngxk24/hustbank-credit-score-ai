/* ==========================================================================
   HUSTBank Digital Credit — Interactive Client Controller
   100% Live FastAPI XGBoost + TreeSHAP + Cost-Aware Bayes Integration
   ========================================================================== */

let PORTAL_META = null;
let CURRENT_PROFILE = null;
let CURRENT_RESULT = null;
let CURRENT_CUSTOMER_NAME = "Nguyễn Minh Anh";
let CURRENT_SOURCE_NOTE = "Hồ sơ mẫu — Khách hàng ưu tiên";
let CURRENCY = "USD";
const VND_RATE = 25000;
let SIM_DEBOUNCE = null;
let LAST_SIM_PROFILE = null;
let HISTORY = JSON.parse(localStorage.getItem("hustbank_history_v4") || "[]");

const NUMERIC_FIELDS = new Set([
  "Age", "Annual_Income", "Monthly_Inhand_Salary", "Num_Bank_Accounts",
  "Num_Credit_Card", "Interest_Rate", "Num_of_Loan", "Delay_from_due_date",
  "Num_of_Delayed_Payment", "Changed_Credit_Limit", "Num_Credit_Inquiries",
  "Outstanding_Debt", "Credit_Utilization_Ratio", "Credit_History_Months",
  "Total_EMI_per_month", "Amount_invested_monthly", "Monthly_Balance"
]);

const OCC_VI = {
  Scientist: "Nhà khoa học", Engineer: "Kỹ sư", Developer: "Lập trình viên",
  Doctor: "Bác sĩ", Lawyer: "Luật sư", Architect: "Kiến trúc sư",
  Accountant: "Kế toán", Teacher: "Giáo viên", Manager: "Quản lý",
  Entrepreneur: "Doanh nhân", Media_Manager: "Quản lý truyền thông",
  Journalist: "Nhà báo", Mechanic: "Kỹ thuật viên", Musician: "Nghệ sĩ", Writer: "Biên tập viên"
};

const TIER_VI = {
  Good: "Tín dụng Tốt",
  Standard: "Tín dụng Tiêu chuẩn",
  Poor: "Rủi ro cao"
};

const CHECK_ICON_SVG = `<svg class="ico ico-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripDiacritics(str) {
  return String(str || "KHACH HANG")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toUpperCase();
}

function fmtMoney(usdVal) {
  const num = Number(usdVal) || 0;
  if (CURRENCY === "VND") {
    const vnd = Math.round(num * VND_RATE);
    if (vnd >= 1_000_000_000) return `${(vnd / 1_000_000_000).toFixed(2)} tỷ VND`;
    if (vnd >= 1_000_000) return `${(vnd / 1_000_000).toFixed(1)} tr VND`;
    return `${vnd.toLocaleString("vi-VN")} VND`;
  }
  return `$${num.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function setCurrency(curr) {
  CURRENCY = curr;
  document.querySelectorAll(".curr-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.curr === curr);
  });
  if (CURRENT_PROFILE && CURRENT_RESULT) {
    renderOverview(CURRENT_PROFILE, CURRENT_RESULT);
    updateSimLabels();
  }
}

function setTheme(themeName) {
  const t = themeName === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
  localStorage.setItem("hustbank_theme_v1", t);
  document.querySelectorAll(".theme-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.themeVal === t);
  });
}

/* ==========================================================================
   NAVIGATION & ACCESSIBLE DISCLOSURES
   ========================================================================== */
function switchView(viewName) {
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.querySelectorAll(".nav-item[data-view], .mobile-tab[data-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewName);
  });
  const target = document.getElementById("view-" + viewName);
  if (target) target.classList.add("active");
  if (viewName === "simulator") syncSimulatorFromCurrent();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function toggleFactor(btnEl) {
  const isOpen = btnEl.getAttribute("aria-expanded") === "true";
  btnEl.setAttribute("aria-expanded", String(!isOpen));
}

function goStep(stepNum) {
  document.querySelectorAll(".step-tab").forEach((t) => {
    t.classList.toggle("active", Number(t.dataset.step) === stepNum);
  });
  document.querySelectorAll(".step-pane").forEach((p, idx) => {
    p.classList.toggle("active", idx + 1 === stepNum);
  });
}

function syncCostAware(checked) {
  const ov = document.getElementById("ov-cost-aware");
  const as = document.getElementById("assess-cost-aware");
  if (ov) ov.checked = checked;
  if (as) as.checked = checked;
}

async function toggleCostAware() {
  const checked = document.getElementById("ov-cost-aware").checked;
  syncCostAware(checked);
  if (CURRENT_PROFILE) {
    await runScoreAndRender(CURRENT_PROFILE, CURRENT_CUSTOMER_NAME, CURRENT_SOURCE_NOTE, false);
  }
}

/* ==========================================================================
   FICO-SCALE SCORE MAPPING & BANKING OFFER TERMS
   ========================================================================== */
function computeScore300To850(probs) {
  const pGood = probs.Good || 0;
  const pStd = probs.Standard || 0;
  const pPoor = probs.Poor || 0;
  // Strictly monotonic projection of the 3 posterior probabilities (invariant to Cost-Aware toggle)
  const score = Math.round(300 + (pGood * 1.0 + pStd * 0.56 + pPoor * 0.14) * 550);
  return Math.max(300, Math.min(850, score));
}

function getScoreMeta(score) {
  if (score >= 740) return { label: "Xuất sắc", color: "#0f6d4f", cls: "Good" };
  if (score >= 670) return { label: "Tốt", color: "#0f6d4f", cls: "Good" };
  if (score >= 580) return { label: "Tiêu chuẩn", color: "#9a5b13", cls: "Standard" };
  return { label: "Rủi ro cao", color: "#b42318", cls: "Poor" };
}

function computeOfferTerms(profile, result) {
  const annual = Number(profile.Annual_Income) || 40000;
  if (result.flow_code === "GREEN") {
    const limitUsd = Math.min(35000, Math.max(5000, Math.round((annual * 0.25) / 500) * 500));
    return {
      cardClass: "platinum",
      cardTier: "PLATINUM",
      oddsText: "Khả năng duyệt rất cao (92%)",
      limitStr: fmtMoney(limitUsd),
      aprStr: "11,9% – 14,5% / năm"
    };
  }
  if (result.flow_code === "YELLOW") {
    const limitUsd = Math.min(12000, Math.max(2000, Math.round((annual * 0.12) / 250) * 250));
    return {
      cardClass: "gold",
      cardTier: "STANDARD GOLD",
      oddsText: "Cần bổ sung chứng từ (64%)",
      limitStr: fmtMoney(limitUsd),
      aprStr: "17,5% – 21,9% / năm"
    };
  }
  return {
    cardClass: "secured",
    cardTier: "SECURED",
    oddsText: "Chưa đủ điều kiện tín chấp",
    limitStr: "Yêu cầu ký quỹ 100%",
    aprStr: "Chưa áp dụng tín chấp"
  };
}

/* ==========================================================================
   INITIALIZATION & FORM SYNC
   ========================================================================== */
async function initPortal() {
  setTheme(localStorage.getItem("hustbank_theme_v1") || "light");
  initLoanChips();
  renderHistoryTable();

  const form = document.getElementById("portal-form");
  form.addEventListener("input", () => {
    updateLiveSummary();
    hideFormError();
  });
  form.addEventListener("submit", onAssessSubmit);

  try {
    const res = await fetch("/api/metrics");
    if (!res.ok) throw new Error("Không tải được cấu hình mô hình");
    PORTAL_META = await res.json();
    await loadQuickPreset("Good", false);
  } catch (err) {
    console.error("Portal init failed:", err);
  }
}

function initLoanChips() {
  document.querySelectorAll(".loan-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      chip.classList.toggle("selected");
      syncLoanHiddenInput();
    });
  });
}

function syncLoanHiddenInput() {
  const selected = Array.from(document.querySelectorAll(".loan-chip.selected")).map((c) => c.dataset.loan);
  document.getElementById("f-loantype").value = selected.length ? selected.join(", ") : "Not Specified";
}

function setLoanChipsFromString(str) {
  const s = String(str || "");
  document.querySelectorAll(".loan-chip").forEach((c) => {
    c.classList.toggle("selected", s.toLowerCase().includes(c.dataset.loan.toLowerCase()));
  });
  syncLoanHiddenInput();
}

function populatePortalForm(profile, displayName) {
  const form = document.getElementById("portal-form");
  form.elements["Customer_Name"].value = displayName;
  Object.entries(profile).forEach(([k, v]) => {
    if (k === "Type_of_Loan") {
      setLoanChipsFromString(v);
      return;
    }
    const el = form.elements[k];
    if (el) el.value = v;
  });
  updateLiveSummary();
}

function readProfileFromForm() {
  const form = document.getElementById("portal-form");
  const fd = new FormData(form);
  const profile = {};
  for (const [k, v] of fd.entries()) {
    if (k === "Customer_Name") continue;
    profile[k] = NUMERIC_FIELDS.has(k) ? Number(v) : v;
  }
  return {
    name: (form.elements["Customer_Name"].value || "Khách hàng HUSTBank").trim(),
    profile
  };
}

function updateLiveSummary() {
  const { profile } = readProfileFromForm();
  const dti = profile.Annual_Income > 0 ? (profile.Outstanding_Debt / profile.Annual_Income) * 100 : 0;
  const emi = profile.Monthly_Inhand_Salary > 0 ? (profile.Total_EMI_per_month / profile.Monthly_Inhand_Salary) * 100 : 0;
  const yrs = Math.floor((profile.Credit_History_Months || 0) / 12);
  const mos = Math.round((profile.Credit_History_Months || 0) % 12);

  document.getElementById("live-dti").textContent = `${dti.toFixed(1)}%`;
  document.getElementById("live-emi").textContent = `${emi.toFixed(1)}%`;
  document.getElementById("live-util").textContent = `${(profile.Credit_Utilization_Ratio || 0).toFixed(1)}%`;
  document.getElementById("live-age").textContent = `${yrs} năm ${mos} tháng`;
}

/* ==========================================================================
   PRESET SWITCHING & RANDOM HOLDOUT SAMPLER
   ========================================================================== */
function setActivePresetBtn(key) {
  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === key);
  });
}

async function loadQuickPreset(clsName, recordHistory = true) {
  if (!PORTAL_META || !PORTAL_META.presets || !PORTAL_META.presets[clsName]) return;
  const names = {
    Good: "Nguyễn Minh Anh",
    Borderline: "Phạm Thảo Vy",
    Standard: "Trần Quốc Bảo",
    Poor: "Lê Hoàng Nam"
  };
  const notes = {
    Good: "Hồ sơ mẫu — Khách hàng ưu tiên",
    Borderline: "Hồ sơ mẫu — Vùng ranh giới rủi ro (Bayes)",
    Standard: "Hồ sơ mẫu — Khách hàng tiêu chuẩn",
    Poor: "Hồ sơ mẫu — Cảnh báo rủi ro"
  };
  setActivePresetBtn(clsName);
  const badge = document.getElementById("ctx-name-badge");
  if (badge) badge.textContent = "Tên hiển thị minh họa";
  const profile = { ...PORTAL_META.presets[clsName] };
  populatePortalForm(profile, names[clsName]);
  await runScoreAndRender(profile, names[clsName], notes[clsName], recordHistory);
}

async function loadRandomCustomer() {
  setActivePresetBtn("Random");
  try {
    const res = await fetch("/api/random-test-case?label=ALL");
    if (!res.ok) return;
    const data = await res.json();
    const displayName = `Khách hàng ${data.customer_id}`;
    const note = `Tập kiểm thử Holdout | Nhãn gốc: ${data.actual_label}`;
    const badge = document.getElementById("ctx-name-badge");
    if (badge) badge.textContent = "Mã Holdout thực tế";
    populatePortalForm(data.profile, displayName);
    await runScoreAndRender(data.profile, displayName, note, true);
  } catch (err) {
    console.error("Random customer load error:", err);
  }
}

/* ==========================================================================
   VALIDATION & ASSESSMENT SUBMISSION
   ========================================================================== */
function showFormError(msg) {
  const box = document.getElementById("assess-error-box");
  box.textContent = msg;
  box.className = "alert-strip error";
}

function hideFormError() {
  const box = document.getElementById("assess-error-box");
  box.textContent = "";
  box.className = "alert-strip";
  document.querySelectorAll("#portal-form .input-invalid").forEach((el) => el.classList.remove("input-invalid"));
}

function validateAssessForm() {
  const form = document.getElementById("portal-form");
  const rules = [
    { name: "Age", min: 14, max: 100, step: 1, label: "Độ tuổi phải từ 14 đến 100" },
    { name: "Num_Bank_Accounts", min: 0, max: 15, step: 1, label: "Số tài khoản ngân hàng phải từ 0 đến 15" },
    { name: "Num_Credit_Card", min: 0, max: 15, step: 1, label: "Số thẻ tín dụng phải từ 0 đến 15" },
    { name: "Annual_Income", min: 1000, max: 10000000, step: 2, label: "Thu nhập hằng năm tối thiểu 1.000 USD" },
    { name: "Monthly_Inhand_Salary", min: 100, max: 1000000, step: 2, label: "Lương thực nhận tháng tối thiểu 100 USD" },
    { name: "Outstanding_Debt", min: 0, max: 1000000, step: 2, label: "Tổng dư nợ không được âm" },
    { name: "Interest_Rate", min: 1, max: 50, step: 2, label: "Lãi suất thẻ/vay phải từ 1% đến 50%" },
    { name: "Credit_Utilization_Ratio", min: 0, max: 100, step: 2, label: "Tỷ lệ sử dụng thẻ phải từ 0% đến 100%" },
    { name: "Delay_from_due_date", min: 0, max: 90, step: 3, label: "Số ngày trễ hạn phải từ 0 đến 90" },
    { name: "Num_of_Delayed_Payment", min: 0, max: 40, step: 3, label: "Số lần trả chậm phải từ 0 đến 40" },
    { name: "Num_Credit_Inquiries", min: 0, max: 30, step: 3, label: "Số lần tra cứu mới phải từ 0 đến 30" },
    { name: "Credit_History_Months", min: 1, max: 600, step: 3, label: "Thâm niên tín dụng phải từ 1 đến 600 tháng" }
  ];

  hideFormError();
  for (const r of rules) {
    const el = form.elements[r.name];
    const val = Number(el?.value);
    if (!el || el.value === "" || Number.isNaN(val) || val < r.min || val > r.max) {
      goStep(r.step);
      if (el) {
        el.classList.add("input-invalid");
        el.focus();
      }
      showFormError(`Dữ liệu chưa hợp lệ tại Bước ${r.step}: ${r.label}.`);
      return false;
    }
  }
  return true;
}

async function onAssessSubmit(e) {
  e.preventDefault();
  if (!validateAssessForm()) return;

  const btn = document.getElementById("btn-submit-assess");
  btn.disabled = true;
  btn.textContent = "Đang phân tích hồ sơ...";

  const { name, profile } = readProfileFromForm();
  setActivePresetBtn("");
  try {
    const ok = await runScoreAndRender(profile, name, "Hồ sơ thẩm định trực tiếp", true);
    if (ok) switchView("overview");
  } finally {
    btn.disabled = false;
    btn.textContent = "Chấm điểm hồ sơ ngay";
  }
}

async function callPredictAPI(profile, costAware) {
  const res = await fetch("/api/predict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...profile, cost_aware_mode: costAware })
  });
  if (!res.ok) {
    let detail = `Lỗi máy chủ (${res.status})`;
    try {
      const errJson = await res.json();
      detail = typeof errJson.detail === "string" ? errJson.detail : JSON.stringify(errJson.detail);
    } catch (_) {}
    throw new Error(detail);
  }
  return await res.json();
}

async function runScoreAndRender(profile, customerName, sourceNote, recordHistory = true) {
  const costAware = document.getElementById("ov-cost-aware").checked;
  try {
    const result = await callPredictAPI(profile, costAware);
    CURRENT_PROFILE = { ...profile };
    CURRENT_RESULT = result;
    CURRENT_CUSTOMER_NAME = customerName;
    CURRENT_SOURCE_NOTE = sourceNote;

    renderOverview(profile, result);

    if (recordHistory) {
      const score = computeScore300To850(result.probabilities);
      const stdLbl = result.standard_label || result.predicted_label;
      HISTORY.unshift({
        time: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }),
        name: customerName,
        score,
        tier: stdLbl,
        flow: result.flow_title.split("—")[0].trim(),
        flow_code: result.flow_code,
        profile: { ...profile }
      });
      HISTORY = HISTORY.slice(0, 12);
      localStorage.setItem("hustbank_history_v4", JSON.stringify(HISTORY));
      renderHistoryTable();
    }
    return true;
  } catch (err) {
    showFormError(`Không thể hoàn tất chấm điểm: ${err.message}`);
    console.error("Prediction error:", err);
    return false;
  }
}

/* ==========================================================================
   RENDER OVERVIEW (DIAL, CARD OFFER, TREESHAP DRIVERS, 6 FACTORS, ACTIONS)
   ========================================================================== */
function renderOverview(profile, result) {
  const stdLabel = result.standard_label || result.predicted_label;
  const score = computeScore300To850(result.probabilities);
  const meta = getScoreMeta(score);

  // Header context (plain Vietnamese, no middle-dot spam)
  const occVi = OCC_VI[profile.Occupation] || profile.Occupation;
  document.getElementById("ctx-name").textContent = CURRENT_CUSTOMER_NAME;
  const stdBadge = document.getElementById("ctx-std-badge");
  if (stdBadge) {
    stdBadge.className = `tier-badge ${stdLabel}`;
    stdBadge.textContent = `Nhãn chuẩn (Argmax): ${stdLabel}`;
  }
  document.getElementById("ctx-meta").textContent =
    `${profile.Age} tuổi, ${occVi} — Thu nhập ${fmtMoney(profile.Annual_Income)}/năm (${CURRENT_SOURCE_NOTE})`;
  document.getElementById("ov-latency").textContent = `Phản hồi ${result.latency_ms} ms`;

  // Precision SVG Dial + exact trigonometry pointer dot on circle (150, 148), r=120
  const frac = Math.max(0, Math.min(1, (score - 300) / 550));
  const arcLen = 377;
  const offsetVal = (arcLen * (1 - frac)).toFixed(1);
  const arcEl = document.getElementById("gauge-arc");
  arcEl.setAttribute("stroke-dashoffset", offsetVal);
  arcEl.style.strokeDashoffset = offsetVal;
  arcEl.setAttribute("stroke", meta.color);
  arcEl.style.stroke = meta.color;

  const theta = Math.PI * (1 - frac);
  const dotX = (150 + 120 * Math.cos(theta)).toFixed(1);
  const dotY = (148 - 120 * Math.sin(theta)).toFixed(1);
  const dotEl = document.getElementById("gauge-dot");
  if (dotEl) {
    dotEl.setAttribute("cx", dotX);
    dotEl.setAttribute("cy", dotY);
    dotEl.setAttribute("stroke", meta.color);
  }

  document.getElementById("ov-score-num").textContent = score;
  const bandEl = document.getElementById("ov-band-label");
  bandEl.textContent = `${TIER_VI[stdLabel] || meta.label} (${stdLabel})`;
  const stdColor = stdLabel === "Good" ? "#0f6d4f" : stdLabel === "Standard" ? "#9a5b13" : "#b42318";
  bandEl.setAttribute("fill", stdColor);
  arcEl.setAttribute("stroke", stdColor);
  arcEl.style.stroke = stdColor;
  if (dotEl) dotEl.setAttribute("stroke", stdColor);

  const tierChip = document.getElementById("ov-tier-chip");
  tierChip.className = `tier-badge ${stdLabel}`;
  tierChip.textContent = `Nhãn chuẩn (Argmax): ${TIER_VI[stdLabel] || stdLabel}`;

  document.getElementById("ov-mode-chip").textContent =
    result.decision_mode === "Cost-Aware Bayes" ? "Đang bật Cost-Aware" : "Chế độ tiêu chuẩn";

  const expCostEl = document.getElementById("ov-exp-cost");
  if (expCostEl && result.underwriting_decision) {
    const ec = result.underwriting_decision.min_expected_cost;
    expCostEl.textContent = `Chi phí kỳ vọng: ${Number(ec).toFixed(3)} / HS`;
  }

  const shapSub = document.getElementById("shap-sub-label");
  if (shapSub) {
    shapSub.textContent = `Đóng góp cục bộ TreeSHAP (thang log-odds) cho nhãn chuẩn ${stdLabel} — không hàm ý nhân quả`;
  }

  // 3-class probabilities
  const pG = (result.probabilities.Good * 100).toFixed(1);
  const pS = (result.probabilities.Standard * 100).toFixed(1);
  const pP = (result.probabilities.Poor * 100).toFixed(1);
  document.getElementById("pb-good").style.width = `${pG}%`;
  document.getElementById("pb-std").style.width = `${pS}%`;
  document.getElementById("pb-poor").style.width = `${pP}%`;
  document.getElementById("p-good-val").textContent = `${pG}%`;
  document.getElementById("p-std-val").textContent = `${pS}%`;
  document.getElementById("p-poor-val").textContent = `${pP}%`;

  // Card Offer
  const offer = computeOfferTerms(profile, result);
  const vc = document.getElementById("virtual-card");
  vc.className = `bank-card ${offer.cardClass}`;
  document.getElementById("vc-tier").textContent = offer.cardTier;
  document.getElementById("vc-holder").textContent = stripDiacritics(CURRENT_CUSTOMER_NAME);

  const oddsEl = document.getElementById("ov-odds-pill");
  oddsEl.className = `odds-tag ${result.flow_code}`;
  oddsEl.textContent = offer.oddsText;

  document.getElementById("ov-flow-title").textContent = result.flow_title;
  document.getElementById("ov-limit").textContent = offer.limitStr;
  document.getElementById("ov-apr").textContent = offer.aprStr;

  // Live TreeSHAP split drivers
  renderShapSplit(result);

  // 6 Credit Factors Matrix
  renderSixFactors(profile, result);

  // Action Plan (clean icon bullets, zero emojis)
  const actionList = document.getElementById("ov-action-list");
  actionList.innerHTML = result.recommendations
    .map(
      (rec) => `
      <li>
        <span class="action-bullet" aria-hidden="true">${CHECK_ICON_SVG}</span>
        <span>${escapeHtml(rec)}</span>
      </li>`
    )
    .join("");
}

function renderShapSplit(result) {
  const factors = result.shap_top_factors || [];
  const explainedClass = result.shap_explained_class || result.standard_label || result.predicted_label;
  const isPoorClass = explainedClass === "Poor";
  const mapped = factors.map((f) => {
    const scoreImpact = isPoorClass ? -f.shap_value : f.shap_value;
    return { ...f, scoreImpact };
  });

  const helping = mapped.filter((f) => f.scoreImpact >= 0).sort((a, b) => b.scoreImpact - a.scoreImpact).slice(0, 4);
  const hurting = mapped.filter((f) => f.scoreImpact < 0).sort((a, b) => a.scoreImpact - b.scoreImpact).slice(0, 4);
  const maxAbs = Math.max(...mapped.map((f) => Math.abs(f.scoreImpact)), 0.05);

  const renderCol = (items, dir) => {
    if (!items.length) {
      return `<p style="font-size:0.78rem; color:var(--muted);">Không có yếu tố nổi bật ở nhóm này.</p>`;
    }
    return items
      .map((f) => {
        const pct = Math.min(100, (Math.abs(f.scoreImpact) / maxAbs) * 100);
        const sign = f.scoreImpact >= 0 ? "+" : "";
        return `
          <div class="driver-row">
            <div class="driver-row-head">
              <span class="driver-name" title="${escapeHtml(f.label_vi)}">${escapeHtml(f.label_vi)}</span>
              <span class="driver-val ${dir} tabular">${sign}${f.scoreImpact.toFixed(2)}</span>
            </div>
            <div class="driver-track"><div class="driver-fill ${dir}" style="width:${pct.toFixed(0)}%"></div></div>
          </div>`;
      })
      .join("");
  };

  document.getElementById("shap-helping").innerHTML = renderCol(helping, "up");
  document.getElementById("shap-hurting").innerHTML = renderCol(hurting, "down");
}

function setFactorCell(prefix, valStr, statusText, statusCls, barPct, subText, tipText) {
  document.getElementById(`fm-${prefix}-val`).textContent = valStr;
  const st = document.getElementById(`fm-${prefix}-st`);
  st.textContent = statusText;
  st.className = `status-pill ${statusCls}`;
  const bar = document.getElementById(`fm-${prefix}-bar`);
  bar.style.width = `${Math.max(8, Math.min(100, barPct))}%`;
  bar.className = `fc-meter-fill ${statusCls}`;
  document.getElementById(`fm-${prefix}-sub`).textContent = subText;
  document.getElementById(`fm-${prefix}-tip`).textContent = tipText;
}

function renderSixFactors(p, res) {
  // 1. Payment History
  const delayDays = Number(p.Delay_from_due_date) || 0;
  const nDelay = Number(p.Num_of_Delayed_Payment) || 0;
  const onTimePct = Math.max(45, Math.min(100, Math.round(100 - nDelay * 2.1 - delayDays * 0.45)));
  const paySt = delayDays <= 7 && nDelay <= 3 ? ["Rất tốt", "good"] : delayDays <= 20 && nDelay <= 10 ? ["Trung bình", "fair"] : ["Cần chú ý", "poor"];
  setFactorCell(
    "pay",
    `${onTimePct}%`,
    paySt[0],
    paySt[1],
    onTimePct,
    `Trễ bình quân ${delayDays} ngày (${nDelay} kỳ)`,
    "Lịch sử trả đúng hạn có trọng số lớn nhất trong thẩm định tín dụng. Thiết lập trích nợ tự động (Auto-Debit) giúp tránh phát sinh quá hạn."
  );

  // 2. Credit Utilization
  const util = Number(p.Credit_Utilization_Ratio) || 0;
  const utilSt = util <= 30 ? ["An toàn", "good"] : util <= 50 ? ["Trung bình", "fair"] : ["Quá cao", "poor"];
  setFactorCell(
    "util",
    `${util.toFixed(1)}%`,
    utilSt[0],
    utilSt[1],
    Math.min(100, util),
    `${p.Num_Credit_Card} thẻ đang hoạt động`,
    "Mức sử dụng dưới 30% tổng hạn mức thẻ cho thấy khả năng kiểm soát dòng tiền lành mạnh và hạn chế áp lực trả nợ ngắn hạn."
  );

  // 3. Debt & Interest
  const dti = res.financial_ratios?.DTI_Ratio_Pct ?? 0;
  const rate = Number(p.Interest_Rate) || 0;
  const debtSt = dti <= 20 && rate <= 12 ? ["Khỏe mạnh", "good"] : dti <= 40 && rate <= 20 ? ["Cân bằng", "fair"] : ["Áp lực lớn", "poor"];
  setFactorCell(
    "debt",
    `${dti}%`,
    debtSt[0],
    debtSt[1],
    Math.min(100, dti * 1.5),
    `Dư nợ ${fmtMoney(p.Outstanding_Debt)}, lãi suất ${rate}%`,
    "Tỷ lệ tổng dư nợ trên thu nhập năm (DTI) kết hợp lãi suất vay là chỉ báo trực tiếp về nguy cơ mất cân đối tài chính."
  );

  // 4. Credit Age
  const months = Number(p.Credit_History_Months) || 0;
  const yrs = (months / 12).toFixed(1);
  const ageSt = months >= 180 ? ["Lâu năm", "good"] : months >= 84 ? ["Ổn định", "fair"] : ["Còn ngắn", "poor"];
  setFactorCell(
    "age",
    `${yrs} năm`,
    ageSt[0],
    ageSt[1],
    Math.min(100, (months / 300) * 100),
    `${months} tháng dữ liệu lịch sử`,
    "Thâm niên tín dụng càng dài, ngân hàng càng có nhiều dữ liệu kiểm chứng độ ổn định tài chính. Nên giữ lại thẻ tín dụng mở sớm nhất."
  );

  // 5. Hard Inquiries
  const inq = Number(p.Num_Credit_Inquiries) || 0;
  const inqSt = inq <= 2 ? ["Thấp", "good"] : inq <= 6 ? ["Trung bình", "fair"] : ["Quá nhiều", "poor"];
  setFactorCell(
    "inq",
    `${inq} lần`,
    inqSt[0],
    inqSt[1],
    Math.max(12, 100 - inq * 7),
    "Yêu cầu tra cứu mở thẻ / vay mới",
    "Mở liên tiếp nhiều hồ sơ vay trong thời gian ngắn thường phát tín hiệu thiếu hụt thanh khoản. Nên giữ tối đa 2–3 lượt tra cứu mỗi năm."
  );

  // 6. Credit Mix
  const mix = p.Credit_Mix || "Standard";
  const mixMap = { Good: ["Tốt", "good", 90], Standard: ["Cơ bản", "fair", 60], Bad: ["Rủi ro", "poor", 25] };
  const [mTxt, mCls, mPct] = mixMap[mix] || mixMap.Standard;
  setFactorCell(
    "mix",
    mTxt,
    mTxt,
    mCls,
    mPct,
    `${p.Num_of_Loan} khoản vay, trả tối thiểu: ${p.Payment_of_Min_Amount === "Yes" ? "Có" : "Không"}`,
    "Sự kết hợp giữa thẻ tín dụng và khoản vay trả góp định kỳ (vay mua xe, mua nhà) cùng thói quen thanh toán toàn bộ dư nợ giúp tăng độ tin cậy."
  );
}

/* ==========================================================================
   HISTORY LEDGER (XSS SAFE)
   ========================================================================== */
function renderHistoryTable() {
  const tbody = document.getElementById("history-tbody");
  if (!HISTORY.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--muted); padding:18px;">Chưa có lịch sử thẩm định nào.</td></tr>`;
    return;
  }
  tbody.innerHTML = HISTORY.map(
    (h, i) => `
      <tr style="cursor:pointer;" onclick="restoreHistory(${i})" title="Mở lại kết quả hồ sơ này">
        <td class="tabular">${escapeHtml(h.time)}</td>
        <td><strong>${escapeHtml(h.name)}</strong></td>
        <td class="tabular"><strong>${Number(h.score)}</strong></td>
        <td><span class="tag ${escapeHtml(h.tier)}">${escapeHtml(h.tier)}</span></td>
        <td><span class="tag ${h.flow_code === "GREEN" ? "Xanh" : h.flow_code === "RED" ? "Do" : "Vang"}">${escapeHtml(h.flow)}</span></td>
      </tr>`
  ).join("");
}

async function restoreHistory(idx) {
  const item = HISTORY[idx];
  if (!item) return;
  populatePortalForm(item.profile, item.name);
  await runScoreAndRender(item.profile, item.name, `Khôi phục lúc ${item.time}`, false);
}

function clearHistory() {
  HISTORY = [];
  localStorage.removeItem("hustbank_history_v4");
  renderHistoryTable();
}

/* ==========================================================================
   WHAT-IF SIMULATOR
   ========================================================================== */
function syncSimulatorFromCurrent() {
  if (!CURRENT_PROFILE || !CURRENT_RESULT) return;
  const p = CURRENT_PROFILE;
  document.getElementById("sim-debt").value = Math.min(5000, Math.round(p.Outstanding_Debt || 0));
  document.getElementById("sim-rate").value = Math.min(34, Math.max(2, Math.round(p.Interest_Rate || 10)));
  document.getElementById("sim-delay").value = Math.min(65, Math.round(p.Delay_from_due_date || 0));
  document.getElementById("sim-ndelay").value = Math.min(28, Math.round(p.Num_of_Delayed_Payment || 0));
  document.getElementById("sim-inq").value = Math.min(18, Math.round(p.Num_Credit_Inquiries || 0));
  document.getElementById("sim-hist").value = Math.min(420, Math.max(12, Math.round(p.Credit_History_Months || 120)));

  updateSimLabels();

  const costAware = document.getElementById("ov-cost-aware").checked;
  const curScore = computeScore300To850(CURRENT_RESULT.probabilities);
  const curStd = CURRENT_RESULT.standard_label || CURRENT_RESULT.predicted_label;
  document.getElementById("sim-cur-score").textContent = curScore;
  const curTag = document.getElementById("sim-cur-tier");
  curTag.textContent = curStd;
  curTag.className = `tag ${curStd}`;

  document.getElementById("sim-new-score").textContent = curScore;
  const newTag = document.getElementById("sim-new-tier");
  newTag.textContent = curStd;
  newTag.className = `tag ${curStd}`;
  document.getElementById("sim-p-good").textContent = `${(CURRENT_RESULT.probabilities.Good * 100).toFixed(1)}%`;
  document.getElementById("sim-p-poor").textContent = `${(CURRENT_RESULT.probabilities.Poor * 100).toFixed(1)}%`;
  const simFlow = document.getElementById("sim-flow");
  if (simFlow) simFlow.textContent = (CURRENT_RESULT.flow_title || "").split("—")[0].trim();
  const simMode = document.getElementById("sim-mode-val");
  if (simMode) simMode.textContent = costAware ? "Cost-Aware Bayes" : "Tiêu chuẩn (Argmax)";

  const box = document.getElementById("sim-delta-box");
  box.className = "sim-delta";
  box.textContent = "Kéo thanh trượt hoặc chọn một kịch bản mẫu để xem xác suất & điểm minh họa thay đổi.";
  LAST_SIM_PROFILE = { ...CURRENT_PROFILE };
}

function updateSimLabels() {
  document.getElementById("sim-debt-val").textContent = fmtMoney(document.getElementById("sim-debt").value);
  document.getElementById("sim-rate-val").textContent = `${document.getElementById("sim-rate").value}%`;
  document.getElementById("sim-delay-val").textContent = `${document.getElementById("sim-delay").value} ngày`;
  document.getElementById("sim-ndelay-val").textContent = `${document.getElementById("sim-ndelay").value} kỳ`;
  document.getElementById("sim-inq-val").textContent = `${document.getElementById("sim-inq").value} lần`;
  document.getElementById("sim-hist-val").textContent = `${document.getElementById("sim-hist").value} tháng`;
}

function applySimScenario(type) {
  if (!CURRENT_PROFILE) return;
  if (type === "payoff") {
    document.getElementById("sim-debt").value = Math.round((CURRENT_PROFILE.Outstanding_Debt || 1000) * 0.5);
  } else if (type === "ontime") {
    document.getElementById("sim-delay").value = 2;
    document.getElementById("sim-ndelay").value = 1;
    document.getElementById("sim-hist").value = Math.min(420, (CURRENT_PROFILE.Credit_History_Months || 120) + 12);
  } else if (type === "refinance") {
    document.getElementById("sim-rate").value = 8;
  } else if (type === "missed") {
    document.getElementById("sim-delay").value = 35;
    document.getElementById("sim-ndelay").value = Math.min(28, (CURRENT_PROFILE.Num_of_Delayed_Payment || 2) + 8);
  }
  onSimChange();
}

function onSimChange() {
  updateSimLabels();
  clearTimeout(SIM_DEBOUNCE);
  SIM_DEBOUNCE = setTimeout(runSimulation, 240);
}

async function runSimulation() {
  if (!CURRENT_PROFILE || !CURRENT_RESULT) return;
  const simProfile = {
    ...CURRENT_PROFILE,
    Outstanding_Debt: Number(document.getElementById("sim-debt").value),
    Interest_Rate: Number(document.getElementById("sim-rate").value),
    Delay_from_due_date: Number(document.getElementById("sim-delay").value),
    Num_of_Delayed_Payment: Number(document.getElementById("sim-ndelay").value),
    Num_Credit_Inquiries: Number(document.getElementById("sim-inq").value),
    Credit_History_Months: Number(document.getElementById("sim-hist").value)
  };
  if (simProfile.Delay_from_due_date <= 5 && simProfile.Outstanding_Debt <= 800 && simProfile.Interest_Rate <= 10) {
    simProfile.Credit_Mix = "Good";
    simProfile.Payment_of_Min_Amount = "No";
  } else if (simProfile.Delay_from_due_date >= 30) {
    simProfile.Credit_Mix = "Bad";
    simProfile.Payment_of_Min_Amount = "Yes";
  }
  LAST_SIM_PROFILE = simProfile;

  const costAware = document.getElementById("ov-cost-aware").checked;
  const curScore = computeScore300To850(CURRENT_RESULT.probabilities);
  const curPoorPct = CURRENT_RESULT.probabilities.Poor * 100;

  try {
    const res = await callPredictAPI(simProfile, costAware);
    const newScore = computeScore300To850(res.probabilities);
    const newStd = res.standard_label || res.predicted_label;
    const delta = newScore - curScore;
    const newPoorPct = res.probabilities.Poor * 100;
    const dPoor = newPoorPct - curPoorPct;
    const flowShort = (res.flow_title || "").split("—")[0].trim();

    document.getElementById("sim-new-score").textContent = newScore;
    const newTag = document.getElementById("sim-new-tier");
    newTag.textContent = newStd;
    newTag.className = `tag ${newStd}`;

    document.getElementById("sim-p-good").textContent = `${(res.probabilities.Good * 100).toFixed(1)}%`;
    document.getElementById("sim-p-poor").textContent = `${newPoorPct.toFixed(1)}%`;
    const simFlow = document.getElementById("sim-flow");
    if (simFlow) simFlow.textContent = flowShort;
    const simMode = document.getElementById("sim-mode-val");
    if (simMode) simMode.textContent = costAware ? "Cost-Aware Bayes" : "Tiêu chuẩn (Argmax)";

    const box = document.getElementById("sim-delta-box");
    const dPoorStr = `${dPoor >= 0 ? "+" : ""}${dPoor.toFixed(1)} điểm %`;
    if (delta > 0) {
      box.className = "sim-delta up";
      box.textContent = `Điểm minh họa tăng +${delta} (${curScore} → ${newScore}) · P(Poor) đổi ${dPoorStr} · Nhãn chuẩn: ${newStd} · ${flowShort}.`;
    } else if (delta < 0) {
      box.className = "sim-delta down";
      box.textContent = `Điểm minh họa giảm ${delta} (${curScore} → ${newScore}) · P(Poor) đổi ${dPoorStr} · Nhãn chuẩn: ${newStd} · ${flowShort}.`;
    } else {
      box.className = "sim-delta";
      box.textContent = `Điểm minh họa giữ ổn định ở mức ${newScore} · P(Poor) đổi ${dPoorStr} · Nhãn chuẩn: ${newStd} · ${flowShort}.`;
    }
  } catch (err) {
    console.error("Simulation error:", err);
  }
}

function resetSimulator() {
  syncSimulatorFromCurrent();
}

async function applySimToProfile() {
  if (!LAST_SIM_PROFILE) return;
  populatePortalForm(LAST_SIM_PROFILE, CURRENT_CUSTOMER_NAME);
  await runScoreAndRender(LAST_SIM_PROFILE, CURRENT_CUSTOMER_NAME, "Cập nhật từ kịch bản mô phỏng", true);
  switchView("overview");
}

/* ==========================================================================
   ENTERPRISE BATCH SCORING
   ========================================================================== */
function showBatchError(msg) {
  const el = document.getElementById("p-batch-error");
  el.textContent = msg;
  el.className = "alert-strip error";
}

function hideBatchError() {
  const el = document.getElementById("p-batch-error");
  el.textContent = "";
  el.className = "alert-strip";
}

async function uploadPortalBatch() {
  hideBatchError();
  const inp = document.getElementById("p-batch-file");
  if (!inp.files.length) {
    showBatchError("Chưa chọn tệp dữ liệu. Hãy chọn một tệp CSV hợp lệ trước khi tải lên.");
    return;
  }
  const costAware = document.getElementById("p-batch-cost-aware").checked;
  const fd = new FormData();
  fd.append("file", inp.files[0]);
  try {
    const res = await fetch(`/api/predict-batch?cost_aware_mode=${costAware}`, { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) {
      showBatchError(data.detail || "Tệp CSV không đúng định dạng cột yêu cầu.");
      return;
    }
    renderPortalBatch(data);
  } catch (err) {
    showBatchError(`Không thể kết nối máy chủ: ${err.message}`);
  }
}

async function runPortalSampleBatch() {
  hideBatchError();
  const costAware = document.getElementById("p-batch-cost-aware").checked;
  try {
    const res = await fetch(`/api/predict-sample-batch?cost_aware_mode=${costAware}`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      showBatchError(data.detail || "Không chạy được tệp mẫu.");
      return;
    }
    renderPortalBatch(data);
  } catch (err) {
    showBatchError(`Lỗi kết nối máy chủ: ${err.message}`);
  }
}

function renderPortalBatch(d) {
  document.getElementById("p-batch-result").style.display = "block";
  document.getElementById("p-btn-dl-batch").style.display = "inline-flex";
  const da = d.dirty_audit || {};

  document.getElementById("p-batch-kpis").innerHTML = `
    <div class="kpi-cell"><small>Tổng hồ sơ (${escapeHtml(d.elapsed_ms)} ms)</small><strong>${Number(d.total_rows)} hồ sơ</strong></div>
    <div class="kpi-cell"><small>Lỗi dữ liệu tự làm sạch</small><strong style="color:var(--emerald)">${Number(da.total_issues_auto_fixed ?? 0)} ô lỗi</strong></div>
    <div class="kpi-cell"><small>Duyệt ngay (Luồng Xanh)</small><strong style="color:var(--good)">${Number(d.flow_counts["Luồng Xanh"] || 0)} HS</strong></div>
    <div class="kpi-cell"><small>Thẩm định thêm (Luồng Vàng)</small><strong style="color:var(--std)">${Number(d.flow_counts["Luồng Vàng"] || 0)} HS</strong></div>
    <div class="kpi-cell"><small>Từ chối rủi ro (Luồng Đỏ)</small><strong style="color:var(--poor)">${Number(d.flow_counts["Luồng Đỏ"] || 0)} HS</strong></div>
  `;

  document.querySelector("#p-batch-table tbody").innerHTML = d.preview
    .map((r) => {
      const fCls = r.Underwriting_Flow.includes("Xanh") ? "Xanh" : r.Underwriting_Flow.includes("Đỏ") ? "Do" : "Vang";
      return `<tr>
        <td class="tabular">${escapeHtml(r.ID)}</td>
        <td class="tabular">${escapeHtml(r.Customer_ID)}</td>
        <td>${escapeHtml(OCC_VI[r.Occupation_Cleaned] || r.Occupation_Cleaned)}</td>
        <td class="tabular">${fmtMoney(r.Outstanding_Debt_Cleaned)}</td>
        <td class="tabular">${Number(r.Interest_Rate_Cleaned)}%</td>
        <td><span class="tag ${escapeHtml(r.Standard_Label || r.Predicted_Credit_Score)}">${escapeHtml(r.Standard_Label || r.Predicted_Credit_Score)}</span></td>
        <td class="tabular">${(Number(r.Prob_Poor) * 100).toFixed(1)}%</td>
        <td class="tabular">${(Number(r.Prob_Good) * 100).toFixed(1)}%</td>
        <td><span class="tag ${fCls}">${escapeHtml(r.Underwriting_Flow)}</span></td>
      </tr>`;
    })
    .join("");
}

initPortal();
