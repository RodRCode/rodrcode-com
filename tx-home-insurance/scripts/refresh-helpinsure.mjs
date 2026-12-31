#!/usr/bin/env node
/**
 * HelpInsure Public Data Refresh Script
 *
 * Politely fetches ZIP-level and multi-profile residential sample rates from
 * Texas Department of Insurance (TDI) / OPIC HelpInsure public API:
 *   - GET  https://www.helpinsure.com/api/locations/countyzips
 *   - POST https://www.helpinsure.com/api/residentialResults
 *
 * Features:
 *   - Polite throttling (configurable concurrency & delay)
 *   - Persistent JSONL cache for instant resume after interruption
 *   - Captures ALL insurers returned by HelpInsure (with_wind, without_wind, TWIA,
 *     Allstate, Travelers on wood/frame, condo carriers, etc.)
 *   - Fits per-insurer multi-profile relativities (construction, age, coverage,
 *     credit, claims, condo) from all 252 HelpInsure profile combinations
 *   - Evaluates out-of-sample error on strictly held-out ZIPs & profiles
 *   - Writes compact browser datasets:
 *       data/helpinsure-zips.json
 *       data/helpinsure-profiles.json
 *       data/helpinsure-holdout.json
 *
 * Usage:
 *   node scripts/refresh-helpinsure.mjs [--cache /tmp/helpinsure-v4-cache.jsonl] [--concurrency 6] [--delay 60]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const CACHE_FILE = getArg("--cache", "/tmp/helpinsure-v4-cache.jsonl");
const concurrencyArg = Number(getArg("--concurrency", "4"));
const delayArg = Number(getArg("--delay", "120"));
const CONCURRENCY = Math.max(1, Math.min(6, Number.isFinite(concurrencyArg) ? concurrencyArg : 4));
const DELAY_MS = Math.max(50, Number.isFinite(delayArg) ? delayArg : 120);

const API_BASE = "https://www.helpinsure.com/api";

// Brand mapping: recognizable consumer brand names + restricted eligibility flags
const BRAND_MAP = {
  "11": { brand: "Mercury", restricted: false },
  "13": { brand: "AAA (Auto Club)", restricted: false, eligibilityNote: "AAA membership required" },
  "14": { brand: "Chubb", restricted: true, eligibilityNote: "High-value homes (eligibility varies)" },
  "17": { brand: "Allstate", restricted: false },
  "33": { brand: "Farmers", restricted: false },
  "40": { brand: "Liberty Mutual", restricted: false },
  "49": { brand: "State Farm", restricted: false },
  "52": { brand: "Farmers", restricted: false },
  "56": { brand: "USAA", restricted: true, eligibilityNote: "Military members, veterans, and eligible family only" },
  "99": { brand: "Foremost (Farmers)", restricted: false },
  "101": { brand: "TWIA (Texas Windstorm)", restricted: false, isTwia: true },
  "112": { brand: "USAA", restricted: true, eligibilityNote: "Military members, veterans, and eligible family only" },
  "114": { brand: "Liberty Mutual", restricted: false },
  "118": { brand: "USAA", restricted: true, eligibilityNote: "Military members, veterans, and eligible family only" },
  "119": { brand: "USAA", restricted: true, eligibilityNote: "Military members, veterans, and eligible family only" },
  "123": { brand: "Amica", restricted: false },
  "127": { brand: "The Hartford", restricted: false },
  "128": { brand: "The Hartford", restricted: false },
  "137": { brand: "Progressive (ASI)", restricted: false },
  "177": { brand: "Kemper (Economy Preferred)", restricted: false },
  "202": { brand: "Nationwide", restricted: false },
  "203": { brand: "Homesite", restricted: false },
  "204": { brand: "Travelers", restricted: false },
  "208": { brand: "Safeco (Liberty Mutual)", restricted: false },
  "209": { brand: "American Family Connect", restricted: false },
  "210": { brand: "Liberty Mutual", restricted: false },
  "212": { brand: "Encompass (Allstate)", restricted: false },
  "220": { brand: "PURE", restricted: true, eligibilityNote: "High-value homes (typically $1M+ rebuild cost)" },
  "226": { brand: "National General (Allstate)", restricted: false },
  "232": { brand: "The Hartford", restricted: false },
  "234": { brand: "Cincinnati Insurance", restricted: false },
  "238": { brand: "Farmers (Mid-Century)", restricted: false },
  "277": { brand: "American Modern", restricted: false },
};

// Map existing model-01..model-28 IDs to HelpInsure RPTG_INSR_ID
const HI_ID_TO_MODEL_ID = {
  "11": "model-23",
  "13": "model-14",
  "14": "model-25",
  "33": "model-28",
  "40": "model-19",
  "49": "model-01",
  "56": "model-04",
  "99": "model-15",
  "112": "model-07",
  "118": "model-06",
  "119": "model-05",
  "123": "model-16",
  "127": "model-17",
  "128": "model-18",
  "137": "model-10",
  "177": "model-11",
  "202": "model-22",
  "203": "model-20",
  "204": "model-02",
  "208": "model-26",
  "209": "model-21",
  "210": "model-03",
  "212": "model-08",
  "220": "model-12",
  "226": "model-09",
  "232": "model-13",
  "234": "model-27",
  "238": "model-29", // note: Mid-Century is new or mapped cleanly
  "277": "model-24",
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cacheKey(payload) {
  return [
    payload.county,
    payload.zip,
    payload.homeType,
    payload.exteriorType,
    payload.homeAge || "na",
    payload.replacementCost_house || payload.replacementCost_condo || "na",
    payload.creditScore,
    payload.claimFree,
  ].join("|");
}

function loadCache(file) {
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  const lines = fs.readFileSync(file, "utf8").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj.k) map.set(obj.k, obj.d);
    } catch {
      // ignore truncated trailing line
    }
  }
  return map;
}

async function fetchJson(url, opts = {}, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...opts,
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "User-Agent": "RodRCode-TX-Home-Insurance-Estimator/4.0 (public TDI HelpInsure refresh)",
          ...(opts.headers || {}),
        },
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 429 || res.status >= 500) {
        const wait = attempt * 1500;
        console.warn(`  [retry ${attempt}] HTTP ${res.status} for ${url}, waiting ${wait}ms...`);
        await sleep(wait);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt === retries) throw err;
      await sleep(attempt * 1000);
    }
  }
}

function compactRows(policyData) {
  // Store minimal per-row fields in cache to keep cache lean
  return (policyData || []).map((r) => ({
    id: String(r.RPTG_INSR_ID),
    nm: r.INSR_NM,
    am: r.AMBEST_RATING || null,
    ci: typeof r.HOME_COMPLAINT_NDX === "number" ? Number(r.HOME_COMPLAINT_NDX.toFixed(2)) : null,
    pf: r.POLICY_TY_NM || null,
    w: r.with_wind ? Number(r.with_wind.RES_SAMPLE_RATE_AMT) : null,
    nw: r.without_wind ? Number(r.without_wind.RES_SAMPLE_RATE_AMT) : null,
    ed: (r.with_wind?.RATE_SUBM_EVT_EFF_DT || r.without_wind?.RATE_SUBM_EVT_EFF_DT || "").slice(0, 10) || null,
  }));
}

async function runBatch(tasks, cache, cacheStream, label) {
  const pending = tasks.filter((t) => !cache.has(cacheKey(t)));
  console.log(`[${label}] total=${tasks.length}, cached=${tasks.length - pending.length}, toFetch=${pending.length}`);
  if (pending.length === 0) return;

  let nextIdx = 0;
  let done = 0;
  let errors = 0;
  const started = Date.now();

  async function worker() {
    while (nextIdx < pending.length) {
      const i = nextIdx++;
      const payload = pending[i];
      const key = cacheKey(payload);
      try {
        const resp = await fetchJson(`${API_BASE}/residentialResults`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const rows = compactRows(resp.policyData);
        cache.set(key, rows);
        cacheStream.write(JSON.stringify({ k: key, d: rows }) + "\n");
      } catch (err) {
        errors++;
        console.error(`  [error] ${key}: ${err.message}`);
      }
      done++;
      if (done % 250 === 0 || done === pending.length) {
        const elapsed = ((Date.now() - started) / 1000).toFixed(1);
        console.log(`  [${label}] ${done}/${pending.length} (${elapsed}s, errors=${errors})`);
      }
      await sleep(DELAY_MS);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return errors;
}

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function percentile(arr, p) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor((p / 100) * (s.length - 1))));
  return s[idx];
}

function writeAtomicPair(files) {
  const tmps = [];
  const backups = [];
  const swapped = [];
  try {
    for (const [target, contents] of files) {
      const tmp = target + ".tmp";
      fs.writeFileSync(tmp, contents);
      tmps.push([tmp, target]);
    }
    for (const [, target] of tmps) {
      if (!fs.existsSync(target)) continue;
      const bak = target + ".bak";
      fs.copyFileSync(target, bak);
      backups.push([bak, target]);
    }
    try {
      for (const [tmp, target] of tmps) {
        fs.renameSync(tmp, target);
        swapped.push(target);
      }
    } catch (err) {
      for (const target of swapped) {
        const bak = target + ".bak";
        if (fs.existsSync(bak)) fs.copyFileSync(bak, target);
      }
      throw err;
    }
  } finally {
    for (const [tmp] of tmps) if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true });
    for (const [bak] of backups) if (fs.existsSync(bak)) fs.rmSync(bak, { force: true });
  }
}

async function main() {
  console.log(`HelpInsure Refresh starting (concurrency=${CONCURRENCY}, delay=${DELAY_MS}ms, cache=${CACHE_FILE})`);
  const cache = loadCache(CACHE_FILE);
  console.log(`Loaded ${cache.size} cached responses.`);
  const cacheStream = fs.createWriteStream(CACHE_FILE, { flags: "a" });

  // 1. Fetch official Texas county -> ZIP map
  const countyZips = await fetchJson(`${API_BASE}/locations/countyzips`);
  const counties = Object.keys(countyZips).sort();
  console.log(`Fetched locations/countyzips: ${counties.length} counties`);

  // Also load existing tx-counties.json to know the most-populous representative ZIP per county & TWIA counties
  const txCounties = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "tx-counties.json"), "utf8"));
  const repZipByCounty = {};
  for (const county of counties) {
    const zips = countyZips[county] || [];
    const existingDefault = txCounties.counties?.[county]?.z;
    repZipByCounty[county] = existingDefault && zips.includes(existingDefault) ? existingDefault : zips[0];
  }

  // 2. Task Group A: ALL Texas ZIPs at base house profile (Brick, 10-34 yrs, $350k, Average credit, Claim-free)
  const allZipTasks = [];
  for (const county of counties) {
    for (const zip of countyZips[county] || []) {
      allZipTasks.push({
        county,
        zip,
        claimFree: "1",
        creditScore: "2",
        rentOwn: "own",
        homeType: "house",
        exteriorType: "3",
        homeAge: "2",
        replacementCost_house: "4",
      });
    }
  }
  let fetchErrors = 0;
  fetchErrors += (await runBatch(allZipTasks, cache, cacheStream, "A:All-2339-ZIPs-Base")) || 0;

  // 3. Task Group B: 254 county representative ZIPs for Frame (Wood) exterior (captures Travelers + wood relativity statewide) & Condo ($100k)
  const countyFrameTasks = [];
  const countyCondoTasks = [];
  for (const county of counties) {
    const zip = repZipByCounty[county];
    if (!zip) continue;
    countyFrameTasks.push({
      county,
      zip,
      claimFree: "1",
      creditScore: "2",
      rentOwn: "own",
      homeType: "house",
      exteriorType: "1",
      homeAge: "2",
      replacementCost_house: "4",
    });
    countyCondoTasks.push({
      county,
      zip,
      claimFree: "1",
      creditScore: "2",
      rentOwn: "own",
      homeType: "condo",
      exteriorType: "3",
      replacementCost_condo: "6",
    });
  }
  fetchErrors += (await runBatch(countyFrameTasks, cache, cacheStream, "B1:254-Counties-Frame")) || 0;
  fetchErrors += (await runBatch(countyCondoTasks, cache, cacheStream, "B2:254-Counties-Condo")) || 0;

  // 4. Task Group C: ALL 252 HelpInsure profile combinations across 4 diverse fitting ZIPs (inland urban, coastal, west, central)
  // Fitting ZIPs: Dallas 75201, Harris 77002, Travis 78701, Galveston 77550
  const FITTING_ZIPS = [
    ["Dallas", "75201"],
    ["Harris", "77002"],
    ["Travis", "78701"],
    ["Galveston", "77550"],
  ];
  const fitTasks = [];
  for (const [county, zip] of FITTING_ZIPS) {
    for (const ext of ["1", "2", "3"]) {
      for (const age of ["1", "2", "3"]) {
        for (const rc of ["1", "2", "3", "4"]) {
          for (const credit of ["1", "2", "3"]) {
            for (const claim of ["1", "2"]) {
              fitTasks.push({
                county, zip,
                claimFree: claim, creditScore: credit, rentOwn: "own",
                homeType: "house", exteriorType: ext, homeAge: age, replacementCost_house: rc,
              });
            }
          }
        }
      }
      for (const rc of ["5", "6"]) {
        for (const credit of ["1", "2", "3"]) {
          for (const claim of ["1", "2"]) {
            fitTasks.push({
              county, zip,
              claimFree: claim, creditScore: credit, rentOwn: "own",
              homeType: "condo", exteriorType: ext, replacementCost_condo: rc,
            });
          }
        }
      }
    }
  }
  fetchErrors += (await runBatch(fitTasks, cache, cacheStream, "C:Full-252-Profiles-Fit")) || 0;

  // 5. Task Group D: Strictly HELD-OUT ZIPs & non-baseline profiles (NEVER used for fitting)
  const HOLDOUT_ZIPS = [
    ["Denton", "75068"],
    ["Galveston", "77573"],
    ["Bexar", "78209"],
    ["El Paso", "79901"],
    ["Lubbock", "79401"],
    ["Nueces", "78401"],
  ];
  const HOLDOUT_PROFILES = [
    // Diverse house profiles varying coverage, age, exterior, credit, claims
    { homeType: "house", ext: "3", age: "2", rc: "4", credit: "3", claim: "1" }, // Good credit $350k
    { homeType: "house", ext: "3", age: "2", rc: "4", credit: "1", claim: "1" }, // Poor credit $350k
    { homeType: "house", ext: "3", age: "2", rc: "4", credit: "2", claim: "2" }, // 1 claim $350k
    { homeType: "house", ext: "3", age: "1", rc: "4", credit: "2", claim: "1" }, // New home $350k
    { homeType: "house", ext: "3", age: "3", rc: "4", credit: "2", claim: "1" }, // Older 35+ yr home $350k
    { homeType: "house", ext: "3", age: "2", rc: "3", credit: "2", claim: "1" }, // $200k
    { homeType: "house", ext: "3", age: "2", rc: "2", credit: "2", claim: "1" }, // $150k
    { homeType: "house", ext: "3", age: "2", rc: "1", credit: "2", claim: "1" }, // $75k
    { homeType: "house", ext: "1", age: "2", rc: "4", credit: "2", claim: "1" }, // Frame $350k
    { homeType: "house", ext: "2", age: "2", rc: "4", credit: "2", claim: "1" }, // Stucco $350k
    { homeType: "house", ext: "1", age: "1", rc: "3", credit: "3", claim: "1" }, // Multi-factor: Frame, new, $200k, Good
    { homeType: "house", ext: "3", age: "3", rc: "2", credit: "1", claim: "1" }, // Multi-factor: Brick, old, $150k, Poor
    { homeType: "house", ext: "2", age: "1", rc: "4", credit: "3", claim: "2" }, // Multi-factor: Stucco, new, $350k, Good, 1 claim
    { homeType: "house", ext: "1", age: "3", rc: "2", credit: "3", claim: "1" }, // Multi-factor: Frame, old, $150k, Good
    { homeType: "condo", ext: "3", age: "na", rc: "6", credit: "3", claim: "1" }, // Condo $100k Good
    { homeType: "condo", ext: "1", age: "na", rc: "5", credit: "2", claim: "1" }, // Condo $50k Frame Avg
  ];
  const holdoutTasks = [];
  for (const [county, zip] of HOLDOUT_ZIPS) {
    for (const p of HOLDOUT_PROFILES) {
      const payload = {
        county, zip,
        claimFree: p.claim, creditScore: p.credit, rentOwn: "own",
        homeType: p.homeType, exteriorType: p.ext,
      };
      if (p.homeType === "house") {
        payload.homeAge = p.age;
        payload.replacementCost_house = p.rc;
      } else {
        payload.replacementCost_condo = p.rc;
      }
      holdoutTasks.push(payload);
    }
  }
  fetchErrors += (await runBatch(holdoutTasks, cache, cacheStream, "D:Holdout-Validation")) || 0;

  await new Promise((resolve) => cacheStream.end(resolve));

  // Never overwrite the shipped dataset with a partial refresh.
  const allTasks = [...allZipTasks, ...countyFrameTasks, ...countyCondoTasks, ...fitTasks, ...holdoutTasks];
  const missing = allTasks.filter((t) => !cache.has(cacheKey(t)));
  if (fetchErrors > 0 || missing.length > 0) {
    console.error(`Refresh incomplete: ${fetchErrors} fetch errors, ${missing.length} requests missing from cache. Existing data files were left unchanged. Re-run to resume.`);
    process.exit(1);
  }

  // =========================================================================
  // BUILD COMPACT OUTPUT DATASETS FROM CACHE
  // =========================================================================
  console.log("\nCompiling compact browser datasets...");

  const insurers = {};
  const effDateCounts = {};
  const zipsOut = {};
  const zipCandidates = {};
  const countyFallback = {};

  function recordInsurer(r, isCondo = false) {
    if (!insurers[r.id]) {
      const bm = BRAND_MAP[r.id] || { brand: r.nm, restricted: false };
      insurers[r.id] = {
        id: r.id,
        modelId: HI_ID_TO_MODEL_ID[r.id] || `hi-${r.id}`,
        legalName: r.nm,
        brand: bm.brand,
        restricted: Boolean(bm.restricted),
        isTwia: Boolean(bm.isTwia),
        eligibilityNote: bm.eligibilityNote || null,
        amBest: r.am || null,
        complaintIndex: r.ci,
        houseForm: isCondo ? null : r.pf,
        condoForm: isCondo ? r.pf : null,
      };
    } else {
      if (!insurers[r.id].amBest && r.am) insurers[r.id].amBest = r.am;
      if (insurers[r.id].complaintIndex == null && r.ci != null) insurers[r.id].complaintIndex = r.ci;
      if (!isCondo && !insurers[r.id].houseForm && r.pf) insurers[r.id].houseForm = r.pf;
      if (isCondo && !insurers[r.id].condoForm && r.pf) insurers[r.id].condoForm = r.pf;
    }
    if (r.ed) effDateCounts[r.ed] = (effDateCounts[r.ed] || 0) + 1;
  }

  // Gather per-ZIP base rates & county medians
  const countyAccumW = {};
  const countyAccumNW = {};

  for (const t of allZipTasks) {
    const rows = cache.get(cacheKey(t)) || [];
    const w = {};
    const nw = {};
    for (const r of rows) {
      recordInsurer(r, false);
      if (r.w != null && r.w > 0) {
        w[r.id] = r.w;
        countyAccumW[t.county] ??= {};
        countyAccumW[t.county][r.id] ??= [];
        countyAccumW[t.county][r.id].push(r.w);
      }
      if (r.nw != null && r.nw > 0) {
        nw[r.id] = r.nw;
        countyAccumNW[t.county] ??= {};
        countyAccumNW[t.county][r.id] ??= [];
        countyAccumNW[t.county][r.id].push(r.nw);
      }
    }
    const entry = { c: t.county, w };
    if (Object.keys(nw).length > 0) entry.nw = nw;
    (zipCandidates[t.zip] ??= []).push(entry);
  }

  // A ZIP can sit in more than one county, and HelpInsure prices differ by county.
  // Keep the county the Census ZIP-to-county map assigns (largest share of residents),
  // not whichever county happened to be processed last.
  const censusCounty = txCounties.zipToCounty || {};
  for (const [zip, entries] of Object.entries(zipCandidates)) {
    const preferred = censusCounty[zip];
    zipsOut[zip] = entries.find((e) => e.c === preferred) || entries[entries.length - 1];
  }

  // County fallbacks + county Frame (Wood) & Condo baselines
  for (const county of counties) {
    const w = {};
    const nw = {};
    for (const [id, arr] of Object.entries(countyAccumW[county] || {})) {
      w[id] = Math.round(median(arr));
    }
    for (const [id, arr] of Object.entries(countyAccumNW[county] || {})) {
      nw[id] = Math.round(median(arr));
    }
    const repZip = repZipByCounty[county];
    const frameRows = cache.get(cacheKey({
      county, zip: repZip, claimFree: "1", creditScore: "2", rentOwn: "own",
      homeType: "house", exteriorType: "1", homeAge: "2", replacementCost_house: "4",
    })) || [];
    const fw = {};
    const fnw = {};
    for (const r of frameRows) {
      recordInsurer(r, false);
      if (r.w != null && r.w > 0) fw[r.id] = r.w;
      if (r.nw != null && r.nw > 0) fnw[r.id] = r.nw;
    }

    const condoRows = cache.get(cacheKey({
      county, zip: repZip, claimFree: "1", creditScore: "2", rentOwn: "own",
      homeType: "condo", exteriorType: "3", replacementCost_condo: "6",
    })) || [];
    const cw = {};
    const cnw = {};
    for (const r of condoRows) {
      recordInsurer(r, true);
      if (r.w != null && r.w > 0) cw[r.id] = r.w;
      if (r.nw != null && r.nw > 0) cnw[r.id] = r.nw;
    }

    const fb = { z: repZip, w };
    if (Object.keys(nw).length > 0) fb.nw = nw;
    if (Object.keys(fw).length > 0) fb.fw = fw;
    if (Object.keys(fnw).length > 0) fb.fnw = fnw;
    if (Object.keys(cw).length > 0) fb.cw = cw;
    if (Object.keys(cnw).length > 0) fb.cnw = cnw;
    countyFallback[county] = fb;
  }

  // Fit per-insurer multi-profile relativities from ALL 252 profile combinations on FITTING_ZIPS
  // Base house profile: ext="3" (brick), age="2" (10-34), rc="4" ($350k), credit="2" (avg), claim="1" (claim-free)
  // For insurers that only appear on Frame (like Travelers 204), base is ext="1" (frame).
  const relSamples = {}; // id -> { ext: {1:[],2:[],3:[]}, age: {1:[],2:[],3:[]}, rc: {1:[],2:[],3:[],4:[]}, credit: {1:[],2:[],3:[]}, claim: {1:[],2:[]}, condoRc: {5:[],6:[]}, condoExt: {1:[],2:[],3:[]}, condoCredit: {1:[],2:[],3:[]}, condoClaim: {1:[],2:[]} }

  function ensureRel(id) {
    if (!relSamples[id]) {
      relSamples[id] = {
        ext: { "1": [], "2": [], "3": [] },
        age: { "1": [], "2": [], "3": [] },
        rc: { "1": [], "2": [], "3": [], "4": [] },
        credit: { "1": [], "2": [], "3": [] },
        claim: { "1": [], "2": [] },
        condoRc: { "5": [], "6": [] },
        condoExt: { "1": [], "2": [], "3": [] },
        condoCredit: { "1": [], "2": [], "3": [] },
        condoClaim: { "1": [], "2": [] },
      };
    }
    return relSamples[id];
  }

  // Build index of fitting data: fitMap[zip][profileStr][insurerId] = { w, nw }
  const fitMap = {};
  for (const t of fitTasks) {
    const rows = cache.get(cacheKey(t)) || [];
    for (const r of rows) recordInsurer(r, t.homeType === "condo");
    fitMap[t.zip] ??= {};
    const pk = t.homeType === "house"
      ? `H|${t.exteriorType}|${t.homeAge}|${t.replacementCost_house}|${t.creditScore}|${t.claimFree}`
      : `C|${t.exteriorType}|${t.replacementCost_condo}|${t.creditScore}|${t.claimFree}`;
    fitMap[t.zip][pk] = {};
    for (const r of rows) {
      fitMap[t.zip][pk][r.id] = { w: r.w, nw: r.nw };
    }
  }

  // Compute pairwise marginal relativities across ALL combinations (so every single profile combination contributes!)
  for (const [, zip] of FITTING_ZIPS) {
    const zm = fitMap[zip] || {};
    for (const ext of ["1", "2", "3"]) {
      for (const age of ["1", "2", "3"]) {
        for (const rc of ["1", "2", "3", "4"]) {
          for (const credit of ["1", "2", "3"]) {
            for (const claim of ["1", "2"]) {
              const cur = zm[`H|${ext}|${age}|${rc}|${credit}|${claim}`] || {};
              const refExt = zm[`H|3|${age}|${rc}|${credit}|${claim}`] || {};
              const refAge = zm[`H|${ext}|2|${rc}|${credit}|${claim}`] || {};
              const refRc = zm[`H|${ext}|${age}|4|${credit}|${claim}`] || {};
              const refCredit = zm[`H|${ext}|${age}|${rc}|2|${claim}`] || {};
              const refClaim = zm[`H|${ext}|${age}|${rc}|${credit}|1`] || {};

              for (const [id, val] of Object.entries(cur)) {
                const rate = val.w ?? val.nw;
                if (!rate || rate <= 0) continue;
                const s = ensureRel(id);
                const pick = (obj) => (val.w != null ? obj[id]?.w : obj[id]?.nw);
                if (pick(refExt) > 0) s.ext[ext].push(rate / pick(refExt));
                if (pick(refAge) > 0) s.age[age].push(rate / pick(refAge));
                if (pick(refRc) > 0) s.rc[rc].push(rate / pick(refRc));
                if (pick(refCredit) > 0) s.credit[credit].push(rate / pick(refCredit));
                if (pick(refClaim) > 0) s.claim[claim].push(rate / pick(refClaim));
              }
            }
          }
        }
      }
      // Condo relativities
      for (const rc of ["5", "6"]) {
        for (const credit of ["1", "2", "3"]) {
          for (const claim of ["1", "2"]) {
            const cur = zm[`C|${ext}|${rc}|${credit}|${claim}`] || {};
            const refExt = zm[`C|3|${rc}|${credit}|${claim}`] || {};
            const refRc = zm[`C|${ext}|6|${credit}|${claim}`] || {};
            const refCredit = zm[`C|${ext}|${rc}|2|${claim}`] || {};
            const refClaim = zm[`C|${ext}|${rc}|${credit}|1`] || {};
            for (const [id, val] of Object.entries(cur)) {
              const rate = val.w ?? val.nw;
              if (!rate || rate <= 0) continue;
              const s = ensureRel(id);
              const pick = (obj) => (val.w != null ? obj[id]?.w : obj[id]?.nw);
              if (pick(refExt) > 0) s.condoExt[ext].push(rate / pick(refExt));
              if (pick(refRc) > 0) s.condoRc[rc].push(rate / pick(refRc));
              if (pick(refCredit) > 0) s.condoCredit[credit].push(rate / pick(refCredit));
              if (pick(refClaim) > 0) s.condoClaim[claim].push(rate / pick(refClaim));
            }
          }
        }
      }
    }
  }

  function medRound(arr, def = 1.0) {
    const m = median(arr);
    return m != null && Number.isFinite(m) && m > 0 ? Number(m.toFixed(4)) : def;
  }

  const profileFactors = {};
  for (const [id, s] of Object.entries(relSamples)) {
    profileFactors[id] = {
      ext: { "1": medRound(s.ext["1"]), "2": medRound(s.ext["2"]), "3": 1.0 },
      age: { "1": medRound(s.age["1"]), "2": 1.0, "3": medRound(s.age["3"]) },
      rc: { "1": medRound(s.rc["1"], 0.35), "2": medRound(s.rc["2"], 0.55), "3": medRound(s.rc["3"], 0.68), "4": 1.0 },
      credit: { "1": medRound(s.credit["1"], 1.35), "2": 1.0, "3": medRound(s.credit["3"], 0.85) },
      claim: { "1": 1.0, "2": medRound(s.claim["2"], 1.25) },
      condoRc: { "5": medRound(s.condoRc["5"], 0.65), "6": 1.0 },
      condoExt: { "1": medRound(s.condoExt["1"]), "2": medRound(s.condoExt["2"]), "3": 1.0 },
      condoCredit: { "1": medRound(s.condoCredit["1"], 1.35), "2": 1.0, "3": medRound(s.condoCredit["3"], 0.85) },
      condoClaim: { "1": 1.0, "2": medRound(s.condoClaim["2"], 1.25) },
    };
  }

  // Evaluate strictly HELD-OUT accuracy on HOLDOUT_ZIPS x HOLDOUT_PROFILES
  const holdoutErrorsAll = [];
  const holdoutErrorsInland = [];
  const holdoutErrorsCoastal = [];
  const holdoutByInsurer = {}; // id -> { all: [], inland: [], coastal: [] }
  const COASTAL_HOLDOUT = new Set(["Galveston", "Nueces"]);

  for (const t of holdoutTasks) {
    const rows = cache.get(cacheKey(t)) || [];
    const isCoastal = COASTAL_HOLDOUT.has(t.county);
    const zData = zipsOut[t.zip];
    const fb = countyFallback[t.county];

    for (const r of rows) {
      if (r.id === "101") continue; // skip TWIA standalone in general carrier holdout
      const actual = r.w ?? r.nw;
      const useWind = r.w != null;
      if (!actual || actual <= 0) continue;

      const pf = profileFactors[r.id];
      if (!pf) continue;

      let pred = null;
      if (t.homeType === "house") {
        // Base rate from ZIP (or county Frame fallback for frame-only insurers like Travelers)
        let base = useWind ? zData?.w?.[r.id] : zData?.nw?.[r.id];
        let extMult = pf.ext[t.exteriorType] ?? 1.0;
        if (!base && t.exteriorType === "1") {
          base = useWind ? fb?.fw?.[r.id] : fb?.fnw?.[r.id];
          extMult = 1.0;
        }
        if (!base) continue;
        pred = base * extMult * (pf.age[t.homeAge] ?? 1.0) * (pf.rc[t.replacementCost_house] ?? 1.0) * (pf.credit[t.creditScore] ?? 1.0) * (pf.claim[t.claimFree] ?? 1.0);
      } else {
        const base = useWind ? fb?.cw?.[r.id] : fb?.cnw?.[r.id];
        if (!base) continue;
        pred = base * (pf.condoExt[t.exteriorType] ?? 1.0) * (pf.condoRc[t.replacementCost_condo] ?? 1.0) * (pf.condoCredit[t.creditScore] ?? 1.0) * (pf.condoClaim[t.claimFree] ?? 1.0);
      }

      const errPct = Math.abs((pred - actual) / actual) * 100;
      holdoutErrorsAll.push(errPct);
      if (isCoastal) holdoutErrorsCoastal.push(errPct);
      else holdoutErrorsInland.push(errPct);

      holdoutByInsurer[r.id] ??= { all: [], inland: [], coastal: [] };
      holdoutByInsurer[r.id].all.push(errPct);
      if (isCoastal) holdoutByInsurer[r.id].coastal.push(errPct);
      else holdoutByInsurer[r.id].inland.push(errPct);
    }
  }

  const holdoutSummary = {
    overall: {
      n: holdoutErrorsAll.length,
      medianErrPct: Number((median(holdoutErrorsAll) ?? 0).toFixed(2)),
      p90ErrPct: Number((percentile(holdoutErrorsAll, 90) ?? 0).toFixed(2)),
    },
    inland: {
      n: holdoutErrorsInland.length,
      medianErrPct: Number((median(holdoutErrorsInland) ?? 0).toFixed(2)),
      p90ErrPct: Number((percentile(holdoutErrorsInland, 90) ?? 0).toFixed(2)),
    },
    coastal: {
      n: holdoutErrorsCoastal.length,
      medianErrPct: Number((median(holdoutErrorsCoastal) ?? 0).toFixed(2)),
      p90ErrPct: Number((percentile(holdoutErrorsCoastal, 90) ?? 0).toFixed(2)),
    },
    byInsurer: {},
  };

  for (const [id, buckets] of Object.entries(holdoutByInsurer)) {
    const med = median(buckets.all);
    const p90 = percentile(buckets.all, 90);
    const coastalMed = median(buckets.coastal);
    const inlandMed = median(buckets.inland);
    // Closed list of reliability labels (P5): "Higher" | "Moderate" | "Rough"
    let reliability = "Moderate";
    if (med != null && med <= 8) reliability = "Higher";
    else if (med != null && med > 18) reliability = "Rough";

    holdoutSummary.byInsurer[id] = {
      n: buckets.all.length,
      medianErrPct: Number((med ?? 0).toFixed(2)),
      p90ErrPct: Number((p90 ?? 0).toFixed(2)),
      inlandMedianErrPct: inlandMed != null ? Number(inlandMed.toFixed(2)) : null,
      coastalMedianErrPct: coastalMed != null ? Number(coastalMed.toFixed(2)) : null,
      reliability,
    };
  }

  // Pick dominant effective date
  const effectiveDate = Object.entries(effDateCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "2025-06-01";
  const retrievedDate = new Date().toISOString().slice(0, 10);

  const zipCountyHints = {};
  for (const [zip, county] of Object.entries(censusCounty)) {
    if (!Object.hasOwn(zipsOut, zip) && Object.hasOwn(countyFallback, county)) zipCountyHints[zip] = county;
  }

  const zipsDataset = {
    version: 4,
    source: "Texas Department of Insurance (TDI) & OPIC HelpInsure.com",
    sourceUrl: "https://www.helpinsure.com/residential.html",
    effectiveDate,
    retrievedDate,
    baseProfile: {
      homeType: "house",
      exterior: "brick",
      homeAge: "10-34 years",
      replacementCost: 350000,
      credit: "average",
      claims: "claim-free 5 years",
    },
    zipCount: Object.keys(zipsOut).length,
    countyCount: counties.length,
    insurers,
    zips: zipsOut,
    countyFallback,
    zipCountyHints,
  };

  const profilesDataset = {
    version: 4,
    effectiveDate,
    retrievedDate,
    fittingZips: FITTING_ZIPS.map(([c, z]) => ({ county: c, zip: z })),
    holdoutZips: HOLDOUT_ZIPS.map(([c, z]) => ({ county: c, zip: z })),
    profileFactors,
    holdoutSummary,
  };

  // Refuse to replace good data with a partial download, then write both files
  // to temp files and swap them in so an interrupted run cannot leave a half-written file.
  const zipCount = Object.keys(zipsOut).length;
  if (zipCount < 2000 || counties.length < 250 || Object.keys(insurers).length < 30) {
    throw new Error("Refresh looks incomplete (ZIPs " + zipCount + ", counties " + counties.length + ", insurers " + Object.keys(insurers).length + "); existing data left unchanged");
  }
  const pendingWrites = [
    [path.join(DATA_DIR, "helpinsure-zips.json"), JSON.stringify(zipsDataset)],
    [path.join(DATA_DIR, "helpinsure-profiles.json"), JSON.stringify(profilesDataset, null, 2)],
  ];
  writeAtomicPair(pendingWrites);

  const zipSizeKB = (fs.statSync(path.join(DATA_DIR, "helpinsure-zips.json")).size / 1024).toFixed(1);
  const profSizeKB = (fs.statSync(path.join(DATA_DIR, "helpinsure-profiles.json")).size / 1024).toFixed(1);

  console.log(`\n=== DONE ===`);
  console.log(`Effective date: ${effectiveDate} | Retrieved: ${retrievedDate}`);
  console.log(`Insurers discovered: ${Object.keys(insurers).length}`);
  console.log(`ZIPs saved: ${Object.keys(zipsOut).length} (${zipSizeKB} KB) | Profiles (${profSizeKB} KB)`);
  console.log(`Held-out accuracy (n=${holdoutSummary.overall.n}): overall median=${holdoutSummary.overall.medianErrPct}% (p90=${holdoutSummary.overall.p90ErrPct}%)`);
  console.log(`  Inland  (n=${holdoutSummary.inland.n}): median=${holdoutSummary.inland.medianErrPct}% (p90=${holdoutSummary.inland.p90ErrPct}%)`);
  console.log(`  Coastal (n=${holdoutSummary.coastal.n}): median=${holdoutSummary.coastal.medianErrPct}% (p90=${holdoutSummary.coastal.p90ErrPct}%)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
