import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const opts = { skip: skipBrowser, timeout: 120000 };
const GROUPS = ["coverage", "deductibles", "roof", "home", "discounts", "addons", "other"];

test("Advanced groups: topic buttons, per-section reset, changed summary, and new controls change estimates", opts, async () => {
  const b = await openBrowser();
  try {
    // Simple mode stays the three questions plus quick answer: groups are hidden until opened.
    assert.equal(await b.ev("document.getElementById('more-home-panel').hidden"), true);
    assert.equal(await b.ev("document.getElementById('even-more-panel').hidden"), true);
    assert.equal(await b.ev("document.getElementById('settings-changed').hidden"), true);

    await b.click("btn-more-home");
    await b.click("btn-even-more");
    for (const g of GROUPS) {
      assert.equal(await b.ev(`document.getElementById('even-more-panel').contains(document.getElementById('btn-group-${g}'))`), true, g + " button inside Even more details");
      assert.equal(await b.ev(`document.getElementById('group-${g}').hidden`), true, g + " collapsed by default");
      assert.equal(await b.ev(`document.querySelector('[data-reset-group=${g}]') !== null`), true, g + " has Reset this section");
    }
    await b.click("btn-group-coverage");
    assert.equal(await b.ev("document.getElementById('group-coverage').hidden"), false);
    assert.equal(await b.ev("document.getElementById('btn-group-coverage').getAttribute('aria-expanded')"), "true");

    await b.click("btn-view-advanced");
    for (const g of GROUPS) assert.equal(await b.ev(`document.getElementById('group-${g}').hidden`), true, "Advanced keeps " + g + " collapsed by default");
    await b.click("btn-view-simple");
    await sleep(1500);

    const rows = () => b.ev("[...document.querySelectorAll('#open-brand-list .brand-row, #restricted-brand-list .brand-row')].map(r => r.textContent.replace(/\s+/g,' ')).join('|')");
    await b.ev("document.getElementById('btn-show-all-brands')?.click()");
    await sleep(150);
    const start = await rows();
    const startRange = (await b.text("answer-heading")).trim();

    const cases = [
      ["select-liability", "1000000", "coverage"],
      ["select-medpay", "10000", "coverage"],
      ["select-other-structures", "30", "coverage"],
      ["select-loss-of-use", "40", "coverage"],
      ["chk-extended", true, "addons"],
      ["chk-equipment", true, "addons"],
      ["select-insured-share", "80", "other"],
      ["chk-bank", true, "other"],
      ["chk-vpp", true, "other"],
    ];
    for (const [id, v] of cases) {
      await b.set(id, v);
      await sleep(400);
      if (id === "select-medpay") {
        assert.equal(await b.text("settings-changed"), "1 setting changed from the standard home", "select-medpay registers as a changed setting");
      } else {
        assert.notEqual(await rows(), start, id + " changes company estimates");
      }
      await b.set(id, typeof v === "boolean" ? false : await b.ev(`document.getElementById('${id}').querySelector('option[selected]').value`));
      await sleep(250);
    }
    assert.equal(await rows(), start, "defaults restore estimates");

    await b.set("select-liability", "500000");
    await b.set("chk-extended", true);
    await sleep(400);
    assert.equal(await b.text("settings-changed"), "2 settings changed from the standard home");
    assert.match(await b.text("btn-group-coverage"), /1 changed/);
    assert.match(await b.text("btn-group-addons"), /1 changed/);
    assert.notEqual((await b.text("answer-heading")).trim(), startRange, "quick answer follows advanced changes");
    const sticky = await b.ev("document.getElementById('sticky-range') ? document.getElementById('sticky-range').textContent : ''");
    assert.ok(sticky.length > 0);

    await b.ev("document.querySelector('[data-reset-group=coverage]').click()");
    await sleep(300);
    assert.equal(await b.value("select-liability"), "300000");
    assert.equal(await b.ev("document.getElementById('chk-extended').checked"), true, "reset only touches its own section");
    assert.equal(await b.text("settings-changed"), "1 setting changed from the standard home");
    await b.ev("document.querySelector('[data-reset-group=addons]').click()");
    await sleep(300);
    assert.equal(await b.ev("document.getElementById('settings-changed').hidden"), true);
    assert.equal(await rows(), start);

    // URL and back button
    await b.set("select-medpay", "1000");
    await sleep(300);
    assert.match(await b.ev("location.search"), /medpay=1000/);
    await b.ev("history.back()");
    await sleep(500);
    assert.equal(await b.value("select-medpay"), "5000", "Back restores the previous medical payments choice");
    assert.equal(await b.ev("location.search"), "");
    await b.ev("history.forward()");
    await sleep(500);
    assert.equal(await b.value("select-medpay"), "1000", "Forward reapplies the choice");

    // Plain language and comma formatting on the new controls
    const text = await b.ev("document.getElementById('even-more-panel').textContent");
    assert.doesNotMatch(text, /Coverage [A-F]\b|HO-\d|\bAOP\b|TWIA|HO-14/);
    assert.match(text, /\$1,000,000/);
    assert.match(text, /Changes the estimate only for companies where we have detailed pricing/);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("Advanced groups: a shared link restores the new fields", opts, async () => {
  const b = await openBrowser();
  try {
    await b.send("Page.navigate", { url: b.url + "?liability=1000000&medpay=10000&other=30&living=40&extrarebuild=1&equipment=1&insured=80&bank=1&morepolicies=1" });
    await sleep(2500);
    assert.equal(await b.value("select-liability"), "1000000");
    assert.equal(await b.value("select-medpay"), "10000");
    assert.equal(await b.value("select-other-structures"), "30");
    assert.equal(await b.value("select-loss-of-use"), "40");
    assert.equal(await b.ev("document.getElementById('chk-extended').checked"), true);
    assert.equal(await b.ev("document.getElementById('chk-equipment').checked"), true);
    assert.equal(await b.value("select-insured-share"), "80");
    assert.equal(await b.ev("document.getElementById('chk-bank').checked"), true);
    assert.equal(await b.ev("document.getElementById('chk-vpp').checked"), true);
    assert.equal(await b.text("settings-changed"), "9 settings changed from the standard home");
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});

test("URL sync: typing an amount adds one history entry, and Back returns to the earlier amount", opts, async () => {
  const b = await openBrowser();
  try {
    await b.ev("window.__len0 = history.length");
    await b.ev("document.getElementById('input-rebuild').focus()");
    for (const v of ["4", "40", "400", "4000", "40000", "400000"]) {
      await b.ev("(()=>{const e=document.getElementById('input-rebuild'); e.value=" + JSON.stringify(v) + "; e.dispatchEvent(new Event('input',{bubbles:true}));})()");
    }
    await b.ev("document.getElementById('input-rebuild').blur()");
    await sleep(300);
    assert.equal(await b.ev("history.length - window.__len0"), 1, "typing adds one history entry");
    assert.match(await b.ev("location.search"), /rebuild=400000/);
    await b.ev("history.back()");
    await sleep(500);
    assert.equal(await b.value("input-rebuild"), "350,000");
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
