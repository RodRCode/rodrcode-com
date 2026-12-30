import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import { roundCents } from "../tableOps.js";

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
  };
  defaultConstruction: string;
  companyFactors: Record<string, number[]>;
  defaultCompany: string;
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
    endorsementCharges: {
      earthquakeRatePer1kMasonry: number;
      earthquakeRatePer1kFrame: number;
      foundationWater25k: number;
      mold25kDenton: number;
      homeComputer: number;
    };
    generalDeductible: Record<string, Record<string, number[]>>;
    windHailDeductible: Record<string, Record<string, number[]>>;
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

function interpolateVectorTable(table: Record<string, number[]>, x: number): number[] {
  const entries = Object.keys(table)
    .map((key) => ({ num: Number(key), key }))
    .filter((e) => Number.isFinite(e.num))
    .sort((a, b) => a.num - b.num);
  if (entries.length === 0) return new Array(14).fill(1.0);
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
  const v0 = interpolateVectorTable(table[e0.key], dedRatio);
  if (e0.num === e1.num) return v0;
  const v1 = interpolateVectorTable(table[e1.key], dedRatio);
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

  function computeRaw(input: CanonicalHomeInput, scale = 1.0): {
    perils: Record<string, number>;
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
    const roofAgeNum = input.roofAge === "30+" ? 30 : Math.max(0, Math.floor(input.roofAge));

    const aoiVec = interpolateVectorTable(data.tables.aoi, input.coverageA);
    const homeAgeVec = interpolateVectorTable(data.tables.homeAge, homeAgeNum);
    const roofAgeVec = interpolateVectorTable(data.tables.roofAge, roofAgeNum);
    const roofCovVec = data.tables.roofCovering[String(input.impactClass)] ?? data.tables.roofCovering["0"];
    const itvVec = interpolateVectorTable(data.tables.itv, Math.max(80, Math.min(100, itvPct)));
    const claimsVec = input.discounts.claimsFree ? data.tables.claimsFree["0"] : data.tables.claimsFree["1"];
    const autoVec = input.discounts.autoHomeBasic
      ? data.tables.multiPolicyAuto["Yes"]
      : data.tables.multiPolicyAuto["No"];
    const connVec = input.discounts.connectedHome
      ? data.tables.connectedHome["Yes"]
      : data.tables.connectedHome["No"];
    const hppVec = input.endorsements.homeProtector
      ? data.tables.homeProtectorPlus["Yes"]
      : data.tables.homeProtectorPlus["No"];
    const seepageVec = input.endorsements.waterDamage
      ? data.tables.waterSeepage["Yes"]
      : data.tables.waterSeepage["No"];

    const aoiRatio = input.coverageA / 200000;
    const aopParsed = parseDeductible(input.aopDed, input.coverageA);
    const whParsed = parseDeductible(input.whDed, input.coverageA);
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
        (companyVec[i] ?? 1) *
        scale;

      // Peril 9 (index 8) is Personal Liability
      if (i === 8) {
        prem = prem * liabFactor;
      }

      perils[perilName] = roundCents(prem);
    }

    const sec12Total = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));

    // Section 4/5 flat & limit-based optional coverage charges (TX H3 Rate Pages 1)
    const endorsements: Record<string, number> = {};
    const medPay = input.medPay ?? 5000;
    const medCharge = data.tables.medPayCharge[String(medPay)] ?? 0;
    if (medCharge > 0) {
      endorsements[`Medical Payments ($${medPay.toLocaleString()})`] = roundCents(medCharge * scale);
    }

    // Coverage C above 50% base ($1.30 per $1,000 additional Coverage C, p. 674)
    if (input.covCPct > 50) {
      const extraCovC = ((input.covCPct - 50) / 100) * input.coverageA;
      endorsements[`Increased Personal Property (${input.covCPct}%)`] = roundCents(
        (extraCovC / 1000) * data.tables.covCPctRatePer1k * scale
      );
    }

    const ec = data.tables.endorsementCharges;
    if (input.endorsements.earthquake) {
      endorsements["Earthquake (Zone 5 Masonry)"] = roundCents(
        (input.coverageA / 1000) * ec.earthquakeRatePer1kMasonry * scale
      );
    }
    if (input.endorsements.slab) {
      endorsements["Foundation Water Damage ($25k, FMHO 4186TX)"] = roundCents(ec.foundationWater25k * scale);
    }
    if (input.endorsements.mold) {
      endorsements["Mold Remediation ($25k, FMHO 3060)"] = roundCents(ec.mold25kDenton * scale);
    }
    if (input.endorsements.technology) {
      endorsements["Home Computer Coverage (FMHO 746)"] = roundCents(ec.homeComputer * scale);
    }

    const endorsementsTotal = roundCents(Object.values(endorsements).reduce((a, b) => a + b, 0));
    const subtotal = roundCents(sec12Total + endorsementsTotal);
    const fairPlan = roundCents(subtotal * data.surcharges.fairPlanRate);
    const vff = roundCents(subtotal * data.surcharges.vffRate);
    const total = roundCents(subtotal + fairPlan + vff);

    return { perils, sec12Total, endorsements, endorsementsTotal, fairPlan, vff, total, itvPct };
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    const assumedVariables: string[] = [
      `Reference territory: ${data.referenceTerritory.label} (2026 base rate $${data.referenceTerritory.baseRate2026.toLocaleString()}; TX 10th–90th pctile: $${data.referenceTerritory.texasP10_2026.toLocaleString()}–$${data.referenceTerritory.texasP90_2026.toLocaleString()})`,
      "Insurance Score / Tier Factor (neutral 1.000; proprietary multi-variable tiering in public TX rate tables)",
      "Construction assumed Brick Veneer; Roof Payment Schedule (FMHO 4176TX) assumed off (full replacement cost)",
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
        sec12ExFee: calc.sec12Total,
        expenseFee: 0,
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
          "Territory base rate, Tier Factor (credit/insurance score), and company placement absorbed into declarations calibration scalar",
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
      sec12ExFee: calc.sec12Total,
      expenseFee: 0,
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
    helpInsureNames: [
      "LIBERTY MUTUAL PERSONAL INSURANCE COMPANY",
      "PEERLESS INDEMNITY INSURANCE COMPANY",
    ],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    estimate,
    windHailSensitivity,
  };
}
