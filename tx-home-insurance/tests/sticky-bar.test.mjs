import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

function findClearPhonePosition(below = false) {
  document.activeElement?.blur();
  const answer = document.getElementById("answer-section");
  const priceBar = document.getElementById("sticky-mobile-bar");
  const wasHidden = priceBar.hidden;
  priceBar.hidden = false;
  const barHeight = priceBar.getBoundingClientRect().height;
  priceBar.hidden = wasHidden;
  const controls = [...document.querySelectorAll(".est-main input:not([type=hidden]), .est-main select, .est-main textarea, .est-main button, .est-main summary, .est-main .check-item, .est-main .input-prefix-wrap")];
  const rects = controls.map(c => {
    const r = c.getBoundingClientRect();
    return { top: r.top + scrollY, bottom: r.bottom + scrollY, visible: r.width > 0 && r.height > 0 };
  }).filter(r => r.visible);
  const a = answer.getBoundingClientRect();
  const start = below ? Math.ceil(a.bottom + scrollY) : 0;
  const end = below ? document.documentElement.scrollHeight - innerHeight : Math.floor(a.top + scrollY - innerHeight);
  for (let y = end; y >= start; y -= 8) {
    const top = y + innerHeight - barHeight;
    if (!rects.some(r => r.bottom > top && r.top < y + innerHeight)) {
      window.scrollTo({ top: y, behavior: "instant" });
      window.dispatchEvent(new Event("scroll"));
      return true;
    }
  }
  throw new Error("No clear phone position found");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const [width, height] of [[1280, 900], [1440, 900], [390, 844]]) {
  test("Sticky price bar: both modes show and update it when the answer is out of view at " + width + "x" + height, { skip: skipBrowser, timeout: 120000 }, async () => {
    const b = await openBrowser({ width, height });
    const label = width + "px";
    const state = () => b.ev("(() => { const bar=document.getElementById('sticky-mobile-bar'); const r=bar.getBoundingClientRect(); return { shown:!bar.hidden && getComputedStyle(bar).display!=='none' && r.height>0, range:document.getElementById('sticky-range').textContent, status:document.getElementById('sticky-status').textContent, jump:document.getElementById('sticky-jump-btn').textContent }; })()");
    const top = () => b.ev(width <= 768 ? "(" + findClearPhonePosition.toString() + ")()" : "(() => { document.activeElement?.blur(); (window.innerWidth>768?document.body:window).scrollTo({top:0,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); })()");
    const scrollAnswer = () => b.ev("(() => { document.activeElement?.blur(); const a=document.getElementById('answer-section'); (window.innerWidth>768?document.body:window).scrollTo({top:a.getBoundingClientRect().top+(window.innerWidth>768?document.body.scrollTop:window.scrollY)-20,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); })()");
    const matches = async (msg) => {
      const s = await state();
      const answer = await b.ev("document.getElementById('answer-heading').textContent.replace(/\\s+/g,' ')");
      const values = answer.match(/\$[\d,]+/g) || [];
      assert.equal(s.range, "Homeowners: " + values[0] + "–" + values[1] + "/year", msg);
    };
    try {
      // Initial Simple mode load.
      if (width <= 768) {
        assert.equal((await state()).shown, false, label + " initial Simple bar leaves the rebuild cost field uncovered");
        await top();
        await sleep(100);
      }
      assert.equal((await state()).shown, true, label + " initial Simple bar");
      assert.equal((await state()).jump, "See estimate ↓");

      for (const mode of ["simple", "advanced", "simple", "advanced"]) {
        await top();
        await sleep(100);
        await b.click("btn-view-" + mode);
        const msg = label + " " + mode;
        if (width <= 768) await top();
        assert.equal((await state()).shown, true, msg + ": switching modes keeps the bar available");

        await b.set("input-rebuild", mode === "simple" ? "350000" : "925000");
        if (width <= 768) await top();
        assert.equal((await state()).shown, true, msg + ": rebuild change refreshes the bar");
        await matches(msg);
        const afterRebuild = (await state()).range;
        await b.set("select-deductible-preset", "high5", "change");
        await matches(msg);
        assert.notEqual((await state()).range, afterRebuild, msg + ": deductible updates the bar");
        await b.set("select-deductible-preset", "std", "change");
        await b.set("input-bill", "4500", "input");
        assert.match((await state()).status, /\$4,500 bill/);
        await b.set("input-bill", "", "input");
        assert.match((await state()).status, /^ZIP \d{5} · \d+ brands$/);

        await scrollAnswer();
        await sleep(120);
        assert.equal((await state()).shown, false, msg + ": hidden while the answer card is visible");

        // Past the answer card, the bar returns.
        await b.ev("(() => { const a=document.getElementById('answer-section'); const desktop=window.innerWidth>768; (desktop?document.body:window).scrollTo({top:desktop?a.getBoundingClientRect().bottom+document.body.scrollTop+100:document.documentElement.scrollHeight,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); })()");
        await sleep(120);
        assert.equal((await state()).shown, true, msg + ": visible below the answer card");

        // Flood options use the same overlap protection in every mode and size.
        await b.ev("(() => { const p=document.getElementById('flood-more-panel'); if(p.hidden) document.getElementById('btn-flood-more').click(); const desktop=window.innerWidth>768; (desktop?document.body:window).scrollTo({top:p.getBoundingClientRect().bottom+(desktop?document.body.scrollTop:window.scrollY)-window.innerHeight+20,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); })()");
        await sleep(120);
        const floodNearBottom = await b.ev("(() => { const p=document.getElementById('flood-more-panel').getBoundingClientRect(); return p.top<window.innerHeight && p.bottom>window.innerHeight-100; })()");
        assert.equal(floodNearBottom, true, msg + ": test positions flood options near the bottom");
        assert.equal((await state()).shown, width > 768, msg + ": flood options remain uncovered");
        await b.click("btn-flood-more");

        // At the very bottom, padding keeps the last content above the bar.
        await b.ev("(window.innerWidth>768?document.body:window).scrollTo({top:(window.innerWidth>768?document.body.scrollHeight:document.documentElement.scrollHeight),behavior:'instant'})");
        await sleep(150);
        const end = await b.ev("(() => { const bar=document.getElementById('sticky-mobile-bar'); const main=document.querySelector('.est-main'); return {padding:parseFloat(getComputedStyle(document.body).paddingBottom), scrollPadding:parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom), barTop:bar.getBoundingClientRect().top, barHeight:bar.getBoundingClientRect().height, mainBottom:main.getBoundingClientRect().bottom, hidden:bar.hidden, overflow:document.documentElement.scrollWidth>window.innerWidth || (window.innerWidth>768 && document.body.scrollWidth>document.body.clientWidth)}; })()");
        assert.ok(end.padding >= 100, msg + ": bottom padding " + end.padding);
        if (width > 768) {
          const clipped = await b.ev("(() => { const s=getComputedStyle(document.body); const bar=document.getElementById('sticky-mobile-bar'); return s.overflowY === 'auto' && Math.abs(document.body.getBoundingClientRect().bottom-bar.getBoundingClientRect().top)<1; })()");
          assert.ok(clipped, msg + ": desktop content ends above the price bar");
        } else {
          assert.ok(end.scrollPadding >= 100, msg + ": focus scrolling leaves room for the bar");
        }
        assert.equal(end.overflow, false, msg + ": no horizontal overflow");
        if (!end.hidden) assert.ok(end.mainBottom <= end.barTop + 1, msg + ": end of page stays above the bar " + JSON.stringify(end));
      }
      assert.deepEqual(b.errors, []);
      assert.deepEqual(await b.ev("window.__csp"), []);
    } finally {
      await b.close();
    }
  });
}
