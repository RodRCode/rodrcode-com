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

test("Browser regression: decimal paste, negative validation, blank year, rapid carrier switch, resize, pageshow", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await t.test("pasting decimal dollar amounts rounds cleanly instead of inflating 100x", async () => {
      await b.set("input-cov-a", "$350,000.00");
      assert.equal(await b.value("input-cov-a"), "350,000");
      assert.equal(await b.text("err-cov-a"), "");

      await b.set("input-cov-a", "$425,000.75");
      assert.equal(await b.value("input-cov-a"), "425,001");
      assert.equal(await b.text("err-cov-a"), "");

      await b.set("input-cov-a", "350000");
    });

    await t.test("negative money input is rejected by validation instead of silently flipped positive", async () => {
      await b.set("input-cov-a", "-250000");
      assert.match(await b.text("err-cov-a"), /between \$50,000 and \$5,000,000/);
      assert.equal(await b.ev('document.getElementById("input-cov-a").getAttribute("aria-invalid")'), "true");

      await b.set("input-cov-a", "350000");
      assert.equal(await b.text("err-cov-a"), "");
    });

    await t.test("blank year built triggers error and falls back to 2006 (not 1900)", async () => {
      await b.set("input-year-built", "2006");
      const baseline = await b.text("summary-headline-value");
      await b.set("input-year-built", "");
      assert.match(await b.text("err-year-built"), /1900 and 2026/);
      const blankPrice = await b.text("summary-headline-value");
      assert.equal(blankPrice, baseline, "blank year built should compute using 2006 fallback, not 1900");
      await b.set("input-year-built", "2006");
    });

    await t.test("rapid carrier switching settles on the final chosen carrier with zero console errors", async () => {
      await b.ev(`(() => {
        const sel = document.getElementById("input-carrier");
        for (const id of ["model-02", "model-08", "model-09", "model-03"]) {
          sel.value = id;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })()`);
      for (let i = 0; i < 50; i++) {
        if ((await b.text("result-subtitle")).includes("Travelers")) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.match(await b.text("result-subtitle"), /Travelers/);
      await b.set("input-carrier", "model-01");
    });

    await t.test("pageshow re-syncs money formatting and combobox display", async () => {
      await b.ev(`(() => {
        document.getElementById("input-cov-a").value = "400000";
        window.dispatchEvent(new Event("pageshow"));
      })()`);
      assert.equal(await b.value("input-cov-a"), "400,000");
      await b.set("input-cov-a", "350000");
    });

    await t.test("calibration status updates cleanly when switching to a different insurer", async () => {
      await b.set("input-cal-premium", "3500");
      await b.click("btn-apply-cal");
      assert.match(await b.text("cal-status"), /Liberty Mutual/);
      await b.set("input-carrier", "model-02");
      for (let i = 0; i < 40; i++) {
        if ((await b.text("result-subtitle")).includes("State Farm")) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.match(await b.text("cal-status"), /not State Farm/);
      await b.click("btn-clear-cal");
      assert.equal(await b.text("cal-status"), "");
      await b.set("input-carrier", "model-01");
    });

    await t.test("no console errors or CSP violations", () => {
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
