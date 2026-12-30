import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const JARGON = [/\bHO-[A-Z0-9]/, /\bHV-3\b/, /\bCov\.?\s*A\b/i, /\bAOP\b/, /\bITV\b/, /\bVFF\b/, /\bRCV\b/, /\bACV\b/, /premium drivers?/i, /\bcalibrat/i, /policy form/i, /A\.M\. Best/];

async function key(b, k, code, vk) {
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, text: k === "Enter" ? "\r" : k === " " ? " " : undefined });
  await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
}

test("Plain-language pass: commas, no jargon, explainers, wind & hail choices", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    await t.test("money inputs and displayed numbers use thousands separators", async () => {
      for (const id of ["input-cov-a", "input-rebuild", "low-min-cov", "low-max-aop", "low-max-wh"]) {
        assert.match(await b.value(id), /^\d{1,3}(,\d{3})+$/, id);
      }
      await b.set("input-cov-a", "475000");
      assert.equal(await b.value("input-cov-a"), "475,000");
      await b.set("input-cov-a", "350000");
      const price = await b.text("summary-headline-value");
      assert.match(price, /\$\d{1,3},\d{3}/, price);
      const unformatted = await b.ev(`(() => {
        const clone = document.body.cloneNode(true);
        clone.querySelectorAll("script, style").forEach((e) => e.remove());
        const vals = [...document.querySelectorAll("input[data-money]")].map((e) => e.value).join(" ");
        const opts = [...document.querySelectorAll("option")].map((e) => e.textContent).join(" ");
        const text = clone.textContent + " " + vals + " " + opts;
        return (text.match(/(?<![\\d,.])\\$?\\d{4,}(?![\\d])/g) || []).filter((n) => !/^\\d{5}$/.test(n) || !/ZIP/i.test(n));
      })()`);
      const bad = unformatted.filter((n) => !/^(7\d{4}|8\d{4}|9\d{4})$/.test(n.replace("$", "")));
      assert.deepEqual(bad, [], "numbers of 4+ digits without commas");
      const opts = await b.ev("[...document.querySelectorAll('option')].map(o=>o.textContent).filter(t=>/\\$\\d{4,}/.test(t))");
      assert.deepEqual(opts, [], "dropdown amounts without commas");
    });

    await t.test("no raw abbreviations or jargon in visible text outside the glossary", async () => {
      for (const mode of ["btn-view-simple", "btn-view-advanced"]) {
        await b.click(mode);
        const found = await b.ev(`(() => {
          document.querySelectorAll("details").forEach((d) => { d.open = true; });
          const clone = document.body.cloneNode(true);
          clone.querySelectorAll("#glossary, script, style").forEach((e) => e.remove());
          const attrs = [...document.querySelectorAll("[aria-label],[title],[placeholder]")].filter((e) => !e.closest("#glossary")).map((e) => [e.getAttribute("aria-label"), e.getAttribute("title"), e.getAttribute("placeholder")].filter(Boolean).join(" ")).join(" ");
          const opts = [...document.querySelectorAll("option")].map((e) => e.textContent).join(" ");
          return clone.textContent + " " + attrs + " " + opts;
        })()`);
        for (const re of JARGON) assert.doesNotMatch(found, re, mode + " shows " + re);
      }
      assert.ok(await b.ev("!!document.getElementById('glossary') && /What these terms mean/.test(document.body.textContent)"));
    });

    await t.test("explainers open on tap and on keyboard, and are announced", async () => {
      const count = await b.ev("document.querySelectorAll('.info-btn').length");
      assert.ok(count >= 5, "expected several explainers, got " + count);
      const state = (i) => b.ev(`(() => { const btn = document.querySelectorAll('.info-btn')[${i}]; const pop = document.getElementById(btn.getAttribute('aria-controls')); return { expanded: btn.getAttribute('aria-expanded'), hidden: !pop || pop.hidden || pop.getClientRects().length === 0, text: pop ? pop.textContent.trim() : '', label: btn.getAttribute('aria-label') || '' }; })()`);
      for (let i = 0; i < count; i++) {
        const s = await state(i);
        assert.ok(s.label.length > 0, "explainer " + i + " needs an accessible name");
      }
      await b.ev("document.querySelectorAll('.info-btn')[0].click()");
      let s = await state(0);
      assert.equal(s.expanded, "true");
      assert.equal(s.hidden, false);
      assert.ok(s.text.length > 10);
      await b.ev("document.querySelectorAll('.info-btn')[0].click()");
      assert.equal((await state(0)).expanded, "false");

      await b.ev("document.querySelectorAll('.info-btn')[1].focus()");
      await key(b, "Enter", "Enter", 13);
      s = await state(1);
      assert.equal(s.expanded, "true", "Enter opens explainer");
      assert.equal(s.hidden, false);
      await key(b, "Escape", "Escape", 27);
      assert.equal((await state(1)).expanded, "false", "Escape closes explainer");

      await b.ev("document.querySelectorAll('.info-btn')[2].focus()");
      await key(b, " ", "Space", 32);
      s = await state(2);
      assert.equal(s.expanded, "true", "Space opens explainer");
      await key(b, "Escape", "Escape", 27);
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });

    await t.test("tapping a wind & hail amount updates the input, estimate, comparison, and lowest-price search", async () => {
      await b.ev("document.getElementById('btn-low-sync').click()");
      const before = {
        wh: await b.value("input-wh-ded"),
        price: await b.text("summary-headline-value"),
        cmp: await b.ev("document.getElementById('comparison-results') ? document.getElementById('comparison-results').textContent : document.body.textContent"),
        low: await b.text("lowest-results"),
        lowWh: await b.value("low-max-wh"),
      };
      const cells = await b.ev("[...document.querySelectorAll('#wh-sensitivity-grid [data-wh-choice]')].map(e=>({tag:e.tagName,choice:e.getAttribute('data-wh-choice')}))");
      assert.ok(cells.length >= 3);
      for (const c of cells) assert.equal(c.tag, "BUTTON");
      const target = cells.find((c) => c.choice !== before.wh);
      await b.ev("document.querySelector('#wh-sensitivity-grid [data-wh-choice=\"" + target.choice + "\"]').click()");
      assert.equal(await b.value("input-wh-ded"), target.choice);
      assert.notEqual(await b.text("summary-headline-value"), before.price);
      const cmp = await b.ev("document.getElementById('comparison-results') ? document.getElementById('comparison-results').textContent : document.body.textContent");
      assert.notEqual(cmp, before.cmp);
      assert.notEqual(await b.text("lowest-results"), before.low);
      assert.equal(await b.ev("document.querySelector('#wh-sensitivity-grid [data-wh-choice=\"" + target.choice + "\"]').getAttribute('aria-pressed')"), "true");
      assert.match(await b.text("wh-live"), /Wind & hail deductible set to/);
      assert.match(await b.ev("document.body.textContent"), /What changes your price/);
      assert.doesNotMatch(await b.ev("document.body.textContent"), /premium drivers/i);
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
