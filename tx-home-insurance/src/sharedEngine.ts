import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  ConfidenceLevel,
  FormGroup,
  LocationResolution,
  SourceCitation,
  WindHailPoint,
} from "./types.js";
import { classifyForm } from "./forms.js";
import { resolveLocationForCarrier } from "./location.js";
import { roundCents } from "./tableOps.js";
import { getCreditMultiplier } from "./creditAdjust.js";

export interface RawKernelOutput {
  perils: Record<string, number>;
  expenseFee: number;
  endorsements: Record<string, number>;
  surcharges: {
    fairPlan: number;
    vff: number;
  };
  itvPct: number;
  extrapolated?: boolean;
  extraAssumed?: string[];
  extraNotes?: string[];
}

export interface KernelContext {
  location: LocationResolution;
}

export interface SharedCarrierConfig {
  id: string;
  name: string;
  state: string;
  form: string;
  helpInsureNames?: readonly string[];
  eligibilityNote?: string;
  allowedAopDeductibles?: readonly string[];
  allowedWhDeductibles?: readonly string[];
  availableNotAlwaysOnlineWh?: readonly string[];
  whCurveDeductibles?: readonly string[];
  isEstimated?: boolean;
  hasZipTable?: boolean;
  /** True if the kernel already handles input.creditProfile natively. */
  nativeCredit?: boolean;
  /**
   * Optional Denton baseline territory alignment factor for models whose raw
   * baseRates are Texas statewide averages (e.g., coastal-weighted Hurricane)
   * without an inland territory table. Never applied during peril_vector calibration.
   */
  dentonAlignmentFactor?: number;
  uncalibratedRangeMultipliers: { low: number; typical: number; high: number };
  sources: SourceCitation[];
  assumedVariables: string[];
  notes: string[];
  computeRaw(input: CanonicalHomeInput, ctx: KernelContext): RawKernelOutput;
  computePerilVector?(
    input: CanonicalHomeInput,
    calibration: Extract<CalibrationInput, { mode: "peril_vector" }>
  ): CarrierEstimate;
}

const DEFAULT_WH_CURVE = ["1%", "$5,000", "2%", "$10,000", "3%", "5%"];

function scaleRecord(rec: Record<string, number>, factor: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) {
    out[k] = roundCents(v * factor);
  }
  return out;
}

function sumValues(rec: Record<string, number>): number {
  let s = 0;
  for (const v of Object.values(rec)) s += v;
  return roundCents(s);
}

function assembleTotals(raw: RawKernelOutput, factor: number, exactTarget?: number) {
  const perils = scaleRecord(raw.perils, factor);
  const sec12ExFee = sumValues(perils);
  const expenseFee = roundCents(raw.expenseFee * factor);
  const sec12Total = roundCents(sec12ExFee + expenseFee);
  const endorsements = scaleRecord(raw.endorsements, factor);
  const endorsementsTotal = sumValues(endorsements);
  const fairPlan = roundCents(raw.surcharges.fairPlan * factor);
  const vff = roundCents(raw.surcharges.vff * factor);
  let surchargesTotal = roundCents(fairPlan + vff);
  let total = roundCents(sec12Total + endorsementsTotal + surchargesTotal);

  // If calibrating at exact baseline and rounding shifted the sum by <= $0.10, absorb into expenseFee or largest peril
  if (exactTarget !== undefined && Math.abs(total - exactTarget) > 0 && Math.abs(total - exactTarget) <= 0.15) {
    const diff = roundCents(exactTarget - total);
    const largestKey = Object.keys(perils).sort((a, b) => (perils[b] ?? 0) - (perils[a] ?? 0))[0];
    if (largestKey) {
      perils[largestKey] = roundCents(perils[largestKey] + diff);
    }
    const newSec12Ex = sumValues(perils);
    const newSec12 = roundCents(newSec12Ex + expenseFee);
    total = roundCents(newSec12 + endorsementsTotal + surchargesTotal);
    return {
      perils,
      sec12ExFee: newSec12Ex,
      expenseFee,
      sec12Total: newSec12,
      endorsements,
      endorsementsTotal,
      surcharges: { fairPlan, vff, total: surchargesTotal },
      total,
    };
  }

  return {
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

function sameInputShape(a: CanonicalHomeInput, b: CanonicalHomeInput): boolean {
  return (
    a.coverageA === b.coverageA &&
    (a.rebuildCost ?? a.coverageA) === (b.rebuildCost ?? b.coverageA) &&
    a.covCPct === b.covCPct &&
    a.liability === b.liability &&
    a.aopDed === b.aopDed &&
    a.whDed === b.whDed &&
    a.yearBuilt === b.yearBuilt &&
    String(a.roofAge) === String(b.roofAge) &&
    a.impactClass === b.impactClass &&
    (a.county ?? "Denton") === (b.county ?? "Denton") &&
    (a.zip ?? "") === (b.zip ?? "") &&
    (a.creditProfile ?? "good") === (b.creditProfile ?? "good") &&
    JSON.stringify(a.endorsements) === JSON.stringify(b.endorsements) &&
    JSON.stringify(a.discounts) === JSON.stringify(b.discounts)
  );
}

export function createSharedCarrierPlugin(cfg: SharedCarrierConfig): CarrierPlugin {
  const formGroup: FormGroup = classifyForm(cfg.form);
  const locationBasis = cfg.hasZipTable ? "zip-table" : "county-sample";
  const whCurve = cfg.whCurveDeductibles ?? DEFAULT_WH_CURVE;
  const callOnlySet = new Set(cfg.availableNotAlwaysOnlineWh ?? []);

  function evalUncalibratedFactor(input: CanonicalHomeInput, loc: LocationResolution): number {
    const dentonAlign = cfg.dentonAlignmentFactor ?? 1.0;
    const locFactor = cfg.hasZipTable ? 1.0 : loc.factor;
    const creditFactor = cfg.nativeCredit ? 1.0 : getCreditMultiplier(cfg.id, input.creditProfile);
    return dentonAlign * locFactor * creditFactor;
  }

  function estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate {
    const loc = resolveLocationForCarrier(input, cfg.id, Boolean(cfg.hasZipTable));

    if (calibration && calibration.mode === "peril_vector" && cfg.computePerilVector) {
      const res = cfg.computePerilVector(input, calibration);
      return {
        ...res,
        formGroup,
        location: loc,
        confidence: res.extrapolated ? "Low" : "High",
      };
    }

    const raw = cfg.computeRaw(input, { location: loc });
    const extrapolated = Boolean(raw.extrapolated);

    if (calibration && calibration.mode === "declarations") {
      const baseLoc = resolveLocationForCarrier(calibration.baselineInput, cfg.id, Boolean(cfg.hasZipTable));
      const baseRaw = cfg.computeRaw(calibration.baselineInput, { location: baseLoc });
      const baseUncalFactor = evalUncalibratedFactor(calibration.baselineInput, baseLoc);
      const baseTotals = assembleTotals(baseRaw, baseUncalFactor);
      const targetPrem = roundCents(calibration.currentAnnualPremium);

      // The entered premium already reflects the customer's credit, so changing credit must not alter a calibrated estimate.
      const calibratedInput: CanonicalHomeInput = { ...input, creditProfile: calibration.baselineInput.creditProfile };
      const calibratedRaw = cfg.computeRaw(calibratedInput, { location: loc });
      const curUncalFactor = evalUncalibratedFactor(calibratedInput, loc);
      const calScale = baseTotals.total > 0 ? targetPrem / baseTotals.total : 1.0;
      const effectiveFactor = curUncalFactor * calScale;
      const isAtBaseline = sameInputShape(calibratedInput, calibration.baselineInput);
      const totals = assembleTotals(calibratedRaw, effectiveFactor, isAtBaseline ? targetPrem : undefined);

      const deltaVsBaseline = roundCents(totals.total - targetPrem);
      const pctVsBaseline = targetPrem > 0 ? roundCents((deltaVsBaseline / targetPrem) * 100) : 0;

      const notes = [...cfg.notes, ...(raw.extraNotes ?? [])];
      if (extrapolated) {
        notes.push("Coverage amount exceeds published table breakpoints; upper values are linearly extrapolated (lower confidence).");
      }

      const confidence: ConfidenceLevel = cfg.isEstimated || extrapolated ? "Low" : "High";

      return {
        carrierId: cfg.id,
        carrierName: cfg.name,
        state: cfg.state,
        form: cfg.form,
        formGroup,
        confidence,
        extrapolated,
        location: loc,
        mode: "calibrated_declarations",
        inputs: { ...input, county: loc.county, zip: loc.zip, itvPct: raw.itvPct },
        ...totals,
        calibrationFactor: Number(calScale.toFixed(6)),
        deltaVsBaseline,
        pctVsBaseline,
        assumedVariables: [
          "Current premium calibrated at baseline; credit tier, underwriting tier, and local territory absorbed into calibration factor",
          ...(raw.extraAssumed ?? []),
        ],
        notes,
        sources: cfg.sources,
      };
    }

    // Uncalibrated mode
    const factor = evalUncalibratedFactor(input, loc);
    const totals = assembleTotals(raw, factor);
    const m = cfg.uncalibratedRangeMultipliers;
    const rangeSpreadLow = extrapolated ? Math.min(m.low, 0.72) : m.low;
    const rangeSpreadHigh = extrapolated ? Math.max(m.high, 1.32) : m.high;

    const assumedVariables = [
      loc.note,
      ...cfg.assumedVariables,
      ...(raw.extraAssumed ?? []),
    ];
    if (!cfg.nativeCredit && (input.creditProfile ?? "good") === "average") {
      assumedVariables.push("Credit tier adjustment approximated from state sample rates");
    }

    const notes = [...cfg.notes, ...(raw.extraNotes ?? [])];
    if (extrapolated) {
      notes.push("Coverage amount exceeds published table breakpoints; upper values are linearly extrapolated (lower confidence).");
    }

    const confidence: ConfidenceLevel = cfg.isEstimated || extrapolated ? "Low" : "Medium";

    return {
      carrierId: cfg.id,
      carrierName: cfg.name,
      state: cfg.state,
      form: cfg.form,
      formGroup,
      confidence,
      extrapolated,
      location: loc,
      mode: "uncalibrated_range",
      inputs: { ...input, county: loc.county, zip: loc.zip, itvPct: raw.itvPct },
      ...totals,
      range: {
        low: roundCents(totals.total * rangeSpreadLow),
        typical: roundCents(totals.total * m.typical),
        high: roundCents(totals.total * rangeSpreadHigh),
      },
      assumedVariables,
      notes,
      sources: cfg.sources,
    };
  }

  function windHailSensitivity(input: CanonicalHomeInput, calibration?: CalibrationInput): WindHailPoint[] {
    const current = estimate(input, calibration).total;
    return whCurve.map((ded) => {
      const est = estimate({ ...input, whDed: ded }, calibration);
      return {
        deductible: ded,
        total: est.total,
        deltaVsCurrent: roundCents(est.total - current),
        availableNotAlwaysOnline: callOnlySet.has(ded),
      };
    });
  }

  return {
    id: cfg.id,
    name: cfg.name,
    state: cfg.state,
    form: cfg.form,
    formGroup,
    locationBasis,
    helpInsureNames: cfg.helpInsureNames,
    eligibilityNote: cfg.eligibilityNote,
    allowedAopDeductibles: cfg.allowedAopDeductibles,
    allowedWhDeductibles: cfg.allowedWhDeductibles,
    availableNotAlwaysOnlineWh: cfg.availableNotAlwaysOnlineWh,
    isEstimated: cfg.isEstimated,
    estimate,
    windHailSensitivity,
  };
}
