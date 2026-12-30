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

export interface Model08Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  algorithm: string;
  effectiveDates: Record<string, string>;
  sources: SourceCitation[];
  components: string[];
  baseRates: Vec;
  rateAdjustment: Vec;
  defaults: {
    territory: string;
    zip: string;
    townClass: string;
    construction: string;
    vehicles: string;
    policyGroupGood: number;
    policyGroupAverage: number;
  };
  claimFree: Vec;
  fixedExpense: Vec;
  surcharges: { fairPlanRate: number; fairPlanMin: number; volunteerFire: number };
  uncalibratedRangeMultipliers: { low: number; typical: number; high: number };
  tables: {
    territory: Record<string, Vec>;
    zip: Record<string, { territory: string; ded6: string; ded7: string; ded11: string }>;
    aoi: Record<string, Record<string, Vec>>;
    protection: Record<string, Vec>;
    deductible: Record<string, Record<string, Record<string, Vec>>>;
    dwellingAge: Record<string, Vec>;
    policyGroup: Record<string, Record<string, Vec>>;
    personalProperty: Record<string, Vec>;
    otherStructures: Record<string, Vec>;
    livingExpense: Record<string, Vec>;
    roofType: Record<string, Vec>;
    rrp: Record<string, Record<string, number>>;
    reinsurance: Record<string, Record<string, number>>;
    liability: Record<string, number>;
    guestMedical: Record<string, number>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$1,500", "$2,000", "$2,500", "$5,000", "$7,500", "$10,000", "0.5%", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["$1,000", "$1,500", "$2,000", "$2,500", "$5,000", "$7,500", "$10,000", "0.5%", "1%", "2%", "3%", "5%"];
const ONE = new Array(12).fill(1.0) as Vec;

function dedLabel(ded: string): string {
  const t = ded.trim();
  if (t.endsWith("%")) return `${t.slice(0, -1)}% COV A`;
  const n = Number(t.replace(/[^0-9.]/g, "")) || 1000;
  return String(n);
}

function chargeLabel(ded: string, coverageA: number): string {
  const t = ded.trim();
  if (t.endsWith("%")) {
    const p = parseFloat(t);
    if (p <= 0.5) return "0.5%";
    if (p <= 1) return "1.0%";
    if (p <= 2) return "2.0%";
    if (p <= 3) return "3.0%";
    return "5.0%";
  }
  const n = Number(t.replace(/[^0-9.]/g, "")) || 1000;
  const opts = [1000, 1500, 2000, 2500, 5000, 7500, 10000];
  let best = opts[0];
  for (const o of opts) if (Math.abs(o - n) < Math.abs(best - n)) best = o;
  void coverageA;
  return `$${best.toLocaleString("en-US")}`;
}

function bandKey(cov: number, bands: string[]): string | undefined {
  if (cov <= 50000) return bands.find((b) => b.includes("UNDER"));
  for (const b of bands) {
    const m = b.match(/^([\d,]+) - ([\d,]+)$/);
    if (m) {
      const lo = Number(m[1].replace(/,/g, ""));
      const hi = Number(m[2].replace(/,/g, ""));
      if (cov >= lo && cov <= hi) return b;
    }
    const o = b.match(/^([\d,]+)\s*(?:&|AND)?\s*OVER/i);
    if (o && cov >= Number(o[1].replace(/,/g, ""))) return b;
  }
  return undefined;
}

function nearestPct(table: Record<string, Vec>, pct: number): Vec {
  const keys = Object.keys(table)
    .map((k) => ({ k, n: parseFloat(k) }))
    .filter((e) => Number.isFinite(e.n))
    .sort((a, b) => a.n - b.n);
  if (keys.length === 0) return ONE;
  let best = keys[0];
  for (const e of keys) if (Math.abs(e.n - pct) < Math.abs(best.n - pct)) best = e;
  return table[best.k];
}

export function createModel08Plugin(data: Model08Data): CarrierPlugin {
  const d = data.defaults;
  const zipRec = data.tables.zip[d.zip];
  const terr = data.tables.territory[zipRec?.territory ?? d.territory] ?? ONE;
  const zones = {
    c6: zipRec?.ded6 ?? "2",
    c7: zipRec?.ded7 ?? "1",
    c11: zipRec?.ded11 ?? "5",
  };

  function aoiVec(cov: number): Vec {
    const table = data.tables.aoi[d.vehicles] ?? data.tables.aoi["1"];
    const keys = Object.keys(table).map(Number).sort((a, b) => a - b);
    let best = keys[0];
    for (const k of keys) if (k <= cov) best = k;
    // interpolate between listed amounts
    const idx = keys.indexOf(best);
    const next = keys[idx + 1];
    const v0 = table[String(best)];
    if (next === undefined || cov === best) return v0;
    const v1 = table[String(next)];
    const t = (cov - best) / (next - best);
    return v0.map((a, i) => a + t * (v1[i] - a));
  }

  function dedVec(zone: string, cov: number, ded: string): Vec {
    const zt = data.tables.deductible[zone];
    if (!zt) return ONE;
    const band = bandKey(cov, Object.keys(zt));
    if (!band) return ONE;
    const row = zt[band];
    const label = dedLabel(ded);
    if (row[label]) return row[label];
    // fall back to nearest percentage option
    return row["1% COV A"] ?? ONE;
  }

  function computeRaw(input: CanonicalHomeInput, scale = 1.0, group = d.policyGroupGood) {
    const cov = input.coverageA;
    const rebuild = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : cov;
    const itvPct = Math.round((cov / rebuild) * 100);
    const ratingYear = input.ratingYear ?? 2026;
    const age = Math.max(0, ratingYear - input.yearBuilt);
    const A = aoiVec(cov);
    const P = data.tables.protection[`${d.construction} ${d.townClass}`] ?? ONE;
    const ageKey = String(Math.min(age, 120));
    const AG = data.tables.dwellingAge[ageKey] ?? data.tables.dwellingAge["20"] ?? ONE;
    const PG = data.tables.policyGroup["0"]?.[String(group)] ?? ONE;
    const PP = nearestPct(data.tables.personalProperty, input.covCPct);
    const OS = nearestPct(data.tables.otherStructures, input.otherStructuresPct ?? 10);
    const ALE = nearestPct(data.tables.livingExpense, input.lossOfUsePct ?? 20);
    const RT = data.tables.roofType["Asphalt/Fiberglass"] ?? ONE;
    const dedA = dedVec("1", cov, input.aopDed);

    const comps: number[] = [];
    for (let i = 0; i < 12; i++) {
      const c = i + 1;
      let v = data.baseRates[i] * terr[i] * data.rateAdjustment[i] * A[i] * P[i];
      v *= PP[i] * OS[i] * ALE[i];
      v *= AG[i] * PG[i];
      let dv: Vec;
      if (c === 6) dv = dedVec(zones.c6, cov, input.whDed);
      else if (c === 7) dv = dedVec(zones.c7, cov, input.whDed);
      else if (c === 11) dv = dedVec(zones.c11, cov, input.whDed);
      else dv = dedA;
      v *= dv[i];
      if (input.discounts.claimsFree) v *= data.claimFree[i];
      v *= RT[i];
      v += data.fixedExpense[i];
      if (c === 10) {
        v += data.tables.liability[`$${input.liability.toLocaleString("en-US")}`] ?? 24;
        v += data.tables.guestMedical[`$${(input.medPay ?? 5000).toLocaleString("en-US")}`] ?? 0;
      }
      comps.push(roundCents(v * scale));
    }
    const compTotal = roundCents(comps.reduce((a, b) => a + b, 0));
    const whCharge = chargeLabel(input.whDed, cov);
    const rrpRate = data.tables.rrp["All Other"]?.[whCharge] ?? 0.11;
    const reinsRate = data.tables.reinsurance["All Other"]?.[whCharge] ?? 0.07;
    const units = cov / 1000;
    const rrp = roundCents(rrpRate * units * scale);
    const reins = roundCents(reinsRate * units * scale);
    const residence = roundCents(compTotal + rrp + reins);
    const fairPlan = roundCents(Math.max(data.surcharges.fairPlanMin, residence * data.surcharges.fairPlanRate));
    const vff = data.surcharges.volunteerFire;
    const total = roundCents(residence + fairPlan + vff);
    const perils: Record<string, number> = {};
    comps.forEach((v, i) => (perils[`Component ${i + 1}`] = v));
    return { perils, compTotal, rrp, reins, fairPlan, vff, total, itvPct };
  }

  const assumedVariables = [
    "Territory assumed Denton (reference ZIP for the public sample profile)",
    "Credit-based policy group assumed at the group that reproduces the public good-credit sample",
    "Protection class / town class assumed 3, masonry veneer; one vehicle in household",
    "Roof replacement cost, roof condition, dwelling characteristic group, policy class and DAGDA class assumed neutral (1.000)",
  ];
  const notes = [
    "Estimate based on public rate data and sample premiums. Estimate only, not a quote.",
  ];

  function build(input: CanonicalHomeInput, calc: ReturnType<typeof computeRaw>, mode: CarrierEstimate["mode"], extra: Partial<CarrierEstimate>): CarrierEstimate {
    return {
      carrierId: data.carrierId,
      carrierName: data.carrierName,
      state: data.state,
      form: data.form,
      mode,
      inputs: { ...input, itvPct: calc.itvPct },
      perils: calc.perils,
      sec12ExFee: calc.compTotal,
      expenseFee: roundCents(calc.rrp + calc.reins),
      sec12Total: roundCents(calc.compTotal + calc.rrp + calc.reins),
      endorsements: {},
      endorsementsTotal: 0,
      surcharges: { fairPlan: calc.fairPlan, vff: calc.vff, total: roundCents(calc.fairPlan + calc.vff) },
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
      const scale = baseUncal.total > 0 ? calibration.currentAnnualPremium / baseUncal.total : 1.0;
      const calc = computeRaw(input, scale);
      const deltaVsBaseline = roundCents(calc.total - calibration.currentAnnualPremium);
      const pctVsBaseline =
        calibration.currentAnnualPremium > 0 ? roundCents((deltaVsBaseline / calibration.currentAnnualPremium) * 100) : 0;
      return build(input, calc, "calibrated_declarations", {
        calibrationFactor: Number(scale.toFixed(6)),
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: ["Territory, credit group and roof metrics absorbed into declarations calibration scalar"],
      });
    }
    const calc = computeRaw(input);
    const m = data.uncalibratedRangeMultipliers;
    return build(input, calc, "uncalibrated_range", {
      range: { low: roundCents(calc.total * m.low), typical: roundCents(calc.total * m.typical), high: roundCents(calc.total * m.high) },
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
    helpInsureNames: ["ENCOMPASS INDEPENDENT INSURANCE COMPANY"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    estimate,
    windHailSensitivity,
  };
}
