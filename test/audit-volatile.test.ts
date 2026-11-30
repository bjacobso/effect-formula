import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  type Ast,
  configureFunctions,
  createSession,
  createSpreadsheet,
  createWorkbook,
  emptyFunctions,
  error,
  memory,
  number,
  spreadsheet,
  text,
  workbook,
} from "../src/index.js";

function makeClock(iso: string) {
  let current = new Date(iso);
  return {
    clock: () => current,
    set: (nextIso: string) => {
      current = new Date(nextIso);
    },
  };
}

const namedRefAst = (name: string): Ast => ({
  _tag: "Reference",
  key: `name:${name.toLowerCase()}`,
});

describe("volatile formula tracking and recalculation (FormulaSession)", () => {
  it("recalculates NOW() and TODAY() when advancing a deterministic clock", async () => {
    const { clock, set } = makeClock("2026-06-15T06:00:00Z");
    const session = await Effect.runPromise(
      createSession({ clock }).pipe(Effect.provide(Layer.merge(memory(new Map()), emptyFunctions))),
    );

    await Effect.runPromise(
      session.update([
        { _tag: "Formula", key: "cell:A1", formula: "=NOW()" },
        { _tag: "Formula", key: "cell:A2", formula: "=TODAY()" },
        { _tag: "Formula", key: "cell:A3", formula: "=10+5" },
      ]),
    );

    const initialNow = await Effect.runPromise(session.get("cell:A1"));
    const initialToday = await Effect.runPromise(session.get("cell:A2"));
    expect(initialNow._tag).toBe("Number");
    expect(initialToday._tag).toBe("Number");
    expect(await Effect.runPromise(session.get("cell:A3"))).toEqual(number(15));

    // No clock change -> recalculateVolatile produces no changes and keeps revision
    const noop = await Effect.runPromise(session.recalculateVolatile());
    expect(noop.changed.size).toBe(0);
    expect(noop.revision).toBe(1);

    // Advance 6 hours within the same UTC day -> NOW changes, TODAY does not
    set("2026-06-15T12:00:00Z");
    const sameDay = await Effect.runPromise(session.recalculateVolatile());
    expect(sameDay.revision).toBe(2);
    expect(sameDay.changed.has("cell:A1")).toBe(true);
    expect(sameDay.changed.has("cell:A2")).toBe(false);
    expect(sameDay.changed.has("cell:A3")).toBe(false);
    const noonNow = await Effect.runPromise(session.get("cell:A1"));
    if (initialNow._tag === "Number" && noonNow._tag === "Number") {
      expect(noonNow.value - initialNow.value).toBeCloseTo(0.25, 10);
    }

    // Advance to the next UTC day -> both NOW and TODAY change
    set("2026-06-16T12:00:00Z");
    const nextDay = await Effect.runPromise(session.recalculateVolatile());
    expect(nextDay.revision).toBe(3);
    expect(nextDay.changed.has("cell:A1")).toBe(true);
    expect(nextDay.changed.has("cell:A2")).toBe(true);
    expect(nextDay.changed.has("cell:A3")).toBe(false);
    const nextToday = await Effect.runPromise(session.get("cell:A2"));
    if (initialToday._tag === "Number" && nextToday._tag === "Number") {
      expect(nextToday.value - initialToday.value).toBe(1);
    }
  });

  it("invalidates transitive dependents and evaluates diamond volatile roots once per pass", async () => {
    let calls = 0;
    const registry = configureFunctions({
      register: {
        RAND: () =>
          Effect.sync(() => {
            calls += 1;
            return number(calls * 0.25);
          }),
      },
    });
    const session = await Effect.runPromise(
      createSession().pipe(Effect.provide(Layer.merge(memory(new Map()), registry))),
    );

    await Effect.runPromise(
      session.update([
        { _tag: "Formula", key: "cell:A1", formula: "=RAND()" },
        { _tag: "Formula", key: "cell:B1", formula: "=A1+1" },
        { _tag: "Formula", key: "cell:C1", formula: "=A1+2" },
        { _tag: "Formula", key: "cell:D1", formula: "=B1+C1" },
        { _tag: "Formula", key: "cell:E1", formula: "=100" },
      ]),
    );

    expect(calls).toBe(1);
    expect(await Effect.runPromise(session.get("cell:A1"))).toEqual(number(0.25));
    expect(await Effect.runPromise(session.get("cell:D1"))).toEqual(number(3.5));

    const rev = await Effect.runPromise(session.recalculateVolatile());
    expect(calls).toBe(2);
    expect(rev.changed.get("cell:A1")).toEqual(number(0.5));
    expect(rev.changed.get("cell:B1")).toEqual(number(1.5));
    expect(rev.changed.get("cell:C1")).toEqual(number(2.5));
    expect(rev.changed.get("cell:D1")).toEqual(number(4));
    expect(rev.changed.has("cell:E1")).toBe(false);
  });

  it("detects nested volatile calls and stops tracking once replaced or removed", async () => {
    const { clock, set } = makeClock("2026-06-15T01:00:00Z");
    const session = await Effect.runPromise(
      createSession({ clock }).pipe(Effect.provide(Layer.merge(memory(new Map()), emptyFunctions))),
    );

    await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "cell:A1", value: number(1) },
        { _tag: "Formula", key: "cell:B1", formula: "=IF(A1>0;HOUR(NOW());0)" },
      ]),
    );
    expect(await Effect.runPromise(session.get("cell:B1"))).toEqual(number(1));

    set("2026-06-15T09:00:00Z");
    const rev1 = await Effect.runPromise(session.recalculateVolatile());
    expect(rev1.changed.get("cell:B1")).toEqual(number(9));

    // Replace volatile formula with a static formula
    await Effect.runPromise(
      session.update([{ _tag: "Formula", key: "cell:B1", formula: "=A1+5" }]),
    );
    set("2026-06-15T15:00:00Z");
    const rev2 = await Effect.runPromise(session.recalculateVolatile());
    expect(rev2.changed.size).toBe(0);
    expect(await Effect.runPromise(session.get("cell:B1"))).toEqual(number(6));
  });

  it("respects recalculateVolatileOnUpdate default (false) and opt-in (true)", async () => {
    const clockOff = makeClock("2026-06-15T01:00:00Z");
    const sessionOff = await Effect.runPromise(
      createSession({ clock: clockOff.clock }).pipe(
        Effect.provide(Layer.merge(memory(new Map()), emptyFunctions)),
      ),
    );
    await Effect.runPromise(
      sessionOff.update([
        { _tag: "Formula", key: "cell:A1", formula: "=HOUR(NOW())" },
        { _tag: "Input", key: "cell:B1", value: number(10) },
      ]),
    );
    expect(await Effect.runPromise(sessionOff.get("cell:A1"))).toEqual(number(1));

    clockOff.set("2026-06-15T08:00:00Z");
    const unrelatedOff = await Effect.runPromise(
      sessionOff.update([{ _tag: "Input", key: "cell:B1", value: number(20) }]),
    );
    expect(unrelatedOff.changed.has("cell:A1")).toBe(false);
    expect(await Effect.runPromise(sessionOff.get("cell:A1"))).toEqual(number(1));

    const clockOn = makeClock("2026-06-15T01:00:00Z");
    const sessionOn = await Effect.runPromise(
      createSession({ clock: clockOn.clock, recalculateVolatileOnUpdate: true }).pipe(
        Effect.provide(Layer.merge(memory(new Map()), emptyFunctions)),
      ),
    );
    await Effect.runPromise(
      sessionOn.update([
        { _tag: "Formula", key: "cell:A1", formula: "=HOUR(NOW())" },
        { _tag: "Formula", key: "cell:A2", formula: "=A1*10" },
        { _tag: "Input", key: "cell:B1", value: number(10) },
      ]),
    );
    expect(await Effect.runPromise(sessionOn.get("cell:A2"))).toEqual(number(10));

    clockOn.set("2026-06-15T08:00:00Z");
    const unrelatedOn = await Effect.runPromise(
      sessionOn.update([{ _tag: "Input", key: "cell:B1", value: number(20) }]),
    );
    expect(unrelatedOn.changed.get("cell:B1")).toEqual(number(20));
    expect(unrelatedOn.changed.get("cell:A1")).toEqual(number(8));
    expect(unrelatedOn.changed.get("cell:A2")).toEqual(number(80));
  });

  it("supports custom volatileFunctions and built-in RANDBETWEEN volatility", async () => {
    let tick = 100;
    let randBetweenVal = 5;
    let staticCounter = 1;
    const registry = configureFunctions({
      register: {
        NEXT_TICK: () => Effect.sync(() => number(++tick)),
        RANDBETWEEN: () => Effect.sync(() => number(++randBetweenVal)),
        NON_VOLATILE: () => Effect.sync(() => number(++staticCounter)),
      },
    });
    const session = await Effect.runPromise(
      createSession({ volatileFunctions: ["next_tick"] }).pipe(
        Effect.provide(Layer.merge(memory(new Map()), registry)),
      ),
    );

    await Effect.runPromise(
      session.update([
        { _tag: "Formula", key: "cell:A1", formula: "=NEXT_TICK()" },
        { _tag: "Formula", key: "cell:A2", formula: "=RANDBETWEEN(1;10)" },
        { _tag: "Formula", key: "cell:A3", formula: "=NON_VOLATILE()" },
        { _tag: "Formula", key: "cell:B1", formula: "=A1+A2" },
      ]),
    );

    expect(await Effect.runPromise(session.get("cell:A1"))).toEqual(number(101));
    expect(await Effect.runPromise(session.get("cell:A2"))).toEqual(number(6));
    expect(await Effect.runPromise(session.get("cell:A3"))).toEqual(number(2));
    expect(await Effect.runPromise(session.get("cell:B1"))).toEqual(number(107));

    const rev = await Effect.runPromise(session.recalculateVolatile());
    expect(rev.changed.get("cell:A1")).toEqual(number(102));
    expect(rev.changed.get("cell:A2")).toEqual(number(7));
    expect(rev.changed.get("cell:B1")).toEqual(number(109));
    expect(rev.changed.has("cell:A3")).toBe(false);
    expect(await Effect.runPromise(session.get("cell:A3"))).toEqual(number(2));
  });
});

describe("SpreadsheetHost volatile recalculation and named expressions", () => {
  it("exposes recalculateVolatile() with transitive dependents", async () => {
    const { clock, set } = makeClock("2026-03-10T04:00:00Z");
    const sheet = await Effect.runPromise(spreadsheet({ clock }));

    await Effect.runPromise(
      sheet.set({
        A1: { formula: "=HOUR(NOW())" },
        B1: { formula: "=A1*2" },
        C1: number(7),
      }),
    );
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(8));

    set("2026-03-10T11:00:00Z");
    const rev = await Effect.runPromise(sheet.recalculateVolatile());
    expect(rev.changed.get("A1")).toEqual(number(11));
    expect(rev.changed.get("B1")).toEqual(number(22));
    expect(rev.changed.has("C1")).toBe(false);
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(22));
  });

  it("supports defineName / getName lifecycle with canonical lowercase keys and dependency invalidation", async () => {
    const { clock, set } = makeClock("2026-03-10T02:00:00Z");
    const sheet = await Effect.runPromise(spreadsheet({ clock }));

    // Undefined name resolves to #NAME?
    expect(await Effect.runPromise(sheet.getName("TaxRate"))).toEqual(error("#NAME?"));

    // Define scalar name and read case-insensitively
    await Effect.runPromise(sheet.defineName("TaxRate", number(0.08)));
    expect(await Effect.runPromise(sheet.getName("TaxRate"))).toEqual(number(0.08));
    expect(await Effect.runPromise(sheet.getName("taxrate"))).toEqual(number(0.08));
    expect(await Effect.runPromise(sheet.getName("TAXRATE"))).toEqual(number(0.08));

    // Cell formula referencing canonical name:<lowercase-name> AST tracks dependency
    const taxCalcAst: Ast = {
      _tag: "Binary",
      operator: "*",
      left: { _tag: "Reference", key: "cell:A1" },
      right: namedRefAst("TaxRate"),
    };
    await Effect.runPromise(
      sheet.set({
        A1: number(100),
        B1: { formula: taxCalcAst },
      }),
    );
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(8));

    // Updating the defined name recalculates dependent cells
    const updated = await Effect.runPromise(sheet.defineName("taxrate", number(0.1)));
    expect(updated.changed.get("B1")).toEqual(number(10));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(10));

    // Formula-valued defined name (including volatile) does not leak into cell snapshot()
    await Effect.runPromise(sheet.defineName("Label", text("USD")));
    expect(await Effect.runPromise(sheet.getName("label"))).toEqual(text("USD"));
    await Effect.runPromise(sheet.defineName("DoubleA1", { formula: "=A1*2" }));
    expect(await Effect.runPromise(sheet.getName("doublea1"))).toEqual(number(200));
    await Effect.runPromise(sheet.set({ A1: number(150) }));
    expect(await Effect.runPromise(sheet.getName("DoubleA1"))).toEqual(number(300));

    await Effect.runPromise(sheet.defineName("CurrentHour", { formula: "=HOUR(NOW())" }));
    expect(await Effect.runPromise(sheet.getName("currenthour"))).toEqual(number(2));
    set("2026-03-10T14:00:00Z");
    const volRev = await Effect.runPromise(sheet.recalculateVolatile());
    expect(volRev.changed.get("name:currenthour")).toEqual(number(14));
    expect(await Effect.runPromise(sheet.getName("CurrentHour"))).toEqual(number(14));

    const snap = await Effect.runPromise(sheet.snapshot());
    expect(snap.has("B1")).toBe(true);
    expect([...snap.keys()].some((k) => k.startsWith("name:") || k === "doublea1")).toBe(false);

    // Removing a defined name returns #NAME? and invalidates dependents
    const removed = await Effect.runPromise(sheet.defineName("TaxRate", null));
    expect(removed.changed.get("B1")).toEqual(error("#NAME?"));
    expect(await Effect.runPromise(sheet.getName("TaxRate"))).toEqual(error("#NAME?"));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(error("#NAME?"));

    // Invalid defined names fail cleanly
    await expect(Effect.runPromise(sheet.defineName("", number(1)))).rejects.toThrow(
      "Invalid defined name",
    );
    await expect(Effect.runPromise(sheet.defineName("1bad", number(1)))).rejects.toThrow(
      "Invalid defined name",
    );
    await expect(Effect.runPromise(sheet.getName("bad name"))).rejects.toThrow(
      "Invalid defined name",
    );
  });

  it("supports custom volatile functions via createSpreadsheet", async () => {
    let seq = 0;
    const sheet = await Effect.runPromise(
      createSpreadsheet({ volatileFunctions: ["SEQ"] }).pipe(
        Effect.provide(
          configureFunctions({
            register: { SEQ: () => Effect.sync(() => number(++seq)) },
          }),
        ),
      ),
    );

    await Effect.runPromise(sheet.set({ A1: { formula: "=SEQ()" } }));
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(number(1));
    const rev = await Effect.runPromise(sheet.recalculateVolatile());
    expect(rev.changed.get("A1")).toEqual(number(2));
  });
});

describe("WorkbookHost volatile recalculation and named expressions", () => {
  it("exposes recalculateVolatile() across sheets", async () => {
    const { clock, set } = makeClock("2026-07-01T03:00:00Z");
    const wb = await Effect.runPromise(
      workbook(
        {
          Clock: {
            A1: { formula: "=HOUR(NOW())" },
          },
          Summary: {
            A1: { formula: "=[Clock.A1]+10" },
            A2: number(99),
          },
        },
        { clock },
      ),
    );

    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(13));

    set("2026-07-01T17:00:00Z");
    const rev = await Effect.runPromise(wb.recalculateVolatile());
    expect(rev.changed.get("Clock")?.get("A1")).toEqual(number(17));
    expect(rev.changed.get("Summary")?.get("A1")).toEqual(number(27));
    expect(rev.changed.get("Summary")?.has("A2")).toBe(false);
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(27));
  });

  it("supports defineName / getName lifecycle across sheets and sheet add/remove", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Sales: { A1: number(10), A2: number(20) },
        Summary: {},
      }),
    );

    expect(await Effect.runPromise(wb.getName("Tax_Rate.1"))).toEqual(error("#NAME?"));

    // Define scalar name and reference it from a sheet cell via canonical name:<lowercase>
    await Effect.runPromise(wb.defineName("Tax_Rate.1", number(0.25)));
    expect(await Effect.runPromise(wb.getName("tax_rate.1"))).toEqual(number(0.25));

    const summaryTaxAst: Ast = {
      _tag: "Binary",
      operator: "*",
      left: { _tag: "Reference", key: "cell:Sales!A1" },
      right: namedRefAst("Tax_Rate.1"),
    };
    await Effect.runPromise(wb.set("Summary", "A1", { formula: summaryTaxAst }));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(2.5));

    const updated = await Effect.runPromise(wb.defineName("TAX_RATE.1", number(0.5)));
    expect(updated.changed.get("Summary")?.get("A1")).toEqual(number(5));

    // Define cross-sheet named formula and verify it tracks sheet add/remove
    await Effect.runPromise(wb.defineName("TotalSales", { formula: "=SUM([Sales.A1:.A2])" }));
    expect(await Effect.runPromise(wb.getName("totalsales"))).toEqual(number(30));

    await Effect.runPromise(wb.defineName("FutureVal", { formula: "=[Future.A1]+1" }));
    expect(await Effect.runPromise(wb.getName("futureval"))).toEqual(error("#REF!"));
    await Effect.runPromise(wb.addSheet("Future"));
    expect(await Effect.runPromise(wb.getName("FutureVal"))).toEqual(number(1));
    await Effect.runPromise(wb.set("Future", "A1", number(41)));
    expect(await Effect.runPromise(wb.getName("FutureVal"))).toEqual(number(42));
    await Effect.runPromise(wb.removeSheet("Future"));
    expect(await Effect.runPromise(wb.getName("FutureVal"))).toEqual(error("#REF!"));

    // Workbook snapshot does not leak defined names
    const snap = await Effect.runPromise(wb.snapshot());
    expect([...snap.keys()]).toEqual(["Sales", "Summary"]);

    // Remove defined name -> #NAME?
    const removed = await Effect.runPromise(wb.defineName("Tax_Rate.1", null));
    expect(removed.changed.get("Summary")?.get("A1")).toEqual(error("#NAME?"));
    expect(await Effect.runPromise(wb.getName("Tax_Rate.1"))).toEqual(error("#NAME?"));

    // Invalid names fail cleanly
    await expect(Effect.runPromise(wb.defineName("9nope", number(1)))).rejects.toThrow(
      "Invalid defined name",
    );
    await expect(Effect.runPromise(wb.getName(""))).rejects.toThrow("Invalid defined name");
  });

  it("supports recalculateVolatileOnUpdate on createWorkbook", async () => {
    const { clock, set } = makeClock("2026-07-01T05:00:00Z");
    const wb = await Effect.runPromise(
      createWorkbook(
        {
          Main: {
            A1: { formula: "=HOUR(NOW())" },
            B1: number(1),
          },
        },
        { clock, recalculateVolatileOnUpdate: true },
      ).pipe(Effect.provide(emptyFunctions)),
    );

    expect(await Effect.runPromise(wb.get("Main", "A1"))).toEqual(number(5));
    set("2026-07-01T21:00:00Z");
    const rev = await Effect.runPromise(wb.set("Main", "B1", number(2)));
    expect(rev.changed.get("Main")?.get("B1")).toEqual(number(2));
    expect(rev.changed.get("Main")?.get("A1")).toEqual(number(21));
  });
});
