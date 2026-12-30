export type CovCPct = 25 | 35 | 50 | 75 | 100;
export type LiabilityLimit = 300000 | 500000 | 1000000;
export type MedPayLimit = 1000 | 5000 | 10000;
export type ImpactClass = 0 | 1 | 2 | 3 | 4;
export type FormGroup = "HO-3" | "HO-3-eq" | "HO-5" | "HV-3" | "HO-A" | "HO-B" | "HO-C";
export type FormFilterMode = "same" | "ho3-equivalent" | "all";
export type LocationBasis = "zip-table" | "county-sample" | "regional-estimate";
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
    county?: string;
    zip?: string;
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
export interface TxCountyEntry {
    z: string;
    m: number;
    c?: Record<string, number>;
}
export interface TxCountyDataset {
    baselineCounty: string;
    countyCount: number;
    counties: Record<string, TxCountyEntry>;
    zipToCounty: Record<string, string>;
}
export interface LocationResolution {
    county: string;
    zip: string;
    basis: LocationBasis;
    factor: number;
    note: string;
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
    formGroup?: FormGroup;
    confidence?: ConfidenceLevel;
    extrapolated?: boolean;
    location?: LocationResolution;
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
    readonly formGroup?: FormGroup;
    readonly locationBasis?: LocationBasis;
    readonly helpInsureNames?: readonly string[];
    readonly eligibilityNote?: string;
    readonly allowedAopDeductibles?: readonly string[];
    readonly allowedWhDeductibles?: readonly string[];
    readonly availableNotAlwaysOnlineWh?: readonly string[];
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
export interface CrossCarrierRow {
    rank: number;
    insurer: string;
    carrierId: string | null;
    policyForm: string;
    formGroup: FormGroup;
    sourceType: EstimateSourceType;
    confidence: ConfidenceLevel;
    confidenceReason: string;
    locationBasis: LocationBasis;
    extrapolated: boolean;
    estimatedAnnual: number;
    range: {
        low: number;
        typical: number;
        high: number;
    };
    deltaVsSelected: number | null;
    pctVsSelected: number | null;
    amBest: string | null;
    complaintIndex: number | null;
    sampleRateAt350k: number | null;
    eligibilityNote: string | null;
    isSelected: boolean;
    isMilitaryOnly: boolean;
}
export interface CrossCarrierComparison {
    anchorCarrierId: string;
    anchorCarrierName: string;
    anchorEstimate: number;
    anchorFormGroup: FormGroup;
    formFilter: FormFilterMode;
    creditProfile: CreditProfile;
    county: string;
    zip: string;
    isCalibrated: boolean;
    rows: CrossCarrierRow[];
    detailedRows: CrossCarrierRow[];
    estimatedRows: CrossCarrierRow[];
    excludedByFormCount: number;
}
export interface BestDealConstraints {
    minCoverageA?: number;
    maxAopDedDollars?: number;
    maxWhDedDollars?: number;
    minLiability?: LiabilityLimit;
    minCovCPct?: CovCPct;
    requiredEndorsements?: Partial<EndorsementSelection>;
    includeMilitaryOnly?: boolean;
    includeCallOnlyDeductibles?: boolean;
    includeEstimated?: boolean;
    formFilter?: FormFilterMode;
    creditProfile?: CreditProfile;
    topN?: number;
}
export interface BestDealOption {
    rank: number;
    insurer: string;
    carrierId: string | null;
    policyForm: string;
    formGroup: FormGroup;
    sourceType: EstimateSourceType;
    confidence: ConfidenceLevel;
    confidenceReason: string;
    locationBasis: LocationBasis;
    estimatedAnnual: number;
    range: {
        low: number;
        typical: number;
        high: number;
    };
    savingsVsCurrent: number | null;
    savingsPct: number | null;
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
    county: string;
    formFilter: FormFilterMode;
    coverageFloorApplied: number;
    candidatesEvaluated: number;
    options: BestDealOption[];
    detailedOptions: BestDealOption[];
    estimatedOptions: BestDealOption[];
    bestDetailedModel: BestDealOption | null;
}
