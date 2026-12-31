import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const html = fs.readFileSync(path.resolve(import.meta.dirname, "../index.html"), "utf8");
const KEY = "rodrcode_tx_ho_view_v1";
const simpleIds = ["input-zip", "input-county", "input-cov-a", "input-year-built", "input-roof-age", "input-wh-ded", "input-credit", "input-carrier"];
const visibleControl = (id) => (id === "input-county" || id === "input-carrier" ? id + "-search" : id);
const advancedIds = ["input-impact-class", "input-rebuild", "input-cov-c", "input-liability", "input-medpay", "end-earthquake", "disc-loyalty60Mo", "peril-breakdown"];

test("Simple/Advanced toggle markup is accessible and CSP-safe", () => {
  assert.match(html, /<html lang="en" data-view="simple">/, "Simple is the default view");
  assert.match(html, /<script src="\.\/view-init\.js"><\/script>/);
  const group = html.match(/<div class="view-toggle"[^>]*>/);
  assert.ok(group, "View toggle exists");
  assert.match(group[0], /role="group"/);
  assert.match(group[0], /aria-label="[^"]+"/);
  assert.match(html, /id="btn-view-simple"[^>]*aria-pressed="true"/);
  assert.match(html, /id="btn-view-advanced"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, /\sstyle="/);
  assert.doesNotMatch(html, /\son[a-z]+="/);
  for (const id of [...simpleIds, ...advancedIds.filter((id) => id.startsWith("input-"))]) {
    assert.match(html, new RegExp('<label for="' + id + '"'), id + " has a label");
  }
});

test("Simple/Advanced view toggle, persistence, and inputs preserved across switches", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  const mode = () => b.ev("document.documentElement.getAttribute('data-view')");
  const saved = () => b.ev("localStorage.getItem('" + KEY + "')");
  const state = async () => ({
    inputs: await b.snapshot(false),
    price: await b.text("summary-headline-value"),
    calibration: await b.text("stat-calibration"),
  });
  try {
    await t.test("defaults to Simple with only the major inputs, before results", async () => {
      assert.equal(await mode(), "simple");
      assert.ok([null, "simple"].includes(await saved()));
      assert.equal(await b.ev("document.getElementById('btn-view-simple').getAttribute('aria-pressed')"), "true");
      assert.equal(await b.ev("document.getElementById('btn-view-advanced').getAttribute('aria-pressed')"), "false");
      for (const id of [...simpleIds, "summary-headline-value"]) assert.equal(await b.visible(visibleControl(id)), true, id + " visible in Simple");
      for (const id of advancedIds) assert.equal(await b.visible(id), false, id + " hidden in Simple");
      const tops = await b.ev("['input-county-search','input-cov-a','summary-headline-value','compare-heading','lowest-heading'].map(id=>document.getElementById(id).getBoundingClientRect().top+scrollY)");
      assert.deepEqual(tops, [...tops].sort((x, y) => x - y));
      assert.equal(new Set(tops).size, tops.length);
      assert.equal(await b.ev("document.documentElement.scrollWidth <= innerWidth"), true);
      assert.equal(await b.ev("document.querySelector('.disclaimer-strip').getClientRects().length > 0"), true);
    });

    await t.test("Simple inputs drive the same state as the full form", async () => {
      const before = await b.text("summary-headline-value");
      await b.set("input-cov-a", 525000);
      await b.set("input-year-built", 1998);
      await b.set("input-roof-age", 3);
      await b.set("input-wh-ded", "2%");
      await b.set("input-credit", "average");
      await b.set("input-county", "Travis");
      await b.set("input-carrier", "model-02");
      const s = await b.snapshot();
      assert.equal(s["input-cov-a"], "525000");
      assert.equal(s["input-rebuild"], "525000");
      assert.equal(s["input-year-built"], "1998");
      assert.equal(s["input-roof-age"], "3");
      assert.equal(s["input-wh-ded"], "2%");
      assert.equal(s["input-credit"], "average");
      assert.notEqual(await b.text("summary-headline-value"), before);
      assert.match(await b.text("result-subtitle"), /State Farm.*Travis.*\$525,000/);
    });

    await t.test("switching to Advanced keeps Simple edits and reveals every control", async () => {
      const before = await state();
      await b.click("btn-view-advanced");
      assert.equal(await mode(), "advanced");
      assert.equal(await b.ev("document.getElementById('btn-view-advanced').getAttribute('aria-pressed')"), "true");
      assert.equal(await b.ev("document.getElementById('btn-view-simple').getAttribute('aria-pressed')"), "false");
      assert.equal(await saved(), "advanced");
      for (const id of [...simpleIds, ...advancedIds]) assert.equal(await b.visible(visibleControl(id)), true, id + " visible in Advanced");
      assert.deepEqual(await state(), before);
    });

    await t.test("Advanced edits survive switching back to Simple and forward again", async () => {
      const before = await b.text("summary-headline-value");
      await b.set("input-aop-ded", "2%");
      await b.set("input-impact-class", "4");
      await b.set("input-liability", "500000");
      await b.set("input-cov-c", "75");
      await b.set("end-slab", true);
      await b.set("disc-loyalty60Mo", true);
      await b.set("disc-claimsFree", false);
      assert.notEqual(await b.text("summary-headline-value"), before);
      await b.set("input-cal-premium", 5000);
      await b.click("btn-apply-cal");
      assert.match(await b.text("summary-headline-value"), /^\$5,000/);
      const advanced = await state();

      await b.click("btn-view-simple");
      assert.equal(await mode(), "simple");
      assert.equal(await saved(), "simple");
      for (const id of advancedIds) assert.equal(await b.visible(id), false, id + " hidden in Simple");
      assert.deepEqual(await state(), advanced);

      await b.click("btn-view-advanced");
      assert.deepEqual(await state(), advanced);
    });

    await t.test("the chosen view is remembered after reload", async () => {
      await b.reload();
      assert.equal(await mode(), "advanced");
      assert.equal(await saved(), "advanced");
      assert.equal(await b.visible("input-liability"), true);
      assert.equal(await b.ev("document.getElementById('btn-view-advanced').getAttribute('aria-pressed')"), "true");

      await b.click("btn-view-simple");
      await b.reload();
      assert.equal(await mode(), "simple");
      assert.equal(await saved(), "simple");
      assert.equal(await b.visible("input-liability"), false);

      await b.ev("localStorage.setItem('" + KEY + "','unexpected')");
      await b.reload();
      assert.equal(await mode(), "simple", "Unknown saved values fall back to Simple");
    });

    await t.test("toggle works from the keyboard", async () => {
      const key = async (name, code, vk, text) => {
        await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
        await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: vk });
      };
      await b.ev("document.getElementById('btn-view-simple').focus()");
      await key("Tab", "Tab", 9);
      assert.equal(await b.ev("document.activeElement.id"), "btn-view-advanced");
      await key("Enter", "Enter", 13, "\r");
      assert.equal(await mode(), "advanced");
      await b.ev("document.getElementById('btn-view-simple').focus()");
      await key(" ", "Space", 32, " ");
      assert.equal(await mode(), "simple");

      await b.ev("document.getElementById('btn-view-advanced').focus()");
      await key("Tab", "Tab", 9);
      assert.ok(["input-zip", "input-county-search"].includes(await b.ev("document.activeElement.id")), "Tab moves from the toggle to the first input");
    });

    await t.test("no console errors or CSP violations", async () => {
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
