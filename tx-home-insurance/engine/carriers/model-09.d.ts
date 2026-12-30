import type { CarrierPlugin, SourceCitation } from "../types.js";
type Vec = number[];
export interface Model09Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    sources: SourceCitation[];
    perils: string[];
    baseRates: Vec;
    defaults: {
        zip: string;
        uwGroup: number;
    };
    claimsZero: Record<string, Vec>;
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    tables: {
        zip: Record<string, Vec>;
        aoi: [number, Vec][];
        aopDeductible: Record<string, Record<string, Vec>>;
        whDeductible: Record<string, Record<string, Vec>>;
        dwellingAge: Record<string, Vec>;
        roofAge: Record<string, Vec>;
        roofType: Record<string, Vec>;
        uwGroup: Record<string, Vec>;
        liability: Record<string, Vec>;
        fixedExpense: Record<string, number>;
    };
}
export declare function createModel09Plugin(data: Model09Data): CarrierPlugin;
export {};
