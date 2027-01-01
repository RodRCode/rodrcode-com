import { estimateZipMarket, roundEstimate, roundSignedEstimate, DEFAULT_FALLBACK_ZIP } from "./engine/zipEstimator.js";
import { estimateFlood, defaultFloodInput, FLOOD_LIMITS } from "./engine/flood.js";
import { loadDetailedModels, detailedModelsReady, detailMultiplier, detailChoicesActive, hasDetailedModel } from "./engine/detailAdjust.js";
import { COVERAGE_TIERS, COVERAGE_KEYS, COVERAGE_PARAMS, deriveCoverage, recommendedCoverage, validCoverageParam } from "./engine/coverageDefaults.js";

const touchedCoverage = new Set();
let detailLoadFailed = false;

const VIEW_STORAGE_KEY = "rodrcode_tx_ho_view_v1";
const SQFT_COST_PER_FT = 175;

let zipDataset = null;
let floodDataset = null;
let floodLoadPromise = null;
let lastHomeResult = null;
let profilesDataset = null;
let allZipsSorted = [];
let allCountiesSorted = [];

const state = {
  zip: DEFAULT_FALLBACK_ZIP,
  county: "Bexar",
  zipSource: "sample", // "sample" | "ip" | "user"
  userEditedSample: false,
  homeType: "house",
  exterior: "brick",
  coverageA: 350000,
  currentBill: null,
  creditProfile: "average",
  yearBuilt: 2006,
  claimsFree: true,
  aopDed: "1%",
  whDed: "2%",
  roofAge: 10,
  impactClass: 0,
  discounts: {
    autoHomeBasic: false,
    loyalty60Mo: false,
    connectedHome: false,
  },
  roofMaterial: "asphalt",
  covCPct: 50,
  addOns: { earthquake: false, slab: false, waterDamage: false, mold: false, homeProtector: false, technology: false },
  liability: 300000,
  medPay: 5000,
  otherStructuresPct: 10,
  lossOfUsePct: 20,
  insuredPct: 100,
  multiProduct: { bank: false, vpp: false },
  dealMode: "sync", // "sync" | "generic"
  activeTab: "open", // "open" | "restricted"
  showAllOpen: false,
  flood: {
    customBuilding: false,
    customContents: false,
    buildingCoverage: 250000,
    contentsCoverage: 100000,
    deductible: 1250,
    floodZone: "unknown",
    foundation: "slab",
    floors: 1,
    elevation: "unknown",
  },
};

const $ = (id) => document.getElementById(id);

function parseNum(str) {
  if (/[-−–]/.test(String(str ?? ""))) return null;
  const cleaned = String(str ?? "").replace(/[^0-9.]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function fmtDollars(n) {
  if (!Number.isFinite(n)) return "—";
  return "$" + Math.round(n).toLocaleString("en-US");
}

function fmtCommas(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  return Math.round(n).toLocaleString("en-US");
}

function getViewMode() {
  return document.documentElement.getAttribute("data-view") === "advanced" ? "advanced" : "simple";
}

function setViewMode(mode) {
  const clean = mode === "advanced" ? "advanced" : "simple";
  document.documentElement.setAttribute("data-view", clean);
  $("btn-view-simple")?.setAttribute("aria-pressed", String(clean === "simple"));
  $("btn-view-advanced")?.setAttribute("aria-pressed", String(clean === "advanced"));
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, clean);
  } catch {
    // ignore storage errors
  }
  render();
  if (typeof window._updateStickyBar === "function") window._updateStickyBar();
}

function relBadgeClass(rel) {
  if (rel === "Higher") return "rel-badge rel-higher";
  if (rel === "Moderate") return "rel-badge rel-moderate";
  return "rel-badge rel-rough";
}

function buildInput() {
  return {
    zip: state.zip,
    // For a ZIP with no state sample, let the engine use that ZIP's own county
    // (or statewide prices) instead of whatever county was selected before.
    county: zipDataset?.zips?.[state.zip] ? state.county : "",
    homeType: state.homeType,
    exterior: state.exterior,
    coverageA: state.coverageA,
    currentBill: state.currentBill,
    creditProfile: state.creditProfile,
    yearBuilt: state.yearBuilt,
    ratingYear: 2026,
    aopDed: state.aopDed,
    whDed: state.whDed,
    roofAge: state.roofAge,
    impactClass: state.impactClass,
    discounts: {
      claimsFree: state.claimsFree,
      autoHomeBasic: state.discounts.autoHomeBasic,
      loyalty60Mo: state.discounts.loyalty60Mo,
      connectedHome: state.discounts.connectedHome,
    },
    // Fine-tuning choices apply whenever they differ from the defaults, in Simple or Advanced.
    applyAdvancedAdjustments: true,
  };
}

function plainHousePolicy(form) {
  const f = String(form || "");
  if (/HO-A/i.test(f)) return "House (basic policy; may cover less)";
  if (/HO-B|Broad Form/i.test(f)) return "House (covers only certain listed types of damage)";
  if (/High Value|HO-C/i.test(f)) return "House (policy for higher-value homes)";
  if (/Comprehensive Form/i.test(f)) return "House (broader coverage)";
  return "House (standard policy)";
}

function updateResultsSubtitle(result) {
  const sub = $("results-sub");
  if (!sub) return;
  const total = result.allComparableBrands ? result.allComparableBrands.length : (result.openBrands.length + result.restrictedBrands.length);
  sub.textContent = `Showing ${total} comparable brands sorted low to high (wind & hail included). Membership-required and basic-coverage policies are labeled right on each row.`;
}

function makeBrandRow(row, isNoWind = false) {
  const el = document.createElement("div");
  el.className = "brand-row";

  const rankEl = document.createElement("div");
  rankEl.className = "brand-rank";
  rankEl.textContent = isNoWind ? "—" : `#${row.unifiedRank ?? row.rank}`;

  const nameCol = document.createElement("div");
  nameCol.className = "brand-name-col";

  const titleEl = document.createElement("div");
  titleEl.className = "brand-title";
  titleEl.textContent = row.brand;
  nameCol.appendChild(titleEl);

  const subParts = [];
  if (row.policyForm) subParts.push(state.homeType === "condo" ? "Condo policy" : plainHousePolicy(row.policyForm));
  if (row.amBest) subParts.push(`Financial strength rating: ${row.amBest}`);
  if (row.eligibilityNote) subParts.push(row.eligibilityNote.replace("$1M+", "$1,000,000 or more"));
  if (row.locationBasis === "county-fallback") subParts.push("County prices used");
  if (row.locationBasis === "statewide-fallback") subParts.push("Statewide prices used");
  const subEl = document.createElement("div");
  subEl.className = "brand-sub";
  subEl.textContent = subParts.join(" · ");
  nameCol.appendChild(subEl);

  if (!isNoWind && row.restricted) {
    const memPill = document.createElement("span");
    memPill.className = "member-pill";
    memPill.textContent = "Membership required";
    nameCol.appendChild(memPill);
  }
  if (!isNoWind && row.policyForm && /HO-?A/i.test(row.policyForm)) {
    const basicPill = document.createElement("span");
    basicPill.className = "basic-policy-pill";
    basicPill.textContent = "Basic coverage — covers fewer situations than standard";
    nameCol.appendChild(basicPill);
  }
  if (!isNoWind && row.isLowOutlier) {
    const outPill = document.createElement("span");
    outPill.className = "outlier-pill";
    outPill.textContent = "Unusually low estimate — check coverage details";
    nameCol.appendChild(outPill);
  }

  if (isNoWind && row.reason) {
    const reasonEl = document.createElement("div");
    reasonEl.className = "brand-sub";
    reasonEl.textContent = row.reason;
    nameCol.appendChild(reasonEl);
  }

  if (row.affiliateCount > 1 && Array.isArray(row.affiliates)) {
    const det = document.createElement("details");
    det.className = "brand-affiliates";
    const sum = document.createElement("summary");
    sum.textContent = `Includes ${row.affiliateCount} company listings`;
    det.appendChild(sum);
    const list = document.createElement("div");
    list.textContent = row.affiliates.map((a) => `${a.legalName} (~${fmtDollars(a.estimate)})`).join("; ");
    det.appendChild(list);
    nameCol.appendChild(det);
  }

  const priceCol = document.createElement("div");
  priceCol.className = "brand-price-col";

  const estEl = document.createElement("div");
  estEl.className = "brand-est";
  if (isNoWind) {
    estEl.textContent = row.combinedWithTwia
      ? `~${fmtDollars(row.combinedWithTwia)}/year combined`
      : `~${fmtDollars(row.estimate)}/year (no wind)`;
  } else {
    estEl.textContent = `~${fmtDollars(row.estimate)}/year`;
  }
  priceCol.appendChild(estEl);

  const rangeEl = document.createElement("div");
  rangeEl.className = "brand-range";
  if (isNoWind) {
    rangeEl.textContent = row.twiaEstimate
      ? `Policy ~${fmtDollars(row.estimate)} + est. separate wind & hail policy ~${fmtDollars(row.twiaEstimate)}`
      : "Excludes wind/hail";
  } else {
    rangeEl.textContent = `Estimated range ${fmtDollars(row.low)}–${fmtDollars(row.high)}`;
  }
  priceCol.appendChild(rangeEl);

  if (row.savingsVsBill != null) {
    const savEl = document.createElement("div");
    if (row.savingsVsBill > 100) {
      savEl.className = "brand-savings sav-pos";
      savEl.textContent = `Estimated ~${fmtDollars(row.savingsVsBill)}/year less than your bill`;
    } else if (row.savingsVsBill < -100) {
      savEl.className = "brand-savings sav-neg";
      savEl.textContent = `Estimated ~${fmtDollars(Math.abs(row.savingsVsBill))}/year more than your bill`;
    } else {
      savEl.className = "brand-savings sav-neutral";
      savEl.textContent = "Similar to your current bill";
    }
    priceCol.appendChild(savEl);
  }

  const badgeCol = document.createElement("div");
  badgeCol.className = "brand-badge-col";
  const badge = document.createElement("span");
  badge.className = relBadgeClass(row.reliability);
  badge.textContent = row.reliability;
  badgeCol.appendChild(badge);

  el.appendChild(rankEl);
  el.appendChild(nameCol);
  el.appendChild(priceCol);
  el.appendChild(badgeCol);
  return el;
}

function renderAdvancedLab(result) {
  const out = $("adv-lab-output");
  if (!out || getViewMode() !== "advanced") return;
  out.textContent = "";

  const baseInput = buildInput();
  if (state.dealMode === "generic") {
    baseInput.coverageA = state.homeType === "condo" ? 100000 : 350000;
    baseInput.yearBuilt = 2006;
    baseInput.creditProfile = "average";
    baseInput.discounts = { claimsFree: true, autoHomeBasic: false, loyalty60Mo: false, connectedHome: false };
  }

  const scenarios = [
    { label: "Standard (1% for most claims / 2% for wind & hail)", aopDed: "1%", whDed: "2%" },
    { label: "Higher wind deductible (1% for most claims / 3% for wind & hail)", aopDed: "1%", whDed: "3%" },
    { label: "Higher deductibles for both (2% for most claims / 5% for wind & hail)", aopDed: "2%", whDed: "5%" },
  ];

  for (const sc of scenarios) {
    const scInput = { ...baseInput, aopDed: sc.aopDed, whDed: sc.whDed, applyAdvancedAdjustments: true };
    const saved = Object.fromEntries(COVERAGE_KEYS.map((k) => [k, advValue(k)]));
    let scRes;
    try {
      if (state.dealMode === "generic") {
        const generic = deriveCoverage(saved, touchedCoverage, scInput.coverageA, state.homeType);
        for (const k of COVERAGE_KEYS) advSet(k, generic[k]);
      }
      scRes = applyDetailChoices(estimateZipMarket(scInput, zipDataset, profilesDataset), scInput);
    } finally {
      if (state.dealMode === "generic") for (const k of COVERAGE_KEYS) advSet(k, saved[k]);
    }
    const tile = document.createElement("div");
    tile.className = "adv-tile";

    const t = document.createElement("div");
    t.className = "adv-tile-title";
    t.textContent = sc.label;

    const v = document.createElement("div");
    v.className = "adv-tile-val";
    v.textContent = `${fmtDollars(scRes.market.low)} – ${fmtDollars(scRes.market.high)} / year`;

    const s = document.createElement("div");
    s.className = "adv-tile-sub";
    const diff = roundEstimate(result.market.median - scRes.market.median);
    s.textContent = diff > 0
      ? `Middle estimate ~${fmtDollars(scRes.market.median)} (~${fmtDollars(diff)}/year lower than current)`
      : diff < 0
        ? `Middle estimate ~${fmtDollars(scRes.market.median)} (~${fmtDollars(Math.abs(diff))}/year higher than current)`
        : `Middle estimate ~${fmtDollars(scRes.market.median)} (matches your current setting)`;

    tile.appendChild(t);
    tile.appendChild(v);
    tile.appendChild(s);
    out.appendChild(tile);
  }
}

function detailChoice() {
  return {
    roofMaterial: state.roofMaterial,
    covCPct: Number(state.covCPct) || 50,
    earthquake: state.addOns.earthquake,
    slab: state.addOns.slab,
    waterDamage: state.addOns.waterDamage,
    mold: state.addOns.mold,
    homeProtector: state.addOns.homeProtector,
    technology: state.addOns.technology,
    liability: state.liability,
    medPay: state.medPay,
    otherStructuresPct: state.otherStructuresPct,
    lossOfUsePct: state.lossOfUsePct,
    insuredPct: state.insuredPct,
    multiProductBank: state.multiProduct.bank,
    multiProductVpp: state.multiProduct.vpp,
  };
}

function quantileOf(arr, q) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

// Applies roof material, belongings limits, and add-on coverages to companies
// that have a detailed pricing model, then re-sorts and recomputes the range.
function applyDetailChoices(result, input) {
  const choice = detailChoice();
  const active = detailChoicesActive(choice);
  const status = { active, changedRows: 0, condo: result.isCondo };
  const bill = result.billComparison ? result.billComparison.currentBill : null;
  const lists = [result.openBrands, result.restrictedBrands, result.noWindBrands];
  for (const list of lists) {
    for (const row of list) {
      const members = Array.isArray(row.affiliates) && row.affiliates.length ? row.affiliates : [row];
      for (const m of members) {
        m.detailedPricing = hasDetailedModel(m.modelId);
        if (!active || result.isCondo || !m.detailedPricing) continue;
        const mult = detailMultiplier(m.modelId, { ...input, county: result.countyUnknown ? "Denton" : result.county, zip: result.zip }, choice);
        if (mult == null || mult === 1) continue;
        m.estimate = roundEstimate(m.estimate * mult);
        if (m.low != null) m.low = roundEstimate(m.low * mult);
        if (m.high != null) m.high = roundEstimate(m.high * mult);
        if (m.combinedWithTwia != null) m.combinedWithTwia = roundEstimate(m.estimate + (m.twiaEstimate || 0));
        status.changedRows++;
      }
      const best = members.reduce((a, b) => (b.estimate < a.estimate ? b : a), members[0]);
      for (const k of ["estimate", "low", "high", "combinedWithTwia", "modelId", "legalName", "insurerId"]) {
        if (k in best) row[k] = best[k];
      }
      row.detailedPricing = members.some((m) => m.detailedPricing);
      if (bill != null) {
        const basis = list === result.noWindBrands ? row.combinedWithTwia : row.estimate;
        row.savingsVsBill = basis != null ? roundSignedEstimate(bill - basis) : null;
      }
    }
    const key = list === result.noWindBrands ? (r) => r.combinedWithTwia ?? r.estimate : (r) => r.estimate;
    list.sort((a, b) => key(a) - key(b) || a.brand.localeCompare(b.brand));
    list.forEach((r, i) => { r.rank = i + 1; });
  }
  if (active && !result.isCondo && status.changedRows > 0) {
    let pool = result.openBrands.length >= 3 ? result.openBrands.map((r) => r.estimate) : [...result.openBrands, ...result.restrictedBrands].map((r) => r.estimate);
    if (pool.length === 0 && result.rangeBasis === "combined-no-wind") pool = result.noWindBrands.map((r) => r.combinedWithTwia ?? r.estimate);
    if (pool.length) {
      result.market.low = roundEstimate(quantileOf(pool, 0.25));
      result.market.median = roundEstimate(quantileOf(pool, 0.5));
      result.market.high = roundEstimate(quantileOf(pool, 0.75));
      if (result.billComparison) {
        const b = result.billComparison.currentBill;
        const lo = result.market.low;
        const hi = result.market.high;
        if (b > hi) {
          result.billComparison.status = "high";
          result.billComparison.headline = "Your bill looks higher than typical estimates here";
          result.billComparison.detail = "Shopping around could potentially save roughly " + fmtDollars(roundEstimate(b - hi)) + "–" + fmtDollars(roundEstimate(b - lo)) + "/year compared to typical estimates.";
        } else if (b < lo) {
          result.billComparison.status = "low";
          result.billComparison.headline = "Your bill looks lower than typical estimates here";
          const cheapest = result.openBrands.length ? result.openBrands[0].estimate : null;
          const suffix = cheapest != null && b - cheapest >= 250 ? ", though a few brands still estimate lower." : ".";
          result.billComparison.detail = "You are paying less than most comparable estimates (" + fmtDollars(lo) + "–" + fmtDollars(hi) + "/year) in this area" + suffix;
        } else {
          result.billComparison.status = "typical";
          result.billComparison.headline = "Your bill looks right in the typical range";
          result.billComparison.detail = "Most comparable estimates in this area run roughly " + fmtDollars(lo) + "–" + fmtDollars(hi) + "/year.";
        }
      }
    }
  }
  result.allComparableBrands = [...result.openBrands, ...result.restrictedBrands]
    .sort((a, b) => a.estimate - b.estimate || a.brand.localeCompare(b.brand))
    .map((r, idx) => ({ ...r, unifiedRank: idx + 1 }));
  const byBrand = new Map(result.allComparableBrands.map((r) => [r.brand, r]));
  if (Array.isArray(result.topPicks)) {
    result.topPicks = result.topPicks.map((p) => {
      const updated = byBrand.get(p.brand);
      return updated ? { ...updated, pickReason: p.pickReason } : p;
    });
  }
  result.detailStatus = status;
  return result;
}

function renderDetailStatus(result) {
  const el = $("detail-status");
  if (!el) return;
  const st = result.detailStatus;
  if (!st || !st.active) { el.textContent = ""; return; }
  if (st.condo) {
    el.textContent = "Coverage amounts, roof material, and add-on coverages are not included in condo estimates.";
  } else if (!detailedModelsReady()) {
    el.textContent = detailLoadFailed
      ? "Detailed pricing could not be loaded, so coverage amounts, roof material, and add-on choices cannot change the estimates right now."
      : "Loading detailed pricing for these choices…";
  } else {
    el.textContent = "These choices changed " + st.changedRows + " company estimates where we have detailed pricing. Companies without detailed pricing keep their estimate from the state sample prices.";
  }
}

function currentRecommendedCoverage() {
  return recommendedCoverage(state.coverageA, state.homeType);
}
function applyCoverageDefaults() {
  const current = Object.fromEntries(COVERAGE_KEYS.map((k) => [k, advValue(k)]));
  const next = deriveCoverage(current, touchedCoverage, state.coverageA, state.homeType);
  for (const k of COVERAGE_KEYS) advSet(k, next[k]);
}
function recommendedSetting(key) {
  return COVERAGE_KEYS.includes(key) ? currentRecommendedCoverage()[key] : ADV_DEFAULTS[key];
}
function resetSetting(key) {
  touchedCoverage.delete(key);
  advSet(key, recommendedSetting(key));
}

const COVERAGE_CONTROLS = {
  covCPct: ["select-belongings", "personal belongings coverage"],
  liability: ["select-liability", "personal liability limit"],
  medPay: ["select-medpay", "medical payments to guests"],
  otherStructuresPct: ["select-other-structures", "other structures coverage"],
  lossOfUsePct: ["select-loss-of-use", "living expenses"],
  homeProtector: ["chk-extended", "extra rebuild coverage"],
};

function renderCoverageDefaults() {
  const condo = state.homeType === "condo";
  const note = $("coverage-defaults-text");
  if (note) {
    const text = condo
      ? "Condo estimates use standard pricing and do not change with these coverage settings."
      : touchedCoverage.size
        ? "Other coverage: set for a home this size, except the settings you chose yourself."
        : "Other coverage: set for a home this size.";
    if (note.textContent !== text) note.textContent = text;
  }
  const help = $("help-coverage-defaults");
  if (help && condo) help.hidden = true;
  const helpBtn = document.querySelector('[aria-controls="help-coverage-defaults"]');
  if (helpBtn) helpBtn.hidden = condo;

  const umbrella = $("umbrella-note");
  if (umbrella) umbrella.hidden = condo || state.coverageA < COVERAGE_TIERS[COVERAGE_TIERS.length - 1].min;

  for (const key of COVERAGE_KEYS) {
    const [id, label] = COVERAGE_CONTROLS[key];
    const control = $(id);
    if (!control) continue;
    let row = $("coverage-default-" + key);
    if (!row) {
      row = document.createElement("div");
      row.id = "coverage-default-" + key;
      row.className = "coverage-default-field";
      const text = document.createElement("span");
      text.className = "coverage-default-value";
      text.id = "coverage-default-value-" + key;
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "coverage-reset";
      reset.id = "coverage-reset-" + key;
      reset.textContent = "Use recommended";
      reset.setAttribute("aria-label", "Use recommended " + label);
      reset.addEventListener("click", () => {
        resetSetting(key);
        syncControlsFromState();
        control.focus();
        render();
      });
      row.append(text, reset);
      const anchor = key === "homeProtector" ? control.closest(".check-block") : control.closest(".field-group");
      if (anchor) {
        const fieldHelp = key === "homeProtector" ? null : anchor.querySelector(".help-pop");
        anchor.insertBefore(row, fieldHelp);
      }
      const described = control.getAttribute("aria-describedby");
      control.setAttribute("aria-describedby", described ? described + " " + text.id : text.id);
    }
    const manual = touchedCoverage.has(key);
    const value = advValue(key);
    let text = manual ? "Your choice" : condo ? "Standard setting" : "Set for a home this size";
    if (["covCPct", "otherStructuresPct", "lossOfUsePct"].includes(key) && Number.isFinite(Number(value))) {
      text += " · " + fmtDollars(state.coverageA * Number(value) / 100);
    }
    const valueEl = $("coverage-default-value-" + key);
    if (valueEl.textContent !== text) valueEl.textContent = text;
    $("coverage-reset-" + key).hidden = !manual;
  }
}

function render() {
  if (!zipDataset || !profilesDataset) return;
  applyCoverageDefaults();
  for (const key of COVERAGE_KEYS) {
    const el = $(COVERAGE_CONTROLS[key][0]);
    if (!el) continue;
    if (key === "homeProtector") el.checked = Boolean(advValue(key));
    else el.value = String(advValue(key));
  }
  const result = applyDetailChoices(estimateZipMarket(buildInput(), zipDataset, profilesDataset), buildInput());
  updateChangedSummary();
  renderCoverageDefaults();
  syncUrl();
  if (result.detailStatus?.active && !result.isCondo && !detailedModelsReady() && !detailLoadFailed) {
    loadDetailedModels().then(() => render()).catch(() => {
      detailLoadFailed = true;
      render();
    });
  }
  if (!zipDataset.zips?.[state.zip]) {
    const shown = result.countyUnknown ? "" : result.county;
    if ($("input-county").value !== shown && document.activeElement !== $("input-county")) $("input-county").value = shown;
  }

  // Price date (Finding #3)
  const rateTrendLabel = result.rateTrends?.asOfLabel || "December 2026";
  $("price-date-badge").textContent = `Prices updated for rate changes through ${rateTrendLabel}`;
  $("footer-price-date").textContent = `effective ${result.effectiveDateFormatted}`;

  // Sample banner & Condo rebuild relabeling
  const sampleBanner = $("sample-banner");
  if (sampleBanner) sampleBanner.hidden = state.userEditedSample || state.zipSource === "ip";
  const rebuildLbl = $("rebuild-label");
  const rebuildDef = $("rebuild-def");
  const sqftBox = document.querySelector(".sqft-helper");
  if (state.homeType === "condo") {
    if (rebuildLbl) rebuildLbl.textContent = "2. Interior coverage (condo)";
    if (rebuildDef) rebuildDef.textContent = "Coverage for your condo's interior walls, cabinets, and fixtures (commonly $50,000–$150,000).";
    if (sqftBox) sqftBox.hidden = true;
  } else {
    if (rebuildLbl) rebuildLbl.textContent = "2. Rebuild cost";
    if (rebuildDef) rebuildDef.textContent = "Cost to rebuild your home from scratch — not land or market value.";
    if (sqftBox) sqftBox.hidden = false;
  }

  // ZIP status line (no jargon, clear sample / IP-guess / out-of-state states)
  const zipStatusEl = $("zip-status");
  if (result.isOutOfStateZip) {
    zipStatusEl.textContent = `ZIP ${result.zip} is outside Texas — showing Texas statewide averages`;
  } else if (result.locationBasis === "zip") {
    if (state.zipSource === "ip") {
      zipStatusEl.textContent = `${result.county} County · ZIP guessed from your location — change it`;
    } else if (state.zipSource === "sample") {
      zipStatusEl.textContent = `${result.county} County · Sample Texas ZIP — enter yours above`;
    } else {
      zipStatusEl.textContent = `${result.county} County · Using prices for this ZIP code${result.isCoastal ? " · Coastal area" : ""}`;
    }
  } else if (result.locationBasis === "statewide-fallback") {
    zipStatusEl.textContent = `ZIP ${result.zip} is not in the state's sample list · Texas statewide averages used`;
  } else {
    zipStatusEl.textContent = `${result.county} County · County averages used (no sample for this ZIP code)`;
  }

  // Assumptions summary (includes deductibles in Simple mode)
  const a = result.assumptions;
  $("assumptions-text").textContent = `Assumptions: ${a.homeType}, ${a.exterior}, ${a.homeAge}, ${a.credit} credit, ${a.claims}, ${a.whDed} wind & hail / ${a.aopDed} other deductibles.`;

  // One Answer Card
  $("answer-eyebrow").textContent = result.isOutOfStateZip
    ? `Estimated annual range · Texas statewide (ZIP ${result.zip} is outside Texas)`
    : result.countyUnknown
      ? `Estimated annual range · ZIP ${result.zip} (Texas statewide averages)`
      : `Estimated annual range · ZIP ${result.zip} (${result.county} County)`;
  const rangeText = `${fmtDollars(result.market.low)} – ${fmtDollars(result.market.high)}`;
  const headingEl = $("answer-heading");
  headingEl.textContent = "";
  headingEl.appendChild(document.createTextNode(rangeText + " "));
  const perYr = document.createElement("span");
  perYr.className = "per-yr";
  perYr.textContent = "/ year";
  headingEl.appendChild(perYr);

  $("answer-sub").textContent = `Middle half of estimated prices across ${result.market.comparableBrandCount} brands open to everyone (with wind & hail coverage). Compare your bill to this middle range — the lowest or highest outliers can differ by coverage or eligibility.`;

  const relBadge = $("overall-reliability-badge");
  relBadge.className = relBadgeClass(result.market.overallReliability);
  relBadge.textContent = `${result.market.overallReliability} reliability`;
  const scaleBasis = result.paidScale?.level === "zip" ? "ZIP-code" : result.paidScale?.level === "county" ? "county" : result.paidScale?.level === "region" ? "regional" : "statewide";
  $("overall-reliability-note").textContent = `Adjusted to ${result.paidScale?.year || 2025} ${scaleBasis} paid-premium averages. Against real Texas homeowner bills, rough estimates typically land within about 20–25% of an actual quote — useful for checking whether your bill is high or low, not a real quote.`;

  // Bill Verdict (Finding #4)
  const bv = $("bill-verdict");
  if (result.billComparison) {
    bv.hidden = false;
    const pill = $("bill-verdict-pill");
    pill.className = "verdict-pill verdict-" + result.billComparison.status;
    pill.textContent = result.billComparison.status === "high"
      ? "Bill looks high"
      : result.billComparison.status === "low"
        ? "Bill looks low"
        : "In typical range";
    $("bill-verdict-headline").textContent = result.billComparison.headline;
    $("bill-verdict-detail").textContent = result.billComparison.detail;
  } else {
    bv.hidden = true;
    $("bill-verdict-headline").textContent = "";
    $("bill-verdict-detail").textContent = "";
  }

  // Coastal & Fallback banners
  $("coastal-banner").hidden = !result.isCoastal;
  const fbBanner = $("fallback-banner");
  if (result.locationBasis === "county-fallback" || result.locationBasis === "statewide-fallback") {
    fbBanner.hidden = false;
    fbBanner.textContent = "";
    const strong = document.createElement("strong");
    if (result.isOutOfStateZip) {
      strong.textContent = "Outside Texas:";
      fbBanner.appendChild(strong);
      fbBanner.appendChild(document.createTextNode(" ZIP " + result.zip + " is not a Texas ZIP code. This estimator covers Texas homes only, so the estimates below use Texas statewide averages. Enter a 5-digit Texas ZIP code for local prices."));
    } else if (result.locationBasis === "statewide-fallback") {
      strong.textContent = "Statewide prices used:";
      fbBanner.appendChild(strong);
      fbBanner.appendChild(document.createTextNode(" We did not find ZIP " + result.zip + " in the state's sample list, and could not tell which county it is in, so these estimates use typical prices across Texas. Treat them as very rough."));
    } else {
      strong.textContent = "County prices used:";
      fbBanner.appendChild(strong);
      fbBanner.appendChild(document.createTextNode(" We did not find a direct state sample for ZIP " + result.zip + ", so these estimates use typical prices for " + result.county + " County. Ranges are widened to reflect within-county variation."));
    }
  } else {
    fbBanner.hidden = true;
  }

  // Top 3-4 Picks
  const picksGrid = $("top-picks-grid");
  picksGrid.textContent = "";
  for (const p of result.topPicks) {
    const card = document.createElement("div");
    card.className = "pick-card";

    const rk = document.createElement("div");
    rk.className = "pick-rank";
    rk.textContent = p.pickReason || `#${p.unifiedRank ?? p.rank} estimate`;

    const br = document.createElement("div");
    br.className = "pick-brand";
    br.textContent = p.brand;

    const pr = document.createElement("div");
    pr.className = "pick-price";
    pr.textContent = `~${fmtDollars(p.estimate)}/year`;

    card.appendChild(rk);
    card.appendChild(br);
    card.appendChild(pr);

    if (p.savingsVsBill != null && p.savingsVsBill > 0) {
      const sv = document.createElement("div");
      sv.className = "pick-savings sav-pos";
      sv.textContent = `Estimated ~${fmtDollars(p.savingsVsBill)} less`;
      card.appendChild(sv);
    }

    const mt = document.createElement("div");
    mt.className = "pick-meta";
    mt.textContent = `${p.reliability} reliability${p.amBest ? " · Financial strength rating: " + p.amBest : ""}`;
    card.appendChild(mt);

    picksGrid.appendChild(card);
  }

  // Unified comparable brands list (open + membership-required in one sorted list)
  const unified = result.allComparableBrands || [...result.openBrands, ...result.restrictedBrands];
  if ($("count-all")) $("count-all").textContent = String(unified.length);
  updateResultsSubtitle(result);

  const openList = $("open-brand-list");
  openList.textContent = "";
  const INITIAL_LIMIT = 8;
  const visibleRows = state.showAllOpen ? unified : unified.slice(0, INITIAL_LIMIT);
  for (const row of visibleRows) {
    openList.appendChild(makeBrandRow(row, false));
  }
  if (!state.showAllOpen && unified.length > INITIAL_LIMIT) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.id = "btn-show-all-brands";
    moreBtn.className = "btn-subtle";
    moreBtn.textContent = `Show all ${unified.length} brands (${unified.length - INITIAL_LIMIT} more)`;
    moreBtn.addEventListener("click", () => {
      state.showAllOpen = true;
      render();
    });
    openList.appendChild(moreBtn);
  }

  // Coastal No-Wind separate section (Finding #2)
  const nwSec = $("nowind-section");
  const nwList = $("nowind-brand-list");
  nwList.textContent = "";
  if (result.noWindBrands.length > 0) {
    nwSec.hidden = false;
    for (const row of result.noWindBrands) {
      nwList.appendChild(makeBrandRow(row, true));
    }
  } else {
    nwSec.hidden = true;
  }

  // Sticky Mobile Bottom Bar content (Finding #5)
  $("sticky-range").textContent = `Homeowners: ${fmtDollars(result.market.low)}–${fmtDollars(result.market.high)}/year`;
  if (result.billComparison) {
    $("sticky-status").textContent = result.billComparison.status === "high"
      ? `Your ${fmtDollars(result.billComparison.currentBill)} bill looks high`
      : result.billComparison.status === "low"
        ? `Your ${fmtDollars(result.billComparison.currentBill)} bill looks low`
        : `Your ${fmtDollars(result.billComparison.currentBill)} bill is in range`;
  } else {
    $("sticky-status").textContent = `ZIP ${result.zip} · ${result.market.comparableBrandCount} brands`;
  }

  lastHomeResult = result;
  renderAdvancedLab(result);
  renderDetailStatus(result);
  renderFlood(result);
  if (typeof window._updateStickyBar === "function") window._updateStickyBar();
}

// =========================================================================
// PICKERS, FIRST-TAP HELP, STICKY BAR, AND EVENT WIRING
// =========================================================================

// ---- Advanced topic groups, changed-settings summary, and URL / back-button sync ----
const ADV_DEFAULTS = {
  yearBuilt: 2006, claimsFree: true, covCPct: 50, liability: 300000, medPay: 5000,
  otherStructuresPct: 10, lossOfUsePct: 20, whDed: "2%", aopDed: "1%", impactClass: 0, roofAge: 10,
  roofMaterial: "asphalt", connectedHome: false, autoHomeBasic: false, loyalty60Mo: false,
  earthquake: false, slab: false, waterDamage: false, mold: false, homeProtector: false, technology: false,
  insuredPct: 100, bank: false, vpp: false,
};
const GROUP_FIELDS = {
  coverage: ["covCPct", "liability", "medPay", "otherStructuresPct", "lossOfUsePct"],
  deductibles: ["whDed", "aopDed"],
  roof: ["impactClass", "roofAge", "roofMaterial"],
  home: ["connectedHome"],
  discounts: ["autoHomeBasic", "loyalty60Mo"],
  addons: ["earthquake", "slab", "waterDamage", "mold", "homeProtector", "technology"],
  other: ["insuredPct", "bank", "vpp"],
};
const GROUP_TITLES = { coverage: "Your coverage amounts", deductibles: "Deductibles", roof: "Roof", home: "Home features & safety", discounts: "Discounts", addons: "Add-on coverages", other: "Other" };

function advValue(key) {
  if (key === "connectedHome" || key === "autoHomeBasic" || key === "loyalty60Mo") return state.discounts[key];
  if (key === "bank" || key === "vpp") return state.multiProduct[key];
  if (key in state.addOns) return state.addOns[key];
  return state[key];
}
function advSet(key, value) {
  if (key === "connectedHome" || key === "autoHomeBasic" || key === "loyalty60Mo") state.discounts[key] = value;
  else if (key === "bank" || key === "vpp") state.multiProduct[key] = value;
  else if (key in state.addOns) state.addOns[key] = value;
  else state[key] = value;
}
function changedKeys() {
  const keys = [];
  for (const list of Object.values(GROUP_FIELDS)) {
    for (const k of list) if (advValue(k) !== recommendedSetting(k)) keys.push(k);
  }
  if (state.yearBuilt !== ADV_DEFAULTS.yearBuilt) keys.push("yearBuilt");
  if (state.claimsFree !== ADV_DEFAULTS.claimsFree) keys.push("claimsFree");
  return keys;
}
function updateChangedSummary() {
  const el = $("settings-changed");
  if (!el) return;
  const n = changedKeys().length;
  el.hidden = n === 0;
  el.textContent = n === 0 ? "" : n + (n === 1 ? " setting changed" : " settings changed") + " from the standard home";
  for (const [g, list] of Object.entries(GROUP_FIELDS)) {
    const btn = $("btn-group-" + g);
    if (!btn) continue;
    const c = list.filter((k) => advValue(k) !== recommendedSetting(k)).length;
    const open = btn.getAttribute("aria-expanded") === "true";
    btn.textContent = GROUP_TITLES[g] + (c ? " · " + c + " changed" : "") + (open ? " ▴" : " ▾");
  }
}
function syncControlsFromState() {
  const set = (id, v) => { const el = $(id); if (el) el.value = String(v); };
  const chk = (id, v) => { const el = $(id); if (el) el.checked = Boolean(v); };
  set("input-zip", state.zip);
  set("input-rebuild", fmtCommas(state.coverageA));
  set("input-bill", state.currentBill ? fmtCommas(state.currentBill) : "");
  set("input-county", state.county);
  set("input-year-built", state.yearBuilt);
  set("select-claims", state.claimsFree ? "free" : "one");
  set("select-credit", state.creditProfile);
  set("select-belongings", state.covCPct);
  set("select-liability", state.liability);
  set("select-medpay", state.medPay);
  set("select-other-structures", state.otherStructuresPct);
  set("select-loss-of-use", state.lossOfUsePct);
  set("select-wh", state.whDed);
  set("select-aop", state.aopDed);
  syncDeductiblePresetFromState();
  set("select-impact", state.impactClass);
  set("input-roof-age", state.roofAge);
  set("select-roof-material", state.roofMaterial);
  set("select-insured-share", state.insuredPct);
  chk("chk-smart", state.discounts.connectedHome);
  chk("chk-bundle", state.discounts.autoHomeBasic);
  chk("chk-loyalty", state.discounts.loyalty60Mo);
  chk("chk-earthquake", state.addOns.earthquake);
  chk("chk-slab", state.addOns.slab);
  chk("chk-water", state.addOns.waterDamage);
  chk("chk-mold", state.addOns.mold);
  chk("chk-extended", state.addOns.homeProtector);
  chk("chk-equipment", state.addOns.technology);
  chk("chk-bank", state.multiProduct.bank);
  chk("chk-vpp", state.multiProduct.vpp);
  document.querySelectorAll("[data-home-type]").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-home-type") === state.homeType)));
  document.querySelectorAll("[data-exterior]").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-exterior") === state.exterior)));
  if ($("field-year-built")) $("field-year-built").hidden = state.homeType === "condo";
}

// URL sync: every committed change adds a history entry, so Back returns to the previous settings.
const URL_FIELDS = [
  ["zip", () => state.zip, (v) => { if (/^\d{5}$/.test(v)) state.zip = v; }],
  ["rebuild", () => state.coverageA, (v) => { const n = Number(v); if (Number.isFinite(n) && n >= 25000 && n <= 5000000) state.coverageA = Math.round(n); }],
  ["bill", () => state.currentBill || "", (v) => { const n = Number(v); state.currentBill = Number.isFinite(n) && n >= 100 && n <= 250000 ? Math.round(n) : null; }],
  ["type", () => state.homeType, (v) => { if (v === "house" || v === "condo") state.homeType = v; }],
  ["walls", () => state.exterior, (v) => { if (["brick", "stucco", "wood"].includes(v)) state.exterior = v; }],
  ["credit", () => state.creditProfile, (v) => { if (["good", "average", "poor"].includes(v)) state.creditProfile = v; }],
  ["county", () => state.county, (v) => { if (v && zipDataset?.countyFallback && Object.prototype.hasOwnProperty.call(zipDataset.countyFallback, v)) state.county = v; }],
  ["year", () => state.yearBuilt, (v) => { const n = Number(v); const maxYr = Math.max(2027, new Date().getFullYear() + 1); if (Number.isFinite(n) && n >= 1900 && n <= maxYr) state.yearBuilt = Math.round(n); }],
  ["claims", () => (state.claimsFree ? "free" : "one"), (v) => { state.claimsFree = v !== "one"; }],
  ["belongings", () => state.covCPct, (v) => { if ([25, 35, 50, 75, 100].includes(Number(v))) state.covCPct = Number(v); }],
  ["liability", () => state.liability, (v) => { if ([100000, 300000, 500000, 1000000].includes(Number(v))) state.liability = Number(v); }],
  ["medpay", () => state.medPay, (v) => { if ([1000, 5000, 10000].includes(Number(v))) state.medPay = Number(v); }],
  ["other", () => state.otherStructuresPct, (v) => { if ([0, 5, 10, 20, 30].includes(Number(v))) state.otherStructuresPct = Number(v); }],
  ["living", () => state.lossOfUsePct, (v) => { if ([10, 20, 30, 40].includes(Number(v))) state.lossOfUsePct = Number(v); }],
  ["wh", () => state.whDed, (v) => { if (["1%", "2%", "$5,000", "3%", "$10,000", "5%"].includes(v)) state.whDed = v; }],
  ["aop", () => state.aopDed, (v) => { if (["$1,000", "1%", "$2,500", "2%", "$5,000", "3%", "5%"].includes(v)) state.aopDed = v; }],
  ["hailroof", () => state.impactClass, (v) => { if ([0, 3, 4].includes(Number(v))) state.impactClass = Number(v); }],
  ["roofage", () => state.roofAge, (v) => { const n = Number(v); if (n >= 0 && n <= 40) state.roofAge = n; }],
  ["roofmat", () => state.roofMaterial, (v) => { if (["asphalt", "architectural", "metal", "tile", "slate", "wood"].includes(v)) state.roofMaterial = v; }],
  ["alarm", () => (state.discounts.connectedHome ? 1 : 0), (v) => { state.discounts.connectedHome = v === "1"; }],
  ["bundle", () => (state.discounts.autoHomeBasic ? 1 : 0), (v) => { state.discounts.autoHomeBasic = v === "1"; }],
  ["loyalty", () => (state.discounts.loyalty60Mo ? 1 : 0), (v) => { state.discounts.loyalty60Mo = v === "1"; }],
  ["quake", () => (state.addOns.earthquake ? 1 : 0), (v) => { state.addOns.earthquake = v === "1"; }],
  ["slab", () => (state.addOns.slab ? 1 : 0), (v) => { state.addOns.slab = v === "1"; }],
  ["water", () => (state.addOns.waterDamage ? 1 : 0), (v) => { state.addOns.waterDamage = v === "1"; }],
  ["mold", () => (state.addOns.mold ? 1 : 0), (v) => { state.addOns.mold = v === "1"; }],
  ["extrarebuild", () => (state.addOns.homeProtector ? 1 : 0), (v) => { state.addOns.homeProtector = v === "1"; }],
  ["equipment", () => (state.addOns.technology ? 1 : 0), (v) => { state.addOns.technology = v === "1"; }],
  ["insured", () => state.insuredPct, (v) => { if ([100, 90, 80].includes(Number(v))) state.insuredPct = Number(v); }],
  ["bank", () => (state.multiProduct.bank ? 1 : 0), (v) => { state.multiProduct.bank = v === "1"; }],
  ["morepolicies", () => (state.multiProduct.vpp ? 1 : 0), (v) => { state.multiProduct.vpp = v === "1"; }],
];
const URL_DEFAULTS = { zip: DEFAULT_FALLBACK_ZIP, rebuild: 350000, bill: "", type: "house", walls: "brick", credit: "average", year: 2006, claims: "free", belongings: 50, liability: 300000, medpay: 5000, other: 10, living: 20, wh: "2%", aop: "1%", hailroof: 0, roofage: 10, roofmat: "asphalt", alarm: 0, bundle: 0, loyalty: 0, quake: 0, slab: 0, water: 0, mold: 0, extrarebuild: 0, equipment: 0, insured: 100, bank: 0, morepolicies: 0 };
let urlReady = false;
let lastUrl = null;
let applyingUrl = false;

function currentQuery() {
  const q = new URLSearchParams();
  for (const [name, get] of URL_FIELDS) {
    const v = get();
    if (Object.hasOwn(COVERAGE_PARAMS, name)) {
      // Only choices made by the visitor are saved; everything else is derived again.
      if (!touchedCoverage.has(COVERAGE_PARAMS[name])) continue;
    } else if (name === "county") {
      const zipCounty = zipDataset?.zips?.[state.zip]?.c;
      if (!v || (zipCounty && v === zipCounty)) continue;
    } else if (String(v) === String(URL_DEFAULTS[name])) continue;
    q.set(name, String(v));
  }
  const str = q.toString();
  return str ? "?" + str : "";
}
// While someone is typing in a text or number box, the first keystroke adds one history
// entry and later keystrokes update that same entry, so Back returns to the value before typing.
let typingInField = false;
let typingEntryActive = false;
const isTextBox = (t) => t && t.matches && t.matches("input[type=text], input[type=number], input:not([type])");
let typingTarget = null;
document.addEventListener("input", (e) => {
  if (!isTextBox(e.target)) return;
  if (typingTarget !== e.target) typingEntryActive = false;
  typingTarget = e.target;
  typingInField = true;
}, true);
for (const evName of ["change", "focusout"]) {
  document.addEventListener(evName, () => { typingInField = false; typingEntryActive = false; }, true);
}

function syncUrl() {
  if (!urlReady || applyingUrl) return;
  const q = currentQuery();
  if (q === lastUrl) return;
  try {
    if (typingInField && typingEntryActive) history.replaceState({ txEstimator: true }, "", location.pathname + q + location.hash);
    else history.pushState({ txEstimator: true }, "", location.pathname + q + location.hash);
    typingEntryActive = typingInField;
    lastUrl = q;
  } catch {
    // History may be unavailable; the estimator still works.
  }
}
function applyUrl() {
  const q = new URLSearchParams(location.search);
  state.zip = DEFAULT_FALLBACK_ZIP; state.coverageA = 350000; state.currentBill = null; state.homeType = "house"; state.exterior = "brick";
  state.creditProfile = "average"; state.yearBuilt = 2006; state.claimsFree = true; state.covCPct = 50;
  state.liability = 300000; state.medPay = 5000; state.otherStructuresPct = 10; state.lossOfUsePct = 20;
  state.whDed = "2%"; state.aopDed = "1%"; state.impactClass = 0; state.roofAge = 10; state.roofMaterial = "asphalt";
  state.discounts = { autoHomeBasic: false, loyalty60Mo: false, connectedHome: false };
  state.addOns = { earthquake: false, slab: false, waterDamage: false, mold: false, homeProtector: false, technology: false };
  state.insuredPct = 100; state.multiProduct = { bank: false, vpp: false };
  state.county = "Bexar";
  for (const [name, , set] of URL_FIELDS) if (q.has(name)) set(q.get(name));
  if (q.has("zip")) { state.zipSource = "user"; state.userEditedSample = true; }
  if (q.has("rebuild") || q.has("bill")) state.userEditedSample = true;
  if (!q.has("county")) state.county = zipDataset?.zips?.[state.zip]?.c || state.county;
  if (q.has("type") && !q.has("rebuild")) state.coverageA = state.homeType === "condo" ? 100000 : 350000;
  touchedCoverage.clear();
  for (const [name, key] of Object.entries(COVERAGE_PARAMS)) {
    // Older shared links also stored only values the visitor changed.
    if (!q.has(name)) continue;
    const value = q.get(name);
    // The extra rebuild setting has always treated any non-empty value other than "1" as off.
    if (validCoverageParam(key, value) || (key === "homeProtector" && value)) touchedCoverage.add(key);
  }
  applyCoverageDefaults();
}
function setupUrlSync() {
  applyingUrl = true;
  applyUrl();
  syncControlsFromState();
  applyingUrl = false;
  urlReady = true;
  lastUrl = currentQuery();
  try { history.replaceState({ txEstimator: true }, "", location.pathname + lastUrl + location.hash); } catch {}
  window.addEventListener("popstate", () => {
    applyingUrl = true;
    applyUrl();
    syncControlsFromState();
    if (detailChoicesActive(detailChoice()) && !detailedModelsReady()) loadDetailedModels().then(() => render()).catch(() => {});
    render();
    lastUrl = currentQuery();
    applyingUrl = false;
  });
}

function setGroup(key, open) {
  const panel = $("group-" + key);
  const btn = $("btn-group-" + key);
  if (!panel || !btn) return;
  panel.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  updateChangedSummary();
}
function ensureDetails() {
  if (!detailedModelsReady()) loadDetailedModels().then(() => { detailLoadFailed = false; render(); }).catch(() => { detailLoadFailed = true; render(); });
}
function setupAdvancedGroups() {
  document.querySelectorAll(".group-toggle").forEach((btn) => {
    const key = btn.id.replace("btn-group-", "");
    btn.addEventListener("click", () => setGroup(key, btn.getAttribute("aria-expanded") !== "true"));
  });
  document.querySelectorAll("[data-reset-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      for (const k of GROUP_FIELDS[btn.getAttribute("data-reset-group")] || []) resetSetting(k);
      syncControlsFromState();
      render();
    });
  });
  const detailIds = [
    ["select-liability", "liability"], ["select-medpay", "medPay"],
    ["select-other-structures", "otherStructuresPct"], ["select-loss-of-use", "lossOfUsePct"],
    ["select-insured-share", "insuredPct"],
  ];
  for (const [id, key] of detailIds) {
    $(id)?.addEventListener("change", (e) => { if (COVERAGE_KEYS.includes(key)) touchedCoverage.add(key); advSet(key, Number(e.target.value)); ensureDetails(); render(); });
  }
  for (const [id, key] of [["chk-extended", "homeProtector"], ["chk-equipment", "technology"], ["chk-bank", "bank"], ["chk-vpp", "vpp"]]) {
    $(id)?.addEventListener("change", (e) => { if (COVERAGE_KEYS.includes(key)) touchedCoverage.add(key); advSet(key, e.target.checked); ensureDetails(); render(); });
  }
}

function setupHelpExplainers() {
  // Desktop mouse (hover: hover + pointer: fine): hovering or keyboard focus shows the explainer;
  // leaving hides it unless it was pinned. A click pins it open; a click while it is only
  // showing from hover/focus pins it instead of closing it. A second click, Escape, or a click
  // outside closes it. Touch devices toggle on the first tap.
  // Mouse hover is detected from the pointer event itself (pointerType "mouse"), which is only
  // sent by devices with a mouse/trackpad. Touch and pen never trigger hover behavior.
  const isMousePointer = (e) => !e.pointerType || e.pointerType === "mouse";
  const pinned = new Set();
  const hovered = new Set();
  const focused = new Set();
  const popFor = (btn) => {
    const id = btn.getAttribute("aria-controls");
    return id ? $(id) : null;
  };
  const btnForPop = (pop) => document.querySelector('.help-btn[aria-controls="' + pop.id + '"]');
  function closeOthers(btn) {
    document.querySelectorAll(".help-btn").forEach((other) => {
      if (other === btn) return;
      pinned.delete(other); hovered.delete(other); focused.delete(other);
      other.setAttribute("aria-expanded", "false");
      const pop = popFor(other);
      if (pop) pop.hidden = true;
    });
  }
  function sync(btn) {
    const pop = popFor(btn);
    if (!pop) return;
    const show = pinned.has(btn) || hovered.has(btn) || focused.has(btn);
    if (show) closeOthers(btn);
    btn.setAttribute("aria-expanded", String(show));
    pop.hidden = !show;
    if (show) keepInViewport(pop);
  }
  function keepInViewport(pop) {
    pop.classList.remove("help-pop-shift-left", "help-pop-shift-right");
    const r = pop.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) pop.classList.add("help-pop-shift-left");
    else if (r.left < 8) pop.classList.add("help-pop-shift-right");
  }
  function closeAll() {
    document.querySelectorAll(".help-btn").forEach((btn) => {
      pinned.delete(btn); hovered.delete(btn); focused.delete(btn);
      btn.setAttribute("aria-expanded", "false");
      const pop = popFor(btn);
      if (pop) pop.hidden = true;
    });
  }

  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".help-btn");
    if (btn) {
      if (pinned.has(btn)) {
        pinned.delete(btn); hovered.delete(btn); focused.delete(btn);
      } else {
        pinned.add(btn);
      }
      sync(btn);
      return;
    }
    if (!e.target.closest(".help-pop")) closeAll();
  });

  document.addEventListener("pointerover", (e) => {
    if (!isMousePointer(e)) return;
    const btn = e.target.closest?.(".help-btn");
    const pop = e.target.closest?.(".help-pop");
    const owner = btn || (pop ? btnForPop(pop) : null);
    if (!owner || hovered.has(owner)) return;
    if (e.relatedTarget && (owner.contains(e.relatedTarget) || popFor(owner)?.contains(e.relatedTarget))) return;
    hovered.add(owner);
    sync(owner);
  });
  document.addEventListener("pointerout", (e) => {
    if (!isMousePointer(e)) return;
    const btn = e.target.closest?.(".help-btn");
    const pop = e.target.closest?.(".help-pop");
    const owner = btn || (pop ? btnForPop(pop) : null);
    if (!owner || !hovered.has(owner)) return;
    const to = e.relatedTarget;
    if (to && (owner.contains(to) || popFor(owner)?.contains(to))) return;
    hovered.delete(owner);
    sync(owner);
  });

  document.addEventListener("focusin", (e) => {
    const btn = e.target.closest?.(".help-btn");
    if (!btn) return;
    // Only keyboard focus shows it; mouse/touch focus is followed by a click that decides.
    let keyboard = true;
    try { keyboard = btn.matches(":focus-visible"); } catch { keyboard = true; }
    if (!keyboard) return;
    focused.add(btn);
    sync(btn);
  });
  document.addEventListener("focusout", (e) => {
    const btn = e.target.closest?.(".help-btn");
    if (!btn || !focused.has(btn)) return;
    focused.delete(btn);
    sync(btn);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const open = document.querySelector('.help-btn[aria-expanded="true"]');
      closeAll();
      if (open && open.contains(document.activeElement) === false && document.activeElement === open) open.blur();
      $("zip-dropdown").hidden = true;
      $("county-dropdown").hidden = true;
    }
  });
  window.addEventListener("resize", () => {
    document.querySelectorAll(".help-pop:not([hidden])").forEach(keepInViewport);
  });
}

function setupStickyMobileBar() {
  const bar = $("sticky-mobile-bar");
  const answer = $("answer-section");
  if (!bar || !answer) return;
  const measuredBar = { height: 0 };

  function updateBarVisibility() {
    const isMobile = window.innerWidth <= 768;
    const rect = answer.getBoundingClientRect();
    const answerOffScreen = rect.bottom < 60 || rect.top > window.innerHeight - 60;
    const ae = document.activeElement;
    // Hide on phones while typing so the bar stays out of the way of the keyboard.
    const isTextFocused = isMobile && Boolean(ae && ae.tagName === "INPUT" && !["checkbox", "radio", "range", "button"].includes(ae.type));
    const floodPanel = $("flood-more-panel");
    let coveringOpenInputs = false;
    if (isMobile && floodPanel && !floodPanel.hidden) {
      const fr = floodPanel.getBoundingClientRect();
      if (fr.top < window.innerHeight && fr.bottom > window.innerHeight - 100) {
        coveringOpenInputs = true;
      }
    }
    // On phones, hide the bar whenever it would cover a form control.
    let show = Boolean(lastHomeResult && answerOffScreen && !isTextFocused && !coveringOpenInputs);
    if (show && isMobile) {
      // Keep the bar hidden while measuring when possible, so a touch is not interrupted.
      if (!bar.hidden || !measuredBar.height) {
        const wasHidden = bar.hidden;
        if (wasHidden) bar.hidden = false;
        measuredBar.height = bar.getBoundingClientRect().height;
        if (wasHidden) bar.hidden = true;
      }
      const overlaps = (height) => {
        const top = window.innerHeight - height;
        const right = document.documentElement.clientWidth;
        for (const control of document.querySelectorAll(
          ".est-main input:not([type='hidden']), .est-main select, .est-main textarea, .est-main button, .est-main summary, .est-main .check-item, .est-main .input-prefix-wrap, .est-main .picker-dropdown"
        )) {
          const c = control.getBoundingClientRect();
          if (c.width <= 0 || c.height <= 0) continue;
          if (c.bottom > top && c.top < window.innerHeight && c.right > 0 && c.left < right) return true;
        }
        return false;
      };
      show = !overlaps(measuredBar.height);
      if (show && bar.hidden) {
        bar.hidden = false;
        const actual = bar.getBoundingClientRect().height;
        if (actual !== measuredBar.height) {
          measuredBar.height = actual;
          show = !overlaps(actual);
        }
      }
    }
    if (bar.hidden !== !show) bar.hidden = !show;
    if (!isMobile && show) {
      const height = bar.getBoundingClientRect().height + "px";
      if (document.body.style.getPropertyValue("--sticky-bar-height") !== height) {
        document.body.style.setProperty("--sticky-bar-height", height);
      }
    }
    const jumpBtn = $("sticky-jump-btn");
    const resSec = $("results-section");
    if (jumpBtn && resSec) {
      const rr = resSec.getBoundingClientRect();
      if (rect.top > window.innerHeight - 60) {
        jumpBtn.href = "#answer-section";
        jumpBtn.textContent = "See estimate ↓";
      } else {
        jumpBtn.href = "#results-section";
        jumpBtn.textContent = rr.bottom < 80 ? "Back to brands ↑" : "See brands ↓";
      }
    }
  }
  window._updateStickyBar = updateBarVisibility;
  window.addEventListener("scroll", updateBarVisibility, { passive: true });
  document.body.addEventListener("scroll", updateBarVisibility, { passive: true });

  // Preserve the reading position when resizing between phone and desktop scrolling.
  let desktopScrolling = window.innerWidth > 768;
  let savedScroll = desktopScrolling ? document.body.scrollTop : window.scrollY;
  const rememberScroll = () => {
    if (desktopScrolling === (window.innerWidth > 768)) {
      savedScroll = desktopScrolling ? document.body.scrollTop : window.scrollY;
    }
  };
  window.addEventListener("scroll", rememberScroll, { passive: true });
  document.body.addEventListener("scroll", rememberScroll, { passive: true });
  window.addEventListener("resize", () => {
    const nextDesktop = window.innerWidth > 768;
    if (nextDesktop !== desktopScrolling) {
      desktopScrolling = nextDesktop;
      if (nextDesktop) {
        window.scrollTo({ top: 0, behavior: "instant" });
        document.body.scrollTo({ top: savedScroll, behavior: "instant" });
      } else {
        document.body.scrollTo({ top: 0, behavior: "instant" });
        window.scrollTo({ top: savedScroll, behavior: "instant" });
      }
    }
    updateBarVisibility();
  });
  window.addEventListener("pageshow", updateBarVisibility);

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      () => { updateBarVisibility(); },
      { threshold: 0.05 }
    );
    observer.observe(answer);
  }
  if ("ResizeObserver" in window) {
    const resizeObserver = new ResizeObserver(() => updateBarVisibility());
    resizeObserver.observe(document.body);
    const main = document.querySelector(".est-main");
    if (main) resizeObserver.observe(main);
  }

  // Keyboard scrolling before the user clicks into the desktop content area.
  document.addEventListener("keydown", (e) => {
    if (window.innerWidth <= 768 || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const active = document.activeElement;
    if (active !== document.body && active !== document.documentElement) return;
    const page = document.body.clientHeight * 0.85;
    let delta = null;
    if (e.key === "ArrowDown") delta = 40;
    else if (e.key === "ArrowUp") delta = -40;
    else if (e.key === "PageDown" || (e.key === " " && !e.shiftKey)) delta = page;
    else if (e.key === "PageUp" || (e.key === " " && e.shiftKey)) delta = -page;
    else if (e.key === "Home") delta = -document.body.scrollTop;
    else if (e.key === "End") delta = document.body.scrollHeight - document.body.clientHeight - document.body.scrollTop;
    if (delta !== null) {
      e.preventDefault();
      document.body.scrollBy({ top: delta, behavior: "instant" });
    }
  });

  // Opening or closing panels and changing flood options may not rerender estimates.
  document.addEventListener("click", () => updateBarVisibility());
  document.addEventListener("change", () => updateBarVisibility());
  document.addEventListener("focusin", (e) => {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) updateBarVisibility();
  });
  document.addEventListener("focusout", () => {
    setTimeout(updateBarVisibility, 60);
  });
}

function renderZipDropdown(query) {
  const dd = $("zip-dropdown");
  const q = String(query || "").trim().toLowerCase();
  const matches = allZipsSorted
    .filter((item) => item.zip.startsWith(q) || item.county.toLowerCase().includes(q))
    .slice(0, 12);
  dd.textContent = "";
  if (!matches.length) {
    dd.hidden = true;
    return;
  }
  for (const m of matches) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "picker-option";
    btn.setAttribute("role", "option");
    btn.appendChild(document.createTextNode(m.zip));
    const sub = document.createElement("span");
    sub.className = "picker-sub";
    sub.textContent = `${m.county} County`;
    btn.appendChild(sub);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      state.zip = m.zip;
      state.county = m.county;
      state.zipSource = "user";
      state.userEditedSample = true;
      $("input-zip").value = m.zip;
      $("input-county").value = m.county;
      dd.hidden = true;
      render();
    });
    dd.appendChild(btn);
  }
  dd.hidden = false;
}

function renderCountyDropdown(query) {
  const dd = $("county-dropdown");
  const q = String(query || "").trim().toLowerCase();
  const matches = allCountiesSorted
    .filter((c) => c.toLowerCase().includes(q))
    .slice(0, 12);
  dd.textContent = "";
  if (!matches.length) {
    dd.hidden = true;
    return;
  }
  for (const county of matches) {
    const repZip = zipDataset.countyFallback?.[county]?.z || "75068";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "picker-option";
    btn.setAttribute("role", "option");
    btn.appendChild(document.createTextNode(`${county} County`));
    const sub = document.createElement("span");
    sub.className = "picker-sub";
    sub.textContent = `ZIP ${repZip}`;
    btn.appendChild(sub);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      state.county = county;
      state.zip = repZip;
      $("input-county").value = county;
      $("input-zip").value = repZip;
      dd.hidden = true;
      render();
    });
    dd.appendChild(btn);
  }
  dd.hidden = false;
}

function wireControls() {
  // Use existing space: beside the deductible choice on desktop, and beside the
  // home details toggle on smaller screens, which stacks into a narrower layout.
  const coverageNote = document.querySelector(".coverage-defaults-note");
  const desktopNote = window.matchMedia("(min-width: 901px)");
  const placeCoverageNote = () => {
    const parent = document.querySelector(desktopNote.matches ? ".quick-details-row" : ".assumptions-bar");
    if (!coverageNote || !parent || coverageNote.parentElement === parent) return;
    const focused = coverageNote.contains(document.activeElement) ? document.activeElement : null;
    parent.appendChild(coverageNote);
    focused?.focus({ preventScroll: true });
  };
  placeCoverageNote();
  desktopNote.addEventListener("change", placeCoverageNote);

  // View toggle
  $("btn-view-simple")?.addEventListener("click", () => setViewMode("simple"));
  $("btn-view-advanced")?.addEventListener("click", () => {
    setViewMode("advanced");
    // Open outer details container, keep each topic group collapsed by default
    setMoreHome(true);
    setEvenMore(true);
    Object.keys(GROUP_FIELDS).forEach((g) => setGroup(g, false));
    if (typeof window._updateStickyBar === "function") window._updateStickyBar();
  });
  if (getViewMode() === "advanced") {
    setMoreHome(true);
    setEvenMore(true);
    Object.keys(GROUP_FIELDS).forEach((g) => setGroup(g, false));
  }
  setupAdvancedGroups();
  setViewMode(getViewMode());

  // ZIP input
  const zipInput = $("input-zip");
  zipInput.addEventListener("input", () => {
    const clean = zipInput.value.replace(/[^0-9]/g, "").slice(0, 5);
    zipInput.value = clean;
    renderZipDropdown(clean);
    state.userEditedSample = true;
    if (clean.length === 5) {
      state.zip = clean;
      state.zipSource = "user";
      if (zipDataset?.zips?.[clean]) {
        state.county = zipDataset.zips[clean].c;
        $("input-county").value = state.county;
        $("zip-dropdown").hidden = true;
      }
      render();
    }
  });
  zipInput.addEventListener("focus", () => renderZipDropdown(zipInput.value));
  zipInput.addEventListener("blur", () => setTimeout(() => { $("zip-dropdown").hidden = true; }, 120));

  // County input
  const countyInput = $("input-county");
  countyInput.addEventListener("input", () => renderCountyDropdown(countyInput.value));
  countyInput.addEventListener("focus", () => renderCountyDropdown(countyInput.value));
  countyInput.addEventListener("blur", () => setTimeout(() => { $("county-dropdown").hidden = true; }, 120));

  // Rebuild cost input with commas
  const rebuildInput = $("input-rebuild");
  rebuildInput.addEventListener("input", () => {
    const val = parseNum(rebuildInput.value);
    if (val && val >= 25000 && val <= 5000000) {
      state.coverageA = val;
      state.userEditedSample = true;
      render();
    }
  });
  rebuildInput.addEventListener("blur", () => {
    rebuildInput.value = fmtCommas(state.coverageA);
  });

  // Sq ft helper (Finding #9)
  const sqftInput = $("input-sqft");
  function applySqft() {
    const sqft = parseNum(sqftInput.value);
    if (!sqft || sqft < 300 || sqft > 20000) {
      $("sqft-note").textContent = "Enter a square footage between 300 and 20,000.";
      return;
    }
    const est = Math.round((sqft * SQFT_COST_PER_FT) / 5000) * 5000;
    state.coverageA = est;
    rebuildInput.value = fmtCommas(est);
    sqftInput.value = fmtCommas(sqft);
    $("sqft-note").textContent = `Set rebuild cost to ${fmtDollars(est)} (~${fmtDollars(SQFT_COST_PER_FT)} per square foot, a Texas average).`;
    render();
  }
  $("btn-apply-sqft").addEventListener("click", applySqft);
  sqftInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); applySqft(); }
  });

  // Current annual bill input (Finding #4)
  const billInput = $("input-bill");
  billInput.addEventListener("input", () => {
    const val = parseNum(billInput.value);
    state.currentBill = val != null && val >= 100 && val <= 250000 ? val : null;
    render();
  });
  billInput.addEventListener("blur", () => {
    billInput.value = state.currentBill ? fmtCommas(state.currentBill) : "";
  });

  // Home type segmented buttons (House / Condo — Finding #11)
  document.querySelectorAll("[data-home-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-home-type");
      if (next === state.homeType) return;
      state.homeType = next;
      document.querySelectorAll("[data-home-type]").forEach((b) =>
        b.setAttribute("aria-pressed", String(b.getAttribute("data-home-type") === next))
      );
      if (next === "condo" && state.coverageA === 350000) {
        state.coverageA = 100000;
        rebuildInput.value = fmtCommas(100000);
      } else if (next === "house" && state.coverageA === 100000) {
        state.coverageA = 350000;
        rebuildInput.value = fmtCommas(350000);
      }
      $("field-year-built").hidden = next === "condo";
      render();
    });
  });

  // Exterior wall segmented buttons (Brick / Stucco / Wood — Finding #11 & #12)
  document.querySelectorAll("[data-exterior]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-exterior");
      state.exterior = next;
      document.querySelectorAll("[data-exterior]").forEach((b) =>
        b.setAttribute("aria-pressed", String(b.getAttribute("data-exterior") === next))
      );
      render();
    });
  });

  // Credit tier (defaults to Average — Finding #9)
  $("select-credit").addEventListener("change", (e) => {
    state.creditProfile = e.target.value;
    render();
  });

  // Even more details (fine-tuning controls), collapsed by default
  function setEvenMore(open) {
    const panel = $("even-more-panel");
    panel.hidden = !open;
    $("btn-even-more").setAttribute("aria-expanded", String(open));
    $("btn-even-more").textContent = open ? "Even more details ▴" : "Even more details ▾";
    if (open && !detailedModelsReady()) {
      loadDetailedModels().then(() => render()).catch(() => {
        const el = $("detail-status");
        if (el) el.textContent = "Detailed pricing could not be loaded, so coverage amounts, roof material, and add-on choices cannot change the estimates right now.";
      });
    }
  }
  function setMoreHome(open) {
    $("more-home-panel").hidden = !open;
    $("btn-more-home").setAttribute("aria-expanded", String(open));
    $("btn-more-home").textContent = open ? "Fewer home details ▴" : "More home details ▾";
  }
  $("btn-even-more").addEventListener("click", () => setEvenMore($("even-more-panel").hidden));
  const ensureDetailsLoaded = () => {
    if (!detailedModelsReady()) loadDetailedModels().then(() => render()).catch(() => {});
  };
  $("select-roof-material").addEventListener("change", (e) => { state.roofMaterial = e.target.value; ensureDetailsLoaded(); render(); });
  $("select-belongings").addEventListener("change", (e) => { touchedCoverage.add("covCPct"); state.covCPct = Number(e.target.value) || 50; ensureDetailsLoaded(); render(); });
  for (const [id, key] of [["chk-earthquake", "earthquake"], ["chk-slab", "slab"], ["chk-water", "waterDamage"], ["chk-mold", "mold"]]) {
    $(id).addEventListener("change", (e) => { state.addOns[key] = e.target.checked; ensureDetailsLoaded(); render(); });
  }

  // Per-section More home details toggle
  const moreBtn = $("btn-more-home");
  moreBtn.addEventListener("click", () => setMoreHome($("more-home-panel").hidden));

  // More options fields
  $("input-year-built").addEventListener("input", (e) => {
    const y = Number(e.target.value);
    const maxYr = Math.max(2027, new Date().getFullYear() + 1);
    if (y >= 1900 && y <= maxYr) { state.yearBuilt = Math.round(y); render(); }
  });
  $("select-claims").addEventListener("change", (e) => {
    state.claimsFree = e.target.value === "free";
    render();
  });
  $("select-aop").addEventListener("change", (e) => { state.aopDed = e.target.value; syncDeductiblePresetFromState(); render(); });
  $("select-wh").addEventListener("change", (e) => { state.whDed = e.target.value; syncDeductiblePresetFromState(); render(); });
  $("select-deductible-preset")?.addEventListener("change", (e) => {
    const map = { std: ["2%", "1%"], low: ["1%", "1%"], flat5k: ["$5,000", "1%"], high3: ["3%", "1%"], high5: ["5%", "2%"] };
    const pair = map[e.target.value];
    if (!pair) return;
    state.whDed = pair[0]; state.aopDed = pair[1];
    if ($("select-wh")) $("select-wh").value = state.whDed;
    if ($("select-aop")) $("select-aop").value = state.aopDed;
    render();
  });
  $("input-roof-age").addEventListener("input", (e) => {
    const r = Number(e.target.value);
    if (r >= 0 && r <= 40) { state.roofAge = r; render(); }
  });
  $("select-impact").addEventListener("change", (e) => { state.impactClass = Number(e.target.value); render(); });
  $("chk-bundle").addEventListener("change", (e) => { state.discounts.autoHomeBasic = e.target.checked; render(); });
  $("chk-loyalty").addEventListener("change", (e) => { state.discounts.loyalty60Mo = e.target.checked; render(); });
  $("chk-smart").addEventListener("change", (e) => { state.discounts.connectedHome = e.target.checked; render(); });

  // Advanced Lab Sync / Generic / Reset buttons
  $("btn-deal-sync")?.addEventListener("click", () => {
    state.dealMode = "sync";
    $("btn-deal-sync").setAttribute("aria-pressed", "true");
    $("btn-deal-generic").setAttribute("aria-pressed", "false");
    render();
  });
  $("btn-deal-generic")?.addEventListener("click", () => {
    state.dealMode = "generic";
    $("btn-deal-sync").setAttribute("aria-pressed", "false");
    $("btn-deal-generic").setAttribute("aria-pressed", "true");
    render();
  });
  $("btn-deal-clear")?.addEventListener("click", () => {
    touchedCoverage.clear();
    state.aopDed = "1%";
    state.whDed = "2%";
    state.roofAge = 10;
    state.impactClass = 0;
    state.discounts = { autoHomeBasic: false, loyalty60Mo: false, connectedHome: false };
    $("select-aop").value = "1%";
    $("select-wh").value = "2%";
    $("input-roof-age").value = "10";
    $("select-impact").value = "0";
    $("chk-bundle").checked = false;
    $("chk-loyalty").checked = false;
    $("chk-smart").checked = false;
    state.roofMaterial = "asphalt";
    state.covCPct = 50;
    state.addOns = { earthquake: false, slab: false, waterDamage: false, mold: false, homeProtector: false, technology: false };
    state.liability = 300000;
    state.medPay = 5000;
    state.otherStructuresPct = 10;
    state.lossOfUsePct = 20;
    state.insuredPct = 100;
    state.multiProduct = { bank: false, vpp: false };
    syncControlsFromState();
    $("select-roof-material").value = "asphalt";
    $("select-belongings").value = "50";
    $("chk-earthquake").checked = false;
    $("chk-slab").checked = false;
    $("chk-water").checked = false;
    $("chk-mold").checked = false;
    render();
  });
}


// =========================================================================
// SEPARATE FLOOD INSURANCE ESTIMATE (LAZY-LOADED NFIP RISK RATING 2.0)
// =========================================================================

function formatFloodDate(iso) {
  if (!iso || typeof iso !== "string") return "Dec 12, 2026";
  const m = iso.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})$/);
  if (!m) return iso;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mon = months[Number(m[2]) - 1] || m[2];
  return `${mon} ${Number(m[3])}, ${m[1]}`;
}

function ensureFloodDataset() {
  if (floodDataset) return Promise.resolve(floodDataset);
  if (!floodLoadPromise) {
    floodLoadPromise = fetch("./data/flood-nfip-tx.json")
      .then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then((data) => {
        floodDataset = data;
        if (lastHomeResult) renderFlood(lastHomeResult);
        return data;
      })
      .catch((err) => {
        floodLoadPromise = null;
        console.error("Failed to load flood dataset:", err);
        const h = $("flood-range-heading");
        if (h) h.textContent = "Flood data unavailable right now";
        return null;
      });
  }
  return floodLoadPromise;
}

function snapSelectOption(selectEl, value) {
  if (!selectEl) return;
  let best = selectEl.options[0]?.value;
  let bestDiff = Infinity;
  for (const opt of selectEl.options) {
    const diff = Math.abs(Number(opt.value) - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = opt.value;
    }
  }
  if (best != null) selectEl.value = best;
}

function floodCustomCount() {
  const f = state.flood;
  let n = 0;
  if (f.customBuilding) n++;
  if (f.customContents) n++;
  if (f.deductible !== 1250) n++;
  if (f.floodZone !== "unknown") n++;
  if (f.foundation !== "slab") n++;
  if (f.floors !== 1) n++;
  if (f.elevation !== "unknown") n++;
  return n;
}

function floodOptionsCustomized() {
  return floodCustomCount() > 0;
}

function renderFlood(homeResult) {
  const sec = $("flood-section");
  if (!sec || !homeResult) return;

  const synced = defaultFloodInput({
    zip: homeResult.zip,
    county: homeResult.countyUnknown ? "" : homeResult.county,
    homeType: state.homeType,
    coverageA: state.coverageA,
  });

  if (!state.flood.customBuilding) {
    state.flood.buildingCoverage = synced.buildingCoverage;
    snapSelectOption($("flood-building-cov"), synced.buildingCoverage);
    state.flood.buildingCoverage = Number($("flood-building-cov")?.value || synced.buildingCoverage);
  }
  if (!state.flood.customContents) {
    state.flood.contentsCoverage = synced.contentsCoverage;
    snapSelectOption($("flood-contents-cov"), synced.contentsCoverage);
    state.flood.contentsCoverage = Number($("flood-contents-cov")?.value || synced.contentsCoverage);
  }

  const customN = floodCustomCount();
  const resetBtn = $("btn-flood-reset");
  if (resetBtn) resetBtn.hidden = customN === 0;
  const floodSum = $("flood-more-summary");
  if (floodSum) {
    floodSum.textContent = customN > 0
      ? `${customN} custom ${customN === 1 ? "setting" : "settings"} active`
      : "Coverage, deductible, flood zone, foundation & elevation";
  }

  $("flood-location-eyebrow").textContent = homeResult.countyUnknown
    ? `Estimated annual flood policy · ZIP ${homeResult.zip}`
    : `Estimated annual flood policy · ZIP ${homeResult.zip} (${homeResult.county} County)`;

  if (!floodDataset) {
    $("flood-range-heading").textContent = "Loading flood data…";
    return;
  }

  const floodEst = estimateFlood(floodDataset, {
    zip: homeResult.zip,
    county: homeResult.countyUnknown ? "" : homeResult.county,
    homeType: state.homeType,
    rebuildCost: state.coverageA,
    buildingCoverage: state.flood.buildingCoverage,
    contentsCoverage: state.flood.contentsCoverage,
    deductible: state.flood.deductible,
    floodZone: state.flood.floodZone,
    foundation: state.flood.foundation,
    floors: state.flood.floors,
    elevation: state.flood.elevation,
  });

  $("flood-date-badge").textContent = `FEMA data as of ${formatFloodDate(floodEst.asOfDate)}`;

  const rangeEl = $("flood-range-heading");
  rangeEl.textContent = "";
  rangeEl.appendChild(document.createTextNode(`${fmtDollars(floodEst.low)} – ${fmtDollars(floodEst.high)} `));
  const perYr = document.createElement("span");
  perYr.className = "per-yr";
  perYr.textContent = "/ year";
  rangeEl.appendChild(perYr);

  const shareText = floodEst.highRiskSharePct != null
    ? ` · About ${floodEst.highRiskSharePct}% of local flood policies are in high-risk zones`
    : "";
  $("flood-midpoint-line").textContent = `Typical midpoint: ~${fmtDollars(floodEst.mid)}/year · ${floodEst.activeZoneLabel}${shareText}.`;

  const badge = $("flood-reliability-badge");
  badge.className = relBadgeClass(floodEst.reliability);
  badge.textContent = `${floodEst.reliability} reliability`;
  $("flood-reliability-note").textContent = floodEst.reliabilityNote;

  const capNote = $("flood-cap-note");
  if (capNote) capNote.hidden = !floodEst.buildingCapped;


}

function wireFloodControls() {
  const moreBtn = $("btn-flood-more");
  const panel = $("flood-more-panel");
  if (moreBtn && panel) {
    moreBtn.addEventListener("click", () => {
      const opening = panel.hidden;
      panel.hidden = !opening;
      moreBtn.setAttribute("aria-expanded", String(opening));
      const chev = moreBtn.querySelector(".more-chev");
      if (chev) chev.textContent = opening ? "▴" : "▾";
      if (opening) ensureFloodDataset();
    });
  }

  $("flood-building-cov")?.addEventListener("change", (e) => {
    state.flood.customBuilding = true;
    state.flood.buildingCoverage = Number(e.target.value);
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-contents-cov")?.addEventListener("change", (e) => {
    state.flood.customContents = true;
    state.flood.contentsCoverage = Number(e.target.value);
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-deductible")?.addEventListener("change", (e) => {
    state.flood.deductible = Number(e.target.value);
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-zone")?.addEventListener("change", (e) => {
    state.flood.floodZone = e.target.value;
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-foundation")?.addEventListener("change", (e) => {
    state.flood.foundation = e.target.value;
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-floors")?.addEventListener("change", (e) => {
    state.flood.floors = Number(e.target.value);
    if (lastHomeResult) renderFlood(lastHomeResult);
  });
  $("flood-elevation")?.addEventListener("change", (e) => {
    state.flood.elevation = e.target.value;
    if (lastHomeResult) renderFlood(lastHomeResult);
  });

  $("btn-flood-reset")?.addEventListener("click", () => {
    state.flood.customBuilding = false;
    state.flood.customContents = false;
    state.flood.deductible = FLOOD_LIMITS.defaultDeductible;
    state.flood.floodZone = "unknown";
    state.flood.foundation = "slab";
    state.flood.floors = 1;
    state.flood.elevation = "unknown";
    if ($("flood-deductible")) $("flood-deductible").value = String(FLOOD_LIMITS.defaultDeductible);
    if ($("flood-zone")) $("flood-zone").value = "unknown";
    if ($("flood-foundation")) $("flood-foundation").value = "slab";
    if ($("flood-floors")) $("flood-floors").value = "1";
    if ($("flood-elevation")) $("flood-elevation").value = "unknown";
    if (lastHomeResult) renderFlood(lastHomeResult);
  });

  const floodSec = $("flood-section");
  if (floodSec && typeof IntersectionObserver !== "undefined") {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        ensureFloodDataset();
      }
    }, { rootMargin: "350px 0px" });
    io.observe(floodSec);
  }
  setTimeout(() => ensureFloodDataset(), 900);
}

async function init() {
  setupHelpExplainers();
  setupStickyMobileBar();
  wireControls();
  wireFloodControls();

  const [zResp, pResp] = await Promise.all([
    fetch("./data/helpinsure-zips.json"),
    fetch("./data/helpinsure-profiles.json"),
  ]);
  zipDataset = await zResp.json();
  profilesDataset = await pResp.json();

  allZipsSorted = Object.entries(zipDataset.zips || {})
    .map(([zip, entry]) => ({ zip, county: entry.c }))
    .sort((a, b) => a.zip.localeCompare(b.zip));
  allCountiesSorted = Object.keys(zipDataset.countyFallback || {}).sort();

  setupUrlSync();
  if (detailChoicesActive(detailChoice()) && state.homeType !== "condo") {
    try { await loadDetailedModels(); } catch { detailLoadFailed = true; }
  }
  render();
  if (typeof window._updateStickyBar === "function") window._updateStickyBar();
  guessTexasZipFromIp();
  window.addEventListener("pageshow", () => {
    $("input-rebuild").value = fmtCommas(state.coverageA);
    $("input-bill").value = state.currentBill ? fmtCommas(state.currentBill) : "";
  });
}

init().catch((err) => {
  console.error("Failed to initialize TX Homeowners Insurance Estimator:", err);
  const h = $("answer-heading");
  if (h) h.textContent = "Unable to load state rate data";
});


function syncDeductiblePresetFromState() {
  const el = $("select-deductible-preset");
  if (!el) return;
  const key = state.whDed + "|" + state.aopDed;
  const rev = {
    "2%|1%": "std",
    "1%|1%": "low",
    "$5,000|1%": "flat5k",
    "3%|1%": "high3",
    "5%|2%": "high5",
  };
  const customOpt = el.querySelector('option[value="custom"]');
  if (rev[key]) {
    el.value = rev[key];
    if (customOpt) customOpt.hidden = true;
  } else {
    if (customOpt) customOpt.hidden = false;
    el.value = "custom";
  }
}

const TX_CITY_TO_ZIP = {
  "houston": "77002", "san antonio": "78245", "dallas": "75201", "austin": "78701",
  "fort worth": "76102", "el paso": "79901", "arlington": "76010", "corpus christi": "78401",
  "plano": "75024", "laredo": "78040", "lubbock": "79401", "garland": "75040",
  "irving": "75038", "amarillo": "79101", "grand prairie": "75050", "brownsville": "78520",
  "mckinney": "75070", "frisco": "75034", "pasadena": "77502", "killeen": "76541",
  "mesquite": "75149", "mcallen": "78501", "denton": "76201", "waco": "76701",
  "carrollton": "75006", "midland": "79701", "abilene": "79601", "beaumont": "77701",
  "round rock": "78664", "odessa": "79761", "wichita falls": "76301", "richardson": "75080",
  "lewisville": "75057", "tyler": "75701", "college station": "77840", "pearland": "77584",
  "san angelo": "76901", "allen": "75013", "league city": "77573", "sugar land": "77479",
  "longview": "75601", "edinburg": "78539", "mission": "78572", "bryan": "77801",
  "baytown": "77520", "pharr": "78577", "temple": "76501", "missouri city": "77459",
  "flower mound": "75028", "galveston": "77550", "new braunfels": "78130", "conroe": "77301",
};

async function guessTexasZipFromIp() {
  if (new URLSearchParams(location.search).has("zip")) return;
  if (state.userEditedSample || state.zipSource === "user") return;
  const endpoint = typeof window.__IP_GEO_ENDPOINT === "string"
    ? window.__IP_GEO_ENDPOINT
    : ((location.hostname === "127.0.0.1" || location.hostname === "localhost") && !new URLSearchParams(location.search).has("testIp")
      ? null
      : "https://free.freeipapi.com/api/json");
  if (!endpoint) return;
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
  try {
    const resp = await fetch(endpoint, { signal: ctrl?.signal });
    if (!resp.ok) return;
    const data = await resp.json();
    // Never store IP address anywhere.
    if (!data) return;
    const country = String(data.countryCode || data.country_code || "").toUpperCase();
    const regionCode = String(data.regionCode || data.region_code || "").toUpperCase();
    const regionName = String(data.regionName || data.region || "").toLowerCase();
    if (country !== "US" || (regionCode !== "TX" && regionName !== "texas")) return;
    if (state.userEditedSample || state.zipSource === "user") return;

    let guessed = null;
    const rawPostal = String(data.zipCode || data.postal || "").replace(/[^0-9]/g, "").slice(0, 5);
    if (rawPostal.length === 5 && (Object.hasOwn(zipDataset?.zips || {}, rawPostal) || Object.hasOwn(zipDataset?.zipCountyHints || {}, rawPostal))) {
      guessed = rawPostal;
    } else {
      const city = String(data.cityName || data.city || "").trim().toLowerCase();
      const cityZip = Object.hasOwn(TX_CITY_TO_ZIP, city) ? TX_CITY_TO_ZIP[city] : null;
      if (cityZip && Object.hasOwn(zipDataset?.zips || {}, cityZip)) guessed = cityZip;
    }
    if (!guessed) return;

    state.zip = guessed;
    state.zipSource = "ip";
    state.county = zipDataset?.zips?.[guessed]?.c || zipDataset?.zipCountyHints?.[guessed] || state.county;
    if ($("input-zip")) $("input-zip").value = guessed;
    if ($("input-county")) $("input-county").value = state.county;
    applyingUrl = true;
    render();
    applyingUrl = false;
  } catch {
    // Timeout, offline, or blocked — silently keep the median Texas fallback ZIP.
  } finally {
    if (timer) clearTimeout(timer);
  }
}
