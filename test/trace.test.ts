import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  configureFunctions,
  emptyFunctions,
  error,
  evaluate,
  EvaluationFailure,
  memory,
  number,
  parseSync,
  range,
  ReferenceResolver,
  text,
  type EvalOptions,
  type ParseOptions,
  type Value,
} from "../src/index.js";
import {
  evaluateFormulaWithTrace,
  evaluateWithTrace,
  formatTrace,
  type EvaluationTrace,
} from "../src/Trace.js";

const makeLayer = (values: ReadonlyMap<string, Value> = new Map(), functions = emptyFunctions) =>
  Layer.merge(memory(values), functions);

const traceFormula = (
  formula: string,
  values: ReadonlyMap<string, Value> = new Map(),
  options: ParseOptions & EvalOptions = {},
  functions = emptyFunctions,
) =>
  Effect.runPromise(
    evaluateFormulaWithTrace(formula, options).pipe(Effect.provide(makeLayer(values, functions))),
  );

describe("evaluateWithTrace", () => {
  it("traces literals of all scalar kinds", async () => {
    const numRes = await traceFormula("=42");
    expect(numRes.value).toEqual(number(42));
    expect(numRes.trace).toEqual({
      kind: "Literal",
      expression: "42",
      value: number(42),
      span: { start: 1, end: 3 },
      children: [],
    });

    const strRes = await traceFormula('="hello"');
    expect(strRes.value).toEqual(text("hello"));
    expect(strRes.trace.kind).toBe("Literal");
    expect(strRes.trace.expression).toBe('"hello"');
    expect(strRes.trace.children).toEqual([]);

    const boolRes = await traceFormula("=TRUE");
    expect(boolRes.value).toEqual(bool(true));
    expect(boolRes.trace.expression).toBe("TRUE");

    const errRes = await traceFormula("=#N/A");
    expect(errRes.value).toEqual(error("#N/A"));
    expect(errRes.trace.expression).toBe("#N/A");
  });

  it("traces arithmetic, comparisons, unary operators, and concatenation", async () => {
    const arith = await traceFormula("=(2+3)*4");
    expect(arith.value).toEqual(number(20));
    expect(arith.trace.kind).toBe("Binary");
    expect(arith.trace.expression).toBe("(2+3)*4");
    expect(arith.trace.children).toHaveLength(2);
    expect(arith.trace.children[0]?.expression).toBe("2+3");
    expect(arith.trace.children[0]?.value).toEqual(number(5));
    expect(arith.trace.children[0]?.children.map((c) => c.value)).toEqual([number(2), number(3)]);
    expect(arith.trace.children[1]?.expression).toBe("4");
    expect(arith.trace.children[1]?.value).toEqual(number(4));

    const cmp = await traceFormula("=10>=5");
    expect(cmp.value).toEqual(bool(true));
    expect(cmp.trace.kind).toBe("Binary");
    expect(cmp.trace.children.map((c) => c.value)).toEqual([number(10), number(5)]);

    const unaryNeg = await traceFormula("=-5");
    expect(unaryNeg.value).toEqual(number(-5));
    expect(unaryNeg.trace.kind).toBe("Unary");
    expect(unaryNeg.trace.children).toHaveLength(1);
    expect(unaryNeg.trace.children[0]?.value).toEqual(number(5));

    const unaryPos = await traceFormula("=+7");
    expect(unaryPos.value).toEqual(number(7));
    expect(unaryPos.trace.kind).toBe("Unary");
    expect(unaryPos.trace.children[0]?.value).toEqual(number(7));

    const pct = await traceFormula("=25%");
    expect(pct.value).toEqual(number(0.25));
    expect(pct.trace.kind).toBe("Unary");
    expect(pct.trace.expression).toBe("25%");
    expect(pct.trace.children[0]?.value).toEqual(number(25));

    const concat = await traceFormula('="foo"&"bar"');
    expect(concat.value).toEqual(text("foobar"));
    expect(concat.trace.kind).toBe("Binary");
    expect(concat.trace.children.map((c) => c.value)).toEqual([text("foo"), text("bar")]);
  });

  it("traces cell, field, named references, ranges, and intersections", async () => {
    const values = new Map<string, Value>([
      ["cell:A1", number(2)],
      ["cell:A2", number(3)],
      ["cell:B1", number(5)],
      ["cell:B2", number(7)],
      ["cell:C1", number(11)],
      ["cell:C2", number(13)],
      ["field:price", number(10)],
      ["name:TAX", number(0.2)],
    ]);

    const refExpr = await traceFormula("=[price]*(1+TAX)+A1", values);
    expect(refExpr.value).toEqual(number(14));
    const leftMul = refExpr.trace.children[0]!;
    const priceNode = leftMul.children[0]!;
    expect(priceNode.kind).toBe("Reference");
    expect(priceNode.referenceKey).toBe("field:price");
    expect(priceNode.value).toEqual(number(10));

    const taxNode = leftMul.children[1]!.children[1]!;
    expect(taxNode.kind).toBe("Reference");
    expect(taxNode.referenceKey).toBe("name:TAX");
    expect(taxNode.value).toEqual(number(0.2));

    const a1Node = refExpr.trace.children[1]!;
    expect(a1Node.kind).toBe("Reference");
    expect(a1Node.referenceKey).toBe("cell:A1");
    expect(a1Node.value).toEqual(number(2));

    const rangeCall = await traceFormula("=SUM(A1:B2)", values);
    expect(rangeCall.value).toEqual(number(17));
    expect(rangeCall.trace.kind).toBe("Call");
    expect(rangeCall.trace.functionName).toBe("SUM");
    expect(rangeCall.trace.children).toHaveLength(1);
    expect(rangeCall.trace.children[0]?.kind).toBe("Range");
    expect(rangeCall.trace.children[0]?.expression).toBe("A1:B2");
    expect(rangeCall.trace.children[0]?.value).toEqual(
      range([
        [number(2), number(5)],
        [number(3), number(7)],
      ]),
    );

    const intersect = await traceFormula("=SUM([.A1:.B2]![.B1:.C2])", values);
    expect(intersect.value).toEqual(number(12));
    expect(intersect.trace.children[0]?.kind).toBe("Binary");
    expect(intersect.trace.children[0]?.value).toEqual(range([[number(5)], [number(7)]]));
  });

  it("traces nested built-in and custom function calls", async () => {
    const values = new Map<string, Value>([
      ["cell:A1", number(10)],
      ["cell:A2", number(20)],
      ["cell:A3", number(30)],
    ]);
    const functions = configureFunctions({
      register: {
        DOUBLE: (args) => {
          const first = args[0]!;
          return Effect.succeed(
            first._tag === "Number" ? number(first.value * 2) : error("#VALUE!"),
          );
        },
        MAKE_RANGE: () => Effect.succeed(range([[number(100)], [number(200)]])),
      },
      remove: ["SIN"],
    });

    const nested = await traceFormula("=DOUBLE(SUM(A1:A3)+5)", values, {}, functions);
    expect(nested.value).toEqual(number(130));
    expect(nested.trace.kind).toBe("Call");
    expect(nested.trace.functionName).toBe("DOUBLE");
    expect(nested.trace.children).toHaveLength(1);
    const sumPlus5 = nested.trace.children[0]!;
    expect(sumPlus5.value).toEqual(number(65));
    expect(sumPlus5.children[0]?.functionName).toBe("SUM");
    expect(sumPlus5.children[0]?.value).toEqual(number(60));

    const rangeFn = await traceFormula("=MATCH(200;MAKE_RANGE();0)", values, {}, functions);
    expect(rangeFn.value).toEqual(number(2));
    expect(rangeFn.trace.functionName).toBe("MATCH");
    expect(rangeFn.trace.children[1]?.functionName).toBe("MAKE_RANGE");

    const disabled = await traceFormula("=SIN(0)", values, {}, functions);
    expect(disabled.value).toEqual(error("#NAME?"));
    expect(disabled.trace.children).toEqual([]);
  });

  it("evaluates lazy branches strictly on demand without evaluating or tracing untaken branches", async () => {
    const spyCalls: string[] = [];
    const accessedKeys: string[] = [];

    const spyFunctions = configureFunctions({
      register: {
        SPY: (args) => {
          const label = args[0]?._tag === "Text" ? args[0].value : "?";
          spyCalls.push(label);
          return Effect.succeed(args[1] ?? number(0));
        },
      },
    });
    const spyResolver = Layer.succeed(ReferenceResolver, {
      get: (key) => {
        accessedKeys.push(key);
        if (key === "cell:A1") return Effect.succeed(number(10));
        if (key === "cell:B1") return Effect.succeed(number(99));
        return Effect.succeed(error("#REF!"));
      },
    });

    const runSpy = (formula: string) => {
      spyCalls.length = 0;
      accessedKeys.length = 0;
      return Effect.runPromise(
        evaluateFormulaWithTrace(formula).pipe(
          Effect.provide(Layer.merge(spyResolver, spyFunctions)),
        ),
      );
    };

    // IF: true branch taken, false branch skipped
    const ifTrue = await runSpy('=IF(A1>5;SPY("then";1);SPY("else";B1))');
    expect(ifTrue.value).toEqual(number(1));
    expect(spyCalls).toEqual(["then"]);
    expect(accessedKeys).toEqual(["cell:A1"]);
    expect(ifTrue.trace.children).toHaveLength(2);
    expect(ifTrue.trace.children[0]?.expression).toBe("A1>5");
    expect(ifTrue.trace.children[1]?.functionName).toBe("SPY");

    // IF: false branch taken, true branch skipped
    const ifFalse = await runSpy('=IF(A1<5;SPY("then";B1);SPY("else";2))');
    expect(ifFalse.value).toEqual(number(2));
    expect(spyCalls).toEqual(["else"]);
    expect(accessedKeys).toEqual(["cell:A1"]);
    expect(ifFalse.trace.children).toHaveLength(2);

    // IFERROR: non-error skips fallback
    const ifErrOk = await runSpy('=IFERROR(SPY("primary";7);SPY("fallback";99))');
    expect(ifErrOk.value).toEqual(number(7));
    expect(spyCalls).toEqual(["primary"]);
    expect(ifErrOk.trace.children).toHaveLength(1);

    // IFERROR: error evaluates fallback
    const ifErrFail = await runSpy('=IFERROR(1/0;SPY("fallback";99))');
    expect(ifErrFail.value).toEqual(number(99));
    expect(spyCalls).toEqual(["fallback"]);
    expect(ifErrFail.trace.children).toHaveLength(2);
    expect(ifErrFail.trace.children[0]?.value).toEqual(error("#DIV/0!"));

    // IFNA: non-#N/A error skips fallback
    const ifNaOtherErr = await runSpy('=IFNA(1/0;SPY("fallback";5))');
    expect(ifNaOtherErr.value).toEqual(error("#DIV/0!"));
    expect(spyCalls).toEqual([]);
    expect(ifNaOtherErr.trace.children).toHaveLength(1);

    // IFNA: #N/A evaluates fallback
    const ifNaHit = await runSpy('=IFNA(NA();SPY("fallback";5))');
    expect(ifNaHit.value).toEqual(number(5));
    expect(spyCalls).toEqual(["fallback"]);
    expect(ifNaHit.trace.children).toHaveLength(2);

    // CHOOSE: only index and selected branch evaluated
    const chooseRes = await runSpy('=CHOOSE(2;SPY("one";1);SPY("two";2);SPY("three";3))');
    expect(chooseRes.value).toEqual(number(2));
    expect(spyCalls).toEqual(["two"]);
    expect(chooseRes.trace.children).toHaveLength(2);

    // IFS: stops at first matching condition
    const ifsRes = await runSpy(
      '=IFS(FALSE;SPY("first";1);TRUE;SPY("second";2);SPY("cond3";1);SPY("third";3))',
    );
    expect(ifsRes.value).toEqual(number(2));
    expect(spyCalls).toEqual(["second"]);
    expect(ifsRes.trace.children).toHaveLength(3); // FALSE, TRUE, SPY("second";2)

    // SWITCH: stops at first matching case, skips remaining cases and default
    const switchRes = await runSpy(
      '=SWITCH("b";"a";SPY("a";1);"b";SPY("b";2);SPY("c_case";3);SPY("c";3);SPY("default";0))',
    );
    expect(switchRes.value).toEqual(number(2));
    expect(spyCalls).toEqual(["b"]);
    expect(switchRes.trace.children).toHaveLength(4); // "b", "a", "b", SPY("b";2)

    // SWITCH: falls through to default when no case matches
    const switchDefault = await runSpy('=SWITCH("z";"a";SPY("a";1);SPY("default";42))');
    expect(switchDefault.value).toEqual(number(42));
    expect(spyCalls).toEqual(["default"]);
    expect(switchDefault.trace.children).toHaveLength(3); // "z", "a", SPY("default";42)
  });

  it("traces error propagation (#DIV/0!, #VALUE!, #REF!, #NAME?) and step limits", async () => {
    const divZero = await traceFormula("=(10/0)+5");
    expect(divZero.value).toEqual(error("#DIV/0!"));
    expect(divZero.trace.value).toEqual(error("#DIV/0!"));
    expect(divZero.trace.children[0]?.value).toEqual(error("#DIV/0!"));
    expect(divZero.trace.children[1]?.value).toEqual(number(5));

    const valueErr = await traceFormula('="abc"+1');
    expect(valueErr.value).toEqual(error("#VALUE!"));
    expect(valueErr.trace.children[0]?.value).toEqual(text("abc"));

    const refErr = await traceFormula("=A1+1");
    expect(refErr.value).toEqual(error("#REF!"));
    expect(refErr.trace.children[0]?.kind).toBe("Reference");
    expect(refErr.trace.children[0]?.referenceKey).toBe("cell:A1");
    expect(refErr.trace.children[0]?.value).toEqual(error("#REF!"));

    const nameErr = await traceFormula("=UNKNOWN_FN(1)");
    expect(nameErr.value).toEqual(error("#NAME?"));

    const stepFail = await Effect.runPromise(
      Effect.result(
        evaluateFormulaWithTrace("=1+2+3+4", { maxSteps: 2 }).pipe(Effect.provide(makeLayer())),
      ),
    );
    expect(stepFail._tag).toBe("Failure");
    if (stepFail._tag === "Failure") {
      expect(stepFail.failure).toBeInstanceOf(EvaluationFailure);
    }
  });

  it("handles captureSpans option cleanly for both evaluateFormulaWithTrace and evaluateWithTrace", async () => {
    const withSpans = await traceFormula("=A1+2", new Map([["cell:A1", number(3)]]));
    expect(withSpans.trace.span).toEqual({ start: 1, end: 5 });
    expect(withSpans.trace.children[0]?.span).toEqual({ start: 1, end: 3 });
    expect(withSpans.trace.children[1]?.span).toEqual({ start: 4, end: 5 });

    const withoutSpans = await traceFormula("=A1+2", new Map([["cell:A1", number(3)]]), {
      captureSpans: false,
    });
    expect(withoutSpans.trace.span).toBeUndefined();
    expect("span" in withoutSpans.trace).toBe(false);
    expect(withoutSpans.trace.children[0]?.span).toBeUndefined();

    const astNoSpans = parseSync("=2*3");
    const direct = await Effect.runPromise(
      evaluateWithTrace(astNoSpans).pipe(Effect.provide(makeLayer())),
    );
    expect(direct.value).toEqual(number(6));
    expect(direct.trace.span).toBeUndefined();
  });

  it("formats traces into clean indented diagnostic trees via formatTrace", async () => {
    const values = new Map<string, Value>([["cell:A1", number(5)]]);
    const res = await traceFormula("=IF(A1>0;A1*2;1/0)", values);
    const formatted = formatTrace(res.trace);
    expect(formatted).toBe(
      [
        "IF(A1>0;A1*2;1/0) => 10 [1..18]",
        "  A1>0 => TRUE [4..8]",
        "    A1 => 5 [4..6]",
        "    0 => 0 [7..8]",
        "  A1*2 => 10 [9..13]",
        "    A1 => 5 [9..11]",
        "    2 => 2 [12..13]",
      ].join("\n"),
    );

    const noSpanRes = await traceFormula("=1/0", new Map(), { captureSpans: false });
    expect(formatTrace(noSpanRes.trace, 1)).toBe(
      ["  1/0 => #DIV/0!", "    1 => 1", "    0 => 0"].join("\n"),
    );

    const blankTrace: EvaluationTrace = {
      kind: "Missing",
      expression: "",
      value: blank,
      children: [],
    };
    expect(formatTrace(blankTrace)).toBe("<missing> => <blank>");

    const largeRangeTrace: EvaluationTrace = {
      kind: "Range",
      expression: "A1:E4",
      value: range(Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => number(1)))),
      children: [],
    };
    expect(formatTrace(largeRangeTrace)).toBe("A1:E4 => Range(4x5)");
  });

  it("matches evaluate() values across diverse formulas and options", async () => {
    const values = new Map<string, Value>([
      ["cell:A1", number(10)],
      ["cell:A2", number(20)],
      ["cell:A3", number(30)],
      ["cell:B1", text("apple")],
      ["cell:B2", text("banana")],
      ["cell:B3", text("apricot")],
      ["cell:Sheet1!A1", number(1)],
      ["cell:Sheet2!A1", number(2)],
      ["cell:Sheet3!A1", number(3)],
      ["name:TEXT_NUM", text("5")],
    ]);

    const cases: ReadonlyArray<{
      readonly formula: string;
      readonly parseOptions?: ParseOptions;
      readonly evalOptions?: EvalOptions;
    }> = [
      { formula: "=2+3*4-6/2" },
      { formula: "=-2^2" },
      { formula: "=-2^2", parseOptions: { dialect: "excel" } },
      { formula: "=SUM(A1:A3)+AVERAGE(A1:A3)" },
      { formula: '=COUNTIF(A1:A3;">15")' },
      { formula: '=SUMIF(B1:B3;"ap*";A1:A3)', evalOptions: { criteria: { mode: "wildcard" } } },
      { formula: '=IF(A1=10;"yes";"no")' },
      { formula: "=IF(TRUE;;42)" },
      { formula: "=IFERROR(A1/0;A2+A3)" },
      { formula: '=IFNA(MATCH("z";B1:B3;0);-1)' },
      { formula: "=CHOOSE(2;A1;A2;A3)" },
      { formula: "=IFS(A1>50;1;A2>15;2;TRUE;3)" },
      { formula: '=SWITCH(B2;"apple";1;"banana";2;0)' },
      { formula: '=XLOOKUP("banana";B1:B3;A1:A3;0)' },
      { formula: '=XLOOKUP("missing";B1:B3;A1:A3;999)' },
      { formula: "=AND(A1>0;A2>0;A3>0)" },
      { formula: "=OR(A1=0;A2=20)" },
      { formula: "=XOR(TRUE;FALSE;TRUE)" },
      { formula: "=NOT(A1=20)" },
      { formula: "=ROW(A3)+COLUMN(B1)" },
      { formula: "=ROWS(A1:B3)*COLUMNS(A1:B3)" },
      { formula: '=INDIRECT("A"&2)' },
      { formula: "=SUM(OFFSET(A1;1;0;2;1))" },
      {
        formula: "=SUM(Sheet1:Sheet3!A1)",
        parseOptions: { dialect: "excel" },
        evalOptions: { sheetOrder: ["Sheet1", "Sheet2", "Sheet3"] },
      },
      {
        formula: "=SUM(TEXT_NUM;1)",
        evalOptions: { compatibility: "hyperformula" },
      },
      {
        formula: "=SUM(TEXT_NUM;1)",
        evalOptions: { compatibility: "openformula" },
      },
      {
        formula: "=TODAY()",
        evalOptions: {
          dateEpoch: "1900",
          clock: () => new Date(Date.UTC(2025, 0, 15)),
        },
      },
      { formula: '=INDEX(A1:A3;MATCH("apricot";B1:B3;0))' },
      { formula: "=1/0" },
    ];

    for (const testCase of cases) {
      const ast = parseSync(testCase.formula, {
        ...testCase.parseOptions,
        captureSpans: true,
      });
      const expected = await Effect.runPromise(
        evaluate(ast, testCase.evalOptions).pipe(Effect.provide(makeLayer(values))),
      );
      const traced = await Effect.runPromise(
        evaluateWithTrace(ast, testCase.evalOptions).pipe(Effect.provide(makeLayer(values))),
      );
      expect(traced.value, `Mismatch for ${testCase.formula}`).toEqual(expected);
      expect(traced.trace.value, `Trace root mismatch for ${testCase.formula}`).toEqual(expected);
    }
  });
});
