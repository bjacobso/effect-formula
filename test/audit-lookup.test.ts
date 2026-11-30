import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  type EvalOptions,
  emptyFunctions,
  error,
  evaluate,
  memory,
  number,
  parseSync,
  range,
  text,
  type Value,
} from "../src/index.js";

const run = (
  formula: string,
  values: Readonly<Record<string, Value>> = {},
  options?: EvalOptions,
) =>
  Effect.runPromise(
    evaluate(parseSync(formula), options).pipe(
      Effect.provide(Layer.merge(memory(new Map(Object.entries(values))), emptyFunctions)),
    ),
  );

describe("ODF 1.4 Small Group Lookup & Reference Audit", () => {
  describe("CHOOSE (§6.14.3)", () => {
    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly expected: Value;
    }[] = [
      { name: "selects first choice lazily", formula: "=CHOOSE(1;10;1/0)", expected: number(10) },
      { name: "selects second choice lazily", formula: "=CHOOSE(2;1/0;20)", expected: number(20) },
      {
        name: "truncates fractional index toward zero",
        formula: "=CHOOSE(2.9;10;20;30)",
        expected: number(20),
      },
      {
        name: "coerces boolean TRUE to 1",
        formula: '=CHOOSE(TRUE();"a";"b")',
        expected: text("a"),
      },
      {
        name: "coerces boolean FALSE to 0 -> #VALUE!",
        formula: '=CHOOSE(FALSE();"a";"b")',
        expected: error("#VALUE!"),
      },
      { name: "coerces numeric text index", formula: '=CHOOSE("2";"a";"b")', expected: text("b") },
      {
        name: "rejects non-numeric text index",
        formula: '=CHOOSE("two";"a";"b")',
        expected: error("#VALUE!"),
      },
      { name: "rejects zero index", formula: "=CHOOSE(0;1;2)", expected: error("#VALUE!") },
      {
        name: "rejects fractional index < 1",
        formula: "=CHOOSE(0.9;1;2)",
        expected: error("#VALUE!"),
      },
      { name: "rejects negative index", formula: "=CHOOSE(-1;1;2)", expected: error("#VALUE!") },
      {
        name: "rejects index > choice count",
        formula: "=CHOOSE(3;1;2)",
        expected: error("#VALUE!"),
      },
      {
        name: "rejects missing choices (<2 args)",
        formula: "=CHOOSE(1)",
        expected: error("#VALUE!"),
      },
      { name: "rejects zero args", formula: "=CHOOSE()", expected: error("#VALUE!") },
      { name: "propagates index error", formula: "=CHOOSE(1/0;1;2)", expected: error("#DIV/0!") },
      {
        name: "propagates selected branch error",
        formula: "=CHOOSE(1;NA();2)",
        expected: error("#N/A"),
      },
      {
        name: "rejects range as index",
        formula: "=CHOOSE(A1:A2;10;20)",
        values: { "cell:A1": number(1), "cell:A2": number(2) },
        expected: error("#VALUE!"),
      },
      {
        name: "can return a range to an outer aggregate",
        formula: "=SUM(CHOOSE(2;A1:A2;B1:B2))",
        values: {
          "cell:A1": number(1),
          "cell:A2": number(2),
          "cell:B1": number(10),
          "cell:B2": number(20),
        },
        expected: number(30),
      },
      {
        name: "blank index coerces to 0 -> #VALUE!",
        formula: "=CHOOSE(A1;10;20)",
        values: { "cell:A1": blank },
        expected: error("#VALUE!"),
      },
      {
        name: "missing selected branch yields blank",
        formula: "=CHOOSE(1;;20)",
        expected: blank,
      },
    ];

    it.each(cases)("$name", async ({ formula, values, expected }) => {
      expect(await run(formula, values)).toEqual(expected);
    });
  });

  describe("ROWS (§6.13.30) & COLUMNS (§6.13.5)", () => {
    const grid = { grid: { rows: 5, columns: 4 } };
    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly options?: EvalOptions;
      readonly expected: Value;
    }[] = [
      {
        name: "ROWS on 2D range",
        formula: "=ROWS(A1:C2)",
        values: {
          "cell:A1": number(1),
          "cell:B1": number(2),
          "cell:C1": number(3),
          "cell:A2": number(4),
          "cell:B2": number(5),
          "cell:C2": number(6),
        },
        expected: number(2),
      },
      {
        name: "COLUMNS on 2D range",
        formula: "=COLUMNS(A1:C2)",
        values: {
          "cell:A1": number(1),
          "cell:B1": number(2),
          "cell:C1": number(3),
          "cell:A2": number(4),
          "cell:B2": number(5),
          "cell:C2": number(6),
        },
        expected: number(3),
      },
      {
        name: "ROWS on reversed range",
        formula: "=ROWS(C3:A1)",
        values: {
          "cell:A1": blank,
          "cell:B1": blank,
          "cell:C1": blank,
          "cell:A2": blank,
          "cell:B2": blank,
          "cell:C2": blank,
          "cell:A3": blank,
          "cell:B3": blank,
          "cell:C3": blank,
        },
        expected: number(3),
      },
      {
        name: "COLUMNS on reversed range",
        formula: "=COLUMNS(C3:A1)",
        values: {
          "cell:A1": blank,
          "cell:B1": blank,
          "cell:C1": blank,
          "cell:A2": blank,
          "cell:B2": blank,
          "cell:C2": blank,
          "cell:A3": blank,
          "cell:B3": blank,
          "cell:C3": blank,
        },
        expected: number(3),
      },
      {
        name: "ROWS on single blank cell",
        formula: "=ROWS(A1)",
        values: { "cell:A1": blank },
        expected: number(1),
      },
      {
        name: "COLUMNS on single numeric cell",
        formula: "=COLUMNS(A1)",
        values: { "cell:A1": number(42) },
        expected: number(1),
      },
      {
        name: "ROWS ignores error values inside multi-cell range",
        formula: "=ROWS(A1:A2)",
        values: { "cell:A1": error("#DIV/0!"), "cell:A2": number(2) },
        expected: number(2),
      },
      {
        name: "COLUMNS ignores error values inside multi-cell range",
        formula: "=COLUMNS(A1:B1)",
        values: { "cell:A1": error("#N/A"), "cell:B1": number(2) },
        expected: number(2),
      },
      {
        name: "ROWS propagates direct error expression",
        formula: "=ROWS(1/0)",
        expected: error("#DIV/0!"),
      },
      {
        name: "COLUMNS propagates direct error expression",
        formula: "=COLUMNS(NA())",
        expected: error("#N/A"),
      },
      { name: "ROWS rejects missing arg", formula: "=ROWS()", expected: error("#VALUE!") },
      {
        name: "COLUMNS rejects extra arg",
        formula: "=COLUMNS(A1;A2)",
        values: { "cell:A1": blank, "cell:A2": blank },
        expected: error("#VALUE!"),
      },
      {
        name: "ROWS on bounded whole-column range",
        formula: "=ROWS([.A:.B])",
        values: Object.fromEntries(
          [1, 2, 3, 4, 5].flatMap((r) => [
            [`cell:A${r}`, number(r)],
            [`cell:B${r}`, number(r)],
          ]),
        ),
        options: grid,
        expected: number(5),
      },
      {
        name: "COLUMNS on bounded whole-row range",
        formula: "=COLUMNS([.1:.2])",
        values: Object.fromEntries(
          ["A", "B", "C", "D"].flatMap((c) => [
            [`cell:${c}1`, number(1)],
            [`cell:${c}2`, number(2)],
          ]),
        ),
        options: grid,
        expected: number(4),
      },
    ];

    it.each(cases)("$name", async ({ formula, values, options, expected }) => {
      expect(await run(formula, values, options)).toEqual(expected);
    });
  });

  describe("INDEX (§6.14.6)", () => {
    const grid2x3: Readonly<Record<string, Value>> = {
      "cell:A1": number(10),
      "cell:B1": number(20),
      "cell:C1": number(30),
      "cell:A2": number(40),
      "cell:B2": number(50),
      "cell:C2": number(60),
    };
    const colVec: Readonly<Record<string, Value>> = {
      "cell:A1": text("first"),
      "cell:A2": text("second"),
      "cell:A3": text("third"),
    };
    const rowVec: Readonly<Record<string, Value>> = {
      "cell:A1": text("left"),
      "cell:B1": text("mid"),
      "cell:C1": text("right"),
    };

    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly expected: Value;
    }[] = [
      {
        name: "2D exact coordinates",
        formula: "=INDEX(A1:C2;2;3)",
        values: grid2x3,
        expected: number(60),
      },
      {
        name: "truncates fractional row, col, and area",
        formula: "=INDEX(A1:C2;2.9;1.7;1.9)",
        values: grid2x3,
        expected: number(40),
      },
      {
        name: "coerces boolean and numeric text coordinates",
        formula: '=INDEX(A1:C2;TRUE();"2")',
        values: grid2x3,
        expected: number(20),
      },
      {
        name: "omitted row and col returns whole 2D range",
        formula: "=INDEX(A1:C2)",
        values: grid2x3,
        expected: range([
          [number(10), number(20), number(30)],
          [number(40), number(50), number(60)],
        ]),
      },
      {
        name: "row=0, col=0 returns whole 2D range",
        formula: "=INDEX(A1:C2;0;0)",
        values: grid2x3,
        expected: range([
          [number(10), number(20), number(30)],
          [number(40), number(50), number(60)],
        ]),
      },
      {
        name: "row=0 returns entire column",
        formula: "=INDEX(A1:C2;0;2)",
        values: grid2x3,
        expected: range([[number(20)], [number(50)]]),
      },
      {
        name: "omitted row (;;) returns entire column",
        formula: "=INDEX(A1:C2;;3)",
        values: grid2x3,
        expected: range([[number(30)], [number(60)]]),
      },
      {
        name: "col=0 returns entire row",
        formula: "=INDEX(A1:C2;2;0)",
        values: grid2x3,
        expected: range([[number(40), number(50), number(60)]]),
      },
      {
        name: "2D range with only row returns entire row",
        formula: "=INDEX(A1:C2;1)",
        values: grid2x3,
        expected: range([[number(10), number(20), number(30)]]),
      },
      {
        name: "1D column vector shorthand (2 args) returns scalar",
        formula: "=INDEX(A1:A3;2)",
        values: colVec,
        expected: text("second"),
      },
      {
        name: "1D column vector with omitted col (;) returns scalar",
        formula: "=INDEX(A1:A3;3;)",
        values: colVec,
        expected: text("third"),
      },
      {
        name: "1D row vector shorthand (2 args) uses 2nd arg as column offset",
        formula: "=INDEX(A1:C1;2)",
        values: rowVec,
        expected: text("mid"),
      },
      {
        name: "1D row vector shorthand out of bounds returns #REF!",
        formula: "=INDEX(A1:C1;4)",
        values: rowVec,
        expected: error("#REF!"),
      },
      {
        name: "1D row vector with omitted row (;;) returns scalar",
        formula: "=INDEX(A1:C1;;3)",
        values: rowVec,
        expected: text("right"),
      },
      {
        name: "1D row vector with row=0 returns entire row",
        formula: "=INDEX(A1:C1;0)",
        values: rowVec,
        expected: range([[text("left"), text("mid"), text("right")]]),
      },
      {
        name: "1D row vector with explicit col=0 and row=1 returns entire row",
        formula: "=INDEX(A1:C1;1;0)",
        values: rowVec,
        expected: range([[text("left"), text("mid"), text("right")]]),
      },
      {
        name: "1D row vector with explicit col=0 and row=2 returns #REF!",
        formula: "=INDEX(A1:C1;2;0)",
        values: rowVec,
        expected: error("#REF!"),
      },
      {
        name: "single cell with omitted coords returns 1x1 range",
        formula: "=INDEX(A1)",
        values: { "cell:A1": number(7) },
        expected: range([[number(7)]]),
      },
      {
        name: "single cell with 2-arg shorthand returns scalar",
        formula: "=INDEX(A1;1)",
        values: { "cell:A1": number(7) },
        expected: number(7),
      },
      {
        name: "single cell with explicit 1;1 returns scalar",
        formula: "=INDEX(A1;1;1)",
        values: { "cell:A1": number(7) },
        expected: number(7),
      },
      {
        name: "negative row returns #VALUE!",
        formula: "=INDEX(A1:C2;-1;1)",
        values: grid2x3,
        expected: error("#VALUE!"),
      },
      {
        name: "negative fractional row (-0.5) returns #VALUE!",
        formula: "=INDEX(A1:C2;-0.5;1)",
        values: grid2x3,
        expected: error("#VALUE!"),
      },
      {
        name: "negative col returns #VALUE!",
        formula: "=INDEX(A1:C2;1;-1)",
        values: grid2x3,
        expected: error("#VALUE!"),
      },
      {
        name: "row beyond bounds returns #REF!",
        formula: "=INDEX(A1:C2;3;1)",
        values: grid2x3,
        expected: error("#REF!"),
      },
      {
        name: "col beyond bounds returns #REF!",
        formula: "=INDEX(A1:C2;1;4)",
        values: grid2x3,
        expected: error("#REF!"),
      },
      {
        name: "area < 1 returns #VALUE!",
        formula: "=INDEX(A1:C2;1;1;0)",
        values: grid2x3,
        expected: error("#VALUE!"),
      },
      {
        name: "area > 1 returns #REF!",
        formula: "=INDEX(A1:C2;1;1;2)",
        values: grid2x3,
        expected: error("#REF!"),
      },
      {
        name: "scalar literal data source returns #VALUE!",
        formula: "=INDEX(42;1;1)",
        expected: error("#VALUE!"),
      },
      { name: "arity 0 returns #VALUE!", formula: "=INDEX()", expected: error("#VALUE!") },
      {
        name: "arity 5 returns #VALUE!",
        formula: "=INDEX(A1:C2;1;1;1;1)",
        values: grid2x3,
        expected: error("#VALUE!"),
      },
      {
        name: "propagates coordinate error",
        formula: "=INDEX(A1:C2;1/0;1)",
        values: grid2x3,
        expected: error("#DIV/0!"),
      },
      {
        name: "returns error cell value when indexed",
        formula: "=INDEX(A1:B1;1;2)",
        values: { "cell:A1": number(1), "cell:B1": error("#N/A") },
        expected: error("#N/A"),
      },
    ];

    it.each(cases)("$name", async ({ formula, values, expected }) => {
      expect(await run(formula, values)).toEqual(expected);
    });
  });

  describe("MATCH (§6.14.9)", () => {
    const asc: Readonly<Record<string, Value>> = {
      "cell:A1": number(10),
      "cell:A2": number(20),
      "cell:A3": number(20),
      "cell:A4": number(30),
    };
    const desc: Readonly<Record<string, Value>> = {
      "cell:A1": number(30),
      "cell:A2": number(20),
      "cell:A3": number(20),
      "cell:A4": number(10),
    };
    const mixedAsc: Readonly<Record<string, Value>> = {
      "cell:A1": number(1),
      "cell:A2": number(100),
      "cell:A3": text("apple"),
      "cell:A4": text("Banana"),
      "cell:A5": bool(false),
      "cell:A6": bool(true),
    };
    const mixedDesc: Readonly<Record<string, Value>> = {
      "cell:A1": bool(true),
      "cell:A2": bool(false),
      "cell:A3": text("Banana"),
      "cell:A4": text("apple"),
      "cell:A5": number(100),
      "cell:A6": number(1),
    };

    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly expected: Value;
    }[] = [
      // Exact match (mode 0)
      {
        name: "exact match returns first duplicate",
        formula: "=MATCH(20;A1:A4;0)",
        values: asc,
        expected: number(2),
      },
      {
        name: "exact match not found returns #N/A",
        formula: "=MATCH(25;A1:A4;0)",
        values: asc,
        expected: error("#N/A"),
      },
      {
        name: "exact match is case-insensitive for text",
        formula: '=MATCH("BANANA";A1:A6;0)',
        values: mixedAsc,
        expected: number(4),
      },
      {
        name: "exact match distinguishes number from text",
        formula: '=MATCH("1";A1:A6;0)',
        values: mixedAsc,
        expected: error("#N/A"),
      },
      {
        name: "exact match distinguishes boolean from number",
        formula: "=MATCH(TRUE();A1:A4;0)",
        values: asc,
        expected: error("#N/A"),
      },
      {
        name: "exact match ignores blank cells (does not match 0, empty text, or blank)",
        formula: "=MATCH(0;A1:A3;0)",
        values: { "cell:A1": blank, "cell:A2": number(0), "cell:A3": number(1) },
        expected: number(2),
      },
      {
        name: "exact match with blank lookup returns #N/A even if blank cell exists",
        formula: "=MATCH(B1;A1:A2;0)",
        values: { "cell:B1": blank, "cell:A1": blank, "cell:A2": number(1) },
        expected: error("#N/A"),
      },
      {
        name: "exact match skips error cells in search region",
        formula: "=MATCH(2;A1:A3;0)",
        values: { "cell:A1": error("#DIV/0!"), "cell:A2": number(2), "cell:A3": number(3) },
        expected: number(2),
      },
      // Ascending approximate match (mode 1 / default)
      {
        name: "default match type is 1 (ascending)",
        formula: "=MATCH(25;A1:A4)",
        values: asc,
        expected: number(3),
      },
      {
        name: "ascending below minimum returns #N/A",
        formula: "=MATCH(5;A1:A4;1)",
        values: asc,
        expected: error("#N/A"),
      },
      {
        name: "ascending above maximum returns last position",
        formula: "=MATCH(99;A1:A4;1)",
        values: asc,
        expected: number(4),
      },
      {
        name: "ascending text ordering (case-insensitive)",
        formula: '=MATCH("avocado";A1:A6;1)',
        values: mixedAsc,
        expected: number(3),
      },
      {
        name: "ascending text below smallest text does NOT fall back to number (#N/A)",
        formula: '=MATCH("aaa";A1:A6;1)',
        values: mixedAsc,
        expected: error("#N/A"),
      },
      {
        name: "ascending logical follows text (Number < Text < Logical)",
        formula: "=MATCH(FALSE();A1:A4;1)",
        values: {
          "cell:A1": number(1),
          "cell:A2": text("z"),
          "cell:A3": text("zz"),
          "cell:A4": blank,
        },
        expected: number(3),
      },
      {
        name: "ascending blank lookup returns #N/A",
        formula: "=MATCH(B1;A1:A4;1)",
        values: { ...asc, "cell:B1": blank },
        expected: error("#N/A"),
      },
      {
        name: "ascending skips blank cells in search region",
        formula: "=MATCH(25;A1:A4;1)",
        values: {
          "cell:A1": number(10),
          "cell:A2": blank,
          "cell:A3": number(20),
          "cell:A4": number(30),
        },
        expected: number(3),
      },
      // Descending approximate match (mode -1)
      {
        name: "descending returns last duplicate >= lookup",
        formula: "=MATCH(15;A1:A4;-1)",
        values: desc,
        expected: number(3),
      },
      {
        name: "descending above maximum returns #N/A",
        formula: "=MATCH(40;A1:A4;-1)",
        values: desc,
        expected: error("#N/A"),
      },
      {
        name: "descending below minimum returns last position",
        formula: "=MATCH(1;A1:A4;-1)",
        values: desc,
        expected: number(4),
      },
      {
        name: "descending mixed ordering (Logical > Text > Number)",
        formula: '=MATCH("avocado";A1:A6;-1)',
        values: mixedDesc,
        expected: number(3),
      },
      {
        name: "descending number above largest number does NOT fall back to text (#N/A)",
        formula: "=MATCH(500;A1:A6;-1)",
        values: mixedDesc,
        expected: error("#N/A"),
      },
      {
        name: "descending ignores blank cells (does not treat Blank > Number)",
        formula: "=MATCH(15;A1:A3;-1)",
        values: { "cell:A1": blank, "cell:A2": number(10), "cell:A3": number(5) },
        expected: error("#N/A"),
      },
      {
        name: "descending skips blank cells between valid numbers",
        formula: "=MATCH(10;A1:A3;-1)",
        values: { "cell:A1": number(20), "cell:A2": blank, "cell:A3": number(5) },
        expected: number(1),
      },
      // Horizontal 1D search region & single cell
      {
        name: "horizontal 1D search region",
        formula: "=MATCH(20;A1:C1;0)",
        values: { "cell:A1": number(10), "cell:B1": number(20), "cell:C1": number(30) },
        expected: number(2),
      },
      {
        name: "single cell search region",
        formula: "=MATCH(10;A1;0)",
        values: { "cell:A1": number(10) },
        expected: number(1),
      },
      // MatchType coercion, truncation, and errors
      {
        name: "truncates fractional match type 1.5 -> 1",
        formula: "=MATCH(25;A1:A4;1.5)",
        values: asc,
        expected: number(3),
      },
      {
        name: "coerces FALSE match type to 0",
        formula: "=MATCH(20;A1:A4;FALSE())",
        values: asc,
        expected: number(2),
      },
      {
        name: "coerces TRUE match type to 1",
        formula: "=MATCH(25;A1:A4;TRUE())",
        values: asc,
        expected: number(3),
      },
      {
        name: "rejects unsupported match type 2",
        formula: "=MATCH(20;A1:A4;2)",
        values: asc,
        expected: error("#VALUE!"),
      },
      {
        name: "rejects unsupported match type -2",
        formula: "=MATCH(20;A1:A4;-2)",
        values: desc,
        expected: error("#VALUE!"),
      },
      {
        name: "rejects 2D search region",
        formula: "=MATCH(10;A1:B2;0)",
        values: {
          "cell:A1": number(10),
          "cell:B1": number(20),
          "cell:A2": number(30),
          "cell:B2": number(40),
        },
        expected: error("#VALUE!"),
      },
      {
        name: "rejects scalar literal search region",
        formula: "=MATCH(10;10;0)",
        expected: error("#VALUE!"),
      },
      {
        name: "propagates lookup error",
        formula: "=MATCH(1/0;A1:A4;0)",
        values: asc,
        expected: error("#DIV/0!"),
      },
      {
        name: "propagates match type error",
        formula: "=MATCH(10;A1:A4;NA())",
        values: asc,
        expected: error("#N/A"),
      },
      { name: "rejects arity < 2", formula: "=MATCH(10)", expected: error("#VALUE!") },
      {
        name: "rejects arity > 3",
        formula: "=MATCH(10;A1:A4;0;1)",
        values: asc,
        expected: error("#VALUE!"),
      },
    ];

    it.each(cases)("$name", async ({ formula, values, expected }) => {
      expect(await run(formula, values)).toEqual(expected);
    });
  });

  describe("VLOOKUP (§6.14.12)", () => {
    const tbl: Readonly<Record<string, Value>> = {
      "cell:A1": number(1),
      "cell:B1": text("one"),
      "cell:C1": number(100),
      "cell:A2": number(2),
      "cell:B2": text("two-first"),
      "cell:C2": number(200),
      "cell:A3": number(2),
      "cell:B3": text("two-last"),
      "cell:C3": number(250),
      "cell:A4": number(4),
      "cell:B4": text("four"),
      "cell:C4": error("#DIV/0!"),
    };

    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly expected: Value;
    }[] = [
      {
        name: "exact match returns first duplicate",
        formula: "=VLOOKUP(2;A1:C4;2;FALSE())",
        values: tbl,
        expected: text("two-first"),
      },
      {
        name: "exact match with numeric 0 RangeLookup",
        formula: "=VLOOKUP(2;A1:C4;3;0)",
        values: tbl,
        expected: number(200),
      },
      {
        name: "approximate match (default) returns last duplicate",
        formula: "=VLOOKUP(2.5;A1:C4;2)",
        values: tbl,
        expected: text("two-last"),
      },
      {
        name: "approximate match with explicit TRUE",
        formula: "=VLOOKUP(3;A1:C4;3;TRUE())",
        values: tbl,
        expected: number(250),
      },
      {
        name: "approximate match below min returns #N/A",
        formula: "=VLOOKUP(0;A1:C4;2)",
        values: tbl,
        expected: error("#N/A"),
      },
      {
        name: "exact match missing returns #N/A",
        formula: "=VLOOKUP(3;A1:C4;2;FALSE())",
        values: tbl,
        expected: error("#N/A"),
      },
      {
        name: "truncates fractional column index",
        formula: "=VLOOKUP(1;A1:C4;2.9;FALSE())",
        values: tbl,
        expected: text("one"),
      },
      {
        name: "column index 0 returns #VALUE!",
        formula: "=VLOOKUP(1;A1:C4;0;FALSE())",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "negative column index returns #VALUE!",
        formula: "=VLOOKUP(1;A1:C4;-1;FALSE())",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "fractional column index < 1 returns #VALUE!",
        formula: "=VLOOKUP(1;A1:C4;0.9;FALSE())",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "column index > table width returns #REF!",
        formula: "=VLOOKUP(1;A1:C4;4;FALSE())",
        values: tbl,
        expected: error("#REF!"),
      },
      {
        name: "returns error value from target cell",
        formula: "=VLOOKUP(4;A1:C4;3;FALSE())",
        values: tbl,
        expected: error("#DIV/0!"),
      },
      {
        name: "propagates lookup error",
        formula: "=VLOOKUP(NA();A1:C4;2;FALSE())",
        values: tbl,
        expected: error("#N/A"),
      },
      {
        name: "propagates index error",
        formula: "=VLOOKUP(1;A1:C4;1/0;FALSE())",
        values: tbl,
        expected: error("#DIV/0!"),
      },
      {
        name: "rejects non-boolean text RangeLookup",
        formula: '=VLOOKUP(1;A1:C4;2;"FALSE")',
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "rejects scalar literal data source",
        formula: "=VLOOKUP(1;1;1;FALSE())",
        expected: error("#VALUE!"),
      },
      {
        name: "rejects arity < 3",
        formula: "=VLOOKUP(1;A1:C4)",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "rejects arity > 4",
        formula: "=VLOOKUP(1;A1:C4;2;FALSE();1)",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "case-insensitive text exact match",
        formula: '=VLOOKUP("ALPHA";A1:B2;2;FALSE())',
        values: {
          "cell:A1": text("alpha"),
          "cell:B1": number(10),
          "cell:A2": text("beta"),
          "cell:B2": number(20),
        },
        expected: number(10),
      },
      {
        name: "text approximate match does not fall back to number (#N/A)",
        formula: '=VLOOKUP("a";A1:B2;2;TRUE())',
        values: {
          "cell:A1": number(1),
          "cell:B1": number(10),
          "cell:A2": text("b"),
          "cell:B2": number(20),
        },
        expected: error("#N/A"),
      },
      {
        name: "logical approximate match follows text (Number < Text < Logical)",
        formula: "=VLOOKUP(TRUE();A1:B2;2;TRUE())",
        values: {
          "cell:A1": number(1),
          "cell:B1": number(10),
          "cell:A2": text("z"),
          "cell:B2": number(20),
        },
        expected: number(20),
      },
      {
        name: "single cell data source works with index 1",
        formula: "=VLOOKUP(5;A1;1;FALSE())",
        values: { "cell:A1": number(5) },
        expected: number(5),
      },
    ];

    it.each(cases)("$name", async ({ formula, values, expected }) => {
      expect(await run(formula, values)).toEqual(expected);
    });
  });

  describe("HLOOKUP (§6.14.5)", () => {
    const tbl: Readonly<Record<string, Value>> = {
      "cell:A1": number(1),
      "cell:B1": number(2),
      "cell:C1": number(2),
      "cell:D1": number(4),
      "cell:A2": text("one"),
      "cell:B2": text("two-first"),
      "cell:C2": text("two-last"),
      "cell:D2": error("#NUM!"),
    };

    const cases: readonly {
      readonly name: string;
      readonly formula: string;
      readonly values?: Readonly<Record<string, Value>>;
      readonly expected: Value;
    }[] = [
      {
        name: "exact match returns first duplicate",
        formula: "=HLOOKUP(2;A1:D2;2;FALSE())",
        values: tbl,
        expected: text("two-first"),
      },
      {
        name: "approximate match (default) returns last duplicate",
        formula: "=HLOOKUP(2.5;A1:D2;2)",
        values: tbl,
        expected: text("two-last"),
      },
      {
        name: "approximate match below min returns #N/A",
        formula: "=HLOOKUP(0;A1:D2;2)",
        values: tbl,
        expected: error("#N/A"),
      },
      {
        name: "exact match missing returns #N/A",
        formula: "=HLOOKUP(3;A1:D2;2;FALSE())",
        values: tbl,
        expected: error("#N/A"),
      },
      {
        name: "truncates fractional row index",
        formula: "=HLOOKUP(1;A1:D2;2.8;FALSE())",
        values: tbl,
        expected: text("one"),
      },
      {
        name: "row index 0 returns #VALUE!",
        formula: "=HLOOKUP(1;A1:D2;0;FALSE())",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "negative row index returns #VALUE!",
        formula: "=HLOOKUP(1;A1:D2;-2;FALSE())",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "row index > table height returns #REF!",
        formula: "=HLOOKUP(1;A1:D2;3;FALSE())",
        values: tbl,
        expected: error("#REF!"),
      },
      {
        name: "returns error value from target cell",
        formula: "=HLOOKUP(4;A1:D2;2;FALSE())",
        values: tbl,
        expected: error("#NUM!"),
      },
      {
        name: "propagates lookup error",
        formula: "=HLOOKUP(1/0;A1:D2;2;FALSE())",
        values: tbl,
        expected: error("#DIV/0!"),
      },
      {
        name: "rejects scalar literal data source",
        formula: "=HLOOKUP(1;1;1;FALSE())",
        expected: error("#VALUE!"),
      },
      {
        name: "rejects arity < 3",
        formula: "=HLOOKUP(1;A1:D2)",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "rejects arity > 4",
        formula: "=HLOOKUP(1;A1:D2;2;FALSE();1)",
        values: tbl,
        expected: error("#VALUE!"),
      },
      {
        name: "case-insensitive text exact match",
        formula: '=HLOOKUP("BETA";A1:B2;2;FALSE())',
        values: {
          "cell:A1": text("alpha"),
          "cell:B1": text("beta"),
          "cell:A2": number(10),
          "cell:B2": number(20),
        },
        expected: number(20),
      },
      {
        name: "text approximate match does not fall back to number (#N/A)",
        formula: '=HLOOKUP("a";A1:B2;2;TRUE())',
        values: {
          "cell:A1": number(1),
          "cell:B1": text("b"),
          "cell:A2": number(10),
          "cell:B2": number(20),
        },
        expected: error("#N/A"),
      },
      {
        name: "logical approximate match follows text (Number < Text < Logical)",
        formula: "=HLOOKUP(TRUE();A1:B2;2;TRUE())",
        values: {
          "cell:A1": number(1),
          "cell:B1": text("z"),
          "cell:A2": number(10),
          "cell:B2": number(20),
        },
        expected: number(20),
      },
    ];

    it.each(cases)("$name", async ({ formula, values, expected }) => {
      expect(await run(formula, values)).toEqual(expected);
    });
  });
});
