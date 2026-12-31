import { estimateZipMarket, roundEstimate } from "./engine/zipEstimator.js";

const VIEW_STORAGE_KEY = "rodrcode_tx_ho_view_v1";
const SQFT_COST_PER_FT = 175;

let zipDataset = null;
let profilesDataset = null;
let allZipsSorted = [];
let allCountiesSorted = [];

const state = {
  zip: "75068",
  county: "Denton",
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
  dealMode: "sync", // "sync" | "generic"
  activeTab: "open", // "open" | "restricted"
  showAllOpen: false,
};

const $ = (id) => document.getElementById(id);

function parseNum(str) {
  if (/-/.test(String(str ?? ""))) return null;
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
}

function relBadgeClass(rel) {
  if (rel === "Higher") return "rel-badge rel-higher";
  if (rel === "Moderate") return "rel-badge rel-moderate";
  return "rel-badge rel-rough";
}

function buildInput() {
  const isAdv = getViewMode() === "advanced";
  return {
    zip: state.zip,
    county: state.county,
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
    applyAdvancedAdjustments: isAdv,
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

function makeBrandRow(row, isNoWind = false) {
  const el = document.createElement("div");
  el.className = "brand-row";

  const rankEl = document.createElement("div");
  rankEl.className = "brand-rank";
  rankEl.textContent = isNoWind ? "—" : `#${row.rank}`;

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
  const subEl = document.createElement("div");
  subEl.className = "brand-sub";
  subEl.textContent = subParts.join(" · ");
  nameCol.appendChild(subEl);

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
    savEl.className = "brand-savings " + (row.savingsVsBill > 0 ? "sav-pos" : "sav-neg");
    if (row.savingsVsBill > 0) {
      savEl.textContent = `Estimated ~${fmtDollars(row.savingsVsBill)}/year less than your bill`;
    } else if (row.savingsVsBill < 0) {
      savEl.textContent = `Estimated ~${fmtDollars(Math.abs(row.savingsVsBill))}/year more than your bill`;
    } else {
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
    const scRes = estimateZipMarket({ ...baseInput, aopDed: sc.aopDed, whDed: sc.whDed, applyAdvancedAdjustments: true }, zipDataset, profilesDataset);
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
      ? `Middle estimate ~${fmtDollars(scRes.market.median)} (~${fmtDollars(diff)}/year lower)`
      : `Middle estimate ~${fmtDollars(scRes.market.median)} (${scRes.topPicks[0]?.brand || ""})`;

    tile.appendChild(t);
    tile.appendChild(v);
    tile.appendChild(s);
    out.appendChild(tile);
  }
}

function render() {
  if (!zipDataset || !profilesDataset) return;
  const result = estimateZipMarket(buildInput(), zipDataset, profilesDataset);

  // Price date (Finding #3)
  $("price-date-badge").textContent = `State sample prices as of ${result.effectiveDateFormatted}`;
  $("footer-price-date").textContent = `effective ${result.effectiveDateFormatted}`;

  // ZIP status line
  const zipStatusEl = $("zip-status");
  if (result.locationBasis === "zip") {
    zipStatusEl.textContent = `${result.county} County · Direct ZIP data${result.isCoastal ? " · Coastal area" : ""}`;
  } else {
    zipStatusEl.textContent = `${result.county} County · County prices used (no state sample for this ZIP code)`;
  }

  // Assumptions summary
  const a = result.assumptions;
  $("assumptions-text").textContent = `Assumptions: ${a.homeType}, ${a.exterior}, ${a.homeAge}, ${a.credit} credit, ${a.claims}.`;

  // One Answer Card
  $("answer-eyebrow").textContent = `Estimated annual range · ZIP ${result.zip} (${result.county} County)`;
  const rangeText = `${fmtDollars(result.market.low)} – ${fmtDollars(result.market.high)}`;
  const headingEl = $("answer-heading");
  headingEl.textContent = "";
  headingEl.appendChild(document.createTextNode(rangeText + " "));
  const perYr = document.createElement("span");
  perYr.className = "per-yr";
  perYr.textContent = "/ year";
  headingEl.appendChild(perYr);

  $("answer-sub").textContent = `Rough estimate across ${result.market.comparableBrandCount} brands open to everyone, using policies with wind & hail coverage. Prices are rounded.`;

  const relBadge = $("overall-reliability-badge");
  relBadge.className = relBadgeClass(result.market.overallReliability);
  relBadge.textContent = `${result.market.overallReliability} reliability`;
  $("overall-reliability-note").textContent = `In testing, the typical difference was ~${result.market.holdoutMedianErrPct}%. This measures how closely the estimates match the state's own sample prices on held-out ZIP codes (ZIP codes saved for testing and not used to build the estimates), not real quotes.`;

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
  }

  // Coastal & Fallback banners
  $("coastal-banner").hidden = !result.isCoastal;
  const fbBanner = $("fallback-banner");
  if (result.locationBasis === "county-fallback") {
    fbBanner.hidden = false;
    $("fallback-zip").textContent = result.zip;
    $("fallback-county").textContent = result.county;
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
    rk.textContent = `#${p.rank} estimate`;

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

  // Tab counts (consistent everywhere — Finding #10)
  $("count-open").textContent = String(result.openBrands.length);
  $("count-restricted").textContent = String(result.restrictedBrands.length);
  $("results-sub").textContent = `Showing ${result.openBrands.length} brands open to everyone in ZIP ${result.zip}, sorted low to high by rounded rough estimate.`;

  // Open brands list (top 8 by default to keep mobile height compact, with 1-tap Show all button)
  const openList = $("open-brand-list");
  openList.textContent = "";
  const INITIAL_LIMIT = 8;
  const visibleOpen = state.showAllOpen ? result.openBrands : result.openBrands.slice(0, INITIAL_LIMIT);
  for (const row of visibleOpen) {
    openList.appendChild(makeBrandRow(row, false));
  }
  if (!state.showAllOpen && result.openBrands.length > INITIAL_LIMIT) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.id = "btn-show-all-brands";
    moreBtn.className = "btn-subtle";
    moreBtn.textContent = `Show all ${result.openBrands.length} brands (${result.openBrands.length - INITIAL_LIMIT} more)`;
    moreBtn.addEventListener("click", () => {
      state.showAllOpen = true;
      render();
    });
    openList.appendChild(moreBtn);
  }

  // Restricted brands list
  const restList = $("restricted-brand-list");
  restList.textContent = "";
  for (const row of result.restrictedBrands) {
    restList.appendChild(makeBrandRow(row, false));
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
  $("sticky-range").textContent = `${fmtDollars(result.market.low)}–${fmtDollars(result.market.high)}/year`;
  if (result.billComparison) {
    $("sticky-status").textContent = result.billComparison.status === "high"
      ? `Your ${fmtDollars(result.billComparison.currentBill)} bill looks high`
      : result.billComparison.status === "low"
        ? `Your ${fmtDollars(result.billComparison.currentBill)} bill looks low`
        : `Your ${fmtDollars(result.billComparison.currentBill)} bill is in range`;
  } else {
    $("sticky-status").textContent = `ZIP ${result.zip} · ${result.market.comparableBrandCount} brands`;
  }

  renderAdvancedLab(result);
}

// =========================================================================
// PICKERS, FIRST-TAP HELP, STICKY BAR, AND EVENT WIRING
// =========================================================================

function setupHelpExplainers() {
  // Pure click/tap toggle — opens on first tap on mobile and first click on desktop (Finding #8)
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".help-btn");
    if (btn) {
      const targetId = btn.getAttribute("aria-controls");
      const pop = targetId ? $(targetId) : null;
      if (!pop) return;
      const opening = btn.getAttribute("aria-expanded") !== "true";
      // Close other open explainers first
      document.querySelectorAll('.help-btn[aria-expanded="true"]').forEach((other) => {
        if (other !== btn) {
          other.setAttribute("aria-expanded", "false");
          const oid = other.getAttribute("aria-controls");
          if (oid && $(oid)) $(oid).hidden = true;
        }
      });
      btn.setAttribute("aria-expanded", String(opening));
      pop.hidden = !opening;
      return;
    }
    // Click outside closes any open explainer
    if (!e.target.closest(".help-pop")) {
      document.querySelectorAll('.help-btn[aria-expanded="true"]').forEach((openBtn) => {
        openBtn.setAttribute("aria-expanded", "false");
        const oid = openBtn.getAttribute("aria-controls");
        if (oid && $(oid)) $(oid).hidden = true;
      });
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll('.help-btn[aria-expanded="true"]').forEach((openBtn) => {
        openBtn.setAttribute("aria-expanded", "false");
        const oid = openBtn.getAttribute("aria-controls");
        if (oid && $(oid)) $(oid).hidden = true;
      });
      $("zip-dropdown").hidden = true;
      $("county-dropdown").hidden = true;
    }
  });
}

function setupStickyMobileBar() {
  const bar = $("sticky-mobile-bar");
  const answer = $("answer-section");
  if (!bar || !answer) return;

  let answerOutOfView = false;
  let inputFocused = false;

  function updateBarVisibility() {
    const isMobile = window.innerWidth <= 768;
    const rect = answer.getBoundingClientRect();
    const pastAnswer = rect.bottom < 20;
    const ae = document.activeElement;
    const isFocused = inputFocused || Boolean(ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName));
    bar.hidden = !(isMobile && (answerOutOfView || pastAnswer) && !isFocused);
  }
  window.addEventListener("scroll", updateBarVisibility, { passive: true });

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          answerOutOfView = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        }
        updateBarVisibility();
      },
      { threshold: 0.05 }
    );
    observer.observe(answer);
  }

  // Never cover inputs or the virtual keyboard
  document.addEventListener("focusin", (e) => {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) {
      inputFocused = true;
      updateBarVisibility();
    }
  });
  document.addEventListener("focusout", () => {
    setTimeout(() => {
      const ae = document.activeElement;
      inputFocused = Boolean(ae && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName));
      updateBarVisibility();
    }, 60);
  });
  window.addEventListener("resize", updateBarVisibility);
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
  // View toggle
  $("btn-view-simple")?.addEventListener("click", () => setViewMode("simple"));
  $("btn-view-advanced")?.addEventListener("click", () => setViewMode("advanced"));
  setViewMode(getViewMode());

  // ZIP input
  const zipInput = $("input-zip");
  zipInput.addEventListener("input", () => {
    const clean = zipInput.value.replace(/[^0-9]/g, "").slice(0, 5);
    zipInput.value = clean;
    renderZipDropdown(clean);
    if (clean.length === 5) {
      state.zip = clean;
      if (zipDataset?.zips?.[clean]) {
        state.county = zipDataset.zips[clean].c;
        $("input-county").value = state.county;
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
    state.currentBill = parseNum(billInput.value);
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

  // Per-section More home details toggle
  const moreBtn = $("btn-more-home");
  moreBtn.addEventListener("click", () => {
    const panel = $("more-home-panel");
    const open = panel.hidden;
    panel.hidden = !open;
    moreBtn.setAttribute("aria-expanded", String(open));
    moreBtn.textContent = open ? "Fewer home details ▴" : "More home details ▾";
  });

  // More options fields
  $("input-year-built").addEventListener("input", (e) => {
    const y = Number(e.target.value);
    if (y >= 1900 && y <= 2026) { state.yearBuilt = y; render(); }
  });
  $("select-claims").addEventListener("change", (e) => {
    state.claimsFree = e.target.value === "free";
    render();
  });
  $("select-aop").addEventListener("change", (e) => { state.aopDed = e.target.value; render(); });
  $("select-wh").addEventListener("change", (e) => { state.whDed = e.target.value; render(); });
  $("input-roof-age").addEventListener("input", (e) => {
    const r = Number(e.target.value);
    if (r >= 0 && r <= 40) { state.roofAge = r; render(); }
  });
  $("select-impact").addEventListener("change", (e) => { state.impactClass = Number(e.target.value); render(); });
  $("chk-bundle").addEventListener("change", (e) => { state.discounts.autoHomeBasic = e.target.checked; render(); });
  $("chk-loyalty").addEventListener("change", (e) => { state.discounts.loyalty60Mo = e.target.checked; render(); });
  $("chk-smart").addEventListener("change", (e) => { state.discounts.connectedHome = e.target.checked; render(); });

  // Open vs Restricted eligibility tabs (Finding #6)
  function switchTab(tab) {
    state.activeTab = tab;
    $("tab-open").setAttribute("aria-selected", String(tab === "open"));
    $("tab-restricted").setAttribute("aria-selected", String(tab === "restricted"));
    $("panel-open").hidden = tab !== "open";
    $("panel-restricted").hidden = tab !== "restricted";
  }
  $("tab-open").addEventListener("click", () => switchTab("open"));
  $("tab-restricted").addEventListener("click", () => switchTab("restricted"));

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
    render();
  });
}

async function init() {
  setupHelpExplainers();
  setupStickyMobileBar();
  wireControls();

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

  render();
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
