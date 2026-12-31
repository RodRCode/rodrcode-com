import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

test("Plain language across house, condo, wood, coastal, county-fallback, and advanced views", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  const banned = [
    /Coverage A/, /\bCov\.?\s*[A-F]\b/, /\bHO(?:[- ]?[A-Z0-9]){1,2}/, /\b\d+\/yr\b/, /\bHV-\d/, /\bHW-\d/, /\bHOM-\d/, /\bTXH\.\d/,
    /\bAOP\b/, /\bTWIA\b/, /\bTDI\b/, /\bOPIC\b/, /\bAM Best\b/, /\bN\/A\b/, /\bTX\b/,
    /perils/i, /relativit/i, /\bescrow\b/, /\$\d+[kM]\b/, /median error/
  ];
  try {
    await b.click("btn-view-advanced");
    await b.click("btn-more-home");
    await b.set("input-bill", "8500");
    for (const zip of ["75068", "77550", "79999"]) {
      await b.set("input-zip", zip);
      for (const home of ["house", "condo"]) {
        if ((await b.ev("document.querySelector('[data-home-type][aria-pressed=true]').dataset.homeType")) !== home) {
          await b.ev("document.querySelector('[data-home-type=" + home + "]').click()");
        }
        await b.ev("document.querySelector('[data-exterior=wood]').click()");
        await b.ev("document.getElementById('btn-show-all-brands')?.click(); document.querySelectorAll('details').forEach(d => d.open = true)");
        const text = await b.ev("(() => { const c=document.body.cloneNode(true); c.querySelectorAll('script,style').forEach(e=>e.remove()); const attrs=[...document.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap(e=>[e.getAttribute('aria-label'),e.getAttribute('title'),e.getAttribute('placeholder')]).filter(Boolean); return c.textContent+' '+attrs.join(' '); })()");
        for (const re of banned) assert.doesNotMatch(text, re, zip + " " + home + " shows " + re);
        assert.match(await b.text("assumptions-text"), home === "condo" ? /Assumptions: Condo policy,/ : /Assumptions: House \(standard policy\),/);
        const accuracy = await b.text("overall-reliability-note");
        assert.match(accuracy, /how closely the estimates match the state's own sample prices on held-out ZIP codes/);
        assert.match(accuracy, /not real quotes/);
      }
    }
    assert.match(await b.text("impact-def"), /Class 4 = the toughest hail-rated shingles/);
    assert.equal((await b.ev("document.body.textContent")).split("Texas Windstorm Insurance Association").length - 1, 1);
    assert.deepEqual(b.errors, []);
    assert.deepEqual(await b.ev("window.__csp"), []);
  } finally {
    await b.close();
  }
});

test("Mobile company rows keep names and prices from overlapping", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await b.set("input-zip", "77550");
    await b.set("input-bill", "8500");
    const bad = await b.ev("(() => [...document.querySelectorAll('#open-brand-list .brand-row, #nowind-brand-list .brand-row')].filter(row => { const n=row.querySelector('.brand-name-col').getBoundingClientRect(); const p=row.querySelector('.brand-price-col').getBoundingClientRect(); const r=row.getBoundingClientRect(); const overlap=n.left<p.right && p.left<n.right && n.top<p.bottom && p.top<n.bottom; return overlap || n.width<r.width*0.6 || p.right>r.right; }).length)()");
    assert.equal(bad, 0);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
  }
});
