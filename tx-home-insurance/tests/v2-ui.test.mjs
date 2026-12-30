import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";

const txDir = path.resolve(import.meta.dirname, "..");
const siteRoot = path.resolve(txDir, "..");

test("Neutral public wording: zero SERFF, filing, tracking number, or confidentiality mentions in live HTML/JS/CSS/JSON", () => {
  const forbidden = /\b(serff|filing|filings|tracking\s+number|confidential)\b/i;
  const files = [
    path.join(txDir, "index.html"),
    path.join(txDir, "styles.css"),
    path.join(txDir, "app.js"),
    path.join(txDir, "view-init.js"),
  ];
  for (const f of fs.readdirSync(path.join(txDir, "data"))) {
    if (f.endsWith(".json")) files.push(path.join(txDir, "data", f));
  }
  for (const f of files) {
    const content = fs.readFileSync(f, "utf8");
    const match = content.match(forbidden);
    assert.equal(match, null, `Forbidden wording "${match?.[0]}" found in ${path.basename(f)}`);
  }
});

test("Strict CSP & accessibility markup checks", () => {
  const html = fs.readFileSync(path.join(txDir, "index.html"), "utf8");
  assert.match(html, /style-src-attr 'none'/);
  assert.doesNotMatch(html, /\sstyle="/, "No inline style attributes");
  assert.doesNotMatch(html, /\son[a-z]+="/, "No inline event handlers");
  assert.match(html, /<html lang="en" data-view="simple">/);
  for (const id of ["input-county", "input-zip", "input-cov-a", "input-year-built", "input-roof-age", "input-aop-ded", "input-wh-ded", "input-credit", "input-carrier"]) {
    assert.match(html, new RegExp(`<label for="${id}"`), `Input ${id} must have an explicit label`);
  }
});

const chromePath = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));
const skipBrowser = chromePath && typeof WebSocket === "function" ? false : "Chrome or WebSocket unavailable";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(siteRoot, urlPath);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(siteRoot) || !fs.existsSync(file)) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function launchChrome(url) {
  const userDataDir = fs.mkdtempSync("/tmp/tx-est-v2-");
  const proc = spawn(chromePath, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    url,
  ], { stdio: ["ignore", "pipe", "pipe"] });

  const port = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("Chrome did not open DevTools port")), 10000);
    proc.stderr.on("data", (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
  });

  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const pageTarget = targets.find((t) => t.type === "page") || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));

  let seq = 0;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(" "));
    } else if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(msg.params.exceptionDetails?.text || "exception");
    }
  });

  function send(method, params = {}) {
    const id = ++seq;
    ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }

  async function evalJs(expr) {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description || ""));
    return r.result?.value;
  }

  await send("Runtime.enable");
  await send("Page.enable");

  return {
    send,
    evalJs,
    consoleErrors,
    pageErrors,
    async close() {
      ws.close();
      proc.kill("SIGKILL");
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

test("Browser v2 E2E: Simple/Advanced, inputs-first mobile, 254 counties, validation, empty state, calibration, floor, zero CSP/console errors", { skip: skipBrowser }, async () => {
  const { server, port } = await startServer();
  const url = `http://127.0.0.1:${port}/tx-home-insurance/`;
  const chrome = await launchChrome(url);

  try {
    // Set mobile viewport (390x844) first
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await chrome.send("Page.navigate", { url });

    // Wait for all 28 models to finish lazy loading
    await chrome.evalJs(`new Promise((resolve, reject) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        const pill = document.getElementById("compare-loading-pill");
        if (pill && pill.textContent.includes("28 insurers ready")) { clearInterval(iv); resolve(true); }
        else if (Date.now() - t0 > 15000) { clearInterval(iv); reject(new Error("Timed out waiting for models: " + pill?.textContent)); }
      }, 100);
    })`);

    // 1. Default Simple mode + Inputs BEFORE results on mobile + focus order matches visual order
    const layout = await chrome.evalJs(`(() => {
      const view = document.documentElement.getAttribute("data-view");
      const inRect = document.querySelector(".inputs-card").getBoundingClientRect();
      const resRect = document.querySelector(".results-card").getBoundingClientRect();
      const countyCount = document.getElementById("input-county").options.length;
      const cardsVisible = getComputedStyle(document.querySelector(".carrier-cards")).display !== "none";
      const tableHidden = getComputedStyle(document.querySelector(".desktop-table-wrap")).display === "none";
      const noOverflow = document.documentElement.scrollWidth <= window.innerWidth + 2;
      return { view, inTop: inRect.top, resTop: resRect.top, countyCount, cardsVisible, tableHidden, noOverflow };
    })()`);
    assert.equal(layout.view, "simple", "Should default to Simple mode");
    assert.ok(layout.inTop < layout.resTop, `Inputs (${layout.inTop}) must appear ABOVE results (${layout.resTop}) on mobile`);
    assert.equal(layout.countyCount, 254, "Should list all 254 Texas counties");
    assert.equal(layout.cardsVisible, true, "Mobile should display carrier cards");
    assert.equal(layout.tableHidden, true, "Mobile should hide wide desktop table");
    assert.equal(layout.noOverflow, true, "Mobile should have no horizontal overflow");

    // 2. Location ZIP auto-selects county (Galveston 77550 raises estimate vs Denton)
    const locCheck = await chrome.evalJs(`(() => {
      const before = document.getElementById("summary-headline-value").textContent;
      const zip = document.getElementById("input-zip");
      zip.value = "77550";
      zip.dispatchEvent(new Event("input", { bubbles: true }));
      const county = document.getElementById("input-county").value;
      const after = document.getElementById("summary-headline-value").textContent;
      zip.value = "";
      document.getElementById("input-county").value = "Denton";
      document.getElementById("input-county").dispatchEvent(new Event("change", { bubbles: true }));
      return { before, county, after };
    })()`);
    assert.equal(locCheck.county, "Galveston", "ZIP 77550 should auto-select Galveston County");
    assert.notEqual(locCheck.before, locCheck.after, "Switching county to Galveston should change estimate");

    // 3. Strict validation (year 1850, calibration $100M, dwelling 12)
    const valCheck = await chrome.evalJs(`(() => {
      const yr = document.getElementById("input-year-built");
      yr.value = "1850";
      yr.dispatchEvent(new Event("input", { bubbles: true }));
      const yrErr = document.getElementById("err-year-built").textContent;
      yr.value = "2006";
      yr.dispatchEvent(new Event("input", { bubbles: true }));

      const cal = document.getElementById("input-cal-premium");
      cal.value = "100000000";
      document.getElementById("btn-apply-cal").click();
      const calErr = document.getElementById("err-cal").textContent;

      const cov = document.getElementById("input-cov-a");
      cov.value = "12";
      cov.dispatchEvent(new Event("input", { bubbles: true }));
      const covErr = document.getElementById("err-cov-a").textContent;
      cov.value = "350000";
      cov.dispatchEvent(new Event("input", { bubbles: true }));
      return { yrErr, calErr, covErr };
    })()`);
    assert.match(valCheck.yrErr, /1900/, "Year 1850 must trigger inline validation error");
    assert.match(valCheck.calErr, /100,000/, "$100M calibration must trigger inline validation error");
    assert.match(valCheck.covErr, /50,000/, "Dwelling 12 must trigger inline validation error");

    // 4. Empty search state
    const emptyCheck = await chrome.evalJs(`(() => {
      const s = document.getElementById("compare-search");
      s.value = "zzzznotfound";
      s.dispatchEvent(new Event("input", { bubbles: true }));
      const shown = !document.getElementById("compare-empty-state").classList.contains("hidden");
      document.getElementById("btn-reset-compare-filters").click();
      const cleared = document.getElementById("compare-empty-state").classList.contains("hidden");
      return { shown, cleared };
    })()`);
    assert.equal(emptyCheck.shown, true, "No-match search must display empty state");
    assert.equal(emptyCheck.cleared, true, "Reset Filters must clear empty state");

    // 5. Reset Floor in Lowest Estimated Prices never drops to $50k
    const floorCheck = await chrome.evalJs(`(() => {
      document.getElementById("btn-low-reset").click();
      return Number(document.getElementById("low-min-cov").value.replace(/,/g, ""));
    })()`);
    assert.ok(floorCheck >= 170000, `Reset Floor must enforce >=50% floor, got $${floorCheck}`);

    // 6. Toggle Advanced & verify persistence
    const advCheck = await chrome.evalJs(`(() => {
      document.getElementById("btn-view-advanced").click();
      return { view: document.documentElement.getAttribute("data-view"), saved: localStorage.getItem("rodrcode_tx_ho_view_v1") };
    })()`);
    assert.equal(advCheck.view, "advanced");
    assert.equal(advCheck.saved, "advanced");

    // 7. Zero console or CSP errors
    assert.deepEqual(chrome.consoleErrors, [], "Zero console errors expected");
    assert.deepEqual(chrome.pageErrors, [], "Zero page/CSP errors expected");
  } finally {
    await chrome.close();
    server.close();
  }
});
