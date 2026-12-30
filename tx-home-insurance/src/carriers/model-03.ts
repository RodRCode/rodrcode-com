import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import { roundCents } from "../tableOps.js";

export interface Model03Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  algorithm: string;
  effectiveDates: Record<string, string>;
  sources: SourceCitation[];
  perils: string[];
  baseRates: number[];
  rateAdjustment2025: number[];
  flatExpense2025: number;
  inlandHurricaneFactor: number;
  defaultConstruction: string;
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
    covA: Record<string, number[]>;
    covC: Record<string, number[]>;
    liability: Record<string, number>;
    construction: Record<string, number[]>;
    homeAge: Record<string, number[]>;
    roofAge: Record<string, number[]>;
    impactRoofHailWindFactor: Record<string, number>;
    estimatedAopDeductibleCurve: [number, number][];
    estimatedWhDeductibleCurve: [number, number][];
    estimatedDiscounts: {
      autoHomeMultiPolicy: number;
      claimsFree: number;
      oneClaimSurcharge: number;
      connectedHome: number;
      loyalty: number;
    };
    estimatedEndorsements: {
      homeProtectorPct: number;
      earthquakeRatePer1k: number;
      slabAt400k: number;
      moldAt400k: number;
      technologyFlat: number;
    };
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$2,500", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];

function parseDeductible(ded: string, coverageA: number): { dollars: number; ratio: number } {
  const trimmed = ded.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1)) / 100;
    const dollars = Math.max(500, Math.round(pct * coverageA));
    return { dollars, ratio: coverageA > 0 ? dollars / coverageA : pct };
  }
  const dollars = Math.max(500, Number(trimmed.replace(/[^0-9.]/g, "")) || 1000);
  return { dollars, ratio: coverageA > 0 ? dollars / coverageA : 0.01 };
}

function interpolateCurve(points: [number, number][], x: number): number {
  if (points.length === 0) return 1.0;
  if (x <= points[0][0]) return points[0][1];
  const last = points[points.length - 1];
  if (x >= last[0]) return last[1];
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if (x >= x0 && x <= x1) {
      if (x1 === x0) return y0;
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return last[1];
}

function interpolateVectorTable(table: Record<string, number[]>, x: number): number[] {
  const entries = Object.keys(table)
    .map((key) => ({ num: Number(key), key }))
    .filter((e) => Number.isFinite(e.num))
    .sort((a, b) => a.num - b.num);
  if (entries.length === 0) return new Array(12).fill(1.0);
  if (x <= entries[0].num) return table[entries[0].key];
  const last = entries[entries.length - 1];
  if (x >= last.num) return table[last.key];
  for (let i = 0; i < entries.length - 1; i++) {
    const e0 = entries[i];
    const e1 = entries[i + 1];
    if (x >= e0.num && x <= e1.num) {
      const t = e1.num === e0.num ? 0 : (x - e0.num) / (e1.num - e0.num);
      const v0 = table[e0.key];
      const v1 = table[e1.key];
      return v0.map((a, idx) => a + t * ((v1[idx] ?? a) - a));
    }
  }
  return table[last.key];
}

export function createModel03Plugin(data: Model03Data): CarrierPlugin {
  const constructionVec =
    data.tables.construction[data.defaultConstruction] ??
    data.tables.construction["MASONRY"] ??
    new Array(12).fill(1.0);

  // Peril indices:
  // 0: Fire, 1: Wildfire, 2: Liability, 3: Theft, 4: Wind, 5: Hail,
  // 6: Tornado, 7: Weather Water, 8: Non-Weather Water, 9: Other, 10: Hurricane, 11: Water Backup
  const aopIndices = new Set([0, 1, 3, 7, 8, 9]);
  const whIndices = new Set([4, 5, 6, 10]);

  function computeRaw(input: CanonicalHomeInput, scale = 1.0): {
    perils: Record<string, number>;
    sec12ExFee: number;
    expenseFee: number;
    sec12Total: number;
    endorsements: Record<string, number>;
    endorsementsTotal: number;
    fairPlan: number;
    vff: number;
    total: number;
    itvPct: number;
  } {
    const rebuildCost = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : input.coverageA;
    const itvPct = Math.round((input.coverageA / rebuildCost) * 100);
    const ratingYear = input.ratingYear ?? 2026;
    const homeAgeNum = Math.max(0, ratingYear - input.yearBuilt);
    const roofAgeNum = input.roofAge === "30+" ? 29 : Math.max(0, Math.floor(input.roofAge));

    const covAVec = interpolateVectorTable(data.tables.covA, input.coverageA);
    const covCAdj = data.tables.covC[String(input.covCPct)] ?? new Array(12).fill(0);
    const homeAgeVec = interpolateVectorTable(data.tables.homeAge, homeAgeNum);
    const roofAgeVec = interpolateVectorTable(data.tables.roofAge, roofAgeNum);

    const medPay = input.medPay ?? 5000;
    const liabKey = `${input.liability}_${medPay}`;
    const liabFactor = data.tables.liability[liabKey] ?? data.tables.liability["300000_5000"] ?? 1.407;
    const impactF = data.tables.impactRoofHailWindFactor[String(input.impactClass)] ?? 1.0;

    const aopParsed = parseDeductible(input.aopDed, input.coverageA);
    const whParsed = parseDeductible(input.whDed, input.coverageA);
    const aopDedF = interpolateCurve(data.tables.estimatedAopDeductibleCurve, aopParsed.ratio);
    const whDedF = interpolateCurve(data.tables.estimatedWhDeductibleCurve, whParsed.ratio);

    const disc = data.tables.estimatedDiscounts;
    const autoF = input.discounts.autoHomeBasic ? disc.autoHomeMultiPolicy : 1.0;
    const claimsF = input.discounts.claimsFree ? disc.claimsFree : disc.oneClaimSurcharge;
    const loyaltyF = input.discounts.loyalty60Mo ? disc.loyalty : 1.0;

    const perils: Record<string, number> = {};
    for (let i = 0; i < data.perils.length; i++) {
      const perilName = data.perils[i];
      // Hurricane (idx 10) is 0 inland; Water Backup (idx 11) only when waterDamage endorsement selected
      if (i === 10 && data.inlandHurricaneFactor === 0) {
        perils[perilName] = 0;
        continue;
      }
      if (i === 11 && !input.endorsements.waterDamage) {
        perils[perilName] = 0;
        continue;
      }

      let prem =
        (data.baseRates[i] ?? 0) *
        (data.rateAdjustment2025[i] ?? 1) *
        (covAVec[i] ?? 1) *
        (1 + (covCAdj[i] ?? 0)) *
        (constructionVec[i] ?? 1) *
        (homeAgeVec[i] ?? 1) *
        (roofAgeVec[i] ?? 1) *
        autoF *
        claimsF *
        loyaltyF *
        scale;

      // Liability limit + MedPay (idx 2)
      if (i === 2) {
        prem = prem * liabFactor;
      }
      // Protective Devices (listed: Fire 0.92, Theft 0.95, Non-Weather Water 0.855)
      if (input.discounts.connectedHome) {
        if (i === 0) prem = prem * 0.92;
        if (i === 3) prem = prem * 0.95;
        if (i === 8) prem = prem * 0.855;
      }
      // Impact roof (Wind & Hail)
      if (i === 4 || i === 5) {
        prem = prem * impactF;
      }
      // Deductibles (estimated curves, flagged in assumedVariables)
      if (aopIndices.has(i)) {
        prem = prem * aopDedF;
      } else if (whIndices.has(i)) {
        prem = prem * whDedF;
      }

      perils[perilName] = roundCents(prem);
    }

    const sec12ExFee = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));
    const expenseFee = roundCents(data.flatExpense2025 * scale);
    const sec12Total = roundCents(sec12ExFee + expenseFee);

    // Optional endorsements (estimated pending base manual model; flagged in assumedVariables)
    const ee = data.tables.estimatedEndorsements;
    const endorsements: Record<string, number> = {};
    if (input.endorsements.homeProtector) {
      endorsements["Extended Replacement Cost (est.)"] = roundCents(sec12ExFee * ee.homeProtectorPct);
    }
    if (input.endorsements.earthquake) {
      endorsements["Earthquake (est.)"] = roundCents((input.coverageA / 1000) * ee.earthquakeRatePer1k * scale);
    }
    if (input.endorsements.slab) {
      endorsements["Foundation / Slab (est.)"] = roundCents(ee.slabAt400k * (input.coverageA / 400000) * scale);
    }
    if (input.endorsements.mold) {
      endorsements["Mold / Fungi (est.)"] = roundCents(ee.moldAt400k * (input.coverageA / 400000) * scale);
    }
    if (input.endorsements.technology) {
      endorsements["Technology / Cyber (est.)"] = roundCents(ee.technologyFlat * scale);
    }

    const endorsementsTotal = roundCents(Object.values(endorsements).reduce((a, b) => a + b, 0));
    const subtotal = roundCents(sec12Total + endorsementsTotal);
    const fairPlan = roundCents(subtotal * data.surcharges.fairPlanRate);
    const vff = roundCents(subtotal * data.surcharges.vffRate);
    const total = roundCents(subtotal + fairPlan + vff);

    return { perils, sec12ExFee, expenseFee, sec12Total, endorsements, endorsementsTotal, fairPlan, vff, total, itvPct };
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    const assumedVariables: string[] = [
      "Territory factor (neutral 1.000; varies by census-block territory in public TX rate tables)",
      "Credit / Insurance Score & Nearmap roof condition metrics (proprietary / trade secret)",
      "AOP & Wind/Hail deductible relativities (not revised in public TX rate tables; estimated from TX HO-3 curves)",
      "Construction assumed Masonry (PPC 3); Roof Systems Payment Schedule assumed off",
    ];
    const notes: string[] = [
      "Estimate based on public rate data and sample premiums. Estimate only, not a quote.",
    ];

    if (calibration && calibration.mode === "declarations") {
      const baseUncal = computeRaw(calibration.baselineInput, 1.0);
      const scale = baseUncal.total > 0 ? calibration.currentAnnualPremium / baseUncal.total : 1.0;
      const calc = computeRaw(input, scale);
      const deltaVsBaseline = roundCents(calc.total - calibration.currentAnnualPremium);
      const pctVsBaseline =
        calibration.currentAnnualPremium > 0
          ? roundCents((deltaVsBaseline / calibration.currentAnnualPremium) * 100)
          : 0;

      return {
        carrierId: data.carrierId,
        carrierName: data.carrierName,
        state: data.state,
        form: data.form,
        mode: "calibrated_declarations",
        inputs: { ...input, itvPct: calc.itvPct },
        perils: calc.perils,
        sec12ExFee: calc.sec12ExFee,
        expenseFee: calc.expenseFee,
        sec12Total: calc.sec12Total,
        endorsements: calc.endorsements,
        endorsementsTotal: calc.endorsementsTotal,
        surcharges: {
          fairPlan: calc.fairPlan,
          vff: calc.vff,
          total: roundCents(calc.fairPlan + calc.vff),
        },
        total: calc.total,
        calibrationFactor: Number(scale.toFixed(6)),
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: [
          "Territory, credit score, and Nearmap roof metrics absorbed into declarations calibration scalar",
          "Deductible relativities estimated from TX HO-3 curves pending base QH 2.0 deductible model",
        ],
        notes,
        sources: data.sources,
      };
    }

    const calc = computeRaw(input, 1.0);
    const mult = data.uncalibratedRangeMultipliers;
    return {
      carrierId: data.carrierId,
      carrierName: data.carrierName,
      state: data.state,
      form: data.form,
      mode: "uncalibrated_range",
      inputs: { ...input, itvPct: calc.itvPct },
      perils: calc.perils,
      sec12ExFee: calc.sec12ExFee,
      expenseFee: calc.expenseFee,
      sec12Total: calc.sec12Total,
      endorsements: calc.endorsements,
      endorsementsTotal: calc.endorsementsTotal,
      surcharges: {
        fairPlan: calc.fairPlan,
        vff: calc.vff,
        total: roundCents(calc.fairPlan + calc.vff),
      },
      total: calc.total,
      range: {
        low: roundCents(calc.total * mult.low),
        typical: roundCents(calc.total * mult.typical),
        high: roundCents(calc.total * mult.high),
      },
      assumedVariables,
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
        availableNotAlwaysOnline: false,
      };
    });
  }

  return {
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["TRAVELERS PERSONAL INSURANCE COMPANY"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    estimate,
    windHailSensitivity,
  };
}
