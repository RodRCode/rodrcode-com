import type { CalibrationInput, CanonicalHomeInput, CarrierPlugin, CreditProfile, CrossCarrierComparison, FormFilterMode, HelpInsureDataset } from "./types.js";
export declare function compareAcrossCarriers(params: {
    input: CanonicalHomeInput;
    anchorPlugin: CarrierPlugin;
    allPlugins: readonly CarrierPlugin[];
    helpInsure: HelpInsureDataset;
    calibration?: CalibrationInput;
    creditProfile?: CreditProfile;
    formFilter?: FormFilterMode;
}): CrossCarrierComparison;
export declare const estimateAcrossCarriers: typeof compareAcrossCarriers;
