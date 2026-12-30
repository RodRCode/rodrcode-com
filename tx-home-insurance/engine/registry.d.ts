import type { CalibrationInput, CanonicalHomeInput, CarrierEstimate, CarrierPlugin } from "./types.js";
export declare class CarrierRegistry {
    private readonly plugins;
    register(plugin: CarrierPlugin): void;
    get(id: string): CarrierPlugin | undefined;
    list(): CarrierPlugin[];
    estimateAll(input: CanonicalHomeInput, calibrationByCarrier?: Record<string, CalibrationInput>): CarrierEstimate[];
}
