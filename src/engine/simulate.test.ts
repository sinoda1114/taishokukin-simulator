import { describe, expect, it } from "vitest";
import { parseSimulationInput } from "@/lib/parse-input";
import { dcMinimumReceiptAgeFromMonths } from "./dc-age";
import { buildThreePatterns } from "./patterns";
import { defaultRuleset } from "./ruleset";
import { searchReceiptYears } from "./search";
import { earliestDcReceiptAge, resolveBenefitIntervals, simulate } from "./simulate";
import type { BenefitInput, SimulationInput } from "./types";

const birth = { year: 1965, month: 4 };

function input(
  benefits: BenefitInput[],
  ruleMode: SimulationInput["ruleMode"] = "auto",
): SimulationInput {
  return { schemaVersion: 1, birthYearMonth: birth, ruleMode, benefits };
}

const company30: BenefitInput = {
  id: "company",
  kind: "company",
  incomeYen: 20_000_000,
  intervals: [{ start: { year: 2001, month: 1 }, end: { year: 2030, month: 12 } }],
  receiptYear: 2030,
};

const dc20: BenefitInput = {
  id: "dc",
  kind: "dc",
  incomeYen: 10_000_000,
  intervals: [{ start: { year: 2011, month: 1 }, end: { year: 2030, month: 12 } }],
  receiptYear: 2030,
};

describe("T1-T4 video restatement", () => {
  it("T1 same-year lump is 1,861,869 yen", () => {
    const result = simulate(input([company30, dc20]));
    expect(result.years).toHaveLength(1);
    const year = result.years[0];
    expect(year.taxableYen).toBe(7_500_000);
    expect(year.incomeTaxYen).toBe(1_089_000);
    expect(year.reconstructionTaxYen).toBe(22_869);
    expect(year.residentTaxYen).toBe(750_000);
    expect(year.totalTaxYen).toBe(1_861_869);
    expect(result.totalTaxYen).toBe(1_861_869);
    const national = year.steps.find((step) => step.code === "national");
    expect(national?.substituted).toContain("23%");
    expect(national?.substituted).toContain("速算控除");
    expect(year.steps.find((step) => step.code === "income")?.substituted).toContain("会社退職金（2030年）");
    expect(year.steps.find((step) => step.code === "periods")?.substituted).toContain("2001年1月〜2030年12月");
  });

  it("T2 company 2030 then DC 2035 is 1,368,544 yen", () => {
    const result = simulate(
      input([
        company30,
        { ...dc20, receiptYear: 2035 },
      ]),
    );
    expect(result.years[0].totalTaxYen).toBe(405_702);
    expect(result.years[1].deductionAfterAdjustmentYen).toBe(800_000);
    expect(result.years[1].taxableYen).toBe(4_600_000);
    expect(result.years[1].totalTaxYen).toBe(962_842);
    expect(result.totalTaxYen).toBe(1_368_544);
  });

  it("T3 DC 2025 then company 2030 under pre-2026 4-year window is 556,752 yen", () => {
    const result = simulate(
      input(
        [
          { ...dc20, intervals: [{ start: { year: 2006, month: 1 }, end: { year: 2025, month: 12 } }], receiptYear: 2025 },
          company30,
        ],
        "pre_2026",
      ),
    );
    expect(result.years[1].overlapYears).toBe(0);
    expect(result.years[0].totalTaxYen).toBe(151_050);
    expect(result.years[1].totalTaxYen).toBe(405_702);
    expect(result.totalTaxYen).toBe(556_752);
  });

  it.each(["auto", "post_2026"] as const)(
    "T4 DC 2025 then company 2030 keeps the 4-year window under %s and is 556,752 yen",
    (ruleMode) => {
      const result = simulate(
        input(
          [
            { ...dc20, intervals: [{ start: { year: 2006, month: 1 }, end: { year: 2025, month: 12 } }], receiptYear: 2025 },
            company30,
          ],
          ruleMode,
        ),
      );
      expect(result.years[1].overlapYears).toBe(0);
      expect(result.years[1].totalTaxYen).toBe(405_702);
      expect(result.totalTaxYen).toBe(556_752);
    },
  );
});

describe("deemed service and N-benefit cases", () => {
  it("T5: DC 5M / 20 years is deemed 12 years before overlapping the company lump", () => {
    const result = simulate(
      input([
        {
          ...dc20,
          incomeYen: 5_000_000,
          intervals: [{ start: { year: 2007, month: 1 }, end: { year: 2026, month: 12 } }],
          receiptYear: 2026,
        },
        {
          ...company30,
          intervals: [{ start: { year: 2002, month: 1 }, end: { year: 2031, month: 12 } }],
          receiptYear: 2031,
        },
      ]),
    );
    expect(result.years[1].overlapYears).toBe(12);
    expect(result.years[1].notes.some((n) => n.includes("みなし勤続12年"))).toBe(true);
    expect(result.years[1].deductionAfterAdjustmentYen).toBe(10_200_000);
    expect(result.years[1].totalTaxYen).toBe(1_054_102);
  });

  it("T9: later company has 0 overlap after pre-adjustment deemed service on DC", () => {
    const result = simulate(
      input(
        [
          {
            id: "company1",
            kind: "company",
            incomeYen: 13_000_000,
            intervals: [{ start: { year: 2000, month: 1 }, end: { year: 2022, month: 12 } }],
            receiptYear: 2022,
          },
          {
            id: "dc",
            kind: "dc",
            incomeYen: 5_000_000,
            intervals: [
              { start: { year: 2000, month: 1 }, end: { year: 2022, month: 12 } },
              { start: { year: 2032, month: 1 }, end: { year: 2036, month: 12 } },
            ],
            receiptYear: 2036,
          },
          {
            id: "company2",
            kind: "company",
            incomeYen: 8_000_000,
            intervals: [{ start: { year: 2023, month: 1 }, end: { year: 2042, month: 12 } }],
            receiptYear: 2042,
          },
        ],
        "post_2026",
      ),
    );
    const last = result.years[2];
    expect(last.overlapYears).toBe(0);
    expect(last.taxableYen).toBe(0);
    expect(last.totalTaxYen).toBe(0);
  });

  it("T12: company 8M / 35 years is deemed 20 years and DC tax is 0", () => {
    const result = simulate(
      input([
        {
          id: "company",
          kind: "company",
          incomeYen: 8_000_000,
          intervals: [{ start: { year: 1991, month: 1 }, end: { year: 2025, month: 12 } }],
          receiptYear: 2025,
        },
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          intervals: [
            { start: { year: 2001, month: 1 }, end: { year: 2025, month: 12 } },
            { start: { year: 2026, month: 1 }, end: { year: 2030, month: 12 } },
          ],
          receiptYear: 2030,
        },
      ]),
    );
    expect(result.years[0].totalTaxYen).toBe(0);
    expect(result.years[1].overlapYears).toBe(10);
    expect(result.years[1].deductionAfterAdjustmentYen).toBe(11_000_000);
    expect(result.years[1].totalTaxYen).toBe(0);
  });

  it("judges a same-year company + DC pair as one prior lump from the earliest start", () => {
    const result = simulate(
      input([
        {
          id: "company1",
          kind: "company",
          incomeYen: 15_000_000,
          intervals: [{ start: { year: 2009, month: 1 }, end: { year: 2028, month: 12 } }],
          receiptYear: 2028,
        },
        {
          id: "dc",
          kind: "dc",
          incomeYen: 1_000_000,
          intervals: [{ start: { year: 1999, month: 1 }, end: { year: 2018, month: 12 } }],
          receiptYear: 2028,
        },
        {
          id: "company2",
          kind: "company",
          incomeYen: 20_000_000,
          intervals: [{ start: { year: 1999, month: 1 }, end: { year: 2031, month: 12 } }],
          receiptYear: 2031,
        },
      ]),
    );
    const later = result.years[1];
    expect(later.overlapYears).toBe(30);
    expect(later.totalTaxYen).toBe(2_347_372);
    expect(later.notes).toHaveLength(1);
    expect(later.notes[0]).toContain("一般・DC");
  });
});

describe("lookback windows (Enforcement Order art. 70(1)(ii))", () => {
  const dcAt = (receiptYear: number): BenefitInput => ({
    id: "dc",
    kind: "dc",
    incomeYen: 10_000_000,
    intervals: [{ start: { year: 2001, month: 1 }, end: { year: 2020, month: 12 } }],
    receiptYear,
  });
  const companyAt = (receiptYear: number): BenefitInput => ({ ...company30, receiptYear });

  it.each([
    { dcYear: 2022, companyYear: 2026, overlapYears: 20 },
    { dcYear: 2021, companyYear: 2026, overlapYears: 0 },
    { dcYear: 2025, companyYear: 2029, overlapYears: 20 },
    { dcYear: 2025, companyYear: 2030, overlapYears: 0 },
    { dcYear: 2025, companyYear: 2034, overlapYears: 0 },
    { dcYear: 2026, companyYear: 2031, overlapYears: 20 },
    { dcYear: 2026, companyYear: 2035, overlapYears: 20 },
    { dcYear: 2026, companyYear: 2036, overlapYears: 0 },
  ])("DC $dcYear then company $companyYear overlaps $overlapYears years", (c) => {
    const result = simulate({
      schemaVersion: 1,
      ruleMode: "auto",
      benefits: [dcAt(c.dcYear), companyAt(c.companyYear)],
    });
    expect(result.years[1].overlapYears).toBe(c.overlapYears);
  });

  it("uses 4 years for every prior when the pre-2026 rule is fixed", () => {
    const result = simulate(input([dcAt(2026), companyAt(2031)], "pre_2026"));
    expect(result.years[1].overlapYears).toBe(0);
  });

  const company = (id: string, start: number, receiptYear: number, incomeYen: number): BenefitInput => ({
    id,
    kind: "company",
    incomeYen,
    intervals: [{ start: { year: start, month: 1 }, end: { year: receiptYear, month: 12 } }],
    receiptYear,
  });
  const smallDc = (receiptYear: number): BenefitInput => ({
    id: "dc",
    kind: "dc",
    incomeYen: 3_000_000,
    intervals: [{ start: { year: 2018, month: 1 }, end: { year: receiptYear, month: 12 } }],
    receiptYear,
  });

  it("extends the 9-year window to a company lump when a DC lump triggers it", () => {
    const withDc = simulate({
      schemaVersion: 1,
      ruleMode: "auto",
      benefits: [
        company("first", 2000, 2027, 15_000_000),
        smallDc(2028),
        company("last", 2005, 2034, 20_000_000),
      ],
    });
    expect(withDc.years[2].overlapYears).toBe(23);
    expect(withDc.years[2].totalTaxYen).toBe(1_878_610);

    const withoutDc = simulate({
      schemaVersion: 1,
      ruleMode: "auto",
      benefits: [company("first", 2000, 2027, 15_000_000), company("last", 2005, 2034, 20_000_000)],
    });
    expect(withoutDc.years[1].overlapYears).toBe(0);
  });

  it("ignores a prior row with 0 yen because no lump was paid", () => {
    const companies = [
      company("first", 2000, 2027, 15_000_000),
      company("last", 2005, 2034, 20_000_000),
    ];
    const run = (benefits: BenefitInput[]) =>
      simulate({ schemaVersion: 1, ruleMode: "auto", benefits }).totalTaxYen;
    expect(run([...companies, { ...smallDc(2028), incomeYen: 0 }])).toBe(run(companies));
    expect(run([...companies, { ...smallDc(2027), incomeYen: 0 }])).toBe(run(companies));
  });

  it("keeps a pre-2026 company lump at 4 years even when a DC lump triggers 9 years", () => {
    const result = simulate({
      schemaVersion: 1,
      ruleMode: "auto",
      benefits: [
        company("first", 1998, 2025, 15_000_000),
        smallDc(2028),
        company("last", 2003, 2032, 20_000_000),
      ],
    });
    expect(result.years[2].overlapYears).toBe(7);
  });

  it("looks back 19 years for every prior when the current year includes a DC lump", () => {
    const at = (receiptYear: number) =>
      simulate({
        schemaVersion: 1,
        ruleMode: "auto",
        benefits: [company30, { ...dc20, receiptYear }],
      }).years[1].overlapYears;
    expect(at(2049)).toBe(20);
    expect(at(2050)).toBe(0);
  });
});

describe("short tenure and F2 / search", () => {
  it("does not extend DC service past the receipt year", () => {
    const intervals = resolveBenefitIntervals(
      {
        id: "dc",
        kind: "dc",
        incomeYen: 10_000_000,
        serviceYears: 20,
        receiptYear: 2030,
        contributionEndAge: 70,
      },
      birth,
    );
    expect(intervals[0]?.end).toEqual({ year: 2030, month: 12 });
  });

  it("does not emit tax for tenure of 5 years or less", () => {
    const result = simulate(
      input([
        {
          id: "short",
          kind: "company",
          incomeYen: 3_000_000,
          serviceYears: 2,
          receiptYear: 2030,
        },
      ]),
    );
    expect(result.years[0].status).toBe("tenure_out_of_scope");
    expect(result.years[0].totalTaxYen).toBeNull();
    expect(result.totalTaxYen).toBeNull();
  });

  it("builds three patterns only for company + DC", () => {
    const patterns = buildThreePatterns(input([company30, dc20]), 2025);
    expect(patterns).not.toBeNull();
    expect(patterns?.map((p) => p.kind)).toEqual([
      "simultaneous",
      "company_first",
      "dc_first",
    ]);
    expect(buildThreePatterns(input([company30]), 2025)).toBeNull();
  });

  it("searches DC years 60-75 and picks a minimum-tax year", () => {
    const result = searchReceiptYears(
      input([
        company30,
        { ...dc20, optimizeReceiptYear: true },
      ]),
      2025,
    );
    expect(result.best).not.toBeNull();
    expect(result.combinationCount).toBe(16);
    expect(result.best?.result.totalTaxYen).toBeLessThan(1_861_869);
  });

  it("does not slide simple-input service periods when searching receipt years", () => {
    const result = searchReceiptYears(
      input([
        {
          id: "company",
          kind: "company",
          incomeYen: 20_000_000,
          serviceYears: 30,
          receiptYear: 2030,
        },
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          serviceYears: 20,
          receiptYear: 2030,
          optimizeReceiptYear: true,
        },
      ]),
      2025,
    );
    const at2035 = result.hits.find((h) => h.receiptYears.dc === 2035);
    const at2040 = result.hits.find((h) => h.receiptYears.dc === 2040);
    expect(at2035?.result.totalTaxYen).toBe(1_368_544);
    expect(at2040?.result.totalTaxYen).toBe(1_368_544);
  });

  it("counts a simple-input DC only up to the receipt year when the search moves it earlier", () => {
    const dc: BenefitInput = {
      id: "dc",
      kind: "dc",
      incomeYen: 10_000_000,
      serviceYears: 20,
      receiptYear: 2030,
      optimizeReceiptYear: true,
    };
    const at2025 = (benefit: BenefitInput) =>
      searchReceiptYears(input([company30, benefit]), 2025).hits.find((hit) => hit.receiptYears.dc === 2025)?.result;
    expect(at2025(dc)?.years[0].serviceYears).toBe(15);
    expect(at2025(dc)?.totalTaxYen).toBe(710_354);
    const endedAt60 = at2025({ ...dc, contributionEndAge: 60 });
    expect(endedAt60?.years[0].serviceYears).toBe(20);
    expect(endedAt60?.totalTaxYen).toBe(556_752);
  });

  it("starts the DC search at the deferred age when membership is under 10 years", () => {
    const result = searchReceiptYears(
      input([
        company30,
        {
          id: "dc",
          kind: "dc",
          incomeYen: 5_000_000,
          serviceYears: 8,
          receiptYear: 2030,
          optimizeReceiptYear: true,
        },
      ]),
      2025,
    );
    expect(Math.min(...result.hits.map((hit) => hit.receiptYears.dc))).toBe(2028);
    expect(result.combinationCount).toBe(13);
  });

  it("does not allocate a full cartesian when several DCs are optimized", () => {
    const dc = (id: string): BenefitInput => ({
      id,
      kind: "dc",
      incomeYen: 5_000_000,
      serviceYears: 20,
      receiptYear: 2030,
      optimizeReceiptYear: true,
    });
    const result = searchReceiptYears(input([dc("a"), dc("b"), dc("c")]), 2025);
    expect(result.combinationCount).toBe(16 * 16 * 16);
    expect(result.truncated).toBe(true);
    expect(result.variedBenefitIds).toEqual(["a"]);
    expect(result.hits.length).toBeLessThanOrEqual(16);
    expect(new Set(result.hits.map((h) => h.receiptYears.a)).size).toBeGreaterThan(1);
    expect(result.hits.every((h) => h.receiptYears.b === 2030 && h.receiptYears.c === 2030)).toBe(
      true,
    );
  });

  it("does not expand every benefit when optimized DCs share an id", () => {
    const dc = {
      id: "a",
      kind: "dc" as const,
      incomeYen: 5_000_000,
      serviceYears: 20,
      receiptYear: 2030,
      optimizeReceiptYear: true,
    };
    const result = searchReceiptYears(input([dc, { ...dc }, { ...dc }]), 2025);
    expect(result.truncated).toBe(true);
    expect(result.variedBenefitIds).toEqual(["a"]);
    expect(result.hits.length).toBeLessThanOrEqual(16);
  });

  it("keeps a one-year candidate when other axes are pinned to the input year", () => {
    const ruleset = { ...defaultRuleset, dcReceiptAgeMax: 62 };
    const long = (id: string): BenefitInput => ({
      id,
      kind: "dc",
      incomeYen: 5_000_000,
      serviceYears: 20,
      receiptYear: 2027,
      optimizeReceiptYear: true,
    });
    const single: BenefitInput = {
      id: "single",
      kind: "dc",
      incomeYen: 5_000_000,
      serviceYears: 6,
      receiptYear: 2025,
      optimizeReceiptYear: true,
    };
    const result = searchReceiptYears(
      input([long("a"), long("b"), long("c"), long("d"), long("e"), long("f"), single]), 2025,
      ruleset,
    );
    expect(result.combinationCount).toBe(3 ** 6);
    expect(result.truncated).toBe(true);
    expect(result.variedBenefitIds).toEqual(["a"]);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.every((hit) => hit.receiptYears.single === 2027)).toBe(true);
    expect(result.hits.every((hit) => hit.receiptYears.b === 2027 && hit.receiptYears.f === 2027)).toBe(
      true,
    );
  });

  it("does not tax a DC year before the floor of contribution cut off at that year", () => {
    const dc = {
      id: "dc",
      kind: "dc" as const,
      incomeYen: 5_000_000,
      intervals: [{ start: { year: 2018, month: 1 }, end: { year: 2023, month: 6 } }],
      receiptYear: 2030,
      contributionEndAge: 62,
      optimizeReceiptYear: true,
    };
    const searched = searchReceiptYears(input([company30, dc]), 2025);
    expect(searched.hits.some((hit) => hit.receiptYears.dc === 2025)).toBe(false);
    expect(searched.hits.some((hit) => hit.result.totalTaxYen === 1_237_074)).toBe(false);
    const patterns = buildThreePatterns(input([company30, dc]), 2025);
    const first = patterns?.find((pattern) => pattern.kind === "dc_first");
    expect(first?.omittedReason).toBeUndefined();
    expect(first?.input.benefits.find((benefit) => benefit.kind === "dc")?.receiptYear).toBe(2026);
    expect(first?.result?.totalTaxYen).not.toBe(1_237_074);
    expect(first?.result?.totalTaxYen).not.toBeNull();
  });
});

describe("receipt years that have already passed", () => {
  const dcInput = (receiptYear: number, optimizeReceiptYear: boolean, id = "dc"): BenefitInput => ({
    id,
    kind: "dc",
    incomeYen: 10_000_000,
    serviceYears: 20,
    receiptYear,
    optimizeReceiptYear,
  });
  const companyAt = (receiptYear: number): BenefitInput => ({ ...company30, receiptYear });

  it("searches from the current year, which stays selectable", () => {
    const result = searchReceiptYears(input([company30, dcInput(2025, true)]), 2026);
    expect(result.combinationCount).toBe(15);
    expect(Math.min(...result.hits.map((hit) => hit.receiptYears.dc))).toBe(2026);
    expect(result.best?.receiptYears.dc).toBe(2031);
    expect(result.best?.result.totalTaxYen).toBe(1_368_544);
  });

  it("has no candidate once the last eligible year has passed", () => {
    const result = searchReceiptYears(input([company30, dcInput(2025, true)]), 2041);
    expect(result.hits).toEqual([]);
    expect(result.best).toBeNull();
  });

  it("does not pin another optimized DC to a past year when the search is truncated", () => {
    const result = searchReceiptYears(
      input([dcInput(2025, true, "a"), dcInput(2025, true, "b"), dcInput(2025, true, "c")]),
      2026,
    );
    expect(result.truncated).toBe(true);
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits.every((hit) => Object.values(hit.receiptYears).every((year) => year >= 2026))).toBe(true);
  });

  it("starts the DC-first pattern in the current year", () => {
    const patterns = buildThreePatterns(input([company30, dcInput(2025, true)]), 2026);
    const first = patterns?.find((pattern) => pattern.kind === "dc_first");
    expect(first?.omittedReason).toBeUndefined();
    expect(first?.input.benefits[1].receiptYear).toBe(2026);
  });

  it("omits patterns that would move the DC into a past year", () => {
    const patterns = buildThreePatterns(input([companyAt(2025), dcInput(2025, true)]), 2026);
    const byKind = Object.fromEntries((patterns ?? []).map((pattern) => [pattern.kind, pattern]));
    expect(byKind.simultaneous.result).toBeUndefined();
    expect(byKind.simultaneous.omittedReason).toContain("2025年は過ぎている");
    expect(byKind.dc_first.result).toBeUndefined();
    expect(byKind.company_first.input.benefits[1].receiptYear).toBe(2026);
    expect(byKind.company_first.result?.totalTaxYen).not.toBeNull();
  });

  it("offers no patterns for a DC already received in a past year", () => {
    expect(buildThreePatterns(input([company30, dcInput(2025, false)]), 2026)).toBeNull();
    expect(buildThreePatterns(input([company30, dcInput(2026, false)]), 2026)).toHaveLength(3);
  });
});

describe("service months that cannot count", () => {
  const dcTo = (endYear: number): BenefitInput => ({
    id: "dc",
    kind: "dc",
    incomeYen: 20_000_000,
    intervals: [{ start: { year: 2005, month: 1 }, end: { year: endYear, month: 12 } }],
    receiptYear: 2026,
  });

  it("ignores months after the receipt year and says so", () => {
    const late = simulate(input([dcTo(2035)]));
    expect(late.years[0].serviceYears).toBe(22);
    expect(late.totalTaxYen).toBe(1_175_782);
    expect(late.totalTaxYen).toBe(simulate(input([dcTo(2026)])).totalTaxYen);
    expect(late.warnings.some((warning) => warning.code === "service_after_receipt_dc")).toBe(true);
    expect(
      simulate(input([dcTo(2026)])).warnings.some((warning) => warning.code === "service_after_receipt_dc"),
    ).toBe(false);
  });

  it("gives no tax when the whole period is after the receipt year", () => {
    const result = simulate(
      input([{ ...company30, receiptYear: 2026, intervals: [{ start: { year: 2027, month: 1 }, end: { year: 2040, month: 12 } }] }]),
    );
    expect(result.totalTaxYen).toBeNull();
  });

  it.each([
    { serviceYears: 10, receiptYear: 2040 },
    { serviceYears: 6, receiptYear: 2036 },
  ])("skips DC years before contributions start ($serviceYears years to $receiptYear)", (dcYears) => {
    const start = dcYears.receiptYear - dcYears.serviceYears + 1;
    const base = input([
      { ...company30, receiptYear: 2026 },
      { id: "dc", kind: "dc", incomeYen: 10_000_000, optimizeReceiptYear: true, ...dcYears },
    ]);
    const searched = searchReceiptYears(base, 2026);
    expect(searched.best).not.toBeNull();
    expect(searched.hits.every((hit) => hit.receiptYears.dc >= start)).toBe(true);
    const patterns = buildThreePatterns(base, 2026);
    expect(patterns?.find((pattern) => pattern.kind === "simultaneous")?.omittedReason).toContain("拠出期間がありません");
  });

  it("still searches when another benefit's period is entirely after its receipt year", () => {
    const later = { ...company30, receiptYear: 2026, intervals: [{ start: { year: 2027, month: 1 }, end: { year: 2040, month: 12 } }] };
    const base = input([later, { ...dc20, optimizeReceiptYear: true }]);
    expect(searchReceiptYears(base, 2026).best).toBeNull();
    expect(() => buildThreePatterns(base, 2026)).not.toThrow();
  });

  it("places a simple-input DC before the contribution end, not before the receipt", () => {
    const dc: BenefitInput = {
      id: "dc",
      kind: "dc",
      incomeYen: 10_000_000,
      serviceYears: 20,
      receiptYear: 2030,
      contributionEndAge: 60,
    };
    expect(resolveBenefitIntervals(dc, birth)).toEqual([
      { start: { year: 2006, month: 1 }, end: { year: 2025, month: 12 } },
    ]);
  });

  it("does not let a 0 yen row change the tax of the same year", () => {
    const company: BenefitInput = {
      id: "company",
      kind: "company",
      incomeYen: 20_000_000,
      serviceYears: 10,
      receiptYear: 2030,
    };
    const unpaid = (serviceYears: number, receiptYear = 2030): BenefitInput => ({
      id: "extra",
      kind: "other",
      incomeYen: 0,
      serviceYears,
      receiptYear,
      disability: true,
    });
    expect(simulate(input([company])).totalTaxYen).toBe(2_029_284);
    expect(simulate(input([company, unpaid(40)])).totalTaxYen).toBe(2_029_284);
    expect(simulate(input([company, unpaid(3)])).totalTaxYen).toBe(2_029_284);
    expect(simulate(input([company, unpaid(3, 2032)])).totalTaxYen).toBe(2_029_284);
  });

  it("rejects a reversed interval even when another interval covers it", () => {
    const reversed = { start: { year: 2015, month: 1 }, end: { year: 2010, month: 1 } };
    expect(() =>
      simulate(input([{ ...company30, intervals: [...(company30.intervals ?? []), reversed] }])),
    ).toThrow("終了が開始より前");
    expect(() =>
      parseSimulationInput(input([{ ...company30, intervals: [...(company30.intervals ?? []), reversed] }])),
    ).toThrow();
  });
});

describe("receipt age and contribution end", () => {
  it("does not tax a DC receipt under the eligible age", () => {
    const result = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          serviceYears: 20,
          receiptYear: 2024,
        },
      ]),
    );
    expect(result.years[0]?.status).toBe("receipt_ineligible");
    expect(result.totalTaxYen).toBeNull();
  });

  it("does not raise the DC start age by ceiling fractional membership months", () => {
    expect(dcMinimumReceiptAgeFromMonths(90, defaultRuleset)).toBe(62);
    expect(dcMinimumReceiptAgeFromMonths(13, defaultRuleset)).toBe(65);
    expect(dcMinimumReceiptAgeFromMonths(119, defaultRuleset)).toBe(61);
    expect(dcMinimumReceiptAgeFromMonths(96, defaultRuleset)).toBe(61);
    expect(dcMinimumReceiptAgeFromMonths(120, defaultRuleset)).toBe(60);
    const early = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          intervals: [{ start: { year: 2012, month: 1 }, end: { year: 2019, month: 6 } }],
          receiptYear: 2026,
        },
      ]),
    );
    expect(early.years[0]?.status).toBe("receipt_ineligible");
    expect(early.totalTaxYen).toBeNull();
    expect(early.warnings.some((warning) => warning.message.includes("62歳から"))).toBe(true);
    const allowed = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          intervals: [{ start: { year: 2012, month: 1 }, end: { year: 2019, month: 6 } }],
          receiptYear: 2027,
        },
      ]),
    );
    expect(allowed.years[0]?.status).toBe("ok");
    expect(allowed.years[0]?.serviceYears).toBe(8);
    expect(allowed.totalTaxYen).not.toBeNull();
  });

  it("keeps the other year's tax and does not treat an ineligible receipt as a prior", () => {
    const company = {
      id: "company",
      kind: "company" as const,
      incomeYen: 20_000_000,
      serviceYears: 30,
      receiptYear: 2025,
    };
    const dc = {
      id: "dc",
      kind: "dc" as const,
      incomeYen: 10_000_000,
      serviceYears: 20,
      receiptYear: 2024,
    };
    const alone = simulate(input([company]));
    const result = simulate(input([company, dc]));
    const blocked = result.years.find((year) => year.year === 2024);
    const kept = result.years.find((year) => year.year === 2025);
    expect(alone.totalTaxYen).toBe(405_702);
    expect(blocked?.status).toBe("receipt_ineligible");
    expect(blocked?.totalTaxYen).toBeNull();
    expect(kept?.status).toBe("ok");
    expect(kept?.totalTaxYen).toBe(405_702);
    expect(kept?.deductionAfterAdjustmentYen).toBe(15_000_000);
    expect(kept?.notes.some((note) => note.includes("DC"))).toBe(false);
    expect(result.totalTaxYen).toBe(405_702);

    const laterCompany = {
      id: "company",
      kind: "company" as const,
      incomeYen: 8_000_000,
      serviceYears: 20,
      receiptYear: 2030,
    };
    const later = simulate(input([laterCompany, dc]));
    expect(simulate(input([laterCompany])).totalTaxYen).toBe(0);
    expect(later.years.find((year) => year.year === 2030)?.totalTaxYen).toBe(0);

    const sameYearCompany = { ...company, receiptYear: 2024 };
    const sameYear = simulate(input([sameYearCompany, { ...dc, receiptYear: 2024 }]));
    expect(sameYear.years).toHaveLength(1);
    expect(sameYear.years[0]?.status).toBe("ok");
    expect(sameYear.years[0]?.benefitIds).toEqual(["company"]);
    expect(sameYear.years[0]?.totalTaxYen).toBe(simulate(input([sameYearCompany])).totalTaxYen);
    expect(sameYear.warnings.some((warning) => warning.code === "receipt_ineligible")).toBe(true);
  });

  it("does not extend DC contributions past the receipt year", () => {
    const withLateEnd = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          serviceYears: 20,
          receiptYear: 2030,
          contributionEndAge: 70,
        },
      ]),
    );
    const plain = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          serviceYears: 20,
          receiptYear: 2030,
        },
      ]),
    );
    expect(withLateEnd.totalTaxYen).toBe(plain.totalTaxYen);
    expect(withLateEnd.warnings.some((warning) => warning.message.includes("受取年を超える拠出"))).toBe(true);
  });

  it("states the extra membership and deduction when contribution ends by the receipt age", () => {
    const result = simulate(
      input([
        {
          id: "dc",
          kind: "dc",
          incomeYen: 10_000_000,
          intervals: [{ start: { year: 2011, month: 1 }, end: { year: 2020, month: 12 } }],
          receiptYear: 2030,
          contributionEndAge: 65,
        },
      ]),
    );
    expect(result.years[0]?.serviceYears).toBe(20);
    expect(result.years[0]?.statutoryDeductionYen).toBe(8_000_000);
    expect(result.warnings.some((warning) => warning.message.includes("見込み受取額は固定"))).toBe(true);
  });

  it("does not extend a DC across a gap when the search and patterns reuse resolved periods", () => {
    const dc: BenefitInput = {
      id: "dc",
      kind: "dc",
      incomeYen: 20_000_000,
      intervals: [
        { start: { year: 2000, month: 1 }, end: { year: 2010, month: 12 } },
        { start: { year: 2030, month: 1 }, end: { year: 2040, month: 12 } },
      ],
      receiptYear: 2026,
      contributionEndAge: 60,
    };
    const direct = simulate(input([dc]));
    expect(direct.years[0]?.serviceYears).toBe(11);
    expect(searchReceiptYears(input([dc]), 2026).best?.result.totalTaxYen).toBe(direct.totalTaxYen);

    const patterns = buildThreePatterns(input([{ ...company30, receiptYear: 2026 }, dc]), 2026);
    const same = patterns?.find((pattern) => pattern.kind === "simultaneous");
    const both = simulate(input([{ ...company30, receiptYear: 2026 }, dc]));
    expect(same?.result?.totalTaxYen).toBe(both.totalTaxYen);
  });

  it("finds the first receipt age from the periods that end by that age", () => {
    const dc: BenefitInput = {
      id: "dc",
      kind: "dc",
      incomeYen: 10_000_000,
      intervals: [{ start: { year: 2020, month: 1 }, end: { year: 2029, month: 12 } }],
      receiptYear: 2025,
    };
    // 60歳(2025年)で6年、61歳で7年、62歳で8年。62歳から受け取れる。
    expect(earliestDcReceiptAge(dc, birth)).toBe(62);
    expect(simulate(input([{ ...dc, receiptYear: 2026 }])).totalTaxYen).toBeNull();
    expect(simulate(input([{ ...dc, receiptYear: 2027 }])).totalTaxYen).not.toBeNull();
  });

  it("keeps a year uncalculated when the only paid benefit is blocked and a zero-yen one is added", () => {
    const blocked: BenefitInput = {
      id: "dc",
      kind: "dc",
      incomeYen: 10_000_000,
      serviceYears: 3,
      receiptYear: 2025,
    };
    const empty: BenefitInput = {
      id: "company",
      kind: "company",
      incomeYen: 0,
      serviceYears: 30,
      receiptYear: 2025,
    };
    const result = simulate(input([blocked, empty]));
    expect(result.years[0]?.status).toBe("receipt_ineligible");
    expect(result.totalTaxYen).toBeNull();
  });
});
