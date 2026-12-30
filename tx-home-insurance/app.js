import {
  CarrierRegistry,
  createModel01Plugin,
  createModel02Plugin,
  createModel03Plugin,
  createModel04Plugin,
  createModel05Plugin,
  createModel06Plugin,
  createModel07Plugin,
  createModel08Plugin,
  createModel09Plugin,
  createModel10Plugin,
  createModel11Plugin,
  createModel12Plugin,
  createModel13Plugin,
  createModel14Plugin,
  createModel15Plugin,
  createModel16Plugin,
  createModel17Plugin,
  createModel18Plugin,
  createModel19Plugin,
  createModel20Plugin,
  createModel21Plugin,
  createModel22Plugin,
  createModel23Plugin,
  createModel24Plugin,
  createModel25Plugin,
  createModel26Plugin,
  createModel27Plugin,
  createModel28Plugin,
  estimateAcrossCarriers,
  findBestDeals,
  applyCreditMultiplier,
  applyCreditMultiplierToCurve,
  selectedEstimateCreditMultiplier,
} from "./engine/index.js";

const STORAGE_KEY = "rodrcode_tx_ho_estimator_v2";

const DEFAULT_INPUT = {
  coverageA: 400000,
  rebuildCost: 400000,
  otherStructuresPct: 10,
  covCPct: 50,
  lossOfUsePct: 20,
  liability: 300000,
  medPay: 5000,
  aopDed: "1%",
  whDed: "2%",
  yearBuilt: 2010,
  ratingYear: 2026,
  roofAge: 8,
  impactClass: 0,
  endorsements: {
    homeProtector: true,
    earthquake: false,
    slab: false,
    mold: false,
    technology: false,
    waterDamage: false,
  },
  discounts: {
    claimsFree: true,
    loyalty60Mo: false,
    multiProductBank: false,
    autoHomeBasic: false,
    multiProductVpp: false,
    connectedHome: false,
  },
};

const DEFAULT_COMPARE = {
  creditProfile: "good",
  includeMilitaryOnly: true,
  showAll: false,
  search: "",
};

const DEFAULT_BEST_DEAL = {
  minCoverageA: 400000,
  minCovCPct: 50,
  minLiability: 300000,
  maxAopDed: "2%",
  maxWhDed: "3%",
  requiredEndorsements: {
    homeProtector: true,
    earthquake: false,
    slab: false,
    mold: false,
    technology: false,
    waterDamage: false,
  },
  includeMilitaryOnly: true,
  allowCallOnlyDeductibles: true,
  creditProfile: "good",
};

const fmtCurrency = (n) =>
  "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtWhole = (n) =>
  "$" + Math.round(Number(n)).toLocaleString("en-US");

function dedToDollars(ded, covA) {
  if (ded.endsWith("%")) {
    return Math.round((parseFloat(ded) / 100) * covA);
  }
  return Number(ded.replace(/[^0-9.]/g, "")) || 0;
}

function shortInsurerName(name) {
  return name
    .replace(/ INSURANCE COMPANY OF TEXAS$/i, "")
    .replace(/ INSURANCE COMPANY OF THE SOUTHEAST$/i, " (SE)")
    .replace(/ INSURANCE COMPANY$/i, "")
    .replace(/ PROPERTY AND CASUALTY$/i, " P&C")
    .replace(/ RECIPROCAL EXCHANGE$/i, " (PURE)")
    .replace(/UNITED SERVICES AUTOMOBILE ASSOCIATION/i, "USAA")
    .trim();
}

const registry = new CarrierRegistry();
let plugin = null;
let helpInsureDataset = null;
let marketPolicies = [];
let state = {
  activeCarrierId: "model-01",
  mode: "range", // "range" | "calibrated"
  input: structuredClone(DEFAULT_INPUT),
  calibration: null,
  compare: structuredClone(DEFAULT_COMPARE),
  bestDeal: structuredClone(DEFAULT_BEST_DEAL),
  bestDealSync: "synced",
  bestDealHome: null,
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem("rodrcode_tx_ho_estimator_v1");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.input) {
      if (parsed.activeCarrierId && /^model-\d{2}$/.test(parsed.activeCarrierId)) {
        state.activeCarrierId = parsed.activeCarrierId;
      }
      state.mode = parsed.mode === "calibrated" ? "calibrated" : "range";
      state.input = {
        ...structuredClone(DEFAULT_INPUT),
        ...parsed.input,
        endorsements: { ...DEFAULT_INPUT.endorsements, ...(parsed.input.endorsements || {}) },
        discounts: { ...DEFAULT_INPUT.discounts, ...(parsed.input.discounts || {}) },
      };
      state.calibration = parsed.calibration || null;
      if (parsed.compare) {
        state.compare = { ...structuredClone(DEFAULT_COMPARE), ...parsed.compare };
      }
      if (["custom", "generic", "cleared"].includes(parsed.bestDealSync) && parsed.bestDeal && parsed.bestDealHome) {
        state.bestDealSync = parsed.bestDealSync;
        state.bestDealHome = {
          ...structuredClone(DEFAULT_INPUT),
          ...parsed.bestDealHome,
        };
      }
      if (parsed.bestDeal) {
        state.bestDeal = {
          ...structuredClone(DEFAULT_BEST_DEAL),
          ...parsed.bestDeal,
          requiredEndorsements: {
            ...DEFAULT_BEST_DEAL.requiredEndorsements,
            ...(parsed.bestDeal.requiredEndorsements || {}),
          },
        };
      }
    }
  } catch {
    // Ignore corrupt localStorage
  }
}

function saveState() {
  updateSyncedBestDeal();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

const el = (id) => document.getElementById(id);

function populateRoofAges() {
  const sel = el("roof-age");
  sel.textContent = "";
  for (let i = 0; i <= 29; i++) {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = i === 0 ? "0 (New roof)" : `${i} year${i === 1 ? "" : "s"}`;
    sel.appendChild(opt);
  }
  const opt30 = document.createElement("option");
  opt30.value = "30+";
  opt30.textContent = "30+ years";
  sel.appendChild(opt30);
}

// Some carrier models price only the core coverages. Keep the user's selections
// so they are restored when switching to a carrier that prices these options.
const UNSUPPORTED_CONTROLS = {
  "model-08": {
    endorsements: true,
    controls: {
      "roof-age": "roof age",
      "impact-class": "roof impact class",
      "disc-loyalty": "loyalty discount",
      "disc-bank": "bank discount",
      "disc-auto": "auto bundle discount",
      "disc-vpp": "other policy discount",
      "disc-connected": "connected home discount",
    },
  },
  "model-09": {
    endorsements: true,
    controls: {
      "other-structures": "other structures",
      "cov-c-pct": "personal property",
      "loss-of-use": "loss of use",
      "med-pay": "medical payments",
      "impact-class": "roof impact class",
      "disc-loyalty": "loyalty discount",
      "disc-bank": "bank discount",
      "disc-auto": "auto bundle discount",
      "disc-vpp": "other policy discount",
      "disc-connected": "connected home discount",
    },
  },
};
const ENDORSEMENT_CONTROLS = ["end-hp", "end-eq", "end-slab", "end-mold", "end-tech", "end-water"];

function unsupportedControlInfo() {
  return plugin ? (UNSUPPORTED_CONTROLS[plugin.id] ?? null) : null;
}

function syncOptionalCoverageControls() {
  const info = unsupportedControlInfo();
  let note = "";
  if (info) {
    const list = Object.values(info.controls);
    note = `This carrier's estimate does not include optional endorsements and does not separately price ${list.slice(0, -1).join(", ")}, or ${list[list.length - 1]}. Your selections are kept for other carriers.`;
  }
  const noteEl = el("optional-coverage-note");
  if (noteEl) {
    noteEl.textContent = note;
    noteEl.hidden = !note;
  }
  const all = new Set(ENDORSEMENT_CONTROLS);
  for (const entry of Object.values(UNSUPPORTED_CONTROLS)) {
    for (const id of Object.keys(entry.controls)) all.add(id);
  }
  for (const id of all) {
    const control = el(id);
    if (!control) continue;
    const disabled = Boolean(info && ((info.endorsements && ENDORSEMENT_CONTROLS.includes(id)) || Object.hasOwn(info.controls, id)));
    control.disabled = disabled;
    const item = control.closest(".check-item");
    if (item) item.classList.toggle("check-unavailable", disabled);
  }
  return note;
}

function syncCarrierPicker() {
  const select = el("active-carrier");
  if (!select) return;
  select.value = state.activeCarrierId || (plugin ? plugin.id : "model-01");
  const badge = el("carrier-confidence");
  if (badge && plugin && helpInsureDataset) {
    const calibrated = state.mode === "calibrated" && state.calibration;
    const isEst = Boolean(plugin.isEstimated);
    const confidence = isEst ? (calibrated ? "Medium" : "Low") : calibrated ? "High" : "Medium";
    badge.className = "badge conf-" + confidence.toLowerCase();
    badge.textContent = isEst ? "Confidence: " + confidence + " (Estimated)" : "Confidence: " + confidence;
    badge.hidden = false;
  }
}

function syncFormFromState() {
  syncCarrierPicker();
  const inp = state.input;
  el("cov-a-range").value = String(Math.min(1500000, Math.max(150000, inp.coverageA)));
  el("cov-a-num").value = String(inp.coverageA);
  el("rebuild-cost").value = String(inp.rebuildCost ?? inp.coverageA);
  el("other-structures").value = String(inp.otherStructuresPct ?? 10);
  el("cov-c-pct").value = String(inp.covCPct);
  el("loss-of-use").value = String(inp.lossOfUsePct ?? 20);
  el("liability").value = String(inp.liability);
  el("med-pay").value = String(inp.medPay ?? 5000);
  el("wh-ded").value = inp.whDed;
  el("aop-ded").value = inp.aopDed;
  el("year-built").value = String(inp.yearBuilt);
  el("roof-age").value = String(inp.roofAge);
  el("impact-class").value = String(inp.impactClass);

  el("end-hp").checked = Boolean(inp.endorsements.homeProtector);
  el("end-eq").checked = Boolean(inp.endorsements.earthquake);
  el("end-slab").checked = Boolean(inp.endorsements.slab);
  el("end-mold").checked = Boolean(inp.endorsements.mold);
  el("end-tech").checked = Boolean(inp.endorsements.technology);
  el("end-water").checked = Boolean(inp.endorsements.waterDamage);

  el("disc-claims").checked = Boolean(inp.discounts.claimsFree);
  el("disc-loyalty").checked = Boolean(inp.discounts.loyalty60Mo);
  el("disc-bank").checked = Boolean(inp.discounts.multiProductBank);
  el("disc-auto").checked = Boolean(inp.discounts.autoHomeBasic);
  el("disc-vpp").checked = Boolean(inp.discounts.multiProductVpp);
  el("disc-connected").checked = Boolean(inp.discounts.connectedHome);

  const isCal = state.mode === "calibrated";
  el("mode-range-btn").setAttribute("aria-pressed", String(!isCal));
  el("mode-cal-btn").setAttribute("aria-pressed", String(isCal));
  el("calibration-panel").hidden = !isCal;

  if (state.calibration) {
    el("cal-premium").value = String(state.calibration.currentAnnualPremium);
  }

  // Compare controls
  el("cc-credit").value = state.compare.creditProfile;
  el("cc-military").checked = Boolean(state.compare.includeMilitaryOnly);
  el("cc-search").value = state.compare.search || "";
  el("cc-toggle-all").textContent = state.compare.showAll ? "Show Top 10" : "Show All 29";

  syncBestDealForm();
  syncSimpleControls();
}

function updateSyncedBestDeal() {
  if (state.bestDealSync !== "synced") return;
  const inp = state.input;
  state.bestDeal = {
    minCoverageA: inp.coverageA,
    minCovCPct: inp.covCPct,
    minLiability: inp.liability,
    maxWhDed: inp.whDed,
    maxAopDed: inp.aopDed,
    requiredEndorsements: { ...inp.endorsements },
    includeMilitaryOnly: Boolean(state.compare.includeMilitaryOnly),
    allowCallOnlyDeductibles: true,
    creditProfile: state.compare.creditProfile === "average" ? "average" : "good",
  };
  state.bestDealHome = null;
}

function bestDealHomeInput() {
  return state.bestDealSync === "synced" ? state.input : (state.bestDealHome || state.input);
}

function syncBestDealFormIfSynced() {
  if (state.bestDealSync === "synced") syncBestDealForm();
}

function stopBestDealSync() {
  if (state.bestDealSync === "synced") {
    state.bestDealHome = structuredClone(state.input);
  }
  state.bestDealSync = "custom";
}

function setTextIfChanged(id, text) {
  const target = el(id);
  if (target && target.textContent !== text) target.textContent = text;
}

function renderBestDealStatus() {
  let status = "Synced with your inputs above";
  if (state.bestDealSync !== "synced") {
    let detail = "Custom settings.";
    if (state.bestDealSync === "generic") detail = "Generic example.";
    if (state.bestDealSync === "cleared") detail = "No coverage limits set.";
    if (el("bd-sync-badge").textContent !== "Custom — not synced") {
      el("bd-sync-badge").textContent = "Custom — not synced";
    }
    el("bd-sync-badge").hidden = false;
    status = detail + " Select Sync to use your inputs above again.";
  } else {
    el("bd-sync-badge").hidden = true;
    setTextIfChanged("bd-sync-badge", "");
  }
  setTextIfChanged("bd-sync-text", status);
  el("bd-sync-status").setAttribute("data-mode", state.bestDealSync);

  const home = bestDealHomeInput();
  const roof = home.roofAge === "30+" ? "30+ years" : home.roofAge + (Number(home.roofAge) === 1 ? " year" : " years");
  const items = [
    ["Year built", String(home.yearBuilt)],
    ["Roof age", roof],
    ["Impact class", "Class " + home.impactClass],
    ["Rebuild cost", fmtWhole(home.rebuildCost ?? home.coverageA)],
    ["Other structures", (home.otherStructuresPct ?? 10) + "%"],
    ["Loss of use", (home.lossOfUsePct ?? 20) + "%"],
    ["Medical payments", fmtWhole(home.medPay ?? 5000)],
  ];
  setTextIfChanged("bd-home-summary", "Built " + home.yearBuilt + " · Roof age " + roof + " · " + (state.bestDeal.creditProfile === "average" ? "Average credit" : "Good credit"));
  const list = el("bd-home-details");
  const signature = JSON.stringify(items);
  if (list.dataset.signature !== signature) {
    list.dataset.signature = signature;
    list.textContent = "";
    for (const [label, value] of items) {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = label;
      dd.textContent = value;
      row.append(dt, dd);
      list.appendChild(row);
    }
  }
  const activeDiscounts = Object.values(home.discounts || {}).filter(Boolean).length;
  setTextIfChanged("bd-home-discounts", activeDiscounts === 0
    ? "No policy discounts selected."
    : activeDiscounts === 1 ? "1 policy discount selected." : activeDiscounts + " policy discounts selected.");
}

function syncBestDealForm() {
  updateSyncedBestDeal();
  const bd = state.bestDeal;
  el("bd-cov-a").value = bd.minCoverageA == null ? "" : String(bd.minCoverageA);
  el("bd-cov-c").value = bd.minCovCPct == null ? "" : String(bd.minCovCPct);
  el("bd-liability").value = bd.minLiability == null ? "" : String(bd.minLiability);
  el("bd-credit").value = bd.creditProfile;
  el("bd-max-wh").value = bd.maxWhDed;
  el("bd-max-aop").value = bd.maxAopDed;
  el("bd-req-hp").checked = Boolean(bd.requiredEndorsements.homeProtector);
  el("bd-req-slab").checked = Boolean(bd.requiredEndorsements.slab);
  el("bd-req-water").checked = Boolean(bd.requiredEndorsements.waterDamage);
  el("bd-req-eq").checked = Boolean(bd.requiredEndorsements.earthquake);
  el("bd-req-mold").checked = Boolean(bd.requiredEndorsements.mold);
  el("bd-req-tech").checked = Boolean(bd.requiredEndorsements.technology);
  el("bd-military").checked = Boolean(bd.includeMilitaryOnly);
  el("bd-call-only").checked = Boolean(bd.allowCallOnlyDeductibles);

  renderBestDealStatus();
}

function readFormIntoState() {
  const covA = Math.max(50000, Math.min(3000000, Number(el("cov-a-num").value) || 400000));
  const rebuild = Math.max(50000, Math.min(3000000, Number(el("rebuild-cost").value) || covA));
  const roofVal = el("roof-age").value;

  state.input = {
    coverageA: covA,
    rebuildCost: rebuild,
    otherStructuresPct: Number(el("other-structures").value) || 10,
    covCPct: Number(el("cov-c-pct").value),
    lossOfUsePct: Number(el("loss-of-use").value) || 20,
    liability: Number(el("liability").value),
    medPay: Number(el("med-pay").value) || 5000,
    aopDed: el("aop-ded").value,
    whDed: el("wh-ded").value,
    yearBuilt: Math.max(1900, Math.min(2026, Number(el("year-built").value) || 2010)),
    ratingYear: 2026,
    roofAge: roofVal === "30+" ? "30+" : Number(roofVal),
    impactClass: Number(el("impact-class").value),
    endorsements: {
      homeProtector: el("end-hp").checked,
      earthquake: el("end-eq").checked,
      slab: el("end-slab").checked,
      mold: el("end-mold").checked,
      technology: el("end-tech").checked,
      waterDamage: el("end-water").checked,
    },
    discounts: {
      claimsFree: el("disc-claims").checked,
      loyalty60Mo: el("disc-loyalty").checked,
      multiProductBank: el("disc-bank").checked,
      autoHomeBasic: el("disc-auto").checked,
      multiProductVpp: el("disc-vpp").checked,
      connectedHome: el("disc-connected").checked,
    },
  };
}

function readBestDealFormIntoState() {
  state.bestDeal = {
    minCoverageA: el("bd-cov-a").value.trim() === "" ? null : Math.max(50000, Math.min(3000000, Number(el("bd-cov-a").value) || 400000)),
    minCovCPct: el("bd-cov-c").value === "" ? null : Number(el("bd-cov-c").value),
    minLiability: el("bd-liability").value === "" ? null : Number(el("bd-liability").value),
    creditProfile: el("bd-credit").value === "average" ? "average" : "good",
    maxWhDed: el("bd-max-wh").value,
    maxAopDed: el("bd-max-aop").value,
    requiredEndorsements: {
      homeProtector: el("bd-req-hp").checked,
      slab: el("bd-req-slab").checked,
      waterDamage: el("bd-req-water").checked,
      earthquake: el("bd-req-eq").checked,
      mold: el("bd-req-mold").checked,
      technology: el("bd-req-tech").checked,
    },
    includeMilitaryOnly: el("bd-military").checked,
    allowCallOnlyDeductibles: el("bd-call-only").checked,
  };
}

function getActiveCalibrationMap() {
  const cal = state.mode === "calibrated" && state.calibration ? state.calibration : undefined;
  return cal && plugin ? { [plugin.id]: cal } : undefined;
}

function renderWindHailChart(points, activeDed, covA) {
  const svg = el("wh-chart");
  svg.textContent = "";
  const NS = "http://www.w3.org/2000/svg";

  const sorted = [...points].sort((a, b) => dedToDollars(a.deductible, covA) - dedToDollars(b.deductible, covA));
  const maxTotal = Math.max(...sorted.map((p) => p.total), 1);

  const rowH = 30;
  const padTop = 10;
  const labelW = 122;
  const barMaxW = 260;
  const totalH = padTop + sorted.length * rowH + 8;
  svg.setAttribute("viewBox", `0 0 520 ${totalH}`);

  sorted.forEach((pt, idx) => {
    const y = padTop + idx * rowH;
    const isActive = pt.deductible === activeDed;
    const dollars = dedToDollars(pt.deductible, covA);
    const labelText = pt.deductible.endsWith("%")
      ? `${pt.deductible} (${fmtWhole(dollars)})${pt.availableNotAlwaysOnline ? "*" : ""}`
      : `${pt.deductible}${pt.availableNotAlwaysOnline ? "*" : ""}`;

    const lbl = document.createElementNS(NS, "text");
    lbl.setAttribute("x", String(labelW - 8));
    lbl.setAttribute("y", String(y + 17));
    lbl.setAttribute("text-anchor", "end");
    lbl.setAttribute("class", "wh-label");
    lbl.textContent = labelText;
    svg.appendChild(lbl);

    const barW = Math.max(8, Math.round((pt.total / maxTotal) * barMaxW));
    const rect = document.createElementNS(NS, "rect");
    rect.setAttribute("x", String(labelW));
    rect.setAttribute("y", String(y + 4));
    rect.setAttribute("width", String(barW));
    rect.setAttribute("height", "18");
    rect.setAttribute("rx", "4");
    rect.setAttribute("class", isActive ? "wh-bar-active" : "wh-bar");
    svg.appendChild(rect);

    const val = document.createElementNS(NS, "text");
    val.setAttribute("x", String(labelW + barW + 8));
    val.setAttribute("y", String(y + 17));
    val.setAttribute("class", isActive ? "wh-val-active" : "wh-val");
    const deltaStr = isActive
      ? "current"
      : `${pt.deltaVsCurrent >= 0 ? "+" : "-"}${fmtWhole(Math.abs(pt.deltaVsCurrent))}`;
    val.textContent = `${fmtWhole(pt.total)} (${deltaStr})`;
    svg.appendChild(val);
  });
}

function addRow(tbody, label, amount, cls = "") {
  const tr = document.createElement("tr");
  if (cls) tr.className = cls;
  const td1 = document.createElement("td");
  td1.textContent = label;
  const td2 = document.createElement("td");
  td2.className = "num";
  td2.textContent = fmtCurrency(amount);
  tr.append(td1, td2);
  tbody.appendChild(tr);
}

function renderBreakdown(est) {
  const tbody = el("breakdown-body");
  tbody.textContent = "";

  const sortedPerils = Object.entries(est.perils).sort((a, b) => b[1] - a[1]);
  for (const [peril, val] of sortedPerils) {
    addRow(tbody, peril, val);
  }
  addRow(tbody, "Expense Fee (flat)", est.expenseFee);
  addRow(tbody, "Section I & II Subtotal", est.sec12Total, "subtotal");

  for (const [name, val] of Object.entries(est.endorsements)) {
    if (val > 0) addRow(tbody, name, val);
  }
  if (est.endorsementsTotal > 0) {
    addRow(tbody, "Endorsements Subtotal", est.endorsementsTotal, "subtotal");
  }

  if (est.surcharges.fairPlan > 0) addRow(tbody, "Texas FAIR Plan Assessment", est.surcharges.fairPlan);
  if (est.surcharges.vff > 0) addRow(tbody, "Volunteer Fire Fund", est.surcharges.vff);
  addRow(tbody, "Estimated Annual Total", est.total, "grand-total");
}

function renderCrossCarrierChart(rows) {
  const svg = el("cc-chart");
  svg.textContent = "";
  const NS = "http://www.w3.org/2000/svg";

  const chartRows = rows.slice(0, 10);

  if (chartRows.length === 0) {
    svg.setAttribute("viewBox", "0 0 640 40");
    return;
  }

  const maxVal = Math.max(...chartRows.map((r) => r.annualEstimate), 1);
  const rowH = 27;
  const padTop = 8;
  const labelW = 205;
  const barMaxW = 315;
  const totalH = padTop + chartRows.length * rowH + 8;
  svg.setAttribute("viewBox", `0 0 640 ${totalH}`);

  chartRows.forEach((row, idx) => {
    const y = padTop + idx * rowH;
    const shortName = shortInsurerName(row.insurer);
    const labelStr = `#${row.rank} ${shortName.length > 26 ? shortName.slice(0, 25) + "…" : shortName}`;

    const lbl = document.createElementNS(NS, "text");
    lbl.setAttribute("x", String(labelW - 8));
    lbl.setAttribute("y", String(y + 16));
    lbl.setAttribute("text-anchor", "end");
    lbl.setAttribute("class", "cc-label");
    lbl.textContent = labelStr;
    svg.appendChild(lbl);

    const barW = Math.max(8, Math.round((row.annualEstimate / maxVal) * barMaxW));
    const rect = document.createElementNS(NS, "rect");
    rect.setAttribute("x", String(labelW));
    rect.setAttribute("y", String(y + 4));
    rect.setAttribute("width", String(barW));
    rect.setAttribute("height", "16");
    rect.setAttribute("rx", "4");
    rect.setAttribute("class", "cc-bar-rel");
    svg.appendChild(rect);

    const val = document.createElementNS(NS, "text");
    val.setAttribute("x", String(labelW + barW + 8));
    val.setAttribute("y", String(y + 16));
    val.setAttribute("class", "cc-val");
    val.textContent = `${fmtWhole(row.annualEstimate)}/yr`;
    svg.appendChild(val);
  });
}

function makeConfidenceBadge(confidence, reason) {
  const span = document.createElement("span");
  const cls =
    confidence === "High" ? "conf-high" : confidence === "Medium" ? "conf-medium" : "conf-low";
  span.className = `badge ${cls}`;
  span.textContent = confidence;
  span.title = reason;
  return span;
}

function makeSourceBadge(sourceType) {
  const span = document.createElement("span");
  span.className = sourceType === "detailed-model" ? "badge badge-detail" : "badge badge-relativity";
  span.textContent = sourceType === "detailed-model" ? "Detailed model" : "sample-based";
  return span;
}

function renderCrossCarrier() {
  if (!plugin || !helpInsureDataset) return;

  const res = estimateAcrossCarriers(state.input, registry, helpInsureDataset, {
    anchorCarrierId: state.activeCarrierId,
    calibrationByCarrier: getActiveCalibrationMap(),
    creditProfile: state.compare.creditProfile,
    includeMilitaryOnly: state.compare.includeMilitaryOnly,
  });

  const q = (state.compare.search || "").trim().toLowerCase();
  const filtered = res.rows.filter(
    (r) => !q || r.insurer.toLowerCase().includes(q) || r.policyForm.toLowerCase().includes(q)
  );

  renderCrossCarrierChart(filtered);
  renderSimpleCompare(res.rows.filter((r) => state.compare.includeMilitaryOnly || !r.isMilitaryOnly));

  const visible = state.compare.showAll || q ? filtered : filtered.slice(0, 10);
  el("cc-toggle-all").textContent = state.compare.showAll
    ? "Show Top 10"
    : `Show All ${filtered.length}`;

  const tbody = el("cc-body");
  tbody.textContent = "";

  for (const row of visible) {
    const tr = document.createElement("tr");

    const tdRank = document.createElement("td");
    tdRank.textContent = String(row.rank);

    const tdName = document.createElement("td");
    const nameStrong = document.createElement("strong");
    nameStrong.textContent = row.insurer;
    const sub = document.createElement("span");
    sub.className = "cell-sub";
    sub.textContent = row.eligibilityNote
      ? `${row.policyForm} · ${row.eligibilityNote}`
      : row.policyForm;
    tdName.append(nameStrong, sub);

    const tdConf = document.createElement("td");
    tdConf.appendChild(makeConfidenceBadge(row.confidence, row.confidenceReason));

    const tdEst = document.createElement("td");
    tdEst.className = "num";
    const estMain = document.createElement("strong");
    estMain.textContent = fmtWhole(row.annualEstimate);
    const estRange = document.createElement("span");
    estRange.className = "cell-sub";
    estRange.textContent = `${fmtWhole(row.range.low)}–${fmtWhole(row.range.high)}`;
    tdEst.append(estMain, estRange);

    const tdDelta = document.createElement("td");
    tdDelta.className = "num";
    if (row.carrierId === state.activeCarrierId && row.deltaVsAnchor === 0) {
      tdDelta.textContent = "Selected";
    } else {
      const sign = row.deltaVsAnchor > 0 ? "+" : "-";
      const span = document.createElement("span");
      span.className = row.deltaVsAnchor <= 0 ? "delta-good" : "delta-bad";
      span.textContent = `${sign}${fmtWhole(Math.abs(row.deltaVsAnchor))}`;
      const pct = document.createElement("span");
      pct.className = "cell-sub";
      pct.textContent = `${row.deltaVsAnchor > 0 ? "+" : ""}${row.pctVsAnchor.toFixed(1)}%`;
      tdDelta.append(span, pct);
    }

    const tdAm = document.createElement("td");
    tdAm.className = "num";
    tdAm.textContent = `${row.amBest ?? "—"} / ${row.complaintIndex !== null ? row.complaintIndex.toFixed(2) : "—"}`;

    tr.append(tdRank, tdName, tdConf, tdEst, tdDelta, tdAm);
    tbody.appendChild(tr);
  }
}

function buildDealCard(opt, highlightLabel) {
  const card = document.createElement("article");
  card.className = "deal-card";

  const head = document.createElement("div");
  head.className = "deal-head";

  const left = document.createElement("div");
  const title = document.createElement("div");
  title.className = "deal-title";
  const rankBadge = document.createElement("span");
  rankBadge.className = "deal-rank";
  rankBadge.textContent = highlightLabel || `#${opt.rank}`;
  title.append(rankBadge, document.createTextNode(opt.insurer));

  const sub = document.createElement("span");
  sub.className = "cell-sub";
  sub.textContent = `${opt.policyForm} · AM Best: ${opt.amBest ?? "—"} · Complaint Idx: ${opt.complaintIndex !== null ? opt.complaintIndex.toFixed(2) : "—"}`;

  const badges = document.createElement("div");
  badges.className = "deal-badges";
  badges.append(
    makeConfidenceBadge(`Confidence: ${opt.confidence}`, opt.confidenceReason)
  );

  left.append(title, sub, badges);

  const right = document.createElement("div");
  right.className = "deal-price-col";
  const price = document.createElement("div");
  price.className = "deal-price";
  price.textContent = `${fmtWhole(opt.estimatedAnnual)}/yr`;

  const range = document.createElement("div");
  range.className = "deal-range";
  range.textContent = `Range: ${fmtWhole(opt.range.low)}–${fmtWhole(opt.range.high)}`;

  const sav = document.createElement("div");
  sav.className = opt.savingsVsCurrent >= 0 ? "deal-savings delta-good" : "deal-savings delta-bad";
  if (opt.savingsVsCurrent >= 0) {
    sav.textContent = `Saves ${fmtWhole(opt.savingsVsCurrent)}/yr (${opt.savingsPct.toFixed(1)}%)`;
  } else {
    sav.textContent = `+${fmtWhole(Math.abs(opt.savingsVsCurrent))}/yr vs current`;
  }
  right.append(price, range, sav);

  head.append(left, right);

  const specs = document.createElement("div");
  specs.className = "deal-specs";
  const rec = opt.recommendedInput;
  const specItems = [
    `Cov A: ${fmtWhole(rec.coverageA)}`,
    `Cov C: ${rec.covCPct}%`,
    `Liability: ${fmtWhole(rec.liability)}`,
    `W&H Ded: ${rec.whDed}`,
    `AOP Ded: ${rec.aopDed}`,
  ];
  for (const text of specItems) {
    const chip = document.createElement("span");
    chip.className = "spec-chip";
    chip.textContent = text;
    specs.appendChild(chip);
  }

  const ul = document.createElement("ul");
  ul.className = "deal-tradeoffs";
  for (const t of opt.tradeoffs) {
    const li = document.createElement("li");
    li.textContent = t;
    ul.appendChild(li);
  }

  card.append(head, specs, ul);
  return card;
}

function renderBestDeals() {
  updateSyncedBestDeal();
  syncBestDealFormIfSynced();
  renderBestDealStatus();
  if (!plugin || !helpInsureDataset) return;

  const res = findBestDeals(
    state.input,
    { ...state.bestDeal, topN: 6 },
    registry,
    helpInsureDataset,
    {
      anchorCarrierId: state.activeCarrierId,
      calibrationByCarrier: getActiveCalibrationMap(),
      ...(state.bestDealSync === "synced" ? {} : { searchBaseInput: bestDealHomeInput() }),
    }
  );

  el("bd-summary").textContent =
    `Evaluated ${res.candidatesEvaluated} valid coverage/deductible combinations against your current estimate (${fmtWhole(res.currentEstimate)}/yr). Showing top ${res.options.length} cheapest matches.`;



  const cards = el("bd-cards");
  cards.textContent = "";
  for (const opt of res.options) {
    cards.appendChild(buildDealCard(opt, null));
  }
}

function render() {
  if (!plugin) return;
  syncCarrierPicker();
  const headingEl = el("res-heading");
  if (headingEl) headingEl.textContent = `${plugin.name} · Estimated Annual Premium`;
  const activeCal = state.mode === "calibrated" && state.calibration ? state.calibration : undefined;
  const rawEst = plugin.estimate(state.input, activeCal);
  // Approximate credit adjustment based on public sample rates for full-data
  // carrier models; unchanged at the default credit level and when calibrated.
  const creditMult = helpInsureDataset
    ? selectedEstimateCreditMultiplier(plugin, rawEst, helpInsureDataset, registry.list(), state.compare.creditProfile)
    : 1;
  const est = applyCreditMultiplier(rawEst, creditMult);
  const whCurve = applyCreditMultiplierToCurve(
    plugin.windHailSensitivity(state.input, activeCal),
    creditMult,
    est.total
  );

  // Update deductible dollar hints
  el("wh-ded-dollars").textContent = `= ${fmtWhole(dedToDollars(state.input.whDed, state.input.coverageA))}`;
  el("aop-ded-dollars").textContent = `= ${fmtWhole(dedToDollars(state.input.aopDed, state.input.coverageA))}`;
  el("itv-badge").textContent = `ITV: ${est.inputs.itvPct}%`;

  if (est.mode === "uncalibrated_range" && est.range) {
    el("kpi-main").textContent = `${fmtWhole(est.range.low)} – ${fmtWhole(est.range.high)} / yr`;
    el("kpi-sub").textContent = `Typical midpoint: ${fmtCurrency(est.range.typical)}/yr · Uncalibrated range (territory & credit tier assumed)`;
  } else {
    el("kpi-main").textContent = `${fmtCurrency(est.total)} / yr`;
    const delta = est.deltaVsBaseline ?? 0;
    const pct = est.pctVsBaseline ?? 0;
    const kpiSub = el("kpi-sub");
    kpiSub.textContent = "";
    const baselineSpan = document.createTextNode(
      `Calibrated from ${fmtCurrency(state.calibration.currentAnnualPremium)}/yr baseline · `
    );
    const deltaSpan = document.createElement("span");
    deltaSpan.className = delta <= 0 ? "delta-good" : "delta-bad";
    const sign = delta > 0 ? "+" : delta < 0 ? "-" : "";
    deltaSpan.textContent = `${sign}${fmtCurrency(Math.abs(delta))} (${delta > 0 ? "+" : ""}${pct.toFixed(1)}%)`;
    kpiSub.append(baselineSpan, deltaSpan);
  }

  // Calibration status message
  const calStatus = el("cal-status");
  if (state.calibration) {
    calStatus.textContent = `Baseline locked at ${fmtCurrency(state.calibration.currentAnnualPremium)}/yr (Cov A ${fmtWhole(state.calibration.baselineInput.coverageA)}, W&H ${state.calibration.baselineInput.whDed}, AOP ${state.calibration.baselineInput.aopDed}). Adjust any control below to see your what-if delta.`;
  } else {
    calStatus.textContent = "No baseline locked yet. Set the form below to match your current declarations page, enter your current annual premium, and click Lock.";
  }

  // Notes & assumed variables
  const notesList = el("res-notes");
  notesList.textContent = "";
  const optionalCoverageNote = syncOptionalCoverageControls();
  const displayNotes = [...est.notes, ...(optionalCoverageNote ? [optionalCoverageNote] : []), ...est.assumedVariables];
  for (const n of displayNotes) {
    const li = document.createElement("li");
    li.textContent = n;
    notesList.appendChild(li);
  }

  renderWindHailChart(whCurve, state.input.whDed, state.input.coverageA);
  renderBreakdown(est);
  renderCrossCarrier();
  renderBestDeals();
  renderSimpleNote();
}

function renderMarketTable() {
  const query = (el("market-search").value || "").trim().toLowerCase();
  const sortKey = el("market-sort").value;

  const filtered = marketPolicies.filter(
    (p) =>
      !query ||
      p.insurer.toLowerCase().includes(query) ||
      p.policyForm.toLowerCase().includes(query)
  );

  filtered.sort((a, b) => {
    if (sortKey === "insurer") return a.insurer.localeCompare(b.insurer);
    const av = a[sortKey] ?? 999999;
    const bv = b[sortKey] ?? 999999;
    return av - bv;
  });

  const tbody = el("market-body");
  tbody.textContent = "";
  for (const p of filtered) {
    const tr = document.createElement("tr");
    const cells = [
      { text: p.insurer, num: false },
      { text: p.policyForm, num: false },
      { text: p.amBest ?? "—", num: false },
      { text: p.complaintIndex !== null ? p.complaintIndex.toFixed(2) : "—", num: true },
      { text: fmtWhole(p.goodCreditRate), num: true },
      { text: fmtWhole(p.avgCreditRate), num: true },
    ];
    for (const c of cells) {
      const td = document.createElement("td");
      if (c.num) td.className = "num";
      td.textContent = c.text;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function renderSources(sources) {
  const tbody = el("sources-body");
  tbody.textContent = "";
  for (const f of sources) {
    const tr = document.createElement("tr");
    const td1 = document.createElement("td");
    td1.textContent = f.id;
    const td2 = document.createElement("td");
    td2.textContent = f.description;
    const td3 = document.createElement("td");
    td3.textContent = f.effectiveDate;
    tr.append(td1, td2, td3);
    tbody.appendChild(tr);
  }
}


// ---------------------------------------------------------------------------
// Simple / Advanced view.
// Both views share one set of inputs and one state object. Simple mode only
// hides controls (never removes or resets them) and mirrors the major inputs
// into a short form, so switching views never changes any value.
// ---------------------------------------------------------------------------
const VIEW_STORAGE_KEY = "rodrcode_tx_ho_view_v1";
const SIMPLE_COMPARE_INITIAL = 10;
let currentView = "simple";
let simpleCompareShowAll = false;

function loadSavedView() {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === "advanced" ? "advanced" : "simple";
  } catch {
    return "simple";
  }
}

function applyView(view, { persist = true } = {}) {
  currentView = view === "advanced" ? "advanced" : "simple";
  document.documentElement.setAttribute("data-view", currentView);
  const simpleBtn = el("view-simple-btn");
  const advBtn = el("view-advanced-btn");
  if (simpleBtn) simpleBtn.setAttribute("aria-pressed", String(currentView === "simple"));
  if (advBtn) advBtn.setAttribute("aria-pressed", String(currentView === "advanced"));
  const hint = el("view-hint");
  if (hint) {
    hint.textContent = currentView === "simple"
      ? "Just the basics. Switch to Advanced for every option."
      : "Every option is shown. Switch back to Simple for the basics.";
  }
  if (persist) {
    try { localStorage.setItem(VIEW_STORAGE_KEY, currentView); } catch {}
  }
  // Calibration panel visibility depends on the estimation mode; restore it as-is.
  const calPanel = el("calibration-panel");
  if (calPanel) calPanel.hidden = state.mode !== "calibrated";
  if (plugin) renderSimpleNote();
}

function friendlyRoofAge(value) {
  if (value === "30+") return "30+ years";
  const n = Number(value);
  if (n === 0) return "Less than 1 year (new roof)";
  return `${n} year${n === 1 ? "" : "s"}`;
}

function friendlyWhDed(value, label, covA) {
  const dollars = fmtWhole(dedToDollars(value, covA));
  if (value.endsWith("%")) return `${value} of dwelling coverage (about ${dollars})`;
  return `${dollars} flat`;
}

function copyOptions(fromId, toId, labeler) {
  const from = el(fromId);
  const to = el(toId);
  if (!from || !to) return;
  to.textContent = "";
  for (const opt of Array.from(from.options)) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = labeler ? labeler(opt.value, opt.textContent) : opt.textContent;
    to.appendChild(o);
  }
}

function populateSimpleOptions() {
  copyOptions("roof-age", "simple-roof-age", (v) => friendlyRoofAge(v));
  refreshSimpleWhOptions();
}

function refreshSimpleWhOptions() {
  const covA = state.input.coverageA;
  copyOptions("wh-ded", "simple-wh-ded", (v, label) => friendlyWhDed(v, label, covA));
}

function formatMoneyInput(n) {
  return Math.round(Number(n)).toLocaleString("en-US");
}

function parseMoneyInput(text) {
  const n = Number(String(text).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function syncSimpleControls() {
  const inp = state.input;
  const cov = el("simple-cov-a");
  if (!cov) return;
  if (document.activeElement !== cov) cov.value = formatMoneyInput(inp.coverageA);
  el("simple-year-built").value = String(inp.yearBuilt);
  el("simple-roof-age").value = String(inp.roofAge);
  refreshSimpleWhOptions();
  el("simple-wh-ded").value = inp.whDed;
  el("simple-credit").value = state.compare.creditProfile === "average" ? "average" : "good";
}

// Copies a changed Simple-mode control into the matching main control so the
// existing readFormIntoState() logic (and every other value) stays untouched.
function applySimpleMirror(id) {
  if (id === "simple-year-built") {
    el("year-built").value = el("simple-year-built").value;
  } else if (id === "simple-roof-age") {
    el("roof-age").value = el("simple-roof-age").value;
  } else if (id === "simple-wh-ded") {
    el("wh-ded").value = el("simple-wh-ded").value;
  }
}

function commitSimpleCoverage() {
  const cov = el("simple-cov-a");
  const parsed = parseMoneyInput(cov.value);
  if (parsed === null) {
    cov.value = formatMoneyInput(state.input.coverageA);
    return;
  }
  const newCov = Math.max(50000, Math.min(3000000, Math.round(parsed)));
  const prevCov = state.input.coverageA;
  el("cov-a-num").value = String(newCov);
  el("cov-a-range").value = String(Math.min(1500000, Math.max(150000, newCov)));
  // Same behavior as the main Coverage A field: keep rebuild cost in step only
  // when it was tracking the dwelling limit.
  if (Number(el("rebuild-cost").value) === prevCov) {
    el("rebuild-cost").value = String(newCov);
  }
  cov.value = formatMoneyInput(newCov);
  readFormIntoState();
  saveState();
  render();
}

// Advanced-only inputs, compared with their defaults, for the Simple-mode note.
function countCustomAdvancedChoices() {
  const inp = state.input;
  const d = DEFAULT_INPUT;
  let n = 0;
  const differs = (a, b) => String(a) !== String(b);
  if (differs(inp.rebuildCost ?? inp.coverageA, inp.coverageA)) n++;
  for (const key of ["otherStructuresPct", "covCPct", "lossOfUsePct", "liability", "medPay", "aopDed", "impactClass"]) {
    if (differs(inp[key] ?? d[key], d[key])) n++;
  }
  for (const key of Object.keys(d.endorsements)) {
    if (Boolean(inp.endorsements?.[key]) !== d.endorsements[key]) n++;
  }
  for (const key of Object.keys(d.discounts)) {
    if (Boolean(inp.discounts?.[key]) !== d.discounts[key]) n++;
  }
  if (state.mode === "calibrated" && state.calibration) n++;
  return n;
}

function renderSimpleNote() {
  const note = el("simple-note");
  if (!note) return;
  const n = countCustomAdvancedChoices();
  note.textContent = n === 0
    ? "Using standard choices for other options. Switch to Advanced to change them."
    : `Also using your ${n} saved ${n === 1 ? "choice" : "choices"} from Advanced. Switch to Advanced to change ${n === 1 ? "it" : "them"}.`;
}

// Sample-rate rows arrive in capitals; show them in title case for readability.
function friendlyInsurerName(name) {
  const raw = String(name || "");
  if (raw !== raw.toUpperCase()) return raw;
  const keep = new Set(["USAA", "ASI", "PURE", "P&C", "LLC", "II", "III"]);
  const small = new Set(["of", "the", "and"]);
  return raw
    .toLowerCase()
    .split(/\s+/)
    .map((w, i) => {
      const up = w.toUpperCase();
      if (keep.has(up)) return up;
      if (i > 0 && small.has(w)) return w;
      return w.replace(/(^|[-(/])([a-z])/g, (m, p1, c) => p1 + c.toUpperCase());
    })
    .join(" ");
}

function pickerHasCarrier(carrierId) {
  const sel = el("active-carrier");
  if (!sel || !carrierId) return false;
  return Array.from(sel.options).some((o) => o.value === carrierId);
}

function selectCarrier(carrierId) {
  const sel = el("active-carrier");
  if (!pickerHasCarrier(carrierId)) return;
  sel.value = carrierId;
  sel.dispatchEvent(new Event("change"));
  const hero = el("kpi-main");
  if (hero) hero.scrollIntoView({ behavior: "smooth", block: "center" });
}

function renderSimpleCompare(rows) {
  const list = el("simple-compare-list");
  if (!list) return;
  const sorted = [...rows].sort((a, b) => a.annualEstimate - b.annualEstimate);
  const visible = simpleCompareShowAll ? sorted : sorted.slice(0, SIMPLE_COMPARE_INITIAL);
  list.textContent = "";
  visible.forEach((row, idx) => {
    const li = document.createElement("li");
    li.className = "simple-compare-item";
    const isSelected = row.carrierId && row.carrierId === state.activeCarrierId;
    if (isSelected) li.classList.add("is-selected");

    const rank = document.createElement("span");
    rank.className = "simple-rank";
    rank.textContent = String(idx + 1);
    rank.setAttribute("aria-hidden", "true");

    const info = document.createElement("div");
    info.className = "simple-compare-info";
    const name = document.createElement("span");
    name.className = "simple-compare-name";
    name.textContent = friendlyInsurerName(row.insurer);
    const meta = document.createElement("span");
    meta.className = "simple-compare-meta";
    const bits = [`Rank ${idx + 1}`, `${row.confidence} confidence`];
    if (row.eligibilityNote) bits.push(row.eligibilityNote);
    if (isSelected) bits.push("Selected");
    meta.textContent = bits.join(" · ");
    info.append(name, meta);

    const price = document.createElement("div");
    price.className = "simple-compare-price";
    const main = document.createElement("strong");
    main.textContent = `${fmtWhole(row.annualEstimate)}/yr`;
    const range = document.createElement("span");
    range.className = "simple-compare-range";
    range.textContent = row.range ? `${fmtWhole(row.range.low)}–${fmtWhole(row.range.high)}` : "";
    price.append(main, range);

    if (pickerHasCarrier(row.carrierId) && !isSelected) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "simple-compare-btn";
      btn.setAttribute("aria-label", `Show detailed estimate for ${row.insurer}, about ${fmtWhole(row.annualEstimate)} per year`);
      btn.append(rank, info, price);
      btn.addEventListener("click", () => selectCarrier(row.carrierId));
      li.appendChild(btn);
    } else {
      li.append(rank, info, price);
    }
    list.appendChild(li);
  });

  const more = el("simple-compare-more");
  if (more) {
    more.hidden = sorted.length <= SIMPLE_COMPARE_INITIAL;
    more.textContent = simpleCompareShowAll ? `Show top ${SIMPLE_COMPARE_INITIAL}` : `Show all ${sorted.length} insurers`;
    more.setAttribute("aria-expanded", String(simpleCompareShowAll));
  }
  const summary = el("simple-compare-summary");
  if (summary && sorted.length) {
    const cheapest = sorted[0];
    summary.textContent = `${sorted.length} insurers compared, lowest first. Lowest estimate: ${cheapest.insurer}, about ${fmtWhole(cheapest.annualEstimate)}/yr.`;
  }
}

function bindViewEvents() {
  const simpleBtn = el("view-simple-btn");
  const advBtn = el("view-advanced-btn");
  if (simpleBtn) simpleBtn.addEventListener("click", () => applyView("simple"));
  if (advBtn) advBtn.addEventListener("click", () => applyView("advanced"));
  const openAdv = el("simple-open-advanced");
  if (openAdv) {
    openAdv.addEventListener("click", () => {
      applyView("advanced");
      if (advBtn) advBtn.focus();
    });
  }
  // Arrow keys move between the two view buttons.
  const group = document.querySelector(".view-toggle");
  if (group) {
    group.addEventListener("keydown", (e) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      e.preventDefault();
      const next = currentView === "simple" ? "advanced" : "simple";
      applyView(next);
      const btn = next === "simple" ? simpleBtn : advBtn;
      if (btn) btn.focus();
    });
  }

  const cov = el("simple-cov-a");
  if (cov) {
    cov.addEventListener("change", commitSimpleCoverage);
    cov.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitSimpleCoverage();
      }
    });
  }
  const credit = el("simple-credit");
  if (credit) {
    credit.addEventListener("change", () => {
      state.compare.creditProfile = credit.value === "average" ? "average" : "good";
      const cc = el("cc-credit");
      if (cc) cc.value = state.compare.creditProfile;
      saveState();
      render();
    });
  }
  const more = el("simple-compare-more");
  if (more) {
    more.addEventListener("click", () => {
      simpleCompareShowAll = !simpleCompareShowAll;
      renderCrossCarrier();
    });
  }
}

function bindEvents() {
  bindViewEvents();
  el("cov-a-range").addEventListener("input", () => {
    const prevCov = state.input.coverageA;
    const newCov = Number(el("cov-a-range").value);
    el("cov-a-num").value = String(newCov);
    if (Number(el("rebuild-cost").value) === prevCov) {
      el("rebuild-cost").value = String(newCov);
    }
    readFormIntoState();
    saveState();
    render();
  });

  el("cov-a-num").addEventListener("change", () => {
    const newCov = Number(el("cov-a-num").value) || 400000;
    el("cov-a-range").value = String(Math.min(1500000, Math.max(150000, newCov)));
    readFormIntoState();
    saveState();
    render();
  });

  const formIds = [
    "rebuild-cost", "other-structures", "cov-c-pct", "loss-of-use",
    "liability", "med-pay", "wh-ded", "aop-ded", "year-built",
    "roof-age", "impact-class",
    "end-hp", "end-eq", "end-slab", "end-mold", "end-tech", "end-water",
    "disc-claims", "disc-loyalty", "disc-bank", "disc-auto", "disc-vpp", "disc-connected",
    // Simple-mode mirrors of the same inputs (values are copied into the main controls first).
    "simple-year-built", "simple-roof-age", "simple-wh-ded",
  ];
  for (const id of formIds) {
    el(id).addEventListener("change", () => {
      applySimpleMirror(id);
      readFormIntoState();
      saveState();
      render();
    });
  }

  el("mode-range-btn").addEventListener("click", () => {
    state.mode = "range";
    syncFormFromState();
    saveState();
    render();
  });

  el("mode-cal-btn").addEventListener("click", () => {
    state.mode = "calibrated";
    syncFormFromState();
    saveState();
    render();
  });

  el("cal-lock-btn").addEventListener("click", () => {
    const prem = Number(el("cal-premium").value);
    if (!prem || prem < 300) {
      el("cal-status").textContent = "Please enter a valid annual premium ($300 or higher).";
      return;
    }
    readFormIntoState();
    state.mode = "calibrated";
    state.calibration = {
      mode: "declarations",
      currentAnnualPremium: prem,
      baselineInput: structuredClone(state.input),
    };
    saveState();
    render();
  });

  el("cal-clear-btn").addEventListener("click", () => {
    state.calibration = null;
    el("cal-premium").value = "";
    saveState();
    render();
  });

  el("reset-btn").addEventListener("click", () => {
    state = {
      activeCarrierId: state.activeCarrierId || (plugin ? plugin.id : "model-01"),
      mode: "range",
      input: structuredClone(DEFAULT_INPUT),
      calibration: null,
      compare: structuredClone(DEFAULT_COMPARE),
      bestDeal: structuredClone(DEFAULT_BEST_DEAL),
      bestDealSync: "synced",
      bestDealHome: null,
    };
    el("cal-premium").value = "";
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    syncFormFromState();
    render();
  });

  // Cross-carrier comparison events
  el("cc-search").addEventListener("input", () => {
    state.compare.search = el("cc-search").value;
    renderCrossCarrier();
  });
  el("cc-credit").addEventListener("change", () => {
    state.compare.creditProfile = el("cc-credit").value === "average" ? "average" : "good";
    const simpleCredit = el("simple-credit");
    if (simpleCredit) simpleCredit.value = state.compare.creditProfile;
    saveState();
    render();
  });
  el("cc-military").addEventListener("change", () => {
    state.compare.includeMilitaryOnly = el("cc-military").checked;
    saveState();
    renderCrossCarrier();
    renderBestDeals();
  });
  el("cc-toggle-all").addEventListener("click", () => {
    state.compare.showAll = !state.compare.showAll;
    renderCrossCarrier();
  });

  // Best-deal constraint events
  const bdIds = [
    "bd-cov-a", "bd-cov-c", "bd-liability", "bd-credit",
    "bd-max-wh", "bd-max-aop",
    "bd-req-hp", "bd-req-slab", "bd-req-water", "bd-req-eq", "bd-req-mold", "bd-req-tech",
    "bd-military", "bd-call-only",
  ];
  for (const id of bdIds) {
    const control = el(id);
    const commit = () => {
      stopBestDealSync();
      readBestDealFormIntoState();
      saveState();
      renderBestDeals();
    };
    control.addEventListener("input", () => {
      // Stop syncing as soon as the user starts editing, without replacing the
      // value they are still typing.
      stopBestDealSync();
      saveState();
      renderBestDealStatus();
    });
    control.addEventListener("change", commit);
  }

  function applyBestDealAction(mode) {
    if (mode === "synced") {
      readFormIntoState();
      state.bestDealSync = "synced";
      state.bestDealHome = null;
      updateSyncedBestDeal();
    } else if (mode === "generic") {
      const g = structuredClone(DEFAULT_INPUT);
      state.bestDealSync = "generic";
      state.bestDealHome = g;
      state.bestDeal = {
        minCoverageA: g.coverageA,
        minCovCPct: g.covCPct,
        minLiability: g.liability,
        maxWhDed: g.whDed,
        maxAopDed: g.aopDed,
        requiredEndorsements: { ...g.endorsements },
        includeMilitaryOnly: DEFAULT_COMPARE.includeMilitaryOnly,
        allowCallOnlyDeductibles: true,
        creditProfile: DEFAULT_COMPARE.creditProfile,
      };
    } else if (mode === "cleared") {
      // The search still needs a home to price; only the coverage constraints are removed.
      state.bestDealHome = structuredClone(bestDealHomeInput());
      state.bestDealSync = "cleared";
      state.bestDeal = {
        minCoverageA: null,
        minCovCPct: null,
        minLiability: null,
        maxWhDed: "",
        maxAopDed: "",
        requiredEndorsements: {
          homeProtector: false,
          earthquake: false,
          slab: false,
          mold: false,
          technology: false,
          waterDamage: false,
        },
        includeMilitaryOnly: true,
        allowCallOnlyDeductibles: true,
        creditProfile: state.bestDeal.creditProfile,
      };
    }
    syncBestDealForm();
    saveState();
    renderBestDeals();
  }

  el("bd-sync-btn").addEventListener("click", () => applyBestDealAction("synced"));
  el("bd-generic-btn").addEventListener("click", () => applyBestDealAction("generic"));
  el("bd-clear-btn").addEventListener("click", () => applyBestDealAction("cleared"));

  const carrierSel = el("active-carrier");
  if (carrierSel) {
    const options = Array.from(carrierSel.options);
    options.sort((a, b) => a.text.localeCompare(b.text, "en", { sensitivity: "base" }));
    carrierSel.append(...options);
    carrierSel.value = state.activeCarrierId;
    carrierSel.addEventListener("change", () => {
      state.activeCarrierId = carrierSel.value;
      const next = registry.get(state.activeCarrierId);
      if (next) plugin = next;
      state.calibration = null;
      state.mode = "range";
      syncFormFromState();
      saveState();
      render();
    });
  }
  el("market-search").addEventListener("input", renderMarketTable);
  el("market-sort").addEventListener("change", renderMarketTable);
}

async function init() {
  populateRoofAges();
  populateSimpleOptions();
  loadSavedState();
  applyView(loadSavedView(), { persist: false });
  syncFormFromState();
  bindEvents();

  const modelSpecs = [
    [fetch("./data/model-01.json"), (d) => createModel01Plugin(d)],
    [fetch("./data/model-02.json"), (d) => createModel02Plugin(d)],
    [fetch("./data/model-03.json"), (d) => createModel03Plugin(d)],
    [fetch("./data/model-04.json"), (d) => createModel04Plugin(d)],
    [fetch("./data/model-05.json"), (d) => createModel05Plugin(d)],
    [fetch("./data/model-06.json"), (d) => createModel06Plugin(d)],
    [fetch("./data/model-07.json"), (d) => createModel07Plugin(d)],
    [fetch("./data/model-08.json"), (d) => createModel08Plugin(d)],
    [fetch("./data/model-09.json"), (d) => createModel09Plugin(d)],
    [fetch("./data/model-10.json"), (d) => createModel10Plugin(d)],
    [fetch("./data/model-11.json"), (d) => createModel11Plugin(d)],
    [fetch("./data/model-12.json"), (d) => createModel12Plugin(d)],
    [fetch("./data/model-13.json"), (d) => createModel13Plugin(d)],
    [fetch("./data/model-14.json"), (d) => createModel14Plugin(d)],
    [fetch("./data/model-15.json"), (d) => createModel15Plugin(d)],
    [fetch("./data/model-16.json"), (d) => createModel16Plugin(d)],
    [fetch("./data/model-17.json"), (d) => createModel17Plugin(d)],
    [fetch("./data/model-18.json"), (d) => createModel18Plugin(d)],
    [fetch("./data/model-19.json"), (d) => createModel19Plugin(d)],
    [fetch("./data/model-20.json"), (d) => createModel20Plugin(d)],
    [fetch("./data/model-21.json"), (d) => createModel21Plugin(d)],
    [fetch("./data/model-22.json"), (d) => createModel22Plugin(d)],
    [fetch("./data/model-23.json"), (d) => createModel23Plugin(d)],
    [fetch("./data/model-24.json"), (d) => createModel24Plugin(d)],
    [fetch("./data/model-25.json"), (d) => createModel25Plugin(d)],
    [fetch("./data/model-26.json"), (d) => createModel26Plugin(d)],
    [fetch("./data/model-27.json"), (d) => createModel27Plugin(d)],
    [fetch("./data/model-28.json"), (d) => createModel28Plugin(d)],
  ];
  const [hiResp, ...modelResps] = await Promise.all([
    fetch("./data/helpinsure-sample-rates.json"),
    ...modelSpecs.map(([p]) => p),
  ]);
  const [hiData, ...modelDatas] = await Promise.all([
    hiResp.json(),
    ...modelResps.map((r) => r.json()),
  ]);
  for (let i = 0; i < modelSpecs.length; i++) {
    registry.register(modelSpecs[i][1](modelDatas[i]));
  }
  plugin = registry.get(state.activeCarrierId) || registry.get("model-01");
  const carrierSel = el("active-carrier");
  if (carrierSel && plugin) carrierSel.value = plugin.id;
  helpInsureDataset = hiData;
  marketPolicies = hiData.policies || [];
  renderMarketTable();
  render();
}

init().catch((err) => {
  const kpiSub = el("kpi-sub");
  if (kpiSub) kpiSub.textContent = "Could not load model data. Please reload the page.";
  console.error(err);
});
