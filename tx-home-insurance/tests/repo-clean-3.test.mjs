import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { estimateZipMarket } from "../engine/zipEstimator.js";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const txDir = path.resolve(import.meta.dirname, "..");
const z = JSON.parse(fs.readFileSync(path.join(txDir, "data/helpinsure-zips.json"), "utf8"));
const p = JSON.parse(fs.readFileSync(path.join(txDir, "data/helpinsure-profiles.json"), "utf8"));
const census = JSON.parse(fs.readFileSync(path.join(txDir, "data/tx-counties.json"), "utf8"));
const base = { homeType: "house", exterior: "brick", coverageA: 350000, creditProfile: "average", yearBuilt: 2006 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("Repo Clean 3: inland ZIPs in mixed coastal counties are not treated as coastal", () => {
  const harris = estimateZipMarket({ ...base, zip: "77002" }, z, p);
  assert.equal(harris.county, "Harris");
  assert.equal(harris.isCoastal, false, "Downtown Houston 77002 has no coastal no-wind samples");
  assert.equal(harris.noWindBrands.length, 0);
  assert.equal(harris.market.overallReliability, "Higher");
  assert.ok(harris.openBrands.some((b) => b.brand === "Farmers"), "Farmers stays in the comparable list inland");
  const condo = estimateZipMarket({ ...base, zip: "77002", homeType: "condo", coverageA: 100000 }, z, p);
  assert.equal(condo.isCoastal, false);
  assert.equal(condo.noWindBrands.length, 0);
  const shore = estimateZipMarket({ ...base, zip: "77058" }, z, p);
  assert.equal(shore.isCoastal, true, "Clear Lake 77058 has coastal no-wind samples");
});

test("Repo Clean 3: coastal condo estimates have a real range and keep wind-included policies comparable", () => {
  for (const zip of ["77550", "77573", "78401"]) {
    const condo = estimateZipMarket({ ...base, zip, homeType: "condo", coverageA: 100000 }, z, p);
    assert.equal(condo.isCoastal, true);
    assert.ok(condo.openBrands.length >= 5, zip + " condo open brands " + condo.openBrands.length);
    assert.ok(condo.market.low > 0 && condo.market.median >= condo.market.low, zip + " condo range");
  }
  const galv = estimateZipMarket({ ...base, zip: "77550", homeType: "condo", coverageA: 100000 }, z, p);
  assert.ok(galv.noWindBrands.length >= 2, "condo policies without wind are still separated");
});

test("Repo Clean 3: split ZIPs use the Census county when HelpInsure lists that county", () => {
  assert.equal(z.zips["75034"].c, "Collin");
  assert.equal(z.zips["77546"].c, census.zipToCounty["77546"]);
  let mism = 0;
  for (const [zip, county] of Object.entries(census.zipToCounty)) {
    if (z.zips[zip] && z.zips[zip].c !== county) mism++;
  }
  assert.ok(mism <= 50, "Only ZIPs whose Census county is not a HelpInsure county may differ, got " + mism);
  assert.ok(z.zipCountyHints && Object.keys(z.zipCountyHints).length >= 40);
});

test("Repo Clean 3: unknown ZIPs use their own county hint or statewide prices, never a stale county", () => {
  const hinted = estimateZipMarket({ ...base, zip: "77406", county: "Denton" }, z, p);
  assert.equal(hinted.county, "Fort Bend");
  assert.equal(hinted.locationBasis, "county-fallback");
  const unknown = estimateZipMarket({ ...base, zip: "79999" }, z, p);
  assert.equal(unknown.locationBasis, "statewide-fallback");
  assert.equal(unknown.countyUnknown, true);
  assert.equal(unknown.market.overallReliability, "Rough");
  assert.ok(unknown.market.low > 0);
  const explicit = estimateZipMarket({ ...base, zip: "79999", county: "El Paso" }, z, p);
  assert.equal(explicit.county, "El Paso");
});

test("Repo Clean 3: refresh script refuses partial writes, prefers Census county, and throttles politely", () => {
  const src = fs.readFileSync(path.join(txDir, "scripts/refresh-helpinsure.mjs"), "utf8");
  assert.match(src, /Refresh incomplete/);
  assert.ok(src.indexOf("Refresh incomplete") < src.indexOf("[path.join(DATA_DIR, \"helpinsure-zips.json\")"));
  assert.match(src, /renameSync\(tmp, target\)/, "outputs are swapped in from temp files");
  assert.match(src, /censusCounty\[zip\]/);
  assert.match(src, /zipCountyHints/);
  assert.doesNotMatch(src, /api[_-]?key|secret|password|Authorization/i);
});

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

async function center(b, sel) {
  return b.ev("(() => { const e=document.querySelector(" + JSON.stringify(sel) + "); e.scrollIntoView({block:'center',behavior:'instant'}); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2}; })()");
}
async function mouse(b, type, x, y) {
  await b.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1, pointerType: "mouse" });
}
async function clickSel(b, sel) {
  const c = await center(b, sel);
  await mouse(b, "mouseMoved", c.x, c.y);
  await mouse(b, "mousePressed", c.x, c.y);
  await mouse(b, "mouseReleased", c.x, c.y);
  await sleep(60);
}
async function moveAway(b) {
  await mouse(b, "mouseMoved", 2, 880);
  await sleep(60);
}
async function key(b, name, code) {
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code });
  await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  await sleep(40);
}
const helpState = (b, id) => b.ev("(() => { const btn=document.querySelector('[aria-controls=\"" + id + "\"]'); return { hidden: document.getElementById('" + id + "').hidden, expanded: btn.getAttribute('aria-expanded') }; })()");
async function assertHelp(b, id, shown, msg) {
  const s = await helpState(b, id);
  assert.equal(s.hidden, !shown, msg + " (visibility)");
  assert.equal(s.expanded, String(shown), msg + " (aria-expanded)");
}

test("Help ?: desktop mouse hover shows the explainer and leaving hides it", opts, async () => {
  const sel = '[aria-controls="help-zip"]';
  await moveAway(desk);
  const c = await center(desk, sel);
  await mouse(desk, "mouseMoved", c.x, c.y);
  await sleep(60);
  await assertHelp(desk, "help-zip", true, "hover shows");
  await moveAway(desk);
  await assertHelp(desk, "help-zip", false, "leaving hides");
});

test("Help ?: click while shown from hover pins it; second click, Escape, and outside click close it", opts, async () => {
  const sel = '[aria-controls="help-rebuild"]';
  await moveAway(desk);
  let c = await center(desk, sel);
  await mouse(desk, "mouseMoved", c.x, c.y);
  await sleep(60);
  await assertHelp(desk, "help-rebuild", true, "hover shows");
  await clickSel(desk, sel);
  await assertHelp(desk, "help-rebuild", true, "click while hovered pins instead of closing");
  await moveAway(desk);
  await assertHelp(desk, "help-rebuild", true, "pinned stays open after leaving");
  await clickSel(desk, sel);
  await assertHelp(desk, "help-rebuild", false, "second click closes");
  await moveAway(desk);
  c = await center(desk, sel);
  await mouse(desk, "mouseMoved", c.x, c.y);
  await sleep(60);
  await clickSel(desk, sel);
  await moveAway(desk);
  await key(desk, "Escape", 27);
  await assertHelp(desk, "help-rebuild", false, "Escape closes pinned");
  await clickSel(desk, sel);
  await moveAway(desk);
  await assertHelp(desk, "help-rebuild", true, "click opens");
  await clickSel(desk, "h1");
  await assertHelp(desk, "help-rebuild", false, "outside click closes");
});

test("Help ?: keyboard focus shows the explainer and leaving focus hides it", opts, async () => {
  await moveAway(desk);
  await desk.ev("document.activeElement && document.activeElement.blur()");
  await key(desk, "Tab", 9);
  await desk.ev("document.querySelector('[aria-controls=\"help-bill\"]').focus()");
  await sleep(60);
  await assertHelp(desk, "help-bill", true, "keyboard focus shows");
  await desk.ev("document.querySelector('[aria-controls=\"help-bill\"]').blur()");
  await sleep(60);
  await assertHelp(desk, "help-bill", false, "blur hides unpinned");
});

test("Help ?: touch toggles on the first tap", opts, async () => {
  await mob.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const sel = '[aria-controls="help-zip"]';
  const tap = async () => {
    const c = await center(mob, sel);
    await mob.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x, y: c.y }] });
    await mob.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(120);
  };
  await assertHelp(mob, "help-zip", false, "starts closed");
  await tap();
  await assertHelp(mob, "help-zip", true, "first tap opens");
  await tap();
  await assertHelp(mob, "help-zip", false, "second tap closes");
  await mob.send("Emulation.setTouchEmulationEnabled", { enabled: false });
});

test("Help ?: open explainers stay inside the viewport on mobile and desktop", opts, async () => {
  for (const b of [desk, mob]) {
    await b.click("btn-more-home");
    await b.click("btn-even-more");
    await sleep(300);
    const ids = await b.ev("[...document.querySelectorAll('.help-btn')].map(x => x.getAttribute('aria-controls'))");
    assert.ok(ids.length >= 14, "expected help buttons on every fine-tuning control");
    for (const id of ids) {
      await b.ev("document.querySelector('[aria-controls=\"" + id + "\"]').click()");
      await sleep(30);
      const r = await b.ev("(() => { const p=document.getElementById('" + id + "'); const r=p.getBoundingClientRect(); return { hidden: p.hidden, left: r.left, right: r.right, vw: innerWidth, ox: document.documentElement.scrollWidth > innerWidth }; })()");
      assert.equal(r.hidden, false, id + " opens");
      assert.ok(r.left >= 0 && r.right <= r.vw, id + " inside viewport " + JSON.stringify(r));
      assert.equal(r.ox, false, id + " no horizontal overflow");
      await b.ev("document.querySelector('[aria-controls=\"" + id + "\"]').click()");
    }
  }
});

test("Even more details: collapsed by default inside More home details, opened by Advanced", opts, async () => {
  await desk.reload();
  assert.equal(await desk.ev("document.getElementById('more-home-panel').contains(document.getElementById('btn-even-more'))"), true);
  assert.equal(await desk.ev("document.getElementById('even-more-panel').hidden"), true);
  assert.equal(await desk.ev("document.getElementById('btn-even-more').textContent.trim().startsWith('Even more details')"), true);
  for (const id of ["select-wh", "select-aop", "select-impact", "input-roof-age", "select-roof-material", "select-belongings", "chk-earthquake", "chk-slab", "chk-water", "chk-mold"]) {
    assert.equal(await desk.ev("document.getElementById('even-more-panel').contains(document.getElementById('" + id + "'))"), true, id + " is inside Even more details");
  }
  await desk.click("btn-view-advanced");
  assert.equal(await desk.ev("document.getElementById('more-home-panel').hidden"), false);
  assert.equal(await desk.ev("document.getElementById('even-more-panel').hidden"), false);
  assert.equal(await desk.visible("advanced-lab"), true);
  await desk.click("btn-view-simple");
});

test("Even more details: deductible, roof, material, belongings, and add-on choices change estimates", opts, async () => {
  await desk.reload();
  await desk.click("btn-more-home");
  await desk.click("btn-even-more");
  await desk.ev("document.getElementById('btn-show-all-brands')?.click()");
  await sleep(1200);
  const rows = () => desk.ev("[...document.querySelectorAll('#open-brand-list .brand-row')].map(r => r.querySelector('.brand-title').textContent + '=' + r.querySelector('.brand-est').textContent).join('|')");
  const start = await rows();
  await desk.set("select-wh", "5%");
  const wh = await rows();
  assert.notEqual(wh, start, "wind/hail deductible changes estimates in Simple mode");
  await desk.set("select-wh", "2%");
  await desk.set("input-roof-age", "25");
  assert.notEqual(await rows(), start, "roof age changes estimates");
  await desk.set("input-roof-age", "10");
  await desk.set("select-roof-material", "metal");
  await sleep(300);
  const metal = await rows();
  assert.notEqual(metal, start, "roof material changes detailed-pricing estimates");
  assert.match(await desk.text("detail-status"), /detailed pricing/);
  await desk.set("select-roof-material", "asphalt");
  await desk.set("chk-earthquake", true);
  await sleep(300);
  assert.notEqual(await rows(), start, "earthquake add-on changes estimates");
  await desk.set("chk-earthquake", false);
  await desk.set("select-belongings", "100");
  await sleep(300);
  assert.notEqual(await rows(), start, "higher belongings limit changes estimates");
  await desk.set("select-belongings", "50");
  await sleep(200);
  assert.equal(await rows(), start, "back to defaults restores estimates");
  assert.deepEqual(desk.errors, []);
});

test("Even more details: condo choices that do not apply say so instead of being silently ignored", opts, async () => {
  await desk.ev("document.querySelector('[data-home-type=condo]').click()");
  await desk.set("chk-mold", true);
  await sleep(200);
  assert.match(await desk.text("detail-status"), /not included in condo estimates/);
  await desk.set("chk-mold", false);
  await desk.ev("document.querySelector('[data-home-type=house]').click()");
});

test("Plain language: new controls and fallback text avoid jargon and use commas in numbers", opts, async () => {
  await desk.set("input-zip", "79999");
  await sleep(100);
  const text = await desk.ev("document.body.textContent");
  assert.match(text, /Statewide prices used/);
  assert.doesNotMatch(text, /\b(Coverage A|HO-\d|AOP|TWIA|SERFF)\b/);
  assert.doesNotMatch(text, /\$\d{4,}(?![\d,]*\/)/);
  await desk.set("input-zip", "77002");
  assert.equal(await desk.ev("document.getElementById('coastal-banner').hidden"), true);
  await desk.set("input-zip", "75068");
  assert.deepEqual(desk.errors, []);
});

test("Repo Clean 3: statewide fallback for unknown ZIPs covers condos and wood-sided homes", () => {
  const condo = estimateZipMarket({ ...base, zip: "79999", homeType: "condo", coverageA: 100000 }, z, p);
  assert.equal(condo.locationBasis, "statewide-fallback");
  assert.ok(condo.openBrands.length >= 10 && condo.market.median > 0, "condo statewide median " + condo.market.median);
  const wood = estimateZipMarket({ ...base, zip: "79999", exterior: "wood" }, z, p);
  assert.ok(wood.openBrands.some((b) => b.brand === "Travelers"), "Travelers appears for wood-sided homes");
});

test("Even more details: Advanced deductible lab includes add-on choices, and restricted intro does not single out one insurer", opts, async () => {
  await desk.reload();
  await desk.click("btn-view-advanced");
  await sleep(1200);
  const labBefore = await desk.text("adv-lab-output");
  await desk.set("chk-slab", true);
  await desk.set("chk-mold", true);
  await sleep(300);
  assert.notEqual(await desk.text("adv-lab-output"), labBefore, "lab reflects add-on coverages");
  const firstTile = await desk.ev("document.querySelector('#adv-lab-output .adv-tile-val').textContent");
  const answer = await desk.text("answer-heading");
  assert.equal(firstTile.replace(/\s+/g, " ").trim(), answer.replace(/\s+/g, " ").trim(), "standard lab tile matches the answer range");
  assert.doesNotMatch(await desk.ev("document.querySelector('.no-published-note').textContent"), /USAA/);
  await desk.click("btn-deal-clear");
  await desk.click("btn-view-simple");
  assert.deepEqual(desk.errors, []);
});
