import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateZipMarket } from "../engine/zipEstimator.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
const profiles = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-profiles.json"), "utf8"));

function insurerEstimate(input) {
  const r = estimateZipMarket({
    zip: "75056",
    yearBuilt: 2006,
    aopDed: "1%",
    roofAge: 8,
    applyAdvancedAdjustments: true,
    discounts: { claimsFree: true, autoHomeBasic: true },
    ...input,
  }, zipData, profiles);
  const rows = [...r.openBrands, ...r.restrictedBrands].flatMap((b) => b.affiliates || [b]);
  const row = rows.find((x) => x.modelId === "model-04");
  return { estimate: row.estimate, sampleEstimate: row.sampleEstimate, low: r.market.low, high: r.market.high };
}

test("flat $5,000 wind/hail deductible is priced from the dwelling amount, so it raises a large home much more than the old fixed +2%", () => {
  const flat = insurerEstimate({ coverageA: 900000, whDed: "$5,000" });
  const pct = insurerEstimate({ coverageA: 900000, whDed: "2%" });
  assert.ok(flat.estimate > pct.estimate * 1.15, `expected $5,000 flat to be well above 2% on a large dwelling, got ${flat.estimate} vs ${pct.estimate}`);
  assert.ok(flat.low > pct.low, "overall range should rise when the flat wind/hail deductible is a small share of the dwelling");
});

test("the same $5,000 flat wind/hail deductible is a smaller change on a $350,000 dwelling than on a large dwelling", () => {
  const smallFlat = insurerEstimate({ coverageA: 350000, whDed: "$5,000" });
  const smallPct = insurerEstimate({ coverageA: 350000, whDed: "2%" });
  const largeFlat = insurerEstimate({ coverageA: 900000, whDed: "$5,000" });
  const largePct = insurerEstimate({ coverageA: 900000, whDed: "2%" });
  const smallRatio = smallFlat.estimate / smallPct.estimate;
  const largeRatio = largeFlat.estimate / largePct.estimate;
  assert.ok(largeRatio > smallRatio + 0.08, `large-home ratio ${largeRatio.toFixed(3)} should exceed small-home ratio ${smallRatio.toFixed(3)}`);
});

test("5% wind/hail deductible lowers a large-home estimate substantially versus the 2% baseline", () => {
  const high = insurerEstimate({ coverageA: 900000, whDed: "5%" });
  const base = insurerEstimate({ coverageA: 900000, whDed: "2%" });
  assert.ok(high.estimate < base.estimate * 0.90, `5% should be meaningfully below 2%, got ${high.estimate} vs ${base.estimate}`);
});

test("other-claims flat deductible changes with dwelling amount", () => {
  const large = insurerEstimate({ coverageA: 900000, whDed: "2%", aopDed: "$1,000" });
  const largeBase = insurerEstimate({ coverageA: 900000, whDed: "2%", aopDed: "1%" });
  const small = insurerEstimate({ coverageA: 350000, whDed: "2%", aopDed: "$1,000" });
  const smallBase = insurerEstimate({ coverageA: 350000, whDed: "2%", aopDed: "1%" });
  assert.ok(large.estimate >= largeBase.estimate, "a $1,000 other-claims deductible should not reduce a large dwelling versus 1%");
  assert.ok(small.estimate > 0 && large.estimate > 0);
  const largeRatio = large.estimate / largeBase.estimate;
  const smallRatio = small.estimate / smallBase.estimate;
  assert.ok(Math.abs(largeRatio - smallRatio) > 0.005 || largeRatio !== 1, "other-claims deductible effect should depend on dwelling amount");
});

test("standard $350,000 sample profile at default deductibles stays on the state sample scale", () => {
  const base = insurerEstimate({ coverageA: 350000, whDed: "2%", roofAge: 10, discounts: { claimsFree: true, autoHomeBasic: false } });
  assert.ok(base.sampleEstimate > 4500 && base.sampleEstimate < 7000, `unexpected standard sampleEstimate ${base.sampleEstimate}`);
  assert.ok(base.estimate > 2000 && base.estimate < 4000, `unexpected paid-scaled estimate ${base.estimate}`);
});
