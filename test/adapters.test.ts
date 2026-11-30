import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  blank,
  configureFunctions,
  createWorkbook,
  error,
  form,
  number,
  parseSync,
  spreadsheet,
  text,
  workbook,
} from "../src/index.js";

describe("spreadsheet adapter", () => {
  it("treats empty cells as blank and recalculates a range after a batch edit", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(blank);
    const initial = await Effect.runPromise(
      sheet.set({
        a1: number(2),
        A2: number(3),
        B1: { formula: "=SUM(A1:A3)" },
      }),
    );
    expect(initial.changed.get("B1")).toEqual(number(5));
    expect(await Effect.runPromise(sheet.get("b1"))).toEqual(number(5));
    const changed = await Effect.runPromise(sheet.set({ A2: number(7) }));
    expect(changed.changed.get("B1")).toEqual(number(9));
    expect((await Effect.runPromise(sheet.snapshot())).get("B1")).toEqual(number(9));
    expect(await Effect.runPromise(sheet.get("C1"))).toEqual(blank);
  });
  it("validates addresses and keeps cross-kind references invalid", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await expect(Effect.runPromise(sheet.set({ "1A": number(2) }))).rejects.toThrow(
      "Invalid cell name",
    );
    await expect(Effect.runPromise(sheet.set({ A9007199254740992: number(2) }))).rejects.toThrow(
      "Invalid cell name",
    );
    await Effect.runPromise(sheet.set({ A1: { formula: "=[unknown]" } }));
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(error("#REF!"));
  });
});

describe("form adapter", () => {
  it("uses declared fields and recalculates a computed total", async () => {
    const builder = await Effect.runPromise(form(["price", "quantity", "total"]));
    expect(await Effect.runPromise(builder.get("price"))).toEqual(blank);
    await Effect.runPromise(
      builder.set({
        price: number(12),
        quantity: number(3),
        total: { formula: "=IF([quantity]>0;[price]*[quantity];0)" },
      }),
    );
    expect(await Effect.runPromise(builder.get("total"))).toEqual(number(36));
    const revision = await Effect.runPromise(builder.set({ quantity: number(0) }));
    expect(revision.changed.get("total")).toEqual(number(0));
    await Effect.runPromise(builder.set({ price: null }));
    expect(await Effect.runPromise(builder.get("price"))).toEqual(blank);
  });
  it("rejects undeclared fields and preserves text input as data", async () => {
    const builder = await Effect.runPromise(form(["label", "output"]));
    await expect(Effect.runPromise(builder.set({ missing: number(1) }))).rejects.toThrow(
      "Unknown field",
    );
    await Effect.runPromise(builder.set({ label: text("=1+2"), output: { formula: "=[label]" } }));
    expect(await Effect.runPromise(builder.get("output"))).toEqual(text("=1+2"));
    await Effect.runPromise(builder.set({ output: { formula: "=[missing]" } }));
    expect(await Effect.runPromise(builder.get("output"))).toEqual(error("#REF!"));
  });
});

describe("workbook adapter", () => {
  it("evaluates local and cross-sheet formulas and invalidates downstream dependencies", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Sales: {
          a1: number(10),
          A2: number(15),
          B1: { formula: "=SUM(A1:A3)" },
        },
        Costs: {
          A1: number(8),
          B1: { formula: "=[.A1]*2" },
        },
        Summary: {
          A1: { formula: "=[Sales.B1]-[Costs.B1]" },
          A2: { formula: "=SUM([Sales.A1:.A2])" },
        },
      }),
    );

    expect(await Effect.runPromise(wb.sheets())).toEqual(["Sales", "Costs", "Summary"]);
    expect(await Effect.runPromise(wb.get("Sales", "A3"))).toEqual(blank);
    expect(await Effect.runPromise(wb.get("Sales", "b1"))).toEqual(number(25));
    expect(await Effect.runPromise(wb.get("Costs", "B1"))).toEqual(number(16));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(9));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(25));

    const rev = await Effect.runPromise(wb.set("Sales", "A2", number(20)));
    expect(rev.changed.get("Sales")?.get("A2")).toEqual(number(20));
    expect(rev.changed.get("Sales")?.get("B1")).toEqual(number(30));
    expect(rev.changed.get("Summary")?.get("A1")).toEqual(number(14));
    expect(rev.changed.get("Summary")?.get("A2")).toEqual(number(30));
    expect(rev.changed.has("Costs")).toBe(false);
  });

  it("supports batch updates via setMany across multiple sheets", async () => {
    const wb = await Effect.runPromise(workbook(["Inputs", "Calc"]));
    const rev = await Effect.runPromise(
      wb.setMany({
        Inputs: { A1: number(4), A2: number(6) },
        Calc: {
          A1: { formula: "=[Inputs.A1]+[Inputs.A2]" },
          A2: { formula: "=A1*10" },
        },
      }),
    );
    expect(rev.revision).toBe(1);
    expect(rev.changed.get("Calc")?.get("A1")).toEqual(number(10));
    expect(rev.changed.get("Calc")?.get("A2")).toEqual(number(100));

    // Rejects unknown sheet in setMany without mutating existing values
    await expect(
      Effect.runPromise(
        wb.setMany({
          Inputs: { A1: number(99) },
          Missing: {},
        }),
      ),
    ).rejects.toThrow("Unknown sheet: Missing");
    expect(await Effect.runPromise(wb.get("Inputs", "A1"))).toEqual(number(4));
  });

  it("handles quoted and special-character sheet names", async () => {
    const wb = await Effect.runPromise(
      workbook({
        "Sales West": { A1: number(11), A2: number(9) },
        "O'Reilly": { A1: number(13) },
        "Sales:West]": { A1: number(5) },
        "Q1!2026": { A1: number(7) },
        Total: {
          A1: {
            formula:
              "=SUM(['Sales West'.A1:.A2])+['O''Reilly'.A1]+['Sales:West]'.A1]+['Q1!2026'.A1]",
          },
        },
      }),
    );

    expect(await Effect.runPromise(wb.get("Total", "A1"))).toEqual(number(45));
    const rev = await Effect.runPromise(wb.set("Q1!2026", "A1", number(17)));
    expect(rev.changed.get("Q1!2026")?.get("A1")).toEqual(number(17));
    expect(rev.changed.get("Total")?.get("A1")).toEqual(number(55));
  });

  it("returns #REF! for unknown sheets and recalculates when added or removed", async () => {
    const wb = await Effect.runPromise(workbook(["Summary"]));
    await Effect.runPromise(
      wb.setMany({
        Summary: {
          A1: { formula: "=[Future.A1]+1" },
          A2: { formula: "=SUM([Future.A1:.A2])" },
          A3: { formula: "=[unknown_field]" },
        },
      }),
    );
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(error("#REF!"));

    // Adding the missing sheet resolves unset cells on it to Blank
    const added = await Effect.runPromise(wb.addSheet("Future"));
    expect(await Effect.runPromise(wb.sheets())).toEqual(["Summary", "Future"]);
    expect(added.changed.get("Summary")?.get("A1")).toEqual(number(1));
    expect(added.changed.get("Summary")?.get("A2")).toEqual(number(0));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(1));

    await Effect.runPromise(wb.set("Future", "A1", number(10)));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(11));

    // Removing the sheet invalidates formulas referencing both populated and unset cells
    const removed = await Effect.runPromise(wb.removeSheet("Future"));
    expect(await Effect.runPromise(wb.sheets())).toEqual(["Summary"]);
    expect(removed.changed.has("Future")).toBe(false);
    expect(removed.changed.get("Summary")?.get("A1")).toEqual(error("#REF!"));
    expect(removed.changed.get("Summary")?.get("A2")).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(error("#REF!"));
  });

  it("supports cell removal via null and recalculates cross-sheet dependents", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Data: { A1: number(10), A2: number(5) },
        Report: { A1: { formula: "=[Data.A1]+[Data.A2]" } },
      }),
    );
    expect(await Effect.runPromise(wb.get("Report", "A1"))).toEqual(number(15));

    const rev = await Effect.runPromise(wb.set("Data", "A1", null));
    expect(await Effect.runPromise(wb.get("Data", "A1"))).toEqual(blank);
    expect(rev.changed.get("Report")?.get("A1")).toEqual(number(5));
    expect(await Effect.runPromise(wb.get("Report", "A1"))).toEqual(number(5));
  });

  it("supports single-sheet and full-workbook snapshots", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Inputs: { A1: number(3) },
        Calc: { A1: { formula: "=[Inputs.A1]*4" } },
      }),
    );

    const calcSnap = await Effect.runPromise(wb.snapshot("Calc"));
    expect(calcSnap.get("A1")).toEqual(number(12));
    expect(calcSnap.size).toBe(1);

    const allSnap = await Effect.runPromise(wb.snapshot());
    expect([...allSnap.keys()]).toEqual(["Inputs", "Calc"]);
    expect(allSnap.get("Inputs")?.size).toBe(0);
    expect(allSnap.get("Calc")?.get("A1")).toEqual(number(12));

    await expect(Effect.runPromise(wb.snapshot("Missing"))).rejects.toThrow(
      "Unknown sheet: Missing",
    );
  });

  it("forwards SessionOptions (grid, clock, dateEpoch, maxRangeCells) and custom functions", async () => {
    const wb = await Effect.runPromise(
      createWorkbook(
        {
          Data: { A1: number(2), A2: number(3) },
          Summary: {
            A1: { formula: "=SUM([Data.A:.A])" },
            A2: { formula: "=TODAY()" },
            A3: { formula: "=DOUBLE([Data.A2])" },
            A4: { formula: "=SUM([Data.A1:.B2])" },
          },
        },
        {
          grid: { rows: 2, columns: 2 },
          maxRangeCells: 3,
          dateEpoch: "1970-01-01",
          clock: () => new Date("1970-01-11T00:00:00Z"),
        },
      ).pipe(
        Effect.provide(
          configureFunctions({
            register: {
              DOUBLE: (args) =>
                Effect.succeed(
                  args[0]?._tag === "Number" ? number(args[0].value * 2) : error("#VALUE!"),
                ),
            },
          }),
        ),
      ),
    );

    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(5));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(10));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(6));
    expect(await Effect.runPromise(wb.get("Summary", "A4"))).toEqual(error("#REF!"));
  });

  it("supports empty initialization, pre-parsed ASTs, and validates sheet and cell names", async () => {
    const wb = await Effect.runPromise(workbook());
    expect(await Effect.runPromise(wb.sheets())).toEqual([]);
    await Effect.runPromise(wb.addSheet("Sheet1"));
    await Effect.runPromise(wb.set("Sheet1", "A1", number(7)));
    const ast = parseSync("=A1*3", { currentSheet: "Sheet1" });
    await Effect.runPromise(wb.set("Sheet1", "B1", { formula: ast }));
    expect(await Effect.runPromise(wb.get("Sheet1", "B1"))).toEqual(number(21));

    await expect(Effect.runPromise(workbook(["A", "A"]))).rejects.toThrow("Duplicate sheet name");
    await expect(Effect.runPromise(workbook([""]))).rejects.toThrow("Invalid sheet name");
    await expect(Effect.runPromise(wb.addSheet("Sheet1"))).rejects.toThrow("Duplicate sheet name");
    await expect(Effect.runPromise(wb.addSheet(""))).rejects.toThrow("Invalid sheet name");
    await expect(Effect.runPromise(wb.removeSheet("Nope"))).rejects.toThrow("Unknown sheet: Nope");
    await expect(Effect.runPromise(wb.get("Nope", "A1"))).rejects.toThrow("Unknown sheet: Nope");
    await expect(Effect.runPromise(wb.set("Sheet1", "1A", number(1)))).rejects.toThrow(
      "Invalid cell name",
    );
    await expect(
      Effect.runPromise(wb.set("Sheet1", "A9007199254740992", number(1))),
    ).rejects.toThrow("Invalid cell name");
  });

  it("evaluates cross-sheet 3D range spans using workbook sheet order", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Q1: { A1: number(10), B1: number(1) },
        Q2: { A1: number(20), B1: number(2) },
        Q3: { A1: number(30), B1: number(3) },
        Summary: {
          A1: { formula: "=SUM(['Q1'.A1:'Q3'.A1])" },
          A2: { formula: "=SUM(['Q1'.A1:'Q3'.B1])" },
        },
      }),
    );

    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(60));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(66));

    await Effect.runPromise(wb.set("Q2", "A1", number(25)));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(65));

    await Effect.runPromise(wb.removeSheet("Q2"));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(40));
  });
});
