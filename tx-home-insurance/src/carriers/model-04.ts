import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  DiscountSelection,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import {
  getHomeAgeKey,
  getItvFactor,
  getRoofAgeKey,
  interpolateDeductible,
  roundCents,
} from "../tableOps.js";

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
    technologyBase: number;
    slabBaseAt400k: number;
    moldBaseAt400k: number;
    waterDamageBaseAt400k: number;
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
  tables: {
    amtInsDeductible: Record<string, Record<string, [number, number][]>>;
    roofFactorsCs: Record<string, Record<string, Record<string, number>>>;
    homeAgeFactors: Record<string, Record<string, number>>;
    covCFactors: Record<string, Record<string, number>>;
    homeProtectorFactors: Record<string, number>;
    itvFactors: Record<string, number>;
    liabilityLimitFactors: Record<string, number>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["$2,000", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const AVAILABLE_NOT_ALWAYS_ONLINE = new Set(["$10,000", "1%"]);

export function createModel04Plugin(data: Model04Data): CarrierPlugin {
  const whSet = new Set(data.windHailPerils);
  const chSet = new Set(data.connectedHomePerils);

  function discountMult(peril: string, d: DiscountSelection, includeClaimsFree = true): number {
    let m = 1.0;
    if (includeClaimsFree && d.claimsFree) m *= data.discounts.claimsFree;
    if (d.loyalty60Mo) m *= data.discounts.loyalty60Mo;
    if (d.multiProductBank) m *= data.discounts.multiProductBank;
    if (d.autoHomeBasic) m *= data.discounts.autoHomeBasic;
    if (d.multiProductVpp) m *= data.discounts.multiProductVpp;
    if (d.connectedHome && chSet.has(peril)) m *= data.discounts.connectedHome;
    return m;
  }

  function nonPerilDiscountMult(d: DiscountSelection, includeClaimsFree: boolean): number {
    let m = 1.0;
    if (includeClaimsFree && d.claimsFree) m *= data.discounts.claimsFree;
    if (d.loyalty60Mo) m *= data.discounts.loyalty60Mo;
    if (d.multiProductBank) m *= data.discounts.multiProductBank;
    if (d.autoHomeBasic) m *= data.discounts.autoHomeBasic;
    if (d.multiProductVpp) m *= data.discounts.multiProductVpp;
    return m;
  }

  function perilFactor(input: CanonicalHomeInput, peril: string): number {
    const ded = whSet.has(peril) ? input.whDed : input.aopDed;
    const dedF = interpolateDeductible(data.tables.amtInsDeductible, peril, input.coverageA, ded);
    const { factor: itvF } = getItvFactor(
      data.tables.itvFactors,
      input.coverageA,
      input.rebuildCost ?? input.coverageA
    );
    const covCF = data.tables.covCFactors[String(input.covCPct)]?.[peril] ?? 1.0;
    const roofAgeKey = getRoofAgeKey(input.roofAge);
    const roofF = data.tables.roofFactorsCs[peril]?.[String(input.impactClass)]?.[roofAgeKey] ?? 1.0;
    const homeAgeKey = getHomeAgeKey(input.yearBuilt, input.ratingYear ?? 2026);
    const homeAgeF = data.tables.homeAgeFactors[peril]?.[homeAgeKey] ?? 1.0;
    const hpF = input.endorsements.homeProtector ? (data.tables.homeProtectorFactors[peril] ?? 1.0) : 1.0;
    const liabF = peril === "Liability" ? (data.tables.liabilityLimitFactors[String(input.liability)] ?? 1.0) : 1.0;
    const discF = discountMult(peril, input.discounts, true);
    return dedF * itvF * covCF * roofF * homeAgeF * hpF * liabF * discF;
  }

  function eqFactor(input: CanonicalHomeInput): number {
    const dedF = interpolateDeductible(data.tables.amtInsDeductible, "Earthquake", input.coverageA, "10%");
    const { factor: itvF } = getItvFactor(
      data.tables.itvFactors,
      input.coverageA,
      input.rebuildCost ?? input.coverageA
    );
    const covCF = data.tables.covCFactors[String(input.covCPct)]?.["Earthquake"] ?? 1.0;
    const homeAgeKey = getHomeAgeKey(input.yearBuilt, input.ratingYear ?? 2026);
    const homeAgeF = data.tables.homeAgeFactors["Earthquake"]?.[homeAgeKey] ?? 1.0;
    const hpF = input.endorsements.homeProtector ? (data.tables.homeProtectorFactors["Earthquake"] ?? 1.0) : 1.0;
    const discF = nonPerilDiscountMult(input.discounts, true);
    return dedF * itvF * covCF * homeAgeF * hpF * discF;
  }

  function computeRawUncalibrated(input: CanonicalHomeInput) {
    const perils: Record<string, number> = {};
    for (const p of data.perils) {
      perils[p] = (data.baseRates[p] ?? 0) * perilFactor(input, p);
    }
    const fullDisc = nonPerilDiscountMult(input.discounts, true);
    const techDisc = nonPerilDiscountMult(input.discounts, false);
    const covScale = input.coverageA / 400000;

    const eqRaw = input.endorsements.earthquake ? (data.baseRates["Earthquake"] ?? 0) * eqFactor(input) : 0;
    const slabRaw = input.endorsements.slab ? data.endorsementDefaults.slabBaseAt400k * covScale * fullDisc : 0;
    const moldRaw = input.endorsements.mold ? data.endorsementDefaults.moldBaseAt400k * covScale * fullDisc : 0;
    const techRaw = input.endorsements.technology ? data.endorsementDefaults.technologyBase * techDisc : 0;
    const waterRaw = input.endorsements.waterDamage ? data.endorsementDefaults.waterDamageBaseAt400k * covScale * fullDisc : 0;

    return { perils, eqRaw, slabRaw, moldRaw, techRaw, waterRaw };
  }

  function buildNotes(input: CanonicalHomeInput): string[] {
    const notes: string[] = [];
    if (AVAILABLE_NOT_ALWAYS_ONLINE.has(input.whDed)) {
      notes.push(`Wind/Hail ${input.whDed} is listed in carrier rules, though the carrier's online quote tool may not display it without calling.`);
    }
    if (input.aopDed === "1.5%") {
      notes.push("AOP 1.5% is not listed in carrier rules; estimated as the midpoint between 1% and 2%.");
    }
    if (input.otherStructuresPct !== undefined && input.otherStructuresPct !== 10) {
      notes.push(`Other Structures (Cov B) set to ${input.otherStructuresPct}% (standard HO-3RTX includes 10%; additional Cov B is not separately factored in this MVP).`);
    }
    if (input.medPay !== undefined && input.medPay !== 5000) {
      notes.push(`Medical Payments (Cov F) set to $${input.medPay.toLocaleString()} (minor impact; Carrier liability table is driven by Coverage E limit).`);
    }
    return notes;
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    const rebuildCost = input.rebuildCost ?? input.coverageA;
    const { itvPct } = getItvFactor(data.tables.itvFactors, input.coverageA, rebuildCost);
    const fairRate = data.surcharges.fairPlanRate;
    const vffRate = calibration?.mode === "peril_vector" && calibration.vffRate !== undefined
      ? calibration.vffRate
      : data.surcharges.vffRate;

    const notes = buildNotes(input);

    // Mode 3: Exact peril-vector calibration (used by golden tests)
    if (calibration?.mode === "peril_vector") {
      const baseIn = calibration.baselineInput;
      const perils: Record<string, number> = {};
      for (const p of data.perils) {
        const ratio = perilFactor(input, p) / perilFactor(baseIn, p);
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
      const pctVsBaseline = baseTotal !== undefined && baseTotal > 0
        ? roundCents((100 * (total - baseTotal)) / baseTotal)
        : undefined;

      return {
        carrierId: data.carrierId,
        carrierName: data.carrierName,
        state: data.state,
        form: data.form,
        mode: "calibrated_peril_vector",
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
        notes,
        sources: data.sources,
      };
    }

    // Mode 2: Declarations single-premium calibration
    if (calibration?.mode === "declarations" && calibration.currentAnnualPremium > 0) {
      const baseRaw = computeRawUncalibrated(calibration.baselineInput);
      const newRaw = computeRawUncalibrated(input);

      const surMult = 1 + fairRate + vffRate;
      const fixedExEq = data.expenseFee + baseRaw.techRaw;
      const basePerilSum = Object.values(baseRaw.perils).reduce((a, b) => a + b, 0);
      const scalableExEq = basePerilSum + baseRaw.slabRaw + baseRaw.moldRaw + baseRaw.waterRaw;
      const denom = scalableExEq * surMult + baseRaw.eqRaw;
      const rawK = denom > 0 ? (calibration.currentAnnualPremium - fixedExEq * surMult) / denom : 1.0;
      const K = Math.max(0.05, rawK);

      const perils: Record<string, number> = {};
      for (const p of data.perils) {
        perils[p] = roundCents(newRaw.perils[p] * K);
      }
      const sec12ExFee = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));
      const sec12Total = roundCents(sec12ExFee + data.expenseFee);

      const eqPrem = roundCents(newRaw.eqRaw * K);
      const endorsements: Record<string, number> = {
        "Earthquake (HO-370)": eqPrem,
        "Slab/Foundation (HO-143TX)": roundCents(newRaw.slabRaw * K),
        "Mold (HO-144TX)": roundCents(newRaw.moldRaw * K),
        "Technology (HO-TC)": roundCents(newRaw.techRaw),
        "Water Damage (HO-141TX)": roundCents(newRaw.waterRaw * K),
      };
      const endorsementsTotal = roundCents(Object.values(endorsements).reduce((a, b) => a + b, 0));

      const taxableExEq = sec12Total + endorsementsTotal - eqPrem;
      const fairPlan = roundCents(taxableExEq * fairRate);
      const vff = roundCents(taxableExEq * vffRate);
      const surchargesTotal = roundCents(fairPlan + vff);
      const total = roundCents(sec12Total + endorsementsTotal + surchargesTotal);

      const deltaVsBaseline = roundCents(total - calibration.currentAnnualPremium);
      const pctVsBaseline = roundCents((100 * deltaVsBaseline) / calibration.currentAnnualPremium);

      return {
        carrierId: data.carrierId,
        carrierName: data.carrierName,
        state: data.state,
        form: data.form,
        mode: "calibrated_declarations",
        inputs: { ...input, rebuildCost, itvPct },
        perils,
        sec12ExFee,
        expenseFee: data.expenseFee,
        sec12Total,
        endorsements,
        endorsementsTotal,
        surcharges: { fairPlan, vff, total: surchargesTotal },
        total,
        calibrationFactor: Math.round(K * 10000) / 10000,
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: [
          "Territory Rating Area & PRL credit tier combined into your single calibration factor",
          "Relative peril split follows listed Texas carrier base rates",
        ],
        notes,
        sources: data.sources,
      };
    }

    // Mode 1: Uncalibrated estimate range
    const raw = computeRawUncalibrated(input);
    const perils: Record<string, number> = {};
    for (const p of data.perils) {
      perils[p] = roundCents(raw.perils[p]);
    }
    const sec12ExFee = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));
    const sec12Total = roundCents(sec12ExFee + data.expenseFee);

    const eqPrem = roundCents(raw.eqRaw);
    const endorsements: Record<string, number> = {
      "Earthquake (HO-370)": eqPrem,
      "Slab/Foundation (HO-143TX)": roundCents(raw.slabRaw),
      "Mold (HO-144TX)": roundCents(raw.moldRaw),
      "Technology (HO-TC)": roundCents(raw.techRaw),
      "Water Damage (HO-141TX)": roundCents(raw.waterRaw),
    };
    const endorsementsTotal = roundCents(Object.values(endorsements).reduce((a, b) => a + b, 0));

    const taxableExEq = sec12Total + endorsementsTotal - eqPrem;
    const fairPlan = roundCents(taxableExEq * fairRate);
    const vff = roundCents(taxableExEq * vffRate);
    const surchargesTotal = roundCents(fairPlan + vff);
    const typical = roundCents(sec12Total + endorsementsTotal + surchargesTotal);

    const range = {
      low: roundCents(typical * data.uncalibratedRangeMultipliers.low),
      typical,
      high: roundCents(typical * data.uncalibratedRangeMultipliers.high),
    };

    return {
      carrierId: data.carrierId,
      carrierName: data.carrierName,
      state: data.state,
      form: data.form,
      mode: "uncalibrated_range",
      inputs: { ...input, rebuildCost, itvPct },
      perils,
      sec12ExFee,
      expenseFee: data.expenseFee,
      sec12Total,
      endorsements,
      endorsementsTotal,
      surcharges: { fairPlan, vff, total: surchargesTotal },
      total: typical,
      range,
      assumedVariables: [
        "Territory Rating Area = 1.00x (the carrier's 3,929 Rating Areas are not mapped to ZIPs in public sources)",
        "Credit-based insurance score (PRL tier) = 1.00x (private per household)",
        "Construction / protection class / sq ft = 1.00x baseline",
      ],
      notes,
      sources: data.sources,
    };
  }

  function windHailSensitivity(input: CanonicalHomeInput, calibration?: CalibrationInput): WindHailPoint[] {
    const current = estimate(input, calibration).total;
    return WH_CURVE_DEDUCTIBLES.map((ded) => {
      const est = estimate({ ...input, whDed: ded }, calibration);
      return {
        deductible: ded,
        total: est.total,
        deltaVsCurrent: roundCents(est.total - current),
        availableNotAlwaysOnline: AVAILABLE_NOT_ALWAYS_ONLINE.has(ded),
      };
    });
  }

  return {
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["UNITED SERVICES AUTOMOBILE ASSOCIATION"],
    eligibilityNote: "Eligibility requirements apply",
    allowedAopDeductibles: ["$1,000", "$2,000", "$5,000", "$10,000", "1%", "2%", "3%", "5%"],
    allowedWhDeductibles: WH_CURVE_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: ["$10,000", "1%"],
    estimate,
    windHailSensitivity,
  };
}
