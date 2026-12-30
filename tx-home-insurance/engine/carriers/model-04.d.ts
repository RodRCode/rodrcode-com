import type { CarrierPlugin, SourceCitation } from "../types.js";
export interface Model04Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    algorithm: string;
    effectiveDates: Record<string, string>;
    sources: SourceCitation[];
    perils: string[];
    windHailPerils: string[];
    aopPerils: string[];
    connectedHomePerils: string[];
    baseRates: Record<string, number>;
    expenseFee: number;
    endorsementDefaults: {
        technologyBase: number;
        slabBaseAt400k: number;
        moldBaseAt400k: number;
        waterDamageBaseAt400k: number;
    };
    discounts: {
        claimsFree: number;
        loyalty60Mo: number;
        multiProductBank: number;
        autoHomeBasic: number;
        multiProductVpp: number;
        connectedHome: number;
    };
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
        amtInsDeductible: Record<string, Record<string, [number, number][]>>;
        roofFactorsCs: Record<string, Record<string, Record<string, number>>>;
        homeAgeFactors: Record<string, Record<string, number>>;
        covCFactors: Record<string, Record<string, number>>;
        homeProtectorFactors: Record<string, number>;
        itvFactors: Record<string, number>;
        liabilityLimitFactors: Record<string, number>;
    };
}
export declare function createModel04Plugin(data: Model04Data): CarrierPlugin;
