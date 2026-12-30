import type { CalibrationInput, CanonicalHomeInput, ConfidenceLevel, CovCPct, CreditProfile, EndorsementSelection, EstimateSourceType, HelpInsureDataset, LiabilityLimit } from "./types.js";
import type { CarrierRegistry } from "./registry.js";
export interface BestDealConstraints {
    /** Null coverage limits and empty deductible limits mean no constraint. */
    minCoverageA: number | null;
    minCovCPct: CovCPct | null;
    minLiability: LiabilityLimit | null;
    maxAopDed: string;
    maxWhDed: string;
    requiredEndorsements: Partial<EndorsementSelection>;
    includeMilitaryOnly?: boolean;
    allowCallOnlyDeductibles?: boolean;
    creditProfile?: CreditProfile;
    topN?: number;
}
export interface BestDealOption {
    rank: number;
    insurer: string;
    policyForm: string;
    carrierId: string | null;
    sourceType: EstimateSourceType;
    confidence: ConfidenceLevel;
    confidenceReason: string;
    estimatedAnnual: number;
    range: {
        low: number;
        typical: number;
        high: number;
    };
    savingsVsCurrent: number;
    savingsPct: number;
    recommendedInput: CanonicalHomeInput;
    tradeoffs: string[];
    eligibilityNote: string | null;
    isMilitaryOnly: boolean;
    callOnlyDeductible: boolean;
    amBest: string | null;
    complaintIndex: number | null;
}
export interface BestDealResult {
    currentEstimate: number;
    anchorCarrierName: string;
    candidatesEvaluated: number;
    options: BestDealOption[];
    bestDetailedModel: BestDealOption | null;
}
export declare function deductibleToDollars(ded: string, coverageA: number): number;
export declare function findBestDeals(currentInput: CanonicalHomeInput, constraints: BestDealConstraints, registry: CarrierRegistry, helpInsure: HelpInsureDataset, options?: {
    calibrationByCarrier?: Record<string, CalibrationInput>;
    anchorCarrierId?: string;
    /** Home details to search with when the Best Deal search is not synced. */
    searchBaseInput?: CanonicalHomeInput;
}): BestDealResult;
