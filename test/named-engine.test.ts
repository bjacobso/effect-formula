import { Chunk, Effect, Fiber, Option, Schema, Stream } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  bool,
  configureFunctions,
  error,
  number,
  parseSync,
  range,
  text,
} from "../src/index.js";
import {
  createNamedEngine,
  defaultConvertValue,
  evaluateNamed,
  evaluateNamedPlain,
  fromPlainValue,
  normalizeName,
  numericStringConvertValue,
  toPlainValue,
} from "../src/NamedEngine.js";
import {
  PRODUCTION_FORMULA_FIXTURES,
  PRODUCTION_QUIZ_FIXTURE,
} from "./production-formula.fixtures.js";

describe("NamedEngine value conversion", () => {
  it("converts Value variants to PlainValue including nested ranges and errors", () => {
    expect(toPlainValue(blank)).toBeNull();
    expect(toPlainValue(number(42))).toBe(42);
    expect(toPlainValue(text("hello"))).toBe("hello");
    expect(toPlainValue(bool(true))).toBe(true);
    expect(toPlainValue(error("#DIV/0!"))).toEqual({ error: "#DIV/0!" });
    expect(
      toPlainValue(
        range([
          [number(1), text("a")],
          [blank, error("#N/A")],
        ]),
      ),
    ).toEqual([
      [1, "a"],
      [null, { error: "#N/A" }],
    ]);
  });

  it("converts raw JS values with defaultConvertValue and fromPlainValue", () => {
    expect(defaultConvertValue(null)).toEqual(blank);
    expect(defaultConvertValue(undefined)).toEqual(blank);
    expect(defaultConvertValue(true)).toEqual(bool(true));
    expect(defaultConvertValue(3.5)).toEqual(number(3.5));
    expect(defaultConvertValue(Number.NaN)).toEqual(error("#NUM!"));
    expect(defaultConvertValue(Number.POSITIVE_INFINITY)).toEqual(error("#NUM!"));
    expect(defaultConvertValue("123")).toEqual(text("123"));
    expect(defaultConvertValue(["a", "b", "c"])).toEqual(text("a,b,c"));
    expect(defaultConvertValue({ error: "#N/A" })).toEqual(error("#N/A"));
    expect(defaultConvertValue({ nested: true })).toEqual(error("#VALUE!"));

    expect(fromPlainValue("42")).toEqual(text("42"));
    expect(fromPlainValue("42", numericStringConvertValue)).toEqual(number(42));
  });

  it("coerces only canonical safe integer strings in numericStringConvertValue", () => {
    expect(numericStringConvertValue("0")).toEqual(number(0));
    expect(numericStringConvertValue("-42")).toEqual(number(-42));
    expect(numericStringConvertValue("7956297")).toEqual(number(7956297));
    expect(numericStringConvertValue("001234567")).toEqual(text("001234567"));
    expect(numericStringConvertValue("12345678901234567890")).toEqual(text("12345678901234567890"));
    expect(numericStringConvertValue("2026-01-01")).toEqual(text("2026-01-01"));
    expect(numericStringConvertValue(" 42 ")).toEqual(text(" 42 "));
    expect(numericStringConvertValue("3.14")).toEqual(text("3.14"));
    expect(numericStringConvertValue("")).toEqual(text(""));
    expect(numericStringConvertValue(["x", "y"])).toEqual(text("x,y"));
    expect(numericStringConvertValue(null)).toEqual(blank);
  });

  it("normalizes dotted and mixed-case names to canonical name:<UPPERCASE> keys", () => {
    expect(normalizeName("form.q1")).toEqual(Option.some("name:FORM.Q1"));
    expect(normalizeName("Score.Total_2")).toEqual(Option.some("name:SCORE.TOTAL_2"));
    expect(normalizeName("name:form.q1")).toEqual(Option.some("name:FORM.Q1"));
    expect(normalizeName("")).toEqual(Option.none());
    expect(normalizeName("1invalid")).toEqual(Option.none());
    expect(normalizeName("bad-name")).toEqual(Option.none());
  });
});

describe("evaluateNamed and evaluateNamedPlain (one-shot)", () => {
  it("evaluates Excel-dialect formulas by default with case-insensitive dotted names", async () => {
    const value = await Effect.runPromise(
      evaluateNamed('=IF(form.score >= 80, "pass", "fail")', {
        "Form.Score": 85,
        "ignored-meta": "ok",
      }),
    );
    expect(value).toEqual(text("pass"));

    const plain = await Effect.runPromise(
      evaluateNamedPlain("=SUM(form.a, form.b) * 2", { "form.a": 3, "FORM.B": 4 }),
    );
    expect(plain).toBe(14);
  });

  it("supports OpenFormula dialect and pre-parsed ASTs", async () => {
    const ast = parseSync('=IF(form.ok;"yes";"no")', { dialect: "openformula" });
    expect(await Effect.runPromise(evaluateNamedPlain(ast, { "form.ok": true }))).toBe("yes");
    expect(
      await Effect.runPromise(
        evaluateNamedPlain(
          '=IF(form.ok;"yes";"no")',
          { "form.ok": false },
          { dialect: "openformula" },
        ),
      ),
    ).toBe("no");
  });

  it("honors bindMissing modes: declared, all, none, and predicate", async () => {
    const formula = "=IF(form.a = null, 1, 0)";

    // Default "declared" without declaredNames: both missing -> #NAME?
    expect(await Effect.runPromise(evaluateNamedPlain(formula, {}))).toEqual({ error: "#NAME?" });

    // "declared" with form.a declared: form.a -> Blank, bare null -> #NAME?
    expect(
      await Effect.runPromise(
        evaluateNamedPlain(formula, {}, { bindMissing: "declared", declaredNames: ["form.a"] }),
      ),
    ).toEqual({ error: "#NAME?" });

    // "declared" when all referenced names are declared: Blank = Blank -> 1
    expect(
      await Effect.runPromise(
        evaluateNamedPlain(
          "=IF(ISBLANK(form.a), 1, 0)",
          {},
          { bindMissing: "declared", declaredNames: ["form.a"] },
        ),
      ),
    ).toBe(1);

    // "all" (browser mode): binds every missing name including bare null -> Blank = Blank -> 1
    expect(
      await Effect.runPromise(
        evaluateNamedPlain(formula, {}, { bindMissing: "all", compatibility: "hyperformula" }),
      ),
    ).toBe(1);

    // predicate (server mode): binds form.* only; bare null remains #NAME?
    expect(
      await Effect.runPromise(
        evaluateNamedPlain(
          formula,
          {},
          { bindMissing: (name) => name.startsWith("form."), compatibility: "hyperformula" },
        ),
      ),
    ).toEqual({ error: "#NAME?" });

    expect(
      await Effect.runPromise(
        evaluateNamedPlain(
          "=IF(ISBLANK(form.a), 1, 0)",
          {},
          { bindMissing: (name) => name.startsWith("form."), compatibility: "hyperformula" },
        ),
      ),
    ).toBe(1);

    // "none": missing keys are #NAME?, explicitly present undefined keys are bound to Blank
    expect(
      await Effect.runPromise(evaluateNamedPlain("=form.a", {}, { bindMissing: "none" })),
    ).toEqual({ error: "#NAME?" });
    expect(
      await Effect.runPromise(
        evaluateNamedPlain("=ISBLANK(form.a)", { "form.a": undefined }, { bindMissing: "none" }),
      ),
    ).toBe(true);
  });

  it("picks up custom FunctionRegistry when provided via Effect.provide", async () => {
    const custom = configureFunctions({
      register: {
        DOUBLE: (args) =>
          Effect.succeed(args[0]?._tag === "Number" ? number(args[0].value * 2) : error("#VALUE!")),
      },
    });
    const result = await Effect.runPromise(
      evaluateNamedPlain("=DOUBLE(form.x)", { "form.x": 21 }).pipe(Effect.provide(custom)),
    );
    expect(result).toBe(42);
  });

  it("matches production formula fixtures in browser and server modes", async () => {
    const sample = PRODUCTION_FORMULA_FIXTURES.slice(0, 6);
    for (const fixture of sample) {
      for (const testCase of fixture.cases) {
        const browserResult = await Effect.runPromise(
          evaluateNamedPlain(fixture.formula, testCase.data, {
            compatibility: "hyperformula",
            convertValue: numericStringConvertValue,
            bindMissing: "all",
          }),
        );
        expect(browserResult).toEqual(testCase.expected);

        const serverTarget =
          testCase.serverExpected !== undefined ? testCase.serverExpected : testCase.expected;
        const serverResult = await Effect.runPromise(
          evaluateNamedPlain(fixture.formula, testCase.data, {
            compatibility: "hyperformula",
            convertValue: numericStringConvertValue,
            bindMissing: (name) => name.startsWith("form."),
          }),
        );
        expect(serverResult).toEqual(serverTarget);
      }
    }
  });
});

describe("createNamedEngine (stateful incremental)", () => {
  it("evaluates and incrementally updates dotted-name production quiz formulas", async () => {
    const engine = await Effect.runPromise(
      createNamedEngine({
        compatibility: "hyperformula",
        convertValue: numericStringConvertValue,
        bindMissing: (name) => name.startsWith("form."),
      }),
    );

    // Dependents registered alongside dependencies in a single batch
    await Effect.runPromise(
      engine.setFormulas({
        "form.quiz_total": PRODUCTION_QUIZ_FIXTURE.totalFormula,
        ...PRODUCTION_QUIZ_FIXTURE.formulas,
      }),
    );

    // Unanswered quiz starts at 0 because missing form.* fields bind to Blank
    expect(await Effect.runPromise(engine.getPlain("form.quiz_total"))).toBe(0);

    // Run every production quiz fixture case by updating values
    for (const quizCase of PRODUCTION_QUIZ_FIXTURE.cases) {
      await Effect.runPromise(
        engine.setValues({
          "form.radio_q1": quizCase.data["form.radio_q1"],
          "form.multi_select_q2": quizCase.data["form.multi_select_q2"],
          "form.multi_select_q3": quizCase.data["form.multi_select_q3"],
        }),
      );
      expect(await Effect.runPromise(engine.getPlain("form.quiz_total"))).toEqual(
        quizCase.expected,
      );
    }

    // Incremental single-field update propagates to score and total
    const allCorrect = PRODUCTION_QUIZ_FIXTURE.cases.find(
      (example) => example.label === "all correct choices",
    )!;
    await Effect.runPromise(engine.setValues(allCorrect.data));
    expect(await Effect.runPromise(engine.get("FORM.QUIZ_TOTAL"))).toEqual(number(7));

    const rev = await Effect.runPromise(engine.setValue("form.multi_select_q2", ["report_it"]));
    expect(rev.changed.get("name:FORM.FORMULA_Q2_SCORE")).toEqual(number(1));
    expect(rev.changed.get("name:FORM.QUIZ_TOTAL")).toEqual(number(5));
    expect(await Effect.runPromise(engine.getPlain("name:FORM.QUIZ_TOTAL"))).toBe(5);
  });

  it("supports snapshot, snapshotPlain, and remove", async () => {
    const engine = await Effect.runPromise(
      createNamedEngine({
        bindMissing: "declared",
        declaredNames: ["price", "qty"],
      }),
    );

    await Effect.runPromise(engine.setValues({ price: 10, qty: 3 }));
    await Effect.runPromise(engine.setFormula("score.total", "=price * qty"));

    const snap = await Effect.runPromise(engine.snapshot());
    expect(snap.get("name:SCORE.TOTAL")).toEqual(number(30));

    const snapPlain = await Effect.runPromise(engine.snapshotPlain());
    expect(snapPlain.get("name:SCORE.TOTAL")).toBe(30);

    // Removing a declared input falls back to Blank (coerced to 0 in multiplication)
    const afterRemove = await Effect.runPromise(engine.remove("qty"));
    expect(afterRemove.changed.get("name:SCORE.TOTAL")).toEqual(number(0));
    expect(await Effect.runPromise(engine.get("qty"))).toEqual(blank);
    expect(await Effect.runPromise(engine.getPlain("score.total"))).toBe(0);

    // Removing a formula removes it from snapshot
    await Effect.runPromise(engine.remove("score.total"));
    expect((await Effect.runPromise(engine.snapshotPlain())).has("name:SCORE.TOTAL")).toBe(false);
    expect(await Effect.runPromise(engine.getPlain("score.total"))).toEqual({ error: "#NAME?" });
  });

  it("emits reactive revisions on the changes Stream", async () => {
    const revisions = await Effect.runPromise(
      Effect.gen(function* () {
        const engine = yield* createNamedEngine({ bindMissing: "all" });
        const collector = yield* Effect.fork(Stream.runCollect(Stream.take(engine.changes, 3)));
        yield* Effect.sleep("10 millis");
        yield* engine.setFormula("score.total", "=form.a + form.b");
        yield* engine.setValue("form.a", 10);
        yield* engine.setValues({ "form.b": 15 });
        return Chunk.toReadonlyArray(yield* Fiber.join(collector));
      }),
    );

    expect(revisions).toHaveLength(3);
    expect(revisions[0]!.changed.get("name:SCORE.TOTAL")).toEqual(number(0));
    expect(revisions[1]!.changed.get("name:SCORE.TOTAL")).toEqual(number(10));
    expect(revisions[2]!.changed.get("name:SCORE.TOTAL")).toEqual(number(25));
  });

  it("supports recalculateVolatile and custom volatile functions with clock", async () => {
    let currentTime = new Date(Date.UTC(2026, 0, 10, 0, 0, 0));
    let counter = 1;
    const custom = configureFunctions({
      register: {
        TICK: () => Effect.sync(() => number(counter++)),
      },
    });

    const engine = await Effect.runPromise(
      createNamedEngine({
        clock: () => currentTime,
        volatileFunctions: ["TICK"],
      }).pipe(Effect.provide(custom)),
    );

    await Effect.runPromise(
      engine.setFormulas({
        "date.today": "=TODAY()",
        "meta.tick": "=TICK()",
        "meta.doubled": "=meta.tick * 2",
      }),
    );

    const initialToday = await Effect.runPromise(engine.getPlain("date.today"));
    expect(await Effect.runPromise(engine.getPlain("meta.tick"))).toBe(1);
    expect(await Effect.runPromise(engine.getPlain("meta.doubled"))).toBe(2);

    currentTime = new Date(Date.UTC(2026, 0, 11, 0, 0, 0));
    const rev = await Effect.runPromise(engine.recalculateVolatile());
    expect(rev.changed.get("name:META.TICK")).toEqual(number(2));
    expect(rev.changed.get("name:META.DOUBLED")).toEqual(number(4));
    expect(await Effect.runPromise(engine.getPlain("date.today"))).toBe(
      (initialToday as number) + 1,
    );
  });

  it("handles validation, parse errors, throwing converters, input schemas, and cycles cleanly", async () => {
    const engine = await Effect.runPromise(
      createNamedEngine({
        inputSchemas: { "form.age": Schema.Number.pipe(Schema.greaterThanOrEqualTo(0)) },
      }),
    );

    // Invalid defined names fail with EvaluationFailure
    await expect(Effect.runPromise(engine.setValue("1bad", 1))).rejects.toThrow(
      "Invalid defined name",
    );
    await expect(Effect.runPromise(engine.get("bad-name"))).rejects.toThrow("Invalid defined name");

    // Syntax error fails with ParseError
    await expect(Effect.runPromise(engine.setFormula("form.broken", "=IF(1,"))).rejects.toThrow();

    // Input schema rejection
    await expect(Effect.runPromise(engine.setValue("form.age", -5))).rejects.toThrow(
      "Input schema rejected",
    );
    await Effect.runPromise(engine.setValue("form.age", 30));
    expect(await Effect.runPromise(engine.getPlain("form.age"))).toBe(30);

    // Circular formula produces #CYCLE!
    await Effect.runPromise(
      engine.setFormulas({
        "loop.a": "=loop.b + 1",
        "loop.b": "=loop.a + 1",
      }),
    );
    expect(await Effect.runPromise(engine.getPlain("loop.a"))).toEqual({ error: "#CYCLE!" });

    // Throwing custom convertValue surfaces as EvaluationFailure
    const strictConvert = () => {
      throw new Error("Unsupported host value");
    };
    const exit = await Effect.runPromiseExit(
      evaluateNamed("=form.x", { "form.x": Symbol("x") }, { convertValue: strictConvert }),
    );
    expect(exit._tag).toBe("Failure");
  });
});
