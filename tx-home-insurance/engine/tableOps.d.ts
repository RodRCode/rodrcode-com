export declare function roundCents(value: number): number;
export declare function interpolateDeductible(dedTable: Record<string, Record<string, [number, number][]>>, peril: string, covA: number, ded: string): number;
export declare function getItvFactor(itvTable: Record<string, number>, covA: number, rebuildCost: number): {
    itvPct: number;
    factor: number;
};
export declare function getHomeAgeKey(yearBuilt: number, ratingYear?: number): string;
export declare function getRoofAgeKey(roofAge: number | "30+"): string;
