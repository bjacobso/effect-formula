import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import {
  createSession,
  emptyFunctions,
  error,
  evaluate,
  formulaInputs,
  memory,
  number,
  ParseError,
  parseSync,
  rangeKeys,
} from "../src/index.js";

const values = new Map([
  ["cell:Sales!A1", number(2)],
  ["cell:Sales!A2", number(3)],
  ["cell:Sales!B1", number(5)],
  ["cell:Sales!B2", number(7)],
  ["cell:Sales%20West!A1", number(11)],
  ["cell:O'Reilly!A1", number(13)],
]);
const run = (formula: string, grid = { rows: 2, columns: 2 }, maxRangeCells = 10000) =>
  Effect.runPromise(
    evaluate(parseSync(formula), { grid, maxRangeCells }).pipe(
      Effect.provide(memory(values)),
      Effect.provide(emptyFunctions),
    ),
  );

describe("OpenFormula references", () => {
  it("parses qualified, quoted, fixed, and local sheet addresses", () => {
    expect(parseSync("=[Sales.$A$1]")).toEqual({ _tag: "Reference", key: "cell:Sales!A1" });
    expect(parseSync("=['Sales West'.A1]")).toEqual({
      _tag: "Reference",
      key: "cell:Sales%20West!A1",
    });
    expect(parseSync("=['O''Reilly'.A1]")).toEqual({ _tag: "Reference", key: "cell:O'Reilly!A1" });
    expect(parseSync("=['Sales:West]'.A1]")).toEqual({
      _tag: "Reference",
      key: "cell:Sales%3AWest%5D!A1",
    });
    expect(parseSync("=[.A1]", { currentSheet: "Sales" })).toEqual({
      _tag: "Reference",
      key: "cell:Sales!A1",
    });
    expect(parseSync("=A1", { currentSheet: "Sales" })).toEqual({
      _tag: "Reference",
      key: "cell:Sales!A1",
    });
    expect(parseSync("=[order.total]")).toEqual({ _tag: "Reference", key: "field:order.total" });
    expect(parseSync("=[#REF!]")).toEqual({ _tag: "Literal", value: error("#REF!") });
  });

  it("evaluates qualified cell and rectangular ranges", async () => {
    expect(await run("=[Sales.A1]")).toEqual(number(2));
    expect(await run("=SUM([Sales.A1:.B2])")).toEqual(number(17));
    expect(await run("=SUM([Sales.A1:Sales.B2])")).toEqual(number(17));
    expect(await run("=['Sales West'.A1]")).toEqual(number(11));
    expect(await run("=['O''Reilly'.A1]")).toEqual(number(13));
    expect(await run("=[Missing.A1]")).toEqual(error("#REF!"));
  });

  it("expands whole rows and columns only within configured limits", async () => {
    expect(await run("=SUM([Sales.A:.B])")).toEqual(number(17));
    expect(await run("=SUM([Sales.1:.2])")).toEqual(number(17));
    expect(await run("=SUM([Sales.A:.B])", { rows: 2, columns: 2 }, 3)).toEqual(error("#REF!"));
    expect(await run("=SUM([Sales.A:.B])", { rows: 2, columns: 1 })).toEqual(error("#REF!"));
    expect(rangeKeys("column:Sales!A", "column:Sales!B")).toEqual(Option.none());
    expect(rangeKeys("column:Sales!A", "column:Sales!B", 4, { rows: 2, columns: 2 })).toEqual(
      Option.some([
        ["cell:Sales!A1", "cell:Sales!B1"],
        ["cell:Sales!A2", "cell:Sales!B2"],
      ]),
    );
  });

  it("rejects malformed ranges and invalid addresses", () => {
    expect(() => parseSync("=[Sales.A1:.B]")).toThrow("same kind");
    expect(() => parseSync("=[Sales.A1:Costs.B]")).toThrow("same kind");
    expect(() => parseSync("=[Sales.A]")).toThrow("require a range");
    expect(() => parseSync("=[Sales.A0]")).toThrow();
    expect(() => parseSync("=[Sales.A9007199254740992]")).toThrow("Invalid OpenFormula address");
    expect(() => parseSync("=['Open.A1]")).toThrow();
  });

  it("parses cross-sheet 3D range spans in ODF and Excel syntax", () => {
    expect(parseSync("=['Sheet1'.A1:'Sheet3'.B2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!B2",
      endSheet: "Sheet3",
    });
    expect(parseSync("=[Sheet1.A1:Sheet3.B2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!B2",
      endSheet: "Sheet3",
    });
    expect(parseSync("=[$Sheet1.$A$1:$Sheet3.$B$2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!B2",
      endSheet: "Sheet3",
    });
    expect(parseSync("=['Sheet 1'.A1:'Sheet 3'.B2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet%201!A1",
      end: "cell:Sheet%203!B2",
      endSheet: "Sheet 3",
    });
    expect(parseSync("=[.A1:Sheet2.B2]", { currentSheet: "Sheet1" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet2!B2",
      endSheet: "Sheet2",
    });
    expect(parseSync("=[Sheet1.A:Sheet3.B]")).toEqual({
      _tag: "Range",
      start: "column:Sheet1!A",
      end: "column:Sheet3!B",
      endSheet: "Sheet3",
    });
    expect(parseSync("=[Sheet1.1:Sheet3.2]")).toEqual({
      _tag: "Range",
      start: "row:Sheet1!1",
      end: "row:Sheet3!2",
      endSheet: "Sheet3",
    });
    // Same-sheet ranges keep their existing AST shape without endSheet.
    expect(parseSync("=[Sheet1.A1:.B2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet1!B2",
    });
    expect(parseSync("=[Sheet1.A1:Sheet1.B2]")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet1!B2",
    });
    expect("endSheet" in parseSync("=[Sheet1.A1:Sheet1.B2]")).toBe(false);

    // Excel-style 3D spans and sheet-qualified references.
    expect(parseSync("=Sheet1:Sheet3!A1:B2")).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!B2",
      endSheet: "Sheet3",
    });
    expect(parseSync("=Sheet1:Sheet3!$A$1:$B$2", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!B2",
      endSheet: "Sheet3",
    });
    expect(parseSync("=Sheet1:Sheet3!A1", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet1!A1",
      end: "cell:Sheet3!A1",
      endSheet: "Sheet3",
    });
    expect(parseSync("='Sheet 1:Sheet 3'!A1:B2", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet%201!A1",
      end: "cell:Sheet%203!B2",
      endSheet: "Sheet 3",
    });
    expect(parseSync("='Sheet 1':'Sheet 3'!A1:B2", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet%201!A1",
      end: "cell:Sheet%203!B2",
      endSheet: "Sheet 3",
    });
    expect(parseSync("=Q1:Q3!A1:B2", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Q1!A1",
      end: "cell:Q3!B2",
      endSheet: "Q3",
    });
    expect(parseSync("=Sheet1!A1", { dialect: "excel" })).toEqual({
      _tag: "Reference",
      key: "cell:Sheet1!A1",
    });
    expect(parseSync("='Sheet 1'!A1:B2", { dialect: "excel" })).toEqual({
      _tag: "Range",
      start: "cell:Sheet%201!A1",
      end: "cell:Sheet%201!B2",
    });
    // OpenFormula intersection operator remains unaffected.
    expect(parseSync("=(A1:B2)!(B1:C2)")).toEqual({
      _tag: "Binary",
      operator: "!",
      left: { _tag: "Range", start: "cell:A1", end: "cell:B2" },
      right: { _tag: "Range", start: "cell:B1", end: "cell:C2" },
    });
    expect(parseSync("=A1!A1")).toEqual({
      _tag: "Binary",
      operator: "!",
      left: { _tag: "Reference", key: "cell:A1" },
      right: { _tag: "Reference", key: "cell:A1" },
    });
    // Source spans cover the full 3D reference.
    const spanned = parseSync("=SUM(Sheet1:Sheet3!A1:B2)", {
      dialect: "excel",
      captureSpans: true,
    });
    expect(spanned._tag).toBe("Call");
    if (spanned._tag === "Call") {
      expect(
        "=SUM(Sheet1:Sheet3!A1:B2)".slice(spanned.args[0]!.span!.start, spanned.args[0]!.span!.end),
      ).toBe("Sheet1:Sheet3!A1:B2");
    }
  });

  it("expands and evaluates cross-sheet 3D ranges deterministically", async () => {
    const sheetOrder = ["Sheet1", "Sheet2", "Sheet3"];
    const multiValues = new Map([
      ["cell:Sheet1!A1", number(1)],
      ["cell:Sheet1!B1", number(2)],
      ["cell:Sheet1!A2", number(3)],
      ["cell:Sheet1!B2", number(4)],
      ["cell:Sheet2!A1", number(10)],
      ["cell:Sheet2!B1", number(20)],
      ["cell:Sheet2!A2", number(30)],
      ["cell:Sheet2!B2", number(40)],
      ["cell:Sheet3!A1", number(100)],
      ["cell:Sheet3!B1", number(200)],
      ["cell:Sheet3!A2", number(300)],
      ["cell:Sheet3!B2", number(400)],
    ]);
    const eval3d = (
      formula: string,
      opts: {
        sheetOrder?: readonly string[];
        maxRangeCells?: number;
        grid?: { rows: number; columns: number };
        currentSheet?: string;
        dialect?: "openformula" | "excel";
      } = { sheetOrder },
    ) =>
      Effect.runPromise(
        evaluate(
          parseSync(formula, {
            ...(opts.currentSheet ? { currentSheet: opts.currentSheet } : {}),
            ...(opts.dialect ? { dialect: opts.dialect } : {}),
          }),
          {
            ...(opts.sheetOrder ? { sheetOrder: opts.sheetOrder } : {}),
            ...(opts.maxRangeCells !== undefined ? { maxRangeCells: opts.maxRangeCells } : {}),
            ...(opts.grid ? { grid: opts.grid } : {}),
          },
        ).pipe(Effect.provide(memory(multiValues)), Effect.provide(emptyFunctions)),
      );

    // Dependency extraction via rangeKeys and formulaInputs.
    expect(rangeKeys("cell:Sheet1!A1", "cell:Sheet3!A1", 10000, undefined, sheetOrder)).toEqual(
      Option.some([["cell:Sheet1!A1"], ["cell:Sheet2!A1"], ["cell:Sheet3!A1"]]),
    );
    expect(rangeKeys("cell:Sheet3!A1", "cell:Sheet1!A1", 10000, undefined, sheetOrder)).toEqual(
      Option.some([["cell:Sheet1!A1"], ["cell:Sheet2!A1"], ["cell:Sheet3!A1"]]),
    );
    expect(rangeKeys("cell:Sheet1!A1", "cell:Sheet3!A1")).toEqual(Option.none());
    expect(rangeKeys("cell:Sheet1!A1", "cell:Unknown!A1", 10000, undefined, sheetOrder)).toEqual(
      Option.none(),
    );

    const inputs = await Effect.runPromise(
      formulaInputs(parseSync("=SUM(['Sheet1'.A1:'Sheet3'.B2])"), { sheetOrder }),
    );
    expect(inputs).toEqual([
      "cell:Sheet1!A1",
      "cell:Sheet1!B1",
      "cell:Sheet1!A2",
      "cell:Sheet1!B2",
      "cell:Sheet2!A1",
      "cell:Sheet2!B1",
      "cell:Sheet2!A2",
      "cell:Sheet2!B2",
      "cell:Sheet3!A1",
      "cell:Sheet3!B1",
      "cell:Sheet3!A2",
      "cell:Sheet3!B2",
    ]);
    const reversedInputs = await Effect.runPromise(
      formulaInputs(parseSync("=SUM(['Sheet3'.A1:'Sheet1'.B2])"), { sheetOrder }),
    );
    expect(reversedInputs).toEqual(inputs);
    await expect(
      Effect.runPromise(formulaInputs(parseSync("=SUM(['Sheet1'.A1:'Sheet3'.B2])"))),
    ).rejects.toThrow("Cannot expand range");
    await expect(
      Effect.runPromise(
        formulaInputs(parseSync("=SUM(['Sheet1'.A1:'Sheet3'.B2])"), {
          sheetOrder,
          maxRangeCells: 11,
        }),
      ),
    ).rejects.toThrow("Cannot expand range");

    // Evaluation across 3D spans.
    expect(await eval3d("=SUM(['Sheet1'.A1:'Sheet3'.B2])")).toEqual(number(1110));
    expect(await eval3d("=SUM([Sheet1.A1:Sheet3.B2])")).toEqual(number(1110));
    expect(await eval3d("=SUM(Sheet1:Sheet3!A1:B2)")).toEqual(number(1110));
    expect(await eval3d("=SUM(Sheet1:Sheet3!A1:B2)", { sheetOrder, dialect: "excel" })).toEqual(
      number(1110),
    );
    expect(await eval3d("=SUM(Sheet1:Sheet3!A1)", { sheetOrder, dialect: "excel" })).toEqual(
      number(111),
    );
    expect(await eval3d("=SUM([.A1:Sheet2.B2])", { sheetOrder, currentSheet: "Sheet1" })).toEqual(
      number(110),
    );
    expect(await eval3d("=AVERAGE(['Sheet1'.A1:'Sheet3'.B2])")).toEqual(number(92.5));
    expect(await eval3d('=COUNTIF([Sheet1.A1:Sheet3.B2];">=100")')).toEqual(number(4));

    // Reversed sheet order spans the same inclusive sheets.
    expect(await eval3d("=SUM(['Sheet3'.A1:'Sheet1'.B2])")).toEqual(number(1110));
    expect(await eval3d("=SUM(Sheet3:Sheet1!A1:B2)")).toEqual(number(1110));

    // Whole-column and whole-row 3D spans.
    expect(
      await eval3d("=SUM([Sheet1.A:Sheet3.B])", { sheetOrder, grid: { rows: 2, columns: 2 } }),
    ).toEqual(number(1110));
    expect(
      await eval3d("=SUM([Sheet1.1:Sheet3.2])", { sheetOrder, grid: { rows: 2, columns: 2 } }),
    ).toEqual(number(1110));

    // Missing sheetOrder, unknown sheets, or local start without currentSheet -> #REF!.
    expect(await eval3d("=SUM(['Sheet1'.A1:'Sheet3'.B2])", {})).toEqual(error("#REF!"));
    expect(await eval3d("=SUM(['Sheet1'.A1:'Missing'.B2])", { sheetOrder })).toEqual(
      error("#REF!"),
    );
    expect(await eval3d("=SUM(['Missing'.A1:'Sheet3'.B2])", { sheetOrder })).toEqual(
      error("#REF!"),
    );
    expect(await eval3d("=SUM([.A1:Sheet2.B2])", { sheetOrder })).toEqual(error("#REF!"));

    // maxRangeCells is enforced across all spanned sheets (2x2x3 = 12 cells).
    expect(
      await eval3d("=SUM(['Sheet1'.A1:'Sheet3'.B2])", { sheetOrder, maxRangeCells: 12 }),
    ).toEqual(number(1110));
    expect(
      await eval3d("=SUM(['Sheet1'.A1:'Sheet3'.B2])", { sheetOrder, maxRangeCells: 11 }),
    ).toEqual(error("#REF!"));
  });

  it("rejects external IRI sources with explicit ParseError diagnostics", () => {
    const cases = [
      "=['file:///path/doc.ods'#$Sheet1.A1]",
      "=['file:///path/doc.ods'#Sheet1.A1:.B2]",
      "=['https://example.com/book.ods'#$'Sheet 1'.A1]",
      "=[Sheet1.A1:'file:///path/doc.ods'#$Sheet2.B2]",
      "=['file:///path/doc.ods'#NamedRange]",
    ];
    for (const formula of cases) {
      expect(() => parseSync(formula)).toThrow(ParseError);
      expect(() => parseSync(formula)).toThrow("External IRI references are not supported");
    }
  });

  it("rejects subtable locators with explicit ParseError diagnostics without breaking dotted sheet or field names", () => {
    const cases = [
      "=[Sheet1.SubTable.A1]",
      "=[$Sheet1.SubTable.A1]",
      "=['Sheet 1'.'Sub Table'.A1]",
      "=[Table1.A1.B2]",
      "=[.A1.B2]",
      "=[.SubTable.A1]",
      "=[Sheet1.subtable.A1]",
      "=[Sheet1.SubTable.A1:.B2]",
    ];
    for (const formula of cases) {
      expect(() => parseSync(formula)).toThrow(ParseError);
      expect(() => parseSync(formula)).toThrow("Subtable locators are not supported");
    }
    // Quoted sheet names containing dots and dotted field names continue to parse.
    expect(parseSync("=['v1.0'.A1]")).toEqual({ _tag: "Reference", key: "cell:v1.0!A1" });
    expect(parseSync("=[order.total]")).toEqual({ _tag: "Reference", key: "field:order.total" });
  });

  it("tracks local and whole-column dependencies in a named sheet", async () => {
    const session = await Effect.runPromise(
      createSession({ grid: { rows: 2, columns: 2 } }).pipe(
        Effect.provide(memory(new Map())),
        Effect.provide(emptyFunctions),
      ),
    );
    await Effect.runPromise(
      session.update([
        { _tag: "Input", key: "cell:Sales!A1", value: number(2) },
        { _tag: "Input", key: "cell:Sales!A2", value: number(3) },
        { _tag: "Formula", key: "cell:Sales!B1", formula: "=SUM([.A:.A])" },
        { _tag: "Formula", key: "cell:Costs!B1", formula: "=[Sales.A1]*2" },
      ]),
    );
    expect(await Effect.runPromise(session.get("cell:Sales!B1"))).toEqual(number(5));
    const revision = await Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:Sales!A2", value: number(8) }]),
    );
    expect(revision.changed.get("cell:Sales!B1")).toEqual(number(10));
    const crossSheet = await Effect.runPromise(
      session.update([{ _tag: "Input", key: "cell:Sales!A1", value: number(4) }]),
    );
    expect(crossSheet.changed.get("cell:Costs!B1")).toEqual(number(8));
  });
});
