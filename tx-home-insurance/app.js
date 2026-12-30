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
  estimateAcrossCarriers,
  findBestDeals,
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
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem("rodrcode_tx_ho_estimator_v1");
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.input) {
      if (parsed.activeCarrierId && /^model-0[1-9]$/.test(parsed.activeCarrierId)) {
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
    const confidence = calibrated ? "High" : "Medium";
    badge.className = "badge conf-" + confidence.toLowerCase();
    badge.textContent = "Confidence: " + confidence;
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

  // Best-deal controls
  const bd = state.bestDeal;
  el("bd-cov-a").value = String(bd.minCoverageA);
  el("bd-cov-c").value = String(bd.minCovCPct);
  el("bd-liability").value = String(bd.minLiability);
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
    minCoverageA: Math.max(50000, Math.min(3000000, Number(el("bd-cov-a").value) || 400000)),
    minCovCPct: Number(el("bd-cov-c").value),
    minLiability: Number(el("bd-liability").value),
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
  if (!plugin || !helpInsureDataset) return;

  const res = findBestDeals(
    state.input,
    { ...state.bestDeal, topN: 6 },
    registry,
    helpInsureDataset,
    { anchorCarrierId: state.activeCarrierId, calibrationByCarrier: getActiveCalibrationMap() }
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
  const est = plugin.estimate(state.input, activeCal);
  const whCurve = plugin.windHailSensitivity(state.input, activeCal);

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

function bindEvents() {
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
  ];
  for (const id of formIds) {
    el(id).addEventListener("change", () => {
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
    saveState();
    renderCrossCarrier();
  });
  el("cc-military").addEventListener("change", () => {
    state.compare.includeMilitaryOnly = el("cc-military").checked;
    saveState();
    renderCrossCarrier();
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
    el(id).addEventListener("change", () => {
      readBestDealFormIntoState();
      saveState();
      renderBestDeals();
    });
  }

  el("bd-sync-btn").addEventListener("click", () => {
    readFormIntoState();
    state.bestDeal.minCoverageA = state.input.coverageA;
    state.bestDeal.minCovCPct = state.input.covCPct;
    state.bestDeal.minLiability = state.input.liability;
    state.bestDeal.requiredEndorsements = { ...state.input.endorsements };
    syncFormFromState();
    saveState();
    renderBestDeals();
  });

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
  loadSavedState();
  syncFormFromState();
  bindEvents();

  const [m1Resp, m2Resp, m3Resp, m4Resp, m5Resp, m6Resp, m7Resp, m8Resp, m9Resp, hiResp] = await Promise.all([
    fetch("./data/model-01.json"),
    fetch("./data/model-02.json"),
    fetch("./data/model-03.json"),
    fetch("./data/model-04.json"),
    fetch("./data/model-05.json"),
    fetch("./data/model-06.json"),
    fetch("./data/model-07.json"),
    fetch("./data/model-08.json"),
    fetch("./data/model-09.json"),
    fetch("./data/helpinsure-sample-rates.json"),
  ]);
  const [m1Data, m2Data, m3Data, m4Data, m5Data, m6Data, m7Data, m8Data, m9Data, hiData] = await Promise.all([
    m1Resp.json(),
    m2Resp.json(),
    m3Resp.json(),
    m4Resp.json(),
    m5Resp.json(),
    m6Resp.json(),
    m7Resp.json(),
    m8Resp.json(),
    m9Resp.json(),
    hiResp.json(),
  ]);

  registry.register(createModel01Plugin(m1Data));
  registry.register(createModel02Plugin(m2Data));
  registry.register(createModel03Plugin(m3Data));
  registry.register(createModel04Plugin(m4Data));
  registry.register(createModel05Plugin(m5Data));
  registry.register(createModel06Plugin(m6Data));
  registry.register(createModel07Plugin(m7Data));
  registry.register(createModel08Plugin(m8Data));
  registry.register(createModel09Plugin(m9Data));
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
