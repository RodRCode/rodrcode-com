import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const KEYS = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9 };
const manifest = JSON.parse(fs.readFileSync(new URL("../data/manifest.json", import.meta.url), "utf8"));
const Q = JSON.stringify;

test("Searchable insurer and county dropdowns and fewer repeated labels", { skip: skipBrowser }, async (t) => {
  const b = await openBrowser({ width: 390, height: 844 });
  const settle = () => new Promise((r) => setTimeout(r, 250));
  const key = async (k) => {
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: KEYS[k], ...(k === "Enter" ? { text: "\r" } : {}) });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: KEYS[k] });
  };
  const county = "input-county-search";
  const carrier = "input-carrier-search";
  const compare = "compare-search";
  const info = (id) => b.ev("(" + function (id) {
    const e = document.getElementById(id);
    const c = e.closest(".combo");
    const list = document.getElementById(e.getAttribute("aria-controls"));
    return {
      role: e.getAttribute("role"),
      expanded: e.getAttribute("aria-expanded"),
      value: e.value,
      placeholder: e.placeholder,
      active: e.getAttribute("aria-activedescendant"),
      activeText: document.getElementById(e.getAttribute("aria-activedescendant") || "")?.textContent || "",
      labels: [...e.labels].map((l) => l.textContent.trim()),
      options: list.hidden ? [] : [...list.querySelectorAll('[role="option"]')].map((o) => o.firstElementChild.textContent.trim()),
      empty: c.querySelector(".combo-empty").hidden ? "" : c.querySelector(".combo-empty").textContent,
    };
  }.toString() + ")(" + Q(id) + ")");
  const open = (id) => b.ev("(() => { const e=document.getElementById(" + Q(id) + "); e.focus(); e.click(); })()");
  const type = async (id, text) => {
    if ((await info(id)).expanded !== "true") await open(id);
    await b.ev("(() => { const e=document.getElementById(" + Q(id) + "); e.focus(); e.select(); })()");
    await b.send("Input.insertText", { text });
  };
  const prices = () => b.ev(`({
    price: document.getElementById("summary-headline-value").textContent,
    subtitle: document.getElementById("result-subtitle").textContent,
    compare: document.getElementById("detailed-results").textContent + document.getElementById("estimated-results").textContent,
    lowest: document.getElementById("lowest-results").textContent
  })`);

  try {
    await t.test("keeps defaults and labels every picker as an accessible combobox", async () => {
      const c = await info(county);
      const i = await info(carrier);
      const f = await info(compare);
      assert.equal(c.value, "Denton County");
      assert.match(i.value, /^Liberty Mutual/);
      assert.equal(c.placeholder, "Type to search counties…");
      assert.equal(i.placeholder, "Type to search insurers…");
      assert.equal(f.placeholder, "Type to search insurers…");
      for (const x of [c, i, f]) {
        assert.equal(x.role, "combobox");
        assert.equal(x.expanded, "false");
        assert.equal(x.labels.length, 1);
      }
      await open(county);
      assert.equal((await info(county)).options.length, 254);
      await key("Escape");
      assert.equal((await info(county)).expanded, "false");
      assert.equal((await info(county)).value, "Denton County");
    });

    await t.test("filters anywhere in the name, ignoring case", async () => {
      await type(carrier, "LIB");
      let x = await info(carrier);
      assert.ok(x.options.some((o) => o.startsWith("Liberty Mutual")));
      assert.ok(x.options.length < 28);
      assert.ok(x.options.every((o) => o.toLowerCase().includes("lib")));
      await type(carrier, "mutual");
      x = await info(carrier);
      assert.ok(x.options.some((o) => o.startsWith("Liberty Mutual")));
      await key("Escape");

      await type(county, "fOrT");
      x = await info(county);
      assert.ok(x.options.includes("Fort Bend County"));
      assert.ok(x.options.every((o) => o.toLowerCase().includes("fort")));
      await type(county, "bend");
      assert.deepEqual((await info(county)).options, ["Fort Bend County"]);
      await key("Escape");

      await type(compare, "lib");
      assert.ok((await info(compare)).options.includes("Liberty Mutual (LMPIC / Peerless)"));
      assert.match(await b.text("detailed-results"), /Liberty Mutual/);
      await b.click("btn-reset-compare-filters");
      await b.set("compare-form-filter", "ho3-equivalent", "change");
      await settle();
    });

    await t.test("shows No matches and leaves the selection unchanged", async () => {
      const before = await prices();
      for (const id of [county, carrier, compare]) {
        await type(id, "zzzz-nothing");
        const x = await info(id);
        assert.deepEqual(x.options, []);
        assert.match(x.empty, /No matches/);
        await key("Enter");
        await key("Escape");
      }
      assert.equal(await b.value("input-county"), "Denton");
      await b.click("btn-reset-compare-filters");
      await b.set("compare-form-filter", "ho3-equivalent", "change");
      assert.match((await info(carrier)).value, /^Liberty Mutual/);
      assert.equal((await prices()).price, before.price);
    });

    await t.test("keyboard selection changes county, prices, comparison, and lowest prices", async () => {
      const before = await prices();
      await type(county, "fort");
      assert.match((await info(county)).activeText, /Fort Bend/);
      await type(county, "a");
      const first = await info(county);
      await key("ArrowDown");
      assert.notEqual((await info(county)).active, first.active);
      await key("ArrowUp");
      assert.equal((await info(county)).active, first.active);

      await type(county, "galveston");
      await key("Enter");
      await settle();
      assert.equal(await b.value("input-county"), "Galveston");
      const after = await prices();
      assert.notEqual(after.price, before.price);
      assert.notEqual(after.compare, before.compare);
      assert.notEqual(after.lowest, before.lowest);
      assert.equal((await info(county)).value, "Galveston County");
      assert.equal((await info(county)).expanded, "false");
      assert.match(after.subtitle, /Galveston County/);
    });

    await t.test("choosing an insurer updates prices; comparison filter and ZIP still work", async () => {
      await b.set("input-county", "Denton", "change");
      const before = await prices();
      await type(carrier, "travelers");
      await key("Enter");
      await settle();
      const after = await prices();
      assert.match(after.subtitle, /^Travelers/);
      assert.notEqual(after.price, before.price);
      assert.notEqual(after.compare, before.compare);
      assert.match((await info(carrier)).value, /^Travelers/);

      await type(compare, "travelers");
      await b.ev("[...document.querySelectorAll('#compare-search-listbox [role=option]')].find(o => o.dataset.value.startsWith('Travelers')).click()");
      await settle();
      assert.match(await b.value("compare-search"), /^Travelers/);
      assert.equal((await info(compare)).expanded, "false");
      await b.click("btn-reset-compare-filters");

      await b.set("input-zip", "77550");
      assert.equal((await info(county)).value, "Galveston County");
      await b.set("input-zip", "76201");
      assert.equal((await info(county)).value, "Denton County");

      await type(county, "el paso");
      await b.ev("[...document.querySelectorAll('#input-county-listbox [role=option]')].find(o => o.dataset.value === 'El Paso').click()");
      assert.equal(await b.value("input-county"), "El Paso");
      assert.equal(await b.value("input-zip"), "");
      assert.notEqual(await b.text("lowest-results"), after.lowest);
    });

    await t.test("insurer selection keeps the lowest-price search in sync", async () => {
      await b.reset();
      const basic = manifest.models.find((m) => m.formGroup === "HO-A");
      await b.set("compare-form-filter", "same", "change");
      const before = await b.text("lowest-results");
      await type(carrier, basic.name);
      await key("Enter");
      await settle();
      assert.match(await b.text("result-subtitle"), new RegExp("^" + basic.name.replace(/[.*+?^$()|[\]{}]/g, "\$&")));
      assert.notEqual(await b.text("lowest-results"), before);
      assert.match(await b.text("lowest-results"), /Basic policy/);
      assert.match(await b.text("low-sync-status"), /Synced automatically/);
    });

    await t.test("fits a phone screen and keeps the dwelling help button beside its label", async () => {
      await b.reset();
      await open(county);
      const d = await b.ev(`(() => {
        const input = document.getElementById("input-county-search");
        const c = input.closest(".combo");
        const panel = c.querySelector(".combo-panel").getBoundingClientRect();
        const list = c.querySelector(".combo-list");
        const option = c.querySelector(".combo-option").getBoundingClientRect();
        const row = document.querySelector('label[for="input-cov-a"]').parentElement;
        const range = document.createRange();
        const parts = row.querySelectorAll("label");
        range.selectNodeContents(parts[parts.length - 1]);
        const rects = [...range.getClientRects()].filter(r => r.width > 0);
        const last = rects[rects.length - 1];
        const btn = row.querySelector(".info-btn").getBoundingClientRect();
        return {
          inputHeight: input.getBoundingClientRect().height,
          optionHeight: option.height,
          left: panel.left, right: panel.right,
          scroll: list.scrollHeight > list.clientHeight,
          overflow: getComputedStyle(list).overflowY,
          pageFits: document.documentElement.scrollWidth <= innerWidth,
          sameLine: btn.left >= last.right - 2 && btn.top < last.bottom && btn.bottom > last.top
        };
      })()`);
      assert.ok(d.inputHeight >= 44, Q(d));
      assert.ok(d.optionHeight >= 44, Q(d));
      assert.ok(d.left >= 0 && d.right <= 390, Q(d));
      assert.equal(d.scroll, true);
      assert.equal(d.overflow, "auto");
      assert.equal(d.pageFits, true);
      assert.equal(d.sameLine, true, Q(d));
      await key("Escape");
    });

    await t.test("labels only non-standard policy types and removes repeated row details", async () => {
      await b.reset();
      await b.set("compare-form-filter", "all", "change");
      await settle();
      const data = await b.ev(`(() => ({
        options: [...document.querySelectorAll("#input-carrier option")].map(o => ({id:o.value,label:o.textContent})),
        rows: [
          ...[...document.querySelectorAll("#detailed-results .est-table tbody tr, #estimated-results .est-table tbody tr")].map(r => ({el:r, name:r.querySelector("td strong").textContent})),
          ...[...document.querySelectorAll("#detailed-results .carrier-card, #estimated-results .carrier-card, #lowest-results .carrier-card")].map(r => ({el:r, name:r.querySelector(".cc-name").textContent}))
        ].map(({el,name}) => ({
          name: name.replace(/^#[0-9]+ · /, "").replace(/ [(]Selected[)]$/, ""),
          labels: [...el.querySelectorAll(".pill-form")].map(p => p.textContent).filter(x => x !== "Selected"),
          text: el.textContent
        })),
        lowest: [...document.querySelectorAll("#lowest-results .carrier-card")].map(r => r.textContent),
        shared: document.querySelector("#lowest-results > .group-shared")?.textContent || "",
        rough: [...document.querySelectorAll("#estimated-results .carrier-card")].map(c => c.textContent),
        notes: [...document.querySelectorAll(".policy-default-note")].map(n => ({id:n.id,text:n.textContent,visible:n.getClientRects().length>0}))
      }))()`);
      const expected = { "HO-5": "Broader policy", "HO-B": "Broad policy", "HO-A": "Basic policy", "HO-C": "High-value home policy", "HV-3": "High-value home policy" };
      const byName = new Map(manifest.models.map((m) => [m.name, m]));
      for (const m of manifest.models) {
        const opt = data.options.find((o) => o.id === m.id);
        const label = expected[m.formGroup];
        const parts = [label, m.isEstimated ? "rough estimate" : ""].filter(Boolean);
        assert.equal(opt.label, m.name + (parts.length ? " (" + parts.join(", ") + ")" : ""));
      }
      assert.ok(data.rows.some((r) => r.labels.length > 0));
      for (const row of data.rows) {
        const m = byName.get(row.name);
        assert.ok(m, "unknown row " + row.name);
        const label = expected[m.formGroup];
        assert.deepEqual(row.labels, label ? [label] : [], row.text);
        assert.doesNotMatch(row.text, /standard/i);
      }
      assert.deepEqual(data.notes.map((n) => n.id), ["carrier-default-note", "compare-default-note", "lowest-default-note"]);
      for (const n of data.notes) {
        assert.equal(n.text, "All policies are standard (covers most risks) unless noted.");
        assert.equal(n.visible, true);
      }
      assert.equal(await b.visible("stat-form"), false);
      for (const card of data.lowest) assert.doesNotMatch(card, /Dwelling coverage/);
      assert.match(data.shared, /Dwelling coverage [$]350,000/);
      assert.ok(data.rough.length > 1);
      for (const card of data.rough) assert.doesNotMatch(card, /Low [(]rough[)]/);

      await b.set("compare-form-filter", "ho3-equivalent", "change");
      const headers = await b.ev(`[...document.querySelectorAll("#detailed-results thead th")].map(t => t.textContent)`);
      const hasExceptions = await b.ev(`document.querySelectorAll("#detailed-results .est-table tbody .pill-form").length`);
      if (!hasExceptions) assert.equal(headers.includes("Policy type"), false);

      const basic = manifest.models.find((m) => m.formGroup === "HO-A");
      await b.set("input-carrier", basic.id, "change");
      await settle();
      assert.equal(await b.visible("stat-form"), true);
      assert.equal(await b.text("stat-form"), "Basic policy");
      assert.deepEqual(await b.ev("window.__csp"), []);
      assert.deepEqual(b.errors, []);
    });
  } finally {
    await b.close();
  }
});
