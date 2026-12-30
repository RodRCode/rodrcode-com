import { createModel04Plugin } from "./engine/index.js";

const STORAGE_KEY = "rodrcode_tx_ho_estimator_v1";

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

let plugin = null;
let marketPolicies = [];
let state = {
  mode: "range", // "range" | "calibrated"
  input: structuredClone(DEFAULT_INPUT),
  calibration: null, // { mode: "declarations", currentAnnualPremium, baselineInput }
};

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.input) {
      state.mode = parsed.mode === "calibrated" ? "calibrated" : "range";
      state.input = {
        ...structuredClone(DEFAULT_INPUT),
        ...parsed.input,
        endorsements: { ...DEFAULT_INPUT.endorsements, ...(parsed.input.endorsements || {}) },
        discounts: { ...DEFAULT_INPUT.discounts, ...(parsed.input.discounts || {}) },
      };
      state.calibration = parsed.calibration || null;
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

function syncFormFromState() {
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

function renderWindHailChart(points, activeDed, covA) {
  const svg = el("wh-chart");
  svg.textContent = "";
  const NS = "http://www.w3.org/2000/svg";

  // Sort by actual dollar deductible ascending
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

  addRow(tbody, "TX FAIR Plan Assessment (0.15% excl. EQ)", est.surcharges.fairPlan);
  addRow(tbody, "TX Volunteer Fire Fund (~0.05% excl. EQ)", est.surcharges.vff);
  addRow(tbody, "Total Estimated Annual Premium", est.total, "grand-total");
}

function render() {
  if (!plugin) return;

  const activeCal = state.mode === "calibrated" && state.calibration ? state.calibration : undefined;
  const est = plugin.estimate(state.input, activeCal);

  // Update helper badges
  el("itv-badge").textContent = `ITV: ${est.inputs.itvPct}%`;
  el("wh-ded-dollars").textContent = `Out-of-pocket: ${fmtWhole(dedToDollars(state.input.whDed, state.input.coverageA))}`;
  el("aop-ded-dollars").textContent = `Out-of-pocket: ${fmtWhole(dedToDollars(state.input.aopDed, state.input.coverageA))}`;

  // KPI Card
  const kpiMain = el("kpi-main");
  const kpiSub = el("kpi-sub");
  kpiSub.textContent = "";

  if (est.mode === "calibrated_declarations" && est.deltaVsBaseline !== undefined) {
    kpiMain.textContent = `${fmtCurrency(est.total)} / yr`;
    const sign = est.deltaVsBaseline >= 0 ? "+" : "-";
    const span = document.createElement("span");
    span.className = est.deltaVsBaseline <= 0 ? "delta-good" : "delta-bad";
    span.textContent = `${sign}${fmtCurrency(Math.abs(est.deltaVsBaseline))} (${sign}${Math.abs(est.pctVsBaseline ?? 0).toFixed(1)}%)`;
    kpiSub.append("vs. your locked baseline ", span, ` · Calibration factor K = ${est.calibrationFactor}`);
    el("cal-status").textContent = `Baseline locked at ${fmtCurrency(state.calibration.currentAnnualPremium)}/yr (K = ${est.calibrationFactor}). Adjust any coverage, deductible, or roof option to see the estimated impact.`;
  } else {
    const r = est.range;
    kpiMain.textContent = `${fmtWhole(r.low)} – ${fmtWhole(r.high)} / yr`;
    kpiSub.textContent = `Typical midpoint: ${fmtCurrency(r.typical)} / yr (range reflects unmapped TX territory & credit tier). Switch to "Calibrate from Declarations" to narrow to your policy.`;
    if (state.mode === "calibrated") {
      el("cal-status").textContent = "Enter your current carrier annual premium above and click Lock Current Policy as Baseline.";
    }
  }

  // Notes & assumed variables
  const notesUl = el("res-notes");
  notesUl.textContent = "";
  for (const n of [...est.notes, ...est.assumedVariables]) {
    const li = document.createElement("li");
    li.textContent = n;
    notesUl.appendChild(li);
  }

  // Wind/Hail chart
  const whPoints = plugin.windHailSensitivity(state.input, activeCal);
  renderWindHailChart(whPoints, state.input.whDed, state.input.coverageA);

  // Breakdown
  renderBreakdown(est);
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
      mode: "range",
      input: structuredClone(DEFAULT_INPUT),
      calibration: null,
    };
    el("cal-premium").value = "";
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    syncFormFromState();
    render();
  });

  el("market-search").addEventListener("input", renderMarketTable);
  el("market-sort").addEventListener("change", renderMarketTable);
}

async function init() {
  populateRoofAges();
  loadSavedState();
  syncFormFromState();
  bindEvents();

  const [model04Resp, hiResp] = await Promise.all([
    fetch("./data/model-04.json"),
    fetch("./data/helpinsure-sample-rates.json"),
  ]);
  const model04Data = await model04Resp.json();
  const hiData = await hiResp.json();

  plugin = createModel04Plugin(model04Data);
  marketPolicies = hiData.policies || [];

  renderSources(model04Data.sources || []);
  renderMarketTable();
  render();
}

init().catch((err) => {
  const kpiSub = el("kpi-sub");
  if (kpiSub) kpiSub.textContent = "Could not load model data. Please reload the page.";
  console.error(err);
});
