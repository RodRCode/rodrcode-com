import type { CanonicalHomeInput, CarrierPlugin, SourceCitation } from "../types.js";
import { createSharedCarrierPlugin } from "../sharedEngine.js";
import { interpolateCurve, interpolateNumber, parseDeductibleRatio, roundCents } from "../tableOps.js";

export interface Model02Data {
  carrierId: string;
  carrierName: string;
  state: string;
  form: string;
  algorithm: string;
  effectiveDates: Record<string, string>;
  sources: SourceCitation[];
  perils: string[];
  aopDeductiblePerils: string[];
  windHailPerils: string[];
  defaultConstruction: string;
  defaultLrf: Record<string, number>;
  baseRates: Record<string, number>;
  fixedDeductibleAddon: {
    baseThreshold: number;
    ratePer1000Over: number;
  };
  surcharges: {
    fairPlanRate: number;
    vffRate: number;
  };
  estimatedUnchangedOptionalCharges: {
    earthquakeRatePer1kCovA: number;
    slabAt400k: number;
    moldAt400k: number;
    technologyFlat: number;
    waterBackupAt400k: number;
    optionIdHomeProtectorPctOfBasic: number;
  };
  uncalibratedRangeMultipliers: {
    low: number;
    typical: number;
    high: number;
  };
  tables: {
    constructionFactors: Record<string, Record<string, number>>;
    riskAmountFactors: Record<string, [number, number][]>;
    claimRecord: Record<string, Record<string, number>>;
    homeAutoDiscount: Record<string, number>;
    loyalCustomer: Record<string, Record<string, number>>;
    homeAgeAdjustments: Record<string, Record<string, number>>;
    impactRoof: Record<string, Record<string, { Wind: number; Hail: number }>>;
    covBAdjustments: Record<string, number>;
    itvUnder80: number;
    aopDeductibleCurve: Record<string, [number, number][]>;
    personalLiabilityFactors: Record<string, number>;
    whDeductibleCurve: Record<string, [number, number][]>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["$1,000", "$2,500", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];

function getSfHomeAgeKey(yearBuilt: number, ratingYear: number): string {
  const age = Math.max(0, ratingYear - yearBuilt);
  return age >= 16 ? "16+" : String(age);
}

function getSfRoofAgeKey(roofAge: number | "30+"): string {
  if (roofAge === "30+") return "15+";
  const n = Math.max(0, Math.floor(roofAge));
  return n >= 15 ? "15+" : String(n);
}

export function createModel02Plugin(data: Model02Data): CarrierPlugin {
  const aopSet = new Set(data.aopDeductiblePerils);
  const whSet = new Set(data.windHailPerils);

  return createSharedCarrierPlugin({
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["STATE FARM LLOYDS"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    whCurveDeductibles: WH_CURVE_DEDUCTIBLES,
    // Raw baseRates use neutral LRF=1.0 statewide (including coastal Hurricane);
    // 0.885 aligns uncalibrated Denton County to inland North TX sample rates.
    dentonAlignmentFactor: 0.885,
    uncalibratedRangeMultipliers: data.uncalibratedRangeMultipliers,
    sources: data.sources,
    assumedVariables: [
      "Construction assumed Brick Veneer / Masonry",
      "Standard (non-impact-resistant) roofs are rated via Home Age rather than a separate roof-age table; Class 3/4 impact-resistant roof credits vary by roof age",
    ],
    notes: [
      "Uses HW-2143 policy form (HO-3 equivalent). New-home discounts are unusually large (50%+ for homes under 10 years old), which matches Texas sample rates.",
      "Estimate only, not a binding quote.",
    ],
    computeRaw(input: CanonicalHomeInput) {
      const ratingYear = input.ratingYear ?? 2026;
      const rebuildCost = input.rebuildCost ?? input.coverageA;
      const itvRatio = rebuildCost > 0 ? input.coverageA / rebuildCost : 1.0;
      const itvPct = Math.round(itvRatio * 100);
      const ratedCovA = itvRatio < 0.8 ? Math.round(rebuildCost * 0.8) : input.coverageA;

      const homeAgeKey = getSfHomeAgeKey(input.yearBuilt, ratingYear);
      const roofAgeKey = getSfRoofAgeKey(input.roofAge);
      const aopParsed = parseDeductibleRatio(input.aopDed, input.coverageA);
      const whParsed = parseDeductibleRatio(input.whDed, input.coverageA);

      const perils: Record<string, number> = {};
      let anyExtrapolated = false;

      for (const peril of data.perils) {
        const base = data.baseRates[peril] ?? 0;
        const lrf = data.defaultLrf[peril] ?? 1.0;
        const constF = data.tables.constructionFactors[data.defaultConstruction]?.[peril] ?? 1.0;
        const riskCurve = data.tables.riskAmountFactors[peril] ?? [];
        const amtRes = interpolateCurve(riskCurve, ratedCovA, { extrapolateUpper: true });
        if (amtRes.extrapolated) anyExtrapolated = true;

        let prem = base * lrf * constF * amtRes.value;

        const ageAdj = data.tables.homeAgeAdjustments[homeAgeKey]?.[peril] ?? 0;
        prem *= 1 + ageAdj;

        if ((peril === "Wind" || peril === "Hail") && (input.impactClass === 3 || input.impactClass === 4)) {
          const roofEntry = data.tables.impactRoof[String(input.impactClass)]?.[roofAgeKey];
          if (roofEntry) {
            prem *= 1 + roofEntry[peril];
          }
        }

        const claimKey = input.discounts.claimsFree ? "0" : "1";
        const claimAdj = data.tables.claimRecord[claimKey]?.[peril] ?? 0;
        prem *= 1 + claimAdj;

        if (input.discounts.autoHomeBasic) {
          prem *= 1 + (data.tables.homeAutoDiscount[peril] ?? 0);
        }
        if (input.discounts.loyalty60Mo) {
          const loyRow = data.tables.loyalCustomer["60-71"];
          prem *= 1 + (loyRow?.[peril] ?? 0);
        }
        if (input.discounts.connectedHome && (peril === "FireExclWildfire" || peril === "Crime" || peril === "WaterNonWeather")) {
          prem *= 0.96;
        }

        if (peril !== "SectionII") {
          const covBAdj = data.tables.covBAdjustments[String(input.covCPct)] ?? 0;
          prem *= 1 + covBAdj;
        }

        if (peril === "SectionII") {
          const liabF = data.tables.personalLiabilityFactors[String(input.liability)] ?? 1.0;
          prem *= liabF;
        } else if (whSet.has(peril)) {
          const curve = data.tables.whDeductibleCurve[peril];
          if (curve) prem *= interpolateCurve(curve, whParsed.ratio).value;
        } else if (aopSet.has(peril)) {
          const curve = data.tables.aopDeductibleCurve[peril];
          if (curve) prem *= interpolateCurve(curve, aopParsed.ratio).value;
        }

        perils[peril] = roundCents(prem);
      }

      const sec1Sum = Object.entries(perils)
        .filter(([k]) => k !== "SectionII")
        .reduce((a, [, v]) => a + v, 0);

      const endorsements: Record<string, number> = {};
      const opt = data.estimatedUnchangedOptionalCharges;
      if (input.endorsements.homeProtector) {
        endorsements["Extended Replacement Cost"] = roundCents(sec1Sum * opt.optionIdHomeProtectorPctOfBasic);
      }
      if (input.endorsements.earthquake) {
        endorsements["Earthquake (est.)"] = roundCents((input.coverageA / 1000) * opt.earthquakeRatePer1kCovA);
      }
      if (input.endorsements.slab) {
        endorsements["Foundation / Slab (est.)"] = roundCents(opt.slabAt400k * (input.coverageA / 400000));
      }
      if (input.endorsements.mold) {
        endorsements["Fungus / Mold (est.)"] = roundCents(opt.moldAt400k * (input.coverageA / 400000));
      }
      if (input.endorsements.technology) {
        endorsements["Equipment / Tech (est.)"] = roundCents(opt.technologyFlat);
      }
      if (input.endorsements.waterDamage) {
        endorsements["Water Backup (est.)"] = roundCents(opt.waterBackupAt400k * (input.coverageA / 400000));
      }

      const subTotal = Object.values(perils).reduce((a, b) => a + b, 0) + Object.values(endorsements).reduce((a, b) => a + b, 0);
      const fairPlan = roundCents(subTotal * (data.surcharges.fairPlanRate ?? 0));
      const vff = roundCents(subTotal * (data.surcharges.vffRate ?? 0));

      return {
        perils,
        expenseFee: 0,
        endorsements,
        surcharges: { fairPlan, vff },
        itvPct,
        extrapolated: anyExtrapolated,
      };
    },
  });
}
