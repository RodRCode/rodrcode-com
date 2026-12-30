import type { CarrierPlugin, SourceCitation } from "../types.js";
type Vec = number[];
export interface Model08Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    algorithm: string;
    effectiveDates: Record<string, string>;
    sources: SourceCitation[];
    components: string[];
    baseRates: Vec;
    rateAdjustment: Vec;
    defaults: {
        territory: string;
        zip: string;
        townClass: string;
        construction: string;
        vehicles: string;
        policyGroupGood: number;
        policyGroupAverage: number;
    };
    claimFree: Vec;
    fixedExpense: Vec;
    surcharges: {
        fairPlanRate: number;
        fairPlanMin: number;
        volunteerFire: number;
    };
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    tables: {
        territory: Record<string, Vec>;
        zip: Record<string, {
            territory: string;
            ded6: string;
            ded7: string;
            ded11: string;
        }>;
        aoi: Record<string, Record<string, Vec>>;
        protection: Record<string, Vec>;
        deductible: Record<string, Record<string, Record<string, Vec>>>;
        dwellingAge: Record<string, Vec>;
        policyGroup: Record<string, Record<string, Vec>>;
        personalProperty: Record<string, Vec>;
        otherStructures: Record<string, Vec>;
        livingExpense: Record<string, Vec>;
        roofType: Record<string, Vec>;
        rrp: Record<string, Record<string, number>>;
        reinsurance: Record<string, Record<string, number>>;
        liability: Record<string, number>;
        guestMedical: Record<string, number>;
    };
}
export declare function createModel08Plugin(data: Model08Data): CarrierPlugin;
export {};
