import type { CarrierPlugin, SourceCitation } from "../types.js";
export interface Model02Data {
    carrierId: string;
    carrierName: string;
    state: string;
    form: string;
    algorithm: string;
    effectiveDates: Record<string, string>;
    sources: SourceCitation[];
    perils: string[];
    aopDeductiblePerils: string[];
    windHailPerils: string[];
    defaultConstruction: string;
    defaultLrf: Record<string, number>;
    baseRates: Record<string, number>;
    fixedDeductibleAddon: number;
    surcharges: {
        fairPlanRate: number;
        vffRate: number;
    };
    estimatedUnchangedOptionalCharges: {
        medPayOver1k: Record<string, number>;
        optionIdHomeProtectorPctOfBasic: number;
        earthquakeRatePer1kCovA: number;
        slabAt400k: number;
        moldAt400k: number;
        waterBackupAt400k: number;
        technologyFlat: number;
    };
    uncalibratedRangeMultipliers: {
        low: number;
        typical: number;
        high: number;
    };
    tables: {
        constructionFactors: Record<string, Record<string, number>>;
        riskAmountFactors: Record<string, [number, number][]>;
        claimRecord: Record<string, Record<string, number>>;
        homeAutoDiscount: Record<string, number>;
        loyalCustomer: Record<string, Record<string, number>>;
        homeAgeAdjustments: Record<string, Record<string, number>>;
        impactRoof: Record<string, Record<string, {
            Wind: number;
            Hail: number;
        }>>;
        covBAdjustments: Record<string, number>;
        itvUnder80: [number, number, number][];
        personalLiabilityFactors: Record<string, number>;
        aopDeductibleCurve: Record<string, [number, number][]>;
        whDeductibleCurve: Record<string, [number, number][]>;
    };
}
export declare function createModel02Plugin(data: Model02Data): CarrierPlugin;
