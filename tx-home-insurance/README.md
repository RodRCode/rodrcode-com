# Texas Homeowners Insurance Estimator (v4)

Client-side, browser-only Texas homeowners and condo insurance estimator covering **2,063 Texas ZIP codes across all 254 counties** and **33 insurers** reported in public Texas Department of Insurance (TDI) & OPIC HelpInsure data.

## Architecture

- `engine/zipEstimator.js` — v4 ZIP-level multi-profile rating engine: uses direct HelpInsure ZIP-level sample rates (with labeled county fallback only when a ZIP has no direct sample), per-insurer relativities fitted across all 252 HelpInsure profile combinations (construction, home age, coverage, credit, claims, condo), brand-name grouping, separate restricted-eligibility and no-wind (+TWIA) views, and closed-list reliability labels (`Higher`, `Moderate`, `Rough`) grounded in held-out error.
- `engine/carriers/` & `engine/sharedEngine.js` — Detailed carrier rate engines (plain ES modules, no build step required for GitHub Pages).
- `data/helpinsure-zips.json` & `data/helpinsure-profiles.json` — Generated ZIP-level sample dataset, effective date, fitted multi-profile relativities, and strictly held-out error measurements.
- `index.html`, `app.js`, `styles.css`, `view-init.js` — Static browser UI with strict Content-Security-Policy (`style-src-attr 'none'`, no inline scripts or styles), sticky bottom price bar in Simple and Advanced modes on desktop and phone, `?` explainers (mouse hover, keyboard focus, click-to-pin on desktop; first tap on touch), an "Even more details" panel organized into topic groups (coverage amounts, deductibles, roof, home features and safety, discounts, add-on coverages, and other), each with its own button and "Reset this section", a "settings changed" summary, and URL/back-button sync of every setting, and Simple/Advanced modes.
- `scripts/refresh-helpinsure.mjs` — Single-command HelpInsure public data refresh script.
- `tests/` — Automated engine, ZIP estimator, holdout accuracy, and Playwright browser tests.

## Refreshing Public HelpInsure Data (One Command)

The monthly watch checks HelpInsure's effective date. When TDI publishes new sample rates, run a single command from `tx-home-insurance/`:

```bash
node scripts/refresh-helpinsure.mjs
```

The script politely throttles requests (configurable via `--concurrency` and `--delay`), caches responses to a JSONL file (`--cache`) so interrupted runs resume automatically, updates `data/helpinsure-zips.json` and `data/helpinsure-profiles.json` (including the effective date displayed on the page), and prints updated held-out accuracy metrics.

## Methodology & Held-Out Accuracy

- **ZIP-level state samples:** Direct HelpInsure sample rates for 2,063 Texas ZIP codes (all 254 counties). County medians are used only as a labeled fallback when a ZIP has no direct sample, or for frame-only / condo baselines.
- **Multi-profile fitting & strict holdout:** Per-insurer relativities (exterior wall type, home age, rebuild cost, credit tier, claims history, and condo) are fitted from all 252 HelpInsure profile combinations across 4 fitting ZIPs and evaluated on **96 strictly held-out ZIP × profile checks (n = 2,662 insurer-profile evaluations)** never used during fitting.
  - **Overall held-out median error:** **3.92%** (90th percentile **20.13%**), down from 15.3% in v3.
  - **Inland held-out median error:** **3.49%** (90th percentile **19.69%**).
  - **Coastal held-out median error:** **5.03%** (90th percentile **20.64%**).
- **Comparable rankings only:** Coastal policies that exclude wind and hail (or carry anomalously low coastal sample rates) are separated from comparable wind-included rankings and shown with estimated combined costs alongside TWIA windstorm coverage.
- **Insurers not in HelpInsure:** Some major Texas insurers (such as Texas Farm Bureau and Allstate's inland policies) do not publish sample rates in TDI HelpInsure.

## Coverage Defaults Based on Rebuild Cost

`engine/coverageDefaults.js` derives starting coverage from the rebuild cost. For houses:

| Rebuild cost | Personal liability | Medical payments to guests | Extra rebuild coverage |
| --- | --- | --- | --- |
| Under $400,000 | $300,000 | $5,000 | Off |
| $400,000–$999,999 | $500,000 | $5,000 | Off |
| $1,000,000 and above | $1,000,000 | $10,000 | On |

The top tier also suggests considering a separate umbrella policy, which is not included in the estimate. Belongings stay at 50% of the rebuild cost, other structures at 10%, and living expenses away from home at 20%, so their dollar amounts scale with the home. Other add-ons depend on the home or the household's preferences and stay off unless chosen. Condo estimates keep the standard settings because they do not price these details.

Sources: [Texas Department of Insurance other structures](https://www.tdi.texas.gov/tips/home-insurance-structures-covered.html), [Texas Department of Insurance glossary](https://www.tdi.texas.gov/consumer/home-insurance-glossary.html), [Insurance Information Institute belongings and extended replacement cost](https://www.iii.org/article/insurance-for-your-house-and-personal-possessions), and [Insurance.com liability guidance](https://www.insurance.com/home-insurance/personal-liability-coverage/how-much-personal-liability-coverage-do-i-need). The exact tier boundaries are judgment calls, documented with additional sources in the module.

Settings the visitor changes remain as chosen. "Use recommended", each section's reset, and the explorer's Reset restore automatic values. Shared links save only coverage settings the visitor chose.

## Running Tests

```bash
node --test tests/*.test.mjs
```

## Privacy & Security

All calculations run 100% locally in the visitor's browser. No entered home details, ZIP codes, or current premiums are transmitted to any server.

## Separate Flood Insurance Estimate & Refresh

Standard Texas homeowners and condo policies do not cover flood damage, so the page includes a dedicated, lazy-loaded **Flood Insurance Estimate** section backed by public FEMA National Flood Insurance Program (NFIP) Risk Rating 2.0 data.

- `engine/flood.js` — Pure ES module estimating typical annual Texas flood insurance cost (25th–75th percentile range + midpoint) by ZIP (with empirical Bayes shrinkage to county and statewide fallback), flood zone, building/contents coverage (up to the $250,000 / $100,000 NFIP limits), deductible, foundation, floors, elevation/first-floor height, and house vs. condo occupancy.
- `data/flood-nfip-tx.json` — Compact (~118 KB) dataset built from 406,332 active single-family and 4,262 condo primary-residence policies across 1,522 Texas ZIPs and 223 counties from OpenFEMA `NfipPolicies` v3 (as of December 12, 2026). Strictly held-out accuracy on 81,267 unseen policies: 16.0% median error, 65.1% within 25%, 49.9% inside the 25th–75th percentile range.
- `scripts/refresh-fema-flood.mjs` — Single-command OpenFEMA v3 refresh script with polite throttling, optional NDJSON cache (`--input` / `--save-cache`), atomic file replacement, and built-in 20% holdout validation:

```bash
node scripts/refresh-fema-flood.mjs
```

## Paid-Premium Scaling, Per-Insurer Calibration & Rate Changes

- `data/paid-premium-scales.json` / `engine/paidScales.js` — county factors that scale the June 1, 2025 state sample prices to 2025 Texas paid-premium averages, plus shrunk per-insurer calibration factors (`insurerFactors`, clamped by `insurerFactorClamp`). Fallback order: ZIP (when available) → county (≥ 250 policies) → region → statewide.
- `data/rate-trends.json` / `engine/rateTrends.js` — cumulative rate changes since June 1, 2025, by insurer, with county values where a public county table exists. Fallback order: county value → insurer statewide value → market-wide weighted average. Factors are clamped (default 0.70–1.50).
- `data/rate-trend-county-exhibits.json` — public county rate-change tables used by the rate-change refresh.

Refresh (run from `tx-home-insurance/`; each script writes temp files and swaps them in only after every check passes, so a failed run leaves the current data untouched):

```bash
node scripts/refresh-rate-trends.mjs            # uses data/rate-trend-county-exhibits.json
node scripts/refresh-paid-scales.mjs            # run after the rate-change refresh
```

After refreshing, run `node --test tests/*.test.mjs` and update the "Prices updated for rate changes through <month year>" badge in `index.html` if the month changed.
