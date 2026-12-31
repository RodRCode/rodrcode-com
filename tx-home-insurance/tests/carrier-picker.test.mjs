import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";
import { HOME, carrier, manifest, root } from "./helpers.mjs";

const expectedIds = Array.from({ length: 28 }, (_, i) => "model-" + String(i + 1).padStart(2, "0"));
const modelIds = fs.readdirSync(path.join(root, "data")).map((f) => f.match(/^(model-\d+)\.json$/)?.[1]).filter(Boolean).sort();

let b;
let initial;
before(async () => {
  if (skipBrowser) return;
  b = await openBrowser();
  initial = await b.ev('performance.getEntriesByType("resource").map(e => e.name).filter(n => n.includes("/data/"))');
});
after(async () => { if (b) await b.close(); });

test("Carrier picker offers all 28 models alphabetically, defaulting to Liberty Mutual", { skip: skipBrowser }, async () => {
  assert.deepEqual(modelIds, expectedIds);
  const state = await b.ev('(() => { const s=document.getElementById("input-carrier"); return { value:s.value, options:[...s.options].map(o=>({id:o.value,label:o.textContent.trim()})) }; })()');
  const ids = state.options.map((o) => o.id);
  assert.equal(ids.length, 28);
  assert.equal(new Set(ids).size, 28);
  assert.deepEqual([...ids].sort(), modelIds);
  const names = ids.map((id) => manifest.models.find((m) => m.id === id).name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  const labels = state.options.map((o) => o.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  assert.equal(state.value, "model-01");
  assert.match(labels[ids.indexOf("model-01")], /^Liberty Mutual/);
  assert.match(await b.text("result-subtitle"), /^Liberty Mutual/);
  assert.ok(initial.length > 0);
});

for (const id of expectedIds) {
  test(`Carrier picker option ${id} produces a finite premium at default inputs`, { skip: skipBrowser }, async () => {
    const ui = await b.ev(`(async () => {
      const s = document.getElementById("input-carrier");
      s.value = ${JSON.stringify(id)};
      s.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise(r => setTimeout(r, 0));
      return {
        selected: s.value,
        subtitle: document.getElementById("result-subtitle").textContent,
        value: document.getElementById("summary-headline-value").textContent,
        selectedRows: [...document.querySelectorAll("#detailed-results tbody tr, #estimated-results tbody tr")].filter(r => /Selected/.test(r.textContent)).length
      };
    })()`);
    const p = carrier(id);
    assert.equal(p.id, id);
    assert.equal(ui.selected, id);
    assert.ok(ui.subtitle.startsWith(p.name + " · "), ui.subtitle);
    assert.match(ui.value, /\$[1-9][\d,]*/);
    if (id !== "model-03") assert.equal(ui.selectedRows, 1);

    const input = structuredClone(HOME);
    const est = p.estimate(input);
    assert.equal(est.carrierId, id);
    assert.ok(Number.isFinite(est.total) && est.total > 0);
    assert.equal(est.mode, "uncalibrated_range");
    for (const value of [est.range.low, est.range.typical, est.range.high]) assert.ok(Number.isFinite(value) && value > 0);
    assert.ok(est.range.low <= est.range.typical && est.range.typical <= est.range.high);

    const calibration = { mode: "declarations", currentAnnualPremium: 5000, baselineInput: structuredClone(input) };
    const calibrated = p.estimate(input, calibration);
    assert.equal(calibrated.mode, "calibrated_declarations");
    assert.ok(Math.abs(calibrated.total - 5000) < 1);

    const changed = {
      ...structuredClone(input),
      coverageA: 550000,
      rebuildCost: 550000,
      roofAge: "30+",
      impactClass: 4,
      endorsements: Object.fromEntries(Object.keys(input.endorsements).map((k) => [k, true])),
      discounts: Object.fromEntries(Object.keys(input.discounts).map((k) => [k, true])),
    };
    for (const cal of [undefined, calibration]) {
      const result = p.estimate(changed, cal);
      assert.ok(Number.isFinite(result.total) && result.total > 0);
      const curve = p.windHailSensitivity(changed, cal);
      assert.ok(curve.length > 0);
      for (const point of curve) assert.ok(Number.isFinite(point.total) && point.total > 0);
    }
  });
}
