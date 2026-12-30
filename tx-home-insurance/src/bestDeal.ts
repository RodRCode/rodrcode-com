import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierPlugin,
  ConfidenceLevel,
  CovCPct,
  CreditProfile,
  EndorsementSelection,
  EstimateSourceType,
  HelpInsureDataset,
  LiabilityLimit,
} from "./types.js";
import type { CarrierRegistry } from "./registry.js";
import { findAnchorSamplePolicy, getEligibilityInfo } from "./crossCarrier.js";
import { roundCents } from "./tableOps.js";
import { applyCreditMultiplier, creditMultiplierFor } from "./creditAdjust.js";

const DEFAULT_AOP_DEDUCTIBLES = ["$1,000", "$2,000", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const DEFAULT_WH_DEDUCTIBLES = ["$2,000", "$5,000", "$10,000", "1%", "2%", "3%", "5%"];
const DEFAULT_CALL_ONLY_WH = new Set(["$10,000", "1%"]);

const ENDORSEMENT_LABELS: Record<keyof EndorsementSelection, string> = {
  homeProtector: "Home Protector",
  earthquake: "Earthquake",
  slab: "Foundation / Slab",
  mold: "Mold",
  technology: "Technology",
  waterDamage: "Water Damage",
};

export interface BestDealConstraints {
  /** Null coverage limits and empty deductible limits mean no constraint. */
  minCoverageA: number | null;
  minCovCPct: CovCPct | null;
  minLiability: LiabilityLimit | null;
  maxAopDed: string;
  maxWhDed: string;
  requiredEndorsements: Partial<EndorsementSelection>;
  includeMilitaryOnly?: boolean;
  allowCallOnlyDeductibles?: boolean;
  creditProfile?: CreditProfile;
  topN?: number;
}

export interface BestDealOption {
  rank: number;
  insurer: string;
  policyForm: string;
  carrierId: string | null;
  sourceType: EstimateSourceType;
  confidence: ConfidenceLevel;
  confidenceReason: string;
  estimatedAnnual: number;
  range: {
    low: number;
    typical: number;
    high: number;
  };
  savingsVsCurrent: number;
  savingsPct: number;
  recommendedInput: CanonicalHomeInput;
  tradeoffs: string[];
  eligibilityNote: string | null;
  isMilitaryOnly: boolean;
  callOnlyDeductible: boolean;
  amBest: string | null;
  complaintIndex: number | null;
}

export interface BestDealResult {
  currentEstimate: number;
  anchorCarrierName: string;
  candidatesEvaluated: number;
  options: BestDealOption[];
  bestDetailedModel: BestDealOption | null;
}

export function deductibleToDollars(ded: string, coverageA: number): number {
  const trimmed = ded.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1));
    return Math.round((pct / 100) * coverageA);
  }
  const num = Number(trimmed.replace(/[^0-9.]/g, ""));
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function fmtDollars(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function describeDed(ded: string, covA: number): string {
  return ded.endsWith("%") ? `${ded} (${fmtDollars(deductibleToDollars(ded, covA))})` : ded;
}

function buildTradeoffs(
  current: CanonicalHomeInput,
  candidate: CanonicalHomeInput,
  callOnlyWh: boolean,
  eligibilityNote: string | null,
  sourceType: EstimateSourceType
): string[] {
  const notes: string[] = [];

  if (candidate.coverageA !== current.coverageA) {
    const verb = candidate.coverageA < current.coverageA ? "Lowers" : "Raises";
    notes.push(`${verb} Coverage A from ${fmtDollars(current.coverageA)} to ${fmtDollars(candidate.coverageA)}`);
  }

  const curWh = deductibleToDollars(current.whDed, current.coverageA);
  const newWh = deductibleToDollars(candidate.whDed, candidate.coverageA);
  if (candidate.whDed !== current.whDed) {
    const verb = newWh > curWh ? "Raises" : "Lowers";
    notes.push(
      `${verb} Wind & Hail deductible from ${describeDed(current.whDed, current.coverageA)} to ${describeDed(candidate.whDed, candidate.coverageA)}`
    );
  }

  const curAop = deductibleToDollars(current.aopDed, current.coverageA);
  const newAop = deductibleToDollars(candidate.aopDed, candidate.coverageA);
  if (candidate.aopDed !== current.aopDed) {
    const verb = newAop > curAop ? "Raises" : "Lowers";
    notes.push(
      `${verb} AOP deductible from ${describeDed(current.aopDed, current.coverageA)} to ${describeDed(candidate.aopDed, candidate.coverageA)}`
    );
  }

  if (candidate.covCPct !== current.covCPct) {
    const verb = candidate.covCPct < current.covCPct ? "Lowers" : "Raises";
    notes.push(`${verb} Personal Property (Cov C) from ${current.covCPct}% to ${candidate.covCPct}%`);
  }

  if (candidate.liability !== current.liability) {
    const verb = candidate.liability < current.liability ? "Lowers" : "Raises";
    notes.push(`${verb} Liability from ${fmtDollars(current.liability)} to ${fmtDollars(candidate.liability)}`);
  }

  const keys = Object.keys(ENDORSEMENT_LABELS) as (keyof EndorsementSelection)[];
  for (const k of keys) {
    if (current.endorsements[k] && !candidate.endorsements[k]) {
      notes.push(`Drops ${ENDORSEMENT_LABELS[k]}`);
    } else if (!current.endorsements[k] && candidate.endorsements[k]) {
      notes.push(`Adds ${ENDORSEMENT_LABELS[k]} (required)`);
    }
  }

  if (callOnlyWh) {
    notes.push(`${candidate.whDed} W&H is listed but may require calling the insurer`);
  }
  if (eligibilityNote) {
    notes.push(eligibilityNote);
  }
  if (sourceType === "sample-based") {
    notes.push("Estimated via TDI HelpInsure sample relativity + listed deductible curves");
  }

  if (notes.length === 0) {
    notes.push("Matches your current coverage & deductibles");
  }
  return notes;
}

function searchPluginBest(
  plugin: CarrierPlugin,
  currentInput: CanonicalHomeInput,
  constraints: BestDealConstraints,
  calibration?: CalibrationInput
): {
  bestInput: CanonicalHomeInput;
  bestEst: ReturnType<CarrierPlugin["estimate"]>;
  evaluated: number;
  callOnlyWh: boolean;
} {
  const covA = constraints.minCoverageA == null ? 50000 : Math.max(50000, Math.round(constraints.minCoverageA));
  const maxAopDollars = constraints.maxAopDed === "" ? Infinity : deductibleToDollars(constraints.maxAopDed, covA);
  const maxWhDollars = constraints.maxWhDed === "" ? Infinity : deductibleToDollars(constraints.maxWhDed, covA);
  const allowCallOnly = constraints.allowCallOnlyDeductibles ?? true;
  const callOnlySet = new Set(plugin.availableNotAlwaysOnlineWh ?? Array.from(DEFAULT_CALL_ONLY_WH));

  const aopPool = (plugin.allowedAopDeductibles ?? DEFAULT_AOP_DEDUCTIBLES).filter(
    (d) => deductibleToDollars(d, covA) <= maxAopDollars
  );
  const whPool = (plugin.allowedWhDeductibles ?? DEFAULT_WH_DEDUCTIBLES).filter((d) => {
    if (!allowCallOnly && callOnlySet.has(d)) return false;
    return deductibleToDollars(d, covA) <= maxWhDollars;
  });

  // Fallback to exact constraint deductible if pool is empty (e.g., unusual custom combo)
  const validAops = aopPool.length > 0 ? aopPool : [constraints.maxAopDed];
  const validWhs = whPool.length > 0 ? whPool : [constraints.maxWhDed];

  const req = constraints.requiredEndorsements;
  const endorsements: EndorsementSelection = {
    homeProtector: Boolean(req.homeProtector),
    earthquake: Boolean(req.earthquake),
    slab: Boolean(req.slab),
    mold: Boolean(req.mold),
    technology: Boolean(req.technology),
    waterDamage: Boolean(req.waterDamage),
  };

  let bestInput: CanonicalHomeInput | null = null;
  let bestEst: ReturnType<CarrierPlugin["estimate"]> | null = null;
  let evaluated = 0;

  for (const aopDed of validAops) {
    for (const whDed of validWhs) {
      const candidate: CanonicalHomeInput = {
        ...currentInput,
        coverageA: covA,
        rebuildCost:
          currentInput.rebuildCost === currentInput.coverageA
            ? covA
            : (currentInput.rebuildCost ?? covA),
        covCPct: constraints.minCovCPct ?? 25,
        liability: constraints.minLiability ?? 300000,
        aopDed,
        whDed,
        endorsements,
        discounts: { ...currentInput.discounts },
      };
      const est = plugin.estimate(candidate, calibration);
      evaluated++;
      if (!bestEst || est.total < bestEst.total) {
        bestEst = est;
        bestInput = candidate;
      }
    }
  }

  if (!bestInput || !bestEst) {
    throw new Error(`No valid deductible combination found for ${plugin.id}`);
  }

  return {
    bestInput,
    bestEst,
    evaluated,
    callOnlyWh: callOnlySet.has(bestInput.whDed),
  };
}

export function findBestDeals(
  currentInput: CanonicalHomeInput,
  constraints: BestDealConstraints,
  registry: CarrierRegistry,
  helpInsure: HelpInsureDataset,
  options: {
    calibrationByCarrier?: Record<string, CalibrationInput>;
    anchorCarrierId?: string;
    /** Home details to search with when the Best Deal search is not synced. */
    searchBaseInput?: CanonicalHomeInput;
  } = {}
): BestDealResult {
  const creditProfile: CreditProfile = constraints.creditProfile ?? "good";
  const includeMilitaryOnly = constraints.includeMilitaryOnly ?? true;
  const topN = constraints.topN ?? 8;

  const plugins = registry.list();
  if (plugins.length === 0) {
    throw new Error("CarrierRegistry must contain at least one CarrierPlugin");
  }

  const anchorPlugin =
    (options.anchorCarrierId ? registry.get(options.anchorCarrierId) : undefined) ?? plugins[0];
  const anchorCalibration = options.calibrationByCarrier?.[anchorPlugin.id];
  const rawCurrentEst = anchorPlugin.estimate(currentInput, anchorCalibration);
  // Approximate credit adjustment for full-data models (skipped when calibrated).
  const currentEst = applyCreditMultiplier(
    rawCurrentEst,
    creditMultiplierFor(anchorPlugin, helpInsure, plugins, creditProfile)
  );
  const anchorSample = findAnchorSamplePolicy(helpInsure, anchorPlugin);

  const pluginByInsurer = new Map<string, CarrierPlugin>();
  for (const p of plugins) {
    for (const hiName of p.helpInsureNames ?? []) {
      pluginByInsurer.set(hiName.toUpperCase(), p);
    }
  }

  // Search anchor plugin once (also powers sample-based scaling)
  const baseInput = options.searchBaseInput ?? currentInput;
  const anchorInput = anchorPlugin.isEstimated ? { ...baseInput, creditProfile } : baseInput;
  const anchorSearch = searchPluginBest(anchorPlugin, anchorInput, constraints, anchorCalibration);
  let totalEvaluated = anchorSearch.evaluated;

  const pluginSearchCache = new Map<string, typeof anchorSearch>();
  pluginSearchCache.set(anchorPlugin.id, anchorSearch);

  const allOptions: Omit<BestDealOption, "rank">[] = [];

  for (const policy of helpInsure.policies) {
    const matchedPlugin = pluginByInsurer.get(policy.insurer.toUpperCase());
    const elig = getEligibilityInfo(policy.insurer, matchedPlugin);
    if (!includeMilitaryOnly && elig.isMilitaryOnly) continue;

    if (matchedPlugin) {
      let res = pluginSearchCache.get(matchedPlugin.id);
      if (!res) {
        const searchInput = matchedPlugin.isEstimated ? { ...baseInput, creditProfile } : baseInput;
        res = searchPluginBest(
          matchedPlugin,
          searchInput,
          constraints,
          options.calibrationByCarrier?.[matchedPlugin.id]
        );
        pluginSearchCache.set(matchedPlugin.id, res);
        totalEvaluated += res.evaluated;
      }

      const bestEst = applyCreditMultiplier(
        res.bestEst,
        creditMultiplierFor(matchedPlugin, helpInsure, plugins, creditProfile)
      );
      const isCalibrated = bestEst.mode !== "uncalibrated_range";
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
          : "Estimated carrier model calibrated to state sample rates"
        : isCalibrated
          ? "Carrier model engine calibrated to your declarations"
          : "Carrier model engine (uncalibrated range)";
      const range = bestEst.range ?? {
        low: roundCents(bestEst.total * 0.98),
        typical: bestEst.total,
        high: roundCents(bestEst.total * 1.02),
      };
      const savingsVsCurrent = roundCents(currentEst.total - bestEst.total);
      const savingsPct =
        currentEst.total > 0 ? roundCents((savingsVsCurrent / currentEst.total) * 100) : 0;

      allOptions.push({
        insurer: policy.insurer,
        policyForm: matchedPlugin.form,
        carrierId: matchedPlugin.id,
        sourceType,
        confidence,
        confidenceReason,
        estimatedAnnual: bestEst.total,
        range,
        savingsVsCurrent,
        savingsPct,
        recommendedInput: res.bestInput,
        tradeoffs: buildTradeoffs(
          currentInput,
          res.bestInput,
          res.callOnlyWh,
          elig.note,
          sourceType
        ),
        eligibilityNote: elig.note,
        isMilitaryOnly: elig.isMilitaryOnly,
        callOnlyDeductible: res.callOnlyWh,
        amBest: policy.amBest,
        complaintIndex: policy.complaintIndex,
      });
    } else {
      const relGood = policy.goodCreditRate / anchorSample.goodCreditRate;
      const relAvg = policy.avgCreditRate / anchorSample.avgCreditRate;
      const rel = creditProfile === "average" ? relAvg : relGood;
      const relMin = Math.min(relGood, relAvg);
      const relMax = Math.max(relGood, relAvg);

      const estTotal = roundCents(anchorSearch.bestEst.total * rel);
      const isCalibrated = anchorSearch.bestEst.mode !== "uncalibrated_range";
      const range = isCalibrated
        ? {
            low: roundCents(anchorSearch.bestEst.total * Math.min(relMin, rel * 0.88)),
            typical: estTotal,
            high: roundCents(anchorSearch.bestEst.total * Math.max(relMax, rel * 1.12)),
          }
        : {
            low: roundCents(
              (anchorSearch.bestEst.range?.low ?? anchorSearch.bestEst.total * 0.72) *
                Math.min(relMin, rel * 0.9)
            ),
            typical: estTotal,
            high: roundCents(
              (anchorSearch.bestEst.range?.high ?? anchorSearch.bestEst.total * 1.38) *
                Math.max(relMax, rel * 1.1)
            ),
          };

      const savingsVsCurrent = roundCents(currentEst.total - estTotal);
      const savingsPct =
        currentEst.total > 0 ? roundCents((savingsVsCurrent / currentEst.total) * 100) : 0;

      allOptions.push({
        insurer: policy.insurer,
        policyForm: policy.policyForm,
        carrierId: null,
        sourceType: "sample-based",
        confidence: "Low",
        confidenceReason: isCalibrated
          ? "TDI HelpInsure sample relativity + listed deductible curve (calibrated anchor)"
          : "TDI HelpInsure sample relativity + listed deductible curve (uncalibrated)",
        estimatedAnnual: estTotal,
        range,
        savingsVsCurrent,
        savingsPct,
        recommendedInput: anchorSearch.bestInput,
        tradeoffs: buildTradeoffs(
          currentInput,
          anchorSearch.bestInput,
          anchorSearch.callOnlyWh,
          elig.note,
          "sample-based"
        ),
        eligibilityNote: elig.note,
        isMilitaryOnly: elig.isMilitaryOnly,
        callOnlyDeductible: anchorSearch.callOnlyWh,
        amBest: policy.amBest,
        complaintIndex: policy.complaintIndex,
      });
    }
  }

  allOptions.sort(
    (a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer)
  );

  const ranked: BestDealOption[] = allOptions.map((opt, idx) => ({
    rank: idx + 1,
    ...opt,
  }));

  const bestDetailedModel = ranked.find((o) => o.sourceType === "detailed-model") ?? null;

  return {
    currentEstimate: currentEst.total,
    anchorCarrierName: anchorPlugin.name,
    candidatesEvaluated: totalEvaluated,
    options: ranked.slice(0, topN),
    bestDetailedModel,
  };
}
