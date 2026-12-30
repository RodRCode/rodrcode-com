import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
} from "../types.js";
import { createSharedCarrierPlugin } from "../sharedEngine.js";
import {
  computeItvKey,
  interpolateCurve,
  lookupHomeAgeKey,
  lookupRoofAgeKey,
  roundCents,
} from "../tableOps.js";

export interface Model04Tables {
  amtInsDeductible: Record<string, Record<string, [number, number][]>>;
  roofFactorsCs: Record<string, Record<string, Record<string, number>>>;
  homeAgeFactors: Record<string, Record<string, number>>;
  covCFactors: Record<string, Record<string, number>>;
  homeProtectorFactors: Record<string, number>;
  itvFactors: Record<string, number>;
  liabilityLimitFactors: Record<string, number>;
}

export interface Model04Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  algorithm: string;
  effectiveDates: Record<string, string>;
  sources: SourceCitation[];
  perils: string[];
  windHailPerils: string[];
  aopPerils: string[];
  connectedHomePerils: string[];
  baseRates: Record<string, number>;
  expenseFee: number;
  endorsementDefaults: {
    slabBaseAt400k: number;
    moldBaseAt400k: number;
    waterDamageBaseAt400k: number;
    technologyBase: number;
  };
  discounts: {
    claimsFree: number;
    loyalty60Mo: number;
    multiProductBank: number;
    autoHomeBasic: number;
    multiProductVpp: number;
    connectedHome: number;
  };
  surcharges: {
    fairPlanRate: number;
    vffRate: number;
  };
  uncalibratedRangeMultipliers: {
    low: number;
    typical: number;
    high: number;
  };
  sharedTables?: string;
  tables?: Model04Tables;
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const AVAILABLE_NOT_ALWAYS_ONLINE = ["$10,000", "1%"];

const DENTON_ALIGN: Record<string, number> = {
  "model-04": 0.875,
  "model-05": 0.92,
  "model-06": 0.93,
  "model-07": 0.97,
};

const HELPINSURE_MAP: Record<string, readonly string[]> = {
  "model-04": ["UNITED SERVICES AUTOMOBILE ASSOCIATION"],
  "model-05": ["USAA CASUALTY INSURANCE COMPANY"],
  "model-06": ["USAA GENERAL INDEMNITY COMPANY"],
  "model-07": ["GARRISON PROPERTY AND CASUALTY INSURANCE COMPANY"],
};

export function createModel04Plugin(data: Model04Data, sharedTables?: Model04Tables): CarrierPlugin {
  const tables = data.tables ?? sharedTables;
  if (!tables) {
    throw new Error(`Missing tables for ${data.carrierId}: pass sharedTables or include tables in JSON`);
  }

  const whSet = new Set(data.windHailPerils);
  const aopSet = new Set(data.aopPerils);
  const connSet = new Set(data.connectedHomePerils);

  function getAmtDedFactor(peril: string, ded: string, coverageA: number): { value: number; extrapolated: boolean } {
    const pTable = tables!.amtInsDeductible[peril];
    if (!pTable) return { value: 1.0, extrapolated: false };
    if (ded === "1.5%" && !pTable["1.5%"] && pTable["1%"] && pTable["2%"]) {
      const a = interpolateCurve(pTable["1%"], coverageA, { extrapolateUpper: true });
      const b = interpolateCurve(pTable["2%"], coverageA, { extrapolateUpper: true });
      return { value: (a.value + b.value) / 2, extrapolated: a.extrapolated || b.extrapolated };
    }
    const curve = (Object.hasOwn(pTable, ded) ? pTable[ded] : undefined) ?? pTable["1%"] ?? Object.values(pTable)[0];
    if (!curve) return { value: 1.0, extrapolated: false };
    return interpolateCurve(curve, coverageA, { extrapolateUpper: true });
  }

  function getRoofFactor(peril: string, roofAge: number | "30+", impactClass: number): number {
    const pTable = tables!.roofFactorsCs[peril];
    if (!pTable) return 1.0;
    const ageKey = lookupRoofAgeKey(roofAge);
    return pTable[String(impactClass)]?.[ageKey] ?? pTable["0"]?.[ageKey] ?? 1.0;
  }

  function getHomeAgeFactor(peril: string, yearBuilt: number, ratingYear: number): number {
    const pTable = tables!.homeAgeFactors[peril];
    if (!pTable) return 1.0;
    const key = lookupHomeAgeKey(yearBuilt, ratingYear, pTable);
    return pTable[key] ?? 1.0;
  }

  function getCovCFactor(peril: string, covCPct: number): number {
    return tables!.covCFactors[String(covCPct)]?.[peril] ?? 1.0;
  }

  function getItvFactor(coverageA: number, rebuildCost?: number): { factor: number; itvPct: number } {
    const rc = rebuildCost && rebuildCost > 0 ? rebuildCost : coverageA;
    const itvPct = Math.round((coverageA / rc) * 100);
    const key = computeItvKey(coverageA, rc);
    return { factor: tables!.itvFactors[key] ?? 1.0, itvPct };
  }

  function discountMult(input: CanonicalHomeInput, peril: string): number {
    let m = 1.0;
    if (input.discounts.claimsFree) m *= data.discounts.claimsFree;
    if (input.discounts.loyalty60Mo) m *= data.discounts.loyalty60Mo;
    if (input.discounts.multiProductBank) m *= data.discounts.multiProductBank;
    if (input.discounts.autoHomeBasic) m *= data.discounts.autoHomeBasic;
    if (input.discounts.multiProductVpp) m *= data.discounts.multiProductVpp;
    if (input.discounts.connectedHome && connSet.has(peril)) m *= data.discounts.connectedHome;
    return m;
  }

  function perilFactor(input: CanonicalHomeInput, peril: string): { value: number; extrapolated: boolean } {
    const ratingYear = input.ratingYear ?? 2026;
    const ded = whSet.has(peril) ? input.whDed : aopSet.has(peril) ? input.aopDed : "1%";
    const amtRes = getAmtDedFactor(peril, ded, input.coverageA);
    const roofF = getRoofFactor(peril, input.roofAge, input.impactClass);
    const ageF = getHomeAgeFactor(peril, input.yearBuilt, ratingYear);
    const covCF = getCovCFactor(peril, input.covCPct);
    const hpF = input.endorsements.homeProtector ? (tables!.homeProtectorFactors[peril] ?? 1.0) : 1.0;
    const itvF = getItvFactor(input.coverageA, input.rebuildCost).factor;
    const liabF = peril === "Liability" ? (tables!.liabilityLimitFactors[String(input.liability)] ?? 1.0) : 1.0;
    const discF = discountMult(input, peril);
    return {
      value: amtRes.value * roofF * ageF * covCF * hpF * itvF * liabF * discF,
      extrapolated: amtRes.extrapolated,
    };
  }

  function eqFactor(input: CanonicalHomeInput): number {
    const amtF = getAmtDedFactor("Earthquake", "10%", input.coverageA).value;
    const covCF = getCovCFactor("Earthquake", input.covCPct);
    const hpF = input.endorsements.homeProtector ? (tables!.homeProtectorFactors["Earthquake"] ?? 1.0) : 1.0;
    const itvF = getItvFactor(input.coverageA, input.rebuildCost).factor;
    const discF = discountMult(input, "Earthquake");
    return amtF * covCF * hpF * itvF * discF;
  }

  function buildNotes(input: CanonicalHomeInput): string[] {
    const notes: string[] = [];
    if (AVAILABLE_NOT_ALWAYS_ONLINE.includes(input.whDed)) {
      notes.push(`Wind/Hail deductible ${input.whDed} may require calling the carrier rather than online self-service.`);
    }
    return notes;
  }

  return createSharedCarrierPlugin({
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: HELPINSURE_MAP[data.carrierId] ?? ["UNITED SERVICES AUTOMOBILE ASSOCIATION"],
    eligibilityNote: "Eligibility requirements apply",
    allowedAopDeductibles: ["$1,000", "$2,000", "$5,000", "$10,000", "1%", "2%", "3%", "5%"],
    allowedWhDeductibles: WH_CURVE_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: AVAILABLE_NOT_ALWAYS_ONLINE,
    whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
    // Raw baseRates are Texas statewide (coastal Hurricane average = $2,326).
    // Applying inland Denton alignment removes coastal Hurricane distortion when uncalibrated.
    dentonAlignmentFactor: DENTON_ALIGN[data.carrierId] ?? 0.875,
    uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
    sources: data.sources,
    assumedVariables: [
      "Statewide base rates adjusted to selected Texas county using public county sample relativities",
      "Construction, protection class, and underwriting tier assumed standard unless calibrated",
    ],
    notes: [
      "10-peril rating structure with full deductible, roof age, impact-resistant roof, home age, and ITV tables.",
      "Estimate only, not a binding quote.",
    ],
    computeRaw(input: CanonicalHomeInput) {
      const rebuildCost = input.rebuildCost ?? input.coverageA;
      const { itvPct } = getItvFactor(input.coverageA, rebuildCost);
      const perils: Record<string, number> = {};
      let anyExtrapolated = false;

      for (const p of data.perils) {
        const pf = perilFactor(input, p);
        if (pf.extrapolated) anyExtrapolated = true;
        perils[p] = roundCents((data.baseRates[p] ?? 0) * pf.value);
      }

      const eqRaw = input.endorsements.earthquake ? roundCents((data.baseRates["Earthquake"] ?? 0) * eqFactor(input)) : 0;
      const scale400 = input.coverageA / 400000;
      const endorsements: Record<string, number> = {
        "Earthquake (HO-370)": eqRaw,
        "Slab/Foundation (HO-143TX)": input.endorsements.slab ? roundCents(data.endorsementDefaults.slabBaseAt400k * scale400) : 0,
        "Mold (HO-144TX)": input.endorsements.mold ? roundCents(data.endorsementDefaults.moldBaseAt400k * scale400) : 0,
        "Technology (HO-TC)": input.endorsements.technology ? roundCents(data.endorsementDefaults.technologyBase) : 0,
        "Water Damage (HO-141TX)": input.endorsements.waterDamage ? roundCents(data.endorsementDefaults.waterDamageBaseAt400k * scale400) : 0,
      };

      const sec12Total = Object.values(perils).reduce((a, b) => a + b, 0) + data.expenseFee;
      const endorsementsTotal = Object.values(endorsements).reduce((a, b) => a + b, 0);
      const taxableExEq = sec12Total + endorsementsTotal - eqRaw;
      const fairPlan = roundCents(taxableExEq * data.surcharges.fairPlanRate);
      const vff = roundCents(taxableExEq * data.surcharges.vffRate);

      return {
        perils,
        expenseFee: data.expenseFee,
        endorsements,
        surcharges: { fairPlan, vff },
        itvPct,
        extrapolated: anyExtrapolated,
        extraNotes: buildNotes(input),
      };
    },
    computePerilVector(input: CanonicalHomeInput, calibration: Extract<CalibrationInput, { mode: "peril_vector" }>): CarrierEstimate {
      const rebuildCost = input.rebuildCost ?? input.coverageA;
      const { itvPct } = getItvFactor(input.coverageA, rebuildCost);
      const fairRate = data.surcharges.fairPlanRate;
      const vffRate = calibration.vffRate !== undefined ? calibration.vffRate : data.surcharges.vffRate;
      const baseIn = calibration.baselineInput;

      const perils: Record<string, number> = {};
      let anyExtrapolated = false;
      for (const p of data.perils) {
        const cur = perilFactor(input, p);
        const bas = perilFactor(baseIn, p);
        if (cur.extrapolated) anyExtrapolated = true;
        const ratio = cur.value / bas.value;
        perils[p] = roundCents((calibration.baselinePerils[p] ?? 0) * ratio);
      }
      const sec12ExFee = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));
      const sec12Total = roundCents(sec12ExFee + data.expenseFee);

      let eqPrem = 0;
      if (input.endorsements.earthquake) {
        const baseEq = calibration.baselineEndorsements["Earthquake (HO-370)"] ?? 0;
        const eqRatio = eqFactor(input) / eqFactor(baseIn);
        eqPrem = roundCents(baseEq * eqRatio);
      }

      const endorsements: Record<string, number> = {
        "Earthquake (HO-370)": eqPrem,
        "Slab/Foundation (HO-143TX)": input.endorsements.slab ? (calibration.baselineEndorsements["Slab/Foundation (HO-143TX)"] ?? 0) : 0,
        "Mold (HO-144TX)": input.endorsements.mold ? (calibration.baselineEndorsements["Mold (HO-144TX)"] ?? 0) : 0,
        "Technology (HO-TC)": input.endorsements.technology ? (calibration.baselineEndorsements["Technology (HO-TC)"] ?? 0) : 0,
        "Water Damage (HO-141TX)": input.endorsements.waterDamage ? (calibration.baselineEndorsements["Water Damage (HO-141TX)"] ?? 0) : 0,
      };
      const endorsementsTotal = roundCents(Object.values(endorsements).reduce((a, b) => a + b, 0));

      const taxableExEq = sec12Total + endorsementsTotal - eqPrem;
      const fairPlan = roundCents(taxableExEq * fairRate);
      const vff = roundCents(taxableExEq * vffRate);
      const surchargesTotal = roundCents(fairPlan + vff);
      const total = roundCents(sec12Total + endorsementsTotal + surchargesTotal);

      const baseTotal = calibration.baselineTotal;
      const deltaVsBaseline = baseTotal !== undefined ? roundCents(total - baseTotal) : undefined;
      const pctVsBaseline =
        baseTotal !== undefined && baseTotal > 0 ? roundCents((100 * (total - baseTotal)) / baseTotal) : undefined;

      return {
        carrierId: data.carrierId,
        carrierName: data.carrierName,
        state: data.state,
        form: data.form,
        mode: "calibrated_peril_vector",
        extrapolated: anyExtrapolated,
        inputs: { ...input, rebuildCost, itvPct },
        perils,
        sec12ExFee,
        expenseFee: data.expenseFee,
        sec12Total,
        endorsements,
        endorsementsTotal,
        surcharges: { fairPlan, vff, total: surchargesTotal },
        total,
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: [],
        notes: buildNotes(input),
        sources: data.sources,
      };
    },
  });
}
