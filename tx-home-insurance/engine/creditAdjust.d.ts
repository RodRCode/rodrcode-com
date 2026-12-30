import type { CarrierEstimate, CarrierPlugin, CreditProfile, HelpInsureDataset, WindHailPoint } from "./types.js";
export declare function setCreditRatiosFromSample(helpInsure: HelpInsureDataset, plugins: readonly CarrierPlugin[]): void;
export declare function getCreditMultiplier(carrierId: string, creditProfile: CreditProfile | undefined): number;
export declare function isCreditAdjustableModel(plugin: CarrierPlugin): boolean;
export declare function averageCreditMultiplier(plugin: CarrierPlugin, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[]): number;
export declare function creditMultiplierFor(plugin: CarrierPlugin, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[], creditProfile: CreditProfile | undefined): number;
export declare function applyCreditMultiplier(est: CarrierEstimate, m: number): CarrierEstimate;
export declare function applyCreditMultiplierToCurve(points: WindHailPoint[], m: number, currentTotal: number): WindHailPoint[];
export declare function selectedEstimateCreditMultiplier(plugin: CarrierPlugin, est: CarrierEstimate, helpInsure: HelpInsureDataset, allPlugins: readonly CarrierPlugin[], creditProfile: CreditProfile | undefined): number;
