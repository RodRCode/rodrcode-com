import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const controls = ["low-min-cov", "low-max-aop", "low-max-wh", "low-min-liab"];

test("Lowest-price search synchronization and preset buttons", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 1280 });
  const snap = () => b.ev("Object.fromEntries(" + JSON.stringify(controls) + ".map(id=>{const e=document.getElementById(id);return [id,e.hasAttribute('data-money')?e.value.replace(/,/g,''):e.value]}))");
  const cards = () => b.text("lowest-results");
  const coverages = () => b.ev("[...document.querySelectorAll('#lowest-results .carrier-card .pill, #lowest-results .group-shared .pill')].map(e=>e.textContent).filter(t=>t.startsWith('Dwelling coverage ')).map(t=>Number(t.replace(/[^0-9.]/g,'')))");
  const synced = async () => assert.match(await b.text("low-sync-status"), /Synced automatically with your home inputs above/);
  const detached = async () => assert.doesNotMatch(await b.text("low-sync-status"), /Synced automatically/);
  const main = async () => ({ inputs: await b.snapshot(), price: await b.text("summary-headline-value") });
  try {
    await t.test("starts synced in Simple and Advanced with labeled controls", async () => {
      assert.deepEqual(await snap(), { "low-min-cov": "350000", "low-max-aop": "3500", "low-max-wh": "3500", "low-min-liab": "300000" });
      for (const id of controls) assert.equal(await b.ev("document.getElementById('" + id + "').labels.length > 0"), true, id);
      await synced();
      assert.equal((await coverages()).length > 0, true);
      assert.ok((await coverages()).every((c) => c === 350000));
    });

    await t.test("auto-syncs Simple inputs and recalculates results", async () => {
      const before = await cards();
      await b.set("input-cov-a", 625000);
      await b.set("input-wh-ded", "$5,000");
      await b.set("input-year-built", 1995);
      await b.set("input-roof-age", 20);
      await b.set("input-credit", "average");
      const s = await snap();
      assert.equal(s["low-min-cov"], "625000");
      assert.equal(s["low-max-wh"], "5000");
      assert.equal(s["low-max-aop"], "6250");
      assert.notEqual(await cards(), before);
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 625000));

      await b.set("input-wh-ded", "5%");
      await b.set("input-aop-ded", "2%");
      for (const [id, value] of [["input-year-built", 1985], ["input-credit", "good"], ["input-county", "El Paso"]]) {
        const prev = await cards();
        await b.set(id, value);
        assert.notEqual(await cards(), prev, id + " reruns the search");
      }
      const syncedState = await snap();
      await b.click("btn-view-advanced");
      assert.deepEqual(await snap(), syncedState);
      await synced();
    });

    await t.test("auto-syncs Advanced coverage, deductibles, endorsements, and home details", async () => {
      await b.click("btn-view-advanced");
      await b.ev("document.querySelector('[data-cov-preset=\"750000\"]').click()");
      await b.set("input-liability", 1000000);
      await b.set("input-wh-ded", "2%");
      await b.set("input-aop-ded", "$10,000");
      assert.deepEqual(await snap(), { "low-min-cov": "750000", "low-max-aop": "10000", "low-max-wh": "15000", "low-min-liab": "1000000" });
      assert.ok((await coverages()).every((c) => c === 750000));

      for (const [id, value] of [["input-cov-c", 75], ["end-slab", true], ["end-waterDamage", true], ["end-earthquake", true], ["input-impact-class", 4], ["disc-claimsFree", false]]) {
        const prev = await cards();
        await b.set(id, value);
        assert.notEqual(await cards(), prev, id + " affects the search results");
      }
      await b.set("compare-include-elig", false);
      assert.doesNotMatch(await cards(), /USAA|Garrison/);
      await b.set("compare-include-elig", true);
      await synced();
    });

    await t.test("manual edits stop auto-sync and preserve custom values", async () => {
      const before = await cards();
      await b.set("low-min-cov", 900000);
      await detached();
      assert.match(await b.text("low-sync-status"), /your own choices/i);
      // Main dwelling is 750000; raising the minimum still requests at least 900000.
      const custom = await snap();
      for (const [id, value] of [["input-liability", 500000], ["input-year-built", 1980], ["end-mold", true], ["input-credit", "average"], ["input-carrier", "model-02"]]) {
        await b.set(id, value);
      }
      assert.deepEqual(await snap(), custom);
      await b.click("btn-view-simple");
      await b.set("input-cov-a", 450000);
      await b.click("btn-view-advanced");
      assert.deepEqual(await snap(), custom);
      await detached();
      assert.notEqual(await cards(), before);
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 900000));

      for (const [id, value] of [["low-max-aop", 12000], ["low-max-wh", 20000], ["low-min-liab", 300000]]) {
        await b.click("btn-low-sync");
        await synced();
        await b.set(id, value, id === "low-min-liab" ? "change" : "input");
        await detached();
        const c = await snap();
        assert.equal(c[id], String(value));
        await b.set("input-year-built", id === "low-max-aop" ? 1990 : 1991);
        assert.deepEqual(await snap(), c);
      }
    });

    await t.test("Sync copies current inputs and restores automatic syncing", async () => {
      await b.set("low-min-liab", 1000000);
      await b.set("input-cov-a", 450000);
      await b.set("input-liability", 500000);
      await b.set("input-aop-ded", "1%");
      await b.set("input-wh-ded", "2%");
      await b.click("btn-low-sync");
      await synced();
      assert.deepEqual(await snap(), { "low-min-cov": "450000", "low-max-aop": "4500", "low-max-wh": "9000", "low-min-liab": "500000" });
      assert.ok((await coverages()).every((c) => c === 450000));
      await b.set("input-cov-a", 550000);
      assert.equal((await snap())["low-min-cov"], "550000");
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 550000));
      await synced();
    });

    await t.test("Generic uses example defaults without changing main inputs", async () => {
      const beforeMain = await main();
      await b.click("btn-low-typical");
      assert.deepEqual(await snap(), { "low-min-cov": "350000", "low-max-aop": "3500", "low-max-wh": "7000", "low-min-liab": "300000" });
      assert.deepEqual(await main(), beforeMain);
      await detached();
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 350000));
      const generic = await snap();
      await b.click("btn-view-simple");
      await b.set("input-year-built", 1970);
      await b.set("input-cov-a", 500000);
      await b.click("btn-view-advanced");
      assert.deepEqual(await snap(), generic);

      // A generic preset still respects the floor for a much larger home.
      await b.set("input-cov-a", 1200000);
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c >= 600000));
      await b.click("btn-low-sync");
      await synced();
    });

    await t.test("Clear resets to the widest allowed range while enforcing coverage floors", async () => {
      await b.set("input-cov-a", 600000);
      const beforeMain = await main();
      await b.click("btn-low-reset");
      assert.deepEqual(await snap(), { "low-min-cov": "300000", "low-max-aop": "12000", "low-max-wh": "30000", "low-min-liab": "300000" });
      assert.deepEqual(await main(), beforeMain);
      await detached();
      assert.match(await b.text("low-sync-status"), /never less than/);
      assert.equal(await b.text("lowest-floor-pill"), "Lowest dwelling coverage shown: $300,000");
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 300000));
      assert.doesNotMatch(await cards(), /saves?\s+\d|savings|save \d+%/i);

      const cleared = await snap();
      await b.click("btn-view-simple");
      await b.set("input-cov-a", 900000);
      await b.click("btn-view-advanced");
      assert.deepEqual(await snap(), cleared);
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c >= 450000), "Clear cannot undercut the floor after the home changes");

      for (const low of [50000, 0, ""]) {
        await b.set("low-min-cov", low);
        assert.ok((await coverages()).length > 0);
        assert.ok((await coverages()).every((c) => c >= 450000), "manual value " + low);
      }
      await b.set("input-cov-a", 600000);
      await b.set("low-min-cov", 500000);
      assert.ok((await coverages()).every((c) => c === 500000));

      await b.click("btn-low-sync");
      await b.set("input-cov-a", 120000);
      await b.click("btn-low-reset");
      assert.equal((await snap())["low-min-cov"], "100000", "Absolute minimum floor is $100,000");
      assert.ok((await coverages()).length > 0);
      assert.ok((await coverages()).every((c) => c === 100000));

      await b.click("btn-low-sync");
      await synced();
      assert.equal((await snap())["low-min-cov"], "120000");
    });

    await t.test("buttons are accessible and fit mobile and desktop", async () => {
      if (!await b.visible("options-lowest")) await b.click("toggle-lowest");
      for (const width of [390, 1280]) {
        await b.viewport(width, width < 500 ? 844 : 900);
        const dims = await b.ev("[...document.querySelectorAll('.lowest-controls .btn-row button')].map(e=>{const r=e.getBoundingClientRect();return {id:e.id,text:e.textContent,type:e.type,width:r.width,height:r.height,left:r.left,right:r.right};})");
        assert.deepEqual(dims.map((d) => d.id), ["btn-low-sync", "btn-low-typical", "btn-low-reset"]);
        for (const d of dims) {
          assert.equal(d.type, "button");
          assert.ok(d.text.trim().length > 0);
          assert.ok(d.width >= 44 && d.height >= 44, JSON.stringify(d));
          assert.ok(d.left >= 0 && d.right <= width, JSON.stringify(d));
        }
        assert.equal(await b.ev("document.documentElement.scrollWidth <= innerWidth"), true);
      }
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
