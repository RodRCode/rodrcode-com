import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.join(dir, "..", "..");
const html = fs.readFileSync(path.join(dir, "..", "index.html"), "utf8");

test("Simple/Advanced toggle markup is accessible and CSP-safe", () => {
  assert.match(html, /<html lang="en" data-view="simple">/, "Simple is the default view");
  assert.match(html, /<script src="\.\/view-init\.js"><\/script>/);
  const group = html.match(/<div class="segmented view-toggle"[^>]*>/);
  assert.ok(group, "View toggle exists");
  assert.match(group[0], /role="group"/);
  assert.match(group[0], /aria-label="[^"]+"/);
  assert.match(html, /id="view-simple-btn" aria-pressed="true"/);
  assert.match(html, /id="view-advanced-btn" aria-pressed="false"/);
  assert.doesNotMatch(html, /\sstyle="/, "No inline styles (style-src-attr 'none')");
  assert.doesNotMatch(html, /\son[a-z]+="/, "No inline event handlers");
  for (const id of ["simple-cov-a", "simple-year-built", "simple-roof-age", "simple-wh-ded", "simple-credit"]) {
    assert.match(html, new RegExp('<label for="' + id + '"'), "Simple control " + id + " has a label");
  }
  assert.match(html, /id="simple-note"/);
});

const chromePath = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]
  .find((p) => fs.existsSync(p));
const skip = chromePath && typeof WebSocket === "function" ? false : "Chrome or WebSocket unavailable";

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
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChrome() {
  const port = 9500 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync("/tmp/view-mode-test-");
  const proc = spawn(chromePath, ["--headless=new", "--remote-debugging-port=" + port, "--no-first-run", "--no-default-browser-check", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });
  let targets;
  for (let i = 0; i < 100; i++) {
    try {
      targets = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
      if (targets.length) break;
    } catch {}
    await sleep(150);
  }
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(msg.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective));" });
  return { proc, ws, send, ev, errors, profile };
}

async function ready(ev) {
  for (let i = 0; i < 100; i++) {
    try {
      if (await ev("!!document.getElementById('kpi-main') && document.getElementById('kpi-main').textContent.includes('$') && document.querySelectorAll('#simple-compare-list li').length > 0")) return;
    } catch {}
    await sleep(150);
  }
  throw new Error("Estimator did not finish loading");
}

const SNAPSHOT = `(() => {
  const ids = ["cov-a-num","rebuild-cost","other-structures","cov-c-pct","loss-of-use","liability","med-pay","wh-ded","aop-ded","year-built","roof-age","impact-class","end-hp","end-eq","end-slab","end-mold","end-tech","end-water","disc-claims","disc-loyalty","disc-bank","disc-auto","disc-vpp","disc-connected","cc-credit","cc-military","active-carrier","bd-cov-a","bd-max-wh"];
  const out = {};
  for (const id of ids) { const e = document.getElementById(id); out[id] = e.type === "checkbox" ? e.checked : e.value; }
  out.kpi = document.getElementById("kpi-main").textContent;
  out.compareRows = document.querySelectorAll("#cc-body tr").length;
  return out;
})()`;

const visible = (id) => `(() => { const e = document.getElementById(${JSON.stringify(id)}); return !!e && e.getClientRects().length > 0; })()`;

test("Simple/Advanced view toggle, persistence, and inputs preserved across switches", { skip }, async (t) => {
  const server = await startServer();
  const base = "http://127.0.0.1:" + server.address().port + "/tx-home-insurance/";
  const chrome = await launchChrome();
  const { ev, send } = chrome;
  try {
    await send("Page.navigate", { url: base });
    await ready(ev);

    await t.test("defaults to Simple with only the major inputs and results first", async () => {
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "simple");
      assert.equal(await ev("document.getElementById('view-simple-btn').getAttribute('aria-pressed')"), "true");
      assert.equal(await ev("document.getElementById('view-advanced-btn').getAttribute('aria-pressed')"), "false");
      for (const id of ["simple-cov-a", "simple-year-built", "simple-roof-age", "simple-wh-ded", "simple-credit", "active-carrier", "simple-compare-list", "kpi-main"]) {
        assert.equal(await ev(visible(id)), true, id + " visible in Simple");
      }
      for (const id of ["cov-a-num", "aop-ded", "impact-class", "end-eq", "disc-loyalty", "mode-cal-btn", "calibration-panel", "best-deal", "market-comparison", "methodology", "cc-body", "breakdown-body"]) {
        assert.equal(await ev(visible(id)), false, id + " hidden in Simple");
      }
      const tops = await ev("['kpi-main','simple-compare-list','simple-cov-a'].map(id => document.getElementById(id).getBoundingClientRect().top + scrollY)");
      assert.ok(tops[0] < tops[1] && tops[1] < tops[2], "Results, then comparison, then the short form: " + tops.join(","));
      assert.match(await ev("document.getElementById('simple-note').textContent"), /standard choices for other options/);
      assert.equal(await ev("document.documentElement.scrollWidth <= innerWidth"), true, "No horizontal overflow at 390px");
      assert.equal(await ev("document.querySelector('.notice-banner').getClientRects().length > 0"), true);
    });

    await t.test("Simple inputs drive the same state as the full form", async () => {
      await ev(`(() => { const c = document.getElementById('simple-cov-a'); c.value = '525000'; c.dispatchEvent(new Event('change'));
        const y = document.getElementById('simple-year-built'); y.value = '1998'; y.dispatchEvent(new Event('change'));
        const r = document.getElementById('simple-roof-age'); r.value = '3'; r.dispatchEvent(new Event('change'));
        const w = document.getElementById('simple-wh-ded'); w.value = '1%'; w.dispatchEvent(new Event('change'));
        const k = document.getElementById('simple-credit'); k.value = 'average'; k.dispatchEvent(new Event('change')); })()`);
      const s = await ev(SNAPSHOT);
      assert.equal(s["cov-a-num"], "525000");
      assert.equal(s["rebuild-cost"], "525000");
      assert.equal(s["year-built"], "1998");
      assert.equal(s["roof-age"], "3");
      assert.equal(s["wh-ded"], "1%");
      assert.equal(s["cc-credit"], "average");
      assert.equal(await ev("document.getElementById('simple-cov-a').value"), "525,000");
    });

    let advancedSnapshot;
    await t.test("switching to Advanced keeps Simple edits and reveals every control", async () => {
      const before = await ev(SNAPSHOT);
      await ev("document.getElementById('view-advanced-btn').click()");
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "advanced");
      assert.equal(await ev("document.getElementById('view-advanced-btn').getAttribute('aria-pressed')"), "true");
      assert.equal(await ev("localStorage.getItem('rodrcode_tx_ho_view_v1')"), "advanced");
      for (const id of ["cov-a-num", "aop-ded", "impact-class", "end-eq", "disc-loyalty", "mode-cal-btn", "best-deal", "market-comparison", "methodology", "cc-body", "breakdown-body"]) {
        assert.equal(await ev(visible(id)), true, id + " visible in Advanced");
      }
      assert.equal(await ev(visible("simple-cov-a")), false, "Simple form hidden in Advanced");
      assert.equal(await ev(visible("simple-compare-list")), false, "Simple list hidden in Advanced");
      const after = await ev(SNAPSHOT);
      assert.deepEqual(after, before);
      assert.equal(await ev("document.querySelector('.notice-banner').getClientRects().length > 0"), true);
    });

    await t.test("Advanced edits survive switching back to Simple and forward again", async () => {
      await ev(`(() => { const set = (id, v, prop='value') => { const e = document.getElementById(id); e[prop] = v; e.dispatchEvent(new Event('change')); };
        set('aop-ded', '2%'); set('impact-class', '4'); set('liability', '500000'); set('end-slab', true, 'checked'); set('disc-loyalty', true, 'checked'); set('disc-claims', false, 'checked');
        document.getElementById('mode-cal-btn').click(); })()`);
      advancedSnapshot = await ev(SNAPSHOT);
      assert.equal(advancedSnapshot["aop-ded"], "2%");
      assert.equal(advancedSnapshot["end-slab"], true);
      assert.equal(await ev(visible("calibration-panel")), true);

      await ev("document.getElementById('view-simple-btn').click()");
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "simple");
      assert.equal(await ev("localStorage.getItem('rodrcode_tx_ho_view_v1')"), "simple");
      assert.equal(await ev(visible("calibration-panel")), false, "Calibration hidden in Simple");
      assert.deepEqual(await ev(SNAPSHOT), advancedSnapshot);
      assert.equal(await ev("document.getElementById('simple-cov-a').value"), "525,000");
      assert.equal(await ev("document.getElementById('simple-wh-ded').value"), "1%");
      assert.equal(await ev("document.getElementById('simple-credit').value"), "average");
      assert.match(await ev("document.getElementById('simple-note').textContent"), /saved .* from Advanced/);

      await ev("document.getElementById('view-advanced-btn').click()");
      assert.deepEqual(await ev(SNAPSHOT), advancedSnapshot);
      assert.equal(await ev(visible("calibration-panel")), true, "Calibration mode restored in Advanced");
    });

    await t.test("the chosen view is remembered after reload", async () => {
      await send("Page.reload");
      await ready(ev);
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "advanced");
      assert.deepEqual(await ev(SNAPSHOT), advancedSnapshot);
      await ev("document.getElementById('view-simple-btn').click()");
      await send("Page.reload");
      await ready(ev);
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "simple");
      assert.deepEqual(await ev(SNAPSHOT), advancedSnapshot);
    });

    await t.test("toggle works from the keyboard", async () => {
      await ev("document.getElementById('view-simple-btn').focus()");
      for (const type of ["keyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      }
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "advanced");
      assert.equal(await ev("document.activeElement.id"), "view-advanced-btn");
      await ev("document.getElementById('view-simple-btn').click()");
      await ev("document.getElementById('simple-open-advanced').click()");
      assert.equal(await ev("document.documentElement.getAttribute('data-view')"), "advanced");
    });

    await t.test("no console errors or CSP violations", async () => {
      assert.deepEqual(await ev("window.__csp"), []);
      assert.deepEqual(chrome.errors, []);
    });
  } finally {
    chrome.ws.close();
    chrome.proc.kill();
    server.close();
    try { fs.rmSync(chrome.profile, { recursive: true, force: true }); } catch {}
  }
});
