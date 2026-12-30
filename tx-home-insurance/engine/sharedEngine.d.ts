import type { CalibrationInput, CanonicalHomeInput, CarrierEstimate, CarrierPlugin, LocationResolution, SourceCitation } from "./types.js";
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
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    sources: SourceCitation[];
    assumedVariables: string[];
    notes: string[];
    computeRaw(input: CanonicalHomeInput, ctx: KernelContext): RawKernelOutput;
    computePerilVector?(input: CanonicalHomeInput, calibration: Extract<CalibrationInput, {
        mode: "peril_vector";
    }>): CarrierEstimate;
}
export declare function createSharedCarrierPlugin(cfg: SharedCarrierConfig): CarrierPlugin;
