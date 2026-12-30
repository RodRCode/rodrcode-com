import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import * as engine from "../engine/index.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(dir, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const picker = html.match(/<select id="active-carrier"[^>]*>([\s\S]*?)<\/select>/);
assert.ok(picker, "Carrier picker exists");
const options = [...picker[1].matchAll(/<option\s+value="([^"]+)"([^>]*)>([^<]*)<\/option>/g)]
  .map((m) => ({ id: m[1], selected: /\bselected\b/.test(m[2]), label: m[3].trim() }));
const defaultMatch = app.match(/const DEFAULT_INPUT = (\{[\s\S]*?\n\});/);
assert.ok(defaultMatch, "Default inputs exist");
const defaults = vm.runInNewContext("(" + defaultMatch[1] + ")");

test("Carrier picker offers every available detailed model in alphabetical order", () => {
  const models = fs.readdirSync(path.join(root, "data"))
    .map((f) => f.match(/^(model-\d+)\.json$/)?.[1])
    .filter(Boolean)
    .sort();
  const ids = options.map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length, "No duplicate picker options");
  assert.deepEqual([...ids].sort(), models);
  const labels = options.map((o) => o.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  assert.deepEqual(options.filter((o) => o.selected).map((o) => o.id), ["model-01"]);
  assert.match(app, /activeCarrierId: "model-01"/);
});

for (const option of options) {
  test(`Carrier picker option ${option.id} produces a finite premium at default inputs`, () => {
    assert.ok(app.includes('fetch("./data/' + option.id + '.json")'), "Picker model data is loaded by the app");
    const data = JSON.parse(fs.readFileSync(path.join(root, "data", option.id + ".json"), "utf8"));
    const factory = engine["createModel" + option.id.split("-")[1] + "Plugin"];
    assert.equal(typeof factory, "function");
    assert.ok(app.includes("createModel" + option.id.split("-")[1] + "Plugin("), "Picker model is registered by the app");
    const plugin = factory(data);
    assert.equal(plugin.id, option.id);

    const saved = app.match(/if \(parsed\.activeCarrierId && (\/.+\/)\.test\(parsed\.activeCarrierId\)\)/);
    assert.ok(saved, "Saved carrier validation exists");
    assert.ok(vm.runInNewContext(saved[1]).test(option.id), "Saved picker selection is restored");

    const input = structuredClone(defaults);
    const est = plugin.estimate(input);
    assert.equal(est.carrierId, option.id);
    assert.ok(Number.isFinite(est.total) && est.total > 0, `Invalid premium: ${est.total}`);
    assert.equal(est.mode, "uncalibrated_range");
    assert.ok(est.range);
    for (const value of [est.range.low, est.range.typical, est.range.high]) {
      assert.ok(Number.isFinite(value) && value > 0);
    }
    assert.ok(est.range.low <= est.range.typical && est.range.typical <= est.range.high);

    const calibration = { mode: "declarations", currentAnnualPremium: 5000, baselineInput: structuredClone(input) };
    const calibrated = plugin.estimate(input, calibration);
    assert.equal(calibrated.mode, "calibrated_declarations");
    assert.ok(Math.abs(calibrated.total - 5000) < 1, `Invalid calibrated premium: ${calibrated.total}`);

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
      const result = plugin.estimate(changed, cal);
      assert.ok(Number.isFinite(result.total) && result.total > 0);
      const curve = plugin.windHailSensitivity(changed, cal);
      assert.ok(curve.length > 0);
      for (const point of curve) assert.ok(Number.isFinite(point.total) && point.total > 0);
    }
  });
}
