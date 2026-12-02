import { Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  analyzeFormulaGraph,
  analyzeFormulaTypes,
  configureFunctions,
  createSession,
  createSpreadsheet,
  defineFormulaFunction,
  emptyFunctions,
  error,
  evaluate,
  form,
  formulaInputSchema,
  formulaInputs,
  memory,
  number,
  parse,
  parseSync,
  ReferenceResolver,
  spreadsheet,
  typedFormula,
  workbook,
} from "../src/index.js";

describe("README examples", () => {
  it("Quickstart: one-shot parse + evaluate with Effect services", async () => {
    const services = Layer.merge(
      memory(
        new Map([
          ["cell:A1", number(10)],
          ["cell:A2", number(20)],
          ["cell:A3", number(12)],
        ]),
      ),
      emptyFunctions,
    );

    const program = Effect.gen(function* () {
      const ast = yield* parse("=SUM(A1:A3)*2");
      return yield* evaluate(ast);
    }).pipe(Effect.provide(services));

    const result = await Effect.runPromise(program);
    expect(result).toEqual(number(84));
  });

  it("Host adapters: multi-sheet workbook with named expressions, 3D spans, and volatile recalculation", async () => {
    let now = Date.UTC(2026, 0, 1);

    const wb = await Effect.runPromise(
      workbook(
        {
          Q1: { A1: number(100) },
          Q2: { A1: number(150) },
          Q3: { A1: number(200) },
          Summary: {
            A1: { formula: "=SUM(['Q1'.A1:'Q3'.A1])" },
            A2: { formula: "=A1*TAX_RATE" },
            A3: { formula: "=TODAY()" },
          },
        },
        { dateEpoch: "1970-01-01", clock: () => new Date(now) },
      ),
    );

    await Effect.runPromise(wb.defineName("TAX_RATE", number(0.1)));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(450));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(45));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(20454));

    now = Date.UTC(2026, 0, 2);
    const tick = await Effect.runPromise(wb.recalculateVolatile());
    expect(tick.changed.get("Summary")?.get("A3")).toEqual(number(20455));
  });

  it("Host adapters: spreadsheet(), form(), and configureFunctions profiles", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await Effect.runPromise(sheet.set({ A1: number(2), B1: { formula: "=A1*3" } }));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(6));

    const builder = await Effect.runPromise(form(["price", "quantity", "total"]));
    await Effect.runPromise(
      builder.set({
        price: number(12),
        quantity: number(3),
        total: { formula: "=[price]*[quantity]" },
      }),
    );
    expect(await Effect.runPromise(builder.get("total"))).toEqual(number(36));

    const profile = configureFunctions({
      register: {
        TRIPLE: ([value]) => Effect.succeed(number(value?._tag === "Number" ? value.value * 3 : 0)),
      },
      signatures: {
        TRIPLE: { parameters: ["Number"], returns: "Number" },
      },
      remove: ["NOW", "TODAY"],
    });

    const customSheet = await Effect.runPromise(createSpreadsheet().pipe(Effect.provide(profile)));
    await Effect.runPromise(
      customSheet.set({
        A1: number(4),
        B1: { formula: "=TRIPLE(A1)" },
        C1: { formula: "=TODAY()" },
      }),
    );
    expect(await Effect.runPromise(customSheet.get("B1"))).toEqual(number(12));
    expect(await Effect.runPromise(customSheet.get("C1"))).toEqual(error("#NAME?"));
  });

  it("Schema-backed typedFormula builder & strict checker with Effect custom functions", async () => {
    const triple = defineFormulaFunction(
      "TRIPLE",
      [Schema.Number] as const,
      Schema.Number,
      ([value]) => Effect.succeed(value * 3),
    );

    const f = typedFormula(
      { price: Schema.Number, quantity: Schema.Number, discounted: Schema.Boolean },
      [triple],
    );

    const product = f.multiply(f.ref("price"), f.ref("quantity"));
    const built = f.if(f.ref("discounted"), f.call(triple, product), product);

    const entered = f.parse("=IF([discounted];TRIPLE([price]*[quantity]);[price]*[quantity])");
    const checked = f.check(entered, Schema.Number);
    expect(checked.passed).toBe(true);

    const inputs = await Effect.runPromise(
      f.decodeInputs({ price: 12, quantity: 3, discounted: true }),
    );
    const value = await Effect.runPromise(
      f.evaluate(built.ast).pipe(Effect.provide(memory(inputs))),
    );
    expect(value).toEqual(number(108));
  });

  it('Async session cancellation: "supersede" interrupts stale in-flight updates', async () => {
    const started = await Effect.runPromise(Deferred.make<void>());
    const gate = await Effect.runPromise(Deferred.make<void>());

    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) =>
        key === "cell:Z1"
          ? Deferred.succeed(started, undefined).pipe(
              Effect.flatMap(() => Deferred.await(gate)),
              Effect.as(number(1)),
            )
          : Effect.succeed(number(42)),
    });

    const session = await Effect.runPromise(
      createSession({ cancellation: "supersede" }).pipe(
        Effect.provide(Layer.merge(resolver, emptyFunctions)),
      ),
    );

    const stale = Effect.runFork(
      session.update([{ _tag: "Formula", key: "cell:A1", formula: "=Z1+1" }]),
    );
    await Effect.runPromise(Deferred.await(started));

    const latest = await Effect.runPromise(
      session.update([{ _tag: "Formula", key: "cell:A1", formula: "=B1+1" }]),
    );
    const staleExit = await Effect.runPromise(Fiber.await(stale));

    expect(Exit.hasInterrupts(staleExit)).toBe(true);
    expect(latest.changed.get("cell:A1")).toEqual(number(43));
    expect(await Effect.runPromise(session.get("cell:A1"))).toEqual(number(43));
  });

  it("Static analysis: formulaInputs, formulaInputSchema, analyzeFormulaTypes, and analyzeFormulaGraph", async () => {
    const ast = await Effect.runPromise(parse("=[price]*[quantity]", { captureSpans: true }));
    const inputs = await Effect.runPromise(formulaInputs(ast));
    expect(inputs).toEqual(["field:price", "field:quantity"]);

    const inputSchema = await Effect.runPromise(
      formulaInputSchema(ast, {
        "field:price": Schema.Number,
        "field:quantity": Schema.Number,
      }),
    );
    const decoded = await Effect.runPromise(
      Schema.decodeUnknownEffect(inputSchema)({ "field:price": 12, "field:quantity": 3 }),
    );
    expect(decoded).toEqual({ "field:price": 12, "field:quantity": 3 });

    const typed = await Effect.runPromise(
      analyzeFormulaTypes(ast, { "field:price": "Number", "field:quantity": "Number" }),
    );
    expect(typed.types).toEqual(["Number"]);
    expect(typed.diagnostics).toEqual([]);

    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:subtotal", parseSync("=[price]*[quantity]", { captureSpans: true })],
          ["field:total", parseSync("=[subtotal]+[tax]", { captureSpans: true })],
        ]),
        { "field:price": "Number", "field:quantity": "Number", "field:tax": "Number" },
      ),
    );
    expect(graph.formulas.get("field:total")?.types).toEqual(["Number"]);
    expect(graph.cycles).toEqual([]);
  });
});
