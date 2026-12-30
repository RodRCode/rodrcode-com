export type CovCPct = 25 | 35 | 50 | 75 | 100;
export type LiabilityLimit = 300000 | 500000 | 1000000;
export type MedPayLimit = 1000 | 5000 | 10000;
export type ImpactClass = 0 | 1 | 2 | 3 | 4;
export interface EndorsementSelection {
    homeProtector: boolean;
    earthquake: boolean;
    slab: boolean;
    mold: boolean;
    technology: boolean;
    waterDamage: boolean;
}
export interface DiscountSelection {
    claimsFree: boolean;
    loyalty60Mo: boolean;
    multiProductBank: boolean;
    autoHomeBasic: boolean;
    multiProductVpp: boolean;
    connectedHome: boolean;
}
export interface CanonicalHomeInput {
    coverageA: number;
    rebuildCost?: number;
    otherStructuresPct?: number;
    covCPct: CovCPct;
    lossOfUsePct?: number;
    liability: LiabilityLimit;
    medPay?: MedPayLimit;
    aopDed: string;
    whDed: string;
    yearBuilt: number;
    ratingYear?: number;
    roofAge: number | "30+";
    impactClass: ImpactClass;
    endorsements: EndorsementSelection;
    discounts: DiscountSelection;
    creditProfile?: CreditProfile;
}
export interface DeclarationsCalibration {
    mode: "declarations";
    currentAnnualPremium: number;
    baselineInput: CanonicalHomeInput;
}
export interface PerilVectorCalibration {
    mode: "peril_vector";
    baselineInput: CanonicalHomeInput;
    baselinePerils: Record<string, number>;
    baselineEndorsements: Record<string, number>;
    baselineTotal?: number;
    vffRate?: number;
}
export type CalibrationInput = DeclarationsCalibration | PerilVectorCalibration;
export interface SourceCitation {
    id: string;
    description: string;
    effectiveDate: string;
}
export interface WindHailPoint {
    deductible: string;
    total: number;
    deltaVsCurrent: number;
    availableNotAlwaysOnline: boolean;
}
export interface CarrierEstimate {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    mode: "uncalibrated_range" | "calibrated_declarations" | "calibrated_peril_vector";
    inputs: CanonicalHomeInput & {
        itvPct: number;
    };
    perils: Record<string, number>;
    sec12ExFee: number;
    expenseFee: number;
    sec12Total: number;
    endorsements: Record<string, number>;
    endorsementsTotal: number;
    surcharges: {
        fairPlan: number;
        vff: number;
        total: number;
    };
    total: number;
    range?: {
        low: number;
        typical: number;
        high: number;
    };
    calibrationFactor?: number;
    deltaVsBaseline?: number;
    pctVsBaseline?: number;
    assumedVariables: string[];
    notes: string[];
    sources: SourceCitation[];
}
export interface CarrierPlugin {
    readonly id: string;
    readonly name: string;
    readonly state: string;
    readonly form: string;
    /** Exact HelpInsure insurer names this model plugin replaces in cross-carrier views. */
    readonly helpInsureNames?: readonly string[];
    /** Optional eligibility note (e.g., military/veteran families only). */
    readonly eligibilityNote?: string;
    /** Supported deductible labels for constraint search. */
    readonly allowedAopDeductibles?: readonly string[];
    readonly allowedWhDeductibles?: readonly string[];
    readonly availableNotAlwaysOnlineWh?: readonly string[];
    /** True for best-guess approximation engines calibrated to state sample rates. */
    readonly isEstimated?: boolean;
    estimate(input: CanonicalHomeInput, calibration?: CalibrationInput): CarrierEstimate;
    windHailSensitivity(input: CanonicalHomeInput, calibration?: CalibrationInput): WindHailPoint[];
}
export type EstimateSourceType = "detailed-model" | "estimated-model" | "sample-based";
export type ConfidenceLevel = "High" | "Medium" | "Low";
export type CreditProfile = "good" | "average";
export interface HelpInsurePolicy {
    insurer: string;
    mga: string | null;
    policyForm: string;
    amBest: string | null;
    complaintIndex: number | null;
    goodCreditRate: number;
    avgCreditRate: number;
    effectiveDate: string;
}
export interface HelpInsureDataset {
    source: string;
    sourceUrl: string;
    retrievedDate: string;
    rateEffectiveDate: string;
    profile: {
        county: string;
        occupancy: string;
        construction: string;
        houseAge: string;
        replacementCost: number;
        claimsHistory: string;
        windIncluded: boolean;
    };
    disclaimer: string;
    policies: HelpInsurePolicy[];
}
