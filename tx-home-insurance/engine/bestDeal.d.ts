import type { BestDealConstraints, BestDealResult, CalibrationInput, CanonicalHomeInput, CarrierPlugin, HelpInsureDataset } from "./types.js";
export declare function deductibleToDollars(ded: string, covA: number): number;
export declare function findBestDeals(params: {
    currentInput: CanonicalHomeInput;
    anchorPlugin: CarrierPlugin;
    allPlugins: readonly CarrierPlugin[];
    helpInsure: HelpInsureDataset;
    calibration?: CalibrationInput;
    constraints?: BestDealConstraints;
}): BestDealResult;
