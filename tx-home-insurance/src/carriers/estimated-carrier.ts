import type { CanonicalHomeInput, CarrierPlugin, SourceCitation } from "../types.js";
import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { interpolateNumber, parseDeductibleRatio, roundCents } from "../tableOps.js";

export interface EstimatedCarrierData {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  helpInsureNames: string[];
  eligibilityNote?: string;
  isEstimated: true;
  modelBasis: string;
  sampleRates: {
    goodCredit350k: number;
    avgCredit350k: number;
    effectiveDate: string;
  };
  creditFactors: {
    good: number;
    average: number;
  };
  perilShares: Record<string, number>;
  baseAnnual: number;
  expenseFee: number;
  surcharges: {
    fairPlanRate: number;
    vffRate: number;
  };
  tables: {
    aoi: Record<string, number>;
    aopDedPct: Record<string, number>;
    whDedPct: Record<string, number>;
    roofAge: Record<string, number>;
    homeAge: Record<string, number>;
    impactClass: Record<string, number>;
    covCPct: Record<string, number>;
    otherStructuresPct: Record<string, number>;
    lossOfUsePct: Record<string, number>;
    liabilityAdd: Record<string, number>;
    medPayAdd: Record<string, number>;
    discounts: {
      claimsFree: number;
      oneClaimSurcharge: number;
      loyalty60Mo: number;
      autoHomeBasic: number;
      multiProductBank: number;
      multiProductVpp: number;
      connectedHome: number;
    };
    endorsements: {
      homeProtectorPct: number;
      earthquakePer1kCovA: number;
      slabPct: number;
      moldFlat: number;
      technologyFlat: number;
      waterDamagePct: number;
    };
  };
  uncalibratedRangeMultipliers: {
    low: number;
    typical: number;
    high: number;
  };
  assumedVariables: string[];
  notes: string[];
  sources: SourceCitation[];
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$2,500", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];

export function createEstimatedCarrierPlugin(data: EstimatedCarrierData): CarrierPlugin {
  // Ensure estimated models always display a realistic uncertainty band (at least +-15%)
  const rangeMult = {
    low: Math.min(data.uncalibratedRangeMultipliers?.low ?? 0.85, 0.85),
    typical: data.uncalibratedRangeMultipliers?.typical ?? 1.0,
    high: Math.max(data.uncalibratedRangeMultipliers?.high ?? 1.18, 1.18),
  };

  return createSharedCarrierPlugin({
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: data.helpInsureNames,
    eligibilityNote: data.eligibilityNote,
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
    isEstimated: true,
    nativeCredit: true,
    uncalibratedRangeMultipliers: rangeMult,
    sources: data.sources,
    assumedVariables: data.assumedVariables,
    notes: [
      "Rough market estimate calibrated to Texas public sample rates and market rating curves. Treat as a range, not a quote.",
      ...data.notes,
    ],
    computeRaw(input: CanonicalHomeInput) {
      const ratingYear = input.ratingYear ?? 2026;
      const rebuild = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : input.coverageA;
      const itvPct = Math.round((input.coverageA / rebuild) * 100);
      const homeAge = Math.max(0, ratingYear - input.yearBuilt);
      const roofAgeNum = input.roofAge === "30+" ? 30 : Math.max(0, Math.floor(input.roofAge));

      const aoiRes = interpolateNumber(data.tables.aoi, input.coverageA, { extrapolateUpper: true });
      const aopRatio = parseDeductibleRatio(input.aopDed, input.coverageA).ratio * 100;
      const whRatio = parseDeductibleRatio(input.whDed, input.coverageA).ratio * 100;
      const aopF = interpolateNumber(data.tables.aopDedPct, aopRatio).value;
      const whF = interpolateNumber(data.tables.whDedPct, whRatio).value;
      const roofF = interpolateNumber(data.tables.roofAge, roofAgeNum).value;
      const homeF = interpolateNumber(data.tables.homeAge, homeAge).value;
      const impactF = data.tables.impactClass[String(input.impactClass)] ?? 1.0;
      const covCF = interpolateNumber(data.tables.covCPct, input.covCPct).value;
      const osF = interpolateNumber(data.tables.otherStructuresPct, input.otherStructuresPct ?? 10).value;
      const louF = interpolateNumber(data.tables.lossOfUsePct, input.lossOfUsePct ?? 20).value;
      const creditF = input.creditProfile === "average" ? data.creditFactors.average : data.creditFactors.good;

      const disc = data.tables.discounts;
      let discF = input.discounts.claimsFree ? 1.0 : (disc.oneClaimSurcharge || (1 / (disc.claimsFree || 0.9)));
      if (input.discounts.loyalty60Mo) discF *= disc.loyalty60Mo;
      if (input.discounts.autoHomeBasic) discF *= disc.autoHomeBasic;
      if (input.discounts.multiProductBank) discF *= disc.multiProductBank;
      if (input.discounts.multiProductVpp) discF *= disc.multiProductVpp;
      if (input.discounts.connectedHome) discF *= disc.connectedHome;

      const base = data.baseAnnual * aoiRes.value * homeF * covCF * osF * louF * creditF * discF;
      const perils: Record<string, number> = {};
      let perilSum = 0;

      for (const [peril, share] of Object.entries(data.perilShares)) {
        const isWeather = /wind|hail|storm|hurricane/i.test(peril);
        const dedF = isWeather ? whF : /liability/i.test(peril) ? 1.0 : aopF;
        const rf = isWeather ? roofF * impactF : 1.0;
        const val = roundCents(base * share * dedF * rf);
        perils[peril] = val;
        perilSum = roundCents(perilSum + val);
      }

      const end = data.tables.endorsements;
      const endorsements: Record<string, number> = {};
      const liabAdd = data.tables.liabilityAdd[String(input.liability)] ?? 0;
      if (liabAdd > 0) endorsements["Personal Liability Upgrade"] = roundCents(liabAdd);
      const medAdd = data.tables.medPayAdd[String(input.medPay ?? 5000)] ?? 0;
      if (medAdd > 0) endorsements["Medical Payments"] = roundCents(medAdd);
      if (input.endorsements.homeProtector) {
        endorsements["Extended Replacement Cost"] = roundCents(perilSum * end.homeProtectorPct);
      }
      if (input.endorsements.earthquake) {
        endorsements["Earthquake"] = roundCents((input.coverageA / 1000) * (end.earthquakePer1kCovA ?? 0.42));
      }
      if (input.endorsements.slab) {
        endorsements["Foundation / Slab"] = roundCents(perilSum * (end.slabPct ?? 0.028));
      }
      if (input.endorsements.mold) {
        endorsements["Mold / Fungi"] = roundCents(end.moldFlat ?? 95);
      }
      if (input.endorsements.technology) {
        endorsements["Equipment / Tech"] = roundCents(end.technologyFlat ?? 48);
      }
      if (input.endorsements.waterDamage) {
        endorsements["Water Backup"] = roundCents(perilSum * (end.waterDamagePct ?? 0.032));
      }

      const subTotal = perilSum + data.expenseFee + Object.values(endorsements).reduce((a, b) => a + b, 0);
      const fairPlan = roundCents(subTotal * (data.surcharges.fairPlanRate ?? 0));
      const vff = roundCents(subTotal * (data.surcharges.vffRate ?? 0));

      return {
        perils,
        expenseFee: roundCents(data.expenseFee),
        endorsements,
        surcharges: { fairPlan, vff },
        itvPct,
        extrapolated: aoiRes.extrapolated,
      };
    },
  });
}

export function createModel10Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel11Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel12Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel13Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel14Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel15Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel16Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel17Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel18Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel19Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel20Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel21Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel22Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel23Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel24Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel25Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel26Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel27Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
export function createModel28Plugin(data: EstimatedCarrierData): CarrierPlugin { return createEstimatedCarrierPlugin(data); }
