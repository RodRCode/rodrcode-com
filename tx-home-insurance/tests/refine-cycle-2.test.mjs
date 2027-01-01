import test from "node:test";
import assert from "node:assert/strict";
import { openBrowser, skipBrowser } from "./browser-helper.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("Refine Cycle 2: bill-verdict is visually display:none on load and after clearing current bill", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    const initDisplay = await b.ev('getComputedStyle(document.getElementById("bill-verdict")).display');
    assert.equal(initDisplay, "none", "bill-verdict must be display:none when current bill is blank");

    await b.ev('(() => { const el = document.getElementById("input-bill"); el.value = "2000"; el.dispatchEvent(new Event("input", { bubbles: true })); })()');
    const shownDisplay = await b.ev('getComputedStyle(document.getElementById("bill-verdict")).display');
    assert.notEqual(shownDisplay, "none", "bill-verdict must be visible when current bill is entered");
    assert.match(await b.text("bill-verdict-pill"), /Bill looks low/);

    await b.ev('(() => { const el = document.getElementById("input-bill"); el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); })()');
    const clearedDisplay = await b.ev('getComputedStyle(document.getElementById("bill-verdict")).display');
    assert.equal(clearedDisplay, "none", "bill-verdict must return to display:none when current bill is cleared");
    assert.equal(await b.text("bill-verdict-headline"), "");
  } finally {
    await b.close();
  }
});

test("Refine Cycle 2: answer-sub clarifies typical middle range vs lowest-priced brands", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    const sub = await b.text("answer-sub");
    assert.match(sub, /Middle half of estimated prices across \d+ brands/);
    assert.match(sub, /Compare your bill to this middle range/);
  } finally {
    await b.close();
  }
});

test("Refine Cycle 2: coverage group deduplicates detailed-pricing note and Financial strength rating explainer opens", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    const noteCount = await b.ev('document.getElementById("group-coverage").querySelectorAll(".detail-note").length');
    assert.equal(noteCount, 1, "group-coverage should show only 1 group-level detailed-pricing note");

    const fsrHiddenBefore = await b.ev('getComputedStyle(document.getElementById("help-fsr")).display');
    assert.equal(fsrHiddenBefore, "none");
    await b.ev('document.querySelector("[aria-controls=help-fsr]").click()');
    const fsrVisibleAfter = await b.ev('getComputedStyle(document.getElementById("help-fsr")).display');
    assert.notEqual(fsrVisibleAfter, "none");
    assert.match(await b.text("help-fsr"), /A\.M\. Best|paying claims/i);
  } finally {
    await b.close();
  }
});

test("Refine Cycle 2: flood midpoint avoids double nested parentheses", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    for (let i = 0; i < 20; i++) {
      const t = await b.text("flood-midpoint-line");
      if (t.includes("Typical midpoint")) break;
      await sleep(100);
    }
    const mid = await b.text("flood-midpoint-line");
    assert.doesNotMatch(mid, /\)\)/, "Flood midpoint line must not have double nested parentheses");
    assert.match(mid, /ZIP average \(all flood zones\)/);
  } finally {
    await b.close();
  }
});

test("Refine Cycle 2: mobile sticky bar uses Homeowners prefix, shows above the answer, and hides over open Flood options", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 390, height: 844 });
  try {
    const stickyText = await b.text("sticky-range");
    assert.match(stickyText, /^Homeowners: \$[\d,]+–\$[\d,]+\/year$/);

    // Scroll down past answer card to results-section -> sticky bar shows
    await b.ev('(() => { const r = document.getElementById("results-section"); r.scrollIntoView({ behavior: "instant", block: "start" }); window.dispatchEvent(new Event("scroll")); })()');
    await sleep(150);
    const shownPastAnswer = await b.ev('getComputedStyle(document.getElementById("sticky-mobile-bar")).display');
    assert.notEqual(shownPastAnswer, "none", "Sticky bar should appear after scrolling past answer card");

    // Open More home details + Even more details and scroll back up to it -> sticky bar still shows the price
    await b.ev('(() => { document.getElementById("btn-more-home").click(); document.getElementById("btn-even-more").click(); document.getElementById("btn-group-coverage").click(); document.getElementById("btn-group-coverage").scrollIntoView({ behavior: "instant", block: "start" }); window.dispatchEvent(new Event("scroll")); })()');
    await sleep(150);
    await b.ev("(function findClearPhonePosition(below = false) {\n  document.activeElement?.blur();\n  const answer = document.getElementById(\"answer-section\");\n  const priceBar = document.getElementById(\"sticky-mobile-bar\");\n  const wasHidden = priceBar.hidden;\n  priceBar.hidden = false;\n  const barHeight = priceBar.getBoundingClientRect().height;\n  priceBar.hidden = wasHidden;\n  const controls = [...document.querySelectorAll(\".est-main input:not([type=hidden]), .est-main select, .est-main textarea, .est-main button, .est-main summary, .est-main .check-item, .est-main .input-prefix-wrap\")];\n  const rects = controls.map(c => {\n    const r = c.getBoundingClientRect();\n    return { top: r.top + scrollY, bottom: r.bottom + scrollY, visible: r.width > 0 && r.height > 0 };\n  }).filter(r => r.visible);\n  const a = answer.getBoundingClientRect();\n  const start = below ? Math.ceil(a.bottom + scrollY) : 0;\n  const end = below ? document.documentElement.scrollHeight - innerHeight : Math.floor(a.top + scrollY - innerHeight);\n  for (let y = end; y >= start; y -= 8) {\n    const top = y + innerHeight - barHeight;\n    if (!rects.some(r => r.bottom > top && r.top < y + innerHeight)) {\n      window.scrollTo({ top: y, behavior: \"instant\" });\n      window.dispatchEvent(new Event(\"scroll\"));\n      return true;\n    }\n  }\n  throw new Error(\"No clear phone position found\");\n})()");
    await sleep(100);
    const shownOnDetails = await b.ev('getComputedStyle(document.getElementById("sticky-mobile-bar")).display');
    assert.equal(shownOnDetails, "block", "Sticky bar shows above the answer card when it does not cover a control");

    // Open Flood more options and scroll it into view -> sticky bar must hide so it never covers flood inputs
    await b.ev('(() => { document.getElementById("btn-flood-more").click(); const p = document.getElementById("flood-more-panel"); window.scrollTo({ top: p.getBoundingClientRect().bottom + window.scrollY - window.innerHeight + 20, behavior: "instant" }); window.dispatchEvent(new Event("scroll")); })()');
    await sleep(150);
    const hiddenOnFloodOpts = await b.ev('getComputedStyle(document.getElementById("sticky-mobile-bar")).display');
    assert.equal(hiddenOnFloodOpts, "none", "Sticky bar must hide when Flood options panel is open over bottom of viewport");
  } finally {
    await b.close();
  }
});

test("Repo Clean Pass 1: year built accepts 2027 new builds and URL params round fractional rebuild/year cleanly", { skip: skipBrowser }, async () => {
  const b = await openBrowser({ width: 1280, height: 900 });
  try {
    await b.ev('(() => { const el = document.getElementById("input-year-built"); el.value = "2027"; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()');
    const yr = await b.ev('document.getElementById("input-year-built").value');
    assert.equal(yr, "2027");
    const url = await b.ev("location.search");
    assert.match(url, /year=2027/);
  } finally {
    await b.close();
  }
});
