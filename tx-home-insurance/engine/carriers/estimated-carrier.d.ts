import type { CarrierPlugin, SourceCitation } from "../types.js";
export interface EstimatedCarrierData {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    helpInsureNames: string[];
    eligibilityNote?: string;
    isEstimated: true;
    modelBasis: string;
    sampleRates: {
        goodCredit350k: number;
        avgCredit350k: number;
        effectiveDate: string;
    };
    creditFactors: {
        good: number;
        average: number;
    };
    perilShares: Record<string, number>;
    baseAnnual: number;
    expenseFee: number;
    surcharges: {
        fairPlanRate: number;
        vffRate: number;
    };
    tables: {
        aoi: Record<string, number>;
        aopDedPct: Record<string, number>;
        whDedPct: Record<string, number>;
        roofAge: Record<string, number>;
        homeAge: Record<string, number>;
        impactClass: Record<string, number>;
        covCPct: Record<string, number>;
        otherStructuresPct: Record<string, number>;
        lossOfUsePct: Record<string, number>;
        liabilityAdd: Record<string, number>;
        medPayAdd: Record<string, number>;
        discounts: {
            claimsFree: number;
            oneClaimSurcharge: number;
            loyalty60Mo: number;
            autoHomeBasic: number;
            multiProductBank: number;
            multiProductVpp: number;
            connectedHome: number;
        };
        endorsements: {
            homeProtectorPct: number;
            earthquakePer1kCovA: number;
            slabPct: number;
            moldFlat: number;
            technologyFlat: number;
            waterDamagePct: number;
        };
    };
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    assumedVariables: string[];
    notes: string[];
    sources: SourceCitation[];
}
export declare function createEstimatedCarrierPlugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel10Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel11Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel12Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel13Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel14Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel15Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel16Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel17Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel18Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel19Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel20Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel21Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel22Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel23Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel24Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel25Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel26Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel27Plugin(data: EstimatedCarrierData): CarrierPlugin;
export declare function createModel28Plugin(data: EstimatedCarrierData): CarrierPlugin;
