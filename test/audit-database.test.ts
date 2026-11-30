import { Effect, Layer, Option } from "effect";
import { describe, expect, it } from "vitest";
import { matchesCriterion } from "../src/Criterion.js";
import {
  blank,
  bool,
  configureFunctions,
  error,
  evaluate,
  memory,
  number,
  parseSync,
  range,
  type Scalar,
  text,
  type Value,
} from "../src/index.js";
import { smallDatabase } from "../src/SmallDatabase.js";

const run = (formula: string, bindings: Record<string, Value>) =>
  Effect.runPromise(
    evaluate(parseSync(formula)).pipe(
      Effect.provide(
        Layer.merge(memory(new Map<string, Value>(Object.entries(bindings))), configureFunctions()),
      ),
    ),
  );

const baseDb: Record<string, Value> = {
  "cell:A1": text("Name"),
  "cell:B1": text("Score"),
  "cell:C1": text("Active"),
  "cell:A2": text("Alice"),
  "cell:B2": number(10),
  "cell:C2": bool(true),
  "cell:A3": text("Bob"),
  "cell:B3": number(20),
  "cell:C3": bool(false),
  "cell:A4": text("Alice"),
  "cell:B4": number(30),
  "cell:C4": bool(true),
  "cell:A5": text("Cara"),
  "cell:B5": text("N/A"),
  "cell:C5": bool(true),
  "cell:A6": text("Dan"),
  "cell:B6": blank,
  "cell:C6": bool(false),
};

describe("ODF 1.4 §4.11.11 Criterion matching", () => {
  const cases: readonly [string, Scalar, Scalar, boolean][] = [
    // Direct scalar criteria
    ["number matches equal number", number(5), number(5), true],
    ["number -0 matches 0", number(-0), number(0), true],
    ["number does not match text digits", text("5"), number(5), false],
    ["number does not match boolean", bool(true), number(1), false],
    ["boolean TRUE matches TRUE", bool(true), bool(true), true],
    ["boolean TRUE does not match 1", number(1), bool(true), false],
    ["boolean FALSE does not match 0", number(0), bool(false), false],
    ["blank criterion acts as numeric 0", number(0), blank, true],
    ["blank criterion does not match blank cell", blank, blank, false],
    ["error cell never matches equality", error("#DIV/0!"), text("=5"), false],
    ["error cell never matches <>", error("#N/A"), text("<>5"), false],
    ["error cell never matches empty <>", error("#N/A"), text("<>"), false],
    ["error criterion never matches", number(5), error("#VALUE!"), false],

    // Empty and operator-only criteria
    ["empty string matches blank cell", blank, text(""), true],
    ["empty string matches empty text cell", text(""), text(""), true],
    ["empty string does not match zero", number(0), text(""), false],
    ["empty string does not match whitespace text", text(" "), text(""), false],
    ["= matches blank cell", blank, text("="), true],
    ["= does not match empty text cell", text(""), text("="), false],
    ["= does not match zero", number(0), text("="), false],
    ["<> matches non-blank text", text("a"), text("<>"), true],
    ["<> matches empty text", text(""), text("<>"), true],
    ["<> matches number 0", number(0), text("<>"), true],
    ["<> does not match blank", blank, text("<>"), false],
    ["< with empty RHS matches nothing", number(0), text("<"), false],
    ["<= with empty RHS matches nothing", blank, text("<="), false],
    ["> with empty RHS matches nothing", text("a"), text(">"), false],
    [">= with empty RHS matches nothing", bool(true), text(">="), false],

    // Numeric text criteria
    ["=0 does not match blank", blank, text("=0"), false],
    ["<>0 matches blank", blank, text("<>0"), true],
    ["<>0 matches text", text("0"), text("<>0"), true],
    ["<>0 matches boolean", bool(false), text("<>0"), true],
    ["<>0 does not match 0", number(0), text("<>0"), false],
    ["numeric text with spaces parses as number", number(5), text("= 5 "), true],
    ["scientific notation parses as number", number(100), text(">=1e2"), true],
    ["hex-looking text stays text", text("0X10"), text("=0x10"), true],
    ["hex-looking text does not match number", number(16), text("=0x10"), false],
    [">5 matches 6", number(6), text(">5"), true],
    [">5 does not match 5", number(5), text(">5"), false],
    [">=5 matches 5", number(5), text(">=5"), true],
    ["<5 matches 4", number(4), text("<5"), true],
    ["<=5 matches 5", number(5), text("<=5"), true],
    [">5 does not match text", text("9"), text(">5"), false],
    ["<5 does not match blank", blank, text("<5"), false],

    // Boolean text criteria
    ["TRUE text matches boolean true", bool(true), text("TRUE"), true],
    ["=true matches boolean true", bool(true), text("=true"), true],
    ["= FALSE matches boolean false", bool(false), text("= FALSE "), true],
    ["<>TRUE does not match boolean true", bool(true), text("<>TRUE"), false],
    ["<>TRUE matches boolean false", bool(false), text("<>TRUE"), true],
    ["<>TRUE matches blank", blank, text("<>TRUE"), true],
    ["<>TRUE matches number 1", number(1), text("<>TRUE"), true],
    [">FALSE matches boolean true", bool(true), text(">FALSE"), true],
    ["<TRUE matches boolean false", bool(false), text("<TRUE"), true],
    [">=TRUE does not match boolean false", bool(false), text(">=TRUE"), false],
    ["=TRUE does not match number 1", number(1), text("=TRUE"), false],
    ["=TRUE does not match text TRUE", text("TRUE"), text("=TRUE"), false],

    // Text criteria
    ["whole-cell case-insensitive text match", text("Alpha"), text("alpha"), true],
    ["whole-cell rejects substring", text("Alphabet"), text("alpha"), false],
    ["text relational <", text("apple"), text("<BANANA"), true],
    ["text relational >=", text("Banana"), text(">=banana"), true],
    ["text relational ignores numbers", number(1), text("<z"), false],
    ["whitespace-only after = stays text", text("   "), text("=   "), true],
    ["whitespace-only after = does not match blank", blank, text("=   "), false],
    ["escaped leading comparator ==a", text("=a"), text("==a"), true],
    ["escaped <>=", text("="), text("<>="), false],
    ["multiline text criterion", text("a\nb"), text("=A\nB"), true],
  ];

  it.each(cases)("%s", (_label, cell, input, expected) => {
    expect(matchesCriterion(cell, input)).toBe(expected);
  });
});

describe("ODF 1.4 §6.9 Database functions — field selection", () => {
  const criteria: Record<string, Value> = {
    ...baseDb,
    "cell:E1": text("Name"),
    "cell:E2": text("Alice"),
  };

  it("supports case-insensitive header names and 1-based numeric indices with truncation", async () => {
    expect(await run('=DSUM(A1:C6;"score";E1:E2)', criteria)).toEqual(number(40));
    expect(await run('=DSUM(A1:C6;"SCORE";E1:E2)', criteria)).toEqual(number(40));
    expect(await run("=DSUM(A1:C6;2;E1:E2)", criteria)).toEqual(number(40));
    expect(await run("=DSUM(A1:C6;2.9;E1:E2)", criteria)).toEqual(number(40));
    expect(await run("=DCOUNTA(A1:C6;1.7;E1:E2)", criteria)).toEqual(number(2));
  });

  it("allows omitted or blank field only for DCOUNT and DCOUNTA", async () => {
    const allCriteria = {
      ...baseDb,
      "cell:E1": text("Active"),
      "cell:E2": bool(true),
      "cell:F1": blank,
    };
    const blankFieldCriteria = { ...criteria, "cell:F1": blank };
    expect(await run("=DCOUNT(A1:C6;;E1:E2)", allCriteria)).toEqual(number(3));
    expect(await run("=DCOUNTA(A1:C6;;E1:E2)", allCriteria)).toEqual(number(3));
    expect(await run("=DCOUNT(A1:C6;F1;E1:E2)", allCriteria)).toEqual(number(3));
    expect(await run("=DCOUNTA(A1:C6;F1;E1:E2)", allCriteria)).toEqual(number(3));

    for (const fn of [
      "DAVERAGE",
      "DGET",
      "DMAX",
      "DMIN",
      "DPRODUCT",
      "DSTDEV",
      "DSTDEVP",
      "DSUM",
      "DVAR",
      "DVARP",
    ]) {
      expect(await run(`=${fn}(A1:C6;;E1:E2)`, criteria)).toEqual(error("#VALUE!"));
      expect(await run(`=${fn}(A1:C6;F1;E1:E2)`, blankFieldCriteria)).toEqual(error("#VALUE!"));
    }
  });

  it("rejects invalid field selectors and propagates field errors", async () => {
    const invalidFields = ["0", "-1", "0.9", "4", '"Missing"', "TRUE()", "A1:B1"];
    for (const field of invalidFields) {
      expect(await run(`=DSUM(A1:C6;${field};E1:E2)`, criteria)).toEqual(error("#VALUE!"));
    }
    expect(await run("=DSUM(A1:C6;1/0;E1:E2)", criteria)).toEqual(error("#DIV/0!"));
    expect(await run("=DCOUNT(A1:C6;NA();E1:E2)", criteria)).toEqual(error("#N/A"));
  });
});

describe("ODF 1.4 §6.9 Database functions — criteria composition & headers", () => {
  it("supports multi-column AND, multi-row OR, duplicate headers, and blank criteria cells", async () => {
    const bindings: Record<string, Value> = {
      ...baseDb,
      // AND: Name=Alice AND Score>15 -> row 4 (30)
      "cell:E1": text("Name"),
      "cell:F1": text("Score"),
      "cell:E2": text("Alice"),
      "cell:F2": text(">15"),
      // OR row 3: Name=Bob (Score blank = unrestricted) -> row 3 (20)
      "cell:E3": text("Bob"),
      "cell:F3": blank,
      // Duplicate column header range query: Score>10 AND Score<30 -> row 3 (20)
      "cell:H1": text("Score"),
      "cell:I1": text("Score"),
      "cell:H2": text(">10"),
      "cell:I2": text("<30"),
      // All-blank criteria row matches all 5 records
      "cell:K1": text("Name"),
      "cell:K2": blank,
      // Boolean text criteria
      "cell:M1": text("Active"),
      "cell:M2": text("=TRUE"),
      "cell:N1": text("Active"),
      "cell:N2": text("<>TRUE"),
    };

    expect(await run('=DSUM(A1:C6;"Score";E1:F2)', bindings)).toEqual(number(30));
    expect(await run('=DSUM(A1:C6;"Score";E1:F3)', bindings)).toEqual(number(50));
    expect(await run('=DSUM(A1:C6;"Score";H1:I2)', bindings)).toEqual(number(20));
    expect(await run('=DCOUNTA(A1:C6;"Name";K1:K2)', bindings)).toEqual(number(5));
    expect(await run('=DCOUNT(A1:C6;"Score";K1:K2)', bindings)).toEqual(number(3));
    expect(await run('=DSUM(A1:C6;"Score";M1:M2)', bindings)).toEqual(number(40));
    expect(await run('=DSUM(A1:C6;"Score";N1:N2)', bindings)).toEqual(number(20));
  });

  it("requires criteria headers to match text database headers (not column indices)", async () => {
    const bindings: Record<string, Value> = {
      ...baseDb,
      "cell:E1": number(1),
      "cell:E2": text("Alice"),
      "cell:F1": text("Unknown"),
      "cell:F2": text("Alice"),
      "cell:G1": blank,
      "cell:G2": text("Alice"),
      "cell:H1": error("#REF!"),
      "cell:H2": text("Alice"),
    };

    expect(await run('=DSUM(A1:C6;"Score";E1:E2)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(A1:C6;"Score";F1:F2)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(A1:C6;"Score";G1:G2)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(A1:C6;"Score";H1:H2)', bindings)).toEqual(error("#REF!"));
  });
});

describe("ODF 1.4 §6.9 Database functions — empty, single, and non-numeric match sets", () => {
  const noMatch: Record<string, Value> = {
    ...baseDb,
    "cell:E1": text("Name"),
    "cell:E2": text("Nobody"),
  };
  const oneMatch: Record<string, Value> = {
    ...baseDb,
    "cell:E1": text("Name"),
    "cell:E2": text("Bob"),
  };
  const nonNumericMatches: Record<string, Value> = {
    ...baseDb,
    "cell:E1": text("Name"),
    "cell:E2": text("Cara"),
    "cell:E3": text("Dan"),
  };

  const emptyExpected: readonly [string, Value][] = [
    ["DAVERAGE", error("#DIV/0!")],
    ["DCOUNT", number(0)],
    ["DCOUNTA", number(0)],
    ["DGET", error("#VALUE!")],
    ["DMAX", number(0)],
    ["DMIN", number(0)],
    ["DPRODUCT", number(0)],
    ["DSTDEV", error("#DIV/0!")],
    ["DSTDEVP", error("#DIV/0!")],
    ["DSUM", number(0)],
    ["DVAR", error("#DIV/0!")],
    ["DVARP", error("#DIV/0!")],
  ];

  it.each(emptyExpected)("%s on 0 matching rows", async (fn, expected) => {
    expect(await run(`=${fn}(A1:C6;"Score";E1:E2)`, noMatch)).toEqual(expected);
  });

  const singleExpected: readonly [string, Value][] = [
    ["DAVERAGE", number(20)],
    ["DCOUNT", number(1)],
    ["DCOUNTA", number(1)],
    ["DGET", number(20)],
    ["DMAX", number(20)],
    ["DMIN", number(20)],
    ["DPRODUCT", number(20)],
    ["DSTDEV", error("#DIV/0!")],
    ["DSTDEVP", number(0)],
    ["DSUM", number(20)],
    ["DVAR", error("#DIV/0!")],
    ["DVARP", number(0)],
  ];

  it.each(singleExpected)("%s on 1 matching numeric row", async (fn, expected) => {
    expect(await run(`=${fn}(A1:C6;"Score";E1:E2)`, oneMatch)).toEqual(expected);
  });

  const nonNumericExpected: readonly [string, Value][] = [
    ["DAVERAGE", error("#DIV/0!")],
    ["DCOUNT", number(0)],
    ["DCOUNTA", number(1)], // Cara has Text("N/A"), Dan has Blank
    ["DGET", error("#NUM!")],
    ["DMAX", number(0)],
    ["DMIN", number(0)],
    ["DPRODUCT", number(0)],
    ["DSTDEV", error("#DIV/0!")],
    ["DSTDEVP", error("#DIV/0!")],
    ["DSUM", number(0)],
    ["DVAR", error("#DIV/0!")],
    ["DVARP", error("#DIV/0!")],
  ];

  it.each(nonNumericExpected)("%s on matching non-numeric rows", async (fn, expected) => {
    expect(await run(`=${fn}(A1:C6;"Score";E1:E3)`, nonNumericMatches)).toEqual(expected);
  });

  it("DGET returns exact scalar type (Text, Boolean, Blank, Error) on single match", async () => {
    expect(
      await run('=DGET(A1:C6;"Score";E1:E2)', {
        ...baseDb,
        "cell:E1": text("Name"),
        "cell:E2": text("Cara"),
      }),
    ).toEqual(text("N/A"));
    expect(
      await run('=DGET(A1:C6;"Active";E1:E2)', {
        ...baseDb,
        "cell:E1": text("Name"),
        "cell:E2": text("Bob"),
      }),
    ).toEqual(bool(false));
    expect(
      await run('=DGET(A1:C6;"Score";E1:E2)', {
        ...baseDb,
        "cell:E1": text("Name"),
        "cell:E2": text("Dan"),
      }),
    ).toEqual(blank);
  });
});

describe("ODF 1.4 §6.9 Database functions — numeric accuracy, overflow, and errors", () => {
  it("handles negative numbers, zero products, and overflow-safe statistics", async () => {
    const bindings: Record<string, Value> = {
      "cell:A1": text("Tag"),
      "cell:B1": text("Val"),
      "cell:A2": text("neg"),
      "cell:B2": number(-30),
      "cell:A3": text("neg"),
      "cell:B3": number(-10),
      "cell:A4": text("huge"),
      "cell:B4": number(1e308),
      "cell:A5": text("huge"),
      "cell:B5": number(1e308),
      "cell:A6": text("zero"),
      "cell:B6": number(10),
      "cell:A7": text("zero"),
      "cell:B7": number(0),
      "cell:D1": text("Tag"),
      "cell:D2": text("neg"),
      "cell:E1": text("Tag"),
      "cell:E2": text("huge"),
      "cell:F1": text("Tag"),
      "cell:F2": text("zero"),
    };

    expect(await run('=DMIN(A1:B7;"Val";D1:D2)', bindings)).toEqual(number(-30));
    expect(await run('=DMAX(A1:B7;"Val";D1:D2)', bindings)).toEqual(number(-10));
    expect(await run('=DPRODUCT(A1:B7;"Val";F1:F2)', bindings)).toEqual(number(0));
    expect(await run('=DSUM(A1:B7;"Val";E1:E2)', bindings)).toEqual(error("#NUM!"));
    expect(await run('=DPRODUCT(A1:B7;"Val";E1:E2)', bindings)).toEqual(error("#NUM!"));
    expect(await run('=DAVERAGE(A1:B7;"Val";E1:E2)', bindings)).toEqual(number(1e308));
    expect(await run('=DSTDEV(A1:B7;"Val";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DSTDEVP(A1:B7;"Val";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DVAR(A1:B7;"Val";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DVARP(A1:B7;"Val";E1:E2)', bindings)).toEqual(number(0));
  });

  it("handles error cells in selected column per ODF 1.4 (DCOUNT ignores, DCOUNTA counts, others propagate)", async () => {
    const bindings: Record<string, Value> = {
      "cell:A1": text("Group"),
      "cell:B1": text("Val"),
      "cell:A2": text("err"),
      "cell:B2": number(10),
      "cell:A3": text("err"),
      "cell:B3": error("#DIV/0!"),
      "cell:A4": text("ok"),
      "cell:B4": number(20),
      "cell:A5": text("single-err"),
      "cell:B5": error("#N/A"),
      "cell:D1": text("Group"),
      "cell:D2": text("err"),
      "cell:E1": text("Group"),
      "cell:E2": text("ok"),
      "cell:F1": text("Group"),
      "cell:F2": text("single-err"),
    };

    // Matching row has error: DCOUNT ignores, DCOUNTA counts, numeric aggregates propagate
    expect(await run('=DCOUNT(A1:B5;"Val";D1:D2)', bindings)).toEqual(number(1));
    expect(await run('=DCOUNTA(A1:B5;"Val";D1:D2)', bindings)).toEqual(number(2));
    expect(await run('=DGET(A1:B5;"Val";F1:F2)', bindings)).toEqual(error("#N/A"));
    for (const fn of [
      "DAVERAGE",
      "DMAX",
      "DMIN",
      "DPRODUCT",
      "DSTDEV",
      "DSTDEVP",
      "DSUM",
      "DVAR",
      "DVARP",
    ]) {
      expect(await run(`=${fn}(A1:B5;"Val";D1:D2)`, bindings)).toEqual(error("#DIV/0!"));
    }

    // Non-matching row error is ignored by all functions
    expect(await run('=DSUM(A1:B5;"Val";E1:E2)', bindings)).toEqual(number(20));
    expect(await run('=DAVERAGE(A1:B5;"Val";E1:E2)', bindings)).toEqual(number(20));
    expect(await run('=DGET(A1:B5;"Val";E1:E2)', bindings)).toEqual(number(20));
  });

  it("ignores error cells in criteria columns and propagates argument errors", async () => {
    const bindings: Record<string, Value> = {
      "cell:A1": text("Key"),
      "cell:B1": text("Val"),
      "cell:A2": error("#N/A"),
      "cell:B2": number(100),
      "cell:A3": text("ok"),
      "cell:B3": number(25),
      "cell:D1": text("Key"),
      "cell:D2": text("<>"),
    };
    expect(await run('=DSUM(A1:B3;"Val";D1:D2)', bindings)).toEqual(number(25));
    expect(await run('=DSUM(1/0;"Val";D1:D2)', bindings)).toEqual(error("#DIV/0!"));
    expect(await run('=DSUM(A1:B3;"Val";NA())', bindings)).toEqual(error("#N/A"));
  });

  it("validates arity, range arguments, header-only database, and ragged shapes", async () => {
    const bindings: Record<string, Value> = {
      ...baseDb,
      "cell:E1": text("Name"),
      "cell:E2": text("Alice"),
    };
    // Wrong arity & non-range args
    expect(await run('=DSUM(A1:C6;"Score")', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(A1:C6;"Score";E1:E2;1)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(42;"Score";E1:E2)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DSUM(A1:C6;"Score";42)', bindings)).toEqual(error("#VALUE!"));
    // Criteria with <2 rows
    expect(await run('=DSUM(A1:C6;"Score";E1:E1)', bindings)).toEqual(error("#VALUE!"));
    // Header-only database (0 data rows) -> 0 matches
    expect(await run('=DSUM(A1:C1;"Score";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DPRODUCT(A1:C1;"Score";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DCOUNT(A1:C1;"Score";E1:E2)', bindings)).toEqual(number(0));
    expect(await run('=DGET(A1:C1;"Score";E1:E2)', bindings)).toEqual(error("#VALUE!"));
    expect(await run('=DAVERAGE(A1:C1;"Score";E1:E2)', bindings)).toEqual(error("#DIV/0!"));

    // Ragged range shape via direct smallDatabase call
    const ragged = range([[text("Name"), text("Score")], [text("Alice")]]);
    const validCriteria = range([[text("Name")], [text("Alice")]]);
    expect(smallDatabase("DSUM", [ragged, text("Score"), validCriteria])).toEqual(
      Option.some(error("#VALUE!")),
    );
    expect(smallDatabase("UNKNOWN", [])).toEqual(Option.none());
  });
});
