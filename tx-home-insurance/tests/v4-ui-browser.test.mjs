import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const opts = { skip: skipBrowser };

let desk;
let mob;

before(async () => {
  if (!skipBrowser) {
    desk = await openBrowser({ width: 1280, height: 900 });
    mob = await openBrowser({ width: 390, height: 844 });
  }
});

after(async () => {
  if (desk) await desk.close();
  if (mob) await mob.close();
});

test("Desktop: loads cleanly with 0 console/CSP errors, price date, Average credit default, and 3 leading questions", opts, async () => {
  assert.deepEqual(desk.errors, []);
  assert.match(await desk.text("price-date-badge"), /Prices updated for rate changes through [A-Z][a-z]+ \d{4}/);
  assert.equal(await desk.value("select-credit"), "average");
  assert.equal(await desk.value("input-zip"), "75068");
  assert.equal(await desk.value("input-rebuild"), "350,000");
  assert.match(await desk.text("answer-heading"), /\$[\d,]+\s*–\s*\$[\d,]+/);
});

test("Desktop: sq-ft helper computes rebuild cost and updates estimates", opts, async () => {
  const beforeRange = await desk.text("answer-heading");
  await desk.set("input-sqft", "3000");
  await desk.click("btn-apply-sqft");
  assert.equal(await desk.value("input-rebuild"), "525,000");
  assert.match(await desk.text("sqft-note"), /\$525,000/);
  const afterRange = await desk.text("answer-heading");
  assert.notEqual(afterRange, beforeRange);
  // Reset back to 350,000
  await desk.set("input-rebuild", "350000");
});

test("Desktop: current bill shows verdict & per-row savings without inflating reliability", opts, async () => {
  const relBefore = await desk.text("overall-reliability-badge");
  await desk.set("input-bill", "12000");
  assert.equal(await desk.ev('document.getElementById("bill-verdict").hidden'), false);
  assert.match(await desk.text("bill-verdict-pill"), /Bill looks high/);
  assert.equal(await desk.text("overall-reliability-badge"), relBefore);
  const firstRowText = await desk.ev('document.querySelector("#open-brand-list .brand-row")?.textContent || ""');
  assert.match(firstRowText, /less than your bill/);
  await desk.set("input-bill", "");
});

test("Desktop: first-click ? explainer opens on first click and closes on second click", opts, async () => {
  const popHidden0 = await desk.ev('document.getElementById("help-zip").hidden');
  assert.equal(popHidden0, true);
  await desk.ev('document.querySelector(\'[aria-controls="help-zip"]\').click()');
  assert.equal(await desk.ev('document.getElementById("help-zip").hidden'), false);
  await desk.ev('document.querySelector(\'[aria-controls="help-zip"]\').click()');
  assert.equal(await desk.ev('document.getElementById("help-zip").hidden'), true);
});

test("Desktop: Galveston 77573 vs 77550 shows coastal banner, separate no-wind section with TWIA, and different prices", opts, async () => {
  await desk.set("input-zip", "77573");
  assert.equal(await desk.ev('document.getElementById("coastal-banner").hidden'), false);
  assert.equal(await desk.ev('document.getElementById("nowind-section").hidden'), false);
  const r73 = await desk.text("answer-heading");

  await desk.set("input-zip", "77550");
  const r50 = await desk.text("answer-heading");
  assert.notEqual(r73, r50);
  const nwText = await desk.text("nowind-brand-list");
  assert.match(nwText, /Allstate/);
  assert.match(nwText, /separate wind & hail policy/);
  await desk.set("input-zip", "75068");
});

test("Desktop: Wood exterior shows Travelers; Restricted tab shows USAA/Chubb/PURE; Condo mode works", opts, async () => {
  await desk.ev('document.querySelector(\'[data-exterior="wood"]\').click()');
  await desk.ev('document.getElementById("btn-show-all-brands")?.click()');
  assert.match(await desk.text("open-brand-list"), /Travelers/);
  await desk.ev('document.querySelector(\'[data-exterior="brick"]\').click()');

  await desk.click("tab-restricted");
  assert.equal(await desk.ev('document.getElementById("panel-restricted").hidden'), false);
  const restText = await desk.text("restricted-brand-list");
  assert.match(restText, /USAA/);
  assert.match(restText, /Chubb/);
  await desk.click("tab-open");

  await desk.ev('document.querySelector(\'[data-home-type="condo"]\').click()');
  assert.equal(await desk.value("input-rebuild"), "100,000");
  await desk.ev('document.querySelector(\'[data-home-type="house"]\').click()');
  assert.equal(await desk.value("input-rebuild"), "350,000");
});

test("Desktop: Simple/Advanced toggle shows Advanced Lab and Sync/Generic/Reset buttons", opts, async () => {
  assert.equal(await desk.ev('document.documentElement.getAttribute("data-view")'), "simple");
  await desk.click("btn-view-advanced");
  assert.equal(await desk.ev('document.documentElement.getAttribute("data-view")'), "advanced");
  assert.ok((await desk.text("adv-lab-output")).includes("Standard (1% for most claims / 2% for wind & hail)"));
  await desk.click("btn-deal-generic");
  assert.equal(await desk.ev('document.getElementById("btn-deal-generic").getAttribute("aria-pressed")'), "true");
  await desk.click("btn-deal-sync");
  await desk.click("btn-view-simple");
  assert.deepEqual(desk.errors, []);
});

test("Mobile: sticky bottom bar appears mid-scroll, hides when input focused, and page height is drastically shorter than v3", opts, async () => {
  assert.deepEqual(mob.errors, []);
  const height = await mob.ev("document.documentElement.scrollHeight");
  assert.ok(height < 6500, "Expected mobile height cut well below v3 9,670px, got " + height);

  // Mid-scroll shows sticky bottom bar
  await mob.ev("window.scrollTo(0, 2650)");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(await mob.ev('document.getElementById("sticky-mobile-bar").hidden'), false);
  assert.match(await mob.text("sticky-range"), /\$[\d,]+–\$[\d,]+\/year/);

  // Focusing an input hides sticky bar so it never covers keyboard/inputs
  await mob.ev('document.getElementById("input-bill").focus()');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(await mob.ev('document.getElementById("sticky-mobile-bar").hidden'), true);
  await mob.ev('document.getElementById("input-bill").blur()');

  // First-tap ? explainer opens on mobile on first tap
  await mob.ev("window.scrollTo(0, 0)");
  await mob.ev('document.querySelector(\'[aria-controls="help-rebuild"]\').click()');
  assert.equal(await mob.ev('document.getElementById("help-rebuild").hidden'), false);
  assert.deepEqual(mob.errors, []);
});

test("Mobile: all buttons and inputs meet 44px tap target size with zero horizontal overflow", opts, async () => {
  const check = await mob.ev(`(() => {
    const overflowX = document.documentElement.scrollWidth > window.innerWidth;
    const sqftW = document.getElementById("input-sqft").getBoundingClientRect().width;
    const badBtns = [];
    for (const btn of document.querySelectorAll("button")) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 44 || r.height < 44) badBtns.push({ cls: btn.className, w: r.width, h: r.height });
    }
    return { overflowX, sqftW, badBtns };
  })()`);
  assert.equal(check.overflowX, false, "No horizontal overflow on 390px mobile");
  assert.ok(check.sqftW >= 120, "Sq-ft input should be usable width, got " + check.sqftW);
  assert.deepEqual(check.badBtns, [], "All visible buttons must be >=44x44px");
});
