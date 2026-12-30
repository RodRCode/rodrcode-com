import type { CarrierPlugin, SourceCitation } from "../types.js";
export interface Model03Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    algorithm: string;
    effectiveDates: Record<string, string>;
    sources: SourceCitation[];
    perils: string[];
    baseRates: number[];
    rateAdjustment2025: number[];
    flatExpense2025: number;
    inlandHurricaneFactor: number;
    defaultConstruction: string;
    surcharges: {
        fairPlanRate: number;
        vffRate: number;
    };
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    tables: {
        covA: Record<string, number[]>;
        covC: Record<string, number[]>;
        liability: Record<string, number>;
        construction: Record<string, number[]>;
        homeAge: Record<string, number[]>;
        roofAge: Record<string, number[]>;
        impactRoofHailWindFactor: Record<string, number>;
        estimatedAopDeductibleCurve: [number, number][];
        estimatedWhDeductibleCurve: [number, number][];
        estimatedDiscounts: {
            autoHomeMultiPolicy: number;
            claimsFree: number;
            oneClaimSurcharge: number;
            connectedHome: number;
            loyalty: number;
        };
        estimatedEndorsements: {
            homeProtectorPct: number;
            earthquakeRatePer1k: number;
            slabAt400k: number;
            moldAt400k: number;
            technologyFlat: number;
        };
    };
}
export declare function createModel03Plugin(data: Model03Data): CarrierPlugin;
