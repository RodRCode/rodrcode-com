import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import { roundCents } from "../tableOps.js";

type Vec = number[];

export interface Model09Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  sources: SourceCitation[];
  perils: string[];
  baseRates: Vec;
  defaults: { zip: string; uwGroup: number };
  claimsZero: Record<string, Vec>;
  uncalibratedRangeMultipliers: { low: number; typical: number; high: number };
  tables: {
    zip: Record<string, Vec>;
    aoi: [number, Vec][];
    aopDeductible: Record<string, Record<string, Vec>>;
    whDeductible: Record<string, Record<string, Vec>>;
    dwellingAge: Record<string, Vec>;
    roofAge: Record<string, Vec>;
    uwGroup: Record<string, Vec>;
    liability: Record<string, Vec>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$250", "$500", "$1,000", "$2,500", "$5,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%"];
const ONE: Vec = [1, 1, 1, 1, 1];

function dedDollars(ded: string, cov: number): number {
  const t = ded.trim();
  if (t.endsWith("%")) return (parseFloat(t) / 100) * cov;
  return Number(t.replace(/[^0-9.]/g, "")) || 1000;
}

function interp(points: [number, Vec][], x: number): Vec {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, v0] = pts[i];
    const [x1, v1] = pts[i + 1];
    if (x >= x0 && x <= x1) {
      const t = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
      return v0.map((a, j) => a + t * (v1[j] - a));
    }
  }
  return pts[pts.length - 1][1];
}

export function createModel09Plugin(data: Model09Data): CarrierPlugin {
  const terr = data.tables.zip[data.defaults.zip] ?? ONE;

  function aopVec(cov: number, ded: string): Vec {
    const covKeys = Object.keys(data.tables.aopDeductible).map(Number).sort((a, b) => a - b);
    let key = covKeys[covKeys.length - 1];
    for (const k of covKeys) if (cov <= k) { key = k; break; }
    const row = data.tables.aopDeductible[String(key)];
    const pts: [number, Vec][] = Object.keys(row).map((k) => [Number(k), row[k]]);
    const v = [...interp(pts, dedDollars(ded, cov))];
    // Separate wind/hail deductible selected: wind and hurricane columns are 1.000
    v[2] = 1;
    v[4] = 1;
    return v;
  }

  function whVec(cov: number, ded: string): Vec {
    let pct = ded.trim().endsWith("%") ? parseFloat(ded) : (dedDollars(ded, cov) / cov) * 100;
    const lookup = (p: number): Vec => {
      const table = data.tables.whDeductible[`${p}%`];
      const lims = Object.keys(table).map(Number).sort((a, b) => a - b);
      for (const l of lims) if (cov <= l) return table[String(l)];
      return table[String(lims[lims.length - 1])];
    };
    const opts = Object.keys(data.tables.whDeductible).map((k) => parseFloat(k)).sort((a, b) => a - b);
    if (pct <= opts[0]) return lookup(opts[0]);
    if (pct >= opts[opts.length - 1]) return lookup(opts[opts.length - 1]);
    for (let i = 0; i < opts.length - 1; i++) {
      if (pct >= opts[i] && pct <= opts[i + 1]) {
        const a = lookup(opts[i]);
        const b = lookup(opts[i + 1]);
        const t = (pct - opts[i]) / (opts[i + 1] - opts[i]);
        return a.map((x, j) => x + t * (b[j] - x));
      }
    }
    return lookup(opts[0]);
  }

  function computeRaw(input: CanonicalHomeInput, scale = 1.0) {
    const cov = input.coverageA;
    const rebuild = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : cov;
    const itvPct = Math.round((cov / rebuild) * 100);
    const age = Math.max(0, (input.ratingYear ?? 2026) - input.yearBuilt);
    const roofAge = input.roofAge === "30+" ? 31 : Math.max(0, Math.floor(input.roofAge));
    const steps: Vec[] = [
      terr,
      interp(data.tables.aoi, cov),
      aopVec(cov, input.aopDed),
      whVec(cov, input.whDed),
      data.tables.dwellingAge[String(Math.min(age, 115))] ?? ONE,
      data.tables.roofAge[roofAge >= 31 ? "31+" : String(roofAge)] ?? ONE,
      data.tables.liability[String(input.liability)] ?? ONE,
      data.tables.uwGroup[String(data.defaults.uwGroup)] ?? ONE,
    ];
    if (input.discounts.claimsFree) steps.push(...Object.values(data.claimsZero));
    const perils: Record<string, number> = {};
    let sum = 0;
    for (let i = 0; i < 5; i++) {
      let v = data.baseRates[i];
      for (const s of steps) v = roundCents(v * (s[i] ?? 1));
      perils[data.perils[i]] = roundCents(v * scale);
      sum += v;
    }
    const mult = Math.round(sum);
    const total = roundCents(mult * scale);
    return { perils, mult: roundCents(mult * scale), total, itvPct };
  }

  const assumedVariables = [
    "Territory assumed Denton (reference ZIP for the public sample profile)",
    "Underwriting group assumed at the best group, matching the public good-credit sample",
    "Protection class 4, masonry veneer, square footage, insured age/marital status and discounts assumed neutral",
    "Policy fixed expense fee and inspection fee excluded to match the public sample premium",
  ];
  const notes = [
    "Estimate based on public rate data and sample premiums. Estimate only, not a quote.",
  ];

  function make(input: CanonicalHomeInput, calc: ReturnType<typeof computeRaw>, mode: CarrierEstimate["mode"], extra: Partial<CarrierEstimate>): CarrierEstimate {
    return {
      carrierId: data.carrierId,
      carrierName: data.carrierName,
      state: data.state,
      form: data.form,
      mode,
      inputs: { ...input, itvPct: calc.itvPct },
      perils: calc.perils,
      sec12ExFee: calc.mult,
      expenseFee: 0,
      sec12Total: calc.mult,
      endorsements: {},
      endorsementsTotal: 0,
      surcharges: { fairPlan: 0, vff: 0, total: 0 },
      total: calc.total,
      assumedVariables,
      notes,
      sources: data.sources,
      ...extra,
    };
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    if (calibration && calibration.mode === "declarations") {
      const baseUncal = computeRaw(calibration.baselineInput);
      const scale = baseUncal.total > 0 ? calibration.currentAnnualPremium / baseUncal.total : 1;
      const calc = computeRaw(input, scale);
      return make(input, calc, "calibrated_declarations", {
        calibrationFactor: Number(scale.toFixed(6)),
        deltaVsBaseline: roundCents(calc.total - calibration.currentAnnualPremium),
        pctVsBaseline: calibration.currentAnnualPremium > 0 ? roundCents(((calc.total - calibration.currentAnnualPremium) / calibration.currentAnnualPremium) * 100) : 0,
        assumedVariables: ["Territory, underwriting group and fees absorbed into declarations calibration scalar"],
      });
    }
    const calc = computeRaw(input);
    const m = data.uncalibratedRangeMultipliers;
    return make(input, calc, "uncalibrated_range", {
      range: { low: roundCents(calc.total * m.low), typical: calc.total, high: roundCents(calc.total * m.high) },
    });
  }

  function windHailSensitivity(input: CanonicalHomeInput, calibration?: CalibrationInput): WindHailPoint[] {
    const current = estimate(input, calibration).total;
    return WH_CURVE_DEDUCTIBLES.map((ded) => {
      const est = estimate({ ...input, whDed: ded }, calibration);
      return { deductible: ded, total: est.total, deltaVsCurrent: roundCents(est.total - current), availableNotAlwaysOnline: false };
    });
  }

  return {
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["INTEGON NATIONAL INSURANCE COMPANY"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    estimate,
    windHailSensitivity,
  };
}
