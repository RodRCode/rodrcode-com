import type { CanonicalHomeInput, CarrierPlugin, SourceCitation } from "../types.js";
import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { interpolateCurve, interpolateVector, parseDeductibleRatio, roundCents } from "../tableOps.js";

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

export function createModel03Plugin(data: Model03Data): CarrierPlugin {
  return createSharedCarrierPlugin({
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["TRAVELERS PERSONAL INSURANCE COMPANY"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
    // Neutral territory 1.0 overstates Denton Hail; 0.888 aligns Denton to TX sample rate ($7,890)
    dentonAlignmentFactor: 0.888,
    uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
    sources: data.sources,
    assumedVariables: [
      "Construction assumed Masonry / Brick Veneer (PPC 3)",
      "AOP and Wind/Hail deductible curves estimated from Texas HO-3 market curves",
    ],
    notes: [
      "12-peril rating model with updated 2025 peril adjustments and county-level location scaling.",
      "Estimate only, not a binding quote.",
    ],
    computeRaw(input: CanonicalHomeInput) {
      const ratingYear = input.ratingYear ?? 2026;
      const rebuildCost = input.rebuildCost ?? input.coverageA;
      const itvPct = rebuildCost > 0 ? Math.round((input.coverageA / rebuildCost) * 100) : 100;
      const homeAge = Math.max(0, ratingYear - input.yearBuilt);
      const roofAgeNum = input.roofAge === "30+" ? 29 : Math.max(0, Math.floor(input.roofAge));

      const covARes = interpolateVector(data.tables.covA, input.coverageA, { extrapolateUpper: true });
      const covCVec = data.tables.covC[String(input.covCPct)] ?? data.tables.covC["50"] ?? new Array(12).fill(1);
      const liabKey = `${input.liability}_${input.medPay ?? 5000}`;
      const liabFactor = data.tables.liability[liabKey] ?? data.tables.liability["300000_5000"] ?? 1.0;
      const constVec = data.tables.construction[data.defaultConstruction] ?? new Array(12).fill(1);
      const homeAgeVec = interpolateVector(data.tables.homeAge, homeAge).value;
      const roofAgeVec = interpolateVector(data.tables.roofAge, roofAgeNum).value;

      const impactF = data.tables.impactRoofHailWindFactor[String(input.impactClass)] ?? 1.0;
      const aopParsed = parseDeductibleRatio(input.aopDed, input.coverageA);
      const whParsed = parseDeductibleRatio(input.whDed, input.coverageA);
      const aopDedF = interpolateCurve(data.tables.estimatedAopDeductibleCurve, aopParsed.ratio).value;
      const whDedF = interpolateCurve(data.tables.estimatedWhDeductibleCurve, whParsed.ratio).value;

      const disc = data.tables.estimatedDiscounts;
      const autoF = input.discounts.autoHomeBasic ? disc.autoHomeMultiPolicy : 1.0;
      const claimsF = input.discounts.claimsFree ? disc.claimsFree : disc.oneClaimSurcharge;
      const loyaltyF = input.discounts.loyalty60Mo ? disc.loyalty : 1.0;

      const perils: Record<string, number> = {};
      for (let i = 0; i < data.perils.length; i++) {
        const name = data.perils[i];
        if (i === 10 && data.inlandHurricaneFactor === 0) {
          perils[name] = 0;
          continue;
        }
        if (i === 11 && !input.endorsements.waterDamage) {
          perils[name] = 0;
          continue;
        }
        let val =
          (data.baseRates[i] ?? 0) *
          (data.rateAdjustment2025[i] ?? 1) *
          (covARes.value[i] ?? 1) *
          (1 + (covCVec[i] ?? 0)) *
          (i === 2 ? liabFactor : 1) *
          (constVec[i] ?? 1) *
          (homeAgeVec[i] ?? 1) *
          (roofAgeVec[i] ?? 1) *
          autoF *
          claimsF *
          loyaltyF;

        if (input.discounts.connectedHome && (i === 0 || i === 3 || i === 8)) {
          val *= disc.connectedHome;
        }
        if (i === 4 || i === 5) {
          val *= impactF;
        }
        // Deductibles: Wind(4), Hail(5), Tornado(6), Hurricane(10) use WH; others except Liability(2) use AOP
        if (i === 4 || i === 5 || i === 6 || i === 10) {
          val *= whDedF;
        } else if (i !== 2) {
          val *= aopDedF;
        }
        perils[name] = roundCents(val);
      }

      const sec1Sum = Object.entries(perils)
        .filter(([k]) => k !== "Liability")
        .reduce((a, [, v]) => a + v, 0);

      const end = data.tables.estimatedEndorsements;
      const endorsements: Record<string, number> = {};
      if (input.endorsements.homeProtector) {
        endorsements["Extended Replacement Cost"] = roundCents(sec1Sum * end.homeProtectorPct);
      }
      if (input.endorsements.earthquake) {
        endorsements["Earthquake (est.)"] = roundCents((input.coverageA / 1000) * end.earthquakeRatePer1k);
      }
      if (input.endorsements.slab) {
        endorsements["Foundation / Slab (est.)"] = roundCents(end.slabAt400k * (input.coverageA / 400000));
      }
      if (input.endorsements.mold) {
        endorsements["Fungus / Mold (est.)"] = roundCents(end.moldAt400k * (input.coverageA / 400000));
      }
      if (input.endorsements.technology) {
        endorsements["Equipment / Tech (est.)"] = roundCents(end.technologyFlat);
      }

      const expenseFee = roundCents(data.flatExpense2025);
      const subTotal = Object.values(perils).reduce((a, b) => a + b, 0) + expenseFee + Object.values(endorsements).reduce((a, b) => a + b, 0);
      const fairPlan = roundCents(subTotal * (data.surcharges.fairPlanRate ?? 0));
      const vff = roundCents(subTotal * (data.surcharges.vffRate ?? 0));

      return {
        perils,
        expenseFee,
        endorsements,
        surcharges: { fairPlan, vff },
        itvPct,
        extrapolated: covARes.extrapolated,
      };
    },
  });
}
