/**
 * Starting coverage values derived from the cost to rebuild the home.
 *
 * Percentage guidance:
 * - Other structures, 10%: Texas Department of Insurance,
 *   https://www.tdi.texas.gov/tips/home-insurance-structures-covered.html
 * - Personal belongings, 50% (typical range 50–70%): Insurance Information Institute,
 *   https://www.iii.org/article/insurance-for-your-house-and-personal-possessions
 * - Loss of use, 20%: Texas Department of Insurance,
 *   https://www.tdi.texas.gov/consumer/home-insurance-glossary.html
 * Dollar amounts for these three coverages grow or shrink with the rebuild cost.
 *
 * Liability: Insurance.com advises at least $300,000 and raising limits as assets
 * increase: https://www.insurance.com/home-insurance/personal-liability-coverage/how-much-personal-liability-coverage-do-i-need
 * Separate umbrella protection: Texas Department of Insurance,
 * https://www.tdi.texas.gov/pubs/consumer/cb025.html
 * Medical payments are typically $1,000–$5,000; a higher limit may suit some homes:
 * https://www.kin.com/blog/medical-payments-coverage-homeowners/
 * Extra rebuild coverage is commonly offered for high-value homes, which can cost
 * more than expected to rebuild: https://www.pureinsurance.com/coverage-solutions/homeowners
 *
 * The exact rebuild-cost thresholds ($400,000 and $1,000,000), and the choice to
 * raise medical payments to $10,000 only at the top tier, are judgment calls.
 * None of these public guides prescribes these thresholds. Rebuild cost is only
 * a rough stand-in for the assets a household needs to protect.
 */
export const COVERAGE_TIERS = Object.freeze([
  Object.freeze({ min: 0, liability: 300000, medPay: 5000, homeProtector: false }),
  Object.freeze({ min: 400000, liability: 500000, medPay: 5000, homeProtector: false }),
  Object.freeze({ min: 1000000, liability: 1000000, medPay: 10000, homeProtector: true }),
]);

// Query-string names of the settings that follow these defaults.
export const COVERAGE_PARAMS = Object.freeze({
  belongings: "covCPct",
  liability: "liability",
  medpay: "medPay",
  other: "otherStructuresPct",
  living: "lossOfUsePct",
  extrarebuild: "homeProtector",
});
export const COVERAGE_KEYS = Object.freeze(Object.values(COVERAGE_PARAMS));

export function recommendedCoverage(rebuildCost, homeType = "house") {
  let tier = COVERAGE_TIERS[0];
  // A condo entry is the cost of its interior, not the whole property. Keep the
  // previous standard settings; condo estimates do not price these details.
  if (homeType !== "condo" && Number.isFinite(rebuildCost)) {
    for (const t of COVERAGE_TIERS) if (rebuildCost >= t.min) tier = t;
  }
  return {
    covCPct: 50,
    liability: tier.liability,
    medPay: tier.medPay,
    otherStructuresPct: 10,
    lossOfUsePct: 20,
    homeProtector: tier.homeProtector,
  };
}

/** Updates only settings the visitor has not chosen themselves. */
export function deriveCoverage(current, touched, rebuildCost, homeType = "house") {
  const rec = recommendedCoverage(rebuildCost, homeType);
  const out = {};
  for (const key of COVERAGE_KEYS) out[key] = touched.has(key) ? current[key] : rec[key];
  return out;
}

export const COVERAGE_OPTIONS = Object.freeze({
  covCPct: [25, 35, 50, 75, 100],
  liability: [100000, 300000, 500000, 1000000],
  medPay: [1000, 5000, 10000],
  otherStructuresPct: [0, 5, 10, 20, 30],
  lossOfUsePct: [10, 20, 30, 40],
});

export function validCoverageParam(key, value) {
  if (value == null || value === "") return false;
  if (key === "homeProtector") return value === "0" || value === "1";
  return COVERAGE_KEYS.includes(key) && COVERAGE_OPTIONS[key]?.includes(Number(value)) === true;
}
