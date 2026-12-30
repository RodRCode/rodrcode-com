import type {
  CarrierEstimate,
  CarrierPlugin,
  CreditProfile,
  HelpInsureDataset,
  WindHailPoint,
} from "./types.js";
import { roundCents } from "./tableOps.js";

/**
 * Approximate credit adjustment for carrier models built from full rate data.
 *
 * Those models price a single assumed credit tier, so their estimates do not
 * move when the credit level changes. This applies an approximate credit
 * adjustment based on public sample rates: each carrier's Average-credit sample
 * premium divided by its Good-credit sample premium. The default tier (Good)
 * keeps a multiplier of 1, so default-profile prices are unchanged.
 *
 * Estimates calibrated to a user's current premium already absorb that
 * household's credit tier, so they are never adjusted. Estimated (best-guess)
 * carrier models already apply their own credit factors and are left alone.
 */

const REAL_MODEL_IDS = new Set([
  "model-01",
  "model-02",
  "model-03",
  "model-04",
  "model-05",
  "model-06",
  "model-07",
  "model-08",
  "model-09",
]);

export function isCreditAdjustableModel(plugin: CarrierPlugin): boolean {
  return !plugin.isEstimated && REAL_MODEL_IDS.has(plugin.id);
}

function sampleRatio(plugin: CarrierPlugin, helpInsure: HelpInsureDataset): number | null {
  const names = (plugin.helpInsureNames ?? []).map((n) => n.toUpperCase());
  const ratios: number[] = [];
  for (const p of helpInsure.policies) {
    if (!names.includes(p.insurer.toUpperCase())) continue;
    if (!(p.goodCreditRate > 0) || !(p.avgCreditRate > 0)) continue;
    ratios.push(p.avgCreditRate / p.goodCreditRate);
  }
  if (ratios.length === 0) return null;
  return ratios.reduce((a, b) => a + b, 0) / ratios.length;
}

/**
 * Average-credit multiplier for a full-data carrier model: its own sample-rate
 * ratio, or the average ratio of the other full-data models when it has no
 * usable tier samples.
 */
export function averageCreditMultiplier(
  plugin: CarrierPlugin,
  helpInsure: HelpInsureDataset,
  allPlugins: readonly CarrierPlugin[]
): number {
  const own = sampleRatio(plugin, helpInsure);
  if (own !== null) return own;
  const others: number[] = [];
  for (const p of allPlugins) {
    if (p.id === plugin.id || !isCreditAdjustableModel(p)) continue;
    const r = sampleRatio(p, helpInsure);
    if (r !== null) others.push(r);
  }
  if (others.length === 0) return 1;
  return others.reduce((a, b) => a + b, 0) / others.length;
}

/** Multiplier for the chosen credit level (1 at the default Good tier). */
export function creditMultiplierFor(
  plugin: CarrierPlugin,
  helpInsure: HelpInsureDataset,
  allPlugins: readonly CarrierPlugin[],
  creditProfile: CreditProfile | undefined
): number {
  if (!isCreditAdjustableModel(plugin)) return 1;
  if (creditProfile !== "average") return 1;
  return averageCreditMultiplier(plugin, helpInsure, allPlugins);
}

function scaleRecord(rec: Record<string, number>, m: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) out[k] = roundCents(v * m);
  return out;
}

/**
 * Scale an uncalibrated estimate by a credit multiplier. Calibrated estimates
 * are returned unchanged.
 */
export function applyCreditMultiplier(est: CarrierEstimate, m: number): CarrierEstimate {
  if (m === 1 || est.mode !== "uncalibrated_range") return est;
  return {
    ...est,
    perils: scaleRecord(est.perils, m),
    sec12ExFee: roundCents(est.sec12ExFee * m),
    expenseFee: roundCents(est.expenseFee * m),
    sec12Total: roundCents(est.sec12Total * m),
    endorsements: scaleRecord(est.endorsements, m),
    endorsementsTotal: roundCents(est.endorsementsTotal * m),
    surcharges: {
      fairPlan: roundCents(est.surcharges.fairPlan * m),
      vff: roundCents(est.surcharges.vff * m),
      total: roundCents(est.surcharges.total * m),
    },
    total: roundCents(est.total * m),
    range: est.range
      ? {
          low: roundCents(est.range.low * m),
          typical: roundCents(est.range.typical * m),
          high: roundCents(est.range.high * m),
        }
      : est.range,
  };
}

/** Scale wind/hail sensitivity points by a credit multiplier. */
export function applyCreditMultiplierToCurve(
  points: WindHailPoint[],
  m: number,
  currentTotal: number
): WindHailPoint[] {
  if (m === 1) return points;
  return points.map((p) => {
    const total = roundCents(p.total * m);
    return { ...p, total, deltaVsCurrent: roundCents(total - currentTotal) };
  });
}

/**
 * Convenience for the selected-carrier estimate: returns the multiplier to
 * apply (1 when the model is estimated, calibrated, or at the default tier).
 */
export function selectedEstimateCreditMultiplier(
  plugin: CarrierPlugin,
  est: CarrierEstimate,
  helpInsure: HelpInsureDataset,
  allPlugins: readonly CarrierPlugin[],
  creditProfile: CreditProfile | undefined
): number {
  if (est.mode !== "uncalibrated_range") return 1;
  return creditMultiplierFor(plugin, helpInsure, allPlugins, creditProfile);
}
