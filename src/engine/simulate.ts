import {
  adjustedDeductionYen,
  needsDeemedService,
  reverseDeemedYears,
  statutoryDeductionYen,
} from "./deduction";
import {
  assertValidInterval,
  clipAfterYear,
  clipFromStart,
  intersectIntervals,
  mergeIntervals,
  overlapYearsFromMonths,
  reconstructSimpleInterval,
  serviceYearsFromMonths,
  totalMonths,
} from "./months";
import { dcMinimumReceiptAgeFromMonths, EARLIEST_RETIREMENT_AGE } from "./dc-age";
import { explainYear } from "./explain";
import { defaultRuleset } from "./ruleset";
import { incomeTaxBracket, taxOnRetirementIncome } from "./tax";
import type {
  AdjustmentCategory,
  BenefitInput,
  BenefitKind,
  MonthInterval,
  RuleMode,
  SimulationInput,
  SimulationResult,
  SimulationWarning,
  TaxRuleset,
  YearMonth,
  YearTaxResult,
} from "./types";

const SHORT_TENURE_YEARS = 5;

export type ResolvedBenefit = BenefitInput & {
  intervals: MonthInterval[];
};

export function categoryOf(kind: BenefitKind): AdjustmentCategory {
  return kind === "dc" ? "dc" : "general";
}

export function yearOfAge(birth: YearMonth, age: number): number {
  return birth.year + age;
}

export function ageInCalendarYear(birth: YearMonth, year: number): number {
  return year - birth.year;
}

function extendForContributionEnd(
  intervals: MonthInterval[],
  benefit: BenefitInput,
  birth?: YearMonth,
): MonthInterval[] {
  if (benefit.kind !== "dc" || benefit.contributionEndAge === undefined || !birth) {
    return intervals;
  }
  const requestedYear = yearOfAge(birth, benefit.contributionEndAge);
  const endYear = Math.min(requestedYear, benefit.receiptYear);
  const merged = mergeIntervals(intervals);
  if (merged.length === 0) return merged;
  const last = merged[merged.length - 1];
  if (last.end.year < endYear || (last.end.year === endYear && last.end.month < 12)) {
    merged[merged.length - 1] = {
      start: last.start,
      end: { year: endYear, month: 12 },
    };
  }
  return mergeIntervals(merged);
}

/** 簡易入力の期間の終わり。拠出が受取より前に終わるなら、その年まで。 */
export function simpleEndYear(
  benefit: Pick<BenefitInput, "kind" | "receiptYear" | "contributionEndAge">,
  birth?: YearMonth,
): number {
  if (benefit.kind !== "dc" || benefit.contributionEndAge === undefined || !birth) {
    return benefit.receiptYear;
  }
  return Math.min(benefit.receiptYear, yearOfAge(birth, benefit.contributionEndAge));
}

function benefitName(benefit: BenefitInput): string {
  if (benefit.label && benefit.label.trim() !== "") return benefit.label;
  switch (benefit.kind) {
    case "company":
      return "会社退職金";
    case "dc":
      return "iDeCo・企業型DC一時金";
    case "mutual_aid":
      return "小規模企業共済";
    case "other":
      return "その他";
    default: {
      const unreachable: never = benefit.kind;
      return unreachable;
    }
  }
}

/** 受取年より後の月は、その手当の計算の基礎にならないので数えない。 */
export function resolveBenefitIntervals(
  benefit: BenefitInput,
  birth?: YearMonth,
): MonthInterval[] {
  let intervals: MonthInterval[];
  if (benefit.intervals && benefit.intervals.length > 0) {
    for (const interval of benefit.intervals) {
      assertValidInterval(interval);
    }
    intervals = mergeIntervals(benefit.intervals);
  } else if (benefit.serviceYears !== undefined) {
    intervals = [reconstructSimpleInterval(benefit.serviceYears, simpleEndYear(benefit, birth))];
  } else if (benefit.intervals) {
    return [];
  } else {
    throw new Error(`手当 ${benefit.id} に勤続期間がありません`);
  }
  return clipAfterYear(extendForContributionEnd(intervals, benefit, birth), benefit.receiptYear);
}

export function resolveBenefits(
  input: SimulationInput,
): ResolvedBenefit[] {
  return input.benefits.map((benefit) => ({
    ...benefit,
    intervals: resolveBenefitIntervals(benefit, input.birthYearMonth),
  }));
}

/**
 * 候補の受取年で拠出を打ち切った区間。
 * 年月区間は元の区間からその年まで延ばす。簡易入力は元の受取年で置いた区間を、延ばさずに使う。
 */
function intervalsAtReceipt(
  benefit: BenefitInput,
  receiptYear: number,
  birth?: YearMonth,
): MonthInterval[] {
  if (benefit.intervals && benefit.intervals.length > 0) {
    return resolveBenefitIntervals({ ...benefit, receiptYear }, birth);
  }
  return clipAfterYear(resolveBenefitIntervals(benefit, birth), receiptYear);
}

export function membershipMonthsAtReceipt(
  benefit: BenefitInput,
  birth: YearMonth | undefined,
  receiptYear: number,
): number {
  return totalMonths(intervalsAtReceipt(benefit, receiptYear, birth));
}

/** 期間は拠出終了年齢まで反映済み。残すと再計算で空白期間まで延びるので、年齢は外す。 */
export function benefitAtReceiptYear(
  benefit: BenefitInput,
  receiptYear: number,
  birth?: YearMonth,
): BenefitInput {
  return {
    ...benefit,
    receiptYear,
    optimizeReceiptYear: false,
    intervals: intervalsAtReceipt(benefit, receiptYear, birth),
    serviceYears: undefined,
    contributionEndAge: undefined,
  };
}

export function dcReceiptAgeAllowed(
  benefit: BenefitInput,
  receiptYear: number,
  birth: YearMonth | undefined,
  ruleset: TaxRuleset,
): boolean {
  if (benefit.kind !== "dc" || !birth) return true;
  const age = ageInCalendarYear(birth, receiptYear);
  if (age < EARLIEST_RETIREMENT_AGE || age > ruleset.dcReceiptAgeMax) return false;
  const months = membershipMonthsAtReceipt(benefit, birth, receiptYear);
  return months > 0 && age >= dcMinimumReceiptAgeFromMonths(months, ruleset);
}

/** 受け取れる最初の年齢。受取を遅らせるほど数える拠出が増えるので、若い順に調べる。無ければ上限。 */
export function earliestDcReceiptAge(
  benefit: BenefitInput,
  birth: YearMonth,
  ruleset: TaxRuleset = defaultRuleset,
): number {
  for (let age = ruleset.dcReceiptAgeMin; age < ruleset.dcReceiptAgeMax; age += 1) {
    if (dcReceiptAgeAllowed(benefit, yearOfAge(birth, age), birth, ruleset)) return age;
  }
  return ruleset.dcReceiptAgeMax;
}

type PriorLump = {
  year: number;
  categories: AdjustmentCategory[];
  incomeYen: number;
  intervals: MonthInterval[];
  serviceYears: number;
};

function withinYears(currentYear: number, priorYear: number, n: number): boolean {
  const gap = currentYear - priorYear;
  return gap >= 1 && gap <= n;
}

/**
 * 所得税法施行令70条1項2号。イ: 4年内。ロ: 9年内に2026年以後のDC一時金があれば、
 * 2026年以後に受けた手当は種類を問わず9年内。ハ: 本年分にDC一時金があれば19年内。
 */
function qualifyingPriors(args: {
  year: number;
  currentHasDc: boolean;
  priors: PriorLump[];
  ruleMode: RuleMode;
  ruleset: TaxRuleset;
}): Array<{ lump: PriorLump; n: number }> {
  const { year, currentHasDc, priors, ruleMode, ruleset } = args;
  const { generalToGeneral, generalToDcPreAmendment, generalToDcPostAmendment, dcToAny } =
    ruleset.windows;
  const isAmended = (lump: PriorLump) =>
    ruleMode !== "pre_2026" && lump.year >= ruleset.amendmentEffectiveYear;
  const hasAmendedDc = priors.some(
    (lump) =>
      lump.categories.includes("dc") &&
      isAmended(lump) &&
      withinYears(year, lump.year, generalToDcPostAmendment),
  );
  const windowFor = (lump: PriorLump) => {
    if (currentHasDc) return dcToAny;
    if (hasAmendedDc && isAmended(lump)) return generalToDcPostAmendment;
    return lump.categories.includes("dc") ? generalToDcPreAmendment : generalToGeneral;
  };
  return priors
    .map((lump) => ({ lump, n: windowFor(lump) }))
    .filter(({ lump, n }) => withinYears(year, lump.year, n));
}

function deemedIntervals(
  lump: PriorLump,
  ruleset: TaxRuleset,
): { intervals: MonthInterval[]; deemed: boolean; deemedYears: number | null } {
  if (!needsDeemedService(lump.incomeYen, lump.serviceYears, ruleset)) {
    return { intervals: lump.intervals, deemed: false, deemedYears: null };
  }
  const n = reverseDeemedYears(lump.incomeYen, ruleset);
  return {
    intervals: clipFromStart(lump.intervals, n),
    deemed: true,
    deemedYears: n,
  };
}

function hasShortTenure(current: ResolvedBenefit[], unionYears: number): boolean {
  if (unionYears <= SHORT_TENURE_YEARS) return true;
  return current.some(
    (b) => serviceYearsFromMonths(totalMonths(b.intervals)) <= SHORT_TENURE_YEARS,
  );
}

function receiptBlockMessage(
  benefit: ResolvedBenefit,
  birth: YearMonth | undefined,
  ruleset: TaxRuleset,
): string | null {
  if (!birth) return null;
  const age = ageInCalendarYear(birth, benefit.receiptYear);
  const name = benefitName(benefit);
  if (age < EARLIEST_RETIREMENT_AGE) {
    return `${name}の受取年齢${age}歳は、退職しうる年齢（${EARLIEST_RETIREMENT_AGE}歳）より前です。`;
  }
  if (benefit.kind !== "dc") return null;
  const minAge = dcMinimumReceiptAgeFromMonths(totalMonths(benefit.intervals), ruleset);
  if (age < minAge || age > ruleset.dcReceiptAgeMax) {
    return `${name}の受取年齢${age}歳は受けられません。受けられるのは${minAge}歳から${ruleset.dcReceiptAgeMax}歳です。`;
  }
  return null;
}

function serviceAfterReceiptNotes(benefits: BenefitInput[]): SimulationWarning[] {
  return benefits
    .filter((benefit) => benefit.intervals?.some((interval) => interval.end.year > benefit.receiptYear))
    .map((benefit) => ({
      code: `service_after_receipt_${benefit.id}`,
      message: `${benefitName(benefit)}の期間のうち、受取年（${benefit.receiptYear}年）より後は控除に入れていません。`,
    }));
}

function contributionNotes(
  benefits: BenefitInput[],
  birth: YearMonth | undefined,
  ruleset: TaxRuleset,
): SimulationWarning[] {
  if (!birth) return [];
  const notes: SimulationWarning[] = [];
  for (const benefit of benefits) {
    if (benefit.kind !== "dc" || benefit.contributionEndAge === undefined) continue;
    const requestedYear = yearOfAge(birth, benefit.contributionEndAge);
    const name = benefitName(benefit);
    if (requestedYear > benefit.receiptYear) {
      notes.push({
        code: `contribution_end_${benefit.id}`,
        message: `${name}の拠出終了${benefit.contributionEndAge}歳は受取年より後です。受取年を超える拠出は控除に入れていません。見込み受取額は固定です。`,
      });
    }
    let baseline: MonthInterval[];
    let extended: MonthInterval[];
    try {
      baseline = resolveBenefitIntervals({ ...benefit, contributionEndAge: undefined }, birth);
      extended = resolveBenefitIntervals(benefit, birth);
    } catch {
      continue;
    }
    const baseYears = serviceYearsFromMonths(totalMonths(baseline));
    const nextYears = serviceYearsFromMonths(totalMonths(extended));
    if (nextYears <= baseYears) continue;
    const baseDeduction = statutoryDeductionYen(baseYears, ruleset);
    const nextDeduction = statutoryDeductionYen(nextYears, ruleset);
    notes.push({
      code: `contribution_extend_${benefit.id}`,
      message: `${name}の拠出終了を${benefit.contributionEndAge}歳にすると、加入年数は${baseYears}年から${nextYears}年になります（+${nextYears - baseYears}年）。控除は${baseDeduction.toLocaleString("ja-JP")}円から${nextDeduction.toLocaleString("ja-JP")}円です（+${(nextDeduction - baseDeduction).toLocaleString("ja-JP")}円）。見込み受取額は固定です。`,
    });
  }
  return notes;
}

function computeYear(args: {
  year: number;
  current: ResolvedBenefit[];
  priors: PriorLump[];
  ruleMode: RuleMode;
  ruleset: TaxRuleset;
}): YearTaxResult {
  const { year, current, priors, ruleMode, ruleset } = args;
  const intervals = mergeIntervals(current.flatMap((b) => b.intervals));
  const serviceMonths = totalMonths(intervals);
  const serviceYears = serviceYearsFromMonths(serviceMonths);
  const incomeYen = current.reduce((sum, b) => sum + b.incomeYen, 0);
  const disability = current.some((b) => b.disability);
  const statutory = statutoryDeductionYen(serviceYears, ruleset);

  const qualifying = qualifyingPriors({
    year,
    currentHasDc: current.some((b) => categoryOf(b.kind) === "dc"),
    priors,
    ruleMode,
    ruleset,
  }).map(({ lump, n }) => ({ lump, n, ...deemedIntervals(lump, ruleset) }));

  const priorUnion = mergeIntervals(qualifying.flatMap((q) => q.intervals));
  const overlapMonths = totalMonths(intersectIntervals(intervals, priorUnion));
  const overlapYears = overlapYearsFromMonths(overlapMonths);
  const overlapDeductionYen = statutoryDeductionYen(overlapYears, ruleset);
  const deductionAfterAdjustmentYen = adjustedDeductionYen({
    serviceYears,
    overlapYears,
    disability,
    ruleset,
  });
  const shortTenure = incomeYen > 0 && hasShortTenure(current, serviceYears);

  const tax = shortTenure
    ? null
    : taxOnRetirementIncome({
        incomeYen,
        deductionYen: deductionAfterAdjustmentYen,
        paymentYear: year,
        ruleset,
      });
  const bracket = tax ? incomeTaxBracket(tax.taxableYen, ruleset) : null;

  const { steps, notes } = explainYear({
    benefits: current.map((benefit) => ({
      name: benefitName(benefit),
      receiptYear: benefit.receiptYear,
      incomeYen: benefit.incomeYen,
      intervals: benefit.intervals,
    })),
    serviceMonths,
    serviceYears,
    statutoryDeductionYen: statutory,
    overlapMonths,
    overlapYears,
    overlapDeductionYen,
    deductionAfterAdjustmentYen,
    longServiceThresholdYears: ruleset.longServiceThresholdYears,
    qualifying: qualifying.map((q) => ({
      year: q.lump.year,
      categories: q.lump.categories,
      n: q.n,
      deemed: q.deemed,
      deemedYears: q.deemedYears,
      intervals: q.intervals,
    })),
    shortTenure,
    taxableYen: tax?.taxableYen,
    nationalTaxYen: tax?.nationalTaxYen,
    residentTaxYen: tax?.residentTaxYen,
    taxRateBp: bracket?.rateBp,
    quickDeductionYen: bracket?.deductionYen,
  });

  return {
    year,
    benefitIds: current.map((b) => b.id),
    kinds: current.map((b) => b.kind),
    incomeYen,
    serviceMonths,
    serviceYears,
    statutoryDeductionYen: statutory,
    overlapYears,
    overlapDeductionYen,
    deductionAfterAdjustmentYen,
    steps,
    notes,
    status: tax ? "ok" : "tenure_out_of_scope",
    taxableYen: tax?.taxableYen ?? null,
    incomeTaxYen: tax?.incomeTaxYen ?? null,
    reconstructionTaxYen: tax?.reconstructionTaxYen ?? null,
    municipalTaxYen: tax?.municipalTaxYen ?? null,
    prefecturalTaxYen: tax?.prefecturalTaxYen ?? null,
    residentTaxYen: tax?.residentTaxYen ?? null,
    nationalTaxYen: tax?.nationalTaxYen ?? null,
    totalTaxYen: tax?.totalTaxYen ?? null,
    netYen: tax?.netYen ?? null,
  };
}

export function simulate(
  input: SimulationInput,
  ruleset: TaxRuleset = defaultRuleset,
): SimulationResult {
  const warnings: SimulationWarning[] = [];
  if (input.benefits.length === 0) {
    return {
      schemaVersion: 1,
      rulesetVersion: ruleset.version,
      years: [],
      totalTaxYen: null,
      totalNetYen: null,
      warnings: [{ code: "no_benefits", message: "退職手当等がありません" }],
    };
  }

  const resolved = resolveBenefits(input);
  const byYear = new Map<number, ResolvedBenefit[]>();
  for (const benefit of resolved) {
    const list = byYear.get(benefit.receiptYear) ?? [];
    list.push(benefit);
    byYear.set(benefit.receiptYear, list);
  }

  const years = [...byYear.keys()].sort((a, b) => a - b);
  const priors: PriorLump[] = [];
  const yearResults: YearTaxResult[] = [];
  const ineligibleIds = new Set<string>();
  const blockedMessages: string[] = [];
  for (const benefit of resolved) {
    const message = receiptBlockMessage(benefit, input.birthYearMonth, ruleset);
    if (!message) continue;
    ineligibleIds.add(benefit.id);
    blockedMessages.push(message);
  }
  const blockedOnlyYears = new Set<number>();

  for (const year of years) {
    const current = byYear.get(year) ?? [];
    const withIncome = current.filter((benefit) => benefit.incomeYen > 0);
    const candidates = withIncome.length > 0 ? withIncome : current;
    const eligible = candidates.filter((benefit) => !ineligibleIds.has(benefit.id));
    const paid = eligible.filter((benefit) => benefit.incomeYen > 0);
    const counted = eligible.length > 0 ? eligible : candidates;
    if (eligible.length === 0) blockedOnlyYears.add(year);
    const result = computeYear({
      year,
      current: counted,
      priors,
      ruleMode: input.ruleMode,
      ruleset,
    });
    yearResults.push(result);
    if (paid.length === 0) continue;
    const intervals = mergeIntervals(paid.flatMap((b) => b.intervals));
    const kinds = new Set(paid.map((b) => categoryOf(b.kind)));
    priors.push({
      year,
      categories: (["general", "dc"] as const).filter((category) => kinds.has(category)),
      incomeYen: paid.reduce((sum, b) => sum + b.incomeYen, 0),
      intervals,
      serviceYears: serviceYearsFromMonths(totalMonths(intervals)),
    });
  }

  if (resolved.some((b) => b.kind === "mutual_aid")) {
    warnings.push({
      code: "mutual_aid",
      message:
        "小規模企業共済は一般の退職金と同じ式で計算します。任意解約が退職所得にならない場合があります。受取年は自動では動かしません。",
    });
  }
  if (blockedMessages.length > 0) {
    warnings.push({ code: "receipt_ineligible", message: blockedMessages.join("") });
  }
  warnings.push(...serviceAfterReceiptNotes(input.benefits));
  warnings.push(...contributionNotes(input.benefits, input.birthYearMonth, ruleset));
  if (resolved.some((b) => b.kind === "dc")) {
    warnings.push({
      code: "dc_age_note",
      message:
        "iDeCo/企業型DCの60歳は、その年に誕生日を迎える暦年です。実際の受取は誕生月以降です。通算加入者等期間が10年未満だと開始年齢が繰り下がることがあります。",
    });
    warnings.push({
      code: "dc_2026_12",
      message:
        "2026年12月の加入可能年齢拡大（70歳未満）は注意書きのみで、探索の加入上限には入れていません。見込み受取額は固定し、動かすのは拠出年数だけです。",
    });
  }

  const hadShortTenure = yearResults.some(
    (year) => !blockedOnlyYears.has(year.year) && year.status === "tenure_out_of_scope",
  );
  const pricedYears = yearResults.map((year) => {
    if (!blockedOnlyYears.has(year.year)) return year;
    return {
      ...year,
      status: "receipt_ineligible" as const,
      taxableYen: null,
      incomeTaxYen: null,
      reconstructionTaxYen: null,
      municipalTaxYen: null,
      prefecturalTaxYen: null,
      residentTaxYen: null,
      nationalTaxYen: null,
      totalTaxYen: null,
      netYen: null,
      notes: [...year.notes, "受取できない年齢のため、税額は出していません。"],
    };
  });
  const priced = pricedYears.filter((year) => year.totalTaxYen !== null);
  const totalTaxYen =
    hadShortTenure || priced.length === 0
      ? null
      : priced.reduce((sum, year) => sum + (year.totalTaxYen ?? 0), 0);
  const totalNetYen =
    hadShortTenure || priced.length === 0
      ? null
      : priced.reduce((sum, year) => sum + (year.netYen ?? 0), 0);

  return {
    schemaVersion: 1,
    rulesetVersion: ruleset.version,
    years: pricedYears,
    totalTaxYen,
    totalNetYen,
    warnings,
  };
}
