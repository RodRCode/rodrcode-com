import {
  createModel01Plugin,
  createModel02Plugin,
  createModel03Plugin,
  createModel04Plugin,
  createModel05Plugin,
  createModel06Plugin,
  createModel07Plugin,
  createModel08Plugin,
  createModel09Plugin,
  createEstimatedCarrierPlugin,
  setCountyDataset,
  resolveCountyFromZip,
  setCreditRatiosFromSample,
  compareAcrossCarriers,
  findBestDeals,
  formatFormGroupLabel,
  parseDeductibleRatio,
} from "./engine/index.js";

const VIEW_STORAGE_KEY = "rodrcode_tx_ho_view_v1";

const DETAILED_CREATORS = {
  "model-01": (d) => createModel01Plugin(d),
  "model-02": (d) => createModel02Plugin(d),
  "model-03": (d) => createModel03Plugin(d),
  "model-04": (d, shared) => createModel04Plugin(d, shared),
  "model-05": (d, shared) => createModel05Plugin(d, shared),
  "model-06": (d, shared) => createModel06Plugin(d, shared),
  "model-07": (d, shared) => createModel07Plugin(d, shared),
  "model-08": (d) => createModel08Plugin(d),
  "model-09": (d) => createModel09Plugin(d),
};

const state = {
  manifest: null,
  counties: null,
  helpInsure: null,
  shared04Tables: null,
  plugins: new Map(),
  allLoaded: false,
  selectedCarrierId: "model-01",
  calibration: null,
  lowestManualOverride: false,
};

function $(id) {
  return document.getElementById(id);
}

function fmtMoney(n) {
  if (!Number.isFinite(n)) return "—";
  return "$" + Math.round(n).toLocaleString("en-US");
}

function fmtRange(r) {
  if (!r) return "—";
  return fmtMoney(r.low) + " – " + fmtMoney(r.high) + "/yr";
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function setFieldError(inputEl, errId, msg) {
  const errEl = $(errId);
  if (errEl) errEl.textContent = msg || "";
  if (inputEl) inputEl.setAttribute("aria-invalid", msg ? "true" : "false");
}

/* ---------- View Mode (Simple / Advanced) ---------- */
function applyViewMode(view) {
  const normalized = view === "advanced" ? "advanced" : "simple";
  document.documentElement.setAttribute("data-view", normalized);
  const btnSimple = $("btn-view-simple");
  const btnAdv = $("btn-view-advanced");
  if (btnSimple) btnSimple.setAttribute("aria-pressed", String(normalized === "simple"));
  if (btnAdv) btnAdv.setAttribute("aria-pressed", String(normalized === "advanced"));
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage errors
  }
}

function initViewToggle() {
  const current = document.documentElement.getAttribute("data-view") || "simple";
  applyViewMode(current);
  for (const btn of document.querySelectorAll("[data-set-view]")) {
    btn.addEventListener("click", () => applyViewMode(btn.getAttribute("data-set-view")));
  }
}

/* ---------- Lazy Data Loader ---------- */
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load " + url + " (" + res.status + ")");
  return res.json();
}

async function ensurePluginLoaded(modelId) {
  if (state.plugins.has(modelId)) return state.plugins.get(modelId);
  const meta = state.manifest?.models.find((m) => m.id === modelId);
  if (!meta) return null;

  let shared = undefined;
  if (meta.sharedTablesFile) {
    if (!state.shared04Tables) {
      state.shared04Tables = await fetchJson("./data/" + meta.sharedTablesFile);
    }
    shared = state.shared04Tables;
  }

  const data = await fetchJson("./data/" + meta.dataFile);
  const creator = DETAILED_CREATORS[modelId];
  const plugin = creator ? creator(data, shared) : createEstimatedCarrierPlugin(data);
  state.plugins.set(modelId, plugin);
  return plugin;
}

async function loadRemainingPluginsInBackground() {
  if (!state.manifest) return;
  const pill = $("compare-loading-pill");
  const models = state.manifest.models;
  const missing = models.filter((m) => !state.plugins.has(m.id));
  if (missing.length === 0) {
    state.allLoaded = true;
    if (pill) pill.textContent = models.length + " models ready";
    renderComparisonAndLowest();
    return;
  }
  if (pill) pill.textContent = "Loading " + missing.length + " insurers...";

  // Load shared04Tables once up front if needed
  if (!state.shared04Tables && missing.some((m) => m.sharedTablesFile)) {
    state.shared04Tables = await fetchJson("./data/model-04-tables.json");
  }

  // Batch in groups of 6
  for (let i = 0; i < missing.length; i += 6) {
    const batch = missing.slice(i, i + 6);
    await Promise.all(batch.map((m) => ensurePluginLoaded(m.id)));
  }

  state.allLoaded = true;
  if (state.helpInsure) {
    setCreditRatiosFromSample(state.helpInsure, Array.from(state.plugins.values()));
  }
  if (pill) pill.textContent = state.plugins.size + " models ready";
  renderAll();
}

/* ---------- Strict Input Validation & Canonical Input ---------- */
function readAndValidateInputs() {
  let valid = true;

  const countyEl = $("input-county");
  const zipEl = $("input-zip");
  const covEl = $("input-cov-a");
  const rebuildEl = $("input-rebuild");
  const yearEl = $("input-year-built");
  const roofEl = $("input-roof-age");

  // ZIP validation (optional, 5 digits if provided)
  const zipRaw = (zipEl?.value || "").trim();
  let zip = "";
  if (zipRaw !== "") {
    if (!/^\d{5}$/.test(zipRaw)) {
      setFieldError(zipEl, "err-zip", "Enter a 5-digit Texas ZIP code (or leave blank).");
      valid = false;
    } else {
      const matchedCounty = resolveCountyFromZip(zipRaw, state.counties);
      if (!matchedCounty) {
        setFieldError(zipEl, "err-zip", "ZIP " + zipRaw + " is not in the Texas county table; using selected county.");
      } else {
        setFieldError(zipEl, "err-zip", "");
        zip = zipRaw;
      }
    }
  } else {
    setFieldError(zipEl, "err-zip", "");
  }

  // Dwelling Coverage A ($50,000 - $5,000,000)
  const covNum = Number(covEl?.value);
  let coverageA = 350000;
  if (!Number.isFinite(covNum) || covNum < 50000 || covNum > 5000000) {
    setFieldError(covEl, "err-cov-a", "Enter a dwelling amount between $50,000 and $5,000,000.");
    coverageA = Math.min(5000000, Math.max(50000, Number.isFinite(covNum) ? covNum : 350000));
    valid = false;
  } else {
    setFieldError(covEl, "err-cov-a", "");
    coverageA = Math.round(covNum);
  }

  // Rebuild Cost (synced in simple mode, validated in advanced)
  const isAdvanced = document.documentElement.getAttribute("data-view") === "advanced";
  let rebuildCost = coverageA;
  if (isAdvanced && rebuildEl) {
    const rbNum = Number(rebuildEl.value);
    if (!Number.isFinite(rbNum) || rbNum < 50000 || rbNum > 5000000) {
      setFieldError(rebuildEl, "err-rebuild", "Enter rebuild cost between $50,000 and $5,000,000.");
      rebuildCost = coverageA;
      valid = false;
    } else {
      setFieldError(rebuildEl, "err-rebuild", "");
      rebuildCost = Math.round(rbNum);
    }
  } else if (rebuildEl) {
    rebuildEl.value = String(coverageA);
    setFieldError(rebuildEl, "err-rebuild", "");
  }

  // Year Built (1900 - 2026)
  const yrNum = Number(yearEl?.value);
  let yearBuilt = 2006;
  if (!Number.isFinite(yrNum) || yrNum < 1900 || yrNum > 2026) {
    setFieldError(yearEl, "err-year-built", "Enter a year built between 1900 and 2026.");
    yearBuilt = Math.min(2026, Math.max(1900, Number.isFinite(yrNum) ? Math.round(yrNum) : 2006));
    valid = false;
  } else {
    setFieldError(yearEl, "err-year-built", "");
    yearBuilt = Math.round(yrNum);
  }

  // Roof Age (0 - 50)
  const rfNum = Number(roofEl?.value);
  let roofAge = 10;
  if (!Number.isFinite(rfNum) || rfNum < 0 || rfNum > 50) {
    setFieldError(roofEl, "err-roof-age", "Enter a roof age between 0 and 50 years.");
    roofAge = Math.min(50, Math.max(0, Number.isFinite(rfNum) ? Math.round(rfNum) : 10));
    valid = false;
  } else {
    setFieldError(roofEl, "err-roof-age", "");
    roofAge = Math.round(rfNum);
  }

  const input = {
    county: countyEl?.value || "Denton",
    zip: zip || undefined,
    coverageA,
    rebuildCost,
    covCPct: Number($("input-cov-c")?.value || 50),
    liability: Number($("input-liability")?.value || 300000),
    medPay: Number($("input-medpay")?.value || 5000),
    aopDed: $("input-aop-ded")?.value || "1%",
    whDed: $("input-wh-ded")?.value || "1%",
    yearBuilt,
    ratingYear: 2026,
    roofAge: roofAge >= 30 ? "30+" : roofAge,
    impactClass: Number($("input-impact-class")?.value || 0),
    creditProfile: $("input-credit")?.value === "average" ? "average" : "good",
    endorsements: {
      homeProtector: Boolean($("end-homeProtector")?.checked),
      waterDamage: Boolean($("end-waterDamage")?.checked),
      slab: Boolean($("end-slab")?.checked),
      mold: Boolean($("end-mold")?.checked),
      earthquake: Boolean($("end-earthquake")?.checked),
      technology: Boolean($("end-technology")?.checked),
    },
    discounts: {
      claimsFree: Boolean($("disc-claimsFree")?.checked ?? true),
      autoHomeBasic: Boolean($("disc-autoHomeBasic")?.checked),
      loyalty60Mo: Boolean($("disc-loyalty60Mo")?.checked),
      connectedHome: Boolean($("disc-connectedHome")?.checked),
      multiProductBank: Boolean($("disc-multiProductBank")?.checked),
      multiProductVpp: false,
    },
  };

  return { input, valid };
}

/* ---------- Sync Lowest-Price Finder with Inputs Above ---------- */
function syncLowestInputsFromMain(input, force = false) {
  if (state.lowestManualOverride && !force) return;
  const floor = Math.max(100000, Math.round((input.coverageA * 0.5) / 10000) * 10000);
  const minCovEl = $("low-min-cov");
  const maxAopEl = $("low-max-aop");
  const maxWhEl = $("low-max-wh");
  const minLiabEl = $("low-min-liab");
  const floorPill = $("lowest-floor-pill");
  const statusEl = $("low-sync-status");

  if (minCovEl) minCovEl.value = String(input.coverageA);
  if (maxAopEl) maxAopEl.value = String(parseDeductibleRatio(input.aopDed, input.coverageA).dollars);
  if (maxWhEl) maxWhEl.value = String(parseDeductibleRatio(input.whDed, input.coverageA).dollars);
  if (minLiabEl) minLiabEl.value = String(input.liability);
  if (floorPill) floorPill.textContent = "Floor: " + fmtMoney(floor);
  if (statusEl) statusEl.textContent = "Synced automatically with your home inputs above.";
}

/* ---------- Render Selected Estimate ---------- */
function renderSelectedEstimate(input) {
  const plugin = state.plugins.get(state.selectedCarrierId);
  if (!plugin) return;

  const activeCal =
    state.calibration && state.calibration.carrierId === plugin.id ? state.calibration.cal : undefined;
  const est = plugin.estimate(input, activeCal);
  const whCurve = plugin.windHailSensitivity(input, activeCal);

  const locPill = $("location-basis-pill");
  if (locPill && est.location) {
    locPill.textContent =
      est.location.county + " County · " + (est.location.basis === "zip-table" ? "ZIP table" : "County relativity");
  }

  const subEl = $("result-subtitle");
  if (subEl) {
    subEl.textContent =
      plugin.name +
      " · " +
      (est.location ? est.location.county + " County (ZIP " + est.location.zip + ")" : "Texas") +
      " · " +
      fmtMoney(input.coverageA) +
      " dwelling";
  }

  const badgesEl = $("result-badges");
  if (badgesEl) {
    const confClass =
      est.confidence === "High" ? "pill-high" : est.confidence === "Medium" ? "pill-medium" : "pill-low";
    const modelTypeLabel = plugin.isEstimated ? "Rough Market Estimate" : "Detailed Rate Model";
    badgesEl.innerHTML =
      '<span class="pill pill-form">' +
      escapeHtml(formatFormGroupLabel(est.formGroup || "HO-3")) +
      "</span>" +
      '<span class="pill ' +
      confClass +
      '">Confidence: ' +
      escapeHtml(est.confidence || "Medium") +
      "</span>" +
      '<span class="pill pill-neutral">' +
      escapeHtml(modelTypeLabel) +
      "</span>";
  }

  const extrapEl = $("extrapolation-banner");
  if (extrapEl) {
    if (est.extrapolated) {
      extrapEl.classList.remove("hidden");
      extrapEl.textContent =
        "Coverage exceeds this model's highest published table breakpoint — upper values are linearly extrapolated (lower confidence).";
    } else {
      extrapEl.classList.add("hidden");
      extrapEl.textContent = "";
    }
  }

  const headlineLabel = $("summary-headline-label");
  const headlineVal = $("summary-headline-value");
  const monthlyEl = $("summary-monthly");
  const rangeLineEl = $("summary-range-line");

  if (plugin.isEstimated && !activeCal) {
    if (headlineLabel) headlineLabel.textContent = "Estimated Annual Range (Rough Market Estimate)";
    if (headlineVal) headlineVal.textContent = est.range ? fmtMoney(est.range.low) + " – " + fmtMoney(est.range.high) : fmtMoney(est.total);
    if (monthlyEl) monthlyEl.textContent = "Midpoint ~" + fmtMoney(est.total / 12) + "/mo (" + fmtMoney(est.total) + "/yr)";
    if (rangeLineEl) rangeLineEl.textContent = "Shown as a range because this insurer uses public sample rates rather than full rate tables.";
  } else {
    if (headlineLabel) headlineLabel.textContent = activeCal ? "Calibrated Annual Estimate" : "Estimated Annual Premium";
    if (headlineVal) headlineVal.textContent = fmtMoney(est.total) + "/yr";
    if (monthlyEl) monthlyEl.textContent = "~" + fmtMoney(est.total / 12) + " / month";
    if (rangeLineEl) {
      if (activeCal && est.deltaVsBaseline !== undefined) {
        const sign = est.deltaVsBaseline >= 0 ? "+" : "";
        rangeLineEl.textContent =
          "Change vs. your calibrated baseline (" +
          fmtMoney(activeCal.currentAnnualPremium) +
          "): " +
          sign +
          fmtMoney(est.deltaVsBaseline) +
          " (" +
          sign +
          (est.pctVsBaseline ?? 0).toFixed(1) +
          "%)";
      } else {
        rangeLineEl.textContent = est.range ? "Typical range: " + fmtRange(est.range) : "";
      }
    }
  }

  if ($("stat-location")) {
    $("stat-location").textContent = est.location
      ? est.location.county + " (" + (est.location.basis === "zip-table" ? "ZIP table" : "County sample") + ")"
      : "Denton";
  }
  if ($("stat-form")) $("stat-form").textContent = est.form;
  if ($("stat-confidence")) $("stat-confidence").textContent = est.confidence || "Medium";
  if ($("stat-calibration")) {
    $("stat-calibration").textContent = activeCal
      ? "Anchored to " + fmtMoney(activeCal.currentAnnualPremium) + " (" + (est.calibrationFactor ?? 1).toFixed(2) + "x)"
      : "Uncalibrated";
  }

  // Wind/Hail sensitivity grid
  const whGrid = $("wh-sensitivity-grid");
  if (whGrid) {
    whGrid.innerHTML = whCurve
      .map((pt) => {
        const isActive = pt.deductible === input.whDed;
        const sign = pt.deltaVsCurrent > 0 ? "+" : "";
        const deltaTxt = isActive ? "Selected" : sign + fmtMoney(pt.deltaVsCurrent) + "/yr";
        return (
          '<div class="wh-cell' +
          (isActive ? " is-active" : "") +
          '">' +
          '<span class="wh-ded">' +
          escapeHtml(pt.deductible) +
          "</span>" +
          '<span class="wh-price">' +
          fmtMoney(pt.total) +
          "</span>" +
          '<span class="wh-delta">' +
          escapeHtml(deltaTxt) +
          "</span>" +
          "</div>"
        );
      })
      .join("");
  }

  // Peril breakdown (Advanced)
  const perilEl = $("peril-breakdown");
  if (perilEl) {
    const entries = Object.entries(est.perils)
      .filter(([, v]) => Math.abs(v) >= 0.5)
      .sort((a, b) => b[1] - a[1]);
    if (est.expenseFee > 0) entries.push(["Policy / Expense Fee", est.expenseFee]);
    for (const [k, v] of Object.entries(est.endorsements)) {
      if (Math.abs(v) >= 0.5) entries.push([k, v]);
    }
    if (est.surcharges.total > 0) entries.push(["State Surcharges", est.surcharges.total]);
    perilEl.innerHTML = entries
      .map(([k, v]) => '<div class="peril-row"><span>' + escapeHtml(k) + "</span><strong>" + fmtMoney(v) + "</strong></div>")
      .join("");
  }

  const assumedEl = $("assumptions-list");
  if (assumedEl) {
    assumedEl.innerHTML = est.assumedVariables.map((a) => "<li>" + escapeHtml(a) + "</li>").join("");
  }
  const notesEl = $("notes-list");
  if (notesEl) {
    notesEl.innerHTML = est.notes.map((n) => "<li>" + escapeHtml(n) + "</li>").join("");
  }
}

/* ---------- Render Market Comparison (Mobile Cards + Desktop Table, Confidence Split) ---------- */
function renderGroupRows(containerEl, rows, isEstimatedGroup) {
  if (!containerEl) return;
  if (rows.length === 0) {
    containerEl.innerHTML = '<p class="field-help">No insurers in this group match your current filters.</p>';
    return;
  }

  const cardsHtml =
    '<div class="carrier-cards">' +
    rows
      .map((r) => {
        const confClass = r.confidence === "High" ? "pill-high" : r.confidence === "Medium" ? "pill-medium" : "pill-low";
        const priceMain = isEstimatedGroup ? fmtRange(r.range) : fmtMoney(r.estimatedAnnual) + "/yr";
        const priceSub = isEstimatedGroup
          ? "Midpoint ~" + fmtMoney(r.estimatedAnnual) + "/yr"
          : "Range " + fmtRange(r.range);
        const locLbl = r.locationBasis === "zip-table" ? "ZIP table" : "County sample";
        return (
          '<article class="carrier-card' +
          (r.isSelected ? " is-selected" : "") +
          '">' +
          '<div class="cc-top">' +
          '<div class="cc-name">' +
          escapeHtml(r.insurer) +
          (r.isSelected ? " (Selected)" : "") +
          "</div>" +
          '<div><div class="cc-price">' +
          escapeHtml(priceMain) +
          '</div><div class="cc-subprice">' +
          escapeHtml(priceSub) +
          "</div></div>" +
          "</div>" +
          '<div class="cc-meta">' +
          '<span class="pill pill-form">' +
          escapeHtml(formatFormGroupLabel(r.formGroup)) +
          "</span>" +
          '<span class="pill ' +
          confClass +
          '">' +
          escapeHtml(r.confidence) +
          "</span>" +
          '<span class="pill pill-neutral">' +
          escapeHtml(locLbl) +
          "</span>" +
          (r.amBest ? '<span class="pill pill-neutral">A.M. Best ' + escapeHtml(r.amBest) + "</span>" : "") +
          "</div>" +
          (r.eligibilityNote ? '<p class="cc-note">' + escapeHtml(r.eligibilityNote) + "</p>" : "") +
          "</article>"
        );
      })
      .join("") +
    "</div>";

  const tableHtml =
    '<div class="desktop-table-wrap"><table class="est-table"><thead><tr>' +
    "<th>Insurer</th>" +
    "<th>Policy Form</th>" +
    "<th>Location</th>" +
    "<th>Confidence</th>" +
    (isEstimatedGroup ? '<th class="num">Estimated Annual Range</th>' : '<th class="num">Est. Annual</th><th class="num">Range</th>') +
    "<th>A.M. Best</th>" +
    "</tr></thead><tbody>" +
    rows
      .map((r) => {
        const confClass = r.confidence === "High" ? "pill-high" : r.confidence === "Medium" ? "pill-medium" : "pill-low";
        const locLbl = r.locationBasis === "zip-table" ? "ZIP table" : "County sample";
        return (
          '<tr class="' +
          (r.isSelected ? "is-selected" : "") +
          '">' +
          "<td><strong>" +
          escapeHtml(r.insurer) +
          "</strong>" +
          (r.isSelected ? ' <span class="pill pill-form">Selected</span>' : "") +
          (r.eligibilityNote ? '<div class="field-help">' + escapeHtml(r.eligibilityNote) + "</div>" : "") +
          "</td>" +
          '<td><span class="pill pill-form">' +
          escapeHtml(formatFormGroupLabel(r.formGroup)) +
          "</span></td>" +
          "<td>" +
          escapeHtml(locLbl) +
          "</td>" +
          '<td><span class="pill ' +
          confClass +
          '">' +
          escapeHtml(r.confidence) +
          "</span></td>" +
          (isEstimatedGroup
            ? '<td class="num"><strong>' + escapeHtml(fmtRange(r.range)) + "</strong></td>"
            : '<td class="num"><strong>' + fmtMoney(r.estimatedAnnual) + '</strong></td><td class="num">' + escapeHtml(fmtRange(r.range)) + "</td>") +
          "<td>" +
          escapeHtml(r.amBest || "—") +
          "</td>" +
          "</tr>"
        );
      })
      .join("") +
    "</tbody></table></div>";

  containerEl.innerHTML = cardsHtml + tableHtml;
}

function renderComparisonAndLowest() {
  const { input } = readAndValidateInputs();
  const anchor = state.plugins.get(state.selectedCarrierId);
  if (!anchor || !state.helpInsure) return;

  const allPlugins = Array.from(state.plugins.values());
  const formFilter = $("compare-form-filter")?.value || "ho3-equivalent";
  const search = ($("compare-search")?.value || "").trim().toLowerCase();
  const includeElig = Boolean($("compare-include-elig")?.checked ?? true);
  const activeCal =
    state.calibration && state.calibration.carrierId === anchor.id ? state.calibration.cal : undefined;

  const comp = compareAcrossCarriers({
    input,
    anchorPlugin: anchor,
    allPlugins,
    helpInsure: state.helpInsure,
    calibration: activeCal,
    creditProfile: input.creditProfile,
    formFilter,
  });

  const filterRow = (r) => {
    if (!includeElig && r.isMilitaryOnly) return false;
    if (search && !r.insurer.toLowerCase().includes(search) && !r.policyForm.toLowerCase().includes(search)) return false;
    return true;
  };

  const detailed = comp.detailedRows.filter(filterRow);
  const estimated = comp.estimatedRows.filter(filterRow);

  const summaryEl = $("compare-filter-summary");
  if (summaryEl) {
    summaryEl.textContent =
      "Showing " +
      (detailed.length + estimated.length) +
      " insurers for " +
      comp.county +
      " County (" +
      (comp.excludedByFormCount > 0 ? comp.excludedByFormCount + " excluded by policy form filter" : "all forms included") +
      ").";
  }

  const emptyEl = $("compare-empty-state");
  const detGroup = $("detailed-group");
  const estGroup = $("estimated-group");

  if (detailed.length === 0 && estimated.length === 0) {
    emptyEl?.classList.remove("hidden");
    detGroup?.classList.add("hidden");
    estGroup?.classList.add("hidden");
  } else {
    emptyEl?.classList.add("hidden");
    detGroup?.classList.remove("hidden");
    estGroup?.classList.remove("hidden");
  }

  if ($("detailed-count")) $("detailed-count").textContent = String(detailed.length);
  if ($("estimated-count")) $("estimated-count").textContent = String(estimated.length);

  renderGroupRows($("detailed-results"), detailed, false);
  renderGroupRows($("estimated-results"), estimated, true);

  // Section 4: Lowest Estimated Prices for Coverage Like Yours
  const minCovVal = Number($("low-min-cov")?.value) || input.coverageA;
  const maxAopVal = Number($("low-max-aop")?.value) || parseDeductibleRatio(input.aopDed, input.coverageA).dollars;
  const maxWhVal = Number($("low-max-wh")?.value) || parseDeductibleRatio(input.whDed, input.coverageA).dollars;
  const minLiabVal = Number($("low-min-liab")?.value) || input.liability;

  const best = findBestDeals({
    currentInput: input,
    anchorPlugin: anchor,
    allPlugins,
    helpInsure: state.helpInsure,
    calibration: activeCal,
    constraints: {
      minCoverageA: minCovVal,
      maxAopDedDollars: maxAopVal,
      maxWhDedDollars: maxWhVal,
      minLiability: minLiabVal,
      includeMilitaryOnly: includeElig,
      formFilter,
      creditProfile: input.creditProfile,
      topN: 12,
    },
  });

  if ($("lowest-floor-pill")) {
    $("lowest-floor-pill").textContent = "Floor: " + fmtMoney(best.coverageFloorApplied);
  }

  const lowEl = $("lowest-results");
  if (lowEl) {
    const renderCards = (list, title, isEst) => {
      if (list.length === 0) return "";
      return (
        "<div>" +
        '<h3 class="sub-heading">' +
        escapeHtml(title) +
        "</h3>" +
        '<div class="lowest-grid">' +
        list
          .slice(0, 4)
          .map((o) => {
            const headline = isEst ? fmtRange(o.range) : fmtMoney(o.estimatedAnnual) + "/yr";
            return (
              '<article class="carrier-card">' +
              '<div class="cc-top">' +
              '<div class="cc-name">#' +
              o.rank +
              " · " +
              escapeHtml(o.insurer) +
              "</div>" +
              '<div class="cc-price">' +
              escapeHtml(headline) +
              "</div>" +
              "</div>" +
              '<div class="cc-meta">' +
              '<span class="pill pill-form">' +
              escapeHtml(formatFormGroupLabel(o.formGroup)) +
              "</span>" +
              '<span class="pill ' +
              (isEst ? "pill-low" : "pill-medium") +
              '">' +
              escapeHtml(o.confidence) +
              "</span>" +
              '<span class="pill pill-neutral">Cov A ' +
              fmtMoney(o.recommendedInput.coverageA) +
              "</span>" +
              '<span class="pill pill-neutral">AOP ' +
              escapeHtml(o.recommendedInput.aopDed) +
              " / WH " +
              escapeHtml(o.recommendedInput.whDed) +
              "</span>" +
              "</div>" +
              '<p class="cc-note">' +
              escapeHtml(o.tradeoffs.join(" · ")) +
              "</p>" +
              "</article>"
            );
          })
          .join("") +
        "</div></div>"
      );
    };

    const html =
      renderCards(best.detailedOptions, "Lowest Detailed Rate Models", false) +
      renderCards(best.estimatedOptions, "Lowest Rough Market Ranges (Low Confidence)", true);

    lowEl.innerHTML =
      html ||
      '<div class="empty-state"><p>No insurers matched these coverage constraints. Try adjusting deductibles or policy form filters.</p></div>';
  }
}

function renderAll() {
  const { input } = readAndValidateInputs();
  syncLowestInputsFromMain(input, false);
  renderSelectedEstimate(input);
  renderComparisonAndLowest();
}

/* ---------- Populate Dropdowns ---------- */
function populateCounties() {
  const sel = $("input-county");
  if (!sel || !state.counties) return;
  const names = Object.keys(state.counties.counties).sort((a, b) => a.localeCompare(b));
  sel.innerHTML = names
    .map((c) => '<option value="' + escapeHtml(c) + '"' + (c === "Denton" ? " selected" : "") + ">" + escapeHtml(c) + " County</option>")
    .join("");
}

function populateCarriers() {
  const sel = $("input-carrier");
  if (!sel || !state.manifest) return;
  const detailed = state.manifest.models.filter((m) => !m.isEstimated);
  const estimated = state.manifest.models.filter((m) => m.isEstimated);

  const optHtml = (m) =>
    '<option value="' +
    escapeHtml(m.id) +
    '"' +
    (m.id === state.selectedCarrierId ? " selected" : "") +
    ">" +
    escapeHtml(m.name) +
    " (" +
    escapeHtml(formatFormGroupLabel(m.formGroup)) +
    ")</option>";

  sel.innerHTML =
    '<optgroup label="Detailed Rate Models (' +
    detailed.length +
    ' models)">' +
    detailed.map(optHtml).join("") +
    "</optgroup>" +
    '<optgroup label="Rough Market Estimates (' +
    estimated.length +
    ' insurers)">' +
    estimated.map(optHtml).join("") +
    "</optgroup>";
}

/* ---------- Event Listeners ---------- */
function wireEvents() {
  // Dwelling presets
  for (const btn of document.querySelectorAll("[data-cov-preset]")) {
    btn.addEventListener("click", () => {
      const val = btn.getAttribute("data-cov-preset");
      if ($("input-cov-a") && val) {
        $("input-cov-a").value = val;
        if ($("input-rebuild")) $("input-rebuild").value = val;
        renderAll();
      }
    });
  }

  // ZIP auto-selects county
  $("input-zip")?.addEventListener("input", () => {
    const z = ($("input-zip").value || "").trim();
    if (/^\d{5}$/.test(z)) {
      const c = resolveCountyFromZip(z, state.counties);
      if (c && $("input-county")) $("input-county").value = c;
    }
    renderAll();
  });

  // County clears stale ZIP if ZIP belongs to another county
  $("input-county")?.addEventListener("change", () => {
    const z = ($("input-zip")?.value || "").trim();
    if (z) {
      const zc = resolveCountyFromZip(z, state.counties);
      if (zc && zc !== $("input-county").value) {
        $("input-zip").value = "";
      }
    }
    renderAll();
  });

  // Carrier change (lazy load if needed)
  $("input-carrier")?.addEventListener("change", async () => {
    state.selectedCarrierId = $("input-carrier").value;
    await ensurePluginLoaded(state.selectedCarrierId);
    renderAll();
  });

  // All other form inputs
  const form = $("estimator-form");
  form?.addEventListener("input", (e) => {
    if (e.target?.id === "input-zip" || e.target?.id === "input-cal-premium") return;
    renderAll();
  });
  form?.addEventListener("change", (e) => {
    if (e.target?.id === "input-county" || e.target?.id === "input-carrier" || e.target?.id === "input-cal-premium") return;
    renderAll();
  });

  // Calibration (works for ANY selected carrier, with strict $300 - $100,000 validation)
  $("btn-apply-cal")?.addEventListener("click", () => {
    const el = $("input-cal-premium");
    const num = Number(el?.value);
    if (!Number.isFinite(num) || num < 300 || num > 100000) {
      setFieldError(el, "err-cal", "Enter a current annual premium between $300 and $100,000.");
      return;
    }
    setFieldError(el, "err-cal", "");
    const { input } = readAndValidateInputs();
    state.calibration = {
      carrierId: state.selectedCarrierId,
      cal: {
        mode: "declarations",
        currentAnnualPremium: Math.round(num * 100) / 100,
        baselineInput: structuredClone(input),
      },
    };
    const plugin = state.plugins.get(state.selectedCarrierId);
    if ($("cal-status")) {
      $("cal-status").textContent =
        "Calibrated " + (plugin?.name || "selected insurer") + " to " + fmtMoney(num) + "/yr at your current inputs.";
    }
    renderAll();
  });

  $("btn-clear-cal")?.addEventListener("click", () => {
    state.calibration = null;
    if ($("input-cal-premium")) $("input-cal-premium").value = "";
    setFieldError($("input-cal-premium"), "err-cal", "");
    if ($("cal-status")) $("cal-status").textContent = "";
    renderAll();
  });

  // Comparison filters
  $("compare-form-filter")?.addEventListener("change", renderComparisonAndLowest);
  $("compare-search")?.addEventListener("input", renderComparisonAndLowest);
  $("compare-include-elig")?.addEventListener("change", renderComparisonAndLowest);
  $("btn-reset-compare-filters")?.addEventListener("click", () => {
    if ($("compare-search")) $("compare-search").value = "";
    if ($("compare-form-filter")) $("compare-form-filter").value = "all";
    if ($("compare-include-elig")) $("compare-include-elig").checked = true;
    renderComparisonAndLowest();
  });

  // Lowest-price controls
  for (const id of ["low-min-cov", "low-max-aop", "low-max-wh", "low-min-liab"]) {
    $(id)?.addEventListener("input", () => {
      state.lowestManualOverride = true;
      if ($("low-sync-status")) $("low-sync-status").textContent = "Using custom filter values (click Sync with Above to re-link).";
      renderComparisonAndLowest();
    });
  }

  $("btn-low-sync")?.addEventListener("click", () => {
    state.lowestManualOverride = false;
    const { input } = readAndValidateInputs();
    syncLowestInputsFromMain(input, true);
    renderComparisonAndLowest();
  });

  $("btn-low-typical")?.addEventListener("click", () => {
    state.lowestManualOverride = true;
    if ($("low-min-cov")) $("low-min-cov").value = "350000";
    if ($("low-max-aop")) $("low-max-aop").value = "3500";
    if ($("low-max-wh")) $("low-max-wh").value = "7000";
    if ($("low-min-liab")) $("low-min-liab").value = "300000";
    if ($("low-sync-status")) $("low-sync-status").textContent = "Set to typical Texas home ($350k dwelling, 1% AOP, 2% Wind/Hail).";
    renderComparisonAndLowest();
  });

  $("btn-low-reset")?.addEventListener("click", () => {
    state.lowestManualOverride = true;
    const { input } = readAndValidateInputs();
    const floor = Math.max(100000, Math.round((input.coverageA * 0.5) / 10000) * 10000);
    if ($("low-min-cov")) $("low-min-cov").value = String(floor);
    if ($("low-max-aop")) $("low-max-aop").value = String(Math.max(5000, parseDeductibleRatio("2%", input.coverageA).dollars));
    if ($("low-max-wh")) $("low-max-wh").value = String(Math.max(10000, parseDeductibleRatio("5%", input.coverageA).dollars));
    if ($("low-min-liab")) $("low-min-liab").value = "300000";
    if ($("low-sync-status")) {
      $("low-sync-status").textContent =
        "Reset to widest allowed range while keeping the safety floor (" + fmtMoney(floor) + " min dwelling).";
    }
    renderComparisonAndLowest();
  });
}

/* ---------- Boot ---------- */
async function boot() {
  initViewToggle();
  const [manifest, counties, helpInsure] = await Promise.all([
    fetchJson("./data/manifest.json"),
    fetchJson("./data/tx-counties.json"),
    fetchJson("./data/helpinsure-sample-rates.json"),
  ]);

  state.manifest = manifest;
  state.counties = counties;
  state.helpInsure = helpInsure;
  state.selectedCarrierId = manifest.defaultModelId || "model-01";
  setCountyDataset(counties);

  populateCounties();
  populateCarriers();
  wireEvents();

  // Load ONLY the default carrier first for fast initial paint (~217 KB total!)
  await ensurePluginLoaded(state.selectedCarrierId);
  renderAll();

  // Lazy-load the remaining 27 models right after initial paint
  setTimeout(() => {
    loadRemainingPluginsInBackground().catch((err) => {
      console.error("Background model load error:", err);
    });
  }, 50);
}

boot().catch((err) => {
  console.error("Estimator init failed:", err);
  const sub = $("result-subtitle");
  if (sub) sub.textContent = "Could not load estimator data. Please refresh the page.";
});
