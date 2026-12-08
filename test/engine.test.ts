import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  createSession,
  emptyFunctions,
  error,
  evaluate,
  FunctionRegistry,
  memory,
  number,
  parse,
  parseSync,
  ReferenceResolver,
  range,
  text,
  type Value,
} from "../src/index.js";

const layer = (values: ReadonlyMap<string, Value> = new Map()) =>
  Layer.merge(memory(values), emptyFunctions);
const run = (formula: string, values: ReadonlyMap<string, Value> = new Map()) =>
  Effect.runPromise(
    Effect.flatMap(parse(formula), (ast) => evaluate(ast)).pipe(Effect.provide(layer(values))),
  );

describe("one-shot evaluation", () => {
  it("parses precedence, exponentiation, strings, and explicit dialects", async () => {
    expect(await run("=2+3*4")).toEqual(number(14));
    expect(await run("=-2^2")).toEqual(number(4));
    expect(await run("=2^3^2")).toEqual(number(64));
    expect(parseSync("=-2^2", { dialect: "excel" })).toMatchObject({ _tag: "Unary" });
    expect(await run('="a""b"&"c"')).toEqual(text('a"bc'));
    expect(await run("=SUM(1;2;3)")).toEqual(number(6));
    expect(parseSync("=SUM(1,2,3)", { dialect: "excel" })).toMatchObject({
      _tag: "Call",
      name: "SUM",
    });
    expect(() => parseSync("=SUM(1,2,3)")).toThrow();
  });
  it("meets the OpenFormula basic string and nesting limits", async () => {
    const longText = "a".repeat(32767);
    expect(await run(`="${longText}"`)).toEqual(text(longText));
    expect(await run(`=${"ABS(".repeat(7)}-1${")".repeat(7)}`)).toEqual(number(1));
  });
  it("evaluates ranges and field references through one core", async () => {
    const values = new Map<string, Value>([
      ["cell:A1", number(2)],
      ["cell:A2", number(3)],
      ["cell:B1", number(5)],
      ["cell:B2", number(7)],
      ["field:quantity", number(4)],
      ["field:price", number(8)],
    ]);
    expect(await run("=SUM(A1:B2)", values)).toEqual(number(17));
    expect(await run("=IF([quantity]>0;[price]*[quantity];0)", values)).toEqual(number(32));
  });
  it("keeps formula errors as values and skips unselected IF branches", async () => {
    expect(await run("=1/0")).toEqual(error("#DIV/0!"));
    expect(await run("=IF(TRUE;42;1/0)")).toEqual(number(42));
    expect(await run("=IFERROR(1/0;9)")).toEqual(number(9));
    expect(await run("=MISSING(1)")).toEqual(error("#NAME?"));
  });
  it("supports Effect custom functions", async () => {
    const functions = Layer.succeed(FunctionRegistry, {
      functions: new Map([
        [
          "DOUBLE",
          (args: readonly Value[]) =>
            Effect.succeed(number((args[0] as { value: number }).value * 2)),
        ],
      ]),
    });
    const ast = parseSync("=DOUBLE(21)");
    expect(
      await Effect.runPromise(
        evaluate(ast).pipe(Effect.provide(Layer.merge(memory(new Map()), functions))),
      ),
    ).toEqual(number(42));
  });
  it("accepts a range returned by a registered function as a lookup source", async () => {
    const functions = Layer.succeed(FunctionRegistry, {
      functions: new Map([["VALUES", () => Effect.succeed(range([[number(1)], [number(2)]]))]]),
    });
    expect(
      await Effect.runPromise(
        evaluate(parseSync("=MATCH(2;VALUES();0)")).pipe(
          Effect.provide(Layer.merge(memory(new Map()), functions)),
        ),
      ),
    ).toEqual(number(2));
  });
  it("resolves simple named expressions and reference intersection", async () => {
    expect(await run("=TAX*2", new Map([["name:TAX", number(3)]]))).toEqual(number(6));
    expect(await run("=$$TAX*2", new Map([["name:TAX", number(3)]]))).toEqual(number(6));
    expect(await run("=MISSING_NAME")).toEqual(error("#NAME?"));
    expect(
      await run(
        "=SUM([.A1:.B2]![.B1:.C2])",
        new Map([
          ["cell:B1", number(10)],
          ["cell:B2", number(20)],
        ]),
      ),
    ).toEqual(number(30));
    expect(await run("=[.A1]![.B1]")).toEqual(error("#NULL!"));
  });
});

describe("SEARCH", () => {
  it("finds text without regard to case and counts characters from one", async () => {
    expect(await run('=SEARCH("b";"ABCb")')).toEqual(number(2));
    expect(await run('=SEARCH("B";"abcb";3)')).toEqual(number(4));
    expect(await run('=SEARCH("";"abc";2)')).toEqual(number(2));
    expect(await run('=SEARCH("c";"😀abc")')).toEqual(number(4));
    expect(await run('=SEARCH("x";"abc")')).toEqual(error("#VALUE!"));
    expect(await run('=SEARCH("a";"abc";0)')).toEqual(error("#VALUE!"));
    expect(await run('=SEARCH("a";"abc";5)')).toEqual(error("#VALUE!"));
  });
  it("supports ? and * wildcards and ~ escapes", async () => {
    expect(await run('=SEARCH("b?d";"abcd")')).toEqual(number(2));
    expect(await run('=SEARCH("b*e";"abcde")')).toEqual(number(2));
    expect(await run('=SEARCH("~?";"ab?c")')).toEqual(number(3));
    expect(await run('=SEARCH("~*";"a*b")')).toEqual(number(2));
    expect(await run('=SEARCH("~~";"a~b")')).toEqual(number(2));
    expect(await run('=SEARCH("b~";"ab~")')).toEqual(number(2));
    expect(await run('=SEARCH("(.)";"x(.)")')).toEqual(number(2));
    expect(await run('=SEARCH("a-b";"xA-B")')).toEqual(number(2));
    expect(await run('=FIND("?";"abc")')).toEqual(error("#VALUE!"));
  });
});

describe("HyperFormula compatibility", () => {
  const compare = (formula: string, mode?: "hyperformula") =>
    Effect.runPromise(
      evaluate(parseSync(formula), mode ? { compatibility: mode } : {}).pipe(
        Effect.provide(
          layer(
            new Map([
              ["field:missing", blank],
              ["field:other", blank],
            ]),
          ),
        ),
      ),
    );
  it("compares Blank as the other operand's empty value", async () => {
    for (const [formula, expected] of [
      ['=[missing]=""', true],
      ['=[missing]<>""', false],
      ['=""=[missing]', true],
      ["=[missing]=0", true],
      ["=[missing]=FALSE()", true],
      ["=[missing]=[other]", true],
      ['=[missing]<"a"', true],
      ["=[missing]<1", true],
      ["=[missing]=1", false],
    ] as const) {
      expect(await compare(formula, "hyperformula"), formula).toEqual(bool(expected));
    }
    // ODF 1.4 §6.4.7-6.4.9 also coerces Blank to 0 / "" / FALSE in default OpenFormula mode
    expect(await compare('=[missing]=""')).toEqual(bool(true));
    expect(await compare("=[missing]=0")).toEqual(bool(true));
  });
  it("converts named values in numeric aggregates but keeps reference rules for cells", async () => {
    const values = new Map<string, Value>([
      ["name:LABEL", text("not a number")],
      ["name:AMOUNT", text("12")],
      ["cell:A1", text("not a number")],
      ["cell:A2", number(3)],
    ]);
    const sum = (formula: string, compatibility?: "hyperformula") =>
      Effect.runPromise(
        evaluate(parseSync(formula), compatibility ? { compatibility } : {}).pipe(
          Effect.provide(layer(values)),
        ),
      );
    expect(await sum("=SUM(LABEL;1)", "hyperformula")).toEqual(error("#VALUE!"));
    expect(await sum("=SUM(AMOUNT;1)", "hyperformula")).toEqual(number(13));
    expect(await sum("=SUM(A1:A2;AMOUNT)", "hyperformula")).toEqual(number(15));
    expect(await sum("=SUM(A1;A2)", "hyperformula")).toEqual(number(3));
    expect(await sum("=SUM(LABEL;1)")).toEqual(number(1));
  });
  it("coerces empty string to 0 in SUM/PRODUCT and FALSE in NOT", async () => {
    const values = new Map<string, Value>([
      ["name:EMPTY", text("")],
      ["name:LABEL", text("not a number")],
    ]);
    const run = (formula: string, compatibility?: "hyperformula") =>
      Effect.runPromise(
        evaluate(parseSync(formula), compatibility ? { compatibility } : {}).pipe(
          Effect.provide(layer(values)),
        ),
      );
    // HyperFormula mode: "" coerces to 0 / FALSE
    expect(await run("=SUM(EMPTY)", "hyperformula")).toEqual(number(0));
    expect(await run("=SUM(EMPTY;5)", "hyperformula")).toEqual(number(5));
    expect(await run('=SUM("";5)', "hyperformula")).toEqual(number(5));
    expect(await run("=PRODUCT(EMPTY)", "hyperformula")).toEqual(number(0));
    expect(await run("=PRODUCT(EMPTY;2000)", "hyperformula")).toEqual(number(0));
    expect(await run('=PRODUCT("";2000)', "hyperformula")).toEqual(number(0));
    expect(await run("=NOT(EMPTY)", "hyperformula")).toEqual(bool(true));
    expect(await run('=NOT("")', "hyperformula")).toEqual(bool(true));
    expect(await run("=EMPTY+5", "hyperformula")).toEqual(number(5));
    expect(await run("=IF(EMPTY;1;2)", "hyperformula")).toEqual(number(2));
    // Empty string remains Text (not Blank) for ISBLANK / COUNTA
    expect(await run("=ISBLANK(EMPTY)", "hyperformula")).toEqual(bool(false));
    expect(await run("=COUNTA(EMPTY)", "hyperformula")).toEqual(number(1));
    // Non-empty non-numeric text still gives #VALUE!
    expect(await run("=PRODUCT(LABEL;2000)", "hyperformula")).toEqual(error("#VALUE!"));
    expect(await run("=NOT(LABEL)", "hyperformula")).toEqual(error("#VALUE!"));
    // Default OpenFormula mode stays strict on direct empty-string coercion
    expect(await run('=SUM("";5)')).toEqual(error("#VALUE!"));
    expect(await run('=PRODUCT("";2000)')).toEqual(error("#VALUE!"));
    expect(await run("=NOT(EMPTY)")).toEqual(error("#VALUE!"));
    expect(await run('=NOT("")')).toEqual(error("#VALUE!"));
  });
});

describe("session", () => {
  it("recalculates transitive dependents and reports only changed values", async () => {
    const session = await Effect.runPromise(createSession().pipe(Effect.provide(layer())));
    const first = await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "cell:A1", value: number(2) },
        { _tag: "Formula", key: "cell:B1", formula: "=A1*2" },
        { _tag: "Formula", key: "cell:C1", formula: "=B1+1" },
      ]),
    );
    expect(first.changed.get("cell:C1")).toEqual(number(5));
    const second = await Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:A1", value: number(4) }]),
    );
    expect(second.changed.get("cell:B1")).toEqual(number(8));
    expect(second.changed.get("cell:C1")).toEqual(number(9));
    expect(await Effect.runPromise(session.get("cell:C1"))).toEqual(number(9));
  });
  it("tracks every cell in a range", async () => {
    const session = await Effect.runPromise(createSession().pipe(Effect.provide(layer())));
    await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "cell:A1", value: number(1) },
        { _tag: "Input", key: "cell:A2", value: number(2) },
        { _tag: "Input", key: "cell:A3", value: number(3) },
        { _tag: "Formula", key: "cell:B1", formula: "=SUM(A1:A3)" },
      ]),
    );
    const result = await Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:A2", value: number(8) }]),
    );
    expect(result.changed.get("cell:B1")).toEqual(number(12));
  });
  it("recalculates formulas that depend on a named expression", async () => {
    const session = await Effect.runPromise(createSession().pipe(Effect.provide(layer())));
    await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "name:TAX", value: number(3) },
        { _tag: "Formula", key: "cell:A1", formula: "=TAX*2" },
      ]),
    );
    const revision = await Effect.runPromise(
      session.update([{ _tag: "Input", key: "name:TAX", value: number(4) }]),
    );
    expect(revision.changed.get("cell:A1")).toEqual(number(8));
  });
  it("detects cycles and preserves state after a parse failure", async () => {
    const session = await Effect.runPromise(createSession().pipe(Effect.provide(layer())));
    await Effect.runPromise(session.update([{ _tag: "Input", key: "cell:A1", value: number(3) }]));
    await expect(
      Effect.runPromise(
        session.update([
          { _tag: "Input", key: "cell:B1", value: number(9) },
          { _tag: "Formula", key: "cell:A1", formula: "=SUM(" },
        ]),
      ),
    ).rejects.toThrow("Expected expression");
    expect(await Effect.runPromise(session.get("cell:A1"))).toEqual(number(3));
    expect(await Effect.runPromise(session.snapshot())).toEqual(new Map());
    const result = await Effect.runPromise(
      session.update([
        { _tag: "Formula", key: "cell:A1", formula: "=B1+1" },
        { _tag: "Formula", key: "cell:B1", formula: "=A1+1" },
      ]),
    );
    expect(result.revision).toBe(2);
    expect(result.changed.get("cell:A1")).toEqual(error("#CYCLE!"));
    expect(result.changed.get("cell:B1")).toEqual(error("#CYCLE!"));
  });
  it("serializes updates across an asynchronous resolver", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) =>
        Effect.promise(async () => {
          if (key === "cell:Z1") {
            await gate;
            return number(1);
          }
          return error("#REF!");
        }),
    });
    const session = await Effect.runPromise(
      createSession().pipe(Effect.provide(Layer.merge(resolver, emptyFunctions))),
    );
    const first = Effect.runPromise(
      session.update([{ _tag: "Formula", key: "cell:B1", formula: "=Z1+1" }]),
    );
    const second = Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:B1", value: number(7) }]),
    );
    release?.();
    await Promise.all([first, second]);
    expect(await Effect.runPromise(session.get("cell:B1"))).toEqual(number(7));
  });
  it("validates host values and reads state after a queued update", async () => {
    const session = await Effect.runPromise(createSession().pipe(Effect.provide(layer())));
    await expect(
      Effect.runPromise(
        session.update([
          { _tag: "Input", key: "cell:A1", value: { _tag: "Number", value: Number.NaN } as Value },
        ]),
      ),
    ).rejects.toThrow("Invalid value");
    const updating = Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:A1", value: number(5) }]),
    );
    const reading = Effect.runPromise(session.get("cell:A1"));
    await updating;
    expect(await reading).toEqual(number(5));
  });
});
