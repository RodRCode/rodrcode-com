/**
 * Detailed-pricing adjustments for the "Even more details" controls.
 *
 * The ZIP estimates come from state sample prices, which do not vary by roof
 * material, personal belongings limits, or add-on coverages. For companies that
 * also have a detailed pricing model, this module prices the same home twice
 * with that model (with and without the chosen extras) and applies the ratio to
 * the ZIP estimate. Companies without a detailed model are left unchanged and
 * the page says so.
 */

const FACTORIES = {
  "model-01": ["createModel01Plugin"],
  "model-02": ["createModel02Plugin"],
  "model-03": ["createModel03Plugin"],
  "model-04": ["createModel04Plugin", true],
  "model-05": ["createModel05Plugin", true],
  "model-06": ["createModel06Plugin", true],
  "model-07": ["createModel07Plugin", true],
  "model-08": ["createModel08Plugin"],
  "model-09": ["createModel09Plugin"],
};

let pluginsPromise = null;
const plugins = new Map();

async function loadJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not load " + url);
  return res.json();
}

export function detailedModelsReady() {
  return plugins.size > 0;
}

export function loadDetailedModels() {
  if (pluginsPromise) return pluginsPromise;
  pluginsPromise = (async () => {
    const [engine, manifest] = await Promise.all([import("./index.js"), loadJson("./data/manifest.json")]);
    const shared = await loadJson("./data/model-04-tables.json");
    await Promise.all(manifest.models.map(async (m) => {
      const factoryName = FACTORIES[m.id]?.[0] || ("create" + m.id.replace("model-", "Model") + "Plugin");
      const factory = engine[factoryName];
      if (typeof factory !== "function") return;
      try {
        const data = await loadJson("./data/" + m.dataFile);
        const plugin = FACTORIES[m.id]?.[1] ? factory(data, shared) : factory(data);
        plugins.set(m.id, plugin);
      } catch {
        // A missing model simply means that company keeps its sample-based estimate.
      }
    }));
    return plugins.size;
  })().catch((err) => {
    pluginsPromise = null;
    throw err;
  });
  return pluginsPromise;
}

export function hasDetailedModel(modelId) {
  return plugins.has(modelId);
}

function detailInput(base, choice) {
  return {
    coverageA: base.coverageA,
    rebuildCost: base.coverageA,
    covCPct: choice.covCPct,
    liability: 300000,
    medPay: 5000,
    aopDed: base.aopDed || "1%",
    whDed: base.whDed || "2%",
    yearBuilt: base.yearBuilt || 2006,
    ratingYear: 2026,
    roofAge: base.roofAge ?? 10,
    impactClass: Number(base.impactClass ?? 0),
    roofMaterial: choice.roofMaterial,
    county: base.county || "Denton",
    zip: base.zip || "75068",
    creditProfile: base.creditProfile || "average",
    endorsements: {
      homeProtector: false,
      technology: false,
      earthquake: Boolean(choice.earthquake),
      slab: Boolean(choice.slab),
      waterDamage: Boolean(choice.waterDamage),
      mold: Boolean(choice.mold),
    },
    discounts: {
      claimsFree: base.claimsFree !== false,
      autoHomeBasic: Boolean(base.discounts?.autoHomeBasic),
      loyalty60Mo: Boolean(base.discounts?.loyalty60Mo),
      connectedHome: Boolean(base.discounts?.connectedHome),
    },
  };
}

export function detailChoicesActive(choice) {
  return Boolean(
    (choice.roofMaterial && choice.roofMaterial !== "asphalt") ||
    (choice.covCPct && Number(choice.covCPct) !== 50) ||
    choice.earthquake || choice.slab || choice.waterDamage || choice.mold
  );
}

/** Returns a multiplier for this company's estimate, or null when no detailed model is loaded. */
export function detailMultiplier(modelId, base, choice) {
  const plugin = plugins.get(modelId);
  if (!plugin) return null;
  if (!detailChoicesActive(choice)) return 1;
  try {
    const ref = plugin.estimate(detailInput(base, { covCPct: 50, roofMaterial: "asphalt" })).total;
    const cur = plugin.estimate(detailInput(base, choice)).total;
    if (!(ref > 0) || !(cur > 0) || !Number.isFinite(ref) || !Number.isFinite(cur)) return null;
    const ratio = cur / ref;
    return Math.max(0.5, Math.min(2.5, ratio));
  } catch {
    return null;
  }
}
