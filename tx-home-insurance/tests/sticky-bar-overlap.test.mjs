import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

function scanPage() {
  document.activeElement?.blur();
  const bar = document.getElementById("sticky-mobile-bar");
  const answer = document.getElementById("answer-section");
  const sync = (y) => {
    window.scrollTo({ top: y, behavior: "instant" });
    window.dispatchEvent(new Event("scroll"));
  };
  sync(0);
  const initial = !bar.hidden;
  const rebuild = document.getElementById("input-rebuild");
  sync(rebuild.getBoundingClientRect().top + window.scrollY - window.innerHeight + 25);
  const overRebuild = !bar.hidden;

  for (const id of ["btn-more-home", "btn-even-more", "btn-flood-more"]) {
    const btn = document.getElementById(id);
    if (btn.getAttribute("aria-expanded") !== "true") btn.click();
  }
  document.getElementById("btn-group-coverage").click();
  document.querySelector('[data-home-type="condo"]').click();

  const controls = [...document.querySelectorAll(".est-main input:not([type=hidden]), .est-main select, .est-main textarea, .est-main button, .est-main .check-item, .est-main .input-prefix-wrap")];
  const problems = [];
  let shownAbove = 0, shownBelow = 0;
  const max = document.documentElement.scrollHeight;
  for (let y = 0; y <= max; y += 37) {
    sync(y);
    if (bar.hidden) continue;
    const a = answer.getBoundingClientRect();
    if (a.top > window.innerHeight - 60) shownAbove++;
    else shownBelow++;
    const r = bar.getBoundingClientRect();
    for (const c of controls) {
      const q = c.getBoundingClientRect();
      if (q.width > 0 && q.height > 0 && q.bottom > r.top && q.top < r.bottom && q.right > r.left && q.left < r.right) {
        if (problems.length < 12) problems.push({ y, control: c.id || c.className });
      }
    }
  }
  return { initial, overRebuild, problems, shownAbove, shownBelow };
}

for (const [width, height] of [[390, 844], [360, 640], [1280, 900]]) {
  test("Sticky price bar: phone avoids form controls throughout the page at " + width + "x" + height, { skip: skipBrowser, timeout: 120000 }, async () => {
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
          assert.equal(scan.overRebuild, true, msg + ": desktop behavior remains unchanged");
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
