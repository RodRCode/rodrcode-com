import type {
  BestDealConstraints,
  BestDealOption,
  BestDealResult,
  CalibrationInput,
  CanonicalHomeInput,
  CarrierPlugin,
  CovCPct,
  EstimateSourceType,
  HelpInsureDataset,
  LiabilityLimit,
} from "./types.js";
import { classifyForm, matchesFormFilter } from "./forms.js";
import { resolveLocationForCarrier } from "./location.js";
import { parseDeductibleRatio, roundCents } from "./tableOps.js";

const DEFAULT_AOP_OPTIONS = ["$1,000", "$2,500", "$5,000", "1%", "2%"];
const DEFAULT_WH_OPTIONS = ["1%", "2%", "3%", "5%"];
const COV_C_OPTIONS: CovCPct[] = [25, 35, 50, 75, 100];
const LIABILITY_OPTIONS: LiabilityLimit[] = [300000, 500000, 1000000];

export function deductibleToDollars(ded: string, covA: number): number {
  return parseDeductibleRatio(ded, covA).dollars;
}
function deductibleDollars(ded: string, covA: number): number {
  return parseDeductibleRatio(ded, covA).dollars;
}

function buildTradeoffs(
  current: CanonicalHomeInput,
  rec: CanonicalHomeInput,
  callOnlyWh: boolean,
  eligibilityNote: string | null,
  sourceType: EstimateSourceType
): string[] {
  const notes: string[] = [];
  if (rec.coverageA < current.coverageA) {
    notes.push(`Lowers dwelling coverage to $${rec.coverageA.toLocaleString("en-US")}`);
  }
  if (rec.aopDed !== current.aopDed) {
    notes.push(`AOP deductible: ${rec.aopDed}`);
  }
  if (rec.whDed !== current.whDed) {
    notes.push(`Wind/Hail deductible: ${rec.whDed}`);
  }
  if (rec.covCPct !== current.covCPct) {
    notes.push(`Personal property: ${rec.covCPct}%`);
  }
  if (rec.liability !== current.liability) {
    notes.push(`Liability: $${(rec.liability / 1000).toFixed(0)}k`);
  }
  if (callOnlyWh) {
    notes.push("Wind/Hail deductible may require calling the insurer");
  }
  if (eligibilityNote) {
    notes.push(eligibilityNote);
  }
  if (sourceType === "estimated-model") {
    notes.push("Rough market range — verify with an official quote");
  }
  if (notes.length === 0) {
    notes.push("Matches your current coverage limits and deductibles");
  }
  return notes;
}

export function findBestDeals(params: {
  currentInput: CanonicalHomeInput;
  anchorPlugin: CarrierPlugin;
  allPlugins: readonly CarrierPlugin[];
  helpInsure: HelpInsureDataset;
  calibration?: CalibrationInput;
  constraints?: BestDealConstraints;
}): BestDealResult {
  const {
    currentInput,
    anchorPlugin,
    allPlugins,
    helpInsure,
    calibration,
    constraints = {},
  } = params;

  const creditProfile = constraints.creditProfile ?? currentInput.creditProfile ?? "good";
  const formFilter = constraints.formFilter ?? "ho3-equivalent";
  const includeMilitaryOnly = constraints.includeMilitaryOnly ?? true;
  const includeCallOnly = constraints.includeCallOnlyDeductibles ?? false;
  const includeEstimated = constraints.includeEstimated ?? true;
  const topN = constraints.topN ?? 12;

  const evalCurrent: CanonicalHomeInput = { ...currentInput, creditProfile };
  const currentEst = anchorPlugin.estimate(evalCurrent, calibration);
  const anchorFormGroup = currentEst.formGroup ?? classifyForm(anchorPlugin.form);
  const loc = currentEst.location ?? resolveLocationForCarrier(evalCurrent, anchorPlugin.id, false);

  // Enforce a sensible dwelling coverage floor so clearing inputs can never suggest a $50k policy
  const safeFloor = Math.max(100000, Math.round((currentInput.coverageA * 0.5) / 10000) * 10000);
  const minCovA = Math.max(safeFloor, constraints.minCoverageA ?? currentInput.coverageA);
  const targetCovA = Math.min(currentInput.coverageA, Math.max(minCovA, safeFloor));
  const candidateCovA = constraints.minCoverageA ? Math.max(safeFloor, constraints.minCoverageA) : Math.max(safeFloor, currentInput.coverageA);

  const maxAopDollars = constraints.maxAopDedDollars ?? deductibleDollars(currentInput.aopDed, candidateCovA);
  const maxWhDollars = constraints.maxWhDedDollars ?? deductibleDollars(currentInput.whDed, candidateCovA);
  const minLiability = constraints.minLiability ?? currentInput.liability;
  const minCovCPct = constraints.minCovCPct ?? currentInput.covCPct;

  const reqEnd = constraints.requiredEndorsements ?? {};
  const candidateEndorsements = {
    homeProtector: reqEnd.homeProtector ?? currentInput.endorsements.homeProtector,
    earthquake: reqEnd.earthquake ?? currentInput.endorsements.earthquake,
    slab: reqEnd.slab ?? currentInput.endorsements.slab,
    mold: reqEnd.mold ?? currentInput.endorsements.mold,
    technology: reqEnd.technology ?? currentInput.endorsements.technology,
    waterDamage: reqEnd.waterDamage ?? currentInput.endorsements.waterDamage,
  };

  const validLiab = LIABILITY_OPTIONS.find((l) => l >= minLiability) ?? currentInput.liability;
  const validCovC = COV_C_OPTIONS.find((c) => c >= minCovCPct) ?? currentInput.covCPct;

  const detailedOptions: BestDealOption[] = [];
  const estimatedOptions: BestDealOption[] = [];
  let candidatesEvaluated = 0;

  for (const plugin of allPlugins) {
    if (plugin.isEstimated && !includeEstimated) continue;
    const isMilitaryOnly = Boolean(plugin.eligibilityNote && /eligib|military|veteran/i.test(plugin.eligibilityNote));
    if (isMilitaryOnly && !includeMilitaryOnly) continue;

    const pFormGroup = plugin.formGroup ?? classifyForm(plugin.form);
    if (!matchesFormFilter(pFormGroup, anchorFormGroup, formFilter)) continue;

    const aopList = (plugin.allowedAopDeductibles ?? DEFAULT_AOP_OPTIONS).filter(
      (d) => deductibleDollars(d, candidateCovA) <= maxAopDollars + 1
    );
    const whCallOnly = new Set(plugin.availableNotAlwaysOnlineWh ?? []);
    const whList = (plugin.allowedWhDeductibles ?? DEFAULT_WH_OPTIONS).filter((d) => {
      if (!includeCallOnly && whCallOnly.has(d)) return false;
      return deductibleDollars(d, candidateCovA) <= maxWhDollars + 1;
    });

    const aopCandidates = aopList.length > 0 ? aopList : [currentInput.aopDed];
    const whCandidates = whList.length > 0 ? whList : [currentInput.whDed];

    let bestEst = null as ReturnType<CarrierPlugin["estimate"]> | null;
    let bestInput = evalCurrent;

    for (const aopDed of aopCandidates) {
      for (const whDed of whCandidates) {
        const cand: CanonicalHomeInput = {
          ...evalCurrent,
          coverageA: Math.max(targetCovA, candidateCovA),
          rebuildCost: evalCurrent.rebuildCost ?? Math.max(targetCovA, candidateCovA),
          covCPct: validCovC,
          liability: validLiab,
          aopDed,
          whDed,
          endorsements: candidateEndorsements,
        };
        const cal = plugin.id === anchorPlugin.id ? calibration : undefined;
        const est = plugin.estimate(cand, cal);
        candidatesEvaluated++;
        if (!bestEst || est.total < bestEst.total) {
          bestEst = est;
          bestInput = cand;
        }
      }
    }

    if (!bestEst) continue;

    const names = (plugin.helpInsureNames ?? []).map((n) => n.toUpperCase());
    const hiPolicy = helpInsure.policies.find((p) => names.includes(p.insurer.toUpperCase())) ?? null;
    const sourceType: EstimateSourceType = plugin.isEstimated ? "estimated-model" : "detailed-model";
    const callOnlyDeductible = whCallOnly.has(bestInput.whDed);

    // Never compute savings claims for estimated models; only for calibrated or detailed-vs-detailed comparisons
    const allowComparisonDelta = !plugin.isEstimated && (!anchorPlugin.isEstimated || Boolean(calibration));
    const savingsVsCurrent = allowComparisonDelta ? roundCents(currentEst.total - bestEst.total) : null;
    const savingsPct =
      allowComparisonDelta && currentEst.total > 0
        ? roundCents(((currentEst.total - bestEst.total) / currentEst.total) * 100)
        : null;

    const opt: BestDealOption = {
      rank: 0,
      insurer: plugin.name,
      carrierId: plugin.id,
      policyForm: plugin.form,
      formGroup: pFormGroup,
      sourceType,
      confidence: bestEst.confidence ?? (plugin.isEstimated ? "Low" : "Medium"),
      confidenceReason: plugin.isEstimated
        ? "Rough market range calibrated to Texas public sample rates"
        : bestEst.mode !== "uncalibrated_range"
          ? "Detailed rate model calibrated to your current premium"
          : "Detailed rate model with Texas location relativities",
      locationBasis: bestEst.location?.basis ?? plugin.locationBasis ?? "county-sample",
      estimatedAnnual: bestEst.total,
      range: bestEst.range ?? {
        low: roundCents(bestEst.total * 0.9),
        typical: bestEst.total,
        high: roundCents(bestEst.total * 1.1),
      },
      savingsVsCurrent,
      savingsPct,
      recommendedInput: bestInput,
      tradeoffs: buildTradeoffs(evalCurrent, bestInput, callOnlyDeductible, plugin.eligibilityNote ?? null, sourceType),
      eligibilityNote: plugin.eligibilityNote ?? null,
      isMilitaryOnly,
      callOnlyDeductible,
      amBest: hiPolicy?.amBest ?? null,
      complaintIndex: hiPolicy?.complaintIndex ?? null,
    };

    if (plugin.isEstimated) {
      estimatedOptions.push(opt);
    } else {
      detailedOptions.push(opt);
    }
  }

  detailedOptions.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
  estimatedOptions.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));

  detailedOptions.forEach((o, i) => (o.rank = i + 1));
  estimatedOptions.forEach((o, i) => (o.rank = i + 1));

  const options = [...detailedOptions, ...estimatedOptions].slice(0, topN);

  return {
    currentEstimate: currentEst.total,
    anchorCarrierName: anchorPlugin.name,
    county: loc.county,
    formFilter,
    coverageFloorApplied: safeFloor,
    candidatesEvaluated,
    options,
    detailedOptions,
    estimatedOptions,
    bestDetailedModel: detailedOptions[0] ?? null,
  };
}
