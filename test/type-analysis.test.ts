import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  analyzeFormulaTypes,
  blank,
  bool,
  configureFunctions,
  error,
  FunctionRegistry,
  number,
  parseSync,
  scalar,
  toNumber,
  toText,
} from "../src/index.js";

const analyze = (formula: string, types: Parameters<typeof analyzeFormulaTypes>[1] = {}) =>
  Effect.runSync(analyzeFormulaTypes(parseSync(formula), types));

describe("AST type analysis", () => {
  it("infers numeric arithmetic and comparison results", () => {
    expect(
      analyze("=[price]*[quantity]", { "field:price": "Number", "field:quantity": "Number" }),
    ).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=[price]>0", { "field:price": "Number" })).toEqual({
      types: ["Boolean"],
      diagnostics: [],
    });
  });

  it("separates possible text coercion from a definitely invalid literal", () => {
    expect(analyze("=[price]*2", { "field:price": "Text" })).toEqual({
      types: ["Error", "Number"],
      diagnostics: [
        {
          path: "root.left",
          severity: "possible",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze('="12"*2')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('="bad"*2')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.left",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
  });

  it("unions IF branches and diagnoses an invalid condition", () => {
    expect(analyze('=IF([flag];1;"no")', { "field:flag": "Boolean" })).toEqual({
      types: ["Number", "Text"],
      diagnostics: [],
    });
    expect(analyze('=IF([flag];1;"no")', { "field:flag": "Text" })).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Boolean",
        },
      ],
    });
    expect(analyze("=IF([flag];1)", { "field:flag": "Boolean" })).toEqual({
      types: ["Number", "Boolean"],
      diagnostics: [],
    });
    expect(analyze("=IF(FALSE();[missing];42)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
  });

  it("tracks IFERROR's fallback without assuming arithmetic cannot fail", () => {
    expect(analyze("=IFERROR(#N/A;9)")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=IFERROR(1;[missing])")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=IFERROR(1/0;"fallback")')).toEqual({
      types: ["Number", "Text"],
      diagnostics: [],
    });
    expect(analyze('=IFERROR([maybe];"fallback")', { "field:maybe": ["Number", "Error"] })).toEqual(
      {
        types: ["Number", "Text"],
        diagnostics: [],
      },
    );
    expect(analyze("=IFERROR(1)")).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "IFERROR expects 2 arguments" }],
    });
  });

  it("narrows CHOOSE for a literal index and unions dynamic choices", () => {
    expect(analyze("=CHOOSE(2;[missing];42)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=CHOOSE([index];1;"x")', { "field:index": "Number" })).toEqual({
      types: ["Error", "Number", "Text"],
      diagnostics: [],
    });
    expect(analyze("=CHOOSE(3;1;2)")).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root.args[0]", severity: "definite", message: "CHOOSE index is out of range" },
      ],
    });
  });

  it("keeps missing declarations and unsupported functions unknown", () => {
    expect(analyze("=[price]+1")).toEqual({
      types: ["Unknown"],
      diagnostics: [
        { path: "root.left", severity: "possible", message: "No declared type for field:price" },
      ],
    });
    expect(analyze("=CUSTOM([price])", { "field:price": "Number" })).toEqual({
      types: ["Unknown"],
      diagnostics: [],
    });
  });

  it("identifies a range used as a scalar", () => {
    expect(analyze("=A1:A2+1")).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.left",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
  });

  it("checks the signatures of selected built-in functions", () => {
    expect(analyze("=ABS([amount])", { "field:amount": "Number" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=LEN(42)")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=NOT("yes")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Boolean",
        },
      ],
    });
    expect(analyze("=ABS(1;2)")).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "ABS expects 1 argument" }],
    });
  });

  it("analyzes fixed-arity math and text functions", () => {
    expect(analyze("=SQRT(POWER(3;2))")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=EXACT(TRIM(" a ");MID("abc";1;1))')).toEqual({
      types: ["Boolean"],
      diagnostics: [],
    });
    expect(analyze('=MOD("bad";2)')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze('=MID("abc";1)')).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "MID expects 3 arguments" }],
    });
  });

  it("keeps error-inspection results Boolean", () => {
    expect(analyze("=ISERROR(NA())")).toEqual({ types: ["Boolean"], diagnostics: [] });
    expect(analyze("=ISNA(#N/A)")).toEqual({ types: ["Boolean"], diagnostics: [] });
    expect(analyze("=ISNUMBER([value])", { "field:value": ["Number", "Error"] })).toEqual({
      types: ["Boolean"],
      diagnostics: [],
    });
    expect(analyze("=PI()")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=PI(1)")).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "PI expects 0 arguments" }],
    });
  });

  it("analyzes built-ins with optional trailing arguments", () => {
    expect(analyze('=LEFT("hello")')).toEqual({ types: ["Text"], diagnostics: [] });
    expect(analyze('=RIGHT("hello";2)')).toEqual({ types: ["Text"], diagnostics: [] });
    expect(analyze('=FIND("e";"hello";2)')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=ROUND(LOG(100);1)+TRUNC(2.5;0)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=LEFT("hello";"bad")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze('=FIND("e")')).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "FIND expects 2 to 3 arguments" },
      ],
    });
    expect(analyze("=ROUND(1;2;3)")).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "ROUND expects 1 to 2 arguments" },
      ],
    });
  });

  it("analyzes category-dependent conversion and dimension functions", () => {
    expect(analyze("=N(TRUE())")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=N([value])", { "field:value": ["Number", "Error"] })).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze("=T([value])", { "field:value": ["Text", "Error"] })).toEqual({
      types: ["Text", "Error"],
      diagnostics: [],
    });
    expect(analyze('=VALUE("12")')).toEqual({ types: ["Number", "Error"], diagnostics: [] });
    expect(analyze("=VALUE(#N/A)")).toEqual({ types: ["Error"], diagnostics: [] });
    expect(analyze("=ROWS(A1:A3)")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=COLUMNS([values])", { "field:values": "Range" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=ROWS(#N/A)")).toEqual({ types: ["Error"], diagnostics: [] });
    expect(analyze("=N(A1:A2)")).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "A range cannot be used as a scalar",
        },
      ],
    });
    expect(analyze("=T()")).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "T expects 1 argument" }],
    });
  });

  it("analyzes numeric aggregates with direct and referenced conversion rules", () => {
    expect(analyze('=SUM(1;"2";TRUE())')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=SUM("bad")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze("=SUM([amount])", { "field:amount": "Text" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=SUM(A1:A2)", { "cell:A1": "Number", "cell:A2": "Error" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(analyze("=SUM(A1:A2)", { "cell:A1": "Number", "cell:A2": "Text" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=SUM(A1:A2)", { "cell:A1": "Range", "cell:A2": "Number" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(analyze("=SUM([values])", { "field:values": "Range" })).toEqual({
      types: ["Number", "Unknown"],
      diagnostics: [],
    });
    expect(analyze("=SUM(LABEL)", { "name:LABEL": "Text" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(
      Effect.runSync(
        analyzeFormulaTypes(
          parseSync("=SUM(LABEL)"),
          { "name:LABEL": "Text" },
          { compatibility: "hyperformula" },
        ),
      ),
    ).toEqual({
      types: ["Number", "Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "possible",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze('=SEARCH("a";[name])', { "field:name": "Text" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=AVERAGE(A1:A2)", { "cell:A1": "Text", "cell:A2": "Boolean" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(analyze('=COUNT(#N/A;"bad")')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=COUNTA(A1:A2)")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(
      Effect.runSync(
        analyzeFormulaTypes(
          parseSync("=SUM([.A:.A])"),
          { "cell:A1": "Number", "cell:A2": "Number" },
          { grid: { rows: 2, columns: 1 } },
        ),
      ),
    ).toEqual({ types: ["Number"], diagnostics: [] });
  });

  it("uses signatures and removals from the runtime function profile", () => {
    const profile = configureFunctions({
      register: {
        DOUBLE: ([value]) => {
          const converted = toNumber(scalar(value ?? blank));
          return Effect.succeed(
            converted._tag === "Error" ? converted : number(converted.value * 2),
          );
        },
        ABS: ([value]) => Effect.succeed(toText(scalar(value ?? blank))),
        OPTIONAL: (args) =>
          Effect.succeed(args.length >= 1 && args.length <= 2 ? bool(true) : error("#VALUE!")),
      },
      signatures: {
        double: { parameters: ["Number"], returns: "Number" },
        abs: { parameters: ["Text"], returns: "Text" },
        optional: { parameters: ["Number"], optionalParameters: ["Text"], returns: "Boolean" },
      },
      remove: ["LEN"],
    });
    const results = Effect.gen(function* () {
      const registry = yield* FunctionRegistry;
      return [
        yield* analyzeFormulaTypes(
          parseSync("=DOUBLE([amount])"),
          { "field:amount": "Text" },
          registry,
        ),
        yield* analyzeFormulaTypes(parseSync("=ABS(1)"), {}, registry),
        yield* analyzeFormulaTypes(parseSync("=LEN(1)"), {}, registry),
        yield* analyzeFormulaTypes(parseSync('=OPTIONAL(1;"x")'), {}, registry),
        yield* analyzeFormulaTypes(parseSync("=OPTIONAL(1)"), {}, registry),
        yield* analyzeFormulaTypes(parseSync("=OPTIONAL()"), {}, registry),
      ];
    }).pipe(Effect.provide(profile));
    expect(Effect.runSync(results)).toEqual([
      {
        types: ["Error", "Number"],
        diagnostics: [
          {
            path: "root.args[0]",
            severity: "possible",
            message: "Cannot guarantee conversion to Number",
          },
        ],
      },
      { types: ["Text"], diagnostics: [] },
      { types: ["Error"], diagnostics: [] },
      { types: ["Boolean"], diagnostics: [] },
      { types: ["Boolean"], diagnostics: [] },
      {
        types: ["Error"],
        diagnostics: [
          { path: "root", severity: "definite", message: "OPTIONAL expects 1 to 2 arguments" },
        ],
      },
    ]);
  });

  it("analyzes additional Small Group text functions", () => {
    expect(analyze('=PROPER("hello world")')).toEqual({ types: ["Text"], diagnostics: [] });
    expect(analyze('=REPLACE("abcdef";2;3;"XY")')).toEqual({ types: ["Text"], diagnostics: [] });
    expect(analyze('=SUBSTITUTE("a_b_c";"_";":")')).toEqual({ types: ["Text"], diagnostics: [] });
    expect(analyze('=SUBSTITUTE("a_b_c";"_";":";2)')).toEqual({
      types: ["Text"],
      diagnostics: [],
    });
    expect(analyze('=SUBSTITUTE("a_b_c";"_";":";"bad")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[3]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze('=REPLACE("abc";1;2)')).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "REPLACE expects 4 arguments" }],
    });
    expect(analyze('=SUBSTITUTE("a";"b")')).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "SUBSTITUTE expects 3 to 4 arguments" },
      ],
    });
  });

  it("analyzes date and time functions with runtime coercion rules", () => {
    expect(analyze("=NOW()+TODAY()+DATE(2025;1;15)+TIME(12;30;0)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=YEAR("2025-02-28")+MONTH(45000)+DAY("2025-02-28 10:20:30")')).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=HOUR("14:30:05")+MINUTE("08:15")+SECOND(0.5)')).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=WEEKDAY("2025-02-28")')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=WEEKDAY("2025-02-28";2)')).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=YEAR("2025-02-30")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Date",
        },
      ],
    });
    expect(analyze('=HOUR("25:00")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Date or Time",
        },
      ],
    });
    expect(analyze("=YEAR([stamp])", { "field:stamp": "Text" })).toEqual({
      types: ["Number", "Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "possible",
          message: "Cannot guarantee conversion to Date",
        },
      ],
    });
    expect(analyze("=DAY(TRUE())")).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Date",
        },
      ],
    });
    expect(analyze('=WEEKDAY("2025-02-28";"bad")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze("=TODAY(1)")).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "TODAY expects 0 arguments" }],
    });
  });

  it("analyzes financial functions including optional parameters and cashflow sequences", () => {
    expect(analyze("=SLN(1000;100;5)+SYD(1000;100;5;1)+DDB(1000;100;5;1)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=DDB(1000;100;5;1;1.5)")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=FV(0.05;10;-100)+PV(0.05;10;-100;0;1)+PMT(0.05;10;1000)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=NPER(0.05;-100;1000;0;1)+RATE(10;-100;800;0;0;0.1)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(
      analyze("=NPV(0.1;A1:A3)", { "cell:A1": "Number", "cell:A2": "Number", "cell:A3": "Text" }),
    ).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=NPV(0.1)")).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "NPV expects at least 2 arguments" },
      ],
    });
    expect(analyze("=IRR(A1:A2)", { "cell:A1": "Number", "cell:A2": "Number" })).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze("=IRR(A1:A2;0.1)", { "cell:A1": "Number", "cell:A2": "Text" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(analyze('=IRR(A1:A2;"bad")', { "cell:A1": "Number", "cell:A2": "Number" })).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "Cannot guarantee conversion to Number",
        },
      ],
    });
    expect(analyze("=RATE(10;-100)")).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "RATE expects 3 to 6 arguments" },
      ],
    });
  });

  it("analyzes variadic logical functions AND and OR", () => {
    expect(analyze("=AND(TRUE();1;A1:A2)", { "cell:A1": "Number", "cell:A2": "Text" })).toEqual({
      types: ["Boolean"],
      diagnostics: [],
    });
    expect(analyze("=OR(FALSE();A1:A2)", { "cell:A1": "Number", "cell:A2": "Error" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(analyze('=AND("yes")')).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "Cannot guarantee conversion to Boolean",
        },
      ],
    });
    expect(analyze("=OR()")).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "OR expects at least 1 argument" },
      ],
    });
  });

  it("analyzes PRODUCT and dispersion statistics with sample-size requirements", () => {
    expect(analyze("=PRODUCT(A1:A2)", { "cell:A1": "Number", "cell:A2": "Text" })).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=STDEV(1;2)+VAR(1;2)+STDEVP(1)+VARP(1)")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze("=STDEV(1)")).toEqual({ types: ["Error"], diagnostics: [] });
    expect(analyze("=VAR(A1:A2)", { "cell:A1": "Number", "cell:A2": ["Number", "Text"] })).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze("=STDEVP(A1:A2)", { "cell:A1": "Text", "cell:A2": "Boolean" })).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
  });

  it("analyzes conditional aggregates COUNTIF, SUMIF, and AVERAGEIF", () => {
    const cells = {
      "cell:A1": "Text" as const,
      "cell:A2": "Text" as const,
      "cell:B1": "Number" as const,
      "cell:B2": "Number" as const,
    };
    expect(analyze('=COUNTIF(A1:A2;"a")', cells)).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze('=SUMIF(A1:A2;"a";B1:B2)', cells)).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(analyze('=AVERAGEIF(A1:A2;"a";B1:B2)', cells)).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(
      analyze('=AVERAGEIF(A1:A2;"a";B1:B2)', {
        "cell:A1": "Text",
        "cell:A2": "Text",
        "cell:B1": "Text",
        "cell:B2": "Boolean",
      }),
    ).toEqual({ types: ["Error"], diagnostics: [] });
    expect(analyze('=COUNTIF([items];"a")', { "field:items": "Range" })).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[0]",
          severity: "definite",
          message: "COUNTIF expects a cell reference or range",
        },
      ],
    });
    expect(analyze("=SUMIF(A1:A2;B1:B2)", cells)).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "A range cannot be used as a scalar",
        },
      ],
    });
    expect(analyze('=COUNTIF(A1:A2;"a";B1:B2)', cells)).toEqual({
      types: ["Error"],
      diagnostics: [{ path: "root", severity: "definite", message: "COUNTIF expects 2 arguments" }],
    });
  });

  it("analyzes lookup and reference functions INDEX, MATCH, HLOOKUP, and VLOOKUP", () => {
    const table = {
      "cell:A1": "Text" as const,
      "cell:B1": "Number" as const,
      "cell:A2": "Text" as const,
      "cell:B2": "Boolean" as const,
    };
    expect(analyze('=MATCH("a";A1:A2;0)', table)).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze('=MATCH("a";A1:B2;0)', table)).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "MATCH expects a single row or column",
        },
      ],
    });
    expect(analyze('=VLOOKUP("a";A1:B2;2;FALSE())', table)).toEqual({
      types: ["Error", "Number", "Boolean"],
      diagnostics: [],
    });
    expect(analyze('=HLOOKUP("a";A1:B2;1)', table)).toEqual({
      types: ["Error", "Text", "Number"],
      diagnostics: [],
    });
    expect(analyze('=VLOOKUP("a";A1:B2;3)', table)).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[2]",
          severity: "definite",
          message: "VLOOKUP index is out of range",
        },
      ],
    });
    expect(analyze("=INDEX(A1:B2;1;2)", table)).toEqual({ types: ["Number"], diagnostics: [] });
    expect(analyze("=INDEX(A1:B2;1)", table)).toEqual({ types: ["Range"], diagnostics: [] });
    expect(analyze("=INDEX(A1:B2;;2)", table)).toEqual({ types: ["Range"], diagnostics: [] });
    expect(analyze("=INDEX(A1:B2;3;1)", table)).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root", severity: "definite", message: "INDEX position is out of range" },
      ],
    });
    expect(
      analyze("=INDEX(A1:B2;[r];[c])", { ...table, "field:r": "Number", "field:c": "Number" }),
    ).toEqual({
      types: ["Error", "Range", "Text", "Number", "Boolean"],
      diagnostics: [],
    });
  });

  it("analyzes database functions and field specifications", () => {
    const sheet = {
      "cell:A1": "Text" as const,
      "cell:B1": "Text" as const,
      "cell:A2": "Text" as const,
      "cell:B2": "Number" as const,
      "cell:D1": "Text" as const,
      "cell:D2": "Text" as const,
    };
    expect(analyze('=DSUM(A1:B2;"Amount";D1:D2)', sheet)).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze("=DCOUNT(A1:B2;;D1:D2)", sheet)).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze("=DCOUNTA(A1:B2;;D1:D2)", sheet)).toEqual({
      types: ["Number", "Error"],
      diagnostics: [],
    });
    expect(analyze('=DGET(A1:B2;"Amount";D1:D2)', sheet)).toEqual({
      types: ["Error", "Text", "Number"],
      diagnostics: [],
    });
    expect(analyze("=DSUM(A1:B2;;D1:D2)", sheet)).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[1]",
          severity: "definite",
          message: "Invalid database field specification",
        },
      ],
    });
    expect(analyze('=DAVERAGE(A1:B2;"Amount";D1:D1)', sheet)).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root.args[2]",
          severity: "definite",
          message: "DAVERAGE criteria range must have at least 2 rows",
        },
      ],
    });
    expect(analyze('=DMAX(1;"Amount";D1:D2)', sheet)).toEqual({
      types: ["Error"],
      diagnostics: [
        { path: "root.args[0]", severity: "definite", message: "DMAX expects a range" },
      ],
    });
  });

  it("respects function profile overrides and removals for expanded built-ins", () => {
    const profile = configureFunctions({
      register: {
        DATE: () => Effect.succeed(number(0)),
        VLOOKUP: () => Effect.succeed(number(1)),
      },
      signatures: {
        date: { parameters: ["Text"], returns: "Text" },
      },
      remove: ["SUMIF", "PROPER", "DGET"],
    });
    const results = Effect.gen(function* () {
      const registry = yield* FunctionRegistry;
      return [
        yield* analyzeFormulaTypes(parseSync('=DATE("2025-01-01")'), {}, registry),
        yield* analyzeFormulaTypes(parseSync('=VLOOKUP("a";A1:B2;2)'), {}, registry),
        yield* analyzeFormulaTypes(parseSync('=SUMIF(A1:A2;">0")'), {}, registry),
        yield* analyzeFormulaTypes(parseSync('=PROPER("hi")'), {}, registry),
        yield* analyzeFormulaTypes(parseSync('=DGET(A1:B2;"x";D1:D2)'), {}, registry),
      ];
    }).pipe(Effect.provide(profile));
    expect(Effect.runSync(results)).toEqual([
      { types: ["Text"], diagnostics: [] },
      { types: ["Unknown"], diagnostics: [] },
      { types: ["Error"], diagnostics: [] },
      { types: ["Error"], diagnostics: [] },
      { types: ["Error"], diagnostics: [] },
    ]);
  });

  it("recognizes every ODF 1.4 Small Group function in static type analysis", () => {
    const inventory = JSON.parse(
      readFileSync(
        new URL("../conformance/openformula-1.4-inventory.json", import.meta.url),
        "utf8",
      ),
    ) as { groups: readonly { name: string; functions: readonly { name: string }[] }[] };
    const small = inventory.groups.find((group) => group.name === "small")!;
    expect(small.functions.length).toBeGreaterThan(100);
    for (const { name } of small.functions) {
      const result = analyze(`=${name}()`);
      expect(result.types, `${name} should not fall through as Unknown`).not.toEqual(["Unknown"]);
    }
  });
});
