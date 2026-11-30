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
  type Scalar,
  text,
  type Value,
} from "../src/index.js";

const run = (
  formula: string,
  bindings: ReadonlyMap<string, Value> = new Map(),
  options: EvalOptions = {},
) =>
  Effect.runPromise(
    evaluate(parseSync(formula), options).pipe(
      Effect.provide(Layer.merge(memory(bindings), emptyFunctions)),
    ),
  );

const expectClose = (result: Value, expected: number, digits = 9) => {
  expect(result._tag).toBe("Number");
  if (result._tag === "Number") expect(result.value).toBeCloseTo(expected, digits);
};

describe("ODF 1.4 Math & Trig audit", () => {
  it("audits ABS, INT, EVEN, ODD, FACT sign, rounding, truncation, and domain boundaries", async () => {
    const exactCases: readonly [string, Scalar][] = [
      // ABS (§6.16.2)
      ["=ABS(-5.5)", number(5.5)],
      ["=ABS(0)", number(0)],
      ["=ABS(-0)", number(0)],
      ["=ABS(TRUE())", number(1)],
      ['=ABS("-3.25")', number(3.25)],
      ['=ABS("bad")', error("#VALUE!")],
      ["=ABS(1/0)", error("#DIV/0!")],
      ["=ABS()", error("#VALUE!")],
      ["=ABS(1;2)", error("#VALUE!")],
      // INT (§6.17.2)
      ["=INT(2.9)", number(2)],
      ["=INT(-2.1)", number(-3)],
      ["=INT(-2)", number(-2)],
      ["=INT(0)", number(0)],
      ["=INT(FALSE())", number(0)],
      ["=INT()", error("#VALUE!")],
      // EVEN (§6.16.30)
      ["=EVEN(0)", number(0)],
      ["=EVEN(-0)", number(0)],
      ["=EVEN(0.1)", number(2)],
      ["=EVEN(2)", number(2)],
      ["=EVEN(2.1)", number(4)],
      ["=EVEN(-0.1)", number(-2)],
      ["=EVEN(-2)", number(-2)],
      ["=EVEN(-2.1)", number(-4)],
      ["=EVEN()", error("#VALUE!")],
      // ODD (§6.16.44)
      ["=ODD(0)", number(1)],
      ["=ODD(0.1)", number(1)],
      ["=ODD(1)", number(1)],
      ["=ODD(1.1)", number(3)],
      ["=ODD(2)", number(3)],
      ["=ODD(-0.1)", number(-1)],
      ["=ODD(-1)", number(-1)],
      ["=ODD(-1.1)", number(-3)],
      ["=ODD(-2)", number(-3)],
      ["=ODD()", error("#VALUE!")],
      // FACT (§6.16.32)
      ["=FACT(0)", number(1)],
      ["=FACT(1)", number(1)],
      ["=FACT(5)", number(120)],
      ["=FACT(5.9)", number(120)],
      ["=FACT(-0.5)", error("#NUM!")],
      ["=FACT(-1)", error("#NUM!")],
      ["=FACT(171)", error("#NUM!")],
      ["=FACT()", error("#VALUE!")],
      ["=FACT(#N/A)", error("#N/A")],
    ];
    for (const [formula, expected] of exactCases) {
      const actual = await run(formula);
      expect(actual, formula).toEqual(expected);
      if (actual._tag === "Number" && actual.value === 0)
        expect(Object.is(actual.value, 0), `${formula} should not be -0`).toBe(true);
    }
    const fact170 = await run("=FACT(170)");
    expect(fact170._tag).toBe("Number");
  });

  it("audits trig and inverse trig domain boundaries and quadrants", async () => {
    const closeCases: readonly [string, number][] = [
      ["=SIN(0)", 0],
      ["=SIN(PI()/2)", 1],
      ["=COS(0)", 1],
      ["=COS(PI())", -1],
      ["=TAN(0)", 0],
      ["=TAN(PI()/4)", 1],
      ["=ACOS(1)", 0],
      ["=ACOS(0)", Math.PI / 2],
      ["=ACOS(-1)", Math.PI],
      ["=ASIN(0)", 0],
      ["=ASIN(1)", Math.PI / 2],
      ["=ASIN(-1)", -Math.PI / 2],
      ["=ATAN(0)", 0],
      ["=ATAN(1)", Math.PI / 4],
      ["=ATAN(-1)", -Math.PI / 4],
      ["=ATAN2(1;0)", 0],
      ["=ATAN2(0;1)", Math.PI / 2],
      ["=ATAN2(-1;0)", Math.PI],
      ["=ATAN2(-1;-0)", Math.PI],
      ["=ATAN2(0;-1)", -Math.PI / 2],
      ["=ATAN2(-1;-1)", (-3 * Math.PI) / 4],
      ["=DEGREES(PI())", 180],
      ["=DEGREES(0)", 0],
      ["=RADIANS(180)", Math.PI],
      ["=RADIANS(0)", 0],
    ];
    for (const [formula, expected] of closeCases) expectClose(await run(formula), expected);

    const errorCases: readonly [string, Scalar][] = [
      ["=ACOS(1.0001)", error("#NUM!")],
      ["=ACOS(-1.0001)", error("#NUM!")],
      ["=ASIN(1.0001)", error("#NUM!")],
      ["=ASIN(-1.0001)", error("#NUM!")],
      ["=ATAN2(0;0)", error("#NUM!")],
      ["=ATAN2(1)", error("#VALUE!")],
      ["=ATAN2(1;2;3)", error("#VALUE!")],
      ["=SIN()", error("#VALUE!")],
      ["=COS()", error("#VALUE!")],
      ["=TAN()", error("#VALUE!")],
      ["=DEGREES()", error("#VALUE!")],
      ["=RADIANS()", error("#VALUE!")],
      ["=DEGREES(1e308)", error("#NUM!")],
    ];
    for (const [formula, expected] of errorCases)
      expect(await run(formula), formula).toEqual(expected);
  });

  it("audits EXP, LN, LOG, LOG10, SQRT, POWER, MOD, ROUND, TRUNC", async () => {
    const exactCases: readonly [string, Scalar][] = [
      // EXP (§6.16.31)
      ["=EXP(0)", number(1)],
      ["=EXP(1000)", error("#NUM!")],
      ["=EXP(-1000)", number(0)],
      ["=EXP()", error("#VALUE!")],
      // LN (§6.16.39)
      ["=LN(1)", number(0)],
      ["=LN(0)", error("#NUM!")],
      ["=LN(-1)", error("#NUM!")],
      ["=LN()", error("#VALUE!")],
      // LOG10 (§6.16.41)
      ["=LOG10(1)", number(0)],
      ["=LOG10(1000)", number(3)],
      ["=LOG10(0)", error("#NUM!")],
      ["=LOG10(-10)", error("#NUM!")],
      ["=LOG10()", error("#VALUE!")],
      // LOG (§6.16.40)
      ["=LOG(1000)", number(3)],
      ["=LOG(1000;10)", number(3)],
      ["=LOG(8;2)", number(3)],
      ["=LOG(0)", error("#NUM!")],
      ["=LOG(-1;10)", error("#NUM!")],
      ["=LOG(10;0)", error("#NUM!")],
      ["=LOG(10;-2)", error("#NUM!")],
      ["=LOG(10;1)", error("#NUM!")],
      ["=LOG()", error("#VALUE!")],
      ["=LOG(10;2;3)", error("#VALUE!")],
      // SQRT (§6.16.58)
      ["=SQRT(0)", number(0)],
      ["=SQRT(9)", number(3)],
      ["=SQRT(-1)", error("#NUM!")],
      ["=SQRT()", error("#VALUE!")],
      // POWER (§6.16.46)
      ["=POWER(2;10)", number(1024)],
      ["=POWER(-2;3)", number(-8)],
      ["=POWER(0;0)", error("#NUM!")],
      ["=POWER(0;-1)", error("#NUM!")],
      ["=POWER(-2;0.5)", error("#NUM!")],
      ["=POWER(2;1024)", error("#NUM!")],
      ["=POWER(2)", error("#VALUE!")],
      // MOD (§6.16.42)
      ["=MOD(10;3)", number(1)],
      ["=MOD(-10;3)", number(2)],
      ["=MOD(10;-3)", number(-2)],
      ["=MOD(-10;-3)", number(-1)],
      ["=MOD(0;5)", number(0)],
      ["=MOD(0;-5)", number(0)],
      ["=MOD(5;0)", error("#DIV/0!")],
      ["=MOD(5)", error("#VALUE!")],
      // ROUND (§6.17.5)
      ["=ROUND(2.5)", number(3)],
      ["=ROUND(-2.5)", number(-3)],
      ["=ROUND(1.005;2)", number(1.01)],
      ["=ROUND(-1.005;2)", number(-1.01)],
      ["=ROUND(125;-1)", number(130)],
      ["=ROUND(-125;-1)", number(-130)],
      ["=ROUND(1.234;1.9)", number(1.2)],
      ["=ROUND(123.45;-1.9)", number(120)],
      ["=ROUND(1.25;309)", number(1.25)],
      ["=ROUND(1.25;-400)", number(0)],
      ["=ROUND(1.5e308;-308)", error("#NUM!")],
      ["=ROUND()", error("#VALUE!")],
      ["=ROUND(1;2;3)", error("#VALUE!")],
      // TRUNC (§6.17.8)
      ["=TRUNC(1.9)", number(1)],
      ["=TRUNC(-1.9)", number(-1)],
      ["=TRUNC(1.25;1)", number(1.2)],
      ["=TRUNC(-1.25;1)", number(-1.2)],
      ["=TRUNC(123.45;-1)", number(120)],
      ["=TRUNC(-123.45;-1)", number(-120)],
      ["=TRUNC(1.25;1.9)", number(1.2)],
      ["=TRUNC(123.45;-1.9)", number(120)],
      ["=TRUNC(1.25;309)", number(1.25)],
      ["=TRUNC(1.25;-400)", number(0)],
      ["=TRUNC()", error("#VALUE!")],
      ["=TRUNC(1;2;3)", error("#VALUE!")],
    ];
    for (const [formula, expected] of exactCases)
      expect(await run(formula), formula).toEqual(expected);
    expectClose(await run("=EXP(1)"), Math.E);
    expectClose(await run("=LN(EXP(2))"), 2);
  });

  it("audits SUM and PRODUCT arity, empty ranges, coercion, and error propagation", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("10")],
      ["cell:A3", bool(true)],
      ["cell:B1", number(2)],
      ["cell:B2", number(3)],
      ["cell:B3", error("#N/A")],
    ]);
    const cases: readonly [string, Scalar][] = [
      ["=SUM()", error("#VALUE!")],
      ["=SUM(A1:A3)", number(0)],
      ['=SUM(B1:B2;TRUE();"5")', number(11)],
      ["=SUM(B1:B3)", error("#N/A")],
      ['=SUM("bad")', error("#VALUE!")],
      ["=PRODUCT()", error("#VALUE!")],
      ["=PRODUCT(A1:A3)", number(0)],
      ["=PRODUCT(B1:B2)", number(6)],
      ["=PRODUCT(B1:B2;A1:A3)", number(6)],
      ['=PRODUCT(TRUE();"4";B1)', number(8)],
      ["=PRODUCT(B1:B3)", error("#N/A")],
      ['=PRODUCT("bad")', error("#VALUE!")],
      ["=PRODUCT(1e308;2)", error("#NUM!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });

  it("audits COUNTIF, SUMIF, AVERAGEIF criteria, errors, omitted result range, and grid bounds", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", number(1)],
      ["cell:A2", number(5)],
      ["cell:A3", error("#DIV/0!")],
      ["cell:A4", text("apple")],
      ["cell:B1", number(10)],
      ["cell:B2", number(20)],
      ["cell:B3", number(30)],
      ["cell:B4", error("#N/A")],
    ]);
    const cases: readonly [string, Scalar][] = [
      ['=COUNTIF(A1:A4;">0")', number(2)],
      ['=COUNTIF(A1:A4;"APPLE")', number(1)],
      ["=COUNTIF(A1:A4;#N/A)", error("#N/A")],
      ["=COUNTIF(A1:A4)", error("#VALUE!")],
      ['=COUNTIF(A1:A4;">0";B1:B4)', error("#VALUE!")],
      ['=SUMIF(A1:A4;">0")', number(6)],
      ['=SUMIF(A1:A4;">0";)', number(6)],
      ['=SUMIF(A1:A4;">0";B1)', number(30)],
      ['=SUMIF(A1:A4;"apple";B1)', error("#N/A")],
      ['=SUMIF(A1:A4;">100")', number(0)],
      ['=AVERAGEIF(A1:A4;">0")', number(3)],
      ['=AVERAGEIF(A1:A4;">0";)', number(3)],
      ['=AVERAGEIF(A1:A4;">0";B1)', number(15)],
      ['=AVERAGEIF(A1:A4;"apple";B1)', error("#N/A")],
      ['=AVERAGEIF(A1:A4;">100")', error("#DIV/0!")],
      ["=SUMIF(A1:A4)", error("#VALUE!")],
      ["=AVERAGEIF(A1:A4)", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);

    const gridBindings = new Map<string, Value>([
      ["cell:A1", number(1)],
      ["cell:A2", number(2)],
      ["cell:B1", number(10)],
      ["cell:B2", number(20)],
    ]);
    expect(
      await run('=SUMIF(A1:A2;">0";B2)', gridBindings, { grid: { rows: 2, columns: 2 } }),
    ).toEqual(number(20));
    expect(
      await run('=AVERAGEIF(A1:A2;">0";B2)', gridBindings, { grid: { rows: 2, columns: 2 } }),
    ).toEqual(number(20));
  });
});

describe("ODF 1.4 Text audit", () => {
  it("audits LEN, LOWER, UPPER, TRIM, PROPER, EXACT, T", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("  a\tb   c  ")],
    ]);
    const cases: readonly [string, Scalar][] = [
      // LEN (§6.20.13)
      ['=LEN("")', number(0)],
      ['=LEN("a😀b")', number(3)],
      ["=LEN(A1)", number(0)],
      ["=LEN(1234)", number(4)],
      ["=LEN(TRUE())", number(4)],
      ["=LEN(1/0)", error("#DIV/0!")],
      ["=LEN()", error("#VALUE!")],
      // LOWER / UPPER (§6.20.14, §6.20.27)
      ['=LOWER("AbC 123")', text("abc 123")],
      ['=UPPER("AbC 123")', text("ABC 123")],
      ["=LOWER(A1)", text("")],
      ["=UPPER(FALSE())", text("FALSE")],
      ["=LOWER()", error("#VALUE!")],
      ["=UPPER()", error("#VALUE!")],
      // TRIM (§6.20.24) — U+0020 spaces only
      ['=TRIM("   hello   world   ")', text("hello world")],
      ['=TRIM("     ")', text("")],
      ["=TRIM(A2)", text("a\tb c")],
      ["=TRIM()", error("#VALUE!")],
      // PROPER (§6.20.16)
      ['=PROPER("hello WORLD")', text("Hello World")],
      ['=PROPER("2-way o\'reilly café")', text("2-Way O'Reilly Café")],
      ['=PROPER("")', text("")],
      ["=PROPER(123)", text("123")],
      ["=PROPER()", error("#VALUE!")],
      // EXACT (§6.20.8)
      ['=EXACT("abc";"abc")', bool(true)],
      ['=EXACT("abc";"ABC")', bool(false)],
      ['=EXACT(123;"123")', bool(true)],
      ['=EXACT(A1;"")', bool(true)],
      ['=EXACT("a")', error("#VALUE!")],
      ['=EXACT("a";1/0)', error("#DIV/0!")],
      // T (§6.20.22)
      ['=T("abc")', text("abc")],
      ['=T("")', text("")],
      ["=T(123)", text("")],
      ["=T(TRUE())", text("")],
      ["=T(A1)", text("")],
      ["=T(#N/A)", error("#N/A")],
      ["=T()", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });

  it("audits LEFT, RIGHT, MID, REPT, FIND, REPLACE, SUBSTITUTE bounds and Unicode indexing", async () => {
    const cases: readonly [string, Scalar][] = [
      // LEFT / RIGHT (§6.20.12, §6.20.19)
      ['=LEFT("😀bc")', text("😀")],
      ['=LEFT("abcd";0)', text("")],
      ['=LEFT("abcd";10)', text("abcd")],
      ['=LEFT("abcd";2.9)', text("ab")],
      ['=LEFT("abcd";-0.5)', error("#VALUE!")],
      ['=RIGHT("a😀c")', text("c")],
      ['=RIGHT("a😀c";2)', text("😀c")],
      ['=RIGHT("abcd";0)', text("")],
      ['=RIGHT("abcd";10)', text("abcd")],
      ['=RIGHT("abcd";-1)', error("#VALUE!")],
      ["=LEFT()", error("#VALUE!")],
      ["=RIGHT()", error("#VALUE!")],
      // MID (§6.20.15)
      ['=MID("a😀cd";2;2)', text("😀c")],
      ['=MID("abcd";2;0)', text("")],
      ['=MID("abcd";10;2)', text("")],
      ['=MID("abcd";0.5;2)', error("#VALUE!")],
      ['=MID("abcd";1;-0.5)', error("#VALUE!")],
      ['=MID("abcd";1)', error("#VALUE!")],
      // REPT (§6.20.18)
      ['=REPT("ab";3)', text("ababab")],
      ['=REPT("ab";2.9)', text("abab")],
      ['=REPT("ab";0)', text("")],
      ['=REPT("ab";-0.5)', error("#VALUE!")],
      ['=REPT("a";32768)', error("#VALUE!")],
      ['=REPT("a")', error("#VALUE!")],
      // FIND (§6.20.9)
      ['=FIND("b";"a😀b")', number(3)],
      ['=FIND("";"abc";1)', number(1)],
      ['=FIND("";"abc";4)', number(4)],
      ['=FIND("";"";1)', number(1)],
      ['=FIND("";"abc";5)', error("#VALUE!")],
      ['=FIND("a";"abc";4)', error("#VALUE!")],
      ['=FIND("a";"abc";0.5)', error("#VALUE!")],
      ['=FIND("a";"abc";0)', error("#VALUE!")],
      ['=FIND("A";"abc")', error("#VALUE!")],
      ['=FIND("a";"abca";2.9)', number(4)],
      ['=FIND("a")', error("#VALUE!")],
      // REPLACE (§6.20.17)
      ['=REPLACE("a😀cd";2;1;"X")', text("aXcd")],
      ['=REPLACE("abcd";2;0;"X")', text("aXbcd")],
      ['=REPLACE("abcd";2.5;0.5;"X")', text("aXcd")],
      ['=REPLACE("abcd";2.5;1.5;"X")', text("aXd")],
      ['=REPLACE("abcd";0;1;"X")', error("#VALUE!")],
      ['=REPLACE("abcd";1;-1;"X")', error("#VALUE!")],
      ['=REPLACE("abcd";1;1)', error("#VALUE!")],
      // SUBSTITUTE (§6.20.21)
      ['=SUBSTITUTE("ababab";"ab";"X")', text("XXX")],
      ['=SUBSTITUTE("ababab";"ab";"X";2)', text("abXab")],
      ['=SUBSTITUTE("ababab";"ab";"X";2.9)', text("abXab")],
      ['=SUBSTITUTE("ababab";"ab";"X";5)', text("ababab")],
      ['=SUBSTITUTE("abab";"a";"$&";1)', text("$&bab")],
      ['=SUBSTITUTE("abc";"";"X")', text("abc")],
      ['=SUBSTITUTE("abc";"a";"X";0)', error("#VALUE!")],
      ['=SUBSTITUTE("abc";"a";"X";0.5)', error("#VALUE!")],
      ['=SUBSTITUTE("abc";"a";"X";-1)', error("#VALUE!")],
      ['=SUBSTITUTE("abc";"a")', error("#VALUE!")],
    ];
    for (const [formula, expected] of cases) expect(await run(formula), formula).toEqual(expected);
  });

  it("audits VALUE coercion, error propagation, and arity", async () => {
    const bindings = new Map<string, Value>([["cell:A1", blank]]);
    const cases: readonly [string, Scalar][] = [
      ["=VALUE(42)", number(42)],
      ['=VALUE("  -1,234.50 ")', number(-1234.5)],
      ['=VALUE("+$1,000.25")', number(1000.25)],
      ['=VALUE("-0 1/2")', number(-0.5)],
      ['=VALUE("1 2/0")', error("#VALUE!")],
      ['=VALUE("$")', error("#VALUE!")],
      ['=VALUE(".")', error("#VALUE!")],
      ['=VALUE("")', error("#VALUE!")],
      ["=VALUE(A1)", error("#VALUE!")],
      ["=VALUE(TRUE())", error("#VALUE!")],
      ["=VALUE(1/0)", error("#DIV/0!")],
      ["=VALUE()", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });
});

describe("ODF 1.4 Logical & Info audit", () => {
  it("audits AND, OR, NOT, IF, IFERROR coercion, empty ranges, errors, and laziness", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("ignored")],
      ["cell:A3", bool(false)],
      ["cell:B1", number(1)],
      ["cell:B2", number(0)],
      ["cell:B3", error("#N/A")],
    ]);
    const cases: readonly [string, Scalar][] = [
      // AND (§6.15.2)
      ["=AND(TRUE();1;-2)", bool(true)],
      ["=AND(TRUE();0)", bool(false)],
      ["=AND(A1)", bool(false)],
      ["=AND(A2)", error("#VALUE!")],
      ["=AND(A1:A3)", error("#VALUE!")],
      ["=AND(B1:B2)", bool(false)],
      ["=AND(FALSE();1/0)", error("#DIV/0!")],
      ["=AND(B1:B3)", error("#N/A")],
      ["=AND()", error("#VALUE!")],
      // OR (§6.15.8)
      ["=OR(FALSE();0;A1)", bool(false)],
      ["=OR(FALSE();2)", bool(true)],
      ["=OR(A2)", error("#VALUE!")],
      ["=OR(A1:A3)", error("#VALUE!")],
      ["=OR(B1:B2)", bool(true)],
      ["=OR(TRUE();1/0)", error("#DIV/0!")],
      ["=OR(B1:B3)", error("#N/A")],
      ["=OR()", error("#VALUE!")],
      // NOT (§6.15.7)
      ["=NOT(TRUE())", bool(false)],
      ["=NOT(FALSE())", bool(true)],
      ["=NOT(0)", bool(true)],
      ["=NOT(-5)", bool(false)],
      ["=NOT(A1)", bool(true)],
      ["=NOT(A2)", error("#VALUE!")],
      ["=NOT(1/0)", error("#DIV/0!")],
      ["=NOT()", error("#VALUE!")],
      ["=NOT(1;2)", error("#VALUE!")],
      // IF (§6.15.4)
      ["=IF(TRUE())", bool(true)],
      ["=IF(FALSE())", bool(false)],
      ["=IF(2)", bool(true)],
      ["=IF(0)", bool(false)],
      ["=IF(TRUE();)", number(0)],
      ["=IF(FALSE();9)", bool(false)],
      ["=IF(TRUE();;9)", number(0)],
      ["=IF(FALSE();9;)", number(0)],
      ["=IF(TRUE();A1;1/0)", blank],
      ['=IF("text";1;2)', error("#VALUE!")],
      // IFERROR (§6.15.5, Medium Group)
      ["=IFERROR(1/0;99)", number(99)],
      ["=IFERROR(NA();42)", number(42)],
      ["=IFERROR(7;1/0)", number(7)],
      ["=IFERROR(A1;99)", blank],
      ["=IFERROR(1)", error("#VALUE!")],
      ["=IFERROR(1;2;3)", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });

  it("audits all IS* error-absorbing predicates and N conversion", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", number(0)],
      ["cell:A3", text("")],
      ["cell:A4", bool(true)],
      ["cell:A5", error("#DIV/0!")],
      ["cell:A6", error("#N/A")],
    ]);
    const cases: readonly [string, Scalar][] = [
      // ISBLANK (§6.13.14)
      ["=ISBLANK(A1)", bool(true)],
      ["=ISBLANK(A2)", bool(false)],
      ["=ISBLANK(A3)", bool(false)],
      ["=ISBLANK(A5)", bool(false)],
      ["=ISBLANK(A6)", bool(false)],
      ["=ISBLANK()", error("#VALUE!")],
      // ISERROR (§6.13.16)
      ["=ISERROR(A5)", bool(true)],
      ["=ISERROR(A6)", bool(true)],
      ["=ISERROR(A1)", bool(false)],
      ["=ISERROR(A2)", bool(false)],
      ["=ISERROR()", error("#VALUE!")],
      // ISERR (§6.13.15)
      ["=ISERR(A5)", bool(true)],
      ["=ISERR(A6)", bool(false)],
      ["=ISERR(A2)", bool(false)],
      ["=ISERR()", error("#VALUE!")],
      // ISNA (§6.13.20)
      ["=ISNA(A6)", bool(true)],
      ["=ISNA(A5)", bool(false)],
      ["=ISNA(A2)", bool(false)],
      ["=ISNA()", error("#VALUE!")],
      // ISNUMBER (§6.13.22)
      ["=ISNUMBER(A2)", bool(true)],
      ["=ISNUMBER(A1)", bool(false)],
      ["=ISNUMBER(A3)", bool(false)],
      ["=ISNUMBER(A4)", bool(false)],
      ["=ISNUMBER(A5)", bool(false)],
      ['=ISNUMBER("123")', bool(false)],
      ["=ISNUMBER()", error("#VALUE!")],
      // ISTEXT (§6.13.25)
      ["=ISTEXT(A3)", bool(true)],
      ["=ISTEXT(A1)", bool(false)],
      ["=ISTEXT(A2)", bool(false)],
      ["=ISTEXT(A4)", bool(false)],
      ["=ISTEXT(A5)", bool(false)],
      ["=ISTEXT()", error("#VALUE!")],
      // ISLOGICAL (§6.13.19)
      ["=ISLOGICAL(A4)", bool(true)],
      ["=ISLOGICAL(A2)", bool(false)],
      ["=ISLOGICAL(A5)", bool(false)],
      ['=ISLOGICAL("TRUE")', bool(false)],
      ["=ISLOGICAL()", error("#VALUE!")],
      // ISNONTEXT (§6.13.21)
      ["=ISNONTEXT(A3)", bool(false)],
      ["=ISNONTEXT(A1)", bool(true)],
      ["=ISNONTEXT(A2)", bool(true)],
      ["=ISNONTEXT(A4)", bool(true)],
      ["=ISNONTEXT(A5)", bool(true)],
      ["=ISNONTEXT(A6)", bool(true)],
      ["=ISNONTEXT()", error("#VALUE!")],
      // N (§6.13.26)
      ["=N(7.5)", number(7.5)],
      ["=N(TRUE())", number(1)],
      ["=N(FALSE())", number(0)],
      ['=N("42")', number(0)],
      ["=N(A1)", number(0)],
      ["=N(A5)", error("#DIV/0!")],
      ["=N(A6)", error("#N/A")],
      ["=N()", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });
});

describe("ODF 1.4 Statistics audit", () => {
  it("audits COUNT, COUNTA, COUNTBLANK, MIN, MAX, AVERAGE", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("")],
      ["cell:A3", bool(true)],
      ["cell:A4", number(10)],
      ["cell:A5", error("#DIV/0!")],
      ["cell:B1", number(-5)],
      ["cell:B2", number(20)],
    ]);
    const cases: readonly [string, Scalar][] = [
      // COUNT (§6.13.6)
      ["=COUNT(A1:A5)", number(1)],
      ['=COUNT(A1:A5;TRUE();"3";"bad";1/0)', number(3)],
      ["=COUNT()", error("#VALUE!")],
      // COUNTA (§6.13.7)
      ["=COUNTA(A1:A5)", number(4)],
      ['=COUNTA(A1;"";1/0)', number(2)],
      ["=COUNTA()", error("#VALUE!")],
      // COUNTBLANK (§6.13.8)
      ["=COUNTBLANK(A1:A5)", number(1)],
      ["=COUNTBLANK(A1)", number(1)],
      ["=COUNTBLANK([.A1:.B2]![.A1:.A5])", number(1)],
      ["=COUNTBLANK(1)", error("#VALUE!")],
      ["=COUNTBLANK()", error("#VALUE!")],
      ["=COUNTBLANK(A1;A2)", error("#VALUE!")],
      // MIN / MAX (§6.18.48, §6.18.45)
      ["=MIN(A1:A3)", number(0)],
      ["=MAX(A1:A3)", number(0)],
      ["=MIN(B1:B2)", number(-5)],
      ["=MAX(B1:B2)", number(20)],
      ["=MIN(A1:A5)", error("#DIV/0!")],
      ["=MAX(A1:A5)", error("#DIV/0!")],
      ["=MIN()", error("#VALUE!")],
      ["=MAX()", error("#VALUE!")],
      // AVERAGE (§6.18.3)
      ["=AVERAGE(A1:A3)", error("#DIV/0!")],
      ["=AVERAGE(B1:B2)", number(7.5)],
      ["=AVERAGE(1e308;1e308)", number(1e308)],
      ["=AVERAGE(1e308;1e308;-1e308)", number((1 / 3) * 1e308)],
      ["=AVERAGE(A1:A5)", error("#DIV/0!")],
      ["=AVERAGE()", error("#VALUE!")],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);
  });

  it("audits STDEV, STDEVP, VAR, VARP sample counts, scaling, cancellation, and errors", async () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("ignored")],
      ["cell:B1", number(5)],
      ["cell:B2", error("#N/A")],
    ]);
    const cases: readonly [string, Scalar][] = [
      // Arity & minimum sample counts
      ["=STDEV()", error("#VALUE!")],
      ["=STDEVP()", error("#VALUE!")],
      ["=VAR()", error("#VALUE!")],
      ["=VARP()", error("#VALUE!")],
      ["=STDEV(A1:A2)", error("#DIV/0!")],
      ["=STDEVP(A1:A2)", error("#DIV/0!")],
      ["=VAR(A1:A2)", error("#DIV/0!")],
      ["=VARP(A1:A2)", error("#DIV/0!")],
      ["=STDEV(B1)", error("#DIV/0!")],
      ["=VAR(B1)", error("#DIV/0!")],
      ["=STDEVP(B1)", number(0)],
      ["=VARP(B1)", number(0)],
      // Error propagation
      ["=STDEV(B1:B2)", error("#N/A")],
      ["=STDEVP(B1:B2)", error("#N/A")],
      ["=VAR(B1:B2)", error("#N/A")],
      ["=VARP(B1:B2)", error("#N/A")],
      // Overflow / underflow / cancellation
      ["=STDEV(1e308;1e308)", number(0)],
      ["=VAR(1e308;1e308)", number(0)],
      ["=VAR(1e308;-1e308)", error("#NUM!")],
      ["=VARP(1e308;-1e308)", error("#NUM!")],
      ["=VAR(1e16;10000000000000002)", number(2)],
      ["=VARP(1e16;10000000000000002)", number(1)],
      ["=STDEVP(1e-200;-1e-200)", number(1e-200)],
    ];
    for (const [formula, expected] of cases)
      expect(await run(formula, bindings), formula).toEqual(expected);

    expectClose(await run("=STDEV(2;4;4;4;5;5;7;9)"), Math.sqrt(32 / 7));
    expectClose(await run("=STDEVP(2;4;4;4;5;5;7;9)"), 2);
    expectClose(await run("=VAR(2;4;4;4;5;5;7;9)"), 32 / 7);
    expectClose(await run("=VARP(2;4;4;4;5;5;7;9)"), 4);
    expectClose(await run("=STDEV(1e308;-1e308)"), Math.SQRT2 * 1e308);
    expectClose(await run("=STDEVP(1e308;-1e308)"), 1e308);
  });
});
