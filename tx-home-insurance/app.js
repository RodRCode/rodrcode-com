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
  setValidationDataset,
  resolveCountyFromZip,
  getDefaultZipForCounty,
  setCreditRatiosFromSample,
  compareAcrossCarriers,
  findBestDeals,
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
  shared04Promise: null,
  plugins: new Map(),
  loadingPlugins: new Map(),
  carrierLoadSeq: 0,
  allLoaded: false,
  selectedCarrierId: "model-01",
  calibration: null,
  lowestManualOverride: false,
};

function $(id) {
  return document.getElementById(id);
}

const NUM_FMT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function fmtMoney(n) {
  if (!Number.isFinite(n)) return "—";
  const rounded = Math.round(n);
  if (rounded < 0) return "−$" + NUM_FMT.format(Math.abs(rounded));
  return "$" + NUM_FMT.format(rounded);
}

function fmtSignedMoney(n) {
  if (!Number.isFinite(n)) return "—";
  const rounded = Math.round(n);
  if (rounded < 0) return "−$" + NUM_FMT.format(Math.abs(rounded));
  if (rounded > 0) return "+$" + NUM_FMT.format(rounded);
  return "$0";
}

/* Money inputs are text fields so they can show thousands separators while typing. */
function parseMoney(el) {
  const trimmed = String(el?.value ?? "").trim();
  if (trimmed === "") return NaN;
  const isNeg = /^-|$-/.test(trimmed);
  const cleaned = trimmed.replace(/[^0-9.]/g, "");
  if (cleaned === "" || (cleaned.match(/\./g) || []).length > 1) return NaN;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return NaN;
  return isNeg ? -n : n;
}

function formatMoneyField(el) {
  if (!el) return;
  const raw = String(el.value ?? "");
  const trimmed = raw.trim();
  const isNeg = /^-|$-/.test(trimmed);
  // If pasted with decimals (e.g. "$350,000.00" or "$4,250.75"), round instead of concatenating cents onto dollars.
  const dotIdx = raw.indexOf(".");
  let numVal;
  if (dotIdx !== -1) {
    const cleaned = raw.replace(/[^0-9.]/g, "");
    const parts = cleaned.split(".");
    const parsed = Number(parts[0] + (parts[1] !== undefined ? "." + parts[1] : ""));
    if (!Number.isFinite(parsed) || (parts[0] === "" && !parts[1])) {
      el.value = isNeg ? "-" : "";
      return;
    }
    numVal = Math.round(parsed);
  } else {
    const digits = raw.replace(/[^0-9]/g, "");
    if (digits === "") {
      el.value = isNeg ? "-" : "";
      return;
    }
    numVal = Number(digits);
  }
  if (!Number.isFinite(numVal)) return;
  const formatted = (isNeg ? "-" : "") + NUM_FMT.format(numVal);
  if (formatted === el.value) return;
  const caret = el.selectionStart ?? el.value.length;
  const digitsBefore = raw.slice(0, dotIdx !== -1 ? Math.min(caret, dotIdx) : caret).replace(/[^0-9]/g, "").length;
  el.value = formatted;
  let pos = isNeg ? 1 : 0, seen = 0;
  while (pos < formatted.length && seen < digitsBefore) {
    if (/[0-9]/.test(formatted[pos])) seen++;
    pos++;
  }
  try { el.setSelectionRange(pos, pos); } catch {}
}

function setMoneyValue(el, n) {
  if (!el) return;
  el.value = Number.isFinite(Number(n)) && String(n) !== "" ? NUM_FMT.format(Math.round(Number(n))) : "";
}

const INFO_TEXT = {
  insurer: "Pick any of the 28 Texas insurers to inspect its detailed estimate, deductible choices, and price breakdown.",
  dwelling: "Dwelling coverage pays to repair or rebuild the house itself. Enter what it would cost to rebuild, not the sale price. Insurance paperwork often calls this Coverage A.",
  roof: "An impact-resistant roof is built to stand up to hail. Insurers often give a discount for one. Pick the level that matches your roof, or leave it as standard if you're not sure.",
  deductible: "A deductible is what you pay yourself on a claim before insurance pays the rest. This one applies to most claims, such as fire, theft, or water damage. A higher deductible usually lowers your price.",
  deductible2: "The most you are willing to pay yourself on a claim for fire, theft, water, and similar damage. Options with a higher deductible are left out.",
  windhail: "The amount you pay yourself when wind or hail damages your home. In Texas it is often a percentage of your dwelling coverage: 1% of $350,000 is $3,500.",
  windhail2: "The amount you pay yourself when wind or hail damages your home. In Texas it is often a percentage of your dwelling coverage: 1% of $350,000 is $3,500.",
  credit: "Many Texas insurers use credit-based insurance scores when setting prices. Choose Average if your credit is fair or you're not sure.",
  belongings: "Pays for furniture, clothes, electronics, and other belongings, usually as a percentage of your dwelling coverage.",
  liability: "Helps pay if you are responsible for someone getting hurt or for damage to their property, including legal costs.",
  medpay: "Pays small medical bills if a guest is hurt at your home, no matter who is at fault.",
  addons: "Optional extra coverage, such as water backup or foundation coverage. Adding coverage usually raises the price.",
  current: "Enter what you pay per year now. We adjust that insurer's estimate to match your real price, then show how changes would move it.",
  policytype: "The kind of homeowners policy. An unlabeled policy is a standard policy, which covers most risks. Only other policy types are labeled. Broader covers more. Broad and Basic cover fewer, listed risks. High-value home policies are for expensive homes. See the glossary at the bottom.",
  policytype2: "The kind of homeowners policy. An unlabeled policy is a standard policy, which covers most risks. Only other policy types are labeled. Broader covers more. Broad and Basic cover fewer, listed risks. High-value home policies are for expensive homes. See the glossary at the bottom.",
  reliability: "High means a detailed estimate matched to the premium you entered. Medium means a detailed estimate. Low means a rough estimate, shown as a range.",
  calibration: "Enter what you pay per year now. We adjust that insurer's estimate to match your real price, then show how changes would move it.",
  lowcov: "The smallest dwelling coverage amount to include in the lowest-price list. We never suggest less coverage than your home needs.",
  lowaop: "The highest deductible for everyday claims (fire, theft, water) to allow in the lowest-price list.",
  lowwh: "The highest wind and hail deductible to allow in the lowest-price list.",
};

function carrierSuffix(m) {
  const parts = [];
  const exception = policyException(m.formGroup);
  if (exception) parts.push(exception);
  if (m.isEstimated) parts.push("rough estimate");
  return parts.length ? " (" + parts.join(", ") + ")" : "";
}

function plainReliability(level) {
  if (level === "High") return "High";
  if (level === "Low") return "Low (rough)";
  return "Medium";
}

const PERIL_LABELS = {
  windHail: "Wind & hail",
  fireLightning: "Fire & lightning",
  waterWeather: "Water damage from weather",
  theftOther: "Theft & other damage",
  liability: "Liability",
  "Other Perils": "Other damage",
  Fire: "Fire",
  "Other Wind and Hail": "Wind & hail",
  Theft: "Theft",
  Water: "Water damage",
  Liability: "Liability",
  Hurricane: "Hurricane",
  "Severe Thunderstorm": "Severe thunderstorm",
  "Winter Storm": "Winter storm",
  Wildfire: "Wildfire",
  Wind: "Wind",
  Other: "Other damage",
  "Weather Secondary": "Other weather damage",
  "All Other Property": "Other property damage",
  "Hurricane / Named Storm": "Hurricane & named storms",
  Hail: "Hail",
  "Personal Liability": "Liability",
  "Water Secondary": "Other water damage",
  "Loss of Use / Other A": "Extra living costs & other",
  "Loss of Use / Other B": "Extra living costs & other",
  "Fixed Expense": "Policy fees",
  FireExclWildfire: "Fire (not wildfire)",
  WaterNonWeather: "Water damage (not weather)",
  Crime: "Theft & vandalism",
  OtherNonWeather: "Other damage (not weather)",
  OtherWeather: "Other weather damage",
  SectionII: "Liability & guest medical",
  Tornado: "Tornado",
  "Weather Water": "Water damage from weather",
  "Non-Weather Water": "Water damage (not weather)",
  "Water Backup": "Water backup",
};

function plainPerilLabel(key) {
  if (Object.hasOwn(PERIL_LABELS, key)) return PERIL_LABELS[key];
  return key.replace(/\s*\((?:HO|est\.)[^)]*\)/g, "").replace(/\s*\(est\.\)/g, "");
}

function plainEndorsementLabel(key) {
  let k = key.replace(/\s*\((?:HO-[^)]*|est\.)\)/g, "").trim();
  const map = {
    "Earthquake": "Earthquake",
    "Slab/Foundation": "Foundation / slab",
    "Foundation / Slab": "Foundation / slab",
    "Mold": "Mold / fungi",
    "Technology": "Equipment / tech",
    "Water Damage": "Water backup / seepage",
    "Extended Replacement Cost": "Extended replacement cost",
    "Personal Liability Upgrade": "Higher liability coverage",
    "Medical Payments": "Guest medical bills",
    "Water Backup": "Water backup",
    "Fungus / Mold": "Mold / fungi",
  };
  k = k.replace(/\s*\(\$[\d,]+\)/, "");
  return Object.hasOwn(map, k) ? map[k] : k;
}

function plainAssumption(text, county) {
  const t = String(text);
  if (/^County median relativity/.test(t)) return "Location: based on typical prices in " + county + " County.";
  if (/^County sample relativity/.test(t)) return "Location: based on typical prices in " + county + " County.";
  if (/^ZIP-level territory table/.test(t)) return "Location: based on this insurer's own price area for your ZIP code.";
  if (/^Default North Texas baseline/.test(t)) return "Location: based on typical North Texas prices.";
  if (/territory calibrated|county sample relativities/i.test(t)) return "Prices are adjusted for your county.";
  if (/protection class|PPC/i.test(t)) return "Assumes typical brick or masonry construction and average fire protection.";
  if (/rating curves fill factors/i.test(t)) return "Uses typical Texas pricing patterns where exact details aren't public.";
  if (/HO-3 benchmarks|market curves/i.test(t)) return "Some adjustments are estimated from typical Texas pricing.";
  if (/underwriting tier|underwriting group/i.test(t)) return "Assumes a typical customer profile unless you enter your current premium.";
  if (/Home Age rather than/.test(t)) return "For standard roofs, this insurer bases the price on the age of the home rather than the age of the roof. Impact-resistant roof discounts depend on roof age.";
  if (/Credit tier and underwriting tier/.test(t)) return "Credit and customer profile are estimated unless you enter your current premium.";
  return t;
}

function plainNote(text) {
  const t = String(text);
  let m;
  if ((m = t.match(/^AOP deductible: (.+)$/))) return "Deductible for most claims: " + plainDeductible(m[1]);
  if ((m = t.match(/^Wind\/Hail deductible: (.+)$/))) return "Wind & hail deductible: " + plainDeductible(m[1]);
  if ((m = t.match(/^Personal property: (\d+)%$/))) return "Personal belongings coverage: " + m[1] + "% of dwelling coverage";
  if ((m = t.match(/^Liability: \$(\d+)k$/))) return "Liability: " + fmtMoney(Number(m[1]) * 1000);
  if (/Rough market estimate calibrated/.test(t)) return "Rough estimate based on public Texas sample prices. Treat it as a range, not a quote.";
  if (/estimated approximation/.test(t)) return "This insurer's price is a rough estimate based on public Texas sample prices.";
  if (/street-level territory/.test(t)) return "Actual quotes vary by neighborhood, credit, and whether the insurer will cover your home.";
  if (/exceeds published table breakpoints/.test(t)) return "This coverage amount is higher than this insurer's usual price tables, so the estimate is extended from them and less reliable.";
  if (/ZIP-to-territory|ZIP-level territory/.test(t)) return "Uses this insurer's own price areas for Texas ZIP codes.";
  if (/rating structure|rating model|perils/i.test(t)) return "Uses this insurer's detailed Texas pricing.";
  if (/may require calling/.test(t)) return t.replace("Wind/Hail", "Wind & hail").replace("the carrier", "the insurer");
  if (/HW-2143/.test(t)) return "Discounts for newer homes are unusually large (50% or more for homes under 10 years old), which matches public Texas sample prices.";
  return t;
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
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function setFieldError(inputEl, errId, msg) {
  const errEl = $(errId);
  if (errEl) errEl.textContent = msg || "";
  if (inputEl) inputEl.setAttribute("aria-invalid", msg ? "true" : "false");
}

/* ---------- View Mode (Simple / Advanced) ---------- */
function setSectionOptions(btn, open) {
  const panel = $(btn.getAttribute("aria-controls"));
  if (!panel) return;
  btn.setAttribute("aria-expanded", String(open));
  panel.classList.toggle("is-open", open);
  panel.classList.toggle("is-closed", !open);
  if (open && panel.id === "options-coverage") state.rebuildIndependent = true;
}

function applyViewMode(view) {
  const normalized = view === "advanced" ? "advanced" : "simple";
  document.documentElement.setAttribute("data-view", normalized);
  const btnSimple = $("btn-view-simple");
  const btnAdv = $("btn-view-advanced");
  if (btnSimple) btnSimple.setAttribute("aria-pressed", String(normalized === "simple"));
  if (btnAdv) btnAdv.setAttribute("aria-pressed", String(normalized === "advanced"));
  for (const btn of document.querySelectorAll("[data-section] > .section-toggle")) {
    setSectionOptions(btn, normalized === "advanced");
  }
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, normalized);
  } catch {
    // Storage unavailable: stay on the default.
  }
}

function initViewToggle() {
  const current = document.documentElement.getAttribute("data-view") || "simple";
  applyViewMode(current);
  for (const btn of document.querySelectorAll("[data-set-view]")) {
    btn.addEventListener("click", () => applyViewMode(btn.getAttribute("data-set-view")));
  }
  for (const btn of document.querySelectorAll("[data-section] > .section-toggle")) {
    btn.addEventListener("click", () => setSectionOptions(btn, btn.getAttribute("aria-expanded") !== "true"));
  }
}

/* ---------- Lazy Data Loader ---------- */
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Failed to load " + url + " (" + res.status + ")");
  return res.json();
}

async function ensureShared04Tables(fileName) {
  if (state.shared04Tables) return state.shared04Tables;
  if (!state.shared04Promise) {
    state.shared04Promise = fetchJson("./data/" + fileName)
      .then((tables) => {
        state.shared04Tables = tables;
        return tables;
      })
      .finally(() => {
        state.shared04Promise = null;
      });
  }
  return state.shared04Promise;
}

async function ensurePluginLoaded(modelId) {
  if (state.plugins.has(modelId)) return state.plugins.get(modelId);
  if (state.loadingPlugins.has(modelId)) return state.loadingPlugins.get(modelId);
  const meta = state.manifest?.models.find((m) => m.id === modelId);
  if (!meta) return null;

  const loadPromise = (async () => {
    const shared = meta.sharedTablesFile ? await ensureShared04Tables(meta.sharedTablesFile) : undefined;
    const data = await fetchJson("./data/" + meta.dataFile);
    const creator = Object.hasOwn(DETAILED_CREATORS, modelId) ? DETAILED_CREATORS[modelId] : null;
    const plugin = creator ? creator(data, shared) : createEstimatedCarrierPlugin(data);
    state.plugins.set(modelId, plugin);
    return plugin;
  })().finally(() => {
    state.loadingPlugins.delete(modelId);
  });

  state.loadingPlugins.set(modelId, loadPromise);
  return loadPromise;
}

async function loadRemainingPluginsInBackground() {
  if (!state.manifest) return;
  const pill = $("compare-loading-pill");
  const models = state.manifest.models;
  const missing = models.filter((m) => !state.plugins.has(m.id));
  if (missing.length === 0) {
    state.allLoaded = true;
    if (pill) pill.textContent = models.length + " insurers ready";
    renderComparisonAndLowest();
    return;
  }
  if (pill) pill.textContent = "Loading " + missing.length + " insurers...";

  let failed = 0;
  // Batch in groups of 6; tolerate individual fetch failures without stalling the rest.
  for (let i = 0; i < missing.length; i += 6) {
    const batch = missing.slice(i, i + 6);
    const settled = await Promise.allSettled(batch.map((m) => ensurePluginLoaded(m.id)));
    for (const r of settled) {
      if (r.status === "rejected") failed++;
    }
  }

  state.allLoaded = failed === 0;
  if (state.helpInsure) {
    setCreditRatiosFromSample(state.helpInsure, Array.from(state.plugins.values()));
  }
  if (pill) {
    pill.textContent = failed > 0
      ? state.plugins.size + " of " + models.length + " insurers ready"
      : state.plugins.size + " insurers ready";
  }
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
        setFieldError(zipEl, "err-zip", "ZIP " + zipRaw + " isn't a Texas ZIP code. Enter a 5-digit Texas ZIP.");
        valid = false;
      } else {
        setFieldError(zipEl, "err-zip", "");
        zip = zipRaw;
      }
    }
  } else {
    setFieldError(zipEl, "err-zip", "");
  }

  // Dwelling Coverage A ($50,000 - $5,000,000)
  const covNum = parseMoney(covEl);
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
  const isAdvanced = document.documentElement.getAttribute("data-view") === "advanced" || state.rebuildIndependent === true;
  let rebuildCost = coverageA;
  if (isAdvanced && rebuildEl) {
    const rbNum = parseMoney(rebuildEl);
    if (!Number.isFinite(rbNum) || rbNum < 50000 || rbNum > 5000000) {
      setFieldError(rebuildEl, "err-rebuild", "Enter rebuild cost between $50,000 and $5,000,000.");
      rebuildCost = coverageA;
      valid = false;
    } else {
      setFieldError(rebuildEl, "err-rebuild", "");
      rebuildCost = Math.round(rbNum);
    }
  } else if (rebuildEl) {
    setMoneyValue(rebuildEl, coverageA);
    setFieldError(rebuildEl, "err-rebuild", "");
  }

  // Year Built (1900 - 2026)
  const yrNum = (yearEl?.value ?? "").trim() === "" ? NaN : Number(yearEl?.value);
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
  const rfNum = (roofEl?.value ?? "").trim() === "" ? NaN : Number(roofEl?.value);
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

  if (minCovEl) setMoneyValue(minCovEl, input.coverageA);
  if (maxAopEl) setMoneyValue(maxAopEl, parseDeductibleRatio(input.aopDed, input.coverageA).dollars);
  if (maxWhEl) setMoneyValue(maxWhEl, parseDeductibleRatio(input.whDed, input.coverageA).dollars);
  if (minLiabEl) minLiabEl.value = String(input.liability);
  if (floorPill) floorPill.textContent = "Lowest dwelling coverage shown: " + fmtMoney(floor);
  if (statusEl) statusEl.textContent = "Synced automatically with your home inputs above.";
}

function plainDeductible(ded) {
  const s = String(ded ?? "").trim();
  if (s.endsWith("%")) return s + " of dwelling coverage";
  const n = Number(s.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? fmtMoney(n) : s;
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
    locPill.textContent = est.location.county + " County · ZIP " + est.location.zip;
  }

  const subEl = $("result-subtitle");
  if (subEl) {
    subEl.textContent =
      plugin.name +
      " · " +
      (est.location ? est.location.county + " County (ZIP " + est.location.zip + ")" : "Texas") +
      " · " +
      fmtMoney(input.coverageA) +
      " dwelling coverage";
  }

  const badgesEl = $("result-badges");
  if (badgesEl) {
    const confClass =
      est.confidence === "High" ? "pill-high" : est.confidence === "Medium" ? "pill-medium" : "pill-low";
    const modelTypeLabel = plugin.isEstimated ? "Rough estimate" : "Detailed estimate";
    badgesEl.innerHTML =
      policyExceptionPill(est.formGroup || "HO-3") +
      '<span class="pill ' +
      confClass +
      '">How reliable: ' +
      escapeHtml(plainReliability(est.confidence || "Medium")) +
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
        "This coverage amount is higher than this insurer's usual price tables, so the estimate is extended from them and less reliable.";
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
    if (headlineLabel) headlineLabel.textContent = "Estimated Yearly Price Range (Rough Estimate)";
    if (headlineVal) headlineVal.textContent = est.range ? fmtMoney(est.range.low) + " – " + fmtMoney(est.range.high) : fmtMoney(est.total);
    if (monthlyEl) monthlyEl.textContent = "Midpoint ~" + fmtMoney(est.total / 12) + "/mo (" + fmtMoney(est.total) + "/yr)";
    if (rangeLineEl) rangeLineEl.textContent = "Shown as a range because this insurer uses public sample rates rather than full rate tables.";
  } else {
    if (headlineLabel) headlineLabel.textContent = activeCal ? "Estimated Yearly Price (Based on Your Current Premium)" : "Estimated Yearly Price";
    if (headlineVal) headlineVal.textContent = fmtMoney(est.total) + "/yr";
    if (monthlyEl) monthlyEl.textContent = "~" + fmtMoney(est.total / 12) + " / month";
    if (rangeLineEl) {
      if (activeCal && est.deltaVsBaseline !== undefined) {
        const sign = est.deltaVsBaseline >= 0 ? "+" : "";
        rangeLineEl.textContent =
          "Change vs. your current premium (" +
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
      ? est.location.county + " County (ZIP " + est.location.zip + ")"
      : "Denton";
  }
  if ($("stat-form")) {
    const exception = policyException(est.formGroup || "HO-3");
    $("stat-form").textContent = exception;
    $("stat-form").closest(".stat-item")?.classList.toggle("hidden", !exception);
  }
  if ($("stat-confidence")) $("stat-confidence").textContent = plainReliability(est.confidence || "Medium");
  if ($("stat-calibration")) {
    $("stat-calibration").textContent = activeCal
      ? "Based on your " + fmtMoney(activeCal.currentAnnualPremium) + " premium"
      : "Not entered";
  }
  if ($("cal-status")) {
    if (activeCal) {
      $("cal-status").textContent =
        "Now using your " + fmtMoney(activeCal.currentAnnualPremium) + " yearly premium for " + plugin.name + ".";
    } else if (state.calibration) {
      const calPlugin = state.plugins.get(state.calibration.carrierId);
      $("cal-status").textContent =
        "Your " + fmtMoney(state.calibration.cal.currentAnnualPremium) + " premium is saved for " + (calPlugin?.name || "another insurer") + ", not " + plugin.name + ".";
    } else {
      $("cal-status").textContent = "";
    }
  }

  // Wind/Hail sensitivity grid
  const whGrid = $("wh-sensitivity-grid");
  if (whGrid) {
    whGrid.innerHTML = whCurve
      .map((pt) => {
        const isActive = pt.deductible === input.whDed;
        const deltaTxt = isActive ? "Your choice" : fmtSignedMoney(pt.deltaVsCurrent) + "/yr";
        const dedLabel = plainDeductible(pt.deductible);
        return (
          '<button type="button" class="wh-cell' +
          (isActive ? " is-active" : "") +
          '" data-wh-choice="' +
          escapeHtml(pt.deductible) +
          '" aria-pressed="' +
          (isActive ? "true" : "false") +
          '" aria-label="Wind and hail deductible ' +
          escapeHtml(dedLabel) +
          ", estimated " +
          escapeHtml(fmtMoney(pt.total)) +
          ' per year' +
          (isActive ? ", currently selected" : "") +
          '">' +
          '<span class="wh-ded">' +
          escapeHtml(dedLabel) +
          "</span>" +
          '<span class="wh-price">' +
          fmtMoney(pt.total) +
          "</span>" +
          '<span class="wh-delta">' +
          escapeHtml(deltaTxt) +
          "</span>" +
          "</button>"
        );
      })
      .join("");
  }

  // Peril breakdown (Advanced)
  const perilEl = $("peril-breakdown");
  if (perilEl) {
    const merged = new Map();
    const addEntry = (label, amount) => {
      if (Math.abs(amount) < 0.5) return;
      merged.set(label, (merged.get(label) ?? 0) + amount);
    };
    for (const [k, v] of Object.entries(est.perils)) addEntry(plainPerilLabel(k), v);
    const entries = Array.from(merged.entries()).sort((a, b) => b[1] - a[1]);
    if (est.expenseFee > 0) entries.push(["Policy fees", est.expenseFee]);
    for (const [k, v] of Object.entries(est.endorsements)) {
      if (Math.abs(v) >= 0.5) entries.push([plainEndorsementLabel(k), v]);
    }
    if (est.surcharges.total > 0) entries.push(["State fees", est.surcharges.total]);
    perilEl.innerHTML = entries
      .map(([k, v]) => '<div class="peril-row"><span>' + escapeHtml(plainPerilLabel(k)) + "</span><strong>" + fmtMoney(v) + "</strong></div>")
      .join("");
  }

  const assumedEl = $("assumptions-list");
  if (assumedEl) {
    assumedEl.innerHTML = est.assumedVariables.map((a) => "<li>" + escapeHtml(plainAssumption(a, est.location?.county || input.county || "Denton")) + "</li>").join("");
  }
  const notesEl = $("notes-list");
  if (notesEl) {
    notesEl.innerHTML = est.notes.map((n) => "<li>" + escapeHtml(plainNote(n)) + "</li>").join("");
  }
}

/* ---------- Render Market Comparison (Mobile Cards + Desktop Table, Confidence Split) ---------- */
function policyException(group) {
  switch (group) {
    case "HO-5": return "Broader policy";
    case "HO-B": return "Broad policy";
    case "HO-A": return "Basic policy";
    case "HO-C":
    case "HV-3": return "High-value home policy";
    default: return "";
  }
}

function policyExceptionPill(group) {
  const label = policyException(group);
  return label ? '<span class="pill pill-form">' + escapeHtml(label) + "</span>" : "";
}

function allSame(list, get) {
  return list.length > 1 && list.every((item) => get(item) === get(list[0]));
}

function confidenceClass(level) {
  if (level === "High") return "pill-high";
  if (level === "Low") return "pill-low";
  return "pill-medium";
}

function renderGroupRows(containerEl, rows, isEstimatedGroup) {
  if (!containerEl) return;
  if (rows.length === 0) {
    containerEl.innerHTML = '<p class="field-help">No insurers in this group match your current filters.</p>';
    return;
  }

  const locOf = () => "";
  const confOf = (r) => plainReliability(r.confidence);
  const showPolicy = rows.some((r) => policyException(r.formGroup));
  const showLocation = false;
  const showConfidence = !allSame(rows, confOf);
  const shared = [];
  if (!showConfidence) shared.push("How reliable: " + confOf(rows[0]));
  const sharedHtml = shared.length ? '<p class="group-shared">For all insurers in this list: ' + escapeHtml(shared.join(" · ")) + "</p>" : "";

  const cardsHtml =
    '<div class="carrier-cards">' +
    rows
      .map((r) => {
        const priceMain = isEstimatedGroup ? fmtRange(r.range) : fmtMoney(r.estimatedAnnual) + "/yr";
        const priceSub = isEstimatedGroup
          ? "Midpoint ~" + fmtMoney(r.estimatedAnnual) + "/yr"
          : "Range " + fmtRange(r.range);
        const meta =
          policyExceptionPill(r.formGroup) +
          (r.windExcluded ? '<span class="pill pill-wind">Wind/hail may be separate (TWIA)</span>' : "") +
          (showConfidence ? '<span class="pill ' + confidenceClass(r.confidence) + '">' + escapeHtml(confOf(r)) + "</span>" : "") +
          (r.amBest ? '<span class="pill pill-neutral">Financial strength ' + escapeHtml(r.amBest) + "</span>" : "");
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
          (meta ? '<div class="cc-meta">' + meta + "</div>" : "") +
          (r.eligibilityNote ? '<p class="cc-note">' + escapeHtml(r.eligibilityNote) + "</p>" : "") +
          "</article>"
        );
      })
      .join("") +
    "</div>";

  const tableHtml =
    '<div class="desktop-table-wrap"><table class="est-table"><thead><tr>' +
    "<th>Insurer</th>" +
    (showPolicy ? "<th>Policy type</th>" : "") +
    (showLocation ? "<th>Location pricing</th>" : "") +
    (showConfidence ? "<th>How reliable</th>" : "") +
    (isEstimatedGroup ? '<th class="num">Estimated yearly range</th>' : '<th class="num">Estimated yearly price</th><th class="num">Range</th>') +
    "<th>Financial strength</th>" +
    "</tr></thead><tbody>" +
    rows
      .map((r) => {
        return (
          '<tr class="' +
          (r.isSelected ? "is-selected" : "") +
          '">' +
          "<td><strong>" +
          escapeHtml(r.insurer) +
          "</strong>" +
          (r.isSelected ? ' <span class="pill pill-form">Selected</span>' : "") +
          (r.windExcluded ? ' <span class="pill pill-wind">Wind/hail may be separate (TWIA)</span>' : "") +
          (r.eligibilityNote ? '<div class="field-help">' + escapeHtml(r.eligibilityNote) + "</div>" : "") +
          "</td>" +
          (showPolicy ? "<td>" + policyExceptionPill(r.formGroup) + "</td>" : "") +
          (showLocation ? "<td>" + escapeHtml(locOf(r)) + "</td>" : "") +
          (showConfidence ? '<td><span class="pill ' + confidenceClass(r.confidence) + '">' + escapeHtml(confOf(r)) + "</span></td>" : "") +
          (isEstimatedGroup
            ? '<td class="num"><strong>' + escapeHtml(fmtRange(r.range)) + "</strong></td>"
            : "<td class=\"num\"><strong>" + fmtMoney(r.estimatedAnnual) + '</strong></td><td class="num">' + escapeHtml(fmtRange(r.range)) + "</td>") +
          "<td>" +
          escapeHtml(r.amBest || "—") +
          "</td>" +
          "</tr>"
        );
      })
      .join("") +
    "</tbody></table></div>";

  containerEl.innerHTML = sharedHtml + cardsHtml + tableHtml;
}

function renderMarketRangeAndDrivers(comp, input, anchor, activeCal) {
  const mr = comp.marketRange;
  const headEl = $("market-range-heading");
  const subEl = $("market-range-sub");
  const pillEl = $("market-validated-pill");
  if (mr && headEl) {
    headEl.textContent =
      "Homes like yours in " + mr.county + " County typically pay " +
      fmtMoney(mr.low) + "–" + fmtMoney(mr.high) + " a year";
  }
  if (mr && subEl) {
    const windNote = mr.twia === true && mr.hasWindExcluded ? " (typical wind-included coastal rates)" : "";
    subEl.textContent =
      "Based on " + mr.validatedCount + " Texas insurers matched to state sample prices for similar policies" + windNote +
      " · middle estimate " + fmtMoney(mr.median) + "/yr.";
  }
  if (mr && pillEl) {
    pillEl.textContent = mr.totalValidated + " sample-matched";
  }

  const twiaEl = $("twia-banner");
  const twiaTitle = $("twia-banner-title");
  const twiaBody = $("twia-banner-body");
  if (twiaEl && twiaTitle && twiaBody) {
    if (comp.twia === true) {
      twiaEl.classList.remove("hidden");
      twiaTitle.textContent = "Coastal windstorm coverage (" + comp.county + " County)";
      twiaBody.textContent =
        comp.county + " County is eligible for the Texas Windstorm Insurance Association (TWIA). " +
        "Our county baselines use the state's wind-included sample prices, though HelpInsure also publishes separate wind-excluded coastal rates for TWIA areas. A few insurers below have unusually low coastal sample prices and are labeled 'Wind/hail may be separate (TWIA).' Always confirm whether a quote includes windstorm coverage or requires a separate TWIA policy.";
    } else if (comp.twia === "partial") {
      twiaEl.classList.remove("hidden");
      twiaTitle.textContent = "Coastal windstorm note (east Harris County)";
      twiaBody.textContent =
        "Parts of Harris County east of Highway 146 are eligible for the Texas Windstorm Insurance Association (TWIA). If your home is east of Hwy 146, ask whether wind and hail coverage is included in the policy or bought separately through TWIA.";
    } else {
      twiaEl.classList.add("hidden");
    }
  }

  const driversEl = $("price-drivers-list");
  if (driversEl && anchor) {
    const baseEst = anchor.estimate(input, activeCal).total;
    const calcDelta = (patch) => anchor.estimate({ ...input, ...patch }, activeCal).total - baseEst;
    const items = [];

    const altWh = input.whDed === "1%" ? "2%" : input.whDed === "2%" ? "3%" : "1%";
    const whDelta = calcDelta({ whDed: altWh });
    if (Math.abs(whDelta) >= 15) {
      items.push({
        label: "Wind & hail deductible",
        delta: whDelta,
        detail: "Switching from " + plainDeductible(input.whDed) + " to " + plainDeductible(altWh),
      });
    }

    if (!activeCal) {
      const altCredit = input.creditProfile === "good" ? "average" : "good";
      const crDelta = calcDelta({ creditProfile: altCredit });
      if (Math.abs(crDelta) >= 15) {
        items.push({
          label: "Credit level",
          delta: crDelta,
          detail: altCredit === "average" ? "Good vs. average credit" : "Improving from average to good credit",
        });
      }
    }

    const altAop = input.aopDed === "$1,000" ? "$2,500" : input.aopDed === "1%" ? "2%" : "$1,000";
    const aopDelta = calcDelta({ aopDed: altAop });
    if (Math.abs(aopDelta) >= 15) {
      items.push({
        label: "Deductible for most claims",
        delta: aopDelta,
        detail: "Switching from " + plainDeductible(input.aopDed) + " to " + plainDeductible(altAop),
      });
    }

    const altImpact = input.impactClass === 4 ? 0 : 4;
    const irDelta = calcDelta({ impactClass: altImpact });
    if (Math.abs(irDelta) >= 15) {
      items.push({
        label: "Impact-resistant roof",
        delta: irDelta,
        detail: altImpact === 4 ? "Upgrading to highest impact resistance" : "Compared with a standard roof",
      });
    }

    const altRoof = Number(input.roofAge) >= 12 ? 3 : 18;
    const roofDelta = calcDelta({ roofAge: altRoof });
    if (Math.abs(roofDelta) >= 15) {
      items.push({
        label: "Roof age",
        delta: roofDelta,
        detail: altRoof < Number(input.roofAge) ? "A 3-year-old roof vs. yours" : "An 18-year-old roof vs. yours",
      });
    }

    items.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    driversEl.innerHTML = items.slice(0, 4).map((it) => {
      const cls = it.delta < 0 ? "is-lower" : "is-higher";
      return (
        '<div class="driver-item">' +
          '<span class="driver-label">' + escapeHtml(it.label) + "</span>" +
          '<span class="driver-effect ' + cls + '">' + escapeHtml(fmtSignedMoney(it.delta)) + "/yr</span>" +
          '<span class="driver-detail">' + escapeHtml(it.detail) + "</span>" +
        "</div>"
      );
    }).join("");
  }
}

function renderComparisonAndLowest(validatedInput) {
  let input = validatedInput;
  if (!input) {
    const res = readAndValidateInputs();
    if (!res.valid) return;
    input = res.input;
  }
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
      (comp.excludedByFormCount > 0 ? NUM_FMT.format(comp.excludedByFormCount) + " hidden because their policy type is different" : "all policy types included") +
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

  renderMarketRangeAndDrivers(comp, input, anchor, activeCal);
  renderGroupRows($("detailed-results"), detailed, false);
  renderGroupRows($("estimated-results"), estimated, true);

  const unvalRows = (comp.unvalidatedRows ?? []).filter(filterRow);
  const unvalGroup = $("unvalidated-group");
  if ($("unvalidated-count")) $("unvalidated-count").textContent = String(unvalRows.length);
  if (unvalGroup) {
    if (unvalRows.length === 0) {
      unvalGroup.classList.add("hidden");
    } else {
      unvalGroup.classList.remove("hidden");
      const unvalEl = $("unvalidated-results");
      if (unvalEl) {
        unvalEl.innerHTML = unvalRows.map((r) =>
          '<article class="carrier-card">' +
            '<div class="cc-top">' +
              '<div class="cc-name">' + escapeHtml(r.insurer) + "</div>" +
              '<div class="cc-price">' + escapeHtml(fmtRange(r.range)) + "</div>" +
            "</div>" +
            '<p class="cc-note">' + escapeHtml(r.validationReason || "No state sample price for this county") + "</p>" +
          "</article>"
        ).join("");
      }
    }
  }

  // Section 4: Lowest Estimated Prices for Coverage Like Yours
  const rawMinCov = parseMoney($("low-min-cov"));
  const rawMaxAop = parseMoney($("low-max-aop"));
  const rawMaxWh = parseMoney($("low-max-wh"));
  const rawMinLiab = Number($("low-min-liab")?.value);
  const minCovVal = Number.isFinite(rawMinCov) && rawMinCov > 0 ? rawMinCov : input.coverageA;
  const maxAopVal = Number.isFinite(rawMaxAop) && rawMaxAop > 0 ? rawMaxAop : parseDeductibleRatio(input.aopDed, input.coverageA).dollars;
  const maxWhVal = Number.isFinite(rawMaxWh) && rawMaxWh > 0 ? rawMaxWh : parseDeductibleRatio(input.whDed, input.coverageA).dollars;
  const minLiabVal = Number.isFinite(rawMinLiab) && rawMinLiab > 0 ? rawMinLiab : input.liability;

  const best = findBestDeals({
    currentInput: input,
    anchorPlugin: anchor,
    allPlugins,
    helpInsure: state.helpInsure,
    calibration: activeCal,
    constraints: {
      minCoverageA: minCovVal,
      maxAopDollars: maxAopVal,
      maxWhDollars: maxWhVal,
      minLiability: minLiabVal,
      includeMilitaryOnly: includeElig,
      formFilter,
      creditProfile: input.creditProfile,
      topN: 12,
    },
  });

  if ($("lowest-floor-pill")) {
    $("lowest-floor-pill").textContent = "Lowest dwelling coverage shown: " + fmtMoney(best.coverageFloorApplied);
  }

  const lowEl = $("lowest-results");
  if (lowEl) {
    const shownLow = [...best.detailedOptions.slice(0, 4), ...best.estimatedOptions.slice(0, 4)];
    const coverageOf = (o) => fmtMoney(o.recommendedInput.coverageA);
    const deductibleOf = (o) =>
      "Deductible for most claims " + plainDeductible(o.recommendedInput.aopDed) +
      " · Wind & hail " + plainDeductible(o.recommendedInput.whDed);
    const notesOf = (o) => o.tradeoffs.map(plainNote);
    const sharedCoverage = allSame(shownLow, coverageOf);
    const sharedDeductibles = allSame(shownLow, deductibleOf);
    const sharedNotes = shownLow.length > 1
      ? [...new Set(notesOf(shownLow[0]))].filter((n) => shownLow.every((o) => notesOf(o).includes(n)))
      : [];
    const sharedHtmlParts = [];
    if (sharedCoverage) sharedHtmlParts.push('<span class="pill pill-neutral">Dwelling coverage ' + coverageOf(shownLow[0]) + "</span>");
    if (sharedDeductibles) sharedHtmlParts.push('<span class="pill pill-neutral">' + escapeHtml(deductibleOf(shownLow[0])) + "</span>");
    for (const n of sharedNotes.filter((n) => n !== "Matches your current coverage limits and deductibles")) sharedHtmlParts.push('<span class="pill pill-neutral">' + escapeHtml(n) + "</span>");

    const renderCards = (list, title, isEst) => {
      if (list.length === 0) return "";
      const shown = list.slice(0, 4);
      const sharedConfidence = allSame(shown, (o) => plainReliability(o.confidence));
      const groupNotes = shown.length > 1
        ? [...new Set(notesOf(shown[0]))].filter((n) => !sharedNotes.includes(n) && shown.every((o) => notesOf(o).includes(n)))
        : [];
      const cards = shown
        .map((o) => {
          const headline = isEst ? fmtRange(o.range) : fmtMoney(o.estimatedAnnual) + "/yr";
          const meta =
            policyExceptionPill(o.formGroup) +
            (sharedConfidence ? "" :
              '<span class="pill ' + confidenceClass(o.confidence) + '">' + escapeHtml(plainReliability(o.confidence)) + "</span>") +
            (sharedCoverage ? "" : '<span class="pill pill-neutral">Dwelling coverage ' + coverageOf(o) + "</span>") +
            (sharedDeductibles ? "" : '<span class="pill pill-neutral">' + escapeHtml(deductibleOf(o)) + "</span>");
          const notes = notesOf(o).filter((n) => n !== "Matches your current coverage limits and deductibles" && !sharedNotes.includes(n) && !groupNotes.includes(n));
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
            (meta ? '<div class="cc-meta">' + meta + "</div>" : "") +
            (notes.length ? '<p class="cc-note">' + escapeHtml(notes.join(" · ")) + "</p>" : "") +
            "</article>"
          );
        })
        .join("");
      const visibleGroupNotes = groupNotes.filter((n) => n !== "Matches your current coverage limits and deductibles");
      return "<div>" + '<h3 class="sub-heading">' + escapeHtml(title) + "</h3>" +
        (visibleGroupNotes.length ? '<p class="group-shared">' + escapeHtml(visibleGroupNotes.join(" · ")) + " (all cards in this list)</p>" : "") +
        '<div class="lowest-grid">' + cards + "</div></div>";
    };

    const html =
      renderCards(best.detailedOptions, "Lowest detailed estimates", false) +
      renderCards(best.estimatedOptions, "Lowest rough estimates (less reliable)", true);

    lowEl.innerHTML = html
      ? (sharedHtmlParts.length ? '<div class="group-shared cc-meta group-shared-details"><span>Same for all below:</span>' + sharedHtmlParts.join("") + "</div>" : "") + html
      : '<div class="empty-state"><p>No insurers matched these choices. Try changing the deductibles or which policy types to compare.</p></div>';
  }

}

function setResultsStale(isStale) {
  const banner = $("stale-results-banner");
  if (banner) banner.classList.toggle("hidden", !isStale);
  for (const sec of document.querySelectorAll(".result-section")) {
    sec.classList.toggle("results-stale", isStale);
  }
}

function renderAll() {
  const { valid, input } = readAndValidateInputs();
  if (!valid) {
    setResultsStale(true);
    syncSearchableCombos();
    return;
  }
  setResultsStale(false);
  state.lastValidInput = input;
  syncLowestInputsFromMain(input, false);
  renderSelectedEstimate(input);
  renderComparisonAndLowest(input);
  syncSearchableCombos();
}

/* ---------- Populate Dropdowns ---------- */
function populateCounties() {
  const sel = $("input-county");
  if (!sel || !state.counties) return;
  const names = Object.keys(state.counties.counties).sort((a, b) => a.localeCompare(b));
  const defCounty = state.counties.baselineCounty || "Denton";
  sel.innerHTML = names
    .map((c) => '<option value="' + escapeHtml(c) + '"' + (c === defCounty ? " selected" : "") + ">" + escapeHtml(c) + " County</option>")
    .join("");
  if ($("input-zip")) {
    $("input-zip").value = getDefaultZipForCounty(defCounty, state.counties);
  }
}

function populateCarriers() {
  const sel = $("input-carrier");
  if (!sel || !state.manifest) return;
  const models = [...state.manifest.models].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));

  sel.innerHTML = models
    .map(
      (m) =>
        '<option value="' +
        escapeHtml(m.id) +
        '" data-name="' +
        escapeHtml(m.name) +
        '"' +
        (m.id === state.selectedCarrierId ? " selected" : "") +
        ">" +
        escapeHtml(m.name) +
        escapeHtml(carrierSuffix(m)) +
        "</option>"
    )
    .join("");
  sel.value = state.selectedCarrierId;
}

/* ---------- Event Listeners ---------- */
function wireEvents() {
  // Dwelling presets
  for (const btn of document.querySelectorAll("[data-cov-preset]")) {
    btn.addEventListener("click", () => {
      const val = btn.getAttribute("data-cov-preset");
      if ($("input-cov-a") && val) {
        setMoneyValue($("input-cov-a"), val);
        if ($("input-rebuild")) setMoneyValue($("input-rebuild"), val);
        renderAll();
      }
    });
  }

  // ZIP auto-selects county and syncs searchable county picker
  $("input-zip")?.addEventListener("input", () => {
    const z = ($("input-zip").value || "").trim();
    if (/^\d{5}$/.test(z)) {
      const c = resolveCountyFromZip(z, state.counties);
      if (c && $("input-county")) {
        $("input-county").value = c;
        syncSearchableCombos();
      }
    }
    renderAll();
  });

  // Selecting a county auto-fills that county's most populous ZIP code
  $("input-county")?.addEventListener("change", () => {
    const c = $("input-county").value;
    if ($("input-zip") && c) {
      $("input-zip").value = getDefaultZipForCounty(c, state.counties);
      setFieldError($("input-zip"), "err-zip", "");
    }
    renderAll();
  });

  // Carrier change (lazy load if needed, guarded against out-of-order resolves)
  $("input-carrier")?.addEventListener("change", async () => {
    const requestedId = $("input-carrier").value;
    state.selectedCarrierId = requestedId;
    const seq = ++state.carrierLoadSeq;
    try {
      await ensurePluginLoaded(requestedId);
    } catch (err) {
      console.error("Failed to load insurer model:", requestedId, err);
      if (seq === state.carrierLoadSeq && $("result-subtitle")) {
        $("result-subtitle").textContent = "Could not load data for that insurer. Please try again.";
      }
      return;
    }
    if (seq !== state.carrierLoadSeq || state.selectedCarrierId !== requestedId) return;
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
    const num = parseMoney(el);
    if (!Number.isFinite(num) || num < 300 || num > 100000) {
      setFieldError(el, "err-cal", "Enter your current yearly premium, between $300 and $100,000.");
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
        "Now using your " + fmtMoney(num) + " yearly premium for " + (plugin?.name || "the selected insurer") + ".";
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
  $("compare-form-filter")?.addEventListener("change", () => renderComparisonAndLowest());
  $("compare-search")?.addEventListener("input", () => renderComparisonAndLowest());
  $("compare-include-elig")?.addEventListener("change", () => renderComparisonAndLowest());
  $("btn-reset-compare-filters")?.addEventListener("click", () => {
    if ($("compare-search")) {
      $("compare-search").value = "";
      for (const c of searchableCombos) c.close();
    }
    if ($("compare-form-filter")) $("compare-form-filter").value = "all";
    if ($("compare-include-elig")) $("compare-include-elig").checked = true;
    renderComparisonAndLowest();
  });

  // Lowest-price controls
  for (const id of ["low-min-cov", "low-max-aop", "low-max-wh", "low-min-liab"]) {
    const handleCustom = () => {
      state.lowestManualOverride = true;
      if ($("low-sync-status")) $("low-sync-status").textContent = "Using your own choices here (click Sync with Above to follow your home details again).";
      renderComparisonAndLowest();
    };
    $(id)?.addEventListener("input", handleCustom);
    if (id === "low-min-liab") $(id)?.addEventListener("change", handleCustom);
  }

  $("btn-low-sync")?.addEventListener("click", () => {
    state.lowestManualOverride = false;
    const { input } = readAndValidateInputs();
    syncLowestInputsFromMain(input, true);
    renderComparisonAndLowest();
  });

  $("btn-low-typical")?.addEventListener("click", () => {
    state.lowestManualOverride = true;
    setMoneyValue($("low-min-cov"), 350000);
    setMoneyValue($("low-max-aop"), 3500);
    setMoneyValue($("low-max-wh"), 7000);
    if ($("low-min-liab")) $("low-min-liab").value = "300000";
    if ($("low-sync-status")) $("low-sync-status").textContent = "Set to a typical Texas home: $350,000 dwelling coverage, 1% deductible for most claims, 2% wind & hail deductible.";
    renderComparisonAndLowest();
  });


}

/* ---------- Money input formatting ---------- */
function wireMoneyInputs() {
  for (const el of document.querySelectorAll("input[data-money]")) {
    el.addEventListener("input", () => formatMoneyField(el));
    el.addEventListener("blur", () => formatMoneyField(el));
    formatMoneyField(el);
  }
}

/* ---------- Wind & hail deductible choices ---------- */
function chooseWindHailDeductible(ded) {
  const sel = $("input-wh-ded");
  if (!sel) return;
  if (![...sel.options].some((o) => o.value === ded)) {
    const opt = document.createElement("option");
    opt.value = ded;
    opt.textContent = plainDeductible(ded);
    sel.appendChild(opt);
  }
  sel.value = ded;
  renderAll();
  const again = document.querySelector('#wh-sensitivity-grid [data-wh-choice="' + CSS.escape(ded) + '"]');
  if (again) again.focus();
  const live = $("wh-live");
  if (live) live.textContent = "Wind & hail deductible set to " + plainDeductible(ded) + ".";
}

function wireWindHailChoices() {
  const grid = $("wh-sensitivity-grid");
  if (!grid) return;
  grid.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wh-choice]");
    if (btn) chooseWindHailDeductible(btn.getAttribute("data-wh-choice"));
  });
}

/* ---------- Explainers (? buttons) ---------- */
function closeAllInfo(except) {
  for (const btn of document.querySelectorAll(".info-btn")) {
    if (btn === except) continue;
    btn.setAttribute("aria-expanded", "false");
    const pop = $(btn.getAttribute("aria-controls"));
    if (pop) pop.hidden = true;
    btn.closest(".info-wrap")?.classList.remove("is-open");
  }
}

function setInfoOpen(btn, open) {
  const pop = $(btn.getAttribute("aria-controls"));
  if (!pop) return;
  if (open) closeAllInfo(btn);
  pop.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.closest(".info-wrap")?.classList.toggle("is-open", open);
}

function wireInfoButtons() {
  for (const btn of document.querySelectorAll(".info-btn")) {
    const pop = $(btn.getAttribute("aria-controls"));
    const key = btn.getAttribute("data-info");
    if (pop && key && Object.hasOwn(INFO_TEXT, key)) pop.textContent = INFO_TEXT[key];
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      setInfoOpen(btn, btn.getAttribute("aria-expanded") !== "true");
    });
    const wrap = btn.closest(".info-wrap");
    wrap?.addEventListener("mouseenter", () => setInfoOpen(btn, true));
    wrap?.addEventListener("mouseleave", () => {
      if (document.activeElement !== btn) setInfoOpen(btn, false);
    });
    btn.addEventListener("blur", () => setInfoOpen(btn, false));
  }
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".info-wrap")) closeAllInfo(null);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllInfo(null);
  });
}


/* ---------- Searchable insurer and county dropdowns ---------- */
const searchableCombos = [];

function syncSearchableCombos() {
  for (const c of searchableCombos) c.sync();
}

function createSearchableCombo(config) {
  const isFilter = Boolean(config.filter);
  const source = config.source;
  const label = document.querySelector('label[for="' + source.id + '"]');
  const wrap = document.createElement("div");
  wrap.className = "combo";
  source.parentNode.insertBefore(wrap, source);
  wrap.appendChild(source);

  let input;
  if (isFilter) {
    input = source;
    input.classList.add("combo-input");
    input.placeholder = config.placeholder;
  } else {
    source.classList.add("combo-native");
    source.hidden = true;
    source.tabIndex = -1;
    source.setAttribute("aria-hidden", "true");
    input = document.createElement("input");
    input.type = "text";
    input.id = source.id + "-search";
    input.className = "combo-input";
    input.placeholder = config.placeholder;
    wrap.appendChild(input);
    const desc = source.getAttribute("aria-describedby");
    if (desc) input.setAttribute("aria-describedby", desc);
  }
  input.setAttribute("role", "combobox");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("spellcheck", "false");
  input.setAttribute("enterkeyhint", "done");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false");

  const panel = document.createElement("div");
  panel.className = "combo-panel";
  panel.hidden = true;
  const list = document.createElement("ul");
  list.id = source.id + "-listbox";
  list.className = "combo-list";
  list.setAttribute("role", "listbox");
  const empty = document.createElement("p");
  empty.className = "combo-empty";
  empty.textContent = "No matches. Try a different " + config.noun + " name.";
  empty.hidden = true;
  const status = document.createElement("span");
  status.className = "sr-only";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  panel.append(list, empty);
  wrap.append(panel, status);
  input.setAttribute("aria-controls", list.id);

  if (label) {
    if (!label.id) label.id = source.id + "-label";
    label.htmlFor = input.id;
    input.setAttribute("aria-labelledby", label.id);
    list.setAttribute("aria-labelledby", label.id);
  } else {
    list.setAttribute("aria-label", config.placeholder);
  }

  let isOpen = false;
  let active = -1;
  let items = [];
  let blurTimer = null;

  function entries() {
    const carrierOrCounty = isFilter ? $("input-carrier") : source;
    const out = [...(carrierOrCounty?.options || [])].map((o) => {
      const name = o.dataset.name || o.textContent.trim();
      return { value: isFilter ? name : o.value, name, label: isFilter ? name : o.textContent.trim() };
    });
    return out;
  }

  function currentValue() {
    return source.value;
  }

  function currentLabel() {
    const o = source.selectedOptions?.[0];
    return o ? o.textContent.trim() : "";
  }

  function sync() {
    if (!isFilter && !isOpen) {
      const text = currentLabel();
      if (input.value !== text) input.value = text;
    }
  }

  function place() {
    const rect = input.getBoundingClientRect();
    const vh = window.visualViewport ? window.visualViewport.height + window.visualViewport.offsetTop : window.innerHeight;
    const vt = window.visualViewport ? window.visualViewport.offsetTop : 0;
    const below = vh - rect.bottom;
    const above = rect.top - vt;
    wrap.classList.toggle("combo-up", below < 220 && above > below);
    wrap.classList.toggle("combo-compact", Math.max(below, 0) < 300 && !(below < 220 && above > below));
  }

  function setActive(index, scroll = true) {
    active = index;
    const opts = [...list.children];
    opts.forEach((el, i) => el.classList.toggle("is-active", i === index));
    const el = opts[index];
    if (!el) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    input.setAttribute("aria-activedescendant", el.id);
    if (scroll) {
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
  }

  function draw(query, typed) {
    const q = query.trim().toLowerCase();
    const all = entries();
    items = all.filter((e) => !q || e.name.toLowerCase().includes(q));
    if (isFilter && (!q || items.length)) items.unshift({ value: "", name: "", label: "Show all insurers" });
    const frag = document.createDocumentFragment();
    const cur = currentValue();
    items.forEach((item, i) => {
      const li = document.createElement("li");
      li.id = source.id + "-option-" + i;
      li.className = "combo-option";
      li.setAttribute("role", "option");
      li.dataset.value = item.value;
      const selected = item.value === cur;
      li.setAttribute("aria-selected", String(selected));
      const text = document.createElement("span");
      text.textContent = item.label;
      li.appendChild(text);
      if (selected && !(isFilter && !item.value)) {
        const mark = document.createElement("span");
        mark.className = "combo-check";
        mark.setAttribute("aria-hidden", "true");
        mark.textContent = "✓";
        li.appendChild(mark);
      }
      frag.appendChild(li);
    });
    list.replaceChildren(frag);
    const none = items.length === 0;
    empty.hidden = !none;
    list.hidden = none;
    const count = items.filter((e) => !isFilter || e.value !== "").length;
    if (typed) status.textContent = none ? "No matches." : count + (count === 1 ? " match." : " matches.");
    list.scrollTop = 0;
    if (none) setActive(-1);
    else if (typed && q) setActive(isFilter ? 1 : 0);
    else {
      const selectedIndex = items.findIndex((e) => e.value === cur);
      setActive(selectedIndex);
    }
  }

  function close() {
    clearTimeout(blurTimer);
    if (!isOpen) {
      sync();
      return;
    }
    isOpen = false;
    panel.hidden = true;
    wrap.classList.remove("is-open", "combo-up", "combo-compact");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
    sync();
  }

  function open() {
    clearTimeout(blurTimer);
    if (isOpen) return;
    for (const c of searchableCombos) if (c !== api) c.close();
    isOpen = true;
    if (!isFilter) input.value = "";
    panel.hidden = false;
    wrap.classList.add("is-open");
    input.setAttribute("aria-expanded", "true");
    place();
    draw(isFilter ? input.value : "", isFilter && Boolean(input.value.trim()));
  }

  function choose(index) {
    const item = items[index];
    if (!item) return;
    close();
    if (isFilter) {
      source.value = item.value;
      source.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const changed = source.value !== item.value;
      source.value = item.value;
      sync();
      if (changed) source.dispatchEvent(new Event("change", { bubbles: true }));
      sync();
    }
  }

  const api = { close, sync, reposition: () => { if (isOpen) place(); } };
  searchableCombos.push(api);

  input.addEventListener("click", () => open());
  input.addEventListener("focus", () => {
    clearTimeout(blurTimer);
  });

  input.addEventListener("input", (e) => {
    if (!isFilter) e.stopPropagation();
    if (!isOpen) {
      const typed = input.value;
      isOpen = true;
      for (const c of searchableCombos) if (c !== api) c.close();
      panel.hidden = false;
      wrap.classList.add("is-open");
      input.setAttribute("aria-expanded", "true");
      place();
      input.value = typed;
    }
    draw(input.value, true);
  });

  if (!isFilter) {
    input.addEventListener("change", (e) => e.stopPropagation());
    input.addEventListener("focus", () => {
      // Select the shown value so typing replaces it without needing to erase it first.
      if (!isOpen) input.select();
    });
    input.addEventListener("beforeinput", (e) => {
      if (!isOpen && e.inputType && e.inputType.startsWith("insert")) {
        input.value = "";
      }
    });
  }

  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        open();
        if (active < 0 && items.length) setActive(e.key === "ArrowDown" ? 0 : items.length - 1);
        return;
      }
      if (!items.length) return;
      if (e.key === "ArrowDown") setActive(active < 0 ? 0 : Math.min(items.length - 1, active + 1));
      else setActive(active < 0 ? items.length - 1 : Math.max(0, active - 1));
    } else if (e.key === "Enter") {
      if (isOpen) {
        e.preventDefault();
        if (active >= 0) choose(active);
        else if (isFilter) close();
      }
    } else if (e.key === "Escape") {
      if (isOpen) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    } else if (e.key === "Tab") {
      close();
    }
  });

  // Keep focus in the search field while choosing with a mouse or tapping an option.
  panel.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const li = e.target.closest('[role="option"]');
    if (!li) return;
    const index = [...list.children].indexOf(li);
    choose(index);
  });
  list.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const li = e.target.closest('[role="option"]');
    if (!li) return;
    const index = [...list.children].indexOf(li);
    if (index !== active) setActive(index, false);
  });

  input.addEventListener("blur", () => {
    if (!isOpen) return;
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (document.activeElement !== input) close();
    }, 200);
  });

  sync();
  return api;
}

function wireSearchableCombos() {
  const county = $("input-county");
  const carrier = $("input-carrier");
  const compare = $("compare-search");
  if (county) createSearchableCombo({ source: county, placeholder: "Type to search counties…", noun: "county" });
  if (carrier) createSearchableCombo({ source: carrier, placeholder: "Type to search insurers…", noun: "insurer" });
  if (compare) createSearchableCombo({ source: compare, filter: true, placeholder: "Type to search insurers…", noun: "insurer" });
  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest?.(".combo")) for (const c of searchableCombos) c.close();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest?.(".combo")) for (const c of searchableCombos) c.close();
  });
  const repositionOpen = () => {
    for (const c of searchableCombos) c.reposition();
  };
  window.addEventListener("resize", repositionOpen);
  window.visualViewport?.addEventListener("resize", repositionOpen);
}

function keepHelpBesideLabelText() {
  for (const row of document.querySelectorAll(".label-row")) {
    const label = row.querySelector(":scope > label");
    const wrap = row.querySelector(":scope > .info-wrap");
    const last = label?.lastChild;
    if (!label || !wrap || !last || last.nodeType !== Node.TEXT_NODE) continue;
    const text = last.textContent;
    const split = text.trimEnd().lastIndexOf(" ");
    if (split < 0) continue;
    const tail = document.createElement("span");
    tail.className = "label-tail";
    const ending = document.createElement("label");
    ending.htmlFor = label.htmlFor;
    ending.textContent = text.slice(split + 1);
    last.textContent = text.slice(0, split + 1);
    tail.append(ending, wrap);
    label.after(tail);
    if (label.id) {
      ending.id = label.id + "-end";
      const control = document.getElementById(label.htmlFor);
      control?.setAttribute("aria-labelledby", label.id + " " + ending.id);
    } else {
      label.id = label.htmlFor + "-label";
      ending.id = label.id + "-end";
      const control = document.getElementById(label.htmlFor);
      control?.setAttribute("aria-labelledby", label.id + " " + ending.id);
    }
  }
}

/* ---------- Boot ---------- */
async function boot() {
  initViewToggle();
  wireMoneyInputs();
  wireWindHailChoices();
  wireInfoButtons();
  keepHelpBesideLabelText();
  const [manifest, counties, helpInsure, validationStatus] = await Promise.all([
    fetchJson("./data/manifest.json"),
    fetchJson("./data/tx-counties.json"),
    fetchJson("./data/helpinsure-sample-rates.json"),
    fetchJson("./data/validation-status.json"),
  ]);

  state.manifest = manifest;
  state.counties = counties;
  state.helpInsure = helpInsure;
  state.validationStatus = validationStatus;
  state.selectedCarrierId = manifest.defaultModelId || "model-01";
  setCountyDataset(counties);
  setValidationDataset(validationStatus);

  populateCounties();
  populateCarriers();
  wireEvents();
  wireSearchableCombos();

  // Load ONLY the default carrier first for fast initial paint (~217 KB total!)
  await ensurePluginLoaded(state.selectedCarrierId);
  renderAll();

  // Re-sync restored form values on browser Back/Forward (BFCache)
  window.addEventListener("pageshow", () => {
    for (const el of document.querySelectorAll("input[data-money]")) formatMoneyField(el);
    if ($("input-carrier")?.value) state.selectedCarrierId = $("input-carrier").value;
    syncSearchableCombos();
    renderAll();
  });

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
