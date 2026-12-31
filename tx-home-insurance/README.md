# Texas Homeowners Insurance Estimator

Client-side, browser-only Texas homeowners insurance estimator covering all 254 Texas counties and 28 insurers.

## Architecture

- `engine/` — **Single source of truth** for the shared rating engine and carrier model adapters (plain ES modules, no build step required for GitHub Pages).
- `data/` — Carrier rate models (`model-01.json` through `model-28.json`), shared lookup tables, `tx-counties.json` (254 counties with Census 2024 ACS 5-Year most-populous ZCTA defaults and TWIA coastal metadata), `validation-status.json` (generated runtime validation status), and `manifest.json`.
- `index.html`, `app.js`, `styles.css`, `view-init.js` — Static browser UI with strict Content-Security-Policy (`style-src-attr 'none'`, no inline scripts or styles).
- `scripts/build-validation.mjs` — Regenerates `data/validation-status.json` across all 28 models and 254 counties.
- `tests/` — Automated unit, 254-county accuracy harness, and Playwright browser tests.

## Running Tests

```bash
node --test tests/*.test.mjs
```

## Updating Validation Status

After changing any model or county data, regenerate runtime validation status and re-run tests:

```bash
node scripts/build-validation.mjs
node --test tests/*.test.mjs
```

## Privacy & Security

All calculations run 100% locally in the visitor's browser. No entered home details, ZIP codes, or current premiums are transmitted to any server.
