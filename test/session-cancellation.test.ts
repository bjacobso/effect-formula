import { Deferred, Effect, Exit, Fiber, Layer, Ref } from "effect";
import { describe, expect, it } from "vitest";
import {
  createSession,
  createSessionWithRegistry,
  emptyFunctions,
  error,
  type FunctionRegistryService,
  memory,
  number,
  ReferenceResolver,
  type Value,
} from "../src/index.js";

describe("session cancellation policy", () => {
  describe("queue policy (default)", () => {
    it("serializes concurrent updates in order under an async resolver", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          const order: string[] = [];

          const resolver = Layer.succeed(ReferenceResolver, {
            get: (key: string) =>
              Effect.gen(function* () {
                if (key === "cell:Z1") {
                  order.push("slow:start");
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(gate);
                  order.push("slow:end");
                  return number(10);
                }
                return error("#REF!");
              }),
          });

          const session = yield* createSession({ cancellation: "queue" }).pipe(
            Effect.provide(Layer.merge(resolver, emptyFunctions)),
          );

          const f1 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=Z1+1" }]).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  order.push("u1:done");
                }),
              ),
            ),
          );
          yield* Deferred.await(started);

          const f2 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:B1", formula: "=A1*2" }]).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  order.push("u2:done");
                }),
              ),
            ),
          );

          yield* Effect.yieldNow;
          yield* Deferred.succeed(gate, undefined);

          const r1 = yield* Fiber.join(f1);
          const r2 = yield* Fiber.join(f2);
          const snap = yield* session.snapshot();
          return { order, r1, r2, snap };
        }),
      );

      expect(result.order).toEqual(["slow:start", "slow:end", "u1:done", "u2:done"]);
      expect(result.r1.revision).toBe(1);
      expect(result.r2.revision).toBe(2);
      expect(result.snap.get("cell:A1")).toEqual(number(11));
      expect(result.snap.get("cell:B1")).toEqual(number(22));
    });

    it("serializes concurrent updates in order under an async custom function", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          const events: string[] = [];

          const registry: FunctionRegistryService = {
            functions: new Map([
              [
                "DELAYED",
                (args: readonly Value[]) =>
                  Effect.gen(function* () {
                    const n = args[0]?._tag === "Number" ? args[0].value : 0;
                    events.push(`fn:start:${n}`);
                    if (n === 1) {
                      yield* Deferred.succeed(started, undefined);
                      yield* Deferred.await(gate);
                    }
                    events.push(`fn:end:${n}`);
                    return number(n * 10);
                  }),
              ],
            ]),
          };

          const session = yield* createSessionWithRegistry(registry).pipe(
            Effect.provide(memory(new Map())),
          );

          const f1 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=DELAYED(1)" }]),
          );
          yield* Deferred.await(started);

          const f2 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=DELAYED(2)" }]),
          );
          yield* Effect.yieldNow;
          yield* Deferred.succeed(gate, undefined);

          const r1 = yield* Fiber.join(f1);
          const r2 = yield* Fiber.join(f2);
          const finalValue = yield* session.get("cell:A1");
          return { events, r1, r2, finalValue };
        }),
      );

      expect(result.events).toEqual(["fn:start:1", "fn:end:1", "fn:start:2", "fn:end:2"]);
      expect(result.r1.revision).toBe(1);
      expect(result.r2.revision).toBe(2);
      expect(result.finalValue).toEqual(number(20));
    });
  });

  describe("supersede policy", () => {
    it("interrupts an in-flight slow resolver when a newer update arrives and commits only the newer revision", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const interrupted = yield* Ref.make(false);

          const resolver = Layer.succeed(ReferenceResolver, {
            get: (key: string) => {
              if (key === "cell:Z1") {
                return Effect.gen(function* () {
                  yield* Deferred.succeed(started, undefined);
                  return yield* Effect.never;
                }).pipe(Effect.onInterrupt(() => Ref.set(interrupted, true)));
              }
              return Effect.succeed(error("#REF!"));
            },
          });

          const session = yield* createSession({ cancellation: "supersede" }).pipe(
            Effect.provide(Layer.merge(resolver, emptyFunctions)),
          );

          const f1 = yield* Effect.forkChild(
            session.update([
              { _tag: "Input", key: "cell:Y1", value: number(999) },
              { _tag: "Formula", key: "cell:A1", formula: "=Z1+1" },
            ]),
          );
          yield* Deferred.await(started);

          const r2 = yield* session.update([
            { _tag: "Input", key: "cell:X1", value: number(7) },
            { _tag: "Formula", key: "cell:A1", formula: "=X1*3" },
          ]);
          const exit1 = yield* Fiber.await(f1);
          const wasInterrupted = yield* Ref.get(interrupted);
          const snap = yield* session.snapshot();
          const stale = yield* session.get("cell:Y1");
          const current = yield* session.get("cell:A1");

          return { exit1, r2, wasInterrupted, snap, stale, current };
        }),
      );

      expect(Exit.hasInterrupts(result.exit1)).toBe(true);
      expect(result.wasInterrupted).toBe(true);
      expect(result.r2.revision).toBe(1);
      expect(result.current).toEqual(number(21));
      expect(result.snap.size).toBe(1);
      expect(result.snap.get("cell:A1")).toEqual(number(21));
      expect(result.stale).toEqual(error("#REF!"));
    });

    it("interrupts an in-flight slow custom function when superseded", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const interrupted = yield* Ref.make(0);

          const registry: FunctionRegistryService = {
            functions: new Map([
              [
                "SLOWFN",
                () =>
                  Effect.gen(function* () {
                    yield* Deferred.succeed(started, undefined);
                    return yield* Effect.never;
                  }).pipe(Effect.onInterrupt(() => Ref.update(interrupted, (n) => n + 1))),
              ],
            ]),
          };

          const session = yield* createSessionWithRegistry(registry, {
            cancellation: "supersede",
          }).pipe(Effect.provide(memory(new Map())));

          const f1 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=SLOWFN()" }]),
          );
          yield* Deferred.await(started);

          const r2 = yield* session.update([{ _tag: "Formula", key: "cell:A1", formula: "=40+2" }]);
          const exit1 = yield* Fiber.await(f1);
          const interruptCount = yield* Ref.get(interrupted);
          const val = yield* session.get("cell:A1");

          return { exit1, r2, interruptCount, val };
        }),
      );

      expect(Exit.hasInterrupts(result.exit1)).toBe(true);
      expect(result.interruptCount).toBe(1);
      expect(result.r2.revision).toBe(1);
      expect(result.val).toEqual(number(42));
    });

    it("supersedes multiple overlapping updates so only the latest commits", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const started1 = yield* Deferred.make<void>();
          const started2 = yield* Deferred.make<void>();
          const interruptedKeys = yield* Ref.make<string[]>([]);

          const resolver = Layer.succeed(ReferenceResolver, {
            get: (key: string) => {
              if (key === "cell:SLOW1") {
                return Effect.gen(function* () {
                  yield* Deferred.succeed(started1, undefined);
                  return yield* Effect.never;
                }).pipe(
                  Effect.onInterrupt(() => Ref.update(interruptedKeys, (ks) => [...ks, key])),
                );
              }
              if (key === "cell:SLOW2") {
                return Effect.gen(function* () {
                  yield* Deferred.succeed(started2, undefined);
                  return yield* Effect.never;
                }).pipe(
                  Effect.onInterrupt(() => Ref.update(interruptedKeys, (ks) => [...ks, key])),
                );
              }
              return Effect.succeed(error("#REF!"));
            },
          });

          const session = yield* createSession({ cancellation: "supersede" }).pipe(
            Effect.provide(Layer.merge(resolver, emptyFunctions)),
          );

          const f1 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=SLOW1+1" }]),
          );
          yield* Deferred.await(started1);

          const f2 = yield* Effect.forkChild(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=SLOW2+2" }]),
          );
          yield* Deferred.await(started2);

          const r3 = yield* session.update([
            { _tag: "Formula", key: "cell:A1", formula: "=100+23" },
          ]);

          const exit1 = yield* Fiber.await(f1);
          const exit2 = yield* Fiber.await(f2);
          const keys = yield* Ref.get(interruptedKeys);
          const snap = yield* session.snapshot();

          return { exit1, exit2, r3, keys, snap };
        }),
      );

      expect(Exit.hasInterrupts(result.exit1)).toBe(true);
      expect(Exit.hasInterrupts(result.exit2)).toBe(true);
      expect(result.keys).toEqual(["cell:SLOW1", "cell:SLOW2"]);
      expect(result.r3.revision).toBe(1);
      expect(result.snap.get("cell:A1")).toEqual(number(123));
    });

    it("propagates parse errors cleanly without hanging or corrupting state", async () => {
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const session = yield* createSession({ cancellation: "supersede" }).pipe(
            Effect.provide(Layer.merge(memory(new Map()), emptyFunctions)),
          );

          yield* session.update([{ _tag: "Input", key: "cell:A1", value: number(5) }]);
          const badExit = yield* Effect.exit(
            session.update([{ _tag: "Formula", key: "cell:A1", formula: "=SUM(" }]),
          );
          const after = yield* session.update([
            { _tag: "Formula", key: "cell:B1", formula: "=A1*4" },
          ]);
          const b1 = yield* session.get("cell:B1");
          return { badExit, after, b1 };
        }),
      );

      expect(Exit.isFailure(result.badExit)).toBe(true);
      expect(Exit.hasInterrupts(result.badExit)).toBe(false);
      expect(result.after.revision).toBe(2);
      expect(result.b1).toEqual(number(20));
    });
  });

  describe("external Fiber.interrupt", () => {
    for (const cancellation of ["queue", "supersede"] as const) {
      it(`releases lock and preserves session health on external Fiber.interrupt (${cancellation})`, async () => {
        const result = await Effect.runPromise(
          Effect.gen(function* () {
            const started = yield* Deferred.make<void>();
            const resolverInterrupted = yield* Ref.make(false);

            const resolver = Layer.succeed(ReferenceResolver, {
              get: (key: string) => {
                if (key === "cell:Z1") {
                  return Effect.gen(function* () {
                    yield* Deferred.succeed(started, undefined);
                    return yield* Effect.never;
                  }).pipe(Effect.onInterrupt(() => Ref.set(resolverInterrupted, true)));
                }
                return Effect.succeed(error("#REF!"));
              },
            });

            const session = yield* createSession({ cancellation }).pipe(
              Effect.provide(Layer.merge(resolver, emptyFunctions)),
            );

            // Seed initial committed state
            const r1 = yield* session.update([
              { _tag: "Input", key: "cell:A1", value: number(10) },
              { _tag: "Formula", key: "cell:B1", formula: "=A1+5" },
            ]);

            // Start slow update and interrupt it externally mid-flight
            const fiber = yield* Effect.forkChild(
              session.update([
                { _tag: "Input", key: "cell:A1", value: number(999) },
                { _tag: "Formula", key: "cell:C1", formula: "=Z1+1" },
              ]),
            );
            yield* Deferred.await(started);
            yield* Fiber.interrupt(fiber);
            const interruptExit = yield* Fiber.await(fiber);

            // Verify prior state is intact and session is not deadlocked
            const a1Before = yield* session.get("cell:A1");
            const b1Before = yield* session.get("cell:B1");
            const snapBefore = yield* session.snapshot();

            // Subsequent updates must succeed cleanly
            const r2 = yield* session.update([
              { _tag: "Input", key: "cell:A1", value: number(20) },
            ]);
            const b1After = yield* session.get("cell:B1");
            const wasInterrupted = yield* Ref.get(resolverInterrupted);

            return {
              r1,
              interruptExit,
              wasInterrupted,
              a1Before,
              b1Before,
              snapBefore,
              r2,
              b1After,
            };
          }),
        );

        expect(result.r1.revision).toBe(1);
        expect(Exit.hasInterrupts(result.interruptExit)).toBe(true);
        expect(result.wasInterrupted).toBe(true);
        expect(result.a1Before).toEqual(number(10));
        expect(result.b1Before).toEqual(number(15));
        expect(result.snapBefore.has("cell:C1")).toBe(false);
        expect(result.r2.revision).toBe(2);
        expect(result.b1After).toEqual(number(25));
      });
    }
  });
});
