import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

function scanPage() {
  const desktop = window.innerWidth > 768;
  const scroller = desktop ? document.body : window;
  const position = () => desktop ? document.body.scrollTop : window.scrollY;
  document.activeElement?.blur();
  const bar = document.getElementById("sticky-mobile-bar");
  const answer = document.getElementById("answer-section");
  const sync = (y) => {
    scroller.scrollTo({ top: y, behavior: "instant" });
    window.dispatchEvent(new Event("scroll"));
  };
  sync(0);
  const initial = !bar.hidden;
  const rebuild = document.getElementById("input-rebuild");
  sync(rebuild.getBoundingClientRect().top + position() - window.innerHeight + 25);
  const overRebuild = !bar.hidden;

  for (const id of ["btn-more-home", "btn-even-more", "btn-flood-more"]) {
    const btn = document.getElementById(id);
    if (btn.getAttribute("aria-expanded") !== "true") btn.click();
  }
  document.getElementById("btn-group-coverage").click();
  document.querySelector('[data-home-type="condo"]').click();

  const controls = [...document.querySelectorAll(".est-main input:not([type=hidden]), .est-main select, .est-main textarea, .est-main button, .est-main summary, .est-main .check-item, .est-main .input-prefix-wrap")];
  const problems = [];
  let shownAbove = 0, shownBelow = 0;
  const max = desktop ? document.body.scrollHeight : document.documentElement.scrollHeight;
  for (let y = 0; y <= max; y += 37) {
    sync(y);
    if (bar.hidden) continue;
    const a = answer.getBoundingClientRect();
    if (a.top > window.innerHeight - 60) shownAbove++;
    else shownBelow++;
    const r = bar.getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    const clipped = desktop && ["auto", "scroll", "hidden"].includes(getComputedStyle(document.body).overflowY);
    if (desktop && (!clipped || Math.abs(body.bottom - r.top) >= 1) && problems.length < 12) {
      problems.push({ y, control: "desktop content area overlaps price bar" });
    }
    for (const c of controls) {
      const q = c.getBoundingClientRect();
      const visibleBottom = clipped ? Math.min(q.bottom, body.bottom) : q.bottom;
      if (q.width > 0 && q.height > 0 && visibleBottom > r.top && q.top < r.bottom && q.right > r.left && q.left < r.right) {
        if (problems.length < 12) problems.push({ y, control: c.id || c.className });
      }
    }
  }
  return { initial, overRebuild, problems, shownAbove, shownBelow };
}

for (const [width, height] of [[390, 844], [360, 640], [1280, 900], [1440, 900]]) {
  test("Sticky price bar: avoids form controls throughout the page at " + width + "x" + height, { skip: skipBrowser, timeout: 120000 }, async () => {
    const b = await openBrowser({ width, height });
    try {
      for (const mode of ["simple", "advanced"]) {
        await b.click("btn-view-" + mode);
        const scan = await b.ev("(" + scanPage.toString() + ")()");
        const msg = width + "x" + height + " " + mode;
        assert.ok(scan.shownAbove > 0 && scan.shownBelow > 0, msg + ": bar appears above and below the answer " + JSON.stringify(scan));
        if (width <= 768) {
          assert.equal(scan.overRebuild, false, msg + ": bar hides instead of covering rebuild cost");
          assert.deepEqual(scan.problems, [], msg + ": visible bar never covers a form control");
        } else {
          assert.equal(scan.initial, true, msg + ": desktop top shows bar in both modes");
          assert.equal(scan.overRebuild, true, msg + ": desktop keeps the price bar visible in its separate area");
          assert.deepEqual(scan.problems, [], msg + ": visible bar never covers a form control");

          for (const expanded of [false, true]) {
            const result = await b.ev("(() => { const t=document.getElementById('btn-more-home'); if ((t.getAttribute('aria-expanded') === 'true') !== " + expanded + ") t.click(); const y=t.getBoundingClientRect().top+document.body.scrollTop; document.body.scrollTo({top:y-innerHeight+20,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); const bar=document.getElementById('sticky-mobile-bar'); const clipped=bar.hidden || document.body.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top+1; t.scrollIntoView({block:'center',behavior:'instant'}); const r=t.getBoundingClientRect(); const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return {clipped, reachable:hit===t, bottom:r.bottom, barVisible:!bar.hidden, barTop:bar.getBoundingClientRect().top}; })()");
            assert.ok(result.clipped, msg + ": desktop details toggle is separated from the price bar");
            assert.ok(result.reachable, msg + ": home details toggle can be scrolled into view and clicked");
            if (result.barVisible) assert.ok(result.bottom <= result.barTop, msg + ": home details toggle is above the price bar");
          }
        }
        await b.ev("document.querySelector('[data-home-type=house]').click()");
      }
      assert.deepEqual(b.errors, []);
      assert.deepEqual(await b.ev("window.__csp"), []);
    } finally {
      await b.close();
    }
  });
}

test("Sticky price bar: desktop keyboard scrolling, jump links, and resizing", { skip: skipBrowser, timeout: 120000 }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  const key = async (key, code) => {
    const params = { key, code: key === " " ? "Space" : key, windowsVirtualKeyCode: code };
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", ...params });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", ...params });
    await new Promise((r) => setTimeout(r, 100));
  };
  try {
    await key("PageDown", 34);
    assert.ok(await b.ev("document.body.scrollTop > 0"), "Page Down scrolls the desktop page before clicking");
    await key("Home", 36);
    assert.equal(await b.ev("document.body.scrollTop"), 0);
    await key(" ", 32);
    assert.ok(await b.ev("document.body.scrollTop > 0"), "Space scrolls the desktop page");
    await key("Home", 36);

    await b.ev("document.getElementById('sticky-jump-btn').click()");
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await b.ev("location.hash"), "#answer-section");
    assert.equal(await b.ev("document.getElementById('sticky-mobile-bar').hidden"), true, "bar hides after jumping to the estimate");

    await b.ev("document.body.scrollTo({top:300,behavior:'instant'})");
    await new Promise((r) => setTimeout(r, 150));
    await b.viewport(390, 844);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await b.ev("Math.round(window.scrollY)"), 300, "resizing to phone keeps the scroll position");
    await b.viewport(1440, 900);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await b.ev("Math.round(document.body.scrollTop)"), 300, "resizing to desktop keeps the scroll position");
    assert.equal(await b.ev("document.body.scrollWidth > document.body.clientWidth"), false, "no horizontal overflow");
    assert.deepEqual(b.errors, []);
    assert.deepEqual(await b.ev("window.__csp"), []);
  } finally {
    await b.close();
  }
});

for (const width of [1280, 1440]) {
  test("Sticky price bar: initial desktop view shows the whole home details toggle at " + width + "x900", { skip: skipBrowser, timeout: 120000 }, async () => {
    const b = await openBrowser({ width, height: 900 });
    try {
      for (const sample of [true, false]) {
        if (!sample) await b.set("input-rebuild", "350000");
        for (const mode of ["simple", "advanced"]) {
          await b.click("btn-view-" + mode);
          const result = await b.ev("(() => { document.body.scrollTo({top:0,behavior:'instant'}); window.dispatchEvent(new Event('scroll')); const t=document.getElementById('btn-more-home').getBoundingClientRect(); const bar=document.getElementById('sticky-mobile-bar'); return {sampleVisible:!document.getElementById('sample-banner').hidden,top:t.top,bottom:t.bottom,barHidden:bar.hidden,barTop:bar.getBoundingClientRect().top}; })()");
          const msg = mode + (sample ? " with sample notice" : " without sample notice") + " " + JSON.stringify(result);
          assert.equal(result.sampleVisible, sample, msg);
          assert.equal(result.barHidden, false, msg);
          assert.ok(result.top >= 0 && result.bottom <= result.barTop, msg);
        }
      }
      assert.deepEqual(b.errors, []);
      assert.deepEqual(await b.ev("window.__csp"), []);
    } finally {
      await b.close();
    }
  });
}
