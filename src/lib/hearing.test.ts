import { describe, expect, it } from "vitest";
import { defaultInput } from "./default-input";
import { birthYearBounds } from "./field-ranges";
import {
  answersFromInput,
  hearingGoalChange,
  hearingStepForErrors,
  inputFromAnswers,
  nextHearingStep,
  parseDraft,
  prevHearingStep,
  visibleHearingSteps,
} from "./hearing";
import { parseSimulationInput } from "./parse-input";
import { buildThreePatterns, simulate } from "@/engine";

function slot(incomeYen: number, serviceYears: number, receiptAge: number) {
  return { incomeYen, serviceYears, receiptAge };
}

describe("hearing steps", () => {
  it("skips DC details when there is no DC", () => {
    const flags = { hasCompany: true, hasDc: false };
    expect(visibleHearingSteps(flags)).toEqual([
      "birth",
      "hasCompany",
      "company",
      "hasDc",
      "hasExtra",
    ]);
    expect(nextHearingStep("hasDc", flags)).toBe("hasExtra");
    expect(nextHearingStep("hasExtra", flags)).toBe("done");
    expect(prevHearingStep("hasExtra", flags)).toBe("hasDc");
  });

  it("asks DC details when there is a DC", () => {
    const flags = { hasCompany: true, hasDc: true };
    expect(nextHearingStep("hasDc", flags)).toBe("dc");
    expect(nextHearingStep("goal", flags)).toBe("done");
    expect(prevHearingStep("birth", flags)).toBeNull();
    expect(nextHearingStep("birth", flags)).toBe("hasCompany");
    expect(nextHearingStep("hasCompany", flags)).toBe("company");
  });

  it("skips company amounts when there is no company retirement", () => {
    const flags = { hasCompany: false, hasDc: true };
    expect(visibleHearingSteps(flags)).toEqual(["birth", "hasCompany", "hasDc", "dc", "hasExtra"]);
    expect(nextHearingStep("hasExtra", flags)).toBe("done");
    expect(nextHearingStep("hasCompany", flags)).toBe("hasDc");
    expect(prevHearingStep("hasDc", flags)).toBe("hasCompany");
  });
});

describe("hearing mapping", () => {
  it("round-trips the sample input used for skip", () => {
    const answers = answersFromInput(defaultInput);
    expect(answers.company).toEqual(slot(20_000_000, 30, 60));
    expect(answers.dc).toEqual(slot(10_000_000, 20, 60));
    expect(answers.hasExtra).toBe(false);
    expect(answers.goal).toBe("sequence");
    const next = inputFromAnswers(answers);
    expect(next).toEqual(defaultInput);
    expect(simulate(parseSimulationInput(next)).totalTaxYen).toBe(1_861_869);
  });

  it("drops DC and aligns years for simultaneous company-only", () => {
    const input = inputFromAnswers({
      birthYear: 1965,
      birthMonth: 4,
      company: slot(20_000_000, 30, 65),
      dc: null,
      hasExtra: false,
      goal: "simultaneous",
    });
    expect(input.benefits).toHaveLength(1);
    expect(input.benefits[0]?.kind).toBe("company");
  });

  it("does not overwrite either age unless the draft says they are the same", () => {
    const input = inputFromAnswers({
      birthYear: 1965,
      birthMonth: 4,
      company: slot(20_000_000, 30, 61),
      dc: slot(10_000_000, 20, 62),
      hasExtra: false,
      goal: "simultaneous",
    });
    expect(input.benefits.find((b) => b.kind === "company")?.receiptYear).toBe(2026);
    expect(input.benefits.find((b) => b.kind === "dc")?.receiptYear).toBe(2027);
  });

  it("uses the one age written onto both benefits", () => {
    const input = inputFromAnswers({
      birthYear: 1965,
      birthMonth: 4,
      company: slot(20_000_000, 30, 62),
      dc: slot(10_000_000, 20, 62),
      hasExtra: false,
      goal: "simultaneous",
    });
    expect(input.benefits.find((b) => b.kind === "company")?.receiptYear).toBe(2027);
    expect(input.benefits.find((b) => b.kind === "dc")?.receiptYear).toBe(2027);
    expect(input.benefits.find((b) => b.kind === "dc")?.optimizeReceiptYear).toBe(false);
  });

  it("keeps year-month intervals when the hearing years are unchanged", () => {
    const intervals = [
      { start: { year: 2006, month: 1 }, end: { year: 2015, month: 12 } },
      { start: { year: 2018, month: 1 }, end: { year: 2022, month: 12 } },
    ];
    const previous = {
      ...defaultInput,
      benefits: defaultInput.benefits.map((benefit) =>
        benefit.kind === "dc" ? { ...benefit, intervals } : benefit,
      ),
    };
    const answers = answersFromInput(previous);
    expect(answers.dc?.serviceYears).toBe(15);
    const next = inputFromAnswers(answers, previous);
    expect(next.benefits.find((benefit) => benefit.kind === "dc")?.intervals).toEqual(intervals);
  });

  it("drops intervals only when the hearing year count changes", () => {
    const intervals = [
      { start: { year: 2006, month: 1 }, end: { year: 2015, month: 12 } },
      { start: { year: 2018, month: 1 }, end: { year: 2022, month: 12 } },
    ];
    const previous = {
      ...defaultInput,
      benefits: defaultInput.benefits.map((benefit) =>
        benefit.kind === "dc" ? { ...benefit, intervals } : benefit,
      ),
    };
    const current = answersFromInput(previous);
    const answers = {
      ...current,
      dc: current.dc ? { ...current.dc, serviceYears: 16 } : null,
    };
    const next = inputFromAnswers(answers, previous);
    expect(next.benefits.find((benefit) => benefit.kind === "dc")?.intervals).toBeUndefined();
    expect(next.benefits.find((benefit) => benefit.kind === "dc")?.serviceYears).toBe(16);
  });

  it("appends an extra allowance the user can edit later", () => {
    const input = inputFromAnswers({
      ...answersFromInput(defaultInput),
      hasExtra: true,
    });
    expect(input.benefits.map((b) => b.kind)).toEqual(["company", "dc", "other"]);
  });

  it("keeps edited extra benefits when returning from the form", () => {
    const extra = {
      id: "kept",
      kind: "other" as const,
      incomeYen: 3_000_000,
      serviceYears: 10,
      receiptYear: 2031,
    };
    const input = inputFromAnswers(
      { ...answersFromInput(defaultInput), hasExtra: true },
      { ...defaultInput, benefits: [...defaultInput.benefits, extra] },
    );
    expect(input.benefits.map((b) => b.kind)).toEqual(["company", "dc", "other"]);
    expect(input.benefits[2]).toMatchObject({ id: "kept", incomeYen: 3_000_000 });
  });

  it("drops extra company retirement when the user says there is none", () => {
    const previous = {
      ...defaultInput,
      benefits: [
        ...defaultInput.benefits,
        {
          id: "second-company",
          kind: "company" as const,
          incomeYen: 5_000_000,
          serviceYears: 10,
          receiptYear: 2030,
        },
        {
          id: "kept-other",
          kind: "other" as const,
          incomeYen: 1_000_000,
          serviceYears: 5,
          receiptYear: 2031,
        },
      ],
    };
    const next = inputFromAnswers(
      { ...answersFromInput(previous), company: null, hasExtra: true },
      previous,
    );
    expect(next.benefits.map((benefit) => benefit.kind)).toEqual(["dc", "other"]);
    expect(next.benefits.find((benefit) => benefit.id === "kept-other")?.incomeYen).toBe(1_000_000);
    expect(
      simulate(parseSimulationInput(next)).years.every((year) => !year.kinds.includes("company")),
    ).toBe(true);
  });

  it("drops extra iDeCo when that slot is absent", () => {
    const previous = {
      ...defaultInput,
      benefits: [
        ...defaultInput.benefits,
        {
          id: "second-dc",
          kind: "dc" as const,
          incomeYen: 1_000_000,
          serviceYears: 5,
          receiptYear: 2030,
        },
        {
          id: "kept-other",
          kind: "other" as const,
          incomeYen: 1_000_000,
          serviceYears: 5,
          receiptYear: 2031,
        },
      ],
    };
    const next = inputFromAnswers({ ...answersFromInput(previous), dc: null, hasExtra: true }, previous);
    expect(next.benefits.map((benefit) => benefit.kind)).toEqual(["company", "other"]);
  });

  it("keeps an extra receipt age when the previous input has no birth date", () => {
    const { birthYearMonth: _birth, ...withoutBirth } = defaultInput;
    const previous = {
      ...withoutBirth,
      benefits: [
        ...defaultInput.benefits,
        {
          id: "kept",
          kind: "other" as const,
          incomeYen: 1_000_000,
          serviceYears: 10,
          receiptYear: 2040,
        },
      ],
    };
    const answers = answersFromInput(previous);
    expect(answers.birthYear).toBe(defaultInput.birthYearMonth?.year);
    const next = inputFromAnswers(answers, previous);
    expect(next.benefits.find((benefit) => benefit.id === "kept")?.receiptYear).toBe(2040);
  });

  it("keeps an extra allowance at age 60 when the birth year moves", () => {
    const previous = {
      ...defaultInput,
      benefits: [
        ...defaultInput.benefits,
        {
          id: "kept",
          kind: "other" as const,
          incomeYen: 1_000_000,
          serviceYears: 10,
          receiptYear: 2025,
        },
      ],
    };
    const next = inputFromAnswers({ ...answersFromInput(previous), birthYear: 1966 }, previous);
    expect(next.birthYearMonth).toEqual({ year: 1966, month: 4 });
    expect(next.benefits.find((benefit) => benefit.id === "kept")?.receiptYear).toBe(2026);
  });

  it("keeps an extra that no longer fits a receipt age instead of replacing it", () => {
    const previous = {
      ...defaultInput,
      birthYearMonth: { year: 2139, month: 4 },
      benefits: [
        ...defaultInput.benefits,
        {
          id: "kept",
          kind: "dc" as const,
          incomeYen: 1_000_000,
          serviceYears: 1,
          receiptYear: 2199,
        },
      ],
    };
    const next = inputFromAnswers({ ...answersFromInput(previous), birthYear: 2140 }, previous);
    const kept = next.benefits.find((benefit) => benefit.id === "kept");
    expect(kept?.receiptYear).toBe(2199);
    expect(kept?.incomeYen).toBe(1_000_000);
    expect(next.benefits.some((benefit) => benefit.id === "extra" && benefit.incomeYen === 0)).toBe(false);
  });

  it("raises an extra allowance that was stored under 60", () => {
    const previous = {
      ...defaultInput,
      benefits: [
        ...defaultInput.benefits,
        {
          id: "kept",
          kind: "other" as const,
          incomeYen: 1_000_000,
          serviceYears: 10,
          receiptYear: 2005,
        },
      ],
    };
    const next = inputFromAnswers(answersFromInput(previous), previous);
    expect(next.benefits.find((benefit) => benefit.id === "kept")?.receiptYear).toBe(2025);
  });

  it("keeps a different DC year when the user did not ask for simultaneous", () => {
    const previous = {
      ...defaultInput,
      benefits: defaultInput.benefits.map((benefit) =>
        benefit.kind === "dc"
          ? { ...benefit, receiptYear: 2035, optimizeReceiptYear: false }
          : benefit,
      ),
    };
    const answers = answersFromInput(previous);
    expect(answers.goal).toBe("sequence");
    const next = inputFromAnswers(answers, previous);
    expect(next.benefits.find((benefit) => benefit.kind === "dc")?.receiptYear).toBe(2035);
    expect(simulate(parseSimulationInput(next)).totalTaxYen).toBe(
      simulate(parseSimulationInput(previous)).totalTaxYen,
    );
  });

  describe("a DC already received in a past year", () => {
    const received = {
      ...defaultInput,
      benefits: defaultInput.benefits.map((benefit) =>
        benefit.kind === "dc"
          ? { ...benefit, receiptYear: 2025, optimizeReceiptYear: false }
          : { ...benefit, receiptYear: 2030 },
      ),
    };
    const dcOf = (input: typeof defaultInput) => input.benefits.find((benefit) => benefit.kind === "dc");

    it("stays received after the hearing, so no other year is offered", () => {
      const next = inputFromAnswers(answersFromInput(received), received, 2026);
      expect(next).toEqual(received);
      expect(buildThreePatterns(next, 2026)).toBeNull();
    });

    it("compares other years when the user switches from simultaneous to the order comparison", () => {
      const together = inputFromAnswers(
        { ...answersFromInput(defaultInput), goal: "simultaneous" },
        defaultInput,
        2026,
      );
      expect(answersFromInput(together).goal).toBe("simultaneous");
      const next = inputFromAnswers({ ...answersFromInput(together), goal: "sequence" }, together, 2026);
      expect(dcOf(next)?.optimizeReceiptYear).toBe(true);
    });

    it("does not throw on an interval that ends before it starts", () => {
      const broken = {
        ...received,
        benefits: received.benefits.map((benefit) =>
          benefit.kind === "dc"
            ? {
                ...benefit,
                intervals: [
                  { start: { year: 2001, month: 1 }, end: { year: 2020, month: 12 } },
                  { start: { year: 2024, month: 5 }, end: { year: 2023, month: 1 } },
                ],
              }
            : benefit,
        ),
      };
      expect(() => inputFromAnswers(answersFromInput(broken), broken, 2026)).not.toThrow();
    });

    it("becomes movable once the user picks a year that has not passed", () => {
      const answers = { ...answersFromInput(received), dc: slot(10_000_000, 20, 61) };
      expect(dcOf(inputFromAnswers(answers, received, 2026))?.optimizeReceiptYear).toBe(true);
    });

    it("does not treat a past year as received while the search is on", () => {
      const searching = {
        ...received,
        benefits: received.benefits.map((benefit) =>
          benefit.kind === "dc" ? { ...benefit, optimizeReceiptYear: true } : benefit,
        ),
      };
      const next = inputFromAnswers(answersFromInput(searching), searching, 2026);
      expect(dcOf(next)?.optimizeReceiptYear).toBe(true);
    });
  });

  it("adds an extra stub that does not change tax", () => {
    const previous = inputFromAnswers({
      ...answersFromInput(defaultInput),
      dc: null,
      hasExtra: false,
    });
    const next = inputFromAnswers({ ...answersFromInput(previous), hasExtra: true }, previous);
    expect(next.benefits.map((b) => b.kind)).toEqual(["company", "other"]);
    expect(next.benefits[1]?.incomeYen).toBe(0);
    expect(simulate(parseSimulationInput(next)).totalTaxYen).toBe(
      simulate(parseSimulationInput(previous)).totalTaxYen,
    );
  });

  it("keeps rule mode and disability flags from the previous input", () => {
    const previous = {
      ...defaultInput,
      ruleMode: "pre_2026" as const,
      benefits: defaultInput.benefits.map((benefit) =>
        benefit.kind === "company" ? { ...benefit, disability: true } : benefit,
      ),
    };
    const next = inputFromAnswers(answersFromInput(previous), previous);
    expect(next.ruleMode).toBe("pre_2026");
    expect(next.benefits.find((benefit) => benefit.kind === "company")?.disability).toBe(true);
    expect(simulate(parseSimulationInput(previous)).totalTaxYen).toBe(
      simulate(parseSimulationInput(next)).totalTaxYen,
    );
  });
});

describe("parseDraft", () => {
  const base = {
    birthYear: "1965",
    birthMonth: "4",
    hasCompany: true,
    companyIncomeYen: "20000000",
    companyServiceYears: "30",
    companyReceiptAge: "60",
    hasDc: true,
    dcIncomeYen: "10000000",
    dcServiceYears: "20",
    dcReceiptAge: "62",
    hasExtra: false,
    goal: "simultaneous" as const,
  };

  it("applies the one simultaneous age to both benefits", () => {
    const parsed = parseDraft({ ...base, companyReceiptAge: "61" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.company?.receiptAge).toBe(62);
    expect(parsed.value.dc?.receiptAge).toBe(62);
    const next = inputFromAnswers(parsed.value);
    expect(next.benefits.find((benefit) => benefit.kind === "company")?.receiptYear).toBe(2027);
    expect(next.benefits.find((benefit) => benefit.kind === "dc")?.receiptYear).toBe(2027);
  });

  it("keeps a tenure failure on the simultaneous step", () => {
    const parsed = parseDraft({
      ...base,
      companyServiceYears: "61",
      companyReceiptAge: "75",
      dcReceiptAge: "60",
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.companyReceiptAge).toContain("生年月より前");
    expect(hearingStepForErrors({ hasCompany: true, hasDc: true, goal: "simultaneous" }, parsed.errors)).toBe(
      "goal",
    );
  });

  it("uses interval months, not the ceiling year, for the DC age floor", () => {
    const previous = [
      {
        id: "dc",
        kind: "dc" as const,
        incomeYen: 10_000_000,
        intervals: [{ start: { year: 2012, month: 1 }, end: { year: 2019, month: 6 } }],
        receiptYear: 2027,
      },
    ];
    const draft = {
      ...base,
      goal: "sequence" as const,
      dcServiceYears: "8",
      dcReceiptAge: "61",
    };
    const tooYoung = parseDraft(draft, previous);
    expect(tooYoung.ok).toBe(false);
    if (tooYoung.ok) return;
    expect(tooYoung.errors.dcReceiptAge).toBeTruthy();
    const allowed = parseDraft({ ...draft, dcReceiptAge: "62" }, previous);
    expect(allowed.ok).toBe(true);
  });

  it("keeps a stored birth year the picker no longer offers", () => {
    const saved = 1920;
    expect(birthYearBounds(2030).min).toBe(saved);
    expect(birthYearBounds(2031).min).toBeGreaterThan(saved);
    const parsed = parseDraft({ ...base, birthYear: String(saved) });
    expect(parsed.ok).toBe(true);
  });

  it("rejects a birth year that cannot reach age 60 inside the receipt years", () => {
    const parsed = parseDraft({ ...base, birthYear: "2141" });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.birthYear).toContain("60");
    expect(
      hearingStepForErrors({ hasCompany: true, hasDc: true, goal: "sequence" }, parsed.errors),
    ).toBe("birth");
  });

  it("rejects a company receipt age under 60", () => {
    const parsed = parseDraft({ ...base, goal: "sequence", companyReceiptAge: "40" });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.companyReceiptAge).toContain("60");
  });

  it("does not ask for company amounts when there is no company retirement", () => {
    const parsed = parseDraft({
      ...base,
      hasCompany: false,
      companyIncomeYen: "",
      companyServiceYears: "",
      companyReceiptAge: "3",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.company).toBeNull();
    expect(parsed.value.dc).not.toBeNull();
    expect("companyIncomeYen" in parsed.value).toBe(false);
    const next = inputFromAnswers(parsed.value);
    expect(next.benefits.map((benefit) => benefit.kind)).toEqual(["dc"]);
    expect(simulate(parseSimulationInput(next)).years.every((year) => !year.kinds.includes("company"))).toBe(
      true,
    );
  });
});

describe("hearing goal", () => {
  const draft = {
    birthYear: "1965",
    birthMonth: "4",
    hasCompany: true,
    companyIncomeYen: "20000000",
    companyServiceYears: "30",
    companyReceiptAge: "65",
    hasDc: true,
    dcIncomeYen: "10000000",
    dcServiceYears: "20",
    dcReceiptAge: "70",
    hasExtra: false,
    goal: "sequence" as const,
  };

  it("restores the company age when leaving simultaneous receipt", () => {
    const shared = hearingGoalChange(draft, "simultaneous", null);
    expect(shared.draft.companyReceiptAge).toBe("70");
    expect(shared.draft.dcReceiptAge).toBe("70");
    expect(shared.companyAgeBeforeShared).toBe("65");
    const moved = hearingGoalChange(
      { ...shared.draft, dcReceiptAge: "72", companyReceiptAge: "72" },
      "sequence",
      shared.companyAgeBeforeShared,
    );
    expect(moved.draft.companyReceiptAge).toBe("65");
    expect(moved.draft.dcReceiptAge).toBe("72");
    expect(moved.draft.goal).toBe("sequence");
  });
});
