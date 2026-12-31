# Texas Homeowners Insurance Estimator

Client-side, browser-only Texas homeowners insurance estimator covering all 254 Texas counties and 28 insurers.

## Architecture

- `engine/` — **Single source of truth** for the shared rating engine and carrier model adapters (plain ES modules, no build step required for GitHub Pages).
- `data/` — Carrier rate models (`model-01.json` through `model-28.json`), shared lookup tables, `tx-counties.json` (254 counties with Census 2024 ACS 5-Year most-populous ZCTA defaults, population-weighted county ZIP normalization for ZIP-priced insurers, and TWIA coastal metadata), `validation-status.json` (generated sample-match and holdout status), and `manifest.json`.
- `index.html`, `app.js`, `styles.css`, `view-init.js` — Static browser UI with strict Content-Security-Policy (`style-src-attr 'none'`, no inline scripts or styles).
- `scripts/build-validation.mjs` — Sample-match & holdout accuracy harness: checks all 28 models across all 254 counties at each county's auto-filled most-populous ZIP, evaluates 12 non-calibration holdout profiles, and regenerates `data/validation-status.json`.
- `tests/` — Automated unit, sample-match & holdout accuracy harness, and Playwright browser tests.

## Methodology & Limitations

- **Matched to state sample prices (not independently validated).** County multipliers are matched to public TDI HelpInsure sample prices for one standard profile per county ($350,000 dwelling, 2006 home, good credit, claims-free). Because county factors are derived from that single sample profile per county, matching those same county samples proves internal consistency rather than independent validation.
- **Real holdout check.** To measure out-of-sample error, the harness tests all insurers against 12 non-calibration TDI HelpInsure profiles (`tests/fixtures/holdout-profiles.json`) varying dwelling coverage ($150k, $200k, $350k), home age (1980, 2006, 2022), and credit tier (good, average) across 5 counties (Denton, Harris, Travis, Galveston, El Paso). Median holdout error is **15.3%** (90th percentile 39.0%) for detailed rate models and **10.1%** (90th percentile 40.5%) for rough estimate models.
- **Tolerances & skipped pairs.** County sample-match tolerances are grounded in those holdout errors: **15%** for detailed models and **20%** for rough estimates. Out of 7,112 possible insurer × county pairs (28 × 254), **297 pairs** have no public state sample (including Travelers in all 254 counties) and are reported separately as skipped; **31 additional pairs** (7 Encompass, 24 Integon) exceed the 15% tolerance at the county's auto-filled ZIP due to wide within-county ZIP dispersion. All skipped and out-of-tolerance pairs are placed in **"Not enough data for your area"** rather than ranked.
- **Within-county ZIP normalization.** For the two ZIP-priced insurers (Encompass and Integon), within-county ZIP variation is centered on the county sample using a Census 2024 population-weighted average of the carrier's ZIP factors across the county rather than anchoring to a single benchmark ZIP.
- **Coastal wind in the samples.** All 254-county sample rates come from TDI HelpInsure's **"with wind coverage"** (`EXCLUDE_WIND_COV_FL = "N"`) dataset. HelpInsure separately publishes **"without wind coverage"** rates for TWIA coastal counties. Insurers that only publish wind-excluded rates in a coastal county (such as Auto Club Indemnity / AAA and Nationwide Mutual in Galveston) have no wind-included sample there and go to "Not enough data for your area." Four insurers whose coastal wind-included sample prices are anomalously low (<0.65× inland Denton, near wind-excluded levels) carry a **"Wind/hail may be separate (TWIA)"** label on both mobile cards and desktop rows.

## Running Tests

```bash
node --test tests/*.test.mjs
```

## Updating Sample-Match & Holdout Status

After changing any model or county data, regenerate `data/validation-status.json` and re-run tests:

```bash
node scripts/build-validation.mjs
node --test tests/*.test.mjs
```

## Privacy & Security

All calculations run 100% locally in the visitor's browser. No entered home details, ZIP codes, or current premiums are transmitted to any server.
