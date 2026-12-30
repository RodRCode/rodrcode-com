import type { CalibrationInput, CanonicalHomeInput, CarrierEstimate, CarrierPlugin } from "./types.js";

export class CarrierRegistry {
  private readonly plugins = new Map<string, CarrierPlugin>();

  register(plugin: CarrierPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  get(id: string): CarrierPlugin | undefined {
    return this.plugins.get(id);
  }

  list(): CarrierPlugin[] {
    return Array.from(this.plugins.values());
  }

  estimateAll(input: CanonicalHomeInput, calibrationByCarrier?: Record<string, CalibrationInput>): CarrierEstimate[] {
    return this.list().map((p) => p.estimate(input, calibrationByCarrier?.[p.id]));
  }
}
