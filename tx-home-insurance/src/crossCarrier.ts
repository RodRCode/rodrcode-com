import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierEstimate,
  CarrierPlugin,
  ConfidenceLevel,
  CreditProfile,
  EstimateSourceType,
  SourceCitation,
  HelpInsureDataset,
  HelpInsurePolicy,
} from "./types.js";
import type { CarrierRegistry } from "./registry.js";
import { roundCents } from "./tableOps.js";
import {
  applyCreditMultiplier,
  creditMultiplierFor,
} from "./creditAdjust.js";

const DEFAULT_ANCHOR_INSURER = "LIBERTY MUTUAL PERSONAL INSURANCE COMPANY";

export interface CrossCarrierRow {
  rank: number;
  insurer: string;
  policyForm: string;
  carrierId: string | null;
  sourceType: EstimateSourceType;
  confidence: ConfidenceLevel;
  confidenceReason: string;
  annualEstimate: number;
  range: {
    low: number;
    typical: number;
    high: number;
  };
  deltaVsAnchor: number;
  pctVsAnchor: number;
  relativityToAnchor: number;
  sampleGoodCredit: number;
  sampleAvgCredit: number;
  amBest: string | null;
  complaintIndex: number | null;
  eligibilityNote: string | null;
  isMilitaryOnly: boolean;
  sources: SourceCitation[];
}

export interface CrossCarrierOptions {
  calibrationByCarrier?: Record<string, CalibrationInput>;
  anchorCarrierId?: string;
  creditProfile?: CreditProfile;
  includeMilitaryOnly?: boolean;
}

export interface CrossCarrierResult {
  anchorCarrierId: string;
  anchorCarrierName: string;
  anchorEstimate: CarrierEstimate;
  creditProfile: CreditProfile;
  sampleEffectiveDate: string;
  sampleProfileLabel: string;
  rows: CrossCarrierRow[];
}

export function getEligibilityInfo(insurer: string, plugin?: CarrierPlugin): {
  note: string | null;
  isMilitaryOnly: boolean;
} {
  const upper = insurer.toUpperCase();
  if (
    upper.includes("USAA") ||
    upper.includes("UNITED SERVICES AUTOMOBILE") ||
    upper.includes("GARRISON PROPERTY")
  ) {
    return {
      note: plugin?.eligibilityNote ?? "Eligibility requirements apply",
      isMilitaryOnly: true,
    };
  }
  if (upper.includes("TEXAS FARM BUREAU")) {
    return { note: "Texas Farm Bureau membership required", isMilitaryOnly: false };
  }
  if (upper.includes("PRIVILEGE UNDERWRITERS") || upper.includes("CHUBB LLOYDS")) {
    return { note: "High-value homes (eligibility varies)", isMilitaryOnly: false };
  }
  return { note: plugin?.eligibilityNote ?? null, isMilitaryOnly: false };
}

export function findAnchorSamplePolicy(
  helpInsure: HelpInsureDataset,
  anchorPlugin: CarrierPlugin
): HelpInsurePolicy {
  const names = (anchorPlugin.helpInsureNames ?? [DEFAULT_ANCHOR_INSURER]).map((n) =>
    n.toUpperCase()
  );
  const exact = helpInsure.policies.find((p) => names.includes(p.insurer.toUpperCase()));
  if (exact) return exact;
  const fallback = helpInsure.policies.find((p) =>
    p.insurer.toUpperCase().includes("LIBERTY MUTUAL")
  );
  if (!fallback) {
    throw new Error("Could not find anchor policy in HelpInsure dataset");
  }
  return fallback;
}

export function estimateAcrossCarriers(
  input: CanonicalHomeInput,
  registry: CarrierRegistry,
  helpInsure: HelpInsureDataset,
  options: CrossCarrierOptions = {}
): CrossCarrierResult {
  const creditProfile: CreditProfile = options.creditProfile ?? "good";
  const includeMilitaryOnly = options.includeMilitaryOnly ?? true;
  const plugins = registry.list();
  if (plugins.length === 0) {
    throw new Error("CarrierRegistry must contain at least one CarrierPlugin");
  }

  const anchorPlugin =
    (options.anchorCarrierId ? registry.get(options.anchorCarrierId) : undefined) ?? plugins[0];
  const anchorCalibration = options.calibrationByCarrier?.[anchorPlugin.id];
  const rawAnchorEstimate = anchorPlugin.estimate(input, anchorCalibration);
  // Approximate credit adjustment for full-data models (skipped when calibrated).
  const anchorCreditMult = creditMultiplierFor(anchorPlugin, helpInsure, plugins, creditProfile);
  const anchorEstimate = applyCreditMultiplier(rawAnchorEstimate, anchorCreditMult);
  const anchorSample = findAnchorSamplePolicy(helpInsure, anchorPlugin);

  // Map HelpInsure insurer names (uppercase) -> registered CarrierPlugin
  const pluginByInsurer = new Map<string, CarrierPlugin>();
  for (const p of plugins) {
    for (const hiName of p.helpInsureNames ?? []) {
      pluginByInsurer.set(hiName.toUpperCase(), p);
    }
  }

  const anchorSampleGood = anchorSample.goodCreditRate;
  const anchorSampleAvg = anchorSample.avgCreditRate;

  const rawRows: Omit<CrossCarrierRow, "rank">[] = [];

  for (const policy of helpInsure.policies) {
    const matchedPlugin = pluginByInsurer.get(policy.insurer.toUpperCase());
    const elig = getEligibilityInfo(policy.insurer, matchedPlugin);
    if (!includeMilitaryOnly && elig.isMilitaryOnly) continue;

    if (matchedPlugin) {
      const pluginInput = matchedPlugin.isEstimated ? { ...input, creditProfile } : input;
      const rawEst =
        matchedPlugin.id === anchorPlugin.id && !matchedPlugin.isEstimated
          ? rawAnchorEstimate
          : matchedPlugin.estimate(pluginInput, options.calibrationByCarrier?.[matchedPlugin.id]);
      const est = applyCreditMultiplier(
        rawEst,
        creditMultiplierFor(matchedPlugin, helpInsure, plugins, creditProfile)
      );

      const isCalibrated = est.mode !== "uncalibrated_range";
      const isEst = Boolean(matchedPlugin.isEstimated);
      const sourceType: EstimateSourceType = isEst ? "estimated-model" : "detailed-model";
      const confidence: ConfidenceLevel = isEst
        ? isCalibrated
          ? "Medium"
          : "Low"
        : isCalibrated
          ? "High"
          : "Medium";
      const confidenceReason = isEst
        ? isCalibrated
          ? "Estimated carrier model calibrated to your declarations"
          : "Estimated carrier model calibrated to state sample rates using available tables and representative Texas rating curves"
        : isCalibrated
          ? "Carrier model engine calibrated to your declarations"
          : "Carrier model engine (uncalibrated range; territory & credit tier assumed)";

      const range = est.range ?? {
        low: roundCents(est.total * 0.98),
        typical: est.total,
        high: roundCents(est.total * 1.02),
      };

      const deltaVsAnchor = roundCents(est.total - anchorEstimate.total);
      const pctVsAnchor =
        anchorEstimate.total > 0 ? roundCents((deltaVsAnchor / anchorEstimate.total) * 100) : 0;

      rawRows.push({
        insurer: policy.insurer,
        policyForm: matchedPlugin.form,
        carrierId: matchedPlugin.id,
        sourceType,
        confidence,
        confidenceReason,
        annualEstimate: est.total,
        range,
        deltaVsAnchor,
        pctVsAnchor,
        relativityToAnchor:
          anchorEstimate.total > 0 ? Number((est.total / anchorEstimate.total).toFixed(4)) : 1,
        sampleGoodCredit: policy.goodCreditRate,
        sampleAvgCredit: policy.avgCreditRate,
        amBest: policy.amBest,
        complaintIndex: policy.complaintIndex,
        eligibilityNote: elig.note,
        isMilitaryOnly: elig.isMilitaryOnly,
        sources: est.sources,
      });
    } else {
      const relGood = policy.goodCreditRate / anchorSampleGood;
      const relAvg = policy.avgCreditRate / anchorSampleAvg;
      const rel = creditProfile === "average" ? relAvg : relGood;
      const relMin = Math.min(relGood, relAvg);
      const relMax = Math.max(relGood, relAvg);

      // Sample-based rows scale from the unadjusted anchor, as before, so their
      // existing credit handling is unchanged.
      const annualEstimate = roundCents(rawAnchorEstimate.total * rel);
      const isCalibrated = rawAnchorEstimate.mode !== "uncalibrated_range";

      const range = isCalibrated
        ? {
            low: roundCents(rawAnchorEstimate.total * Math.min(relMin, rel * 0.88)),
            typical: annualEstimate,
            high: roundCents(rawAnchorEstimate.total * Math.max(relMax, rel * 1.12)),
          }
        : {
            low: roundCents(
              (rawAnchorEstimate.range?.low ?? rawAnchorEstimate.total * 0.72) *
                Math.min(relMin, rel * 0.9)
            ),
            typical: annualEstimate,
            high: roundCents(
              (rawAnchorEstimate.range?.high ?? rawAnchorEstimate.total * 1.38) *
                Math.max(relMax, rel * 1.1)
            ),
          };

      const deltaVsAnchor = roundCents(annualEstimate - anchorEstimate.total);
      const pctVsAnchor =
        anchorEstimate.total > 0 ? roundCents((deltaVsAnchor / anchorEstimate.total) * 100) : 0;

      const confidenceReason = isCalibrated
        ? "TDI HelpInsure sample-rate relativity scaled from your calibrated anchor; actual carrier curves vary"
        : "TDI HelpInsure sample-rate relativity on an uncalibrated $350k-profile anchor";

      rawRows.push({
        insurer: policy.insurer,
        policyForm: policy.policyForm,
        carrierId: null,
        sourceType: "sample-based",
        confidence: "Low",
        confidenceReason,
        annualEstimate,
        range,
        deltaVsAnchor,
        pctVsAnchor,
        relativityToAnchor: Number(rel.toFixed(4)),
        sampleGoodCredit: policy.goodCreditRate,
        sampleAvgCredit: policy.avgCreditRate,
        amBest: policy.amBest,
        complaintIndex: policy.complaintIndex,
        eligibilityNote: elig.note,
        isMilitaryOnly: elig.isMilitaryOnly,
        sources: [],
      });
    }
  }

  rawRows.sort((a, b) => a.annualEstimate - b.annualEstimate || a.insurer.localeCompare(b.insurer));

  const rows: CrossCarrierRow[] = rawRows.map((row, idx) => ({
    rank: idx + 1,
    ...row,
  }));

  return {
    anchorCarrierId: anchorPlugin.id,
    anchorCarrierName: anchorPlugin.name,
    anchorEstimate,
    creditProfile,
    sampleEffectiveDate: helpInsure.rateEffectiveDate,
    sampleProfileLabel: `${helpInsure.profile.county}, ${helpInsure.profile.construction}, $${helpInsure.profile.replacementCost.toLocaleString("en-US")} replacement cost`,
    rows,
  };
}
