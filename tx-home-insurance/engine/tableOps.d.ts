export declare function roundCents(value: number): number;
export interface InterpOptions {
    extrapolateUpper?: boolean;
    minValue?: number;
}
export interface InterpResult<T> {
    value: T;
    extrapolated: boolean;
}
export declare function lookupNumericBracket(table: Record<string, number>, target: number): number;
export declare function interpolateNumber(table: Record<string, number>, target: number, opts?: InterpOptions): InterpResult<number>;
export declare function interpolateVector(table: Record<string, number[]>, target: number, opts?: InterpOptions): InterpResult<number[]>;
export declare function interpolateVectorPairs(pairs: [number, number[]][], target: number, opts?: InterpOptions): InterpResult<number[]>;
export declare function interpolateCurve(curve: [number, number][], target: number, opts?: InterpOptions): InterpResult<number>;
export declare function parseDeductibleRatio(ded: string, coverageA: number): {
    dollars: number;
    ratio: number;
    isFixed: boolean;
};
export declare function lookupExactOrNearest(table: Record<string, number>, key: string): number;
export declare function lookupRoofAgeKey(roofAge: number | "30+"): string;
export declare function lookupHomeAgeKey(yearBuilt: number, ratingYear: number, table: Record<string, number>): string;
export declare function computeItvKey(coverageA: number, rebuildCost?: number): string;
