# Texas Homeowners Insurance Estimator (v4)

Client-side, browser-only Texas homeowners and condo insurance estimator covering **2,063 Texas ZIP codes across all 254 counties** and **33 insurers** reported in public Texas Department of Insurance (TDI) & OPIC HelpInsure data.

## Architecture

- `engine/zipEstimator.js` — v4 ZIP-level multi-profile rating engine: uses direct HelpInsure ZIP-level sample rates (with labeled county fallback only when a ZIP has no direct sample), per-insurer relativities fitted across all 252 HelpInsure profile combinations (construction, home age, coverage, credit, claims, condo), brand-name grouping, separate restricted-eligibility and no-wind (+TWIA) views, and closed-list reliability labels (`Higher`, `Moderate`, `Rough`) grounded in held-out error.
- `engine/carriers/` & `engine/sharedEngine.js` — Detailed carrier rate engines (plain ES modules, no build step required for GitHub Pages).
- `data/helpinsure-zips.json` & `data/helpinsure-profiles.json` — Generated ZIP-level sample dataset, effective date, fitted multi-profile relativities, and strictly held-out error measurements.
- `index.html`, `app.js`, `styles.css`, `view-init.js` — Static browser UI with strict Content-Security-Policy (`style-src-attr 'none'`, no inline scripts or styles), mobile sticky bottom price bar, `?` explainers (mouse hover, keyboard focus, click-to-pin on desktop; first tap on touch), an "Even more details" panel organized into topic groups (coverage amounts, deductibles, roof, home features and safety, discounts, add-on coverages, and other), each with its own button and "Reset this section", a "settings changed" summary, and URL/back-button sync of every setting, and Simple/Advanced modes.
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

## Running Tests

```bash
node --test tests/*.test.mjs
```

## Privacy & Security

All calculations run 100% locally in the visitor's browser. No entered home details, ZIP codes, or current premiums are transmitted to any server.
