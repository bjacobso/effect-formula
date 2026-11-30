import { Chunk, Deferred, Effect, Exit, Fiber, Layer, Ref, Stream, Tracer } from "effect";
import { describe, expect, it } from "vitest";
import { formatFormula } from "../src/Formatter.js";
import {
  createSession,
  createSessionWithRegistry,
  emptyFunctions,
  error,
  type FunctionRegistryService,
  form,
  memory,
  number,
  parseSync,
  ReferenceResolver,
  spreadsheet,
  workbook,
} from "../src/index.js";

interface RecordedSpan {
  readonly name: string;
  readonly attributes: Map<string, unknown>;
  ended: boolean;
}

function makeRecordingTracer(): {
  readonly spans: RecordedSpan[];
  readonly tracer: Tracer.Tracer;
} {
  const spans: RecordedSpan[] = [];
  const tracer = Tracer.make({
    span(name, parent, context, links, startTime, kind, options) {
      const record: RecordedSpan = {
        name,
        attributes: new Map(Object.entries(options?.attributes ?? {})),
        ended: false,
      };
      spans.push(record);
      return {
        _tag: "Span",
        name,
        spanId: `span-${spans.length}`,
        traceId: "trace-test",
        parent,
        context,
        links,
        status: { _tag: "Started", startTime },
        attributes: record.attributes,
        sampled: true,
        kind,
        end() {
          record.ended = true;
        },
        attribute(key, value) {
          record.attributes.set(key, value);
        },
        event() {},
        addLinks() {},
      };
    },
    context(f) {
      return f();
    },
  });
  return { spans, tracer };
}

describe("Effect-native superpowers", () => {
  describe("reactive Stream of recalculation updates", () => {
    it("emits committed revisions to single and multiple subscribers on createSession", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const session = yield* createSession().pipe(
            Effect.provide(Layer.merge(memory(new Map()), emptyFunctions)),
          );
          const changes = session.changes!;

          const sub1 = yield* Effect.fork(changes.pipe(Stream.take(2), Stream.runCollect));
          const sub2 = yield* Effect.fork(changes.pipe(Stream.take(2), Stream.runCollect));
          // Let both subscribers attach to the underlying PubSub
          yield* Effect.sleep("15 millis");

          yield* session.update([
            { _tag: "Input", key: "cell:A1", value: number(10) },
            { _tag: "Formula", key: "cell:B1", formula: "=A1*2" },
          ]);
          yield* session.update([{ _tag: "Input", key: "cell:A1", value: number(15) }]);

          const events1 = Chunk.toReadonlyArray(yield* Fiber.join(sub1));
          const events2 = Chunk.toReadonlyArray(yield* Fiber.join(sub2));
          return { events1, events2 };
        }),
      );

      expect(result.events1).toHaveLength(2);
      expect(result.events2).toHaveLength(2);
      expect(result.events1[0]!.revision).toBe(1);
      expect(result.events1[0]!.changed.get("cell:A1")).toEqual(number(10));
      expect(result.events1[0]!.changed.get("cell:B1")).toEqual(number(20));
      expect(result.events1[1]!.revision).toBe(2);
      expect(result.events1[1]!.changed.get("cell:A1")).toEqual(number(15));
      expect(result.events1[1]!.changed.get("cell:B1")).toEqual(number(30));
      expect(result.events2.map((e) => e.revision)).toEqual([1, 2]);
      expect(result.events2[1]!.changed.get("cell:B1")).toEqual(number(30));
    });

    it("emits on recalculateVolatile only when volatile values change", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const tick = yield* Ref.make(1);
          const registry: FunctionRegistryService = {
            functions: new Map([["TICK", () => Effect.map(Ref.get(tick), (n) => number(n))]]),
          };
          const session = yield* createSessionWithRegistry(registry, {
            volatileFunctions: ["TICK"],
          }).pipe(Effect.provide(memory(new Map())));

          const sub = yield* Effect.fork(session.changes!.pipe(Stream.take(2), Stream.runCollect));
          yield* Effect.sleep("15 millis");

          // Revision 1: initial formula
          yield* session.update([{ _tag: "Formula", key: "cell:A1", formula: "=TICK()*10" }]);
          // No change -> should NOT emit a revision
          const unchanged = yield* session.recalculateVolatile();
          expect(unchanged.revision).toBe(1);
          expect(unchanged.changed.size).toBe(0);

          // Bump tick -> Revision 2 SHOULD emit
          yield* Ref.set(tick, 2);
          const updated = yield* session.recalculateVolatile();
          expect(updated.revision).toBe(2);

          return Chunk.toReadonlyArray(yield* Fiber.join(sub));
        }),
      );

      expect(result.map((r) => r.revision)).toEqual([1, 2]);
      expect(result[0]!.changed.get("cell:A1")).toEqual(number(10));
      expect(result[1]!.changed.get("cell:A1")).toEqual(number(20));
    });

    it("only emits committed revisions under cancellation: supersede", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();

          const resolver = Layer.succeed(ReferenceResolver, {
            get: (key: string) =>
              Effect.gen(function* () {
                if (key === "cell:Z1") {
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(gate);
                  return number(999);
                }
                return error("#REF!");
              }),
          });

          const session = yield* createSession({ cancellation: "supersede" }).pipe(
            Effect.provide(Layer.merge(resolver, emptyFunctions)),
          );

          const sub = yield* Effect.fork(session.changes!.pipe(Stream.take(1), Stream.runCollect));
          yield* Effect.sleep("15 millis");

          // First update stalls on cell:Z1
          const slowFiber = yield* Effect.fork(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=Z1+1" }]),
          );
          yield* Deferred.await(started);

          // Second update supersedes the first and commits immediately
          const fast = yield* session.update([
            { _tag: "Input", key: "cell:A1", value: number(42) },
          ]);
          yield* Deferred.succeed(gate, undefined);
          const slowExit = yield* Fiber.await(slowFiber);
          const events = Chunk.toReadonlyArray(yield* Fiber.join(sub));
          return { fast, slowExit, events };
        }),
      );

      expect(Exit.isInterrupted(result.slowExit)).toBe(true);
      expect(result.fast.revision).toBe(1);
      expect(result.events).toHaveLength(1);
      expect(result.events[0]!.revision).toBe(1);
      expect(result.events[0]!.changed.get("cell:A1")).toEqual(number(42));
    });

    it("exposes reactive changes Stream on spreadsheet(), form(), and workbook()", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          // SpreadsheetHost
          const sheet = yield* spreadsheet();
          const sheetSub = yield* Effect.fork(
            sheet.changes.pipe(Stream.take(2), Stream.runCollect),
          );
          yield* Effect.sleep("15 millis");
          yield* sheet.set({ A1: number(3), B1: { formula: "=A1+4" } });
          yield* sheet.defineName("RATE", number(2));
          const sheetEvents = Chunk.toReadonlyArray(yield* Fiber.join(sheetSub));

          // FormulaHost (form)
          const f = yield* form(["price", "total"]);
          const formSub = yield* Effect.fork(f.changes.pipe(Stream.take(1), Stream.runCollect));
          yield* Effect.sleep("15 millis");
          yield* f.set({ price: number(50), total: { formula: "=[price]*2" } });
          const formEvents = Chunk.toReadonlyArray(yield* Fiber.join(formSub));

          // WorkbookHost
          const wb = yield* workbook(["Q1", "Summary"]);
          const wbSub = yield* Effect.fork(wb.changes.pipe(Stream.take(2), Stream.runCollect));
          yield* Effect.sleep("15 millis");
          yield* wb.setMany({
            Q1: { A1: number(100) },
            Summary: { A1: { formula: "=[Q1.A1]*2" } },
          });
          yield* wb.set("Q1", "A1", number(250));
          const wbEvents = Chunk.toReadonlyArray(yield* Fiber.join(wbSub));

          return { sheetEvents, formEvents, wbEvents };
        }),
      );

      expect(result.sheetEvents[0]!.revision).toBe(1);
      expect(result.sheetEvents[0]!.changed.get("B1")).toEqual(number(7));
      expect(result.sheetEvents[1]!.revision).toBe(2);
      expect(result.sheetEvents[1]!.changed.get("name:RATE")).toEqual(number(2));

      expect(result.formEvents[0]!.revision).toBe(1);
      expect(result.formEvents[0]!.changed.get("total")).toEqual(number(100));

      expect(result.wbEvents).toHaveLength(2);
      expect(result.wbEvents[0]!.changed.get("Summary")?.get("A1")).toEqual(number(200));
      expect(result.wbEvents[1]!.revision).toBe(2);
      expect(result.wbEvents[1]!.changed.get("Q1")?.get("A1")).toEqual(number(250));
      expect(result.wbEvents[1]!.changed.get("Summary")?.get("A1")).toEqual(number(500));
    });
  });

  describe("Effect tracing spans", () => {
    it("emits spans with attributes for session.update and session.recalculateVolatile", async () => {
      const { spans, tracer } = makeRecordingTracer();

      await Effect.runPromise(
        Effect.gen(function* () {
          const counter = yield* Ref.make(1);
          const registry: FunctionRegistryService = {
            functions: new Map([
              [
                "COUNTER",
                () =>
                  Effect.map(
                    Ref.getAndUpdate(counter, (n) => n + 1),
                    number,
                  ),
              ],
            ]),
          };
          const session = yield* createSessionWithRegistry(registry, {
            cancellation: "supersede",
            volatileFunctions: ["COUNTER"],
          }).pipe(Effect.provide(memory(new Map())));

          yield* session.update([
            { _tag: "Input", key: "cell:A1", value: number(5) },
            { _tag: "Formula", key: "cell:B1", formula: "=A1+COUNTER()" },
          ]);
          yield* session.recalculateVolatile();
        }).pipe(Effect.withTracer(tracer)),
      );

      const updateSpan = spans.find((s) => s.name === "effect-formula.session.update");
      const volatileSpan = spans.find(
        (s) => s.name === "effect-formula.session.recalculateVolatile",
      );

      expect(updateSpan).toBeDefined();
      expect(updateSpan!.ended).toBe(true);
      expect(updateSpan!.attributes.get("cancellationPolicy")).toBe("supersede");
      expect(updateSpan!.attributes.get("updateCount")).toBe(2);
      expect(updateSpan!.attributes.get("revision")).toBe(1);
      expect(updateSpan!.attributes.get("changedCount")).toBe(2);

      expect(volatileSpan).toBeDefined();
      expect(volatileSpan!.ended).toBe(true);
      expect(volatileSpan!.attributes.get("cancellationPolicy")).toBe("supersede");
      expect(volatileSpan!.attributes.get("revision")).toBe(2);
      expect(volatileSpan!.attributes.get("changedCount")).toBe(1);
    });
  });

  describe("formatFormula AST pretty-printer and dialect translator", () => {
    const roundTrip = (formula: string, dialect: "openformula" | "excel") => {
      const ast = parseSync(formula, { dialect });
      const formatted = formatFormula(ast, { dialect });
      const reparsed = parseSync(formatted, { dialect });
      expect(reparsed).toEqual(ast);
      return formatted;
    };

    it("preserves arithmetic precedence with minimal parentheses", () => {
      expect(roundTrip("=1+2*3", "openformula")).toBe("=1+2*3");
      expect(roundTrip("=(1+2)*3", "openformula")).toBe("=(1+2)*3");
      expect(roundTrip("=((1)+(2*3))", "openformula")).toBe("=1+2*3");
      expect(roundTrip("=1-2-3", "openformula")).toBe("=1-2-3");
      expect(roundTrip("=1-(2-3)", "openformula")).toBe("=1-(2-3)");
      expect(roundTrip("=1+(2+3)", "openformula")).toBe("=1+(2+3)");
      expect(roundTrip("=2*3/4", "openformula")).toBe("=2*3/4");
      expect(roundTrip("=2/(3*4)", "openformula")).toBe("=2/(3*4)");
      expect(roundTrip("=1+2=3", "openformula")).toBe("=1+2=3");
      expect(roundTrip("=(1=2)=(3=4)", "openformula")).toBe("=1=2=(3=4)");
      expect(roundTrip('="a"&"b"="ab"', "openformula")).toBe('="a"&"b"="ab"');
      expect(roundTrip('=1+2&"x"', "openformula")).toBe('=1+2&"x"');
      expect(roundTrip("=(1&2)+3", "openformula")).toBe("=(1&2)+3");
    });

    it("handles unary, postfix %, and power associativity in OpenFormula vs Excel", () => {
      // OpenFormula: prefix +/- (8) > postfix % (7) > ^ (6, left-assoc)
      expect(roundTrip("=-2^3", "openformula")).toBe("=-2^3");
      expect(roundTrip("=-(2^3)", "openformula")).toBe("=-(2^3)");
      expect(roundTrip("=2^3^2", "openformula")).toBe("=2^3^2");
      expect(roundTrip("=2^(3^2)", "openformula")).toBe("=2^(3^2)");
      expect(roundTrip("=-5%", "openformula")).toBe("=-5%");
      expect(roundTrip("=-(5%)", "openformula")).toBe("=-(5%)");
      expect(roundTrip("=(1+2)%", "openformula")).toBe("=(1+2)%");
      expect(roundTrip("=5%%", "openformula")).toBe("=5%%");
      expect(roundTrip("=--5", "openformula")).toBe("=--5");

      // Excel: postfix % (7) > ^ (6, right-assoc) > prefix +/- (5)
      expect(roundTrip("=-2^3", "excel")).toBe("=-2^3");
      expect(roundTrip("=(-2)^3", "excel")).toBe("=(-2)^3");
      expect(roundTrip("=2^3^2", "excel")).toBe("=2^3^2");
      expect(roundTrip("=(2^3)^2", "excel")).toBe("=(2^3)^2");
      expect(roundTrip("=-5%", "excel")).toBe("=-5%");
      expect(roundTrip("=(-5)%", "excel")).toBe("=(-5)%");

      // Cross-dialect AST equivalence for -2^3:
      // In OpenFormula, -2^3 means (-2)^3; formatted as Excel, it MUST become =(-2)^3!
      const odfNegPow = parseSync("=-2^3", { dialect: "openformula" });
      const excelNegPow = formatFormula(odfNegPow, { dialect: "excel" });
      expect(excelNegPow).toBe("=(-2)^3");
      expect(parseSync(excelNegPow, { dialect: "excel" })).toEqual(odfNegPow);

      // In Excel, -2^3 means -(2^3); formatted as OpenFormula, it MUST become =-(2^3)!
      const excelNegPowAst = parseSync("=-2^3", { dialect: "excel" });
      const odfFormatted = formatFormula(excelNegPowAst, { dialect: "openformula" });
      expect(odfFormatted).toBe("=-(2^3)");
      expect(parseSync(odfFormatted, { dialect: "openformula" })).toEqual(excelNegPowAst);

      // In OpenFormula, 2^3^2 means (2^3)^2; formatted as Excel, it MUST become =(2^3)^2!
      const odfPowChain = parseSync("=2^3^2", { dialect: "openformula" });
      const excelPowChain = formatFormula(odfPowChain, { dialect: "excel" });
      expect(excelPowChain).toBe("=(2^3)^2");
      expect(parseSync(excelPowChain, { dialect: "excel" })).toEqual(odfPowChain);
    });

    it("escapes strings, quotes sheet names, and handles literals and missing args", () => {
      expect(roundTrip('="hello ""world"""', "openformula")).toBe('="hello ""world"""');
      expect(roundTrip('=""', "openformula")).toBe('=""');
      expect(roundTrip("=TRUE", "openformula")).toBe("=TRUE");
      expect(roundTrip("=FALSE", "openformula")).toBe("=FALSE");
      expect(roundTrip("=#DIV/0!", "openformula")).toBe("=#DIV/0!");
      expect(roundTrip("=#N/A", "excel")).toBe("=#N/A");
      expect(roundTrip("=INDEX(A1:B2;;2)", "openformula")).toBe("=INDEX(A1:B2;;2)");
      expect(roundTrip("=INDEX(A1:B2,,2)", "excel")).toBe("=INDEX(A1:B2,,2)");
      expect(roundTrip("=FOO(;)", "openformula")).toBe("=FOO(;)");
      expect(roundTrip("=FOO(,)", "excel")).toBe("=FOO(,)");

      expect(roundTrip("=['Sales West'.A1]", "openformula")).toBe("=['Sales West'.A1]");
      expect(roundTrip("=['O''Reilly'.A1]", "openformula")).toBe("=['O''Reilly'.A1]");
      expect(roundTrip("='Sales West'!A1", "excel")).toBe("='Sales West'!A1");
      expect(roundTrip("='O''Reilly'!A1", "excel")).toBe("='O''Reilly'!A1");
      // Sheet names that look like cell addresses are quoted in Excel
      const q1Ast = parseSync("=[Q1.A1]", { dialect: "openformula" });
      expect(formatFormula(q1Ast, { dialect: "excel" })).toBe("='Q1'!A1");
      expect(parseSync(formatFormula(q1Ast, { dialect: "excel" }), { dialect: "excel" })).toEqual(
        q1Ast,
      );
    });

    it("round-trips 3D spans, whole-row/column refs, named refs, field refs, and intersections", () => {
      // 3D cross-sheet spans
      expect(roundTrip("=SUM([Sheet1.A1:Sheet3.B2])", "openformula")).toBe(
        "=SUM([Sheet1.A1:Sheet3.B2])",
      );
      expect(roundTrip("=SUM(Sheet1:Sheet3!A1:B2)", "excel")).toBe("=SUM(Sheet1:Sheet3!A1:B2)");
      expect(roundTrip("=SUM(Sheet1:Sheet3!A1)", "excel")).toBe("=SUM(Sheet1:Sheet3!A1)");
      expect(roundTrip("=SUM(['Q1 2026'.A1:'Q4 2026'.C5])", "openformula")).toBe(
        "=SUM(['Q1 2026'.A1:'Q4 2026'.C5])",
      );
      expect(roundTrip("=SUM('Q1 2026':'Q4 2026'!A1:C5)", "excel")).toBe(
        "=SUM('Q1 2026':'Q4 2026'!A1:C5)",
      );

      // Whole-row and whole-column ranges
      expect(roundTrip("=SUM([Sheet1.A:.C])", "openformula")).toBe("=SUM([Sheet1.A:.C])");
      expect(roundTrip("=SUM([Sheet1.1:.3])", "openformula")).toBe("=SUM([Sheet1.1:.3])");
      expect(roundTrip("=SUM(Sheet1!A:C)", "excel")).toBe("=SUM(Sheet1!A:C)");
      expect(roundTrip("=SUM(Sheet1!1:3)", "excel")).toBe("=SUM(Sheet1!1:3)");
      expect(roundTrip("=SUM([.A:.C])", "openformula")).toBe("=SUM([.A:.C])");
      expect(roundTrip("=SUM([.1:.3])", "openformula")).toBe("=SUM([.1:.3])");
      expect(roundTrip("=SUM([.A:.C])", "excel")).toBe("=SUM([.A:.C])");

      // Named refs & field refs
      expect(roundTrip("=SUM(TAX_RATE;DISCOUNT)", "openformula")).toBe("=SUM(TAX_RATE;DISCOUNT)");
      expect(roundTrip("=SUM(TAX_RATE,DISCOUNT)", "excel")).toBe("=SUM(TAX_RATE,DISCOUNT)");
      expect(roundTrip("=[unit.price]*[qty]-DISCOUNT", "openformula")).toBe(
        "=[unit.price]*[qty]-DISCOUNT",
      );

      // Intersection operator !
      expect(roundTrip("=A1:B2!B1:C2", "openformula")).toBe("=A1:B2!B1:C2");
      expect(roundTrip("=[Sheet1.A1:.B2]![Sheet1.B1:.C2]", "openformula")).toBe(
        "=[Sheet1.A1:.B2]![Sheet1.B1:.C2]",
      );
      expect(roundTrip("=Sheet1!A1:B2!Sheet1!B1:C2", "excel")).toBe("=Sheet1!A1:B2!Sheet1!B1:C2");
      // Sheetless intersection in Excel wraps left operand so it is not misparsed as a 3D sheet ref
      const intersectionAst = parseSync("=A1:B2!B1:C2", { dialect: "openformula" });
      const excelIntersection = formatFormula(intersectionAst, { dialect: "excel" });
      expect(excelIntersection).toBe("=(A1:B2)!B1:C2");
      expect(parseSync(excelIntersection, { dialect: "excel" })).toEqual(intersectionAst);
    });

    it("translates cleanly between OpenFormula and Excel dialects and supports leadingEquals", () => {
      const odfFormula = "=IF(A1>0;SUM([Sheet1.A1:.B2];['Sales West'.C1];[Q1.A1:Q3.A1]);\"none\")";
      const ast = parseSync(odfFormula, { dialect: "openformula" });

      const asExcel = formatFormula(ast, { dialect: "excel" });
      expect(asExcel).toBe("=IF(A1>0,SUM(Sheet1!A1:B2,'Sales West'!C1,'Q1':'Q3'!A1),\"none\")");
      expect(parseSync(asExcel, { dialect: "excel" })).toEqual(ast);

      const backToOdf = formatFormula(parseSync(asExcel, { dialect: "excel" }), {
        dialect: "openformula",
      });
      expect(backToOdf).toBe(odfFormula);
      expect(parseSync(backToOdf, { dialect: "openformula" })).toEqual(ast);

      // leadingEquals: false
      expect(formatFormula(parseSync("=A1+B1"), { leadingEquals: false })).toBe("A1+B1");
      expect(
        formatFormula(parseSync("=SUM(A1;B1)"), { dialect: "excel", leadingEquals: false }),
      ).toBe("SUM(A1,B1)");
    });
  });
});
