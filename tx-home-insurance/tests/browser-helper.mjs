import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const siteRoot = path.resolve(import.meta.dirname, "../..");
const chromePath = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => fs.existsSync(p));
export const skipBrowser = chromePath && typeof WebSocket === "function" ? false : "Chrome or WebSocket unavailable";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openBrowser({ width = 1280, height = 900 } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
    requests.push(urlPath);
    let file = path.join(siteRoot, urlPath);
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (urlPath === "/favicon.ico") { res.writeHead(204).end(); return; }
    if (!file.startsWith(siteRoot) || !fs.existsSync(file)) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = "http://127.0.0.1:" + server.address().port + "/tx-home-insurance/";
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tx-browser-test-"));
  const proc = spawn(chromePath, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let ws;
  const close = async () => {
    try { ws?.close(); } catch {}
    const exited = new Promise((r) => { if (proc.exitCode !== null) r(); else proc.once("exit", r); });
    proc.kill("SIGKILL");
    await exited;
    server.closeAllConnections();
    server.close();
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  };

  try {
    const port = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("Chrome did not start")), 15000);
      proc.stderr.on("data", (d) => {
        buf += d.toString();
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
        if (m) { clearTimeout(timer); resolve(Number(m[1])); }
      });
    });
    let pageTarget;
    for (let i = 0; i < 50 && !pageTarget; i++) {
      try {
        const targets = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
        pageTarget = targets.find((t) => t.type === "page");
      } catch {}
      if (!pageTarget) await sleep(100);
    }
    if (!pageTarget) throw new Error("Chrome started but no page target appeared");
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let seq = 0;
    const pending = new Map();
    const errors = [];
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
      } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
        errors.push(msg.params.entry.text);
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const ev = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result?.value;
    };
    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.enable");
    const viewport = (w, h = 900) =>
      send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 500 });
    await viewport(width, height);
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>window.__csp.push(e.violatedDirective));",
    });

    const ready = async () => {
      for (let i = 0; i < 150; i++) {
        try {
          if (await ev("!window.__oldPage && document.querySelectorAll('#open-brand-list .brand-row').length > 0")) return;
        } catch {}
        await sleep(100);
      }
      throw new Error("Estimator did not finish loading");
    };
    const reload = async () => {
      await ev("window.__oldPage=true");
      await send("Page.reload");
      await ready();
    };
    const b = {
      send, ev, errors, requests, url, close, reload, viewport,
      set: (id, value, event = "both") => ev(
        "(() => { const e=document.getElementById(" + JSON.stringify(id) + "); if(!e) throw new Error(" + JSON.stringify("Missing " + id) + "); " +
        (typeof value === "boolean" ? "e.checked=" + value : "e.value=" + JSON.stringify(String(value))) + "; " +
        (event === "both" ? ["input", "change"] : [event]).map((n) => "e.dispatchEvent(new Event(" + JSON.stringify(n) + ",{bubbles:true}));").join("") +
        " })()"
      ),
      click: (id) => ev("document.getElementById(" + JSON.stringify(id) + ").click()"),
      text: (id) => ev("document.getElementById(" + JSON.stringify(id) + ").textContent"),
      value: (id) => ev("document.getElementById(" + JSON.stringify(id) + ").value"),
      visible: (id) => ev("(() => { const e=document.getElementById(" + JSON.stringify(id) + "); return !!e && e.getClientRects().length>0 && getComputedStyle(e).visibility!=='hidden'; })()"),
      snapshot: (mainOnly = true) => ev(
        "(() => { const out={}; for(const e of document.querySelectorAll(" + JSON.stringify(mainOnly ? "#estimator-form input, #estimator-form select" : "#estimator-form input, #estimator-form select, .lowest-controls input, .lowest-controls select") + ")) out[e.id]=e.type==='checkbox'?e.checked:(e.hasAttribute('data-money')?e.value.replace(/,/g,''):e.value); return out; })()"
      ),
      reset: async () => {
        await ev("localStorage.clear()");
        await reload();
      },
    };
    await send("Page.navigate", { url });
    await ready();
    return b;
  } catch (e) {
    await close();
    throw e;
  }
}
