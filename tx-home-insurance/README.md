# Texas Homeowners Insurance Estimator

A static, browser-only Texas homeowners insurance estimator covering all 254 Texas counties and 29 insurers. All calculations run locally in your browser; no personal details are sent to any server.

## Layout

- `index.html`, `styles.css`, `app.js`, `view-init.js` — Static front end (strict CSP, no inline scripts or styles).
- `src/` — Shared TypeScript rating engine and carrier model adapters.
- `engine/` — Compiled ES modules output from `src/` (`tsc`).
- `data/` — Carrier model tables (`model-01.json`–`model-28.json`), county/ZIP lookup (`tx-counties.json`), and public Texas sample benchmarks (`helpinsure-sample-rates.json`).
- `tests/` — Unit, validation, and headless browser end-to-end tests.

## Local preview

Serve the repository root with any static HTTP server and open `/tx-home-insurance/`:

```bash
python3 -m http.server 8080
```

## Build and test

Rebuild `engine/` after editing `src/`:

```bash
cd tx-home-insurance
tsc
```

Run the test suite (Node 20+):

```bash
cd tx-home-insurance
node --test tests/*.test.mjs
```

## Privacy & storage

The only browser storage used is `localStorage` key `rodrcode_tx_ho_view_v1`, which remembers your Simple/Advanced view preference. Home details start fresh on each visit and never leave your device.
