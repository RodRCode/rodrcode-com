import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  SourceCitation,
  WindHailPoint,
} from "../types.js";
import { roundCents } from "../tableOps.js";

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
  fixedDeductibleAddon: number;
  surcharges: {
    fairPlanRate: number;
    vffRate: number;
  };
  estimatedUnchangedOptionalCharges: {
    medPayOver1k: Record<string, number>;
    optionIdHomeProtectorPctOfBasic: number;
    earthquakeRatePer1kCovA: number;
    slabAt400k: number;
    moldAt400k: number;
    waterBackupAt400k: number;
    technologyFlat: number;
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
    itvUnder80: [number, number, number][];
    personalLiabilityFactors: Record<string, number>;
    aopDeductibleCurve: Record<string, [number, number][]>;
    whDeductibleCurve: Record<string, [number, number][]>;
  };
}

const WH_CURVE_DEDUCTIBLES = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];
const ALLOWED_AOP_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];
const ALLOWED_WH_DEDUCTIBLES = ["1%", "2%", "3%", "5%", "$5,000", "$10,000"];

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

function parseDeductible(ded: string, coverageA: number): { dollars: number; ratio: number; isFixed: boolean } {
  const trimmed = ded.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1)) / 100;
    const dollars = Math.max(1000, Math.round(pct * coverageA));
    return { dollars, ratio: coverageA > 0 ? dollars / coverageA : pct, isFixed: false };
  }
  const dollars = Math.max(500, Number(trimmed.replace(/[^0-9.]/g, "")) || 1000);
  return { dollars, ratio: coverageA > 0 ? dollars / coverageA : 0.01, isFixed: true };
}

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
  const construction = data.tables.constructionFactors[data.defaultConstruction] ?? data.tables.constructionFactors["Frame"];

  function computeRawPerils(input: CanonicalHomeInput, scale = 1.0): {
    perils: Record<string, number>;
    sec12Total: number;
    endorsements: Record<string, number>;
    endorsementsTotal: number;
    fairPlan: number;
    vff: number;
    total: number;
    itvPct: number;
  } {
    const rebuildCost = input.rebuildCost ?? input.coverageA;
    const itvRatio = rebuildCost > 0 ? input.coverageA / rebuildCost : 1.0;
    const itvPct = Math.round(itvRatio * 100);
    const ratedCovA = itvRatio < 0.80 ? Math.round(rebuildCost * 0.80) : input.coverageA;

    const ratingYear = input.ratingYear ?? 2026;
    const homeAgeKey = getSfHomeAgeKey(input.yearBuilt, ratingYear);
    const roofAgeKey = getSfRoofAgeKey(input.roofAge);
    const claimKey = input.discounts.claimsFree ? "0" : "1";

    const aopParsed = parseDeductible(input.aopDed, input.coverageA);
    const whParsed = parseDeductible(input.whDed, input.coverageA);

    let itvAdj = 0;
    if (itvRatio < 0.80) {
      for (const [lo, hi, adj] of data.tables.itvUnder80) {
        if (itvRatio >= lo && itvRatio < hi) {
          itvAdj = adj;
          break;
        }
      }
    }

    const covBAdj = data.tables.covBAdjustments[String(input.covCPct)] ?? 0;

    const perils: Record<string, number> = {};
    for (const peril of data.perils) {
      const base = data.baseRates[peril] ?? 0;
      const lrf = data.defaultLrf[peril] ?? 1.0;
      const constF = construction[peril] ?? 1.0;
      const amtF = interpolateCurve(data.tables.riskAmountFactors[peril] ?? [], ratedCovA);

      let prem = base * lrf * constF * amtF * scale;

      // Sequential Basic Premium Adjustments (public TX rate tables p. 80)
      // 1. Claim Record Rating (p. 80)
      const clmAdj = data.tables.claimRecord[claimKey]?.[peril] ?? 0;
      prem = prem * (1 + clmAdj);

      // 2. Home/Auto Discount (p. 84)
      if (input.discounts.autoHomeBasic) {
        prem = prem * (1 + (data.tables.homeAutoDiscount[peril] ?? 0));
      }

      // 3. Loyal Customer Discount (p. 85-86, 60-71 mo tier when loyalty60Mo checked)
      if (input.discounts.loyalty60Mo) {
        prem = prem * (1 + (data.tables.loyalCustomer["60-71"]?.[peril] ?? 0));
      }

      // 4. Utilities Rating Plan / Home Age (p. 90-91)
      const ageAdj = data.tables.homeAgeAdjustments[homeAgeKey]?.[peril] ?? 0;
      prem = prem * (1 + ageAdj);

      // 5. Impact-Resistant Roof (p. 93-95, Exhibit 5: Wind & Hail only)
      if ((peril === "Wind" || peril === "Hail") && (input.impactClass === 3 || input.impactClass === 4)) {
        const roofEntry = data.tables.impactRoof[String(input.impactClass)]?.[roofAgeKey];
        if (roofEntry) {
          prem = prem * (1 + roofEntry[peril]);
        }
      }

      // 6. Insurance to Replacement Cost (< 80% ITV, p. 106)
      if (itvAdj !== 0) {
        prem = prem * (1 + itvAdj);
      }

      // 7. Personal Property / Coverage B % (p. 132)
      if (covBAdj !== 0) {
        prem = prem * (1 + covBAdj);
      }

      // 8. Personal Liability Optional Limits (public TX rate tables p. 37; unchanged in public TX rate tables)
      if (peril === "SectionII") {
        const liabF = data.tables.personalLiabilityFactors[String(input.liability)] ?? 1.0;
        prem = prem * liabF;
      }

      // 9. Deductibles (AOP: public TX rate tables p. 138-139; Wind/Hail/Hurricane: public TX rate tables pp. 38-39)
      if (aopSet.has(peril)) {
        let dedF = interpolateCurve(data.tables.aopDeductibleCurve[peril] ?? [], aopParsed.ratio);
        if (aopParsed.isFixed && peril !== "SectionII") {
          dedF += data.fixedDeductibleAddon;
        }
        prem = prem * dedF;
      } else if (whSet.has(peril)) {
        const dedF = interpolateCurve(data.tables.whDeductibleCurve[peril] ?? [], whParsed.ratio);
        prem = prem * dedF;
      }

      perils[peril] = roundCents(prem);
    }

    const sec12Total = roundCents(Object.values(perils).reduce((a, b) => a + b, 0));

    // Optional Coverages (unchanged manual pages not reprinted in public TX rate tables — clearly flagged in assumedVariables)
    const opt = data.estimatedUnchangedOptionalCharges;
    const endorsements: Record<string, number> = {};

    const medCharge = opt.medPayOver1k[String(input.medPay ?? 5000)] ?? 0;
    if (medCharge > 0) {
      endorsements["MedPay Over $1k (est.)"] = roundCents(medCharge * scale);
    }

    if (input.endorsements.homeProtector) {
      endorsements["Option ID / Increased Dwelling (est.)"] = roundCents(
        sec12Total * opt.optionIdHomeProtectorPctOfBasic
      );
    }
    if (input.endorsements.earthquake) {
      endorsements["Earthquake (est.)"] = roundCents((input.coverageA / 1000) * opt.earthquakeRatePer1kCovA * scale);
    }
    if (input.endorsements.slab) {
      endorsements["Foundation / Slab (est.)"] = roundCents(opt.slabAt400k * (input.coverageA / 400000) * scale);
    }
    if (input.endorsements.mold) {
      endorsements["Fungus / Mold (est.)"] = roundCents(opt.moldAt400k * (input.coverageA / 400000) * scale);
    }
    if (input.endorsements.waterDamage) {
      endorsements["Back-Up of Sewer or Drain (est.)"] = roundCents(
        opt.waterBackupAt400k * (input.coverageA / 400000) * scale
      );
    }
    if (input.endorsements.technology) {
      endorsements["Cyber / Technology (est.)"] = roundCents(opt.technologyFlat * scale);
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
      "Location Rating Factor (LRF = 1.000 statewide neutral; actual LRF varies by 0.01° lat/lon grid in public TX rate tables)",
      "Customer Rating Index (CRI) / credit score tier (proprietary under TX Ins. Code § 2251.107)",
      "Construction assumed Masonry Veneer (brick veneer); standard architectural composition roof",
    ];
    const notes: string[] = [
      "Estimate based on public rate data and sample premiums. Estimate only, not a quote.",
    ];

    if (input.whDed.startsWith("$")) {
      assumedVariables.push(
        "Fixed-dollar Wind/Hail deductible interpolated on State Farm's listed 1%-5% Wind/Hail/Hurricane curves (public TX rate tables pp. 38-39)"
      );
    }
    if ((input.medPay ?? 5000) > 1000) {
      assumedVariables.push(
        "Higher Medical Payments above $1,000 baseline (unchanged manual page; estimated flat charge)"
      );
    }
    if (
      input.endorsements.homeProtector ||
      input.endorsements.earthquake ||
      input.endorsements.slab ||
      input.endorsements.mold ||
      input.endorsements.waterDamage ||
      input.endorsements.technology
    ) {
      assumedVariables.push(
        "Selected optional endorsements not revised in public TX rate tables (estimated pending companion base-manual model)"
      );
    }

    if (calibration && calibration.mode === "declarations") {
      const baseUncal = computeRawPerils(calibration.baselineInput, 1.0);
      const scale = baseUncal.total > 0 ? calibration.currentAnnualPremium / baseUncal.total : 1.0;
      const calc = computeRawPerils(input, scale);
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
          "Territory LRF and CRI credit tier absorbed into declarations calibration scalar",
          ...(input.whDed.startsWith("$")
            ? ["Fixed-dollar Wind/Hail deductible interpolated on listed 1%-5% Wind/Hail curves (public TX rate tables)"]
            : []),
        ],
        notes,
        sources: data.sources,
      };
    }

    const calc = computeRawPerils(input, 1.0);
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
        availableNotAlwaysOnline: (ded === "$5,000" || ded === "$10,000") && input.coverageA <= 500000,
      };
    });
  }

  return {
    id: data.carrierId,
    name: data.carrierName,
    state: data.state,
    form: data.form,
    helpInsureNames: ["STATE FARM LLOYDS"],
    allowedAopDeductibles: ALLOWED_AOP_DEDUCTIBLES,
    allowedWhDeductibles: ALLOWED_WH_DEDUCTIBLES,
    availableNotAlwaysOnlineWh: [],
    estimate,
    windHailSensitivity,
  };
}
