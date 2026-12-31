import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

test("Each section opens and closes its own extra options", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  const sections = () => b.ev("[" + "...document.querySelectorAll('.section-disclosure')].map(d => { const btn=d.querySelector(':scope > button'); const panel=document.getElementById(btn?.getAttribute('aria-controls') || ''); return {key:d.dataset.section,type:btn?.type,expanded:btn?.getAttribute('aria-expanded'),visible:!!panel && panel.getClientRects().length>0,contained:!!panel && d.contains(panel)}; })");
  const expectOpen = async (openKeys) => {
    for (const s of await sections()) {
      const open = openKeys.includes(s.key);
      assert.equal(s.expanded, String(open), s.key + " expanded state");
      assert.equal(s.visible, open, s.key + " visibility");
      assert.equal(s.type, "button");
      assert.equal(s.contained, true);
    }
  };
  try {
    await b.reset();
    const keys = (await sections()).map((s) => s.key);
    await t.test("starts with every extra section closed", async () => {
      assert.deepEqual(keys, ["home", "coverage", "addons", "discounts", "calibration", "results", "comparison", "lowest"]);
      await expectOpen([]);
    });

    await t.test("each section button opens only its own section", async () => {
      for (const key of keys) {
        await b.click("toggle-" + key);
        await expectOpen([key]);
        assert.equal(await b.ev("document.documentElement.dataset.view"), "simple");
        assert.equal(await b.ev("document.getElementById('btn-view-simple').getAttribute('aria-pressed')"), "true");
        await b.click("toggle-" + key);
        await expectOpen([]);
      }
    });

    await t.test("section buttons work with the keyboard and preserve input values", async () => {
      await b.ev("document.getElementById('toggle-coverage').focus()");
      await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await expectOpen(["coverage"]);
      await b.set("input-rebuild", 420000);
      await b.set("input-liability", 500000);
      await b.click("toggle-addons");
      await b.set("end-slab", true);
      await b.click("toggle-calibration");
      await b.set("input-cal-premium", 4200);
      const before = await b.snapshot(false);
      for (const key of ["coverage", "addons", "calibration"]) await b.click("toggle-" + key);
      assert.deepEqual(await b.snapshot(false), before);
      await b.set("input-year-built", 2001);
      for (const key of ["coverage", "addons", "calibration"]) await b.click("toggle-" + key);
      const after = await b.snapshot(false);
      assert.equal(after["input-rebuild"], "420000");
      assert.equal(after["input-liability"], "500000");
      assert.equal(after["end-slab"], true);
      assert.equal(after["input-cal-premium"], "4200");
    });

    await t.test("global toggle opens every section and closes every section", async () => {
      await b.reset();
      await b.click("toggle-lowest");
      const before = await b.snapshot(false);
      await b.click("btn-view-advanced");
      await expectOpen(keys);
      assert.deepEqual(await b.snapshot(false), before);
      await b.click("toggle-comparison");
      await expectOpen(keys.filter((k) => k !== "comparison"));
      await b.click("btn-view-advanced");
      await expectOpen(keys);
      await b.click("btn-view-simple");
      await expectOpen([]);
      assert.deepEqual(await b.snapshot(false), before);
      assert.equal(await b.ev("document.documentElement.scrollWidth <= innerWidth"), true);
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
