import type {
  CarrierEstimate,
  CarrierPlugin,
  CreditProfile,
  HelpInsureDataset,
  WindHailPoint,
} from "./types.js";
import { roundCents } from "./tableOps.js";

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

/** Default average-vs-good credit ratios derived from Texas sample rates. */
const DEFAULT_CREDIT_RATIOS: Record<string, number> = {
  "model-01": 1.158,
  "model-02": 1.133,
  "model-03": 1.079,
  "model-04": 1.163,
  "model-05": 1.159,
  "model-06": 1.155,
  "model-07": 1.157,
  "model-08": 1.150,
  "model-09": 1.031,
};

const customCreditRatios: Record<string, number> = { ...DEFAULT_CREDIT_RATIOS };

export function setCreditRatiosFromSample(
  helpInsure: HelpInsureDataset,
  plugins: readonly CarrierPlugin[]
): void {
  for (const p of plugins) {
    if (!isCreditAdjustableModel(p)) continue;
    const r = sampleRatio(p, helpInsure);
    if (r !== null && r > 0.5 && r < 3.0) {
      customCreditRatios[p.id] = r;
    }
  }
}

export function getCreditMultiplier(carrierId: string, creditProfile: CreditProfile | undefined): number {
  if (creditProfile !== "average") return 1.0;
  return Object.hasOwn(customCreditRatios, carrierId) ? customCreditRatios[carrierId] : 1.12;
}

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
