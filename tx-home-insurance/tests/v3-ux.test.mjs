import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

test("v3 UX & From-Scratch checks on mobile (390x844) and desktop (1280x900)", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await t.test("mobile first screen shows Step 1 inputs (ZIP first, Denton default 75068, credit up front)", async () => {
      assert.equal(await b.value("input-zip"), "75068");
      assert.equal(await b.value("input-county"), "Denton");
      const zipTop = await b.ev("document.getElementById('input-zip').getBoundingClientRect().top");
      const countyTop = await b.ev("document.getElementById('input-county-search').getBoundingClientRect().top");
      assert.ok(zipTop < 550, "ZIP input should appear on the first mobile screen, got top=" + zipTop);
      assert.ok(zipTop < countyTop, "ZIP input should come before County picker");
      assert.equal(await b.visible("input-credit"), true, "Credit level should be visible up front in Simple mode");
      assert.equal(await b.ev("document.getElementById('btn-low-reset')"), null, "Widest choices button must be removed");
    });

    await t.test("opening EVERY '?' explainer on 390px mobile wraps cleanly with zero horizontal overflow", async () => {
      await b.click("btn-view-advanced");
      const count = await b.ev("[...document.querySelectorAll('.info-btn')].filter(e => e.getClientRects().length > 0).length");
      assert.ok(count >= 10, "Expected at least 10 '?' explainers, got " + count);
      for (let i = 0; i < count; i++) {
        const res = await b.ev(
          "(() => {" +
          "const btn = [...document.querySelectorAll('.info-btn')].filter(e => e.getClientRects().length > 0)[" + i + "];" +
          "btn.click();" +
          "const pop = document.getElementById(btn.getAttribute('aria-controls'));" +
          "const pr = pop.getBoundingClientRect();" +
          "const br = btn.getBoundingClientRect();" +
          "const sw = document.documentElement.scrollWidth;" +
          "const iw = window.innerWidth;" +
          "btn.click();" +
          "return { sw, iw, popLeft: pr.left, popRight: pr.right, btnW: br.width, btnH: br.height, text: pop.textContent.trim().length };" +
          "})()"
        );
        assert.equal(res.sw, res.iw, "Explainer #" + i + " overflowed mobile viewport: scrollWidth=" + res.sw + " vs innerWidth=" + res.iw);
        assert.ok(res.popLeft >= 0 && res.popRight <= res.iw + 1, "Explainer #" + i + " outside viewport: " + JSON.stringify(res));
        assert.ok(res.btnW >= 44 && res.btnH >= 44, "Explainer #" + i + " tap target < 44x44: " + JSON.stringify(res));
        assert.ok(res.text > 10);
      }
      await b.click("btn-view-simple");
    });

    await t.test("invalid inputs reject updates, show stale banner, and never substitute values", async () => {
      await b.reset();
      const validPrice = await b.text("summary-headline-value");
      const validMarket = await b.text("market-range-heading");

      for (const [id, badVal] of [["input-cov-a", "-5000"], ["input-cov-a", "100000000"], ["input-year-built", "1850"], ["input-zip", "00000"]]) {
        await b.set(id, badVal);
        assert.equal(await b.visible("stale-results-banner"), true, id + "=" + badVal + " must show stale banner");
        assert.equal(await b.text("summary-headline-value"), validPrice, id + "=" + badVal + " must NOT change price");
        assert.equal(await b.text("market-range-heading"), validMarket, id + "=" + badVal + " must NOT change market range");
        await b.reset();
      }
    });

    await t.test("market range lead, price drivers, TWIA coastal windstorm note, and collapsed unvalidated section", async () => {
      await b.reset();
      assert.match(await b.text("market-range-heading"), /Homes like yours in Denton County typically pay \$[\d,]+–\$[\d,]+ a year/);
      assert.equal(await b.visible("twia-banner"), false, "TWIA banner hidden for inland Denton");
      assert.ok((await b.ev("document.querySelectorAll('#price-drivers-list .driver-item').length")) >= 2);
      assert.doesNotMatch(await b.ev("document.body.textContent"), /\$-/, "Never format negatives as '$-'");

      // Switch to Galveston -> auto-fills 77573, shows TWIA banner, labels wind-excluded insurers
      await b.set("input-county", "Galveston");
      assert.equal(await b.value("input-zip"), "77573");
      assert.equal(await b.visible("twia-banner"), true, "TWIA banner visible for Galveston");
      assert.match(await b.text("twia-banner-body"), /Texas Windstorm Insurance Association/);
      assert.match(await b.text("estimated-results"), /Wind & hail may need a separate policy/);
      // Desktop comparison table must also carry the wind label
      const deskWindCount = await b.ev("document.querySelectorAll('#estimated-results .est-table .pill-wind').length");
      assert.ok(deskWindCount >= 3, "Desktop table must show wind pills for coastal rows, got " + deskWindCount);

      // Unvalidated section starts collapsed and contains Travelers
      assert.equal(await b.ev("document.getElementById('unvalidated-group').open"), false);
      assert.match(await b.text("unvalidated-results"), /Travelers/);
    });

    await t.test("peril breakdown has no duplicate 'Extra living costs & other' line and zero jargon/CSP errors", async () => {
      await b.reset();
      await b.click("btn-view-advanced");
      const labels = await b.ev("[...document.querySelectorAll('#peril-breakdown .peril-row span')].map(e => e.textContent.trim())");
      const extraCount = labels.filter((l) => l === "Extra living costs & other").length;
      assert.ok(extraCount <= 1, "Duplicate 'Extra living costs & other' found: " + extraCount);
      const body = await b.ev("document.body.textContent");
      assert.doesNotMatch(body, /LMPIC|Quantum Home|ZIP code pricing|County average pricing|Validated Texas Insurer Comparison/);
      assert.match(body, /matched to state sample prices/i);

      // Encompass breakdown uses plain names (Base price, Wind & hail), never "Price part 1..12"
      await b.set("input-carrier", "model-08");
      for (let w = 0; w < 40; w++) {
        const cur = await b.ev("[...document.querySelectorAll('#peril-breakdown .peril-row span')].map(e => e.textContent.trim())");
        if (cur.some((l) => /Base price/i.test(l))) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const encLabels = await b.ev("[...document.querySelectorAll('#peril-breakdown .peril-row span')].map(e => e.textContent.trim())");
      assert.ok(encLabels.some((l) => /Base price/i.test(l)), "Encompass must show Base price, got " + JSON.stringify(encLabels));
      assert.ok(encLabels.every((l) => !/Price part/i.test(l)), "Encompass must not show Price part N, got " + JSON.stringify(encLabels));

      // Tap targets >= 44px: site nav links, expandable headings, and restricted-insurer checkbox label
      const tapChecks = await b.ev(`(() => {
        const out = [];
        for (const a of document.querySelectorAll('.site-header .nav a')) {
          out.push({ name: 'nav:' + a.textContent.trim(), h: Math.round(a.getBoundingClientRect().height) });
        }
        for (const s of document.querySelectorAll('.assumptions-details summary, .glossary-details summary, .unvalidated-details > summary')) {
          if (s.getClientRects().length > 0) out.push({ name: 'summary:' + s.textContent.trim().slice(0, 20), h: Math.round(s.getBoundingClientRect().height) });
        }
        const eligLbl = document.querySelector('label.filter-check');
        if (eligLbl && eligLbl.getClientRects().length > 0) out.push({ name: 'elig-check', h: Math.round(eligLbl.getBoundingClientRect().height) });
        return out;
      })()`);
      assert.ok(tapChecks.length >= 6, "Expected >= 6 tap target measurements");
      for (const tc of tapChecks) {
        assert.ok(tc.h >= 44, "Tap target " + tc.name + " is under 44px: " + tc.h + "px");
      }

      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
