import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.join(dir, "..", "..");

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
  const profile = fs.mkdtempSync("/tmp/best-deal-test-");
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

const visible = (id) => "(() => { const e=document.getElementById(" + JSON.stringify(id) + "); return !!e && e.getClientRects().length>0; })()";
const controls = ["bd-cov-a","bd-cov-c","bd-liability","bd-credit","bd-max-wh","bd-max-aop","bd-req-hp","bd-req-slab","bd-req-water","bd-req-eq","bd-req-mold","bd-req-tech","bd-military","bd-call-only"];

test("Best Deal synchronization and preset buttons", { skip }, async (t) => {
  const server = await startServer();
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/tx-home-insurance/";
  const chrome = await launchChrome();
  const { ev, send } = chrome;
  const set = (id, value) => ev("(() => { const e=document.getElementById(" + JSON.stringify(id) + "); " +
    (typeof value === "boolean" ? "e.checked=" : "e.value=") + JSON.stringify(typeof value === "boolean" ? value : String(value)) +
    "; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true})); })()");
  const click = (id) => ev("document.getElementById(" + JSON.stringify(id) + ").click()");
  const text = (id) => ev("document.getElementById(" + JSON.stringify(id) + ").textContent");
  const snap = () => ev("(() => { const out={}; for(const id of " + JSON.stringify(controls) + ") { const e=document.getElementById(id); out[id]=e.type==='checkbox'?e.checked:e.value; } return out; })()");
  const saved = () => ev("JSON.parse(localStorage.getItem('rodrcode_tx_ho_estimator_v2'))");
  const cards = () => text("bd-cards");
  const prices = () => ev("[...document.querySelectorAll('#bd-cards .deal-price')].map(e => Number(e.textContent.replace(/[^0-9.]/g,'')))");
  const main = async () => {
    const s = await saved();
    return { input:s.input, compare:s.compare, carrier:s.activeCarrierId,
      value:await ev("document.getElementById('cov-a-num').value"), kpi:await text("kpi-main") };
  };
  const synced = async () => {
    assert.equal((await text("bd-sync-status")).trim(), "Synced with your inputs above");
    assert.equal(await ev("document.getElementById('bd-sync-badge').hidden"), true);
  };
  const detached = async () => {
    assert.equal(await ev(visible("bd-sync-badge")), true);
    assert.equal(await text("bd-sync-badge"), "Custom — not synced");
  };
  const reload = async () => { await send("Page.reload"); await sleep(300); await ready(ev); };

  try {
    await send("Page.navigate", { url:baseUrl });
    await ready(ev);

    await t.test("starts synced and remains in Advanced only", async () => {
      const s=await snap();
      assert.equal(s["bd-cov-a"], "400000");
      assert.equal(s["bd-max-wh"], "2%");
      assert.equal(s["bd-max-aop"], "1%");
      assert.equal(await ev(visible("best-deal")), false);
      assert.equal(await ev("document.getElementById('bd-sync-status').getAttribute('aria-live')"), "polite");
      for(const id of controls) {
        assert.equal(await ev("document.getElementById("+JSON.stringify(id)+").labels.length>0"),true,id+" has a label");
      }
      await synced();
    });

    await t.test("auto-syncs Simple inputs and recalculates results", async () => {
      const before=await cards();
      await set("simple-cov-a",625000);
      await set("simple-wh-ded","$5,000");
      await set("simple-year-built",1995);
      await set("simple-roof-age",20);
      await set("simple-credit","average");
      const s=await snap();
      assert.equal(s["bd-cov-a"],"625000");
      assert.equal(s["bd-max-wh"],"$5,000");
      assert.equal(s["bd-credit"],"average");
      assert.match(await text("bd-home-summary"),/Built 1995.*20 years.*Average credit/);
      assert.notEqual(await cards(),before);
      assert.match(await cards(),/Cov A: \$625,000/);
      assert.equal((await saved()).bestDeal.minCoverageA,625000);

      const beforeHome=await cards();
      await set("simple-year-built",2020);
      assert.notEqual(await cards(),beforeHome,"Home details rerun the search");
      const beforeCredit=await cards();
      await set("simple-credit","good");
      assert.notEqual(await cards(),beforeCredit,"Credit reruns the search");
      await set("simple-credit","average");
      await click("view-advanced-btn");
      assert.deepEqual(await snap(),s);
      await synced();
    });

    await t.test("auto-syncs Advanced coverage, deductibles, endorsements, and home details", async () => {
      await set("cov-a-range",700000);
      await set("cov-c-pct",75);
      await set("liability",1000000);
      await set("wh-ded","1%");
      await set("aop-ded","1.5%");
      await set("end-hp",false);
      await set("end-slab",true);
      await set("end-water",true);
      await set("impact-class",4);
      await set("disc-claims",false);
      const s=await snap();
      assert.equal(s["bd-cov-a"],"700000");
      assert.equal(s["bd-cov-c"],"75");
      assert.equal(s["bd-liability"],"1000000");
      assert.equal(s["bd-max-wh"],"1%");
      assert.equal(s["bd-max-aop"],"1.5%");
      assert.equal(s["bd-req-hp"],false);
      assert.equal(s["bd-req-slab"],true);
      assert.equal(s["bd-req-water"],true);
      assert.match(await cards(),/Cov A: \$700,000.*Cov C: 75%.*Liability: \$1,000,000/);
      const before=await cards();
      await set("cc-credit","good");
      assert.equal((await snap())["bd-credit"],"good");
      assert.notEqual(await cards(),before);
      await set("cc-military",false);
      assert.equal((await snap())["bd-military"],false);
      assert.deepEqual((await saved()).bestDeal.requiredEndorsements,(await saved()).input.endorsements);
      await synced();
    });

    await t.test("manual edits stop auto-sync and preserve custom values", async () => {
      const before=await cards();
      await set("bd-cov-a",800000);
      await detached();
      assert.notEqual(await cards(),before);
      const custom=await snap();
      await set("liability",500000);
      await set("year-built",1980);
      await set("end-eq",true);
      await set("cc-credit","average");
      await set("active-carrier","model-02");
      assert.deepEqual(await snap(),custom);
      await click("view-simple-btn");
      await set("simple-cov-a",450000);
      await click("view-advanced-btn");
      assert.deepEqual(await snap(),custom);
      assert.match(await cards(),/Cov A: \$800,000/);
      assert.match(await text("bd-home-summary"),/Built 2020/);

      await reload();
      assert.deepEqual(await snap(),custom);
      await detached();

      await click("bd-sync-btn");
      await ev("(() => { const e=document.getElementById('bd-cov-a'); e.value='460000'; e.dispatchEvent(new Event('input',{bubbles:true})); })()");
      await detached();
      assert.equal(await ev("document.getElementById('bd-cov-a').value"),"460000");
    });

    await t.test("Sync copies current inputs and restores automatic syncing", async () => {
      await set("bd-liability",300000);
      await click("bd-sync-btn");
      await synced();
      const state=await saved();
      const s=await snap();
      assert.equal(Number(s["bd-cov-a"]),state.input.coverageA);
      assert.equal(Number(s["bd-cov-c"]),state.input.covCPct);
      assert.equal(Number(s["bd-liability"]),state.input.liability);
      assert.equal(s["bd-max-wh"],state.input.whDed);
      assert.equal(s["bd-max-aop"],state.input.aopDed);
      assert.equal(s["bd-credit"],state.compare.creditProfile);
      assert.equal(s["bd-req-eq"],true);
      assert.match(await text("bd-home-summary"),/Built 1980/);
      assert.match(await cards(),/Cov A: \$450,000/);
      await set("cov-a-num",550000);
      assert.equal((await snap())["bd-cov-a"],"550000");
      assert.match(await cards(),/Cov A: \$550,000/);
    });

    await t.test("Generic uses example defaults without changing main inputs", async () => {
      await click("bd-sync-btn");
      const beforeMain=await main();
      await click("bd-generic-btn");
      assert.deepEqual(await snap(),{
        "bd-cov-a":"400000","bd-cov-c":"50","bd-liability":"300000","bd-credit":"good",
        "bd-max-wh":"2%","bd-max-aop":"1%","bd-req-hp":true,"bd-req-slab":false,
        "bd-req-water":false,"bd-req-eq":false,"bd-req-mold":false,"bd-req-tech":false,
        "bd-military":true,"bd-call-only":true
      });
      assert.deepEqual(await main(),beforeMain);
      assert.equal((await saved()).bestDealHome.yearBuilt,2010);
      assert.match(await cards(),/Cov A: \$400,000/);
      await detached();
      const generic=await snap();
      const genericPrices=await prices();
      await click("view-simple-btn");
      await set("simple-year-built",1970);
      await click("view-advanced-btn");
      assert.deepEqual(await snap(),generic);
      assert.deepEqual(await prices(),genericPrices);
    });

    await t.test("Clear removes constraints and shows the cheapest options", async () => {
      const beforeMain=await main();
      const previousPrices=await prices();
      await click("bd-clear-btn");
      const s=await snap();
      for(const id of controls) {
        if(id==="bd-credit") continue;
        if(id==="bd-military" || id==="bd-call-only") assert.equal(s[id],true,id);
        else if(id.startsWith("bd-req-")) assert.equal(s[id],false,id);
        else assert.equal(s[id],"",id);
      }
      const clearedPrices=await prices();
      assert.equal(clearedPrices.length,6);
      assert.ok(clearedPrices[0]<previousPrices[0],JSON.stringify({previousPrices,clearedPrices}));
      assert.match(await cards(),/Cov A: \$50,000.*Cov C: 25%.*Liability: \$300,000/);
      assert.deepEqual(await main(),beforeMain);
      await detached();

      await click("view-simple-btn");
      await set("simple-cov-a",900000);
      await click("view-advanced-btn");
      assert.deepEqual(await snap(),s);

      await set("bd-cov-a",300000);
      assert.equal((await snap())["bd-max-wh"],"");
      assert.match(await cards(),/Cov A: \$300,000/);
      await reload();
      assert.equal((await snap())["bd-cov-c"],"");
      assert.equal((await snap())["bd-max-aop"],"");
      assert.match(await cards(),/Cov A: \$300,000/);

      await click("reset-btn");
      await synced();
      assert.equal((await snap())["bd-cov-a"],"400000");
    });

    await t.test("buttons are accessible and fit mobile and desktop", async () => {
      for(const width of [390,1280]) {
        await send("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:width<500});
        const dims=await ev("[...document.querySelectorAll('.deal-sync-buttons button')].map(e=>{const r=e.getBoundingClientRect();return {text:e.textContent,width:r.width,height:r.height,left:r.left,right:r.right};})");
        assert.deepEqual(dims.map(d=>d.text),["Generic","Sync","Clear"]);
        for(const d of dims) {
          assert.ok(d.width>=44 && d.height>=44,JSON.stringify(d));
          assert.ok(d.left>=0 && d.right<=width,JSON.stringify(d));
        }
        assert.equal(await ev("document.documentElement.scrollWidth <= innerWidth"),true);
      }
    });

    await t.test("older saved settings start with automatic syncing", async () => {
      await set("bd-cov-a",600000);
      await ev("(() => { const s=JSON.parse(localStorage.getItem('rodrcode_tx_ho_estimator_v2')); delete s.bestDealSync; delete s.bestDealHome; localStorage.setItem('rodrcode_tx_ho_estimator_v2',JSON.stringify(s)); })()");
      await reload();
      await synced();
      assert.equal((await snap())["bd-cov-a"],"400000");
      assert.deepEqual(await ev("window.__csp"),[]);
      assert.deepEqual(chrome.errors,[]);
    });
  } finally {
    chrome.ws.close();
    chrome.proc.kill();
    server.close();
    try { fs.rmSync(chrome.profile,{recursive:true,force:true}); } catch {}
  }
});
