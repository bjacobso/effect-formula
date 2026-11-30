import { Effect, Layer, Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
  analyzeFormulaTypes,
  bool,
  emptyFunctions,
  error,
  evaluate,
  memory,
  number,
  parseSync,
  range,
  text,
  typedFormula,
  type Value,
  workbook,
} from "../src/index.js";

const evalFormula = (source: string, cells: ReadonlyMap<string, Value> = new Map()) =>
  Effect.runPromise(
    evaluate(parseSync(source)).pipe(Effect.provide(Layer.merge(memory(cells), emptyFunctions))),
  );

describe("Medium Group & modern lookup/branching integration", () => {
  describe("Lazy branching: IFS, SWITCH, IFNA, XOR", () => {
    it("evaluates IFS lazily without triggering errors in untaken branches", async () => {
      expect(await evalFormula('=IFS(FALSE();1/0;TRUE();"ok";TRUE();1/0)')).toEqual(text("ok"));
      expect(await evalFormula('=IFS(1>2;"a";2>1;"b")')).toEqual(text("b"));
      expect(await evalFormula('=IFS(FALSE();"a";FALSE();"b")')).toEqual(error("#N/A"));
      expect(await evalFormula("=IFS(TRUE())")).toEqual(error("#VALUE!"));
      expect(await evalFormula("=IFS(1/0;1)")).toEqual(error("#DIV/0!"));
    });

    it("evaluates SWITCH lazily with case-insensitive text and default fallback", async () => {
      expect(await evalFormula('=SWITCH("b";"A";1/0;"B";42;"C";1/0)')).toEqual(number(42));
      expect(await evalFormula('=SWITCH(3;1;"one";2;"two";"other")')).toEqual(text("other"));
      expect(await evalFormula('=SWITCH(3;1;"one";2;"two")')).toEqual(error("#N/A"));
      expect(await evalFormula('=SWITCH(1;1;"hit";1/0;"never")')).toEqual(text("hit"));
      expect(await evalFormula("=SWITCH(1;1)")).toEqual(error("#VALUE!"));
    });

    it("evaluates IFNA only on #N/A and preserves other errors", async () => {
      expect(await evalFormula('=IFNA(NA();"fallback")')).toEqual(text("fallback"));
      expect(await evalFormula("=IFNA(42;1/0)")).toEqual(number(42));
      expect(await evalFormula('=IFNA(1/0;"fallback")')).toEqual(error("#DIV/0!"));
    });

    it("evaluates XOR parity across scalars and ranges", async () => {
      const cells = new Map<string, Value>([
        ["cell:A1", bool(true)],
        ["cell:A2", bool(false)],
        ["cell:A3", bool(true)],
        ["cell:A4", text("ignored")],
      ]);
      expect(await evalFormula("=XOR(TRUE();FALSE())")).toEqual(bool(true));
      expect(await evalFormula("=XOR(TRUE();TRUE())")).toEqual(bool(false));
      expect(await evalFormula("=XOR(TRUE();TRUE();TRUE())")).toEqual(bool(true));
      expect(await evalFormula("=XOR(A1:A4)", cells)).toEqual(bool(false));
      expect(await evalFormula("=XOR(A1:A2)", cells)).toEqual(bool(true));
    });
  });

  describe("Lookup & reference: XLOOKUP, ADDRESS, ROW, COLUMN, INDIRECT, OFFSET", () => {
    const table = new Map<string, Value>([
      ["cell:A1", text("Apple")],
      ["cell:A2", text("Banana")],
      ["cell:A3", text("Cherry")],
      ["cell:A4", text("Banana")],
      ["cell:B1", number(10)],
      ["cell:B2", number(20)],
      ["cell:B3", number(30)],
      ["cell:B4", number(40)],
      ["cell:C1", text("Red")],
      ["cell:C2", text("Yellow")],
      ["cell:C3", text("DarkRed")],
      ["cell:C4", text("Green")],
    ]);

    it("evaluates XLOOKUP exact, if_not_found (lazy), match_mode (-1, 1, 2), search_mode (-1), and multi-column return", async () => {
      expect(await evalFormula('=XLOOKUP("Banana";A1:A4;B1:B4)', table)).toEqual(number(20));
      expect(await evalFormula('=XLOOKUP("Banana";A1:A4;B1:B4;;0;-1)', table)).toEqual(number(40));
      expect(await evalFormula('=XLOOKUP("Missing";A1:A4;B1:B4;"none")', table)).toEqual(
        text("none"),
      );
      expect(await evalFormula('=XLOOKUP("Missing";A1:A4;B1:B4)', table)).toEqual(error("#N/A"));
      // Lazy if_not_found when match succeeds
      expect(await evalFormula('=XLOOKUP("Apple";A1:A4;B1:B4;1/0)', table)).toEqual(number(10));
      // Wildcard match_mode = 2
      expect(await evalFormula('=XLOOKUP("Ch*";A1:A4;B1:B4;"";2)', table)).toEqual(number(30));
      expect(await evalFormula('=XLOOKUP("?anana";A1:A4;B1:B4;"";2;-1)', table)).toEqual(
        number(40),
      );
      // Approximate match_mode = -1 (next smaller) and 1 (next larger)
      expect(await evalFormula("=XLOOKUP(25;B1:B4;A1:A4;;-1)", table)).toEqual(text("Banana"));
      expect(await evalFormula("=XLOOKUP(25;B1:B4;A1:A4;;1)", table)).toEqual(text("Cherry"));
      // Multi-column return array
      expect(await evalFormula('=XLOOKUP("Cherry";A1:A4;B1:C4)', table)).toEqual(
        range([[number(30), text("DarkRed")]]),
      );
    });

    it("evaluates ADDRESS in A1 and R1C1 modes with sheet quoting", async () => {
      expect(await evalFormula("=ADDRESS(2;3)")).toEqual(text("$C$2"));
      expect(await evalFormula("=ADDRESS(2;3;2)")).toEqual(text("C$2"));
      expect(await evalFormula("=ADDRESS(2;3;3)")).toEqual(text("$C2"));
      expect(await evalFormula("=ADDRESS(2;3;4)")).toEqual(text("C2"));
      expect(await evalFormula("=ADDRESS(2;3;1;FALSE())")).toEqual(text("R2C3"));
      expect(await evalFormula('=ADDRESS(2;3;1;TRUE();"Sheet1")')).toEqual(text("Sheet1!$C$2"));
      expect(await evalFormula('=ADDRESS(2;3;1;TRUE();"My Sheet")')).toEqual(
        text("'My Sheet'!$C$2"),
      );
    });

    it("evaluates ROW and COLUMN on cells and ranges", async () => {
      expect(await evalFormula("=ROW(C5)", table)).toEqual(number(5));
      expect(await evalFormula("=COLUMN(C5)", table)).toEqual(number(3));
      expect(await evalFormula("=ROW(B2:D4)", table)).toEqual(number(2));
      expect(await evalFormula("=COLUMN(B2:D4)", table)).toEqual(number(2));
    });

    it("evaluates INDIRECT for cells, ranges, R1C1, and ADDRESS composition", async () => {
      expect(await evalFormula('=INDIRECT("B3")', table)).toEqual(number(30));
      expect(await evalFormula('=SUM(INDIRECT("B1:B4"))', table)).toEqual(number(100));
      expect(await evalFormula('=INDIRECT("R3C2";FALSE())', table)).toEqual(number(30));
      expect(await evalFormula("=INDIRECT(ADDRESS(3;2))", table)).toEqual(number(30));
      expect(await evalFormula('=INDIRECT("invalid!!!")', table)).toEqual(error("#REF!"));
    });

    it("evaluates OFFSET for single cell and dynamic ranges", async () => {
      expect(await evalFormula("=OFFSET(A1;2;1)", table)).toEqual(number(30));
      expect(await evalFormula("=SUM(OFFSET(B1;1;0;3;1))", table)).toEqual(number(90));
      expect(await evalFormula("=OFFSET(A1;-1;0)", table)).toEqual(error("#REF!"));
    });
  });

  describe("Wired Medium Math, Text, Date, and Stats through Engine & workbook()", () => {
    it("evaluates representative functions from all 4 Medium modules through parse + evaluate", async () => {
      const cells = new Map<string, Value>([
        ["cell:A1", number(10)],
        ["cell:A2", number(20)],
        ["cell:A3", number(30)],
        ["cell:B1", text("east")],
        ["cell:B2", text("west")],
        ["cell:B3", text("east")],
      ]);
      // MediumMath
      expect(await evalFormula("=ROUNDUP(3.14159;2)")).toEqual(number(3.15));
      expect(await evalFormula("=ROUNDDOWN(3.14159;2)")).toEqual(number(3.14));
      expect(await evalFormula("=FLOOR(7.8;2)")).toEqual(number(6));
      expect(await evalFormula("=CEILING(7.2;2)")).toEqual(number(8));
      expect(await evalFormula("=SIGN(-42)")).toEqual(number(-1));
      expect(await evalFormula("=GCD(24;36)")).toEqual(number(12));
      expect(await evalFormula("=LCM(4;6)")).toEqual(number(12));
      expect(await evalFormula("=COMBIN(5;2)")).toEqual(number(10));
      expect(await evalFormula("=SUMPRODUCT(A1:A3;A1:A3)", cells)).toEqual(number(1400));

      // MediumText
      expect(await evalFormula('=CONCATENATE("Hello";" ";"World")')).toEqual(text("Hello World"));
      expect(await evalFormula('=SEARCH("wor*";"Hello World")')).toEqual(number(7));
      expect(await evalFormula('=TEXT(1234.5;"#,##0.00")')).toEqual(text("1,234.50"));
      expect(await evalFormula("=DOLLAR(1234.56;2)")).toEqual(text("$1,234.56"));
      expect(await evalFormula('=NUMBERVALUE("1.234,50";",";".")')).toEqual(number(1234.5));

      // MediumDate
      expect(await evalFormula('=DAYS("2025-03-01";"2025-02-01")')).toEqual(number(28));
      expect(await evalFormula('=EDATE("2025-01-31";1)')).toEqual(
        await evalFormula("=DATE(2025;2;28)"),
      );
      expect(await evalFormula('=EOMONTH("2024-02-10";0)')).toEqual(
        await evalFormula("=DATE(2024;2;29)"),
      );
      expect(await evalFormula('=NETWORKDAYS("2025-01-06";"2025-01-10")')).toEqual(number(5));

      // MediumStats
      expect(await evalFormula("=MEDIAN(A1:A3)", cells)).toEqual(number(20));
      expect(await evalFormula('=SUMIFS(A1:A3;B1:B3;"east")', cells)).toEqual(number(40));
      expect(await evalFormula('=COUNTIFS(B1:B3;"east";A1:A3;">15")', cells)).toEqual(number(1));
      expect(await evalFormula('=AVERAGEIFS(A1:A3;B1:B3;"east")', cells)).toEqual(number(20));
      expect(await evalFormula('=MAXIFS(A1:A3;B1:B3;"east")', cells)).toEqual(number(30));
      expect(await evalFormula('=MINIFS(A1:A3;B1:B3;"east")', cells)).toEqual(number(10));
    });

    it("works end-to-end inside workbook() with reactive updates", async () => {
      const wb = await Effect.runPromise(workbook(["Sales"]));
      await Effect.runPromise(
        wb.setMany({
          Sales: {
            A1: text("North"),
            A2: text("South"),
            A3: text("North"),
            B1: number(100),
            B2: number(250),
            B3: number(150),
            C1: { formula: '=SUMIFS(B1:B3;A1:A3;"North")' },
            C2: { formula: '=XLOOKUP("South";A1:A3;B1:B3;0)' },
            C3: { formula: '=IFS(C1>=200;"High";TRUE();"Low")' },
          },
        }),
      );
      expect(await Effect.runPromise(wb.get("Sales", "C1"))).toEqual(number(250));
      expect(await Effect.runPromise(wb.get("Sales", "C2"))).toEqual(number(250));
      expect(await Effect.runPromise(wb.get("Sales", "C3"))).toEqual(text("High"));

      await Effect.runPromise(wb.set("Sales", "B1", number(10)));
      expect(await Effect.runPromise(wb.get("Sales", "C1"))).toEqual(number(160));
      expect(await Effect.runPromise(wb.get("Sales", "C3"))).toEqual(text("Low"));
    });
  });

  describe("TypeAnalysis for Medium & modern functions", () => {
    it("infers accurate types without Unknown for wired Medium functions", async () => {
      const inputs = {
        "cell:A1": "Number",
        "cell:A2": "Number",
        "cell:B1": "Text",
        "cell:B2": "Text",
        "field:x": "Number",
        "field:s": "Text",
        "field:flag": "Boolean",
      } as const;

      const cases: readonly (readonly [string, readonly string[]])[] = [
        ["=ROUNDUP([x];2)", ["Number"]],
        ["=CEILING([x];5)", ["Number"]],
        ["=SIGN([x])", ["Number"]],
        ['=CONCATENATE([s];"!")', ["Text"]],
        ['=SEARCH("a";[s])', ["Number"]],
        ['=TEXT([x];"0.00")', ["Text"]],
        ["=EDATE([x];3)", ["Number"]],
        ["=DAYS(A2;A1)", ["Number"]],
        ["=MEDIAN(A1:A2)", ["Number"]],
        ['=SUMIFS(A1:A2;B1:B2;"ok")', ["Number"]],
        ['=COUNTIFS(B1:B2;"ok")', ["Number"]],
        ["=XOR([flag];TRUE())", ["Boolean"]],
        ['=IFS([flag];"yes";TRUE();"no")', ["Text"]],
        ['=SWITCH([x];1;"one";2;"two";"many")', ["Text"]],
        ["=IFNA(XLOOKUP([s];B1:B2;A1:A2);0)", ["Number", "Error"]],
        ["=ADDRESS(1;2)", ["Text"]],
        ["=ROW(A1)", ["Number"]],
        ["=COLUMN(B2)", ["Number"]],
      ];

      for (const [formula, expected] of cases) {
        const analysis = await Effect.runPromise(analyzeFormulaTypes(parseSync(formula), inputs));
        expect(analysis.types, formula).toEqual(expected);
      }
    });
  });

  describe("TypedFormula strict checker & builder for everyday Medium functions", () => {
    const f = typedFormula(
      {
        x: Schema.Number,
        y: Schema.Number,
        label: Schema.String,
        flag: Schema.Boolean,
      },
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

    const env = memory(
      new Map<string, Value>([
        ["field:x", number(3.14)],
        ["field:y", number(45000)],
        ["field:label", text("Hello World")],
        ["field:flag", bool(true)],
        ["cell:A1", text("alpha")],
        ["cell:A2", text("beta")],
        ["cell:B1", number(10)],
        ["cell:B2", number(20)],
      ]),
    );

    it("passes strict checking and evaluates everyday Medium formulas", async () => {
      const checks: readonly (readonly [
        string,
        typeof Schema.Number | typeof Schema.String | typeof Schema.Boolean,
        Value,
      ])[] = [
        ["=ROUNDUP([x];1)", Schema.Number, number(3.2)],
        ["=ROUNDDOWN([x];1)", Schema.Number, number(3.1)],
        ["=FLOOR([x];1)", Schema.Number, number(3)],
        ["=CEILING([x];1)", Schema.Number, number(4)],
        ["=SIGN([x])", Schema.Number, number(1)],
        ['=CONCATENATE([label];"!")', Schema.String, text("Hello World!")],
        ['=SEARCH("world";[label])', Schema.Number, number(7)],
        ['=IFS([flag];"yes";TRUE();"no")', Schema.String, text("yes")],
        ['=SWITCH([label];"Hello World";1;0)', Schema.Number, number(1)],
        ["=IFNA(NA();99)", Schema.Number, number(99)],
        ["=XOR([flag];FALSE())", Schema.Boolean, bool(true)],
        ["=MEDIAN(B1:B2)", Schema.Number, number(15)],
        ['=SUMIFS(B1:B2;A1:A2;"alpha")', Schema.Number, number(10)],
        ['=COUNTIFS(A1:A2;"beta")', Schema.Number, number(1)],
        ['=AVERAGEIFS(B1:B2;A1:A2;"beta")', Schema.Number, number(20)],
        ['=XLOOKUP("beta";A1:A2;B1:B2;0)', Schema.Number, number(20)],
        ["=EDATE([y];1)", Schema.Number, await evalFormula("=EDATE(45000;1)")],
        ["=EOMONTH([y];0)", Schema.Number, await evalFormula("=EOMONTH(45000;0)")],
        ["=DAYS([y]+10;[y])", Schema.Number, number(10)],
        ['=TEXT([x];"0.0")', Schema.String, text("3.1")],
      ];

      for (const [source, schema, expected] of checks) {
        const ast = f.parse(source);
        const result = f.check(ast, schema);
        expect(result.passed, `${source}: ${JSON.stringify(result.diagnostics)}`).toBe(true);
        const value = await Effect.runPromise(f.evaluate(ast).pipe(Effect.provide(env)));
        expect(value, source).toEqual(expected);
      }
    });

    it("supports typed builder methods for everyday Medium functions", async () => {
      const built = f.ifNa(
        f.xlookup(f.text("beta"), f.cellRange("A1", "A2"), f.range("B1", "B2")),
        f.roundUp(f.median(f.range("B1", "B2")), f.number(0)),
      );
      expect(f.check(built.ast, Schema.Number).passed).toBe(true);
      expect(await Effect.runPromise(f.evaluate(built.ast).pipe(Effect.provide(env)))).toEqual(
        number(20),
      );

      const formatted = f.concatenate(f.formatText(f.ref("x"), f.text("0.0")), f.text(" units"));
      expect(f.check(formatted.ast, Schema.String).passed).toBe(true);
      expect(await Effect.runPromise(f.evaluate(formatted.ast).pipe(Effect.provide(env)))).toEqual(
        text("3.1 units"),
      );
    });
  });
});
