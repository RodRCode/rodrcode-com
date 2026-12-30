import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";
import { HOME, allPlugins, carrier, counties, deals } from "./helpers.mjs";

let b;
before(async () => { if (!skipBrowser) b = await openBrowser({ width: 1280 }); });
after(async () => { if (b) await b.close(); });
beforeEach(async () => { if (b) await b.reset(); });

const options = { skip: skipBrowser };
const money = (text) => Number(text.match(/\$([\d,]+)/)?.[1].replace(/,/g, ""));

test("County choice changes the selected price, comparison, and lowest-price results", options, async () => {
  for (const id of ["model-01", "model-08", "model-10"]) {
    await b.set("input-carrier", id);
    await b.set("input-county", "Denton");
    const denton = {
      price: await b.text("summary-headline-value"),
      compare: await b.text("detailed-results"),
      lowest: await b.text("lowest-results"),
    };
    await b.set("input-county", "Galveston");
    assert.notEqual(await b.text("summary-headline-value"), denton.price, id + " selected price");
    assert.notEqual(await b.text("detailed-results"), denton.compare, id + " comparison");
    assert.notEqual(await b.text("lowest-results"), denton.lowest, id + " lowest prices");
    assert.match(await b.text("result-subtitle"), /Galveston County/);
    assert.match(await b.text("compare-filter-summary"), /Galveston County/);

    await b.set("input-county", "Denton");
    assert.equal(await b.text("summary-headline-value"), denton.price, id + " returns to original price");
  }

  // ZIP-table carriers use their own territory tables; all others use labeled approximations.
  for (const p of allPlugins) {
    const est = p.estimate({ ...HOME, county: "Galveston" });
    assert.equal(est.location.county, "Galveston");
    const entry = counties.counties.Galveston;
    const expected = ["model-08", "model-09"].includes(p.id) ? "zip-table" : entry.c?.[p.id] > 0 ? "county-sample" : "regional-estimate";
    assert.equal(est.location.basis, expected, p.id);
  }
});

test("ZIP entry selects its county and changes prices, including between ZIP codes in one county", options, async () => {
  const start = await b.text("summary-headline-value");
  await b.set("input-zip", "77550");
  assert.equal(await b.value("input-county"), "Galveston");
  assert.match(await b.text("result-subtitle"), /Galveston County \(ZIP 77550\)/);
  const zipPrice = await b.text("summary-headline-value");
  assert.notEqual(zipPrice, start);
  assert.equal(await b.text("err-zip"), "");

  await b.set("input-county", "Denton");
  await b.set("input-zip", "77550");
  assert.equal(await b.value("input-county"), "Galveston");
  await b.set("input-county", "Travis");
  assert.equal(await b.value("input-zip"), "", "Changing to another county clears a stale ZIP");

  for (const id of ["model-08", "model-09"]) {
    await b.set("input-carrier", id);
    await b.set("input-zip", "76201");
    assert.equal(await b.value("input-county"), "Denton");
    const first = await b.text("summary-headline-value");
    assert.equal(counties.zipToCounty["76258"], "Denton");
    await b.set("input-zip", "76258");
    assert.equal(await b.value("input-county"), "Denton");
    const second = await b.text("summary-headline-value");
    assert.notEqual(first, second, id);
    assert.match(await b.text("location-basis-pill"), /ZIP code pricing/);
  }
});

const bounds = [
  { id: "input-cov-a", err: "err-cov-a", invalid: [12, 49999, 5000001, 100000000, ""], valid: [50000, 5000000], message: /dwelling amount between \$50,000 and \$5,000,000/i },
  { id: "input-rebuild", err: "err-rebuild", invalid: [1000, 5000001], valid: [50000, 5000000], message: /rebuild cost between \$50,000 and \$5,000,000/i, advanced: true },
  { id: "input-year-built", err: "err-year-built", invalid: [1850, 1899, 2027, ""], valid: [1900, 2026], message: /year built between 1900 and 2026/i },
  { id: "input-roof-age", err: "err-roof-age", invalid: [-1, 51, ""], valid: [0, 50], message: /roof age between 0 and 50/i },
  { id: "input-zip", err: "err-zip", invalid: ["123", "abcde"], valid: ["76201", ""], message: /5-digit Texas ZIP code/i },
];

for (const field of bounds) {
  test(field.id + " shows and clears its inline validation message at the input bounds", options, async () => {
    for (const view of field.advanced ? ["advanced"] : ["simple", "advanced"]) {
      await b.click("btn-view-" + view);
      for (const value of field.invalid) {
        await b.set(field.id, value, "input");
        assert.match(await b.text(field.err), field.message, field.id + "=" + value);
        assert.equal(await b.visible(field.err), true);
        assert.equal(await b.ev("document.getElementById('" + field.id + "').getAttribute('aria-invalid')"), "true");
        const shownValue = await b.value(field.id);
        const expectedShown = !["input-cov-a", "input-rebuild"].includes(field.id) || shownValue === "" ? String(value) : new Intl.NumberFormat("en-US").format(Number(value));
        assert.equal(shownValue, expectedShown, "Invalid entry remains visible for correction");
      }
      for (const value of field.valid) {
        await b.set(field.id, value, "input");
        assert.equal(await b.text(field.err), "");
        assert.equal(await b.ev("document.getElementById('" + field.id + "').getAttribute('aria-invalid')"), "false");
      }
    }
  });
}

test("Calibration input rejects out-of-range premiums with an inline message", options, async () => {
  if (!await b.visible("options-calibration")) await b.click("toggle-calibration");
  const initial = await b.text("summary-headline-value");
  for (const value of [-100, 0, 299, 100001, 100000000, ""]) {
    await b.set("input-cal-premium", value);
    await b.click("btn-apply-cal");
    assert.match(await b.text("err-cal"), /between \$300 and \$100,000/);
    assert.equal(await b.visible("err-cal"), true);
    assert.equal(await b.ev("document.getElementById('input-cal-premium').getAttribute('aria-invalid')"), "true");
    assert.equal(await b.text("stat-calibration"), "Not entered");
    assert.equal(await b.text("summary-headline-value"), initial);
  }
  for (const id of ["model-08", "model-10"]) {
    await b.set("input-carrier", id);
    for (const value of [300, 5000, 100000]) {
      await b.set("input-cal-premium", value);
      await b.click("btn-apply-cal");
      assert.equal(await b.text("err-cal"), "");
      assert.equal(money(await b.text("summary-headline-value")), value);
    }
    const calibrated = await b.text("summary-headline-value");
    await b.set("input-credit", "average");
    assert.equal(await b.text("summary-headline-value"), calibrated, id + " calibrated price ignores credit");
    await b.set("input-credit", "good");
    await b.click("btn-clear-cal");
    assert.equal(await b.text("stat-calibration"), "Not entered");
  }
});

test("A search with no matches shows an empty state and restores results", options, async () => {
  for (const view of ["simple", "advanced"]) {
    await b.click("btn-view-" + view);
    assert.equal(await b.visible("compare-empty-state"), false);
    await b.set("compare-search", "zzzz-no-such-insurer", "input");
    assert.equal(await b.visible("compare-empty-state"), true);
    assert.match(await b.text("compare-empty-state"), /No insurers match/);
    assert.equal(await b.ev("document.getElementById('compare-empty-state').getAttribute('role')"), "status");
    assert.equal(await b.visible("detailed-group"), false);
    assert.equal(await b.visible("estimated-group"), false);
    assert.equal(await b.text("detailed-count"), "0");
    assert.equal(await b.text("estimated-count"), "0");
    assert.match(await b.text("compare-filter-summary"), /Showing 0 insurers/);

    await b.set("compare-search", "Liberty", "input");
    assert.equal(await b.visible("compare-empty-state"), false);
    assert.equal(await b.text("detailed-count"), "1");
    assert.match(await b.text("detailed-results"), /Liberty Mutual/);

    await b.set("compare-search", "zzzz-no-such-insurer", "input");
    await b.click("btn-reset-compare-filters");
    assert.equal(await b.value("compare-search"), "");
    assert.equal(await b.visible("compare-empty-state"), false);
    assert.equal(await b.visible("detailed-group"), true);
    assert.equal(Number(await b.text("detailed-count")) + Number(await b.text("estimated-count")), 28);
  }
  assert.deepEqual(await b.ev("window.__csp"), []);
  assert.deepEqual(b.errors, []);
});

test("Comparison excludes eligibility-restricted insurers when requested", options, async () => {
  await b.set("compare-form-filter", "all", "change");
  const all = Number(await b.text("detailed-count")) + Number(await b.text("estimated-count"));
  assert.match(await b.text("detailed-results"), /USAA/);
  await b.set("compare-include-elig", false);
  const remaining = Number(await b.text("detailed-count")) + Number(await b.text("estimated-count"));
  assert.ok(remaining < all && remaining > 0);
  assert.doesNotMatch(await b.text("detailed-results"), /USAA|Garrison/);
  assert.doesNotMatch(await b.text("lowest-results"), /USAA|Garrison/);
});

test("Lowest-price search never drops below the coverage floor at the engine level", () => {
  for (const coverageA of [50000, 120000, 350000, 1000000]) {
    for (const minCoverageA of [undefined, 0, 50000]) {
      const input = { ...HOME, coverageA, rebuildCost: coverageA };
      const res = deals(input, allPlugins, { minCoverageA, maxAopDedDollars: 100000, maxWhDedDollars: 100000 });
      const floor = Math.max(100000, Math.round((coverageA * 0.5) / 10000) * 10000);
      assert.equal(res.coverageFloorApplied, floor);
      const found = [...res.detailedOptions, ...res.estimatedOptions];
      assert.ok(found.length > 0);
      for (const o of found) assert.ok(o.recommendedInput.coverageA >= floor);
    }
  }
  assert.equal(carrier("model-01").id, "model-01");
});
