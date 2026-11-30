import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  configureFunctions,
  type EvalOptions,
  emptyFunctions,
  error,
  evaluate,
  formulaInputs,
  memory,
  number,
  ParseError,
  type ParseOptions,
  parseSync,
  type Scalar,
  text,
  type Value,
} from "../src/index.js";

const run = (
  formula: string,
  bindings: ReadonlyMap<string, Value> = new Map(),
  options: EvalOptions & ParseOptions = {},
) =>
  Effect.runPromise(
    evaluate(parseSync(formula, options), options).pipe(
      Effect.provide(Layer.merge(memory(bindings), emptyFunctions)),
    ),
  );

describe("ODF 1.4 Small Group nonfunction & core operator audit", () => {
  describe("limits.basic (§3.7)", () => {
    it("meets minimum formula length, string length, nesting depth, and argument count", async () => {
      // Formula length >= 1024
      const longSum = `=${Array.from({ length: 600 }, () => "1").join("+")}`;
      expect(longSum.length).toBeGreaterThan(1024);
      expect(await run(longSum)).toEqual(number(600));

      // String literal length >= 255 (and up to 32767)
      const str255 = "x".repeat(255);
      expect(await run(`="${str255}"`)).toEqual(text(str255));
      const str32767 = "a".repeat(32767);
      expect(await run(`=LEN("${str32767}")`)).toEqual(number(32767));

      // Nesting depth >= 7 (tested at 16)
      const nested = `=${"ABS(".repeat(16)}-1${")".repeat(16)}`;
      expect(await run(nested)).toEqual(number(1));

      // Function arguments >= 30 (tested at 40)
      const args40 = `=SUM(${Array.from({ length: 40 }, (_, i) => String(i + 1)).join(";")})`;
      expect(await run(args40)).toEqual(number(820));
    });

    it("enforces configurable maxLength, maxDepth, maxRangeCells, and maxSteps", async () => {
      expect(() => parseSync("=1+2+3", { maxLength: 4 })).toThrow(ParseError);
      expect(() => parseSync("=((((1))))", { maxDepth: 3 })).toThrow(ParseError);
      expect(await run("=SUM(A1:B2)", new Map(), { maxRangeCells: 3 })).toEqual(error("#REF!"));
      await expect(run("=1+2+3+4+5", new Map(), { maxSteps: 2 })).rejects.toThrow(
        "Evaluation step limit exceeded",
      );
    });
  });

  describe("syntax.basic-expressions (§5.2), syntax.numbers (§5.3), syntax.strings (§5.4), syntax.whitespace (§5.14)", () => {
    const validCases: readonly [string, Scalar][] = [
      // Basic expressions (§5.2)
      ["=42", number(42)],
      ["==42", number(42)],
      ["42", number(42)],
      ["=((1+2)*(3+4))", number(21)],
      // Numbers (§5.3)
      ["=0", number(0)],
      ["=12.5", number(12.5)],
      ["=.5", number(0.5)],
      ["=5.", number(5)],
      ["=1e5", number(100000)],
      ["=1E+5", number(100000)],
      ["=2.5e-2", number(0.025)],
      ["=.5E2", number(50)],
      // Strings (§5.4)
      ['=""', text("")],
      ['="hello"', text("hello")],
      ['="a""b"', text('a"b')],
      ['=""""', text('"')],
      ['="héllo 🌍 中文"', text("héllo 🌍 中文")],
      // Whitespace (§5.14)
      ["=  1  + \t 2 \n * \r\n 3  ", number(7)],
      ["=SUM ( 1 ; 2 ; 3 )", number(6)],
      ['="  spaced  \t text  "', text("  spaced  \t text  ")],
    ];

    it.each(validCases)("evaluates %s", async (formula, expected) => {
      expect(await run(formula)).toEqual(expected);
    });

    const invalidFormulas: readonly string[] = [
      "",
      "=",
      " =1+1",
      "=1 2",
      "=(1+2",
      "=1+2)",
      "=1e309",
      "=1.2.3",
      '="unclosed',
      "=SUM(1,2)",
      "=#UNKNOWN!",
    ];

    it.each(invalidFormulas)("rejects malformed formula %j", (formula) => {
      expect(() => parseSync(formula)).toThrow(ParseError);
    });
  });

  describe("syntax.operators (§5.5) precedence & dialect rules", () => {
    const odfCases: readonly [string, Scalar][] = [
      ["=2+3*4", number(14)],
      ["=20/4/2", number(2.5)],
      ["=10-3-2", number(5)],
      ["=2^3^2", number(64)], // left-associative in ODF
      ["=-2^2", number(4)], // unary - binds tighter than ^ in ODF
      ["=+2^3", number(8)],
      ["=2^-3", number(0.125)],
      ["=50%^2", number(0.25)], // postfix % binds tighter than ^
      ["=4^50%", number(2)],
      ["=-50%", number(-0.5)],
      ['="x"&1+2="x3"', bool(true)], // + > & > =
      ["=1+2=3", bool(true)],
      ["=2*3<7", bool(true)],
    ];

    it.each(odfCases)("ODF precedence: %s", async (formula, expected) => {
      expect(await run(formula)).toEqual(expected);
    });

    it("supports Excel dialect precedence and associativity differences", async () => {
      expect(await run("=-2^2", new Map(), { dialect: "excel" })).toEqual(number(-4));
      expect(await run("=2^3^2", new Map(), { dialect: "excel" })).toEqual(number(512));
      expect(await run("=SUM(1,2,3)", new Map(), { dialect: "excel" })).toEqual(number(6));
    });
  });

  describe("syntax.functions (§5.6) & syntax.nonstandard-functions (§5.7)", () => {
    it("handles case-insensitive calls, missing args, 0-arg calls, and namespace-prefixed functions", async () => {
      expect(await run("=sum(1;2;3)")).toEqual(number(6));
      expect(await run("=Sum(1;2;3)")).toEqual(number(6));
      expect(await run("=true()")).toEqual(bool(true));
      expect(await run("=false()")).toEqual(bool(false));
      expect(await run("=IF(TRUE;;9)")).toEqual(number(0));
      expect(await run("=UNKNOWN_FN(1)")).toEqual(error("#NAME?"));
      expect(await run("=ORG.OPENOFFICE.UNKNOWN(1)")).toEqual(error("#NAME?"));

      const customLayer = Layer.merge(
        memory(new Map()),
        configureFunctions({
          register: {
            "ORG.EXAMPLE.TRIPLE": (args) =>
              Effect.succeed(
                args[0]?._tag === "Number" ? number(args[0].value * 3) : error("#VALUE!"),
              ),
          },
        }),
      );
      expect(
        await Effect.runPromise(
          evaluate(parseSync("=org.example.triple(7)")).pipe(Effect.provide(customLayer)),
        ),
      ).toEqual(number(21));

      expect(() => parseSync("=$$SUM(1)")).toThrow(ParseError);
      expect(() => parseSync("=$SUM(1)")).toThrow(ParseError);
    });
  });

  describe("syntax.references (§5.8) & syntax.errors (§5.12)", () => {
    it("parses and evaluates all standard error literals and ODF references", async () => {
      const errorLiterals: readonly [string, Scalar][] = [
        ["=#DIV/0!", error("#DIV/0!")],
        ["=#VALUE!", error("#VALUE!")],
        ["=#REF!", error("#REF!")],
        ["=#NAME?", error("#NAME?")],
        ["=#NUM!", error("#NUM!")],
        ["=#N/A", error("#N/A")],
        ["=#NULL!", error("#NULL!")],
        ["=#CYCLE!", error("#CYCLE!")],
        ["=[#REF!]", error("#REF!")],
      ];
      for (const [formula, expected] of errorLiterals) {
        expect(await run(formula), formula).toEqual(expected);
      }

      const bindings = new Map<string, Value>([
        ["cell:Sheet1!A1", number(10)],
        ["cell:Sheet1!B1", number(20)],
        ["cell:My%20Sheet!A1", number(30)],
      ]);
      expect(await run("=[Sheet1.A1]", bindings)).toEqual(number(10));
      expect(await run("=[.A1]", bindings, { currentSheet: "Sheet1" })).toEqual(number(10));
      expect(await run("=SUM([Sheet1.$A$1:.B1])", bindings)).toEqual(number(30));
      expect(await run("=['My Sheet'.A1]", bindings)).toEqual(number(30));
    });
  });

  describe("syntax.named-expressions (§5.11)", () => {
    it("parses, analyzes, and resolves named expressions while disambiguating booleans, cells, and calls", async () => {
      expect(parseSync("=TaxRate")).toEqual({ _tag: "Reference", key: "name:TAXRATE" });
      expect(parseSync("=$$TaxRate")).toEqual({ _tag: "Reference", key: "name:TAXRATE" });
      expect(parseSync("=My_Name.1")).toEqual({ _tag: "Reference", key: "name:MY_NAME.1" });
      expect(parseSync("=$$My_Name.1")).toEqual({ _tag: "Reference", key: "name:MY_NAME.1" });
      expect(parseSync("=$$A1")).toEqual({ _tag: "Reference", key: "name:A1" });
      expect(parseSync("=$$TRUE")).toEqual({ _tag: "Reference", key: "name:TRUE" });
      expect(parseSync("=TRUE")).toEqual({ _tag: "Literal", value: bool(true) });
      expect(parseSync("=FALSE")).toEqual({ _tag: "Literal", value: bool(false) });
      expect(parseSync("=A1")).toEqual({ _tag: "Reference", key: "cell:A1" });
      expect(parseSync("=TaxRate(1)")).toEqual({
        _tag: "Call",
        name: "TAXRATE",
        args: [{ _tag: "Literal", value: number(1) }],
      });

      expect(() => parseSync("=$TaxRate")).toThrow(ParseError);
      expect(() => parseSync("=Tax$Rate")).toThrow(ParseError);
      expect(() => parseSync("=$$Tax$Rate")).toThrow(ParseError);

      const inputs = await Effect.runPromise(
        formulaInputs(parseSync("=TaxRate * $$My_Name.1 + A1")),
      );
      expect(inputs).toEqual(["name:TAXRATE", "name:MY_NAME.1", "cell:A1"]);

      const bindings = new Map<string, Value>([
        ["name:TAXRATE", number(0.08)],
        ["name:MY_NAME.1", number(100)],
        ["name:A1", number(7)],
      ]);
      expect(await run("=TaxRate * My_Name.1", bindings)).toEqual(number(8));
      expect(await run("=$$taxrate * $$my_name.1", bindings)).toEqual(number(8));
      expect(await run("=$$A1 + 3", bindings)).toEqual(number(10));
      expect(await run("=UnresolvedName", bindings)).toEqual(error("#NAME?"));
    });
  });

  describe("conversion.number (§6.3.5), conversion.logical (§6.3.12), conversion.text (§6.3.14), conversion.reference (§6.3.2), conversion.error (§6.3.1)", () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", number(5)],
      ["cell:B1", number(10)],
      ["cell:B2", text("2.5")],
      ["cell:C1", error("#DIV/0!")],
    ]);

    const cases: readonly [string, Scalar][] = [
      // conversion.number (§6.3.5)
      ["=A1+0", number(0)],
      ["=TRUE+0", number(1)],
      ["=FALSE+0", number(0)],
      ['=" 42.5 "+0', number(42.5)],
      ['="-1e2"+0', number(-100)],
      ['="not-a-number"+0', error("#VALUE!")],
      ['="1e500"+0', error("#VALUE!")],
      ["=C1+1", error("#DIV/0!")],
      // conversion.logical (§6.3.12)
      ["=IF(A1;1;2)", number(2)],
      ["=IF(0;1;2)", number(2)],
      ["=IF(-0.5;1;2)", number(1)],
      ["=IF(TRUE;1;2)", number(1)],
      ['=IF("TRUE";1;2)', error("#VALUE!")],
      ["=IF(C1;1;2)", error("#DIV/0!")],
      // conversion.text (§6.3.14)
      ['=A1&"x"', text("x")],
      ['=TRUE&""', text("TRUE")],
      ['=FALSE&""', text("FALSE")],
      ['=12.5&""', text("12.5")],
      ['=C1&"x"', error("#DIV/0!")],
      // conversion.reference (§6.3.2)
      ["=A2+B2", number(7.5)],
      ["=A1:B2+1", error("#VALUE!")],
      ["=ABS(A1:B2)", error("#VALUE!")],
      ["=Z99", error("#REF!")],
      // conversion.error (§6.3.1)
      ["=#DIV/0!+#N/A", error("#DIV/0!")],
      ["=1+#N/A", error("#N/A")],
      ["=ISERROR(C1)", bool(true)],
      ["=ISERR(C1)", bool(true)],
      ["=ISNA(C1)", bool(false)],
      ["=IFERROR(C1;99)", number(99)],
    ];

    it.each(cases)("%s", async (formula, expected) => {
      expect(await run(formula, bindings)).toEqual(expected);
    });
  });

  describe("arithmetic, concat, unary, and percent operators (§6.4.2-6.4.6, §6.4.10, §6.4.14-6.4.16)", () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", blank],
      ["cell:A2", text("hello")],
    ]);

    const cases: readonly [string, Scalar][] = [
      // add / subtract / multiply / divide / power
      ["=1.5+2.5", number(4)],
      ["=5-8", number(-3)],
      ["=-0*5", number(0)],
      ["=6*7", number(42)],
      ["=7/2", number(3.5)],
      ["=1/0", error("#DIV/0!")],
      ["=0/0", error("#DIV/0!")],
      ["=2^10", number(1024)],
      ["=(-2)^3", number(-8)],
      ["=0^0", error("#NUM!")],
      ["=0^-1", error("#NUM!")],
      ["=(-2)^0.5", error("#NUM!")],
      ["=1e308*10", error("#NUM!")],
      // concat
      ['="a"&"b"&"c"', text("abc")],
      ['="val="&42', text("val=42")],
      ['=A1&"ok"', text("ok")],
      // percent
      ["=50%", number(0.5)],
      ["=50%%", number(0.005)],
      ['="25"%', number(0.25)],
      ["=TRUE%", number(0.01)],
      ["=A1%", number(0)],
      ['="bad"%', error("#VALUE!")],
      // unary plus (preserves type unchanged per §6.4.15)
      ["=+5", number(5)],
      ['=+"hello"', text("hello")],
      ["=+TRUE", bool(true)],
      ["=+A1", blank],
      ["=+A2", text("hello")],
      ["=+(1/0)", error("#DIV/0!")],
      // unary minus (converts to number and negates per §6.4.16)
      ["=-5", number(-5)],
      ["=--5", number(5)],
      ["=-0", number(0)],
      ["=-TRUE", number(-1)],
      ["=-FALSE", number(0)],
      ['=-"3.5"', number(-3.5)],
      ["=-A1", number(0)],
      ['=-"bad"', error("#VALUE!")],
      ["=-(1/0)", error("#DIV/0!")],
    ];

    it.each(cases)("%s", async (formula, expected) => {
      const actual = await run(formula, bindings);
      expect(actual).toEqual(expected);
      if (actual._tag === "Number" && actual.value === 0)
        expect(Object.is(actual.value, 0)).toBe(true);
    });
  });

  describe("comparison operators: =, <>, <, <=, >, >= (§6.4.7-6.4.9)", () => {
    const bindings = new Map<string, Value>([
      ["cell:E1", blank],
      ["cell:E2", blank],
    ]);

    const cases: readonly [string, Scalar][] = [
      // Same-type comparisons
      ["=2=2", bool(true)],
      ["=2<>3", bool(true)],
      ["=2<3", bool(true)],
      ["=2<=2", bool(true)],
      ["=3>2", bool(true)],
      ["=3>=3", bool(true)],
      ['="ABC"="abc"', bool(true)],
      ['="ABC"<>"abd"', bool(true)],
      ['="a"<"B"', bool(true)],
      ["=FALSE<TRUE", bool(true)],
      ["=TRUE>FALSE", bool(true)],
      ["=TRUE=TRUE", bool(true)],
      // Blank coercions (§6.4.7-6.4.9)
      ["=E1=E2", bool(true)],
      ["=E1<>E2", bool(false)],
      ["=E1=0", bool(true)],
      ["=E1<>0", bool(false)],
      ["=E1<1", bool(true)],
      ["=E1>-1", bool(true)],
      ["=E1<=0", bool(true)],
      ["=E1>=0", bool(true)],
      ['=E1=""', bool(true)],
      ['=E1<>""', bool(false)],
      ['=E1<"a"', bool(true)],
      ["=E1=FALSE", bool(true)],
      ["=E1=TRUE", bool(false)],
      ["=E1<TRUE", bool(true)],
      // Cross-type ordering: Number < Text < Boolean (§6.4.9)
      ['=1="1"', bool(false)],
      ['=1<>"1"', bool(true)],
      ["=1=TRUE", bool(false)],
      ["=0=FALSE", bool(false)],
      ['="TRUE"=TRUE', bool(false)],
      ['=9<"2"', bool(true)],
      ['=100<"0"', bool(true)],
      ['="0">100', bool(true)],
      ['="z"<FALSE', bool(true)],
      ['="z"<TRUE', bool(true)],
      ["=100<FALSE", bool(true)],
      ["=100<TRUE", bool(true)],
      ['=FALSE>"z"', bool(true)],
      // Error propagation
      ["=(1/0)=1", error("#DIV/0!")],
      ["=1<NA()", error("#N/A")],
    ];

    it.each(cases)("%s", async (formula, expected) => {
      expect(await run(formula, bindings)).toEqual(expected);
    });
  });

  describe("operator.range (§6.4.11) & operator.intersection (§6.4.12)", () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", number(1)],
      ["cell:B1", number(2)],
      ["cell:C1", number(3)],
      ["cell:A2", number(4)],
      ["cell:B2", number(5)],
      ["cell:C2", number(6)],
      ["cell:A3", number(7)],
      ["cell:B3", number(8)],
      ["cell:C3", number(9)],
      ["cell:Sheet1!A1", number(10)],
      ["cell:Sheet2!A1", number(20)],
    ]);

    const cases: readonly [string, Value, EvalOptions?][] = [
      // Range (§6.4.11)
      ["=SUM(A1:A1)", number(1)],
      ["=SUM(B2:A1)", number(12)],
      ["=SUM([.A:.B])", number(27), { grid: { rows: 3, columns: 3 } }],
      ["=SUM([.1:.2])", number(21), { grid: { rows: 3, columns: 3 } }],
      // Intersection (§6.4.12)
      ["=SUM(A1:B2!B1:C2)", number(7)], // unparenthesized: : binds tighter than !
      ["=SUM([.A1:.B2]![.B1:.C2])", number(7)],
      ["=A1:C1!B1:B3", number(2)], // single-cell overlap returns scalar
      ["=B2:A1!C2:B1", { _tag: "Range", rows: [[number(2)], [number(5)]] }],
      ["=A1:C3!B1:C3!B2:B3", { _tag: "Range", rows: [[number(5)], [number(8)]] }], // chained !
      ["=SUM(A1:C3!B1:C3!B2:B3)", number(13)],
      ["=-[.B1]![.B1]", number(-2)], // ! binds tighter than unary -
      ["=[.A1:.A2]![.B1:.B2]", error("#NULL!")], // disjoint
      ["=A1:B1!A2:B2", error("#NULL!")], // disjoint
      ["=(A1:A2!B1:B2)!A1:B2", error("#NULL!")], // disjoint propagates through chain
      ["=[Sheet1.A1]![Sheet2.A1]", error("#NULL!")], // cross-sheet disjoint
      ["=1!2", error("#VALUE!")], // non-reference operands
      ["=SUM([.A:.B]![.2:.3])", number(24), { grid: { rows: 3, columns: 3 } }],
    ];

    it.each(cases)("%s", async (formula, expected, options) => {
      expect(await run(formula, bindings, options)).toEqual(expected);
    });
  });

  describe("function.AND (§6.15.2), function.OR (§6.15.8), function.ROWS (§6.13.30), function.COLUMNS (§6.13.5)", () => {
    const bindings = new Map<string, Value>([
      ["cell:A1", error("#DIV/0!")],
      ["cell:A2", error("#N/A")],
      ["cell:B1", number(1)],
      ["cell:B2", number(0)],
      ["cell:C1", blank],
      ["cell:C2", text("ignored")],
      ["cell:C3", bool(false)],
      ["field:errField", error("#NUM!")],
    ]);

    const cases: readonly [string, Scalar][] = [
      // ROWS & COLUMNS on single-cell error references (§6.13.30 / §6.13.5)
      ["=ROWS(A1)", number(1)],
      ["=COLUMNS(A1)", number(1)],
      ["=ROWS([.A1])", number(1)],
      ["=COLUMNS([.A1])", number(1)],
      ["=ROWS(A2)", number(1)],
      ["=COLUMNS(A2)", number(1)],
      ["=ROWS([errField])", number(1)],
      ["=COLUMNS([errField])", number(1)],
      // ROWS & COLUMNS on intersections including error cells
      ["=ROWS(A1:B1!A1:A2)", number(1)],
      ["=COLUMNS(A1:B1!A1:A2)", number(1)],
      ["=ROWS(A1:B2!A1:A2)", number(2)],
      ["=COLUMNS(A1:B2!A1:B1)", number(2)],
      ["=ROWS(A1:A2!B1:B2)", error("#NULL!")],
      ["=COLUMNS(A1:A2!B1:B2)", error("#NULL!")],
      // ROWS & COLUMNS still propagate direct error expressions and unresolved names
      ["=ROWS(1/0)", error("#DIV/0!")],
      ["=COLUMNS(NA())", error("#N/A")],
      ["=ROWS([#REF!])", error("#REF!")],
      ["=COLUMNS(MissingName)", error("#NAME?")],
      // AND & OR (§6.15.2 / §6.15.8)
      ["=AND(TRUE;1;-3)", bool(true)],
      ["=AND(TRUE;0)", bool(false)],
      ["=AND(B1:B2)", bool(false)],
      ["=AND(C1:C3)", error("#VALUE!")], // range with no numbers
      ["=AND(B1;C1:C3)", bool(true)], // range skips blank, text, distinct boolean
      ["=AND(FALSE;1/0)", error("#DIV/0!")],
      ["=OR(FALSE;0)", bool(false)],
      ["=OR(FALSE;B1:B2)", bool(true)],
      ["=OR(C1:C3)", error("#VALUE!")],
      ["=OR(TRUE;1/0)", error("#DIV/0!")],
    ];

    it.each(cases)("%s", async (formula, expected) => {
      expect(await run(formula, bindings)).toEqual(expected);
    });
  });
});
