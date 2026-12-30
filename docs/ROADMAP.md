# Texas Homeowners Insurance Estimator — Carrier Model Guide

## Overview
The estimator compares Texas homeowners insurance coverage and estimated premiums across insurers. Detailed carrier models and estimates scaled from comparison rates use High, Medium, and Low confidence labels.

## Adding a Carrier Model
1. Store the model data in tx-home-insurance/data/model-XX.json using a neutral model identifier.
2. Implement a CarrierPlugin in tx-home-insurance/src/carriers/model-XX.ts according to tx-home-insurance/src/types.ts.
3. Export the factory and data type from tx-home-insurance/src/index.ts, and wire the model into tx-home-insurance/app.js.
4. List any assumed variables in assumedVariables.
5. Never commit personal information or raw source documents to this repository.

## Build and Test
Run: npx -p typescript tsc -p tx-home-insurance/tsconfig.json
Run: node --test tx-home-insurance/tests/engine.test.mjs

Check that line items sum to the total premium, that estimates behave monotonically, and that cross-carrier comparisons continue to work.
