import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { COVERAGE_KEYS, recommendedCoverage, deriveCoverage, validCoverageParam } from "../engine/coverageDefaults.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opts = { skip: skipBrowser, timeout: 120000 };

test("Coverage defaults: tiers change at the documented rebuild-cost boundaries", () => {
  const cases = [
    [25000, 300000, 5000, false],
    [350000, 300000, 5000, false],
    [399999, 300000, 5000, false],
    [400000, 500000, 5000, false],
    [740000, 500000, 5000, false],
    [749999, 500000, 5000, false],
    [750000, 1000000, 10000, true],
    [760000, 1000000, 10000, true],
    [1000000, 1000000, 10000, true],
    [5000000, 1000000, 10000, true],
  ];
  for (const [amount, liability, medPay, homeProtector] of cases) {
    assert.deepEqual(recommendedCoverage(amount), {
      covCPct: 50, liability, medPay, otherStructuresPct: 10, lossOfUsePct: 20, homeProtector,
    }, String(amount));
  }
  assert.deepEqual(recommendedCoverage(1200000, "condo"), recommendedCoverage(100000, "condo"));
  assert.equal(recommendedCoverage(NaN).liability, 300000);
});

test("Coverage defaults: manual values survive derivation and reset individually", () => {
  const touched = new Set(["liability", "homeProtector"]);
  const current = { ...recommendedCoverage(150000), liability: 100000, homeProtector: false };
  const high = deriveCoverage(current, touched, 1200000);
  assert.equal(high.liability, 100000);
  assert.equal(high.homeProtector, false);
  assert.equal(high.medPay, 10000);
  touched.delete("liability");
  const reset = deriveCoverage(high, touched, 1200000);
  assert.equal(reset.liability, 1000000);
  assert.equal(reset.homeProtector, false);
  assert.equal(deriveCoverage(reset, new Set(), 150000).homeProtector, false);
  assert.equal(validCoverageParam("liability", "9000000"), false);
  assert.equal(validCoverageParam("__proto__", "1"), false);
  assert.equal(validCoverageParam("liability", ""), false);
  assert.equal(validCoverageParam("otherStructuresPct", "0"), true);
  assert.equal(COVERAGE_KEYS.length, 6);
});

async function settled(b) {
  // Wait until the detailed models have been requested and the page has rendered them.
  for (let i = 0; i < 100; i++) {
    const text = await b.text("detail-status");
    if (!/Loading detailed pricing/.test(text)) { await sleep(150); return; }
    await sleep(100);
  }
  throw new Error("Detailed pricing did not load");
}
const price = async (b) => Number((await b.text("answer-heading")).match(/\$[\d,]+/g)[0].replace(/[^\d]/g, ""));

test("Coverage defaults in Simple mode: prices change without opening Advanced", opts, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    let previous = 0;
    for (const [amount, liability, medical, extended] of [
      [150000, "300000", "5000", false],
      [600000, "500000", "5000", false],
      [740000, "500000", "5000", false],
      [760000, "1000000", "10000", true],
      [1200000, "1000000", "10000", true],
      [150000, "300000", "5000", false],
    ]) {
      await b.set("input-rebuild", String(amount));
      await settled(b);
      assert.equal(await b.value("select-liability"), liability);
      assert.equal(await b.value("select-medpay"), medical);
      assert.equal(await b.ev("document.getElementById('chk-extended').checked"), extended);
      assert.equal(await b.text("coverage-default-value-covCPct"), "Set for a home this size · $" + (amount / 2).toLocaleString("en-US"));
      assert.equal(await b.text("coverage-default-value-otherStructuresPct"), "Set for a home this size · $" + (amount / 10).toLocaleString("en-US"));
      assert.equal(await b.text("coverage-default-value-lossOfUsePct"), "Set for a home this size · $" + (amount / 5).toLocaleString("en-US"));
      assert.equal(await b.visible("select-liability"), false);
      assert.equal(await b.visible("coverage-defaults-text"), true);
      assert.equal(await b.visible("umbrella-note"), amount >= 750000);
      if (amount === 760000) {
        const help = await b.text("help-coverage-defaults");
        assert.ok(help.includes("from $400,000 to $749,999, and $1,000,000 from $750,000 up"));
        assert.ok(help.includes("At $750,000 and above, medical payments"));
      }
      assert.equal(await b.ev("document.getElementById('settings-changed').hidden"), true);
      const q = new URLSearchParams(await b.ev("location.search"));
      assert.equal(q.has("liability"), false);

      const current = await price(b);
      if (amount !== 150000) assert.ok(current > previous);
      previous = current;
    }

    await b.set("input-rebuild", "1200000");
    await settled(b);
    const automatic = await b.ev("document.getElementById('open-brand-list').textContent");
    await b.set("chk-extended", false);
    await settled(b);
    assert.notEqual(await b.ev("document.getElementById('open-brand-list').textContent"), automatic);

    await b.click("coverage-reset-homeProtector");
    await b.set("input-sqft", "1000");
    await b.click("btn-apply-sqft");
    assert.equal(await b.value("input-rebuild"), "175,000");
    assert.equal(await b.value("select-liability"), "300000");

    await b.ev("document.querySelector('[aria-controls=help-coverage-defaults]').click()");
    assert.equal(await b.visible("help-coverage-defaults"), true);
    assert.equal(await b.ev("document.documentElement.scrollWidth <= window.innerWidth"), true);
    await b.ev("document.querySelector('[data-home-type=condo]').click()");
    assert.equal(await b.value("select-liability"), "300000");
    assert.match(await b.text("coverage-defaults-text"), /Condo estimates/);
    assert.deepEqual(b.errors, []);
    assert.deepEqual(await b.ev("window.__csp"), []);
  } finally {
    await b.close();
  }
});

test("Coverage defaults in Advanced: manual choices survive changes, reloads, and history until reset", opts, async () => {
  const b = await openBrowser();
  try {
    await b.click("btn-view-advanced");
    await b.click("btn-group-coverage");
    await b.set("input-rebuild", "600000");
    await b.set("select-liability", "300000");
    await b.set("select-belongings", "75");
    await b.set("chk-extended", false);
    await b.set("input-rebuild", "1200000");
    await settled(b);

    const checkManual = async () => {
      assert.equal(await b.value("select-liability"), "300000");
      assert.equal(await b.value("select-belongings"), "75");
      assert.equal(await b.ev("document.getElementById('chk-extended').checked"), false);
      assert.equal(await b.value("select-medpay"), "10000");
    };
    await checkManual();
    assert.equal(await b.visible("coverage-reset-liability"), true);
    assert.equal(await b.visible("coverage-reset-medPay"), false);
    assert.equal(await b.text("settings-changed"), "3 settings changed from the standard home");

    await b.reload();
    await checkManual();
    await b.click("btn-view-advanced");
    await b.click("btn-group-coverage");

    await b.click("coverage-reset-liability");
    assert.equal(await b.value("select-liability"), "1000000");
    assert.equal(await b.visible("coverage-reset-liability"), false);
    assert.equal(await b.ev("document.activeElement.id"), "select-liability");
    assert.equal(await b.value("select-belongings"), "75");

    await b.ev("history.back()");
    await sleep(400);
    await checkManual();
    await b.ev("history.forward()");
    await sleep(400);
    assert.equal(await b.value("select-liability"), "1000000");

    await b.set("input-rebuild", "150000");
    assert.equal(await b.value("select-liability"), "300000");
    assert.equal(await b.value("select-belongings"), "75");

    // Choosing the recommended value by hand still keeps that choice.
    await b.set("select-medpay", "10000");
    await b.set("select-medpay", "5000");
    await b.set("input-rebuild", "1200000");
    assert.equal(await b.value("select-medpay"), "5000");

    await b.ev("document.querySelector('[data-reset-group=coverage]').click()");
    assert.equal(await b.value("select-belongings"), "50");
    assert.equal(await b.value("select-liability"), "1000000");
    assert.equal(await b.value("select-medpay"), "10000");
    assert.equal(await b.ev("document.getElementById('chk-extended').checked"), false);
    await b.click("btn-deal-clear");
    assert.equal(await b.ev("document.getElementById('chk-extended').checked"), true);
    assert.equal(await b.ev("location.search"), "?rebuild=1200000");
    assert.equal(await b.ev("document.getElementById('settings-changed').hidden"), true);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Coverage defaults: shared links derive automatic values and ignore invalid choices", opts, async () => {
  const b = await openBrowser();
  try {
    await b.send("Page.navigate", { url: b.url + "?rebuild=1200000&liability=invalid&medpay=1000" });
    await sleep(1800);
    assert.equal(await b.value("select-liability"), "1000000");
    assert.equal(await b.value("select-medpay"), "1000");
    assert.equal(await b.ev("document.getElementById('chk-extended').checked"), true);
    await b.set("input-rebuild", "150000");
    assert.equal(await b.value("select-liability"), "300000");
    assert.equal(await b.value("select-medpay"), "1000");
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Coverage defaults: pricing does not fall as rebuild cost and recommended coverage rise", async () => {
  const root = new URL("../", import.meta.url);
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (u) => new Response(fs.readFileSync(new URL(String(u), root)), { status: 200 });
    const da = await import("../engine/detailAdjust.js");
    await da.loadDetailedModels();
    for (const id of ["model-01", "model-02", "model-03", "model-04", "model-05", "model-06", "model-07", "model-08", "model-09", "model-10"]) {
      for (const amount of [150000, 600000, 1200000]) {
        const base = { zip: "78245", county: "Bexar", coverageA: amount };
        const mult = da.detailMultiplier(id, base, recommendedCoverage(amount));
        assert.ok(mult != null && mult >= 1, id + " at " + amount + " gave " + mult);
      }
    }
  } finally {
    globalThis.fetch = original;
  }
});
