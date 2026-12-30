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
        good: number;
        average: number;
    };
    creditFactors: {
        good: number;
        average: number;
    };
    perilShares: {
        windHail: number;
        fireLightning: number;
        waterWeather: number;
        theftOther: number;
        liability: number;
    };
    baseAnnual: number;
    expenseFee: number;
    surcharges: {
        fairPlanRate: number;
        vff: number;
    };
    tables: {
        /** Coverage A ($) -> factor, normalized to 1.0 at $350,000 */
        aoi: Record<string, number>;
        /** Effective AOP deductible (% of Cov A) -> factor on non-WH property perils, normalized to 1.0 at 1.0% */
        aopDedPct: Record<string, number>;
        /** Effective Wind/Hail deductible (% of Cov A) -> factor on Wind & Hail peril, normalized to 1.0 at 1.0% */
        whDedPct: Record<string, number>;
        /** Roof age (years) -> factor on Wind & Hail + Water/Weather, normalized to 1.0 at 15 yrs */
        roofAge: Record<string, number>;
        /** Home age (years) -> factor on property perils, normalized to 1.0 at 20 yrs */
        homeAge: Record<string, number>;
        /** Impact resistance class (0-4) -> factor on Wind & Hail peril, normalized to 1.0 at 0 */
        impactClass: Record<string, number>;
        /** Coverage C (% of Cov A) -> factor on property perils, normalized to 1.0 at 50% */
        covCPct: Record<string, number>;
        /** Other Structures (% of Cov A) -> factor on property perils, normalized to 1.0 at 10% */
        otherStructuresPct: Record<string, number>;
        /** Loss of Use (% of Cov A) -> factor on property perils, normalized to 1.0 at 20% */
        lossOfUsePct: Record<string, number>;
        /** Additive liability dollars above $300k baseline */
        liabilityAdd: Record<string, number>;
        /** Additive MedPay dollars above $1,000 baseline */
        medPayAdd: Record<string, number>;
        discounts: {
            /** Multiplier when claimsFree is true vs false (baseline assumes claimsFree=true -> 1.0; false -> 1/claimsFree) */
            claimsFree: number;
            loyalty60Mo: number;
            multiProductBank: number;
            autoHomeBasic: number;
            multiProductVpp: number;
            connectedHome: number;
        };
        endorsements: {
            homeProtectorPct: number;
            waterDamagePct: number;
            slabPct: number;
            moldFlat: number;
            technologyFlat: number;
            earthquakePer1kCovA: number;
        };
    };
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    allowedAopDeductibles?: string[];
    allowedWhDeductibles?: string[];
    assumedVariables: string[];
    notes: string[];
    sources: SourceCitation[];
}
export declare function createEstimatedCarrierPlugin(data: EstimatedCarrierData): CarrierPlugin;
export declare const createModel10Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel11Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel12Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel13Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel14Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel15Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel16Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel17Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel18Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel19Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel20Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel21Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel22Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel23Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel24Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel25Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel26Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel27Plugin: typeof createEstimatedCarrierPlugin;
export declare const createModel28Plugin: typeof createEstimatedCarrierPlugin;
