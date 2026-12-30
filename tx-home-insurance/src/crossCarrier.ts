import type {
  CalibrationInput,
  CanonicalHomeInput,
  CarrierPlugin,
  ConfidenceLevel,
  CreditProfile,
  CrossCarrierComparison,
  CrossCarrierRow,
  EstimateSourceType,
  FormFilterMode,
  HelpInsureDataset,
  HelpInsurePolicy,
} from "./types.js";
import { classifyForm, matchesFormFilter } from "./forms.js";
import { resolveLocationForCarrier } from "./location.js";
import { roundCents } from "./tableOps.js";

function findMatchingHelpInsurePolicy(
  plugin: CarrierPlugin,
  helpInsure: HelpInsureDataset
): HelpInsurePolicy | null {
  const names = (plugin.helpInsureNames ?? []).map((n) => n.toUpperCase());
  for (const p of helpInsure.policies) {
    if (names.includes(p.insurer.toUpperCase())) return p;
  }
  return null;
}

export function compareAcrossCarriers(params: {
  input: CanonicalHomeInput;
  anchorPlugin: CarrierPlugin;
  allPlugins: readonly CarrierPlugin[];
  helpInsure: HelpInsureDataset;
  calibration?: CalibrationInput;
  creditProfile?: CreditProfile;
  formFilter?: FormFilterMode;
}): CrossCarrierComparison {
  const {
    input,
    anchorPlugin,
    allPlugins,
    helpInsure,
    calibration,
    creditProfile = input.creditProfile ?? "good",
    formFilter = "ho3-equivalent",
  } = params;

  const evalInput: CanonicalHomeInput = { ...input, creditProfile };
  const isCalibrated = Boolean(calibration);
  const anchorEst = anchorPlugin.estimate(evalInput, calibration);
  const anchorFormGroup = anchorEst.formGroup ?? classifyForm(anchorPlugin.form);
  const anchorLoc = anchorEst.location ?? resolveLocationForCarrier(evalInput, anchorPlugin.id, false);

  const detailedRows: CrossCarrierRow[] = [];
  const estimatedRows: CrossCarrierRow[] = [];
  const coveredNames = new Set<string>();
  let excludedByFormCount = 0;

  for (const plugin of allPlugins) {
    const isSelected = plugin.id === anchorPlugin.id;
    const est = isSelected ? anchorEst : plugin.estimate(evalInput);
    const formGroup = est.formGroup ?? classifyForm(plugin.form);
    const hiPolicy = findMatchingHelpInsurePolicy(plugin, helpInsure);

    for (const n of plugin.helpInsureNames ?? []) coveredNames.add(n.toUpperCase());

    if (!isSelected && !matchesFormFilter(formGroup, anchorFormGroup, formFilter)) {
      excludedByFormCount++;
      continue;
    }

    const sourceType: EstimateSourceType = plugin.isEstimated ? "estimated-model" : "detailed-model";
    const isMilitaryOnly = Boolean(plugin.eligibilityNote && /eligib|military|veteran/i.test(plugin.eligibilityNote));
    const extrapolated = Boolean(est.extrapolated);

    let confidence: ConfidenceLevel;
    let confidenceReason: string;
    if (plugin.isEstimated) {
      confidence = "Low";
      confidenceReason = extrapolated
        ? "Rough market estimate extrapolated above $1.5M — treat as a wide range"
        : "Rough market estimate calibrated to Texas public sample rates — treat as a range";
    } else if (extrapolated) {
      confidence = "Low";
      confidenceReason = "Detailed rate model extrapolated beyond published table limits";
    } else if (isSelected && isCalibrated) {
      confidence = "High";
      confidenceReason = "Detailed rate model calibrated to your current annual premium";
    } else {
      confidence = "Medium";
      confidenceReason =
        est.location?.basis === "zip-table"
          ? "Detailed rate model with Texas ZIP-level territory tables"
          : "Detailed rate model with Texas county sample relativities";
    }

    const range = est.range ?? {
      low: roundCents(est.total * (isSelected && isCalibrated ? 0.98 : 0.9)),
      typical: est.total,
      high: roundCents(est.total * (isSelected && isCalibrated ? 1.02 : 1.1)),
    };

    // Never compute savings/delta percentages for estimated models (prevents misleading claims from rough guesses)
    const allowDelta = !plugin.isEstimated;
    const deltaVsSelected = allowDelta ? roundCents(est.total - anchorEst.total) : null;
    const pctVsSelected =
      allowDelta && anchorEst.total > 0 ? roundCents(((est.total - anchorEst.total) / anchorEst.total) * 100) : null;

    const sampleRateAt350k = hiPolicy
      ? creditProfile === "average"
        ? hiPolicy.avgCreditRate
        : hiPolicy.goodCreditRate
      : null;

    const row: CrossCarrierRow = {
      rank: 0,
      insurer: plugin.name,
      carrierId: plugin.id,
      policyForm: plugin.form,
      formGroup,
      sourceType,
      confidence,
      confidenceReason,
      locationBasis: est.location?.basis ?? plugin.locationBasis ?? "county-sample",
      extrapolated,
      estimatedAnnual: est.total,
      range,
      deltaVsSelected,
      pctVsSelected,
      amBest: hiPolicy?.amBest ?? null,
      complaintIndex: hiPolicy?.complaintIndex ?? null,
      sampleRateAt350k,
      eligibilityNote: plugin.eligibilityNote ?? null,
      isSelected,
      isMilitaryOnly,
    };

    if (plugin.isEstimated) {
      estimatedRows.push(row);
    } else {
      detailedRows.push(row);
    }
  }

  detailedRows.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));
  estimatedRows.sort((a, b) => a.estimatedAnnual - b.estimatedAnnual || a.insurer.localeCompare(b.insurer));

  detailedRows.forEach((r, i) => (r.rank = i + 1));
  estimatedRows.forEach((r, i) => (r.rank = i + 1));

  // Combined rows list places Detailed Rate Models first, followed by Rough Market Estimates
  const rows = [...detailedRows, ...estimatedRows];

  return {
    anchorCarrierId: anchorPlugin.id,
    anchorCarrierName: anchorPlugin.name,
    anchorEstimate: anchorEst.total,
    anchorFormGroup,
    formFilter,
    creditProfile,
    county: anchorLoc.county,
    zip: anchorLoc.zip,
    isCalibrated,
    rows,
    detailedRows,
    estimatedRows,
    excludedByFormCount,
  };
}

export const estimateAcrossCarriers = compareAcrossCarriers;
