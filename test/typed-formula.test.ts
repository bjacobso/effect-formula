import { Context, Data, Effect, Layer, Schema } from "effect";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  blank,
  bool,
  createForm,
  defineFormulaFunction,
  type Expression,
  evaluate,
  FunctionRegistry,
  memory,
  number,
  parseSync,
  ReferenceResolver,
  text,
  typedFormula,
  type Value,
} from "../src/index.js";

const triple = defineFormulaFunction("TRIPLE", [Schema.Number] as const, Schema.Number, ([value]) =>
  Effect.succeed(value * 3),
);
const f = typedFormula(
  {
    price: Schema.Number,
    quantity: Schema.Number,
    discounted: Schema.Boolean,
    label: Schema.String,
  },
  [triple],
);
const product = f.multiply(f.ref("price"), f.ref("quantity"));
const built = f.if(f.ref("discounted"), f.call(triple, product), product);
const parsed = f.parse("=IF([discounted];TRIPLE([price]*[quantity]);[price]*[quantity])");
class Scale extends Context.Service<Scale, { readonly factor: number }>()(
  "typed-formula-test/Scale",
) {}
class ScaleFailure extends Data.TaggedError("ScaleFailure")<{ readonly reason: string }> {}
const scale = defineFormulaFunction("SCALE", [Schema.Number] as const, Schema.Number, ([value]) =>
  Effect.gen(function* () {
    const { factor } = yield* Scale;
    return factor > 0
      ? value * factor
      : yield* Effect.fail(new ScaleFailure({ reason: "factor must be positive" }));
  }),
);
const services = Layer.merge(
  memory(
    new Map<string, Value>([
      ["field:price", number(12)],
      ["field:quantity", number(3)],
      ["field:discounted", bool(true)],
    ]),
  ),
  Layer.succeed(FunctionRegistry, f.registry),
);

describe("typed formula", () => {
  it("builds and parses the same AST and evaluates with a typed custom function", async () => {
    expect(built.ast).toEqual(
      parseSync("=IF([discounted];TRIPLE([price]*[quantity]);[price]*[quantity])"),
    );
    expect(f.check(parsed, Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    const builtResult = await Effect.runPromise(evaluate(built.ast).pipe(Effect.provide(services)));
    const parsedResult = await Effect.runPromise(evaluate(parsed).pipe(Effect.provide(services)));
    expect(builtResult).toEqual(number(108));
    expect(parsedResult).toEqual(builtResult);
  });

  it("rejects invalid strings with located diagnostics", () => {
    const arithmetic = f.check(f.parse("=[label]*[quantity]"), Schema.Number);
    expect(arithmetic.passed).toBe(false);
    expect(arithmetic.diagnostics).toContainEqual({
      code: "OperandType",
      message: "* requires Number",
      path: "root.left",
      span: { start: 1, end: 8 },
    });
    const unknown = f.check(f.parse("=MYSTERY([price])"), Schema.Number);
    expect(unknown.passed).toBe(false);
    expect(unknown.coverage).toBe("partial");
    expect(unknown.diagnostics.map((diagnostic) => diagnostic.code)).toContain("UnknownCoverage");
    expect(f.check(f.parse("=[price]+[quantity]"), Schema.String).passed).toBe(false);
    expect(f.check(f.parse("=#N/A+1"), Schema.Number).passed).toBe(false);
  });

  it("checks custom function arity and input types before evaluation", async () => {
    expect(f.check(f.parse("=TRIPLE([label])"), Schema.Number).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );
    expect(f.check(f.parse("=TRIPLE()"), Schema.Number).diagnostics[0]?.code).toBe("Arity");
    const result = await Effect.runPromise(
      evaluate(f.parse('=TRIPLE("3")')).pipe(Effect.provide(services)),
    );
    expect(result).toEqual({ _tag: "Error", code: "#VALUE!" });
  });

  it("decodes host inputs and rejects invalid custom function output", async () => {
    const values = await Effect.runPromise(
      f.decodeInputs({ price: 12, quantity: 3, discounted: true }),
    );
    expect(values.get("field:price")).toEqual(number(12));
    await expect(
      Effect.runPromise(f.decodeInputs({ price: "12", quantity: 3, discounted: true })),
    ).rejects.toThrow();
    await expect(Effect.runPromise(f.decodeInputs({ unknown: 1 }))).rejects.toThrow();

    const broken = defineFormulaFunction("BROKEN", [] as const, Schema.Number, () =>
      Effect.succeed("wrong" as unknown as number),
    );
    const contract = typedFormula({}, [broken]);
    const result = await Effect.runPromise(
      evaluate(contract.call(broken).ast).pipe(
        Effect.provide(
          Layer.merge(memory(new Map()), Layer.succeed(FunctionRegistry, contract.registry)),
        ),
      ),
    );
    expect(result).toEqual({ _tag: "Error", code: "#VALUE!" });
  });

  it("recalculates a built AST in a form session", async () => {
    const host = await Effect.runPromise(
      createForm(["price", "quantity", "discounted", "total"], {
        inputSchemas: f.inputSchemas,
      }).pipe(Effect.provide(Layer.succeed(FunctionRegistry, f.registry))),
    );
    await Effect.runPromise(
      host.set({
        price: number(12),
        quantity: number(3),
        discounted: bool(true),
        total: { formula: built.ast },
      }),
    );
    expect(await Effect.runPromise(host.get("total"))).toEqual(number(108));
    await Effect.runPromise(host.set({ quantity: number(4) }));
    expect(await Effect.runPromise(host.get("total"))).toEqual(number(144));
    await expect(Effect.runPromise(host.set({ quantity: bool(true) }))).rejects.toThrow();
    expect(await Effect.runPromise(host.get("total"))).toEqual(number(144));
  });

  it("preserves a custom function's Effect requirement and typed failure", async () => {
    const contract = typedFormula({ amount: Schema.Number, scaled: Schema.Number }, [scale]);
    const program = contract.evaluate(contract.call(scale, contract.ref("amount")).ast).pipe(
      Effect.provideService(ReferenceResolver, {
        get: () => Effect.succeed(number(5)),
      }),
    );
    expect(
      await Effect.runPromise(program.pipe(Effect.provideService(Scale, { factor: 3 }))),
    ).toEqual(number(15));
    const recovered = program.pipe(
      Effect.catchTag("ScaleFailure", () => Effect.succeed(number(-1))),
      Effect.provideService(Scale, { factor: -1 }),
    );
    expect(await Effect.runPromise(recovered)).toEqual(number(-1));

    const session = await Effect.runPromise(
      contract.createSession().pipe(Effect.provide(memory(new Map()))),
    );
    await Effect.runPromise(
      session
        .update([
          { _tag: "Input", key: "field:amount", value: number(5) },
          {
            _tag: "Formula",
            key: "field:scaled",
            formula: contract.call(scale, contract.ref("amount")).ast,
          },
        ])
        .pipe(Effect.provideService(Scale, { factor: 4 })),
    );
    expect(await Effect.runPromise(session.get("field:scaled"))).toEqual(number(20));
    const checkFailure = await Effect.runPromise(
      session
        .update([
          {
            _tag: "Formula",
            key: "field:scaled",
            formula: '=[amount]+"bad"',
          },
        ])
        .pipe(Effect.provideService(Scale, { factor: 4 }), Effect.flip),
    );
    expect(checkFailure).toMatchObject({
      _tag: "FormulaCheckFailure",
      diagnostics: [{ code: "OperandType", path: "root.right", span: { start: 10, end: 15 } }],
    });
    expect(await Effect.runPromise(session.get("field:scaled"))).toEqual(number(20));
    await expect(
      Effect.runPromise(
        session
          .update([{ _tag: "Input", key: "field:amount", value: bool(true) }])
          .pipe(Effect.provideService(Scale, { factor: 4 })),
      ),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        session
          .update([{ _tag: "Input", key: "field:unknown", value: number(1) }])
          .pipe(Effect.provideService(Scale, { factor: 4 })),
      ),
    ).rejects.toThrow();
    const recoveredUpdate = session
      .update([{ _tag: "Input", key: "field:amount", value: number(6) }])
      .pipe(
        Effect.catchTag("ScaleFailure", () =>
          Effect.succeed({ revision: -1, changed: new Map<string, Value>() }),
        ),
        Effect.provideService(Scale, { factor: -1 }),
      );
    expect((await Effect.runPromise(recoveredUpdate)).revision).toBe(-1);
    expect(await Effect.runPromise(session.get("field:scaled"))).toEqual(number(20));
  });

  it("checks numeric ranges and selected built-ins", async () => {
    const grid = typedFormula({}, [], {
      cells: { A1: Schema.Number, A2: Schema.Number, B1: Schema.String },
    });
    const builtRange = grid.sum(grid.range("A1", "A2"));
    expect(builtRange.ast).toEqual(parseSync("=SUM(A1:A2)"));
    expect(grid.check(grid.parse("=SUM(A1:A2)"), Schema.Number).passed).toBe(true);
    const cells = await Effect.runPromise(grid.decodeCells({ A1: 2, A2: 3, B1: "note" }));
    const result = await Effect.runPromise(
      grid.evaluate(builtRange.ast).pipe(Effect.provide(memory(cells))),
    );
    expect(result).toEqual(number(5));
    expect(grid.check(grid.parse("=SUM(A1:B1)"), Schema.Number).passed).toBe(false);
    expect(grid.check(grid.parse("=SUM(A1:A3)"), Schema.Number).coverage).toBe("partial");
    expect(grid.check(grid.parse("=ABS(-3)"), Schema.Number).passed).toBe(true);
    expect(grid.check(grid.parse("=TRUE()"), Schema.Boolean).passed).toBe(true);
    expect(grid.check(grid.parse("=NA()"), Schema.Number).passed).toBe(false);
  });

  it("marks unsupported field schemas as partial coverage", () => {
    const nested = typedFormula({ value: Schema.Array(Schema.Number) });
    const result = nested.check(nested.parse("=[value]"), Schema.Number);
    expect(result.passed).toBe(false);
    expect(result.coverage).toBe("partial");
    expect(f.check(f.parse("=[unknown]"), Schema.Number).coverage).toBe("partial");
  });

  it("checks logical and branching built-ins with lazy evaluation semantics", async () => {
    const logicalValues = Layer.merge(
      memory(
        new Map<string, Value>([
          ["field:price", number(12)],
          ["field:quantity", number(2)],
          ["field:discounted", bool(true)],
          ["field:label", text("widget")],
        ]),
      ),
      Layer.succeed(FunctionRegistry, f.registry),
    );

    const builtLogical = f.and(f.ref("discounted"), f.not(f.equal(f.ref("price"), f.number(0))));
    expect(builtLogical.ast).toEqual(parseSync("=AND([discounted];NOT([price]=0))"));
    expect(f.check(builtLogical.ast, Schema.Boolean)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Boolean"],
      diagnostics: [],
    });
    expect(
      await Effect.runPromise(evaluate(builtLogical.ast).pipe(Effect.provide(logicalValues))),
    ).toEqual(bool(true));

    expect(f.check(f.parse("=OR([discounted];[price]>20)"), Schema.Boolean).passed).toBe(true);
    expect(f.check(f.parse("=AND([price];[discounted])"), Schema.Boolean)).toMatchObject({
      passed: false,
      coverage: "complete",
      diagnostics: [{ code: "ArgumentType", path: "root.args[0]", span: { start: 5, end: 12 } }],
    });
    expect(f.check(f.parse("=OR()"), Schema.Boolean).diagnostics[0]?.code).toBe("Arity");
    expect(f.check(f.parse("=NOT([price])"), Schema.Boolean).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );

    // Lazy IF: untaken branches are not evaluated or type-checked
    expect(f.check(f.parse("=IF(TRUE;[price];MYSTERY())"), Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    expect(f.check(f.parse("=IF(FALSE;MYSTERY();[price])"), Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    expect(f.check(f.parse('=IF(TRUE();[price];"ignored")'), Schema.Number).passed).toBe(true);
    expect(f.check(f.parse('=IF([discounted];[price];"mixed")'), Schema.Number).passed).toBe(false);

    // Lazy IFERROR: literal first arg skips fallback; definite error recovers via fallback
    expect(f.check(f.parse("=IFERROR(42;MYSTERY())"), Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    expect(f.check(f.parse("=IFERROR(NA();[price])"), Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    const builtIfError = f.ifError(f.divide(f.ref("price"), f.number(0)), f.number(99));
    expect(builtIfError.ast).toEqual(parseSync("=IFERROR([price]/0;99)"));
    expect(f.check(builtIfError.ast, Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(evaluate(builtIfError.ast).pipe(Effect.provide(logicalValues))),
    ).toEqual(number(99));
    expect(f.check(f.parse("=IFERROR([price];[label])"), Schema.Number).passed).toBe(false);
    expect(f.check(f.parse("=IFERROR([price])"), Schema.Number).diagnostics[0]?.code).toBe("Arity");

    // Lazy CHOOSE: static index narrows to the selected branch and checks bounds
    expect(f.check(f.parse("=CHOOSE(1;[price];MYSTERY())"), Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Number"],
      diagnostics: [],
    });
    expect(f.check(f.parse("=CHOOSE(2;[price];[label])"), Schema.String)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Text"],
      diagnostics: [],
    });
    expect(f.check(f.parse("=CHOOSE(3;[price];[quantity])"), Schema.Number)).toMatchObject({
      passed: false,
      coverage: "complete",
      diagnostics: [
        { code: "ArgumentType", message: "CHOOSE index is out of range", path: "root.args[0]" },
        { code: "ResultType", path: "root" },
      ],
    });
    expect(f.check(f.parse("=CHOOSE(0;[price])"), Schema.Number).passed).toBe(false);
    const builtChoose = f.choose(
      f.ref("quantity"),
      f.ref("price"),
      f.multiply(f.ref("price"), f.number(2)),
    );
    expect(builtChoose.ast).toEqual(parseSync("=CHOOSE([quantity];[price];[price]*2)"));
    expect(f.check(builtChoose.ast, Schema.Number)).toEqual({
      passed: true,
      coverage: "complete",
      types: ["Error", "Number"],
      diagnostics: [],
    });
    expect(
      await Effect.runPromise(evaluate(builtChoose.ast).pipe(Effect.provide(logicalValues))),
    ).toEqual(number(24));
    expect(f.check(f.parse("=CHOOSE([quantity];[price];[label])"), Schema.Number).passed).toBe(
      false,
    );
  });

  it("checks implemented math built-ins and keeps unimplemented ones partial", async () => {
    const grid = typedFormula({ x: Schema.Number, y: Schema.Number, name: Schema.String }, [], {
      cells: { A1: Schema.Number, A2: Schema.Number, B1: Schema.String },
    });
    const cells = await Effect.runPromise(grid.decodeCells({ A1: 2, A2: 5, B1: "tag" }));
    const inputs = await Effect.runPromise(grid.decodeInputs({ x: 3.75, y: 2, name: "item" }));
    const env = memory(new Map([...cells, ...inputs]));

    const mathCases: readonly (readonly [string, number])[] = [
      ["=ROUND([x];1)", 3.8],
      ["=ROUND([x])", 4],
      ["=TRUNC([x];1)", 3.7],
      ["=TRUNC([x])", 3],
      ["=INT([x])", 3],
      ["=MOD(7;[y])", 1],
      ["=POWER([y];3)", 8],
      ["=SQRT(9)", 3],
      ["=EXP(0)", 1],
      ["=LN(1)", 0],
      ["=LOG(100)", 2],
      ["=LOG(8;2)", 3],
      ["=LOG10(1000)", 3],
      ["=SIN(0)", 0],
      ["=COS(0)", 1],
      ["=TAN(0)", 0],
      ["=PRODUCT(A1:A2;[y])", 20],
    ];
    for (const [source, expected] of mathCases) {
      const ast = grid.parse(source);
      expect(grid.check(ast, Schema.Number), source).toEqual({
        passed: true,
        coverage: "complete",
        types: ["Number"],
        diagnostics: [],
      });
      const evaluated = await Effect.runPromise(grid.evaluate(ast).pipe(Effect.provide(env)));
      expect(evaluated, source).toEqual(number(expected));
    }

    expect(grid.round(grid.ref("x"), grid.number(1)).ast).toEqual(parseSync("=ROUND([x];1)"));
    expect(grid.product(grid.range("A1", "A2"), grid.ref("y")).ast).toEqual(
      parseSync("=PRODUCT(A1:A2;[y])"),
    );

    // Invalid types, arity, and mixed range
    expect(grid.check(grid.parse("=ROUND([name];1)"), Schema.Number)).toMatchObject({
      passed: false,
      coverage: "complete",
      diagnostics: [{ code: "ArgumentType", path: "root.args[0]", span: { start: 7, end: 13 } }],
    });
    expect(grid.check(grid.parse("=MOD([x])"), Schema.Number).diagnostics[0]?.code).toBe("Arity");
    expect(grid.check(grid.parse("=PRODUCT(A1:B1)"), Schema.Number).diagnostics[0]?.code).toBe(
      "RangeType",
    );

    // Unimplemented math built-ins must stay partial coverage (and return #NAME? at runtime)
    for (const source of [
      "=BESSELJ([x];1)",
      "=BESSELI([x];1)",
      "=ERF([x])",
      "=GAMMA([x])",
      "=SERIESSUM([x];1;1;1)",
    ]) {
      const checked = grid.check(grid.parse(source), Schema.Number);
      expect(checked.passed, source).toBe(false);
      expect(checked.coverage, source).toBe("partial");
      expect(
        checked.diagnostics.map((d) => d.code),
        source,
      ).toContain("UnknownCoverage");
      const evaluated = await Effect.runPromise(
        grid.evaluate(grid.parse(source)).pipe(Effect.provide(env)),
      );
      expect(evaluated, source).toEqual({ _tag: "Error", code: "#NAME?" });
    }
  });

  it("checks implemented text built-ins and concatenation, keeping unimplemented ones partial", async () => {
    const env = memory(
      new Map<string, Value>([
        ["field:label", text("  Hello World  ")],
        ["field:price", number(12)],
        ["field:quantity", number(3)],
        ["field:discounted", bool(false)],
      ]),
    );

    const textCases: readonly (readonly [
      string,
      typeof Schema.String | typeof Schema.Number | typeof Schema.Boolean,
      Value,
    ])[] = [
      ["=LEN([label])", Schema.Number, number(15)],
      ["=LOWER(TRIM([label]))", Schema.String, text("hello world")],
      ["=UPPER(TRIM([label]))", Schema.String, text("HELLO WORLD")],
      ["=LEFT(TRIM([label]);5)", Schema.String, text("Hello")],
      ["=LEFT(TRIM([label]))", Schema.String, text("H")],
      ["=RIGHT(TRIM([label]);5)", Schema.String, text("World")],
      ["=RIGHT(TRIM([label]))", Schema.String, text("d")],
      ["=MID(TRIM([label]);7;5)", Schema.String, text("World")],
      ['=EXACT(TRIM([label]);"Hello World")', Schema.Boolean, bool(true)],
      ['=FIND("World";TRIM([label]))', Schema.Number, number(7)],
      ['=FIND("l";TRIM([label]);5)', Schema.Number, number(10)],
      ['=SUBSTITUTE(TRIM([label]);"World";"Effect")', Schema.String, text("Hello Effect")],
      ['=SUBSTITUTE("a-a-a";"a";"b";2)', Schema.String, text("a-b-a")],
      ['=REPLACE("abcdef";2;3;"XY")', Schema.String, text("aXYef")],
      ['=VALUE("42.5")', Schema.Number, number(42.5)],
      ['=TRIM([label])&"!"', Schema.String, text("Hello World!")],
    ];
    for (const [source, schema, expected] of textCases) {
      const ast = f.parse(source);
      expect(f.check(ast, schema).passed, source).toBe(true);
      const evaluated = await Effect.runPromise(f.evaluate(ast).pipe(Effect.provide(env)));
      expect(evaluated, source).toEqual(expected);
    }

    const builtConcat = f.concat(f.trim(f.ref("label")), f.text("!"));
    expect(builtConcat.ast).toEqual(parseSync('=TRIM([label])&"!"'));
    expect(f.check(f.parse('=[price]&"!"'), Schema.String)).toMatchObject({
      passed: false,
      coverage: "complete",
      diagnostics: [{ code: "OperandType", path: "root.left", span: { start: 1, end: 8 } }],
    });
    expect(f.check(f.parse("=LEN([price])"), Schema.Number).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );
    expect(f.check(f.parse('=MID([label];"1";2)'), Schema.String).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );
    expect(f.check(f.parse("=MID([label];1)"), Schema.String).diagnostics[0]?.code).toBe("Arity");

    for (const source of ["=BAHTTEXT([label])", '=FINDB("world";[label])']) {
      const checked = f.check(
        f.parse(source),
        source.startsWith("=FINDB") ? Schema.Number : Schema.String,
      );
      expect(checked.passed, source).toBe(false);
      expect(checked.coverage, source).toBe("partial");
      expect(
        checked.diagnostics.map((d) => d.code),
        source,
      ).toContain("UnknownCoverage");
    }
  });

  it("checks info and counting built-ins over scalars and heterogeneous declared ranges", async () => {
    const grid = typedFormula(
      { price: Schema.Number, label: Schema.String, active: Schema.Boolean },
      [],
      {
        cells: {
          A1: Schema.String,
          A2: Schema.String,
          B1: Schema.Number,
          B2: Schema.Number,
          C1: Schema.Boolean,
          C2: Schema.Boolean,
        },
      },
    );
    const env = memory(
      new Map<string, Value>([
        ["field:price", number(10)],
        ["field:label", text("ok")],
        ["field:active", bool(true)],
        ["cell:A1", text("alpha")],
        ["cell:A2", blank],
        ["cell:B1", number(5)],
        ["cell:B2", number(8)],
        ["cell:C1", bool(true)],
        ["cell:C2", bool(false)],
      ]),
    );

    const infoCases: readonly (readonly [string, boolean])[] = [
      ["=ISBLANK(A2)", true],
      ["=ISNUMBER([price])", true],
      ["=ISTEXT([label])", true],
      ["=ISLOGICAL([active])", true],
      ["=ISERROR(NA())", true],
      ["=ISNA(NA())", true],
      ["=ISERR(NA())", false],
      ["=ISERR(1/0)", true],
    ];
    for (const [source, expected] of infoCases) {
      const ast = grid.parse(source);
      expect(grid.check(ast, Schema.Boolean), source).toEqual({
        passed: true,
        coverage: "complete",
        types: ["Boolean"],
        diagnostics: [],
      });
      expect(await Effect.runPromise(grid.evaluate(ast).pipe(Effect.provide(env)))).toEqual(
        bool(expected),
      );
    }

    // Ranges are rejected by scalar info built-ins
    expect(grid.check(grid.parse("=ISNUMBER(B1:B2)"), Schema.Boolean).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );
    expect(grid.check(grid.parse("=ISERROR([missing])"), Schema.Boolean).coverage).toBe("partial");

    // Counting built-ins accept heterogeneous declared ranges
    expect(grid.check(grid.parse("=COUNT(A1:C2;[price])"), Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(
        grid.evaluate(grid.parse("=COUNT(A1:C2;[price])")).pipe(Effect.provide(env)),
      ),
    ).toEqual(number(3));
    expect(grid.check(grid.parse("=COUNTA(A1:C2)"), Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(
        grid.evaluate(grid.parse("=COUNTA(A1:C2)")).pipe(Effect.provide(env)),
      ),
    ).toEqual(number(5));
    expect(grid.check(grid.parse("=COUNTBLANK(A1:C2)"), Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(
        grid.evaluate(grid.parse("=COUNTBLANK(A1:C2)")).pipe(Effect.provide(env)),
      ),
    ).toEqual(number(1));
    expect(grid.check(grid.parse("=COUNTBLANK([label])"), Schema.Number).passed).toBe(true);
    expect(grid.check(grid.parse("=COUNTBLANK(1)"), Schema.Number).diagnostics[0]?.code).toBe(
      "ArgumentType",
    );
    expect(grid.check(grid.parse("=COUNT(A1:C3)"), Schema.Number).coverage).toBe("partial");
  });

  it("checks conditional aggregates and lookup functions over declared cell schemas", async () => {
    const table = typedFormula({ col: Schema.Number, key: Schema.String }, [], {
      cells: {
        A1: Schema.String,
        A2: Schema.String,
        A3: Schema.String,
        B1: Schema.Number,
        B2: Schema.Number,
        B3: Schema.Number,
        C1: Schema.Boolean,
        C2: Schema.Boolean,
        C3: Schema.Boolean,
      },
    });
    const env = memory(
      new Map<string, Value>([
        ["field:col", number(2)],
        ["field:key", text("pear")],
        ["cell:A1", text("apple")],
        ["cell:A2", text("pear")],
        ["cell:A3", text("apple")],
        ["cell:B1", number(10)],
        ["cell:B2", number(25)],
        ["cell:B3", number(30)],
        ["cell:C1", bool(true)],
        ["cell:C2", bool(false)],
        ["cell:C3", bool(true)],
      ]),
    );

    // COUNTIF / SUMIF / AVERAGEIF
    const builtCountIf = table.countIf(table.cellRange("A1", "A3"), table.text("apple"));
    expect(builtCountIf.ast).toEqual(parseSync('=COUNTIF(A1:A3;"apple")'));
    expect(table.check(builtCountIf.ast, Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(table.evaluate(builtCountIf.ast).pipe(Effect.provide(env))),
    ).toEqual(number(2));

    const builtSumIf = table.sumIf(
      table.cellRange("A1", "A3"),
      table.text("apple"),
      table.range("B1", "B3"),
    );
    expect(builtSumIf.ast).toEqual(parseSync('=SUMIF(A1:A3;"apple";B1:B3)'));
    expect(table.check(builtSumIf.ast, Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(table.evaluate(builtSumIf.ast).pipe(Effect.provide(env))),
    ).toEqual(number(40));

    expect(table.check(table.parse('=SUMIF(B1:B3;">15")'), Schema.Number).passed).toBe(true);
    expect(table.check(table.parse('=SUMIF(A1:A3;"apple";B1)'), Schema.Number).passed).toBe(true);
    expect(table.check(table.parse('=AVERAGEIF(A1:A3;"apple";B1:B3)'), Schema.Number).passed).toBe(
      true,
    );
    expect(
      await Effect.runPromise(
        table.evaluate(table.parse('=AVERAGEIF(A1:A3;"apple";B1:B3)')).pipe(Effect.provide(env)),
      ),
    ).toEqual(number(20));

    // Invalid conditional aggregate ranges
    expect(
      table.check(table.parse('=SUMIF(A1:A3;"apple")'), Schema.Number).diagnostics[0]?.code,
    ).toBe("RangeType");
    expect(
      table.check(table.parse('=SUMIF(A1:A3;"apple";C1:C3)'), Schema.Number).diagnostics[0]?.code,
    ).toBe("RangeType");
    expect(table.check(table.parse('=SUMIF(A1:A3;"apple";B2)'), Schema.Number).coverage).toBe(
      "partial",
    );
    expect(
      table.check(table.parse('=COUNTIF([key];"pear")'), Schema.Number).diagnostics[0]?.code,
    ).toBe("ArgumentType");

    // MATCH
    const builtMatch = table.match(table.ref("key"), table.cellRange("A1", "A3"), table.number(0));
    expect(builtMatch.ast).toEqual(parseSync("=MATCH([key];A1:A3;0)"));
    expect(table.check(builtMatch.ast, Schema.Number).passed).toBe(true);
    expect(
      await Effect.runPromise(table.evaluate(builtMatch.ast).pipe(Effect.provide(env))),
    ).toEqual(number(2));
    expect(
      table.check(table.parse('=MATCH("pear";A1:B3;0)'), Schema.Number).diagnostics[0]?.code,
    ).toBe("RangeShape");
    expect(
      table.check(table.parse('=MATCH("pear";A1:A3;2)'), Schema.Number).diagnostics[0]?.code,
    ).toBe("ArgumentType");

    // INDEX (exact cell, dynamic row with known column, dynamic col over mixed row, range slice, out of bounds)
    expect(table.check(table.parse("=INDEX(A1:C3;2;2)"), Schema.Number).passed).toBe(true);
    expect(table.check(table.parse("=INDEX(A1:C3;2;1)"), Schema.String).passed).toBe(true);
    expect(table.check(table.parse("=INDEX(A1:C3;2;3)"), Schema.Boolean).passed).toBe(true);
    expect(table.check(table.parse("=INDEX(A1:C3;MATCH([key];A1:A3;0);2)"), Schema.Number)).toEqual(
      {
        passed: true,
        coverage: "complete",
        types: ["Number"],
        diagnostics: [],
      },
    );
    expect(
      await Effect.runPromise(
        table
          .evaluate(table.parse("=INDEX(A1:C3;MATCH([key];A1:A3;0);2)"))
          .pipe(Effect.provide(env)),
      ),
    ).toEqual(number(25));
    expect(table.check(table.parse("=INDEX(A1:C3;1;[col])"), Schema.Number).passed).toBe(false);
    expect(table.check(table.parse("=INDEX(A1:C3;0;2)"), Schema.Number).passed).toBe(false);
    expect(table.check(table.parse("=INDEX(A1:C3;5;1)"), Schema.String).passed).toBe(false);

    // VLOOKUP & HLOOKUP
    expect(table.check(table.parse("=VLOOKUP([key];A1:C3;2;FALSE)"), Schema.Number).passed).toBe(
      true,
    );
    expect(
      await Effect.runPromise(
        table.evaluate(table.parse("=VLOOKUP([key];A1:C3;2;FALSE)")).pipe(Effect.provide(env)),
      ),
    ).toEqual(number(25));
    expect(table.check(table.parse("=VLOOKUP([key];A1:C3;3;FALSE)"), Schema.Boolean).passed).toBe(
      true,
    );
    expect(table.check(table.parse("=VLOOKUP([key];A1:C3;1;FALSE)"), Schema.Number).passed).toBe(
      false,
    );
    expect(table.check(table.parse("=VLOOKUP([key];A1:C3;4;FALSE)"), Schema.Number).passed).toBe(
      false,
    );

    const horizontal = typedFormula({}, [], {
      cells: { A1: Schema.String, B1: Schema.String, A2: Schema.Number, B2: Schema.Number },
    });
    const hCells = await Effect.runPromise(
      horizontal.decodeCells({ A1: "k1", B1: "k2", A2: 100, B2: 200 }),
    );
    expect(
      horizontal.check(horizontal.parse('=HLOOKUP("k2";A1:B2;2;FALSE)'), Schema.Number).passed,
    ).toBe(true);
    expect(
      await Effect.runPromise(
        horizontal
          .evaluate(horizontal.parse('=HLOOKUP("k2";A1:B2;2;FALSE)'))
          .pipe(Effect.provide(memory(hCells))),
      ),
    ).toEqual(number(200));

    // Unsupported range operations remain partial coverage
    expect(table.check(table.parse("=STDEV(B1:B3)"), Schema.Number).coverage).toBe("partial");
    expect(table.check(table.parse("=(A1:B2)!(B1:C2)"), Schema.Number).coverage).toBe("partial");
  });

  it("enforces expanded strict rules inside typed sessions", async () => {
    const contract = typedFormula(
      { target: Schema.String, total: Schema.Number, lookup: Schema.Number },
      [],
      {
        cells: {
          A1: Schema.String,
          A2: Schema.String,
          B1: Schema.Number,
          B2: Schema.Number,
        },
      },
    );
    const session = await Effect.runPromise(
      contract.createSession().pipe(Effect.provide(memory(new Map()))),
    );
    await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "cell:A1", value: text("alpha") },
        { _tag: "Input", key: "cell:A2", value: text("beta") },
        { _tag: "Input", key: "cell:B1", value: number(15) },
        { _tag: "Input", key: "cell:B2", value: number(25) },
        { _tag: "Input", key: "field:target", value: text("beta") },
        { _tag: "Formula", key: "field:total", formula: "=SUMIF(A1:A2;[target];B1:B2)" },
        {
          _tag: "Formula",
          key: "field:lookup",
          formula: "=IFERROR(INDEX(A1:B2;MATCH([target];A1:A2;0);2);0)",
        },
      ]),
    );
    expect(await Effect.runPromise(session.get("field:total"))).toEqual(number(25));
    expect(await Effect.runPromise(session.get("field:lookup"))).toEqual(number(25));

    await Effect.runPromise(
      session.update([{ _tag: "Input", key: "field:target", value: text("missing") }]),
    );
    expect(await Effect.runPromise(session.get("field:total"))).toEqual(number(0));
    expect(await Effect.runPromise(session.get("field:lookup"))).toEqual(number(0));

    // Reject unimplemented built-in and incompatible INDEX column in typed session
    const unimplemented = await Effect.runPromise(
      session
        .update([{ _tag: "Formula", key: "field:total", formula: "=BESSELJ(B1;0)" }])
        .pipe(Effect.flip),
    );
    expect(unimplemented).toMatchObject({
      _tag: "FormulaCheckFailure",
      diagnostics: [
        { code: "UnknownCoverage", path: "root" },
        { code: "ResultType", path: "root" },
      ],
    });
    const wrongColumn = await Effect.runPromise(
      session
        .update([{ _tag: "Formula", key: "field:lookup", formula: "=INDEX(A1:B2;1;1)" }])
        .pipe(Effect.flip),
    );
    expect(wrongColumn).toMatchObject({
      _tag: "FormulaCheckFailure",
      diagnostics: [{ code: "ResultType", path: "root" }],
    });
    // Previous state remains intact after rejected updates
    expect(await Effect.runPromise(session.get("field:total"))).toEqual(number(0));
    expect(await Effect.runPromise(session.get("field:lookup"))).toEqual(number(0));
  });
});

function typeChecks() {
  f.ref("price");
  f.call(triple, f.ref("price"));
  expectTypeOf(f.and(f.ref("discounted"), f.boolean(true))).toEqualTypeOf<Expression<boolean>>();
  expectTypeOf(f.ifError(f.ref("price"), f.number(0))).toEqualTypeOf<Expression<number>>();
  expectTypeOf(f.ifError(f.ref("price"), f.ref("label"))).toEqualTypeOf<
    Expression<number | string>
  >();
  expectTypeOf(f.choose(f.ref("quantity"), f.ref("price"), f.number(0))).toEqualTypeOf<
    Expression<number>
  >();
  expectTypeOf(f.concat(f.ref("label"), f.text("!"))).toEqualTypeOf<Expression<string>>();
  expectTypeOf(f.len(f.ref("label"))).toEqualTypeOf<Expression<number>>();
  expectTypeOf(f.isNa(f.ref("price"))).toEqualTypeOf<Expression<boolean>>();
  // @ts-expect-error Unknown field
  f.ref("prcie");
  // @ts-expect-error Boolean cannot be multiplied
  f.multiply(f.ref("discounted"), f.ref("quantity"));
  // @ts-expect-error Custom function expects Number
  f.call(triple, f.ref("label"));
  // @ts-expect-error IF condition must be Boolean
  f.if(f.ref("price"), f.number(1), f.number(2));
  // @ts-expect-error Wrong number of function arguments
  f.call(triple, f.number(1), f.number(2));
  // @ts-expect-error AND requires Boolean arguments
  f.and(f.ref("price"));
  // @ts-expect-error Concatenation requires Text operands
  f.concat(f.ref("price"), f.ref("label"));
  // @ts-expect-error Equality requires matching operand types
  f.equal(f.ref("price"), f.ref("label"));
  // @ts-expect-error CHOOSE requires at least one choice expression
  f.choose(f.ref("quantity"));
  // @ts-expect-error LEN requires Text
  f.len(f.ref("price"));
  // @ts-expect-error The implementation must return the declared schema type
  defineFormulaFunction("WRONG", [] as const, Schema.Number, () => Effect.succeed("text"));
  const grid = typedFormula({}, [], {
    cells: { A1: Schema.Number, A2: Schema.Number, B1: Schema.String, B2: Schema.String },
  });
  expectTypeOf(grid.sumIf(grid.range("A1", "A2"), grid.text(">0"))).toEqualTypeOf<
    Expression<number>
  >();
  expectTypeOf(
    grid.sumIf(grid.cellRange("B1", "B2"), grid.text("x"), grid.range("A1", "A2")),
  ).toEqualTypeOf<Expression<number>>();
  expectTypeOf(grid.match(grid.text("x"), grid.cellRange("B1", "B2"))).toEqualTypeOf<
    Expression<number>
  >();
  // @ts-expect-error A text cell cannot be used as a numeric range endpoint
  grid.range("A1", "B1");
  // @ts-expect-error SUM requires at least one expression
  grid.sum();
  // @ts-expect-error Scalar info built-in rejects range expressions
  grid.isNumber(grid.range("A1", "A2"));
  // @ts-expect-error Two-argument SUMIF requires a numeric range
  grid.sumIf(grid.cellRange("B1", "B2"), grid.text("x"));
  // @ts-expect-error COUNTBLANK requires a range expression
  grid.countBlank(grid.number(1));
  const effectful = typedFormula({ amount: Schema.Number }, [scale]);
  // @ts-expect-error Effect requirements cannot be erased into the default registry service
  Layer.succeed(FunctionRegistry, effectful.registry);
}
void typeChecks;
