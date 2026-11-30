import { Effect, Layer, Option } from "effect";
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
  type Scalar,
  text,
} from "../src/index.js";
import { smallDate } from "../src/SmallDate.js";

const defaultCells: ReadonlyMap<string, Scalar> = new Map([
  ["cell:A1", blank],
  ["cell:A2", blank],
  ["cell:A3", blank],
]);

function evalFormula(
  formula: string,
  options: EvalOptions = {},
  cells: ReadonlyMap<string, Scalar> = defaultCells,
): Scalar {
  const result = Effect.runSync(
    evaluate(parseSync(formula), options).pipe(
      Effect.provide(Layer.merge(memory(cells), emptyFunctions)),
    ),
  );
  if (result._tag === "Range") throw new Error("unexpected Range result");
  return result;
}

describe("ODF 1.4 Small Group Date & Time semantic audit", () => {
  describe("DATE (§6.10.2)", () => {
    it.each([
      // Boundaries and leap years
      ["=DATE(1904;1;1)", 1462],
      ["=DATE(1904;2;29)", 1521],
      ["=DATE(2000;2;29)", 36585],
      ["=DATE(2020;1;1)", 43831],
      ["=DATE(2024;2;29)", 45351],
      ["=DATE(9956;12;31)", 2942760],
      // Non-leap century rollover (2100 is not a leap year)
      ["=DATE(2100;2;29)", 73110], // 2100-03-01
      // Positive rollover
      ["=DATE(2020;13;1)", 44197], // 2021-01-01
      ["=DATE(2020;1;32)", 43862], // 2020-02-01
      ["=DATE(2023;2;29)", 44986], // 2023-03-01
      // Zero and negative month/day underflow
      ["=DATE(2020;0;1)", 43800], // 2019-12-01
      ["=DATE(2020;-1;1)", 43770], // 2019-11-01
      ["=DATE(2020;3;0)", 43890], // 2020-02-29 (leap year)
      ["=DATE(2023;3;0)", 44985], // 2023-02-28 (non-leap year)
      ["=DATE(2020;1;0)", 43830], // 2019-12-31
      ["=DATE(2020;1;-1)", 43829], // 2019-12-30
      ["=DATE(2020;0;0)", 43799], // 2019-11-30
      // Fractional truncation (toward zero)
      ["=DATE(2020.9;1.9;1.9)", 43831],
      ["=DATE(2020;-0.9;1)", 43800], // trunc(-0.9) = 0 -> 2019-12-01
      ["=DATE(2020;1;-0.9)", 43830], // trunc(-0.9) = 0 -> 2019-12-31
      // Coercion: numeric text, boolean, blank
      ['=DATE("2020";"1";"1")', 43831],
      ["=DATE(2020;TRUE;TRUE)", 43831],
      ["=DATE(2020;FALSE;1)", 43800], // month=0 -> 2019-12-01
    ])("%s -> %d", (formula, expected) => {
      expect(evalFormula(formula)).toEqual(number(expected));
    });

    it.each([
      ["=DATE(1903;12;31)", "#VALUE!"],
      ["=DATE(9957;1;1)", "#VALUE!"],
      ["=DATE(2020;1)", "#VALUE!"],
      ["=DATE(2020;1;1;1)", "#VALUE!"],
      ['=DATE("bad";1;1)', "#VALUE!"],
      ["=DATE(1/0;1;1)", "#DIV/0!"],
      ["=DATE(2020;NA();1)", "#N/A"],
      ["=DATE(1/0;NA();1)", "#DIV/0!"],
      ["=DATE(2020;1;1E12)", "#NUM!"],
    ] as const)("%s -> %s", (formula, code) => {
      expect(evalFormula(formula)).toEqual(error(code));
    });

    it("rejects range arguments and honors custom dateEpoch", () => {
      expect(
        Option.getOrThrow(smallDate("DATE", [range([[number(2020)]]), number(1), number(1)], {})),
      ).toEqual(error("#VALUE!"));
      expect(evalFormula("=DATE(1904;1;1)", { dateEpoch: "1904-01-01" })).toEqual(number(0));
      expect(evalFormula("=DATE(2020;1;1)", { dateEpoch: "1904-01-01" })).toEqual(number(42369));
    });
  });

  describe("TIME (§6.10.18)", () => {
    it.each([
      ["=TIME(0;0;0)", 0],
      ["=TIME(12;0;0)", 0.5],
      ["=TIME(23;59;59)", 86399 / 86400],
      ["=TIME(24;0;0)", 1],
      ["=TIME(25;0;0)", 25 / 24],
      ["=TIME(0;60;0)", 1 / 24],
      ["=TIME(0;0;60)", 1 / 1440],
      ["=TIME(-1;0;0)", -1 / 24],
      ["=TIME(-0.5;0;0)", -1 / 24], // INT(-0.5) = -1
      ["=TIME(1.9;2.9;3.9)", (3600 + 120 + 3) / 86400], // INT floors positive fractions
      ["=TIME(0;-0.1;0)", -60 / 86400], // INT(-0.1) = -1
      ["=TIME(0;0;-0.1)", -1 / 86400],
      ['=TIME("6";"30";"0")', 6.5 / 24],
      ["=TIME(TRUE;FALSE;TRUE)", 3601 / 86400],
    ])("%s -> %d", (formula, expected) => {
      const actual = evalFormula(formula);
      expect(actual._tag).toBe("Number");
      if (actual._tag === "Number") {
        expect(actual.value).toBeCloseTo(expected, 12);
      }
    });

    it("coerces blank cell arguments to 0", () => {
      expect(evalFormula("=TIME(A1;A2;A3)")).toEqual(number(0));
    });

    it.each([
      ["=TIME(1;2)", "#VALUE!"],
      ["=TIME(1;2;3;4)", "#VALUE!"],
      ['=TIME("x";0;0)', "#VALUE!"],
      ["=TIME(1/0;0;0)", "#DIV/0!"],
      ["=TIME(0;NA();1/0)", "#N/A"],
      ["=TIME(1E308;0;0)", "#NUM!"],
    ] as const)("%s -> %s", (formula, code) => {
      expect(evalFormula(formula)).toEqual(error(code));
    });
  });

  describe("HOUR (§6.10.11), MINUTE (§6.10.13), SECOND (§6.10.17)", () => {
    it.each([
      // Exact date+time serials that previously suffered floating-point truncation in HOUR
      ["=HOUR(DATE(2020;1;1)+TIME(7;0;0))", 7],
      ["=HOUR(DATE(2020;1;1)+TIME(11;0;0))", 11],
      ["=HOUR(DATE(2020;1;1)+TIME(14;0;0))", 14],
      ["=HOUR(DATE(2020;1;1)+TIME(23;0;0))", 23],
      // Nearest-second rollover consistency across HOUR/MINUTE/SECOND
      ["=HOUR(TIME(23;59;59)+0.6/86400)", 0],
      ["=MINUTE(TIME(23;59;59)+0.6/86400)", 0],
      ["=SECOND(TIME(23;59;59)+0.6/86400)", 0],
      ["=HOUR(TIME(0;59;59)+0.5/86400)", 1],
      ["=MINUTE(TIME(0;59;59)+0.5/86400)", 0],
      ["=SECOND(TIME(0;59;59)+0.5/86400)", 0],
      ["=HOUR(TIME(23;59;59)+0.4/86400)", 23],
      ["=MINUTE(TIME(23;59;59)+0.4/86400)", 59],
      ["=SECOND(TIME(23;59;59)+0.4/86400)", 59],
      // Negative and multi-day serials
      ["=HOUR(TIME(-1;0;0))", 23],
      ["=HOUR(TIME(-1;-30;-15))", 22],
      ["=MINUTE(TIME(-1;-30;-15))", 29],
      ["=SECOND(TIME(-1;-30;-15))", 45],
      ["=HOUR(TIME(25;0;0))", 1],
      ["=MINUTE(TIME(0;61;0))", 1],
      ["=SECOND(TIME(0;0;61))", 1],
      // ISO time and datetime text (including fractional seconds and whitespace)
      ['=HOUR("9:05:07")', 9],
      ['=MINUTE("9:05:07")', 5],
      ['=SECOND("9:05:07")', 7],
      ['=SECOND("10:30:45.6")', 46],
      ['=SECOND("10:30:45.4")', 45],
      ['=HOUR(" 2024-02-29T23:59:59.6 ")', 0],
      ['=MINUTE("2024-02-29T23:59:59.6")', 0],
      ['=SECOND("2024-02-29T23:59:59.6")', 0],
      ['=HOUR("2024-01-02")', 0],
      // Numeric text, Blank, Boolean coercion
      ['=HOUR("0.5")', 12],
      ['=MINUTE("0.5")', 0],
      ['=SECOND("0.5")', 0],
      ["=HOUR(A1)", 0],
      ["=MINUTE(A1)", 0],
      ["=SECOND(A1)", 0],
      ["=HOUR(TRUE)", 0],
      ["=HOUR(FALSE)", 0],
    ])("%s -> %d", (formula, expected) => {
      expect(evalFormula(formula)).toEqual(number(expected));
    });

    it("round-trips every hour on a modern date serial", () => {
      const base = 45351; // 2024-02-29
      for (let h = 0; h < 24; h++) {
        const serial = number(base + h / 24);
        expect(Option.getOrThrow(smallDate("HOUR", [serial], {}))).toEqual(number(h));
        expect(Option.getOrThrow(smallDate("MINUTE", [serial], {}))).toEqual(number(0));
        expect(Option.getOrThrow(smallDate("SECOND", [serial], {}))).toEqual(number(0));
      }
    });

    it.each([
      ["=HOUR()", "#VALUE!"],
      ["=HOUR(0.5;1)", "#VALUE!"],
      ["=MINUTE()", "#VALUE!"],
      ["=SECOND()", "#VALUE!"],
      ['=HOUR("24:00:00")', "#VALUE!"],
      ['=MINUTE("10:60:00")', "#VALUE!"],
      ['=SECOND("10:00:60")', "#VALUE!"],
      ['=HOUR("2023-02-29 10:00:00")', "#VALUE!"],
      ['=HOUR("not-a-time")', "#VALUE!"],
      ["=HOUR(1/0)", "#DIV/0!"],
      ["=MINUTE(NA())", "#N/A"],
      ["=SECOND(1/0)", "#DIV/0!"],
    ] as const)("%s -> %s", (formula, code) => {
      expect(evalFormula(formula)).toEqual(error(code));
    });
  });

  describe("YEAR (§6.10.24), MONTH (§6.10.14), DAY (§6.10.5)", () => {
    it.each([
      // Default epoch 1899-12-30 (serial 0) and Blank coercion
      ["=YEAR(0)", 1899],
      ["=MONTH(0)", 12],
      ["=DAY(0)", 30],
      ["=YEAR(A1)", 1899],
      ["=MONTH(A1)", 12],
      ["=DAY(A1)", 30],
      // Negative serials and negative fractional serials (floor toward -Infinity)
      ["=YEAR(-1)", 1899],
      ["=MONTH(-1)", 12],
      ["=DAY(-1)", 29],
      ["=DAY(-0.1)", 29],
      ["=DAY(43831.9999)", 1],
      // Boolean and numeric text coercion
      ["=DAY(TRUE)", 31], // 1899-12-31
      ["=YEAR(TRUE)", 1899],
      ["=DAY(FALSE)", 30],
      ['=YEAR("43831")', 2020],
      ['=MONTH("43831")', 1],
      ['=DAY("43831")', 1],
      // ISO dates, datetimes, leap years, and early 4-digit years
      ['=YEAR("2000-02-29")', 2000],
      ['=MONTH("2000-02-29")', 2],
      ['=DAY("2000-02-29")', 29],
      ['=YEAR("0050-06-15")', 50],
      ['=MONTH("0050-06-15")', 6],
      ['=DAY("0050-06-15")', 15],
      ['=DAY(" 2024-02-29T23:59:59.999 ")', 29],
    ])("%s -> %d", (formula, expected) => {
      expect(evalFormula(formula)).toEqual(number(expected));
    });

    it("honors custom dateEpoch", () => {
      expect(evalFormula("=YEAR(0)", { dateEpoch: "1904-01-01" })).toEqual(number(1904));
      expect(evalFormula("=MONTH(0)", { dateEpoch: "1904-01-01" })).toEqual(number(1));
      expect(evalFormula("=DAY(0)", { dateEpoch: "1904-01-01" })).toEqual(number(1));
    });

    it.each([
      ["=YEAR()", "#VALUE!"],
      ["=MONTH(1;2)", "#VALUE!"],
      ["=DAY()", "#VALUE!"],
      ['=DAY("12:00:00")', "#VALUE!"],
      ['=YEAR("2023-02-29")', "#VALUE!"],
      ['=MONTH("1900-02-29")', "#VALUE!"],
      ['=DAY("2024-04-31")', "#VALUE!"],
      ['=DAY("2024-00-10")', "#VALUE!"],
      ['=DAY("2024-01-00")', "#VALUE!"],
      ['=DAY("2024-01-02 24:00:00")', "#VALUE!"],
      ["=YEAR(1E12)", "#NUM!"],
      ["=MONTH(1E12)", "#NUM!"],
      ["=DAY(-1E12)", "#NUM!"],
      ["=YEAR(1/0)", "#DIV/0!"],
      ["=MONTH(NA())", "#N/A"],
      ["=DAY(1/0)", "#DIV/0!"],
    ] as const)("%s -> %s", (formula, code) => {
      expect(evalFormula(formula)).toEqual(error(code));
    });
  });

  describe("WEEKDAY (§6.10.21)", () => {
    // 2024-01-07 (Sun) through 2024-01-13 (Sat)
    const weekDates = [
      "2024-01-07", // Sunday
      "2024-01-08", // Monday
      "2024-01-09", // Tuesday
      "2024-01-10", // Wednesday
      "2024-01-11", // Thursday
      "2024-01-12", // Friday
      "2024-01-13", // Saturday
    ] as const;

    it.each([
      [undefined, [1, 2, 3, 4, 5, 6, 7]],
      [1, [1, 2, 3, 4, 5, 6, 7]],
      [2, [7, 1, 2, 3, 4, 5, 6]],
      [3, [6, 0, 1, 2, 3, 4, 5]],
      [11, [7, 1, 2, 3, 4, 5, 6]],
      [12, [6, 7, 1, 2, 3, 4, 5]],
      [13, [5, 6, 7, 1, 2, 3, 4]],
      [14, [4, 5, 6, 7, 1, 2, 3]],
      [15, [3, 4, 5, 6, 7, 1, 2]],
      [16, [2, 3, 4, 5, 6, 7, 1]],
      [17, [1, 2, 3, 4, 5, 6, 7]],
    ] as const)("mode %s maps Sun..Sat to %j", (mode, expected) => {
      const actual = weekDates.map((iso) => {
        const formula = mode === undefined ? `=WEEKDAY("${iso}")` : `=WEEKDAY("${iso}";${mode})`;
        return evalFormula(formula);
      });
      expect(actual).toEqual(expected.map((n) => number(n)));
    });

    it("handles fractional Type, coercion, Blank, and errors", () => {
      expect(evalFormula('=WEEKDAY("2024-01-08";2.9)')).toEqual(number(1));
      expect(evalFormula('=WEEKDAY("2024-01-08";"3")')).toEqual(number(0));
      expect(evalFormula("=WEEKDAY(A1)")).toEqual(number(7)); // 1899-12-30 was Saturday
      expect(evalFormula("=WEEKDAY(TRUE;2)")).toEqual(number(7)); // 1899-12-31 was Sunday
      expect(evalFormula("=WEEKDAY(43831;0)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(43831;A1)")).toEqual(error("#VALUE!")); // Blank -> 0 -> invalid
      expect(evalFormula("=WEEKDAY(43831;4)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(43831;10)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(43831;18)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(43831;-1)")).toEqual(error("#VALUE!"));
      expect(evalFormula('=WEEKDAY(43831;"bad")')).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY()")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(43831;1;2)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=WEEKDAY(1E12)")).toEqual(error("#NUM!"));
      expect(evalFormula("=WEEKDAY(1/0;NA())")).toEqual(error("#DIV/0!"));
      expect(evalFormula("=WEEKDAY(43831;NA())")).toEqual(error("#N/A"));
    });
  });

  describe("NOW (§6.10.16) and TODAY (§6.10.20)", () => {
    it("use deterministic UTC clock and configured dateEpoch", () => {
      const clock = () => new Date("2020-01-01T12:30:00.000Z");
      const nowVal = evalFormula("=NOW()", { clock });
      expect(nowVal._tag).toBe("Number");
      if (nowVal._tag === "Number") {
        expect(nowVal.value).toBeCloseTo(43831 + 12.5 / 24, 12);
      }
      expect(evalFormula("=TODAY()", { clock })).toEqual(number(43831));
      expect(evalFormula("=TODAY()", { clock, dateEpoch: "1904-01-01" })).toEqual(number(42369));
    });

    it("floors negative pre-epoch timestamps in TODAY and rejects invalid clocks/args", () => {
      const preEpochClock = () => new Date("1899-12-29T12:00:00.000Z");
      expect(evalFormula("=NOW()", { clock: preEpochClock })).toEqual(number(-0.5));
      expect(evalFormula("=TODAY()", { clock: preEpochClock })).toEqual(number(-1));
      expect(evalFormula("=NOW()", { clock: () => new Date(Number.NaN) })).toEqual(error("#NUM!"));
      expect(evalFormula("=TODAY()", { clock: () => new Date(Number.NaN) })).toEqual(
        error("#NUM!"),
      );
      expect(evalFormula("=NOW(1)")).toEqual(error("#VALUE!"));
      expect(evalFormula("=TODAY(1)")).toEqual(error("#VALUE!"));
    });
  });

  describe("EvalOptions.dateEpoch validation", () => {
    it.each(["", "not-a-date", "2023-02-29", "2024-04-31", "2020-1-1"])(
      "rejects invalid dateEpoch %j",
      (dateEpoch) => {
        expect(evalFormula("=DATE(2020;1;1)", { dateEpoch })).toEqual(error("#VALUE!"));
        expect(evalFormula("=TODAY()", { dateEpoch })).toEqual(error("#VALUE!"));
        expect(evalFormula("=DAY(0)", { dateEpoch })).toEqual(error("#VALUE!"));
      },
    );

    it("returns None from smallDate for non-date function names", () => {
      expect(Option.isNone(smallDate("SUM", [number(1)], {}))).toBe(true);
      expect(Option.isNone(smallDate("UNKNOWN", [text("x"), bool(true)], {}))).toBe(true);
    });
  });
});
