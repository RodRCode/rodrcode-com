import type { CanonicalHomeInput, CarrierPlugin, SourceCitation } from "../types.js";
import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { interpolateVector, parseDeductibleRatio, roundCents } from "../tableOps.js";

export interface Model01Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  algorithm: string;
  effectiveDates: Record<string, string>;
  sources: SourceCitation[];
  perils: string[];
  referenceTerritory: {
    label: string;
    baseRate2026: number;
    baseRate2024: number;
    dentonMin2026: number;
    dentonMax2026: number;
    texasP10_2026: number;
    texasMedian2026: number;
    texasP90_2026: number;
    perilTerritoryPct: number[];
    perilNames: string[];
  };
  defaultConstruction: string;
  companyFactors: Record<string, number[]>;
  defaultCompany: string;
  surcharges: {
    fairPlanPct: number;
    vffPct: number;
    note?: string;
  };
  uncalibratedRangeMultipliers: {
    low: number;
    typical: number;
    high: number;
  };
  tables: {
    aoi: Record<string, number[]>;
    homeAge: Record<string, number[]>;
    roofAge: Record<string, number[]>;
    construction: Record<string, number[]>;
    roofCovering: Record<string, number[]>;
    itv: Record<string, number[]>;
    claimsFree: Record<string, number[]>;
    multiPolicyAuto: Record<string, number[]>;
    connectedHome: Record<string, number[]>;
    homeProtectorPlus: Record<string, number[]>;
    waterSeepage: Record<string, number[]>;
    personalLiability: Record<string, number>;
    medPayCharge: Record<string, number>;
    covCPctRatePer1k: number;
    endorsementCharges: Record<string, number>;
    generalDeductible: Record<string, Record<string, number[]>>;
    windHailDeductible: Record<string, Record<string, number[]>>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$2,500", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];

function interpolate2DDeductible(
  table: Record<string, Record<string, number[]>>,
  aoiRatio: number,
  dedRatio: number
): number[] {
  const entries = Object.keys(table)
    .map((key) => ({ num: Number(key), key }))
    .filter((e) => Number.isFinite(e.num))
    .sort((a, b) => a.num - b.num);
  if (entries.length === 0) return new Array(14).fill(1.0);

  const clampedAoi = Math.max(entries[0].num, Math.min(entries[entries.length - 1].num, aoiRatio));
  let e0 = entries[0];
  let e1 = entries[entries.length - 1];
  for (let i = 0; i < entries.length - 1; i++) {
    if (clampedAoi >= entries[i].num && clampedAoi <= entries[i + 1].num) {
      e0 = entries[i];
      e1 = entries[i + 1];
      break;
    }
  }
  const v0 = interpolateVector(table[e0.key], dedRatio).value;
  if (e0.num === e1.num) return v0;
  const v1 = interpolateVector(table[e1.key], dedRatio).value;
  const t = (clampedAoi - e0.num) / (e1.num - e0.num);
  return v0.map((val, idx) => val + t * ((v1[idx] ?? val) - val));
}

export function createModel01Plugin(data: Model01Data): CarrierPlugin {
  const constructionVec =
    data.tables.construction[data.defaultConstruction] ??
    data.tables.construction["Brick Veneer"] ??
    new Array(14).fill(1.0);
  const companyVec =
    data.companyFactors[data.defaultCompany] ??
    data.companyFactors["Peerless"] ??
    new Array(14).fill(1.0);

  return createSharedCarrierPlugin({
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: [
      "LIBERTY MUTUAL PERSONAL INSURANCE COMPANY",
      "PEERLESS INDEMNITY INSURANCE COMPANY",
    ],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
    uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
    sources: data.sources,
    assumedVariables: [
      "Construction assumed Brick Veneer / Masonry, standard protection class",
      "Credit tier and underwriting tier approximated unless calibrated to your current premium",
    ],
    notes: [
      "Peril-based rating structure with 14 perils, 2D deductible tables, and roof/home age tables.",
      "Estimate only, not a binding quote.",
    ],
    computeRaw(input: CanonicalHomeInput) {
      const rebuildCost = input.rebuildCost && input.rebuildCost > 0 ? input.rebuildCost : input.coverageA;
      const itvPct = Math.round((input.coverageA / rebuildCost) * 100);
      const ratingYear = input.ratingYear ?? 2026;
      const homeAgeNum = Math.max(0, ratingYear - input.yearBuilt);
      const roofAgeNum = input.roofAge === "30+" ? 30 : Math.max(0, Math.floor(input.roofAge));

      const aoiRes = interpolateVector(data.tables.aoi, input.coverageA, { extrapolateUpper: true });
      const aoiVec = aoiRes.value;
      const homeAgeVec = interpolateVector(data.tables.homeAge, homeAgeNum).value;
      const roofAgeVec = interpolateVector(data.tables.roofAge, roofAgeNum).value;
      const roofCovVec = data.tables.roofCovering[String(input.impactClass)] ?? data.tables.roofCovering["0"];
      const itvVec = interpolateVector(data.tables.itv, Math.max(80, Math.min(100, itvPct))).value;
      const claimsVec = input.discounts.claimsFree ? data.tables.claimsFree["0"] : data.tables.claimsFree["1"];
      const autoVec = input.discounts.autoHomeBasic ? data.tables.multiPolicyAuto["Yes"] : data.tables.multiPolicyAuto["No"];
      const connVec = input.discounts.connectedHome ? data.tables.connectedHome["Yes"] : data.tables.connectedHome["No"];
      const hppVec = input.endorsements.homeProtector ? data.tables.homeProtectorPlus["Yes"] : data.tables.homeProtectorPlus["No"];
      const seepageVec = input.endorsements.waterDamage ? data.tables.waterSeepage["Yes"] : data.tables.waterSeepage["No"];

      const aoiRatio = input.coverageA / 200000;
      const aopParsed = parseDeductibleRatio(input.aopDed, input.coverageA);
      const whParsed = parseDeductibleRatio(input.whDed, input.coverageA);
      const genDedVec = interpolate2DDeductible(data.tables.generalDeductible, aoiRatio, aopParsed.ratio);
      const whDedVec = interpolate2DDeductible(data.tables.windHailDeductible, aoiRatio, whParsed.ratio);
      const liabFactor = data.tables.personalLiability[String(input.liability)] ?? 1.0;

      const perils: Record<string, number> = {};
      const baseRate = data.referenceTerritory.baseRate2026;
      const pcts = data.referenceTerritory.perilTerritoryPct;

      for (let i = 0; i < data.perils.length; i++) {
        const perilName = data.perils[i];
        let prem =
          baseRate *
          (pcts[i] ?? 0) *
          (aoiVec[i] ?? 1) *
          (homeAgeVec[i] ?? 1) *
          (roofAgeVec[i] ?? 1) *
          (constructionVec[i] ?? 1) *
          (roofCovVec[i] ?? 1) *
          (itvVec[i] ?? 1) *
          (claimsVec[i] ?? 1) *
          (autoVec[i] ?? 1) *
          (connVec[i] ?? 1) *
          (hppVec[i] ?? 1) *
          (seepageVec[i] ?? 1) *
          (genDedVec[i] ?? 1) *
          (whDedVec[i] ?? 1) *
          (companyVec[i] ?? 1);

        if (i === 8) prem *= liabFactor;
        if (input.discounts.loyalty60Mo) prem *= 0.97;
        perils[perilName] = roundCents(prem);
      }

      const endorsements: Record<string, number> = {};
      const medPay = input.medPay ?? 5000;
      const medCharge = data.tables.medPayCharge[String(medPay)] ?? 0;
      if (medCharge > 0) endorsements[`Medical Payments ($${medPay.toLocaleString("en-US")})`] = roundCents(medCharge);
      if (input.covCPct !== 50) {
        const deltaCovC = ((input.covCPct - 50) / 100) * input.coverageA;
        endorsements["Personal Property Adjustment"] = roundCents((deltaCovC / 1000) * data.tables.covCPctRatePer1k);
      }
      if (input.endorsements.earthquake) {
        endorsements["Earthquake"] = roundCents((data.tables.endorsementCharges.earthquake ?? 120) * (input.coverageA / 350000));
      }
      if (input.endorsements.slab) {
        endorsements["Foundation / Slab"] = roundCents((data.tables.endorsementCharges.slab ?? 85) * (input.coverageA / 350000));
      }
      if (input.endorsements.mold) {
        endorsements["Mold / Fungi"] = roundCents((data.tables.endorsementCharges.mold ?? 65) * (input.coverageA / 350000));
      }
      if (input.endorsements.technology) {
        endorsements["Equipment / Tech"] = roundCents(data.tables.endorsementCharges.technology ?? 55);
      }

      const subTotal = Object.values(perils).reduce((a, b) => a + b, 0) + Object.values(endorsements).reduce((a, b) => a + b, 0);
      const fairPlan = roundCents(subTotal * (data.surcharges.fairPlanPct ?? 0));
      const vff = roundCents(subTotal * (data.surcharges.vffPct ?? 0));

      return {
        perils,
        expenseFee: 0,
        endorsements,
        surcharges: { fairPlan, vff },
        itvPct,
        extrapolated: aoiRes.extrapolated,
      };
    },
  });
}
