import type { LocationResolution, TxCountyDataset } from "./types.js";
export declare function setCountyDataset(data: TxCountyDataset | null): void;
export declare function getCountyDataset(): TxCountyDataset | null;
export declare function resolveCountyFromZip(zip: string | undefined, data?: TxCountyDataset | null): string | null;
export declare function resolveLocationForCarrier(input: {
    county?: string;
    zip?: string;
}, carrierId: string, hasZipTable: boolean, data?: TxCountyDataset | null): LocationResolution;
