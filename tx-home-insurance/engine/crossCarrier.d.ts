import type { CalibrationInput, CanonicalHomeInput, CarrierEstimate, CarrierPlugin, ConfidenceLevel, CreditProfile, EstimateSourceType, SourceCitation, HelpInsureDataset, HelpInsurePolicy } from "./types.js";
import type { CarrierRegistry } from "./registry.js";
export interface CrossCarrierRow {
    rank: number;
    insurer: string;
    policyForm: string;
    carrierId: string | null;
    sourceType: EstimateSourceType;
    confidence: ConfidenceLevel;
    confidenceReason: string;
    annualEstimate: number;
    range: {
        low: number;
        typical: number;
        high: number;
    };
    deltaVsAnchor: number;
    pctVsAnchor: number;
    relativityToAnchor: number;
    sampleGoodCredit: number;
    sampleAvgCredit: number;
    amBest: string | null;
    complaintIndex: number | null;
    eligibilityNote: string | null;
    isMilitaryOnly: boolean;
    sources: SourceCitation[];
}
export interface CrossCarrierOptions {
    calibrationByCarrier?: Record<string, CalibrationInput>;
    anchorCarrierId?: string;
    creditProfile?: CreditProfile;
    includeMilitaryOnly?: boolean;
}
export interface CrossCarrierResult {
    anchorCarrierId: string;
    anchorCarrierName: string;
    anchorEstimate: CarrierEstimate;
    creditProfile: CreditProfile;
    sampleEffectiveDate: string;
    sampleProfileLabel: string;
    rows: CrossCarrierRow[];
}
export declare function getEligibilityInfo(insurer: string, plugin?: CarrierPlugin): {
    note: string | null;
    isMilitaryOnly: boolean;
};
export declare function findAnchorSamplePolicy(helpInsure: HelpInsureDataset, anchorPlugin: CarrierPlugin): HelpInsurePolicy;
export declare function estimateAcrossCarriers(input: CanonicalHomeInput, registry: CarrierRegistry, helpInsure: HelpInsureDataset, options?: CrossCarrierOptions): CrossCarrierResult;
