import type { CarrierPlugin, SourceCitation } from "../types.js";
export interface Model01Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    algorithm: string;
    effectiveDates: Record<string, string>;
    sources: SourceCitation[];
    perils: string[];
    referenceTerritory: {
        label: string;
        baseRate2026: number;
        baseRate2024: number;
        dentonMin2026: number;
        dentonMax2026: number;
        texasP10_2026: number;
        texasMedian2026: number;
        texasP90_2026: number;
        perilTerritoryPct: number[];
    };
    defaultConstruction: string;
    companyFactors: Record<string, number[]>;
    defaultCompany: string;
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
        aoi: Record<string, number[]>;
        homeAge: Record<string, number[]>;
        roofAge: Record<string, number[]>;
        construction: Record<string, number[]>;
        roofCovering: Record<string, number[]>;
        itv: Record<string, number[]>;
        claimsFree: Record<string, number[]>;
        multiPolicyAuto: Record<string, number[]>;
        connectedHome: Record<string, number[]>;
        homeProtectorPlus: Record<string, number[]>;
        waterSeepage: Record<string, number[]>;
        personalLiability: Record<string, number>;
        medPayCharge: Record<string, number>;
        covCPctRatePer1k: number;
        endorsementCharges: {
            earthquakeRatePer1kMasonry: number;
            earthquakeRatePer1kFrame: number;
            foundationWater25k: number;
            mold25kDenton: number;
            homeComputer: number;
        };
        generalDeductible: Record<string, Record<string, number[]>>;
        windHailDeductible: Record<string, Record<string, number[]>>;
    };
}
export declare function createModel01Plugin(data: Model01Data): CarrierPlugin;
