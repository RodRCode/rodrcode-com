import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import { roundCents } from "../tableOps.js";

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
    good: number;
    average: number;
  };
  creditFactors: {
    good: number;
    average: number;
  };
  perilShares: {
    windHail: number;
    fireLightning: number;
    waterWeather: number;
    theftOther: number;
    liability: number;
  };
  baseAnnual: number;
  expenseFee: number;
  surcharges: {
    fairPlanRate: number;
    vff: number;
  };
  tables: {
    /** Coverage A ($) -> factor, normalized to 1.0 at $350,000 */
    aoi: Record<string, number>;
    /** Effective AOP deductible (% of Cov A) -> factor on non-WH property perils, normalized to 1.0 at 1.0% */
    aopDedPct: Record<string, number>;
    /** Effective Wind/Hail deductible (% of Cov A) -> factor on Wind & Hail peril, normalized to 1.0 at 1.0% */
    whDedPct: Record<string, number>;
    /** Roof age (years) -> factor on Wind & Hail + Water/Weather, normalized to 1.0 at 15 yrs */
    roofAge: Record<string, number>;
    /** Home age (years) -> factor on property perils, normalized to 1.0 at 20 yrs */
    homeAge: Record<string, number>;
    /** Impact resistance class (0-4) -> factor on Wind & Hail peril, normalized to 1.0 at 0 */
    impactClass: Record<string, number>;
    /** Coverage C (% of Cov A) -> factor on property perils, normalized to 1.0 at 50% */
    covCPct: Record<string, number>;
    /** Other Structures (% of Cov A) -> factor on property perils, normalized to 1.0 at 10% */
    otherStructuresPct: Record<string, number>;
    /** Loss of Use (% of Cov A) -> factor on property perils, normalized to 1.0 at 20% */
    lossOfUsePct: Record<string, number>;
    /** Additive liability dollars above $300k baseline */
    liabilityAdd: Record<string, number>;
    /** Additive MedPay dollars above $1,000 baseline */
    medPayAdd: Record<string, number>;
    discounts: {
      /** Multiplier when claimsFree is true vs false (baseline assumes claimsFree=true -> 1.0; false -> 1/claimsFree) */
      claimsFree: number;
      loyalty60Mo: number;
      multiProductBank: number;
      autoHomeBasic: number;
      multiProductVpp: number;
      connectedHome: number;
    };
    endorsements: {
      homeProtectorPct: number;
      waterDamagePct: number;
      slabPct: number;
      moldFlat: number;
      technologyFlat: number;
      earthquakePer1kCovA: number;
    };
  };
  uncalibratedRangeMultipliers: {
    low: number;
    typical: number;
    high: number;
  };
  allowedAopDeductibles?: string[];
  allowedWhDeductibles?: string[];
  assumedVariables: string[];
  notes: string[];
  sources: SourceCitation[];
}

const DEFAULT_ALLOWED_AOP = ["$1,000", "$2,500", "1%", "$5,000", "2%", "3%", "5%"];
const DEFAULT_ALLOWED_WH = ["$1,000", "$2,500", "1%", "$5,000", "2%", "3%", "5%"];

function interpNumericTable(table: Record<string, number>, x: number): number {
  const entries = Object.entries(table)
    .map(([k, v]) => [Number(k), v] as [number, number])
    .filter(([k]) => Number.isFinite(k))
    .sort((a, b) => a[0] - b[0]);
  if (entries.length === 0) return 1.0;
  if (x <= entries[0][0]) return entries[0][1];
  if (x >= entries[entries.length - 1][0]) return entries[entries.length - 1][1];
  for (let i = 0; i < entries.length - 1; i++) {
    const [x0, y0] = entries[i];
    const [x1, y1] = entries[i + 1];
    if (x >= x0 && x <= x1) {
      if (x1 === x0) return y0;
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return entries[entries.length - 1][1];
}

function dedToEffectivePct(ded: string, coverageA: number): number {
  const trimmed = ded.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) && pct > 0 ? pct : 1.0;
  }
  const dollars = Number(trimmed.replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(dollars) || dollars <= 0 || coverageA <= 0) return 1.0;
  return (dollars / coverageA) * 100;
}

function normalizeRoofAge(roofAge: number | "30+"): number {
  return roofAge === "30+" ? 30 : Math.max(0, Number(roofAge) || 0);
}

export function createEstimatedCarrierPlugin(data: EstimatedCarrierData): CarrierPlugin {
  const allowedAop = data.allowedAopDeductibles ?? DEFAULT_ALLOWED_AOP;
  const allowedWh = data.allowedWhDeductibles ?? DEFAULT_ALLOWED_WH;

  function computeRaw(input: CanonicalHomeInput) {
    const covA = Math.max(50000, input.coverageA);
    const rebuild = input.rebuildCost ?? covA;
    const itvPct = rebuild > 0 ? Math.round((covA / rebuild) * 100) : 100;
    const ratingYear = input.ratingYear ?? 2026;
    const homeAge = Math.max(0, ratingYear - input.yearBuilt);
    const roofAgeNum = normalizeRoofAge(input.roofAge);
    const covCPct = input.covCPct ?? 50;
    const otherStructPct = input.otherStructuresPct ?? 10;
    const lossOfUsePct = input.lossOfUsePct ?? 20;
    const creditMult =
      input.creditProfile === "average" ? data.creditFactors.average : data.creditFactors.good;

    const aoiF = interpNumericTable(data.tables.aoi, covA);
    const aopPct = dedToEffectivePct(input.aopDed, covA);
    const whPct = dedToEffectivePct(input.whDed, covA);
    const aopF = interpNumericTable(data.tables.aopDedPct, aopPct);
    const whF = interpNumericTable(data.tables.whDedPct, whPct);
    const roofF = interpNumericTable(data.tables.roofAge, roofAgeNum);
    const homeAgeF = interpNumericTable(data.tables.homeAge, homeAge);
    const impactF = data.tables.impactClass[String(input.impactClass)] ?? 1.0;
    const covCF = interpNumericTable(data.tables.covCPct, covCPct);
    const otherF = interpNumericTable(data.tables.otherStructuresPct, otherStructPct);
    const louF = interpNumericTable(data.tables.lossOfUsePct, lossOfUsePct);

    // Discounts: claimsFree=true is baseline (1.0); claimsFree=false removes the discount (1 / claimsFree)
    const disc = data.tables.discounts;
    let discMult = 1.0;
    if (!input.discounts.claimsFree && disc.claimsFree > 0 && disc.claimsFree < 1) {
      discMult *= 1 / disc.claimsFree;
    }
    if (input.discounts.loyalty60Mo) discMult *= disc.loyalty60Mo;
    if (input.discounts.multiProductBank) discMult *= disc.multiProductBank;
    if (input.discounts.autoHomeBasic) discMult *= disc.autoHomeBasic;
    if (input.discounts.multiProductVpp) discMult *= disc.multiProductVpp;
    if (input.discounts.connectedHome) discMult *= disc.connectedHome;

    // Property base (excluding liability)
    const baseExLiab = data.baseAnnual;
    const s = data.perilShares;

    const windHail = roundCents(
      baseExLiab * s.windHail * aoiF * whF * roofF * homeAgeF * impactF * covCF * otherF * louF * discMult * creditMult
    );
    const fireLightning = roundCents(
      baseExLiab * s.fireLightning * aoiF * aopF * homeAgeF * covCF * otherF * louF * discMult * creditMult
    );
    // Water & Weather responds mildly to roof age (30% weight) + full AOP ded & home age
    const waterRoofF = 1 + (roofF - 1) * 0.3;
    const waterWeather = roundCents(
      baseExLiab * s.waterWeather * aoiF * aopF * waterRoofF * homeAgeF * covCF * otherF * louF * discMult * creditMult
    );
    const theftOther = roundCents(
      baseExLiab * s.theftOther * aoiF * aopF * homeAgeF * covCF * otherF * louF * discMult * creditMult
    );

    const liabAdd = data.tables.liabilityAdd[String(input.liability)] ?? 0;
    const medAdd = data.tables.medPayAdd[String(input.medPay ?? 1000)] ?? 0;
    const liability = roundCents(baseExLiab * s.liability * creditMult + liabAdd + medAdd);

    const perils: Record<string, number> = {
      "Wind & Hail": windHail,
      "Fire & Lightning": fireLightning,
      "Water & Weather": waterWeather,
      "Theft & Other": theftOther,
      Liability: liability,
    };

    const sec12ExFee = roundCents(
      windHail + fireLightning + waterWeather + theftOther + liability
    );
    const expenseFee = roundCents(data.expenseFee);
    const sec12Total = roundCents(sec12ExFee + expenseFee);

    // Endorsements
    const eCfg = data.tables.endorsements;
    const endorsements: Record<string, number> = {};
    const propSubtotal = windHail + fireLightning + waterWeather + theftOther;
    if (input.endorsements.homeProtector) {
      endorsements["Extended Replacement Cost"] = roundCents(propSubtotal * eCfg.homeProtectorPct);
    }
    if (input.endorsements.waterDamage) {
      endorsements["Water Backup & Sump Overflow"] = roundCents(propSubtotal * eCfg.waterDamagePct);
    }
    if (input.endorsements.slab) {
      endorsements["Foundation & Slab"] = roundCents(propSubtotal * eCfg.slabPct);
    }
    if (input.endorsements.mold) {
      endorsements["Mold / Fungi Remediation"] = roundCents(eCfg.moldFlat);
    }
    if (input.endorsements.technology) {
      endorsements["Equipment / Home Systems"] = roundCents(eCfg.technologyFlat);
    }
    if (input.endorsements.earthquake) {
      endorsements["Earthquake"] = roundCents((covA / 1000) * eCfg.earthquakePer1kCovA);
    }
    const endorsementsTotal = roundCents(
      Object.values(endorsements).reduce((sum, v) => sum + v, 0)
    );

    const preSurcharge = roundCents(sec12Total + endorsementsTotal);
    const fairPlan = roundCents(preSurcharge * data.surcharges.fairPlanRate);
    const vff = roundCents(data.surcharges.vff);
    const surchargesTotal = roundCents(fairPlan + vff);
    const total = roundCents(preSurcharge + surchargesTotal);

    return {
      itvPct,
      perils,
      sec12ExFee,
      expenseFee,
      sec12Total,
      endorsements,
      endorsementsTotal,
      surcharges: { fairPlan, vff, total: surchargesTotal },
      total,
    };
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    const raw = computeRaw(input);

    if (calibration && calibration.mode === "declarations") {
      const baseRaw = computeRaw(calibration.baselineInput);
      const factor =
        baseRaw.total > 0 ? calibration.currentAnnualPremium / baseRaw.total : 1.0;

      const scaledPerils: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.perils)) {
        scaledPerils[k] = roundCents(v * factor);
      }
      const sec12ExFee = roundCents(Object.values(scaledPerils).reduce((a, b) => a + b, 0));
      const expenseFee = roundCents(raw.expenseFee * factor);
      const sec12Total = roundCents(sec12ExFee + expenseFee);

      const scaledEnd: Record<string, number> = {};
      for (const [k, v] of Object.entries(raw.endorsements)) {
        scaledEnd[k] = roundCents(v * factor);
      }
      const endorsementsTotal = roundCents(Object.values(scaledEnd).reduce((a, b) => a + b, 0));
      const fairPlan = roundCents(raw.surcharges.fairPlan * factor);
      const vff = roundCents(raw.surcharges.vff * factor);
      const surchargesTotal = roundCents(fairPlan + vff);
      const total = roundCents(sec12Total + endorsementsTotal + surchargesTotal);
      const deltaVsBaseline = roundCents(total - calibration.currentAnnualPremium);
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
        inputs: { ...input, itvPct: raw.itvPct },
        perils: scaledPerils,
        sec12ExFee,
        expenseFee,
        sec12Total,
        endorsements: scaledEnd,
        endorsementsTotal,
        surcharges: { fairPlan, vff, total: surchargesTotal },
        total,
        calibrationFactor: Number(factor.toFixed(6)),
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: data.assumedVariables,
        notes: data.notes,
        sources: data.sources,
      };
    }

    const rm = data.uncalibratedRangeMultipliers;
    return {
      carrierId: data.carrierId,
      carrierName: data.carrierName,
      state: data.state,
      form: data.form,
      mode: "uncalibrated_range",
      inputs: { ...input, itvPct: raw.itvPct },
      perils: raw.perils,
      sec12ExFee: raw.sec12ExFee,
      expenseFee: raw.expenseFee,
      sec12Total: raw.sec12Total,
      endorsements: raw.endorsements,
      endorsementsTotal: raw.endorsementsTotal,
      surcharges: raw.surcharges,
      total: raw.total,
      range: {
        low: roundCents(raw.total * rm.low),
        typical: roundCents(raw.total * rm.typical),
        high: roundCents(raw.total * rm.high),
      },
      assumedVariables: data.assumedVariables,
      notes: data.notes,
      sources: data.sources,
    };
  }

  function windHailSensitivity(
    input: CanonicalHomeInput,
    calibration?: CalibrationInput
  ): WindHailPoint[] {
    const current = estimate(input, calibration).total;
    return allowedWh.map((ded) => {
      const est = estimate({ ...input, whDed: ded }, calibration);
      return {
        deductible: ded,
        total: est.total,
        deltaVsCurrent: roundCents(est.total - current),
        availableNotAlwaysOnline: ded === "3%" || ded === "5%",
      };
    });
  }

  return {
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: data.helpInsureNames,
    eligibilityNote: data.eligibilityNote,
    allowedAopDeductibles: allowedAop,
    allowedWhDeductibles: allowedWh,
    availableNotAlwaysOnlineWh: ["3%", "5%"],
    isEstimated: true,
    estimate,
    windHailSensitivity,
  };
}

export const createModel10Plugin = createEstimatedCarrierPlugin;
export const createModel11Plugin = createEstimatedCarrierPlugin;
export const createModel12Plugin = createEstimatedCarrierPlugin;
export const createModel13Plugin = createEstimatedCarrierPlugin;
export const createModel14Plugin = createEstimatedCarrierPlugin;
export const createModel15Plugin = createEstimatedCarrierPlugin;
export const createModel16Plugin = createEstimatedCarrierPlugin;
export const createModel17Plugin = createEstimatedCarrierPlugin;
export const createModel18Plugin = createEstimatedCarrierPlugin;
export const createModel19Plugin = createEstimatedCarrierPlugin;
export const createModel20Plugin = createEstimatedCarrierPlugin;
export const createModel21Plugin = createEstimatedCarrierPlugin;
export const createModel22Plugin = createEstimatedCarrierPlugin;
export const createModel23Plugin = createEstimatedCarrierPlugin;
export const createModel24Plugin = createEstimatedCarrierPlugin;
export const createModel25Plugin = createEstimatedCarrierPlugin;
export const createModel26Plugin = createEstimatedCarrierPlugin;
export const createModel27Plugin = createEstimatedCarrierPlugin;
export const createModel28Plugin = createEstimatedCarrierPlugin;
