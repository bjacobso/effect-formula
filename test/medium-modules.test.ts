import { Option } from "effect";
import { describe, expect, it } from "vitest";
import { evaluateMediumDate, mediumDateNames } from "../src/MediumDate.js";
import { evaluateMediumMath, mediumMathNames } from "../src/MediumMath.js";
import { evaluateMediumStats, mediumStatsNames } from "../src/MediumStats.js";
import { evaluateMediumText, mediumTextNames } from "../src/MediumText.js";
import type { FormulaErrorCode, Scalar, Value } from "../src/Value.js";
import { blank, bool, error, number, range, text } from "../src/Value.js";

function unwrap(result: Option.Option<Scalar>): Scalar {
  expect(Option.isSome(result)).toBe(true);
  return Option.getOrThrow(result);
}

function expectNumber(actual: Scalar, expected: number, digits = 10): void {
  expect(actual._tag).toBe("Number");
  if (actual._tag === "Number") {
    expect(actual.value).toBeCloseTo(expected, digits);
  }
}

function expectError(actual: Scalar, code: FormulaErrorCode): void {
  expect(actual).toEqual(error(code));
}

function expectText(actual: Scalar, expected: string): void {
  expect(actual).toEqual(text(expected));
}

describe("MediumMath", () => {
  it("exposes all 27 Medium math function names and returns none for unknown", () => {
    expect(mediumMathNames.size).toBe(27);
    expect(Option.isNone(evaluateMediumMath("UNKNOWN", []))).toBe(true);
  });

  const numericCases: readonly (readonly [string, readonly Value[], number])[] = [
    // ROUNDUP
    ["ROUNDUP", [number(3.2), number(0)], 4],
    ["ROUNDUP", [number(4.56789), number(3)], 4.568],
    ["ROUNDUP", [number(-4.56789), number(1)], -4.6],
    ["ROUNDUP", [number(45678.91234), number(-2)], 45700],
    ["ROUNDUP", [number(3.0), number(0)], 3],
    ["ROUNDUP", [number(0), number(2)], 0],
    ["ROUNDUP", [number(2.1)], 3],
    // ROUNDDOWN
    ["ROUNDDOWN", [number(3.2), number(0)], 3],
    ["ROUNDDOWN", [number(4.56789), number(3)], 4.567],
    ["ROUNDDOWN", [number(-4.56789), number(1)], -4.5],
    ["ROUNDDOWN", [number(45678.91234), number(-2)], 45600],
    ["ROUNDDOWN", [number(2.9)], 2],
    // FLOOR
    ["FLOOR", [number(3.7), number(2)], 2],
    ["FLOOR", [number(-2.5), number(-2)], -2],
    ["FLOOR", [number(-2.5), number(-2), number(1)], -4],
    ["FLOOR", [number(1.58), number(0.1)], 1.5],
    ["FLOOR", [number(0.3), number(0.1)], 0.3],
    ["FLOOR", [number(0), number(5)], 0],
    ["FLOOR", [number(3.7)], 3],
    // CEILING
    ["CEILING", [number(2.5), number(1)], 3],
    ["CEILING", [number(-2.5), number(-2)], -4],
    ["CEILING", [number(-2.5), number(-2), number(1)], -2],
    ["CEILING", [number(-2.5), number(2)], -2],
    ["CEILING", [number(-2.5), number(2), number(1)], -4],
    ["CEILING", [number(1.5), number(0.1)], 1.5],
    ["CEILING", [number(5), number(0)], 0],
    ["CEILING", [number(2.1)], 3],
    // SIGN
    ["SIGN", [number(10)], 1],
    ["SIGN", [number(0)], 0],
    ["SIGN", [number(-0.0001)], -1],
    // MROUND
    ["MROUND", [number(10), number(3)], 9],
    ["MROUND", [number(-10), number(-3)], -9],
    ["MROUND", [number(1.3), number(0.2)], 1.4],
    ["MROUND", [number(5), number(0)], 0],
    ["MROUND", [number(2.5), number(5)], 5],
    // GCD & LCM
    ["GCD", [number(5), number(2)], 1],
    ["GCD", [number(24), number(36)], 12],
    ["GCD", [number(7), number(1)], 1],
    ["GCD", [number(5), number(0)], 5],
    ["GCD", [range([[number(12), number(18), number(24)]])], 6],
    ["LCM", [number(5), number(2)], 10],
    ["LCM", [number(24), number(36)], 72],
    ["LCM", [number(5), number(0)], 0],
    ["LCM", [range([[number(4), number(6), number(15)]])], 60],
    // COMBIN & PERMUT
    ["COMBIN", [number(8), number(2)], 28],
    ["COMBIN", [number(5), number(0)], 1],
    ["COMBIN", [number(5), number(5)], 1],
    ["COMBIN", [number(10.9), number(3.7)], 120],
    ["PERMUT", [number(5), number(2)], 20],
    ["PERMUT", [number(5), number(0)], 1],
    ["PERMUT", [number(5), number(5)], 120],
    // Hyperbolic & inverse hyperbolic
    ["ACOSH", [number(1)], 0],
    ["ACOSH", [number(10)], Math.acosh(10)],
    ["ASINH", [number(0)], 0],
    ["ASINH", [number(-2.5)], Math.asinh(-2.5)],
    ["ATANH", [number(0)], 0],
    ["ATANH", [number(0.5)], Math.atanh(0.5)],
    ["SINH", [number(1)], Math.sinh(1)],
    ["COSH", [number(0)], 1],
    ["TANH", [number(-2)], Math.tanh(-2)],
    // Reciprocal trig & inverse cotangent
    ["ACOT", [number(0)], Math.PI / 2],
    ["ACOT", [number(1)], Math.PI / 4],
    ["ACOT", [number(-1)], (3 * Math.PI) / 4],
    ["ACOTH", [number(6)], Math.atanh(1 / 6)],
    ["ACOTH", [number(-2)], Math.atanh(-0.5)],
    ["COT", [number(Math.PI / 4)], 1],
    ["CSC", [number(Math.PI / 2)], 1],
    ["SEC", [number(0)], 1],
    // QUOTIENT & SQRTPI
    ["QUOTIENT", [number(5), number(2)], 2],
    ["QUOTIENT", [number(-10), number(3)], -3],
    ["QUOTIENT", [number(4.5), number(3.1)], 1],
    ["SQRTPI", [number(0)], 0],
    ["SQRTPI", [number(1)], Math.sqrt(Math.PI)],
    ["SQRTPI", [number(2)], Math.sqrt(2 * Math.PI)],
    // SUMSQ
    ["SUMSQ", [number(3), number(4)], 25],
    [
      "SUMSQ",
      [
        range([
          [number(1), number(2), text("skip")],
          [number(3), blank, bool(true)],
        ]),
      ],
      14,
    ],
    // SUMPRODUCT
    [
      "SUMPRODUCT",
      [
        range([
          [number(3), number(4)],
          [number(8), number(6)],
          [number(1), number(9)],
        ]),
        range([
          [number(2), number(7)],
          [number(6), number(7)],
          [number(5), number(3)],
        ]),
      ],
      156,
    ],
    [
      "SUMPRODUCT",
      [range([[number(2), text("a"), blank]]), range([[number(5), number(10), number(20)]])],
      10,
    ],
    ["SUMPRODUCT", [number(4), number(5)], 20],
  ];

  it.each(numericCases)("evaluates %s(%j) = %s", (name, args, expected) => {
    expectNumber(unwrap(evaluateMediumMath(name, args)), expected);
  });

  const errorCases: readonly (readonly [string, readonly Value[], FormulaErrorCode])[] = [
    ["FLOOR", [number(5), number(0)], "#DIV/0!"],
    ["FLOOR", [number(2.5), number(-2)], "#NUM!"],
    ["FLOOR", [number(-2.5), number(2)], "#NUM!"],
    ["CEILING", [number(2.5), number(-2)], "#NUM!"],
    ["MROUND", [number(10), number(-3)], "#NUM!"],
    ["RANDBETWEEN", [number(10), number(5)], "#NUM!"],
    ["RAND", [number(1)], "#VALUE!"],
    ["GCD", [number(-4), number(2)], "#NUM!"],
    ["LCM", [number(-4), number(2)], "#NUM!"],
    ["COMBIN", [number(5), number(6)], "#NUM!"],
    ["COMBIN", [number(-1), number(0)], "#NUM!"],
    ["PERMUT", [number(3), number(5)], "#NUM!"],
    ["ACOSH", [number(0.5)], "#NUM!"],
    ["ATANH", [number(1)], "#NUM!"],
    ["ATANH", [number(-1)], "#NUM!"],
    ["ACOTH", [number(1)], "#NUM!"],
    ["ACOTH", [number(0)], "#NUM!"],
    ["COT", [number(0)], "#DIV/0!"],
    ["CSC", [number(0)], "#DIV/0!"],
    ["QUOTIENT", [number(5), number(0)], "#DIV/0!"],
    ["SQRTPI", [number(-1)], "#NUM!"],
    ["SUMPRODUCT", [range([[number(1), number(2)]]), range([[number(1)], [number(2)]])], "#VALUE!"],
    [
      "SUMPRODUCT",
      [range([[number(1), error("#DIV/0!")]]), range([[number(1), number(2)]])],
      "#DIV/0!",
    ],
  ];

  it.each(errorCases)("returns %s for invalid %s(%j)", (name, args, code) => {
    expectError(unwrap(evaluateMediumMath(name, args)), code);
  });

  it("evaluates RAND and RANDBETWEEN within bounds", () => {
    for (let i = 0; i < 20; i++) {
      const r = unwrap(evaluateMediumMath("RAND", []));
      expect(r._tag).toBe("Number");
      if (r._tag === "Number") {
        expect(r.value).toBeGreaterThanOrEqual(0);
        expect(r.value).toBeLessThan(1);
      }
      const rb = unwrap(evaluateMediumMath("RANDBETWEEN", [number(3), number(7)]));
      expect(rb._tag).toBe("Number");
      if (rb._tag === "Number") {
        expect(Number.isInteger(rb.value)).toBe(true);
        expect(rb.value).toBeGreaterThanOrEqual(3);
        expect(rb.value).toBeLessThanOrEqual(7);
      }
    }
    expectNumber(unwrap(evaluateMediumMath("RANDBETWEEN", [number(5), number(5)])), 5);
  });
});

describe("MediumText", () => {
  it("exposes all 11 Medium text function names and returns none for unknown", () => {
    expect(mediumTextNames.size).toBe(11);
    expect(Option.isNone(evaluateMediumText("UNKNOWN", []))).toBe(true);
  });

  const textCases: readonly (readonly [string, readonly Value[], string])[] = [
    ["CONCATENATE", [text("Hello"), text(" "), text("World")], "Hello World"],
    ["CONCATENATE", [text("n="), number(42), bool(true), blank], "n=42TRUE"],
    ["CHAR", [number(65)], "A"],
    ["CHAR", [number(97.9)], "a"],
    ["CLEAN", [text("Hi\x00\x07\n\tThere\x1F!")], "HiThere!"],
    ["UNICHAR", [number(65)], "A"],
    ["UNICHAR", [number(0x1f600)], "😀"],
    ["DOLLAR", [number(1234.567)], "$1,234.57"],
    ["DOLLAR", [number(-1234.567), number(2)], "($1,234.57)"],
    ["DOLLAR", [number(1234.567), number(-2)], "$1,200"],
    ["DOLLAR", [number(0), number(0)], "$0"],
    ["FIXED", [number(1234.567)], "1,234.57"],
    ["FIXED", [number(1234.567), number(1)], "1,234.6"],
    ["FIXED", [number(1234.567), number(2), bool(true)], "1234.57"],
    ["FIXED", [number(-1234.567), number(-1), bool(false)], "-1,230"],
    // TEXT numeric formats
    ["TEXT", [number(1234.567), text("0")], "1235"],
    ["TEXT", [number(1234.567), text("0.00")], "1234.57"],
    ["TEXT", [number(1234.567), text("#,##0")], "1,235"],
    ["TEXT", [number(1234.567), text("#,##0.00")], "1,234.57"],
    ["TEXT", [number(-1234.5), text("$#,##0.00")], "-$1,234.50"],
    ["TEXT", [number(0.285), text("0%")], "29%"],
    ["TEXT", [number(0.285), text("0.0%")], "28.5%"],
    ["TEXT", [number(42), text("0000")], "0042"],
    ["TEXT", [number(-5), text('0;(0);"zero"')], "(5)"],
    ["TEXT", [number(0), text('0;(0);"zero"')], "zero"],
    ["TEXT", [text("abc"), text("0")], "abc"],
    // TEXT date & time formats (2024-03-15 = serial 45366, 2026-07-23 = serial 46226, 2026-01-05 = serial 46027)
    ["TEXT", [number(46226), text("mm/dd/yyyy")], "07/23/2026"],
    ["TEXT", [number(46226), text("m/d/yyyy")], "7/23/2026"],
    ["TEXT", [number(46027), text("mm/dd/yyyy")], "01/05/2026"],
    ["TEXT", [number(46027), text("m/d/yyyy")], "1/5/2026"],
    ["TEXT", [number(45366), text("mm/dd/yy")], "03/15/24"],
    ["TEXT", [number(45366), text("yyyy-mm-dd")], "2024-03-15"],
    ["TEXT", [number(46226), text("dd/mm/yyyy")], "23/07/2026"],
    ["TEXT", [number(46226), text("yyyy/mm/dd")], "2026/07/23"],
    ["TEXT", [number(46027), text("mmm dd, yyyy")], "Jan 05, 2026"],
    ["TEXT", [number(45366), text("mmm d, yyyy")], "Mar 15, 2024"],
    ["TEXT", [number(46027), text("mmmm d, yyyy")], "January 5, 2026"],
    ["TEXT", [number(46226), text("dddd, mmmm d, yyyy")], "Thursday, July 23, 2026"],
    ["TEXT", [number(46226), text("ddd, mmm dd, yy")], "Thu, Jul 23, 26"],
    ["TEXT", [number(46226), text("mmmmm")], "J"],
    // Uppercase & mixed-case date/time format codes
    ["TEXT", [number(46226), text("MM/DD/YYYY")], "07/23/2026"],
    ["TEXT", [number(46226), text("YYYY-MM-DD")], "2026-07-23"],
    ["TEXT", [number(46027), text("MMM DD, YYYY")], "Jan 05, 2026"],
    ["TEXT", [number(45366.62853009259), text("HH:MM:SS")], "15:05:05"],
    // Time formats & AM/PM edge cases (midnight, noon, afternoon)
    ["TEXT", [number(45366.62853009259), text("hh:mm:ss")], "15:05:05"],
    ["TEXT", [number(45366.62853009259), text("h:mm")], "15:05"],
    ["TEXT", [number(45366.62853009259), text("hh:mm")], "15:05"],
    ["TEXT", [number(45366.62853009259), text("hh:mm:ss AM/PM")], "03:05:05 PM"],
    ["TEXT", [number(45366.62853009259), text("h:mm AM/PM")], "3:05 PM"],
    ["TEXT", [number(45366), text("hh:mm:ss AM/PM")], "12:00:00 AM"],
    ["TEXT", [number(45366 + 0.5), text("hh:mm:ss AM/PM")], "12:00:00 PM"],
    ["TEXT", [number(45366 + (9 * 3600 + 4 * 60 + 7) / 86400), text("h:mm")], "9:04"],
    ["TEXT", [number(45366 + (9 * 3600 + 4 * 60 + 7) / 86400), text("hh:mm")], "09:04"],
    [
      "TEXT",
      [number(45366 + (9 * 3600 + 4 * 60 + 7) / 86400), text("hh:mm:ss am/pm")],
      "09:04:07 am",
    ],
    // Context-sensitive m/mm disambiguation (both month mm and minute mm in same format)
    [
      "TEXT",
      [number(46226 + (14 * 3600 + 9 * 60 + 3) / 86400), text("yyyy-mm-dd hh:mm:ss")],
      "2026-07-23 14:09:03",
    ],
    [
      "TEXT",
      [number(46226 + (14 * 3600 + 9 * 60 + 3) / 86400), text("mm/dd/yyyy hh:mm")],
      "07/23/2026 14:09",
    ],
    [
      "TEXT",
      [number(46226 + (14 * 3600 + 9 * 60 + 3) / 86400), text("hh:mm mm/dd/yyyy")],
      "14:09 07/23/2026",
    ],
    ["TEXT", [number((9 * 60 + 5) / 86400), text("mm:ss")], "09:05"],
    ["TEXT", [number((9 * 60 + 5) / 86400), text("m:s")], "9:5"],
    [
      "TEXT",
      [number(46226 + (14 * 3600 + 9 * 60 + 3) / 86400), text('hh "hr" mm "min"')],
      "14 hr 09 min",
    ],
    // mmm / mmmm remain month even adjacent to h or s
    ["TEXT", [number(46226 + (14 * 3600 + 9 * 60) / 86400), text("h mmm")], "14 Jul"],
    // Elapsed time & midnight rollover & ISO string input
    ["TEXT", [number(1.5), text("[h]:mm:ss")], "36:00:00"],
    [
      "TEXT",
      [number(45366 + (23 * 3600 + 59 * 60 + 59.9) / 86400), text("yyyy-mm-dd hh:mm:ss")],
      "2024-03-16 00:00:00",
    ],
    ["TEXT", [text("2026-07-23"), text("mm/dd/yyyy")], "07/23/2026"],
    [
      "TEXT",
      [text("2026-07-23 14:09:03"), text("mm/dd/yyyy hh:mm:ss AM/PM")],
      "07/23/2026 02:09:03 PM",
    ],
  ];

  it.each(textCases)("evaluates %s(%j) = %j", (name, args, expected) => {
    expectText(unwrap(evaluateMediumText(name, args)), expected);
  });

  const numericCases: readonly (readonly [string, readonly Value[], number])[] = [
    ["SEARCH", [text("e"), text("Statements"), number(6)], 7],
    ["SEARCH", [text("STATE"), text("Statements")], 1],
    ["SEARCH", [text("m?n"), text("Statements")], 6],
    ["SEARCH", [text("s*t"), text("Statements")], 1],
    ["SEARCH", [text("a~*b"), text("xxa*byy")], 3],
    ["SEARCH", [text("a~?b"), text("a1b a?b")], 5],
    ["SEARCH", [text("~~"), text("foo~bar")], 4],
    ["SEARCH", [text(""), text("abc"), number(2)], 2],
    ["SEARCH", [text("b"), text("😀ab")], 3],
    ["CODE", [text("A")], 65],
    ["CODE", [text("Alphabet")], 65],
    ["UNICODE", [text("A")], 65],
    ["UNICODE", [text("😀abc")], 0x1f600],
    ["NUMBERVALUE", [text("2.500,27"), text(","), text(".")], 2500.27],
    ["NUMBERVALUE", [text("1,234.56")], 1234.56],
    ["NUMBERVALUE", [text(" 3.5% ")], 0.035],
    ["NUMBERVALUE", [text("9%%")], 0.0009],
    ["NUMBERVALUE", [text("")], 0],
    ["NUMBERVALUE", [blank], 0],
  ];

  it.each(numericCases)("evaluates %s(%j) = %s", (name, args, expected) => {
    expectNumber(unwrap(evaluateMediumText(name, args)), expected);
  });

  const errorCases: readonly (readonly [string, readonly Value[], FormulaErrorCode])[] = [
    ["CONCATENATE", [], "#VALUE!"],
    ["SEARCH", [text("xyz"), text("abc")], "#VALUE!"],
    ["SEARCH", [text("a"), text("abc"), number(0)], "#VALUE!"],
    ["SEARCH", [text("a"), text("abc"), number(5)], "#VALUE!"],
    ["CHAR", [number(0)], "#VALUE!"],
    ["CHAR", [number(256)], "#VALUE!"],
    ["CODE", [text("")], "#VALUE!"],
    ["UNICHAR", [number(0)], "#VALUE!"],
    ["UNICHAR", [number(0xd800)], "#VALUE!"],
    ["UNICHAR", [number(0x110000)], "#VALUE!"],
    ["UNICODE", [text("")], "#VALUE!"],
    ["NUMBERVALUE", [text("1.2.3")], "#VALUE!"],
    ["NUMBERVALUE", [text("1,234.5,6")], "#VALUE!"],
    ["NUMBERVALUE", [text("123"), text("."), text(".")], "#VALUE!"],
    ["NUMBERVALUE", [text("abc")], "#VALUE!"],
    ["TEXT", [number(-1), text("yyyy-mm-dd")], "#VALUE!"],
  ];

  it.each(errorCases)("returns %s for invalid %s(%j)", (name, args, code) => {
    expectError(unwrap(evaluateMediumText(name, args)), code);
  });
});

describe("MediumDate", () => {
  it("exposes all 12 Medium date function names and returns none for unknown", () => {
    expect(mediumDateNames.size).toBe(12);
    expect(Option.isNone(evaluateMediumDate("UNKNOWN", []))).toBe(true);
  });

  const d = (iso: string): Scalar => text(iso);
  const serial = (iso: string): number => {
    const res = unwrap(evaluateMediumDate("DATEVALUE", [text(iso)]));
    if (res._tag !== "Number") throw new Error(`Expected number for ${iso}`);
    return res.value;
  };

  const numericCases: readonly (readonly [string, readonly Value[], number])[] = [
    // DATEVALUE & TIMEVALUE
    ["DATEVALUE", [d("2024-03-15")], 45366],
    ["DATEVALUE", [d("03/15/2024")], 45366],
    ["DATEVALUE", [d("March 15, 2024")], 45366],
    ["DATEVALUE", [d("15-Mar-2024")], 45366],
    ["TIMEVALUE", [text("12:00:00")], 0.5],
    ["TIMEVALUE", [text("06:00")], 0.25],
    ["TIMEVALUE", [text("2:30 PM")], (14.5 * 3600) / 86400],
    ["TIMEVALUE", [text("12:00 AM")], 0],
    ["TIMEVALUE", [text("2024-03-15 18:00:00")], 0.75],
    // EDATE & EOMONTH
    ["EDATE", [d("2024-01-31"), number(1)], serial("2024-02-29")],
    ["EDATE", [d("2023-01-31"), number(1)], serial("2023-02-28")],
    ["EDATE", [d("2024-03-15"), number(-3)], serial("2023-12-15")],
    ["EOMONTH", [d("2024-01-15"), number(0)], serial("2024-01-31")],
    ["EOMONTH", [d("2024-01-15"), number(1)], serial("2024-02-29")],
    ["EOMONTH", [d("2024-03-15"), number(-1)], serial("2024-02-29")],
    // DATEDIF (all 6 units)
    ["DATEDIF", [d("2020-01-15"), d("2024-03-20"), text("Y")], 4],
    ["DATEDIF", [d("2020-05-15"), d("2024-03-20"), text("Y")], 3],
    ["DATEDIF", [d("2020-01-15"), d("2024-03-20"), text("M")], 50],
    ["DATEDIF", [d("2024-01-01"), d("2024-01-31"), text("D")], 30],
    ["DATEDIF", [d("2020-01-15"), d("2024-03-20"), text("YM")], 2],
    ["DATEDIF", [d("2020-01-25"), d("2024-03-20"), text("YM")], 1],
    ["DATEDIF", [d("2024-01-15"), d("2024-03-20"), text("MD")], 5],
    ["DATEDIF", [d("2024-01-25"), d("2024-03-10"), text("MD")], 14],
    ["DATEDIF", [d("2020-01-15"), d("2024-03-20"), text("YD")], 65],
    // DAYS
    ["DAYS", [d("2024-03-15"), d("2024-03-01")], 14],
    ["DAYS", [d("2024-03-01"), d("2024-03-15")], -14],
    // DAYS360
    ["DAYS360", [d("2024-01-01"), d("2024-12-31")], 360],
    ["DAYS360", [d("2024-01-31"), d("2024-03-31"), bool(false)], 60],
    ["DAYS360", [d("2024-01-31"), d("2024-03-31"), bool(true)], 60],
    ["DAYS360", [d("2024-02-29"), d("2024-03-31"), bool(false)], 30],
    ["DAYS360", [d("2024-02-29"), d("2024-03-31"), bool(true)], 31],
    // NETWORKDAYS
    ["NETWORKDAYS", [d("2024-01-01"), d("2024-01-07")], 5],
    [
      "NETWORKDAYS",
      [d("2024-01-01"), d("2024-01-07"), range([[d("2024-01-01")], [d("2024-01-06")]])],
      4,
    ],
    ["NETWORKDAYS", [d("2024-01-07"), d("2024-01-01")], -5],
    // WORKDAY
    ["WORKDAY", [d("2024-01-05"), number(1)], serial("2024-01-08")],
    ["WORKDAY", [d("2024-01-05"), number(2), d("2024-01-08")], serial("2024-01-10")],
    ["WORKDAY", [d("2024-01-08"), number(-1)], serial("2024-01-05")],
    ["WORKDAY", [d("2024-01-06"), number(0)], serial("2024-01-06")],
    // WEEKNUM & ISOWEEKNUM
    ["WEEKNUM", [d("2024-01-01"), number(1)], 1],
    ["WEEKNUM", [d("2024-01-07"), number(1)], 2],
    ["WEEKNUM", [d("2024-01-07"), number(2)], 1],
    ["WEEKNUM", [d("2024-01-08"), number(2)], 2],
    ["WEEKNUM", [d("2023-01-01"), number(21)], 52],
    ["ISOWEEKNUM", [d("2023-01-01")], 52],
    ["ISOWEEKNUM", [d("2024-01-01")], 1],
    ["ISOWEEKNUM", [d("2020-12-31")], 53],
    // YEARFRAC (basis 0..4)
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(0)], 0.5],
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(1)], 182 / 366],
    ["YEARFRAC", [d("2023-01-01"), d("2023-07-01"), number(1)], 181 / 365],
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(2)], 182 / 360],
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(3)], 182 / 365],
    ["YEARFRAC", [d("2024-01-31"), d("2024-07-31"), number(4)], 0.5],
    ["YEARFRAC", [d("2024-07-01"), d("2024-01-01"), number(0)], 0.5],
  ];

  it.each(numericCases)("evaluates %s(%j) = %s", (name, args, expected) => {
    expectNumber(unwrap(evaluateMediumDate(name, args)), expected);
  });

  const errorCases: readonly (readonly [string, readonly Value[], FormulaErrorCode])[] = [
    ["DATEDIF", [d("2024-03-15"), d("2024-01-01"), text("D")], "#NUM!"],
    ["DATEDIF", [d("2024-01-01"), d("2024-03-15"), text("X")], "#NUM!"],
    ["WEEKNUM", [d("2024-01-01"), number(99)], "#NUM!"],
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(5)], "#NUM!"],
    ["YEARFRAC", [d("2024-01-01"), d("2024-07-01"), number(-1)], "#NUM!"],
    ["DATEVALUE", [text("2024-02-30")], "#VALUE!"],
    ["DATEVALUE", [number(45366)], "#VALUE!"],
    ["TIMEVALUE", [text("25:00")], "#VALUE!"],
    ["TIMEVALUE", [text("13:00 PM")], "#VALUE!"],
    ["TIMEVALUE", [number(0.5)], "#VALUE!"],
  ];

  it.each(errorCases)("returns %s for invalid %s(%j)", (name, args, code) => {
    expectError(unwrap(evaluateMediumDate(name, args)), code);
  });
});

describe("MediumStats", () => {
  it("exposes all 20 Medium stats function names and returns none for unknown", () => {
    expect(mediumStatsNames.size).toBe(20);
    expect(Option.isNone(evaluateMediumStats("UNKNOWN", []))).toBe(true);
  });

  const nums = (...values: number[]): Value => range([values.map(number)]);
  const col = (...values: Scalar[]): Value => range(values.map((v) => [v]));

  const numericCases: readonly (readonly [string, readonly Value[], number])[] = [
    // MEDIAN
    ["MEDIAN", [nums(1, 2, 3, 4, 5)], 3],
    ["MEDIAN", [nums(1, 2, 3, 4, 5, 6)], 3.5],
    ["MEDIAN", [number(10), number(2), number(8)], 8],
    // MODE
    ["MODE", [nums(5, 6, 4, 4, 3, 2, 4)], 4],
    ["MODE", [nums(1, 2, 2, 3, 3)], 2],
    // LARGE & SMALL
    ["LARGE", [nums(3, 5, 3, 5, 4), number(1)], 5],
    ["LARGE", [nums(3, 5, 3, 5, 4), number(3)], 4],
    ["SMALL", [nums(3, 5, 3, 5, 4), number(1)], 3],
    ["SMALL", [nums(3, 5, 3, 5, 4), number(4)], 5],
    // PERCENTILE & QUARTILE
    ["PERCENTILE", [nums(1, 2, 3, 4), number(0.3)], 1.9],
    ["PERCENTILE", [nums(1, 2, 3, 4), number(0)], 1],
    ["PERCENTILE", [nums(1, 2, 3, 4), number(1)], 4],
    ["QUARTILE", [nums(1, 2, 4, 7, 8, 9, 10, 12), number(0)], 1],
    ["QUARTILE", [nums(1, 2, 4, 7, 8, 9, 10, 12), number(1)], 3.5],
    ["QUARTILE", [nums(1, 2, 4, 7, 8, 9, 10, 12), number(2)], 7.5],
    ["QUARTILE", [nums(1, 2, 4, 7, 8, 9, 10, 12), number(3)], 9.25],
    ["QUARTILE", [nums(1, 2, 4, 7, 8, 9, 10, 12), number(4)], 12],
    // RANK
    ["RANK", [number(3.5), nums(7, 3.5, 3.5, 1, 2)], 2],
    ["RANK", [number(3.5), nums(7, 3.5, 3.5, 1, 2), number(1)], 3],
    ["RANK", [number(7), nums(7, 3.5, 3.5, 1, 2), number(0)], 1],
    // AVEDEV, GEOMEAN, HARMEAN
    ["AVEDEV", [nums(4, 5, 6, 7, 5, 4, 3)], 1.0204081632653061],
    ["GEOMEAN", [nums(4, 5, 8, 7, 11, 4, 3)], 5.476986969656962],
    ["HARMEAN", [nums(4, 5, 8, 7, 11, 4, 3)], 5.028375962061728],
    // SLOPE, INTERCEPT, CORREL, COVAR, FORECAST
    ["SLOPE", [nums(2, 3, 9, 1, 8, 7, 5), nums(6, 5, 11, 7, 5, 4, 4)], 11 / 36],
    ["INTERCEPT", [nums(2, 3, 9, 1, 8, 7, 5), nums(6, 5, 11, 7, 5, 4, 4)], 19 / 6],
    ["CORREL", [nums(3, 2, 4, 5, 6), nums(9, 7, 12, 15, 17)], 0.9970544855015815],
    ["COVAR", [nums(3, 2, 4, 5, 6), nums(9, 7, 12, 15, 17)], 5.2],
    ["FORECAST", [number(30), nums(6, 7, 9, 15, 21), nums(20, 28, 31, 38, 40)], 10.607253086419753],
    // SUMIFS, COUNTIFS, AVERAGEIFS, MAXIFS, MINIFS
    [
      "SUMIFS",
      [
        col(number(5), number(4), number(15), number(3), number(22)),
        col(text("Apples"), text("Apples"), text("Artichokes"), text("Bananas"), text("Apples")),
        text("Apples"),
        col(number(1), number(2), number(3), number(4), number(5)),
        text(">=2"),
      ],
      26,
    ],
    [
      "COUNTIFS",
      [
        col(text("Apples"), text("Apples"), text("Bananas"), text("Apples")),
        text("Apples"),
        col(number(10), number(20), number(30), number(40)),
        text(">15"),
      ],
      2,
    ],
    [
      "AVERAGEIFS",
      [
        col(number(10), number(20), number(30), number(40)),
        col(text("A"), text("A"), text("B"), text("A")),
        text("A"),
        col(number(1), number(2), number(3), number(4)),
        text(">=2"),
      ],
      30,
    ],
    [
      "MAXIFS",
      [
        col(number(10), number(50), number(90), number(30)),
        col(text("A"), text("A"), text("B"), text("A")),
        text("A"),
      ],
      50,
    ],
    [
      "MINIFS",
      [
        col(number(10), number(50), number(5), number(30)),
        col(text("A"), text("A"), text("B"), text("A")),
        text("A"),
      ],
      10,
    ],
    ["MAXIFS", [col(number(10), number(20)), col(text("A"), text("B")), text("C")], 0],
    ["MINIFS", [col(number(10), number(20)), col(text("A"), text("B")), text("C")], 0],
  ];

  it.each(numericCases)("evaluates %s(%j) = %s", (name, args, expected) => {
    expectNumber(unwrap(evaluateMediumStats(name, args)), expected);
  });

  const errorCases: readonly (readonly [string, readonly Value[], FormulaErrorCode])[] = [
    ["MEDIAN", [range([[text("a"), blank]])], "#NUM!"],
    ["MODE", [nums(1, 2, 3, 4)], "#N/A"],
    ["LARGE", [nums(1, 2, 3), number(0)], "#NUM!"],
    ["LARGE", [nums(1, 2, 3), number(4)], "#NUM!"],
    ["SMALL", [nums(1, 2, 3), number(0)], "#NUM!"],
    ["PERCENTILE", [nums(1, 2, 3), number(-0.1)], "#NUM!"],
    ["PERCENTILE", [nums(1, 2, 3), number(1.1)], "#NUM!"],
    ["QUARTILE", [nums(1, 2, 3), number(5)], "#NUM!"],
    ["RANK", [number(99), nums(1, 2, 3)], "#N/A"],
    ["AVEDEV", [range([[blank]])], "#NUM!"],
    ["GEOMEAN", [nums(1, 0, 3)], "#NUM!"],
    ["GEOMEAN", [nums(1, -2, 3)], "#NUM!"],
    ["HARMEAN", [nums(1, 0, 3)], "#NUM!"],
    ["SLOPE", [nums(1, 2), nums(1, 2, 3)], "#N/A"],
    ["SLOPE", [nums(1, 2), nums(5, 5)], "#DIV/0!"],
    ["INTERCEPT", [nums(1), nums(1)], "#DIV/0!"],
    ["CORREL", [nums(1, 2, 3), nums(5, 5, 5)], "#DIV/0!"],
    ["COVAR", [nums(1, 2), nums(1)], "#N/A"],
    ["COVAR", [range([[text("a")]]), range([[text("b")]])], "#DIV/0!"],
    ["FORECAST", [number(5), nums(1, 2), nums(3, 3)], "#DIV/0!"],
    ["AVERAGEIFS", [col(number(10)), col(text("A")), text("B")], "#DIV/0!"],
    ["SUMIFS", [col(number(1), number(2)), col(text("A")), text("A")], "#VALUE!"],
    ["COUNTIFS", [col(text("A"))], "#VALUE!"],
  ];

  it.each(errorCases)("returns %s for invalid %s(%j)", (name, args, code) => {
    expectError(unwrap(evaluateMediumStats(name, args)), code);
  });
});
