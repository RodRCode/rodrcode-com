import type { CarrierEstimate, CarrierPlugin, CreditProfile, HelpInsureDataset, WindHailPoint } from "./types.js";
export declare function isCreditAdjustableModel(plugin: CarrierPlugin): boolean;
/**
 * Average-credit multiplier for a full-data carrier model: its own sample-rate
 * ratio, or the average ratio of the other full-data models when it has no
 * usable tier samples.
 */
export declare function averageCreditMultiplier(plugin: CarrierPlugin, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[]): number;
/** Multiplier for the chosen credit level (1 at the default Good tier). */
export declare function creditMultiplierFor(plugin: CarrierPlugin, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[], creditProfile: CreditProfile | undefined): number;
/**
 * Scale an uncalibrated estimate by a credit multiplier. Calibrated estimates
 * are returned unchanged.
 */
export declare function applyCreditMultiplier(est: CarrierEstimate, m: number): CarrierEstimate;
/** Scale wind/hail sensitivity points by a credit multiplier. */
export declare function applyCreditMultiplierToCurve(points: WindHailPoint[], m: number, currentTotal: number): WindHailPoint[];
/**
 * Convenience for the selected-carrier estimate: returns the multiplier to
 * apply (1 when the model is estimated, calibrated, or at the default tier).
 */
export declare function selectedEstimateCreditMultiplier(plugin: CarrierPlugin, est: CarrierEstimate, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[], creditProfile: CreditProfile | undefined): number;
