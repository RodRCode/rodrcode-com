import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as eng from "../engine/index.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const txDir = path.resolve(__dirname, "..");

const manifest = JSON.parse(fs.readFileSync(path.join(txDir, "data/manifest.json"), "utf8"));
const counties = JSON.parse(fs.readFileSync(path.join(txDir, "data/tx-counties.json"), "utf8"));
const shared04 = JSON.parse(fs.readFileSync(path.join(txDir, "data/model-04-tables.json"), "utf8"));

const CREATORS = {
  "model-01": (d) => eng.createModel01Plugin(d),
  "model-02": (d) => eng.createModel02Plugin(d),
  "model-03": (d) => eng.createModel03Plugin(d),
  "model-04": (d, s) => eng.createModel04Plugin(d, s),
  "model-05": (d, s) => eng.createModel05Plugin(d, s),
  "model-06": (d, s) => eng.createModel06Plugin(d, s),
  "model-07": (d, s) => eng.createModel07Plugin(d, s),
  "model-08": (d) => eng.createModel08Plugin(d),
  "model-09": (d) => eng.createModel09Plugin(d),
};

test("Prototype-key inputs (__proto__, constructor, toString) do not throw or leak across all 28 models", () => {
  eng.setCountyDataset(counties);
  assert.equal(eng.resolveCountyFromZip("__proto__", counties), null);
  assert.equal(eng.resolveCountyFromZip("constructor", counties), null);
  assert.equal(eng.resolveCountyFromZip("toString", counties), null);

  for (const m of manifest.models) {
    const data = JSON.parse(fs.readFileSync(path.join(txDir, "data", m.dataFile), "utf8"));
    const plugin = CREATORS[m.id]
      ? CREATORS[m.id](data, m.sharedTablesFile ? shared04 : undefined)
      : eng.createEstimatedCarrierPlugin(data);
    for (const badKey of ["__proto__", "constructor", "toString"]) {
      const est = plugin.estimate({
        county: badKey,
        zip: badKey,
        coverageA: 350000,
        rebuildCost: 350000,
        covCPct: 50,
        liability: 300000,
        medPay: 5000,
        aopDed: badKey,
        whDed: badKey,
        yearBuilt: 2006,
        ratingYear: 2026,
        roofAge: 10,
        impactClass: 0,
        creditProfile: "good",
        endorsements: {},
        discounts: { claimsFree: true },
      });
      assert.ok(Number.isFinite(est.total) && est.total > 0, m.id + " with " + badKey);
      assert.equal(est.location?.county, "Denton", m.id + " falls back to Denton");
    }
  }
});

test("Credit multiplier ignores prototype property names", () => {
  assert.equal(eng.getCreditMultiplier("toString", "average"), 1.12);
  assert.equal(eng.getCreditMultiplier("constructor", "average"), 1.12);
});

test("Browser regression: rapid ZIP switches, pageshow re-sync, and zero console/CSP errors", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    await t.test("rapid ZIP switches settle on the final ZIP", async () => {
      for (const z of ["77573", "77550", "78701", "75068"]) {
        await b.set("input-zip", z);
      }
      assert.match(await b.text("answer-eyebrow"), /ZIP 75068/);
    });

    await t.test("pageshow re-syncs money formatting", async () => {
      await b.ev('document.getElementById("input-rebuild").value = "400000"; window.dispatchEvent(new Event("pageshow"));');
      assert.equal(await b.value("input-rebuild"), "350,000");
    });

    await t.test("no console errors or CSP violations", () => {
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
