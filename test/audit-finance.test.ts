import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  emptyFunctions,
  error,
  evaluate,
  type FormulaErrorCode,
  number,
  parseSync,
  ReferenceResolver,
  text,
  type Value,
} from "../src/index.js";

function runFormula(
  formula: string,
  bindings: Readonly<Record<string, Value>> = {},
): Promise<Value> {
  const resolver = Layer.succeed(ReferenceResolver, {
    get: (key: string) => Effect.succeed(bindings[key] ?? blank),
  });
  return Effect.runPromise(
    evaluate(parseSync(formula)).pipe(Effect.provide(Layer.merge(resolver, emptyFunctions))),
  );
}

async function expectNumber(
  formula: string,
  expected: number,
  tolerance = 1e-9,
  bindings: Readonly<Record<string, Value>> = {},
) {
  const actual = await runFormula(formula, bindings);
  expect(actual._tag).toBe("Number");
  if (actual._tag === "Number") {
    expect(Math.abs(actual.value - expected)).toBeLessThanOrEqual(tolerance);
    expect(Object.is(actual.value, -0)).toBe(false);
  }
}

async function expectError(
  formula: string,
  code: FormulaErrorCode,
  bindings: Readonly<Record<string, Value>> = {},
) {
  expect(await runFormula(formula, bindings)).toEqual(error(code));
}

describe("ODF 1.4 Small Group Financial Audit", () => {
  describe("DDB (§6.12.14)", () => {
    it.each([
      ["default factor=2 period 1", "=DDB(1000;100;5;1)", 400, 1e-12],
      ["default factor=2 period 2", "=DDB(1000;100;5;2)", 240, 1e-12],
      ["default factor=2 period 4 clamped at salvage", "=DDB(1000;100;5;4)", 86.4, 1e-12],
      ["default factor=2 period 5 clamped at salvage", "=DDB(1000;100;5;5)", 29.6, 1e-12],
      ["custom factor=1.5", "=DDB(1000;100;5;1;1.5)", 300, 1e-12],
      ["salvage equals cost yields 0", "=DDB(100;100;5;1)", 0, 1e-12],
      ["zero cost and zero salvage yields 0", "=DDB(0;0;5;1)", 0, 1e-12],
      ["rate >= 1 period 1 depreciates to salvage", "=DDB(100;20;2;1;3)", 80, 1e-12],
      ["rate >= 1 period 2 yields 0", "=DDB(100;20;2;2;3)", 0, 1e-12],
      [
        "fractional period follows ODF 1.4 closed form",
        "=DDB(1000;0;10;1.5)",
        1000 * 0.8 ** 0.5 - 1000 * 0.8 ** 1.5,
        1e-9,
      ],
      [
        "large period executes in O(1)",
        "=DDB(1000;0;1000000;1000000)",
        1000 * (1 - 2 / 1e6) ** (1e6 - 1) * (2 / 1e6),
        1e-9,
      ],
      ["coerces numeric text and booleans", '=DDB("100";FALSE();"10";TRUE())', 20, 1e-12],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=DDB(100;0;10)", "#VALUE!"],
      ["too many args", "=DDB(100;0;10;1;2;3)", "#VALUE!"],
      ["negative cost", "=DDB(-100;0;10;1)", "#NUM!"],
      ["negative salvage", "=DDB(100;-1;10;1)", "#NUM!"],
      ["salvage > cost", "=DDB(100;101;10;1)", "#NUM!"],
      ["life <= 0", "=DDB(100;0;0;1)", "#NUM!"],
      ["negative life", "=DDB(100;0;-5;1)", "#NUM!"],
      ["period < 1", "=DDB(100;0;10;0.5)", "#NUM!"],
      ["period > life", "=DDB(100;0;10;11)", "#NUM!"],
      ["factor <= 0", "=DDB(100;0;10;1;0)", "#NUM!"],
      ["negative factor", "=DDB(100;0;10;1;-2)", "#NUM!"],
      ["invalid text arg", '=DDB("bad";0;10;1)', "#VALUE!"],
      ["error propagation", "=DDB(100;0;10;#N/A)", "#N/A"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("SLN (§6.12.45)", () => {
    it.each([
      ["standard straight-line", "=SLN(1000;100;9)", 100, 1e-12],
      ["salvage equals cost yields 0", "=SLN(100;100;5)", 0, 1e-12],
      ["salvage > cost yields negative depreciation", "=SLN(100;120;4)", -5, 1e-12],
      ["negative salvage allowed", "=SLN(100;-20;4)", 30, 1e-12],
      ["fractional life", "=SLN(100;0;2.5)", 40, 1e-12],
      ["coerces numeric text and booleans", '=SLN("100";FALSE();"4")', 25, 1e-12],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=SLN(100;0)", "#VALUE!"],
      ["too many args", "=SLN(100;0;10;1)", "#VALUE!"],
      ["zero life", "=SLN(100;0;0)", "#NUM!"],
      ["negative life", "=SLN(100;0;-2)", "#NUM!"],
      ["overflow result", "=SLN(1e308;-1e308;0.5)", "#NUM!"],
      ["error propagation", "=SLN(100;#DIV/0!;10)", "#DIV/0!"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("SYD (§6.12.46)", () => {
    it.each([
      ["period 1 of 4", "=SYD(100;0;4;1)", 40, 1e-12],
      ["period 4 of 4", "=SYD(100;0;4;4)", 10, 1e-12],
      ["salvage equals cost yields 0", "=SYD(100;100;4;2)", 0, 1e-12],
      ["salvage > cost yields negative depreciation", "=SYD(100;120;4;1)", -8, 1e-12],
      ["negative salvage allowed", "=SYD(100;-20;4;1)", 48, 1e-12],
      ["fractional period", "=SYD(100;0;4;1.5)", 35, 1e-12],
      ["coerces numeric text and booleans", '=SYD("100";FALSE();"4";TRUE())', 40, 1e-12],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it("sums across all periods to cost - salvage", async () => {
      let total = 0;
      for (let p = 1; p <= 5; p++) {
        const res = await runFormula(`=SYD(1000;100;5;${p})`);
        expect(res._tag).toBe("Number");
        if (res._tag === "Number") total += res.value;
      }
      expect(Math.abs(total - 900)).toBeLessThan(1e-12);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=SYD(100;0;4)", "#VALUE!"],
      ["too many args", "=SYD(100;0;4;1;2)", "#VALUE!"],
      ["zero life", "=SYD(100;0;0;1)", "#NUM!"],
      ["negative life", "=SYD(100;0;-4;1)", "#NUM!"],
      ["period < 1", "=SYD(100;0;4;0.5)", "#NUM!"],
      ["period > life", "=SYD(100;0;4;5)", "#NUM!"],
      ["error propagation", "=SYD(100;0;4;#REF!)", "#REF!"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("FV (§6.12.20)", () => {
    it.each([
      ["zero rate default pv/type", "=FV(0;10;-100)", 1000, 1e-12],
      ["zero rate with pv and type=1", "=FV(0;10;-100;-500;1)", 1500, 1e-12],
      ["positive rate type=0", "=FV(0.05;10;-100;0;0)", 1257.789253554883, 1e-9],
      ["positive rate type=1", "=FV(0.05;10;-100;0;1)", 1320.678716232627, 1e-9],
      ["positive rate with pv", "=FV(0.05;10;-100;-1000;0)", 2886.683880332325, 1e-9],
      ["zero periods returns -pv", "=FV(0.05;0;-100;250)", -250, 1e-12],
      ["zero cash flows yields positive zero", "=FV(0;5;0;0)", 0, 1e-12],
      ["rate=-1 nper=0 returns -pv", "=FV(-1;0;-100;50)", -50, 1e-12],
      ["rate=-1 nper=2 type=0 returns -pmt", "=FV(-1;2;-100;50;0)", 100, 1e-12],
      ["rate=-1 nper=2 type=1 returns 0", "=FV(-1;2;-100;50;1)", 0, 1e-12],
      ["coerces boolean type=TRUE", "=FV(0.1;2;-100;0;TRUE())", 231, 1e-9],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=FV(0.05;10)", "#VALUE!"],
      ["too many args", "=FV(0.05;10;-100;0;0;1)", "#VALUE!"],
      ["invalid type=2", "=FV(0.05;10;-100;0;2)", "#NUM!"],
      ["invalid type=-1", "=FV(0.05;10;-100;0;-1)", "#NUM!"],
      ["rate=-1 negative nper overflows", "=FV(-1;-1;-100)", "#NUM!"],
      ["rate<-1 fractional nper NaN", "=FV(-1.5;1.5;-100)", "#NUM!"],
      ["overflow returns #NUM!", "=FV(10;1000;-100)", "#NUM!"],
      ["error propagation", "=FV(#N/A;10;-100)", "#N/A"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("PV (§6.12.41)", () => {
    it.each([
      ["zero rate default fv/type", "=PV(0;10;-100)", 1000, 1e-12],
      ["zero rate with fv and type=1", "=PV(0;10;-100;-500;1)", 1500, 1e-12],
      ["positive rate type=0", "=PV(0.05;10;-100;0;0)", 772.1734929184812, 1e-9],
      ["positive rate type=1", "=PV(0.05;10;-100;0;1)", 810.7821675644052, 1e-9],
      ["positive rate with fv", "=PV(0.05;10;-100;-1000;0)", 1386.086746459241, 1e-9],
      ["zero periods returns -fv", "=PV(0.05;0;-100;250)", -250, 1e-12],
      ["zero cash flows yields positive zero", "=PV(0;5;0;0)", 0, 1e-12],
      ["perpetuity limit with huge nper type=0", "=PV(0.1;10000;-100;0;0)", 1000, 1e-9],
      ["perpetuity limit with huge nper type=1", "=PV(0.1;10000;-100;0;1)", 1100, 1e-9],
      ["coerces boolean type=TRUE", "=PV(0.1;2;-100;0;TRUE())", 190.9090909090909, 1e-9],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=PV(0.05;10)", "#VALUE!"],
      ["too many args", "=PV(0.05;10;-100;0;0;1)", "#VALUE!"],
      ["invalid type=2", "=PV(0.05;10;-100;0;2)", "#NUM!"],
      ["rate=-1 positive nper", "=PV(-1;2;-100)", "#NUM!"],
      ["rate<-1 fractional nper", "=PV(-1.5;1.5;-100)", "#NUM!"],
      ["error propagation", "=PV(0.05;10;#VALUE!)", "#VALUE!"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("PMT (§6.12.36)", () => {
    it.each([
      ["zero rate", "=PMT(0;10;1000)", -100, 1e-12],
      ["zero rate with fv and type=1", "=PMT(0;10;1000;500;1)", -150, 1e-12],
      ["positive rate type=0", "=PMT(0.05;10;1000;0;0)", -129.5045749654566, 1e-9],
      ["positive rate type=1", "=PMT(0.05;10;1000;0;1)", -123.337690443292, 1e-9],
      ["positive rate with fv", "=PMT(0.05;10;1000;-500;0)", -89.7522874827283, 1e-9],
      ["zero pv and fv yields positive zero", "=PMT(0.05;10;0;0)", 0, 1e-12],
      ["rate=-1 type=0 returns -fv", "=PMT(-1;5;1000;250;0)", -250, 1e-12],
      ["perpetuity limit with huge nper type=0", "=PMT(0.1;10000;1000;0;0)", -100, 1e-9],
      [
        "perpetuity limit with huge nper type=1",
        "=PMT(0.1;10000;1000;0;1)",
        -90.9090909090909,
        1e-9,
      ],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=PMT(0.05;10)", "#VALUE!"],
      ["too many args", "=PMT(0.05;10;1000;0;0;1)", "#VALUE!"],
      ["zero nper", "=PMT(0.05;0;1000)", "#NUM!"],
      ["negative nper", "=PMT(0.05;-5;1000)", "#NUM!"],
      ["invalid type=2", "=PMT(0.05;10;1000;0;2)", "#NUM!"],
      ["rate=-1 type=1", "=PMT(-1;5;1000;0;1)", "#NUM!"],
      ["error propagation", "=PMT(0.05;#N/A;1000)", "#N/A"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("NPER (§6.12.29)", () => {
    it.each([
      ["zero rate", "=NPER(0;-100;1000)", 10, 1e-12],
      ["zero rate with fv", "=NPER(0;-100;1000;500)", 15, 1e-12],
      ["positive rate type=0", "=NPER(0.05;-129.5045749654566;1000;0;0)", 10, 1e-9],
      ["positive rate type=1", "=NPER(0.05;-123.337690443292;1000;0;1)", 10, 1e-9],
      ["zero payment with opposite pv/fv", "=NPER(0.1;0;-100;121)", 2, 1e-12],
      ["very small rate preserves precision", "=NPER(1e-10;-100;1000)", 10.0000000055, 1e-8],
      ["pv=-fv with payment=0 yields 0", "=NPER(0.05;0;-100;100)", 0, 1e-12],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=NPER(0.05;-100)", "#VALUE!"],
      ["too many args", "=NPER(0.05;-100;1000;0;0;1)", "#VALUE!"],
      ["zero rate and zero payment", "=NPER(0;0;1000)", "#DIV/0!"],
      ["invalid type=2", "=NPER(0.05;-100;1000;0;2)", "#NUM!"],
      ["rate <= -1", "=NPER(-1;-100;1000)", "#NUM!"],
      ["rate < -1", "=NPER(-1.5;-100;1000)", "#NUM!"],
      ["payment too small to cover interest", "=NPER(0.1;-50;1000)", "#NUM!"],
      ["payment equals interest (infinite periods)", "=NPER(0.1;-100;1000)", "#NUM!"],
      ["error propagation", "=NPER(0.05;-100;#REF!)", "#REF!"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("RATE (§6.12.42)", () => {
    it.each([
      ["zero rate explicit guess=0", "=RATE(10;-100;1000;0;0;0)", 0, 1e-9],
      ["zero rate default guess", "=RATE(10;-100;1000)", 0, 1e-9],
      ["standard loan type=0", "=RATE(10;-129.5045749654566;1000)", 0.05, 1e-9],
      ["standard loan type=1", "=RATE(10;-123.337690443292;1000;0;1)", 0.05, 1e-9],
      ["with fv", "=RATE(10;-89.7522874827283;1000;-500;0)", 0.05, 1e-9],
      ["zero payment closed form", "=RATE(2;0;-100;121)", 0.1, 1e-12],
      ["negative rate converges via damped step", "=RATE(2;-40;100)", -0.13667504192892, 1e-9],
      ["tiny cash flows scale accurately", "=RATE(10;-1.295045749654566e-10;1e-9)", 0.05, 1e-9],
      ["huge cash flows scale accurately", "=RATE(10;-1.295045749654566e11;1e12)", 0.05, 1e-9],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it.each<[string, string, FormulaErrorCode]>([
      ["too few args", "=RATE(10;-100)", "#VALUE!"],
      ["too many args", "=RATE(10;-100;1000;0;0;0.1;1)", "#VALUE!"],
      ["zero nper", "=RATE(0;-100;1000)", "#NUM!"],
      ["negative nper", "=RATE(-5;-100;1000)", "#NUM!"],
      ["invalid type=2", "=RATE(10;-100;1000;0;2)", "#NUM!"],
      ["guess <= -1", "=RATE(10;-100;1000;0;0;-1)", "#NUM!"],
      ["guess < -1", "=RATE(10;-100;1000;0;0;-2)", "#NUM!"],
      ["non-convergent all positive cash flows", "=RATE(10;100;1000;500)", "#NUM!"],
      ["zero payment same sign pv and fv", "=RATE(5;0;100;200)", "#NUM!"],
      ["error propagation", "=RATE(10;-100;1000;0;0;#N/A)", "#N/A"],
    ])("%s", async (_name, formula, code) => {
      await expectError(formula, code);
    });
  });

  describe("NPV (§6.12.30) & NumberSequence", () => {
    it.each([
      ["zero rate sums cash flows", "=NPV(0;10;20;30)", 60, 1e-12],
      ["positive rate discounts periods 1..N", "=NPV(0.1;110;121)", 200, 1e-12],
      ["negative rate > -1", "=NPV(-0.5;50;25)", 200, 1e-12],
      ["rate < -1 is mathematically defined", "=NPV(-2;10;20)", 10, 1e-12],
      ["direct logical and numeric text convert", '=NPV(0;TRUE();FALSE();"2.5";3.5)', 7, 1e-12],
    ])("%s", async (_name, formula, expected, tol) => {
      await expectNumber(formula, expected, tol);
    });

    it("ignores referenced Blank, Logical, and Text cells without consuming periods", async () => {
      const bindings: Record<string, Value> = {
        "cell:A1": blank,
        "cell:A2": bool(true),
        "cell:A3": text("100"),
        "cell:A4": number(110),
        "cell:A5": number(121),
      };
      await expectNumber("=NPV(0.1;A1:A5)", 200, 1e-12, bindings);
      await expectNumber("=NPV(0.1;A1;A2;A3;110;121)", 200, 1e-12, bindings);
      // Empty NumberSequence yields 0 even when rate = -1
      await expectNumber("=NPV(-1;A1:A3)", 0, 1e-12, bindings);
    });

    it.each<[string, string, FormulaErrorCode, Readonly<Record<string, Value>>]>([
      ["too few args", "=NPV(0.1)", "#VALUE!", {}],
      ["rate=-1 with cash flows is #DIV/0!", "=NPV(-1;100)", "#DIV/0!", {}],
      ["rate=-1 with zero cash flow is #DIV/0!", "=NPV(-1;0)", "#DIV/0!", {}],
      [
        "range as rate is #VALUE!",
        "=NPV(A1:A2;100)",
        "#VALUE!",
        { "cell:A1": number(0.1), "cell:A2": number(0.2) },
      ],
      ["invalid direct text is #VALUE!", '=NPV(0.1;"bad";100)', "#VALUE!", {}],
      ["propagates rate error", "=NPV(#N/A;100)", "#N/A", {}],
      ["propagates direct cashflow error", "=NPV(0.1;100;#REF!)", "#REF!", {}],
      [
        "propagates referenced cashflow error",
        "=NPV(0.1;A1:A2)",
        "#DIV/0!",
        { "cell:A1": number(100), "cell:A2": error("#DIV/0!") },
      ],
    ])("%s", async (_name, formula, code, bindings) => {
      await expectError(formula, code, bindings);
    });
  });

  describe("IRR (§6.12.24) & NumberSequence", () => {
    it("computes standard, zero, negative, leading-zero, and scaled cash flows", async () => {
      await expectNumber("=IRR(A1:A2)", 0.1, 1e-9, {
        "cell:A1": number(-100),
        "cell:A2": number(110),
      });
      await expectNumber("=IRR(A1:A2)", 0, 1e-9, {
        "cell:A1": number(-100),
        "cell:A2": number(100),
      });
      await expectNumber("=IRR(A1:A2)", -0.5, 1e-9, {
        "cell:A1": number(-100),
        "cell:A2": number(50),
      });
      await expectNumber("=IRR(A1:A3)", 0.1, 1e-9, {
        "cell:A1": number(0),
        "cell:A2": number(-100),
        "cell:A3": number(110),
      });
      await expectNumber("=IRR(A1:A2)", 0.5, 1e-9, {
        "cell:A1": number(-1e-10),
        "cell:A2": number(1.5e-10),
      });
      await expectNumber("=IRR(A1:A2;0)", 0.1, 1e-9, {
        "cell:A1": number(-1e12),
        "cell:A2": number(1.1e12),
      });
      // Ignores referenced Blank, Logical, Text cells without shifting periods
      await expectNumber("=IRR(A1:A5)", 0.1, 1e-9, {
        "cell:A1": blank,
        "cell:A2": number(-100),
        "cell:A3": bool(true),
        "cell:A4": text("999"),
        "cell:A5": number(110),
      });
    });

    it.each<[string, string, FormulaErrorCode, Readonly<Record<string, Value>>]>([
      ["too few args", "=IRR()", "#VALUE!", {}],
      ["too many args", "=IRR(A1:A2;0.1;1)", "#VALUE!", {}],
      [
        "all positive cash flows",
        "=IRR(A1:A2)",
        "#NUM!",
        { "cell:A1": number(100), "cell:A2": number(200) },
      ],
      [
        "all negative cash flows",
        "=IRR(A1:A2)",
        "#NUM!",
        { "cell:A1": number(-100), "cell:A2": number(-200) },
      ],
      [
        "empty numeric sequence",
        "=IRR(A1:A2)",
        "#NUM!",
        { "cell:A1": blank, "cell:A2": text("x") },
      ],
      [
        "non-convergent cash flows",
        "=IRR(A1:A3)",
        "#NUM!",
        { "cell:A1": number(-100), "cell:A2": number(100), "cell:A3": number(-100) },
      ],
      [
        "guess <= -1",
        "=IRR(A1:A2;-1)",
        "#NUM!",
        { "cell:A1": number(-100), "cell:A2": number(110) },
      ],
      [
        "guess < -1",
        "=IRR(A1:A2;-2)",
        "#NUM!",
        { "cell:A1": number(-100), "cell:A2": number(110) },
      ],
      ["invalid direct text", '=IRR("bad")', "#VALUE!", {}],
      [
        "propagates guess error even when cash flows lack sign change",
        "=IRR(A1:A2;#N/A)",
        "#N/A",
        { "cell:A1": number(100), "cell:A2": number(200) },
      ],
      [
        "propagates range error",
        "=IRR(A1:A2)",
        "#REF!",
        { "cell:A1": number(-100), "cell:A2": error("#REF!") },
      ],
    ])("%s", async (_name, formula, code, bindings) => {
      await expectError(formula, code, bindings);
    });
  });
});
