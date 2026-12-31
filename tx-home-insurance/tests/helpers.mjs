import fs from "node:fs";
import path from "node:path";
import * as engine from "../engine/index.js";

export const root = path.resolve(import.meta.dirname, "..");
export const loadData = (name) => JSON.parse(fs.readFileSync(path.join(root, "data", name), "utf8"));
export const manifest = loadData("manifest.json");
export const counties = loadData("tx-counties.json");
export const helpInsure = loadData("helpinsure-sample-rates.json");
export const validationStatus = loadData("validation-status.json");
export const sharedTables = loadData("model-04-tables.json");
engine.setCountyDataset(counties);
engine.setValidationDataset(validationStatus);

export function carrierData(id) {
  const data = loadData(id + ".json");
  const meta = manifest.models.find((m) => m.id === id);
  if (meta?.sharedTablesFile) data.tables = loadData(meta.sharedTablesFile);
  return data;
}

export const allPlugins = manifest.models.map((m) => {
  const data = loadData(m.dataFile);
  return m.isEstimated
    ? engine.createEstimatedCarrierPlugin(data)
    : engine["createModel" + m.id.split("-")[1] + "Plugin"](data, m.sharedTablesFile ? loadData(m.sharedTablesFile) : undefined);
});
engine.setCreditRatiosFromSample(helpInsure, allPlugins);

export function carrier(id) {
  const p = allPlugins.find((x) => x.id === id);
  if (!p) throw new Error("Unknown carrier " + id);
  return p;
}

export const HOME = {
  county: "Denton",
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
  creditProfile: "good",
};

export function compare(input, plugins = allPlugins, opts = {}) {
  const anchorPlugin = opts.anchor ?? plugins[0];
  return engine.compareAcrossCarriers({
    input,
    anchorPlugin,
    allPlugins: plugins,
    helpInsure,
    formFilter: "all",
    ...opts,
  });
}

export function deals(input, plugins = allPlugins, constraints = {}, opts = {}) {
  return engine.findBestDeals({
    currentInput: input,
    anchorPlugin: opts.anchor ?? plugins[0],
    allPlugins: plugins,
    helpInsure,
    ...opts,
    constraints: { formFilter: "all", ...constraints },
  });
}
