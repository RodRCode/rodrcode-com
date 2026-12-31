#!/usr/bin/env node
/**
 * Refreshes data/rate-trends.json and engine/rateTrends.js from official
 * Texas Department of Insurance (TDI) Home and Auto Rate Filings on
 * data.texas.gov (dataset iubg-btfs), optionally merged with local public
 * county rate-change exhibit tables.
 *
 * Usage:
 *   node scripts/refresh-rate-trends.mjs
 *   node scripts/refresh-rate-trends.mjs --as-of 2026-12-31 --county-exhibits /path/to/county-exhibits.json
 *   node scripts/refresh-rate-trends.mjs --local-tdi /path/to/tdi-iubg-btfs.json --county-exhibits /path/to/county-exhibits.json
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const TDI_API_URL = "https://data.texas.gov/resource/iubg-btfs.json";
const HELPINSURE_BASELINE = "2025-06-01";
const CLAMP = [0.70, 1.50];

// Approximate 2025 TDI Texas Homeowners policy counts (thousands) for market-share-weighted fallback
const POLICY_WEIGHTS = {
  "49": 1469, "17": 833, "137": 383, "203": 294, "204": 274,
  "56": 272, "119": 250, "118": 150, "112": 120,
  "33": 220, "238": 180, "52": 80, "210": 180, "208": 160,
  "40": 60, "114": 60, "13": 140, "123": 70, "202": 120,
  "11": 90, "127": 50, "128": 50, "232": 60, "14": 40,
  "220": 25, "234": 20, "177": 40, "99": 50, "212": 30, "226": 30, "277": 25,
};

// Known product/program filters and memo-verified Owners overrides (avoiding Renters/Condo/duplicate filings)
const EXCLUDE_SERFF = new Set([
  "USAA-134477791", // TX Renters Rate Revision
  "ALSE-134500399", // AVPIC Condo
  "ALSE-135174703", // AVPIC Condo
  "MERY-134420380", // Superseded/duplicate of MERY-134664807 (both RL29 +8.5% eff 2025-08-27)
  "AMSI-134402892", // Legacy HO-B form (estimator uses HO-3 / HOH: AMSI-134412556)
  "AMSI-134790184", // Pending 2026 ASI cut (form unconfirmed; kept out until verified)
  "AMSI-134971146", // Pending 2026 ASI cut (form unconfirmed; kept out until verified)
  "AMSI-134794225", // Pending Dec 2026 / Feb 2027 ASI cut (form unconfirmed)
  "AMSI-135167859", // ASI Condominium
]);

// Memo-verified Owners-only percentage overrides where TDI lists combined Owners + Unit-Owners
const OWNERS_PCT_OVERRIDE = {
  "USAA-134443395": 3.0, // Explanatory Memo p.1: Owners +3.0%, Unit-Owners +10.0%, Combined +3.1%
};

// County exhibit linkage for filings whose public county exhibit has been extracted
const COUNTY_EXHIBIT_MAP = {
  "USAA-134863482": { key: "USAA-134863482", exhibitSw: 7.2 },
  "SFMA-135023749": { key: "SFMA-135023749" },
  "IACA-134686706": { key: "IACA-134686706" },
  "CNNB-134752879": { key: "CNNB-134752879" },
  "HART-134609036": { key: "HART-134609036" },
  "HART-134800139": { key: "HART-134800139" },
  "AMSI-134412556": { key: "AMSI-134412556" },
};

function norm(s) {
  return String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

function parsePct(s) {
  if (s == null) return null;
  const m = String(s).match(/[-+]?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function formatMonthYear(isoDate) {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})/);
  if (!m) return "December 2026";
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  return `${months[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function clamp(v, lo = CLAMP[0], hi = CLAMP[1]) {
  return Math.max(lo, Math.min(hi, v));
}

async function fetchTdiRows() {
  const qs = new URLSearchParams({
    $where: "state_type_of_insurance = 'Homeowners' AND received_date >= '2024-06-01T00:00:00'",
    $limit: "5000",
    $order: "received_date DESC",
  });
  const res = await fetch(`${TDI_API_URL}?${qs.toString()}`, {
    headers: { "User-Agent": "tx-home-insurance-refresh/1.0" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${TDI_API_URL}`);
  return res.json();
}

function argVal(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const asOfDate = argVal("--as-of", new Date().toISOString().slice(0, 10));
  const localTdi = argVal("--local-tdi", null);
  const countyExhibitsPath = argVal("--county-exhibits", null);

  const zipData = JSON.parse(fs.readFileSync(path.join(root, "data/helpinsure-zips.json"), "utf8"));
  const tdiRows = localTdi
    ? JSON.parse(fs.readFileSync(localTdi, "utf8"))
    : await fetchTdiRows();
  const countyExhibits = countyExhibitsPath && fs.existsSync(countyExhibitsPath)
    ? JSON.parse(fs.readFileSync(countyExhibitsPath, "utf8"))
    : {};

  // Index TDI Homeowners rows by normalized company name
  const allByCompany = new Map();
  for (const r of tdiRows) {
    if (r.state_subtype_of_insurance !== "Homeowners") continue;
    const key = norm(r.company_name);
    if (!allByCompany.has(key)) allByCompany.set(key, []);
    allByCompany.get(key).push(r);
  }

  const insurersOut = {};
  let wSum = 0;
  let vSum = 0;

  for (const id of Object.keys(zipData.insurers || {}).sort((a, b) => Number(a) - Number(b))) {
    const meta = zipData.insurers[id];
    const rows = allByCompany.get(norm(meta.legalName)) || [];

    if (meta.isTwia || id === "101") {
      // TWIA 2025 and 2026 residential annual rate filings were 0.0%
      insurersOut[id] = {
        factor: 1.0,
        effectiveDate: null,
        basis: "zero",
      };
      continue;
    }
    if (!rows.length) {
      // No TDI rows found -> will receive market-weighted fallback factor
      insurersOut[id] = {
        factor: null,
        effectiveDate: null,
        basis: "market-fallback",
      };
      continue;
    }

    // Collect post-HelpInsure filings effective on or before asOfDate (using NB date, falling back to RN date)
    const applied = [];
    const seenSerff = new Set();
    for (const r of rows) {
      const sid = String(r.serff_id || "").trim();
      if (!sid || EXCLUDE_SERFF.has(sid) || seenSerff.has(sid)) continue;
      const prod = String(r.product_name || "");
      if (/renters|tenant|excess flood|condo/i.test(prod) && meta.houseForm) continue;

      const rawPct = parsePct(r.percent_change);
      const pct = Object.hasOwn(OWNERS_PCT_OVERRIDE, sid) ? OWNERS_PCT_OVERRIDE[sid] : rawPct;
      if (pct == null) continue;

      const effNb = String(r.effective_date_new_business || "").slice(0, 10);
      const effRn = String(r.effective_date_renewal || "").slice(0, 10);
      const eff = effNb || effRn;
      if (!eff || eff <= HELPINSURE_BASELINE || eff > asOfDate) continue;

      // Keep 0% filings ONLY if they have a county rebalancing exhibit (e.g. HART-134800139)
      const hasCountyEx = Object.hasOwn(COUNTY_EXHIBIT_MAP, sid) && countyExhibits[COUNTY_EXHIBIT_MAP[sid].key];
      if (Math.abs(pct) < 1e-9 && !hasCountyEx) continue;

      seenSerff.add(sid);
      applied.push({ serff: sid, pct, eff, effNb, effRn, hasCountyEx });
    }

    applied.sort((a, b) => a.eff.localeCompare(b.eff));

    if (!applied.length) {
      insurersOut[id] = {
        factor: 1.0,
        effectiveDate: null,
        basis: "zero",
      };
      if (!meta.isTwia && id !== "101") {
        const w = POLICY_WEIGHTS[id] || 20;
        wSum += w;
        vSum += w * 1.0;
      }
      continue;
    }

    let swFactor = 1.0;
    let latestEff = null;
    const countyAccum = {};
    let usedCounty = false;

    for (const f of applied) {
      swFactor *= (1 + f.pct / 100);
      if (!latestEff || f.eff > latestEff) latestEff = f.eff;
    }

    // Build county multipliers if any applied filing has a county exhibit
    const countyKeys = new Set();
    for (const f of applied) {
      if (f.hasCountyEx) {
        const ex = countyExhibits[COUNTY_EXHIBIT_MAP[f.serff].key];
        for (const c of Object.keys(ex)) countyKeys.add(c);
      }
    }
    if (countyKeys.size > 0) {
      usedCounty = true;
      for (const c of [...countyKeys].sort()) {
        let cf = 1.0;
        for (const f of applied) {
          if (f.hasCountyEx) {
            const spec = COUNTY_EXHIBIT_MAP[f.serff];
            const ex = countyExhibits[spec.key];
            if (ex && ex[c] != null) {
              const cPct = ex[c];
              if (spec.exhibitSw != null && spec.exhibitSw !== f.pct) {
                cf *= (1 + cPct / 100) * ((1 + f.pct / 100) / (1 + spec.exhibitSw / 100));
              } else {
                cf *= (1 + cPct / 100);
              }
              continue;
            }
          }
          cf *= (1 + f.pct / 100);
        }
        countyAccum[c] = Number(clamp(cf).toFixed(4));
      }
    }

    const entry = {
      factor: Number(clamp(swFactor).toFixed(4)),
      effectiveDate: latestEff,
      basis: usedCounty ? "county" : "statewide",
    };
    if (usedCounty) entry.counties = countyAccum;
    insurersOut[id] = entry;

    if (!meta.isTwia && id !== "101") {
      const w = POLICY_WEIGHTS[id] || 20;
      wSum += w;
      vSum += w * swFactor;
    }
  }

  const marketFallbackFactor = Number(clamp(wSum > 0 ? vSum / wSum : 1.0).toFixed(4));
  for (const entry of Object.values(insurersOut)) {
    if (entry.basis === "market-fallback") {
      entry.factor = marketFallbackFactor;
    }
  }

  const output = {
    version: "1.0",
    asOfDate,
    asOfLabel: formatMonthYear(asOfDate),
    helpInsureBaselineDate: HELPINSURE_BASELINE,
    retrievedDate: new Date().toISOString().slice(0, 10),
    source: "Texas Department of Insurance (TDI) public Homeowners rate-change records (data.texas.gov, iubg-btfs) and public county rate-change exhibits",
    sourceUrl: "https://data.texas.gov/dataset/Home-and-auto-rate-filings/iubg-btfs",
    clamp: CLAMP,
    marketFallbackFactor,
    insurers: insurersOut,
  };

  const jsonPath = path.join(root, "data/rate-trends.json");
  const jsPath = path.join(root, "engine/rateTrends.js");
  fs.writeFileSync(jsonPath, JSON.stringify(output, null, 2) + "\n");
  fs.writeFileSync(
    jsPath,
    `// Auto-generated by scripts/refresh-rate-trends.mjs — do not edit by hand.\nexport const RATE_TRENDS = ${JSON.stringify(output)};\n`
  );

  const counts = { county: 0, statewide: 0, zero: 0, "market-fallback": 0 };
  for (const e of Object.values(insurersOut)) counts[e.basis] = (counts[e.basis] || 0) + 1;
  console.log(`Wrote ${jsonPath} and ${jsPath}`);
  console.log(`asOf: ${asOfDate} (${output.asOfLabel}) | marketFallbackFactor: ${marketFallbackFactor} | counts:`, counts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
