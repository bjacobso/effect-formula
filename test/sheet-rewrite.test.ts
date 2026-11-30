import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { spreadsheet, workbook } from "../src/Adapters.js";
import { type Ast, parseSync } from "../src/Parser.js";
import {
  renameNamedReference,
  renameNamedReferenceInFormula,
  rewriteAst,
  rewriteFormula,
  shiftFormula,
  shiftFormulaCopy,
  type StructuralEdit,
} from "../src/Rewrite.js";
import { blank, error, number } from "../src/Value.js";

describe("rewriteAst & rewriteFormula", () => {
  it("rewrites single-cell and range references on InsertRows", () => {
    const edit: StructuralEdit = { _tag: "InsertRows", index: 2, count: 2 };
    expect(rewriteFormula("=A1+A2+A5", edit)).toBe("=A1+A4+A7");
    expect(rewriteFormula("=$A$1+$A$2+$A$5", edit)).toBe("=A1+A4+A7");
    expect(rewriteFormula("=SUM(A1:A3)", edit)).toBe("=SUM(A1:A5)");
    expect(rewriteFormula("=SUM(A2:A4)", edit)).toBe("=SUM(A4:A6)");
    expect(rewriteFormula("=SUM(A1:A1)", edit)).toBe("=SUM(A1:A1)");
    expect(rewriteFormula("=SUM(B5:A1)", edit)).toBe("=SUM(B7:A1)");
  });

  it("rewrites single-cell and range references on DeleteRows including #REF! and shrinking", () => {
    const edit: StructuralEdit = { _tag: "DeleteRows", index: 2, count: 2 }; // deletes rows 2..3
    expect(rewriteFormula("=A1+A4", edit)).toBe("=A1+A2");
    expect(rewriteFormula("=A2+1", edit)).toBe("=#REF!+1");
    expect(rewriteFormula("=A3*2", edit)).toBe("=#REF!*2");
    expect(rewriteFormula("=SUM(A2:A3)", edit)).toBe("=SUM(#REF!)");
    expect(rewriteFormula("=SUM(A1:A3)", edit)).toBe("=SUM(A1:A1)");
    expect(rewriteFormula("=SUM(A2:A5)", edit)).toBe("=SUM(A2:A3)");
    expect(rewriteFormula("=SUM(A1:A5)", edit)).toBe("=SUM(A1:A3)");
    expect(rewriteFormula("=SUM(A4:A6)", edit)).toBe("=SUM(A2:A4)");
  });

  it("rewrites column references and multi-letter columns on InsertColumns and DeleteColumns", () => {
    const insertCols: StructuralEdit = { _tag: "InsertColumns", index: 2, count: 2 };
    expect(rewriteFormula("=A1+B1+Z1", insertCols)).toBe("=A1+D1+AB1");
    expect(rewriteFormula("=SUM(A1:C5)", insertCols)).toBe("=SUM(A1:E5)");

    const deleteCols: StructuralEdit = { _tag: "DeleteColumns", index: 2, count: 2 }; // deletes B..C
    expect(rewriteFormula("=A1+D1+AA1", deleteCols)).toBe("=A1+B1+Y1");
    expect(rewriteFormula("=B1+C1", deleteCols)).toBe("=#REF!+#REF!");
    expect(rewriteFormula("=SUM(B1:C4)", deleteCols)).toBe("=SUM(#REF!)");
    expect(rewriteFormula("=SUM(A1:C4)", deleteCols)).toBe("=SUM(A1:A4)");
    expect(rewriteFormula("=SUM(C1:E4)", deleteCols)).toBe("=SUM(B1:C4)");
  });

  it("handles whole-row and whole-column ranges only on their matching axis", () => {
    expect(rewriteFormula("=SUM([.2:.4])", { _tag: "InsertRows", index: 3, count: 2 })).toBe(
      "=SUM([.2:.6])",
    );
    expect(rewriteFormula("=SUM([.2:.4])", { _tag: "InsertColumns", index: 1, count: 2 })).toBe(
      "=SUM([.2:.4])",
    );
    expect(rewriteFormula("=SUM([.2:.4])", { _tag: "DeleteRows", index: 2, count: 3 })).toBe(
      "=SUM(#REF!)",
    );
    expect(rewriteFormula("=SUM([.B:.D])", { _tag: "InsertColumns", index: 2, count: 1 })).toBe(
      "=SUM([.C:.E])",
    );
    expect(rewriteFormula("=SUM([.B:.D])", { _tag: "DeleteRows", index: 1, count: 5 })).toBe(
      "=SUM([.B:.D])",
    );
    expect(rewriteFormula("=SUM([.B:.D])", { _tag: "DeleteColumns", index: 2, count: 2 })).toBe(
      "=SUM([.B:.B])",
    );
  });

  it("recursively rewrites Binary, Unary, Call, Intersection (!), and preserves non-cell refs", () => {
    const edit: StructuralEdit = { _tag: "InsertRows", index: 2, count: 1 };
    expect(rewriteFormula("=-(A2%)+IF(B2>0;SUM(A1:B3!A2:C4);[field_x]+MY_NAME)", edit)).toBe(
      "=-(A3%)+IF(B3>0;SUM(A1:B4!A3:C5);[field_x]+MY_NAME)",
    );
    const astWithMissing = parseSync("=IF(A2;;B3)");
    const rewritten = rewriteAst(astWithMissing, edit);
    expect(rewritten).toEqual({
      _tag: "Call",
      name: "IF",
      args: [
        { _tag: "Reference", key: "cell:A3" },
        { _tag: "Missing" },
        { _tag: "Reference", key: "cell:B4" },
      ],
    });
  });

  it("respects sheet scoping for local, cross-sheet, and 3D cross-sheet ranges", () => {
    const editSales: StructuralEdit = { _tag: "InsertRows", sheet: "Sales", index: 2, count: 2 };
    expect(rewriteFormula("=A2+[Sales.B2]+[Costs.C2]", editSales, { currentSheet: "Sales" })).toBe(
      "=[Sales.A4]+[Sales.B4]+[Costs.C2]",
    );

    expect(rewriteFormula("=A2+[Sales.B2]+[Costs.C2]", editSales, { currentSheet: "Costs" })).toBe(
      "=[Costs.A2]+[Sales.B4]+[Costs.C2]",
    );

    // Unqualified AST with explicit currentSheet argument
    const unqualified = parseSync("=A2+[Costs.A2]");
    expect(rewriteAst(unqualified, editSales, "Sales")).toEqual({
      _tag: "Binary",
      operator: "+",
      left: { _tag: "Reference", key: "cell:A4" },
      right: { _tag: "Reference", key: "cell:Costs!A2" },
    });

    // 3D cross-sheet range with sheetOrder
    const sheetOrder = ["Q1", "Q2", "Q3", "Summary"];
    expect(
      rewriteFormula(
        "=SUM(Q1:Q3!A1:B3)",
        { _tag: "InsertRows", sheet: "Q2", index: 2, count: 1 },
        { dialect: "excel", sheetOrder },
      ),
    ).toBe("=SUM('Q1':'Q3'!A1:B4)");

    expect(
      rewriteFormula(
        "=SUM(Q1:Q3!A1:B3)",
        { _tag: "InsertRows", sheet: "Summary", index: 2, count: 1 },
        { dialect: "excel", sheetOrder },
      ),
    ).toBe("=SUM('Q1':'Q3'!A1:B3)");
  });

  it("ignores non-positive counts or invalid indices in rewriteAst", () => {
    const ast = parseSync("=A1+B2");
    expect(rewriteAst(ast, { _tag: "InsertRows", index: 2, count: 0 })).toBe(ast);
    expect(rewriteAst(ast, { _tag: "DeleteRows", index: 0, count: 1 })).toBe(ast);
  });
});

describe("shiftFormulaCopy & shiftFormula", () => {
  it("shifts relative references while preserving $ anchors via sourceFormula spans", () => {
    const formula = "=$A$1+B$2+$C3+D4";
    const ast = parseSync(formula, { captureSpans: true });
    const shifted = shiftFormulaCopy(ast, 2, 3, formula);
    expect(shifted).toEqual(parseSync("=A1+E2+C5+G6"));

    expect(shiftFormula("=SUM($A$1:B$2)+$C3", 1, 2)).toBe("=SUM(A1:D2)+C4");
    expect(shiftFormula("=SUM(Sheet1!$A$1:B2)+Sheet1!C$3", 2, 1, { dialect: "excel" })).toBe(
      "=SUM(Sheet1!A1:C4)+Sheet1!D3",
    );
  });

  it("preserves $ anchors directly encoded in AST keys", () => {
    const ast: Ast = {
      _tag: "Binary",
      operator: "+",
      left: { _tag: "Reference", key: "cell:$A2" },
      right: { _tag: "Reference", key: "cell:B$3" },
    };
    expect(shiftFormulaCopy(ast, 2, 3)).toEqual({
      _tag: "Binary",
      operator: "+",
      left: { _tag: "Reference", key: "cell:$A4" },
      right: { _tag: "Reference", key: "cell:E$3" },
    });

    const anchoredRange: Ast = {
      _tag: "Range",
      start: "cell:$A$1",
      end: "cell:B2",
    };
    expect(shiftFormulaCopy(anchoredRange, 1, 1)).toEqual({
      _tag: "Range",
      start: "cell:$A$1",
      end: "cell:C3",
    });
  });

  it("turns out-of-bounds (< 1) shifts into #REF! error literals", () => {
    expect(shiftFormula("=A1+B2", -1, 0)).toBe("=#REF!+B1");
    expect(shiftFormula("=A1+B2", 0, -1)).toBe("=#REF!+A2");
    expect(shiftFormula("=$A$1+B2", -5, -5)).toBe("=A1+#REF!");
    expect(shiftFormula("=SUM(A2:B3)", -2, 0)).toBe("=SUM(#REF!)");
    expect(shiftFormula("=SUM([.2:.4])", -2, 0)).toBe("=SUM(#REF!)");
    expect(shiftFormula("=SUM([.B:.D])", 0, -2)).toBe("=SUM(#REF!)");
  });

  it("leaves non-cell references untouched and no-ops on zero delta", () => {
    const ast = parseSync("=[price]*TAX+A1");
    expect(shiftFormulaCopy(ast, 0, 0)).toBe(ast);
    expect(shiftFormula("=[price]*TAX+A1", 2, 1)).toBe("=[price]*TAX+B3");
  });
});

describe("spreadsheet structural operations", () => {
  it("inserts rows, shifts cell values, expands ranges, and recalculates immediately", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await Effect.runPromise(
      sheet.set({
        A1: number(10),
        A2: number(20),
        A3: number(30),
        B1: { formula: "=SUM(A1:A3)" },
        B2: { formula: "=A2*2" },
      }),
    );
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(60));
    expect(await Effect.runPromise(sheet.get("B2"))).toEqual(number(40));

    // Insert 2 rows at row 2 -> old row 2..3 shift to row 4..5
    await Effect.runPromise(sheet.insertRows(2, 2));
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(number(10));
    expect(await Effect.runPromise(sheet.get("A2"))).toEqual(blank);
    expect(await Effect.runPromise(sheet.get("A3"))).toEqual(blank);
    expect(await Effect.runPromise(sheet.get("A4"))).toEqual(number(20));
    expect(await Effect.runPromise(sheet.get("A5"))).toEqual(number(30));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(60));
    expect(await Effect.runPromise(sheet.get("B2"))).toEqual(blank);
    expect(await Effect.runPromise(sheet.get("B4"))).toEqual(number(40));

    // Writing into newly inserted A2 updates expanded SUM(A1:A5)
    await Effect.runPromise(sheet.set({ A2: number(5) }));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(65));
  });

  it("deletes rows, shrinks ranges, and turns deleted single-cell targets into #REF!", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await Effect.runPromise(
      sheet.set({
        A1: number(10),
        A2: number(20),
        A3: number(30),
        B1: { formula: "=SUM(A1:A3)" },
        C1: { formula: "=A2*3" },
        D1: { formula: "=A3*4" },
      }),
    );

    await Effect.runPromise(sheet.deleteRows(2));
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(number(10));
    expect(await Effect.runPromise(sheet.get("A2"))).toEqual(number(30));
    expect(await Effect.runPromise(sheet.get("A3"))).toEqual(blank);
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(number(40));
    expect(await Effect.runPromise(sheet.get("C1"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(sheet.get("D1"))).toEqual(number(120));
  });

  it("inserts and deletes columns and rewrites defined name formulas", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await Effect.runPromise(
      sheet.set({
        A1: number(2),
        B1: number(5),
        C1: number(8),
        A2: { formula: "=SUM(A1:C1)" },
        A3: { formula: "=B1+1" },
      }),
    );
    await Effect.runPromise(sheet.defineName("TOTAL", { formula: "=SUM(A1:C1)" }));
    expect(await Effect.runPromise(sheet.getName("TOTAL"))).toEqual(number(15));

    await Effect.runPromise(sheet.insertColumns(2, 1));
    expect(await Effect.runPromise(sheet.get("B1"))).toEqual(blank);
    expect(await Effect.runPromise(sheet.get("C1"))).toEqual(number(5));
    expect(await Effect.runPromise(sheet.get("D1"))).toEqual(number(8));
    expect(await Effect.runPromise(sheet.get("A2"))).toEqual(number(15));
    expect(await Effect.runPromise(sheet.get("A3"))).toEqual(number(6));
    expect(await Effect.runPromise(sheet.getName("TOTAL"))).toEqual(number(15));

    await Effect.runPromise(sheet.set({ B1: number(10) }));
    expect(await Effect.runPromise(sheet.get("A2"))).toEqual(number(25));
    expect(await Effect.runPromise(sheet.getName("TOTAL"))).toEqual(number(25));

    await Effect.runPromise(sheet.deleteColumns(3, 1)); // deletes C (old B=5)
    expect(await Effect.runPromise(sheet.get("A2"))).toEqual(number(20));
    expect(await Effect.runPromise(sheet.get("A3"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(sheet.getName("TOTAL"))).toEqual(number(20));
  });

  it("rejects invalid index or count without mutating state", async () => {
    const sheet = await Effect.runPromise(spreadsheet());
    await Effect.runPromise(sheet.set({ A1: number(42) }));
    await expect(Effect.runPromise(sheet.insertRows(0))).rejects.toThrow("Invalid index");
    await expect(Effect.runPromise(sheet.deleteRows(1, 0))).rejects.toThrow("Invalid count");
    await expect(Effect.runPromise(sheet.insertColumns(-1))).rejects.toThrow("Invalid index");
    await expect(Effect.runPromise(sheet.deleteColumns(1, 1.5))).rejects.toThrow("Invalid count");
    expect(await Effect.runPromise(sheet.get("A1"))).toEqual(number(42));
  });
});

describe("workbook structural operations", () => {
  it("rewrites local and cross-sheet formulas atomically on insertRows and deleteRows", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Sales: {
          A1: number(10),
          A2: number(20),
          A3: number(30),
          B1: { formula: "=SUM(A1:A3)" },
        },
        Costs: {
          A1: number(5),
          A2: number(7),
        },
        Summary: {
          A1: { formula: "=[Sales.B1]-[Costs.A1]" },
          A2: { formula: "=[Sales.A2]*10" },
          A3: { formula: "=SUM([Sales.A1:.A3])" },
        },
      }),
    );

    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(55));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(200));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(60));

    // Insert 1 row at row 2 on Sales -> Sales.A2..A3 shift to A3..A4; Costs untouched
    await Effect.runPromise(wb.insertRows("Sales", 2, 1));
    expect(await Effect.runPromise(wb.get("Sales", "A2"))).toEqual(blank);
    expect(await Effect.runPromise(wb.get("Sales", "A3"))).toEqual(number(20));
    expect(await Effect.runPromise(wb.get("Sales", "A4"))).toEqual(number(30));
    expect(await Effect.runPromise(wb.get("Costs", "A2"))).toEqual(number(7));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(number(200));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(60));

    // Writing into Sales.A2 updates both Sales.B1 and Summary.A1/A3
    await Effect.runPromise(wb.set("Sales", "A2", number(100)));
    expect(await Effect.runPromise(wb.get("Sales", "B1"))).toEqual(number(160));
    expect(await Effect.runPromise(wb.get("Summary", "A1"))).toEqual(number(155));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(160));

    // Deleting row 3 on Sales (which Summary.A2 now targets as Sales.A3) yields #REF!
    await Effect.runPromise(wb.deleteRows("Sales", 3, 1));
    expect(await Effect.runPromise(wb.get("Summary", "A2"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Summary", "A3"))).toEqual(number(140));
  });

  it("handles insertColumns, deleteColumns, and 3D cross-sheet ranges", async () => {
    const wb = await Effect.runPromise(
      workbook({
        Q1: { A1: number(1), B1: number(2) },
        Q2: { A1: number(3), B1: number(4) },
        Q3: { A1: number(5), B1: number(6) },
        Total: {
          A1: { formula: "=SUM([Q1.A1:Q3.B1])" },
          A2: { formula: "=[Q2.B1]*2" },
        },
      }),
    );

    expect(await Effect.runPromise(wb.get("Total", "A1"))).toEqual(number(21));
    expect(await Effect.runPromise(wb.get("Total", "A2"))).toEqual(number(8));

    await Effect.runPromise(wb.insertColumns("Q2", 2, 1));
    expect(await Effect.runPromise(wb.get("Q2", "B1"))).toEqual(blank);
    expect(await Effect.runPromise(wb.get("Q2", "C1"))).toEqual(number(4));
    expect(await Effect.runPromise(wb.get("Total", "A2"))).toEqual(number(8));
    // 3D range expanded from A1:B1 to A1:C1 across Q1..Q3
    expect(await Effect.runPromise(wb.get("Total", "A1"))).toEqual(number(21));

    await Effect.runPromise(wb.deleteColumns("Q2", 3, 1));
    expect(await Effect.runPromise(wb.get("Total", "A2"))).toEqual(error("#REF!"));
    expect(await Effect.runPromise(wb.get("Total", "A1"))).toEqual(number(17));
  });

  it("validates sheet name and structural arguments in workbook", async () => {
    const wb = await Effect.runPromise(workbook(["Data"]));
    await expect(Effect.runPromise(wb.insertRows("Missing", 1))).rejects.toThrow(
      "Unknown sheet: Missing",
    );
    await expect(Effect.runPromise(wb.deleteColumns("Data", 0))).rejects.toThrow("Invalid index");
    await expect(Effect.runPromise(wb.insertColumns("Data", 1, -2))).rejects.toThrow(
      "Invalid count",
    );
  });
});

describe("renameNamedReference & renameNamedReferenceInFormula", () => {
  it("renames dotted named references in AST across Binary, Unary, Call, and Intersection nodes", () => {
    const ast = parseSync(
      '=IF(form.hours>0; -form.hours + SUM((form.hours)!A1:B2; form.hours%); "form.hours" & form.hours_total)',
      { dialect: "openformula" },
    );
    const renamed = renameNamedReference(ast, "form.hours", "form.regular_hours");
    expect(renamed).toEqual(
      parseSync(
        '=IF(form.regular_hours>0; -form.regular_hours + SUM((form.regular_hours)!A1:B2; form.regular_hours%); "form.hours" & form.hours_total)',
        { dialect: "openformula" },
      ),
    );

    const excelAst = parseSync(
      '=IF(FORM.HOURS >= 40, SUM(form.hours, form.hours_total), "form.hours")',
      { dialect: "excel" },
    );
    expect(renameNamedReference(excelAst, "form.hours", "form.regular_hours")).toEqual(
      parseSync(
        '=IF(form.regular_hours >= 40, SUM(form.regular_hours, form.hours_total), "form.hours")',
        { dialect: "excel" },
      ),
    );
  });

  it("never touches longer prefix-matching names, quoted strings, field refs, or cell refs", () => {
    const excelFormula =
      '=IF(form.hours > 0, "form.hours" & " " & form.hours_total, [form.hours] + A1)';
    expect(
      renameNamedReferenceInFormula(excelFormula, "form.hours", "form.regular_hours", {
        dialect: "excel",
      }),
    ).toBe('=IF(form.regular_hours > 0, "form.hours" & " " & form.hours_total, [form.hours] + A1)');

    const odfFormula =
      '=IF(form.hours > 0; "form.hours" & " " & form.hours_total; [form.hours] + A1)';
    expect(
      renameNamedReferenceInFormula(odfFormula, "form.hours", "form.regular_hours", {
        dialect: "openformula",
      }),
    ).toBe('=IF(form.regular_hours > 0; "form.hours" & " " & form.hours_total; [form.hours] + A1)');
  });

  it("matches case-insensitively and preserves exact replacement spelling and surrounding formatting", () => {
    expect(
      renameNamedReferenceInFormula(
        "=  FORM.HOURS  +  Form.Hours  +  otherField  ",
        "form.hours",
        "form.regular_hours",
        { dialect: "excel" },
      ),
    ).toBe("=  form.regular_hours  +  form.regular_hours  +  otherField  ");

    expect(
      renameNamedReferenceInFormula(
        "=IF(FORM.HOURS>0; SUM(form.hours; Form.Hours); 0)",
        "FORM.HOURS",
        "form.regular_hours",
        { dialect: "openformula" },
      ),
    ).toBe("=IF(form.regular_hours>0; SUM(form.regular_hours; form.regular_hours); 0)");
  });

  it("handles multiple occurrences in nested calls, comparisons, concatenation, parentheses, and $$ prefix", () => {
    const excelFormula =
      '=IF(form.hours > 40, "OT: " & ((form.hours) - 40) & " of " & SUM(form.hours, form.bonus), ( FORM.HOURS ) * form.rate)';
    expect(
      renameNamedReferenceInFormula(excelFormula, "form.hours", "form.regular_hours", {
        dialect: "excel",
      }),
    ).toBe(
      '=IF(form.regular_hours > 40, "OT: " & ((form.regular_hours) - 40) & " of " & SUM(form.regular_hours, form.bonus), ( form.regular_hours ) * form.rate)',
    );

    const odfFormula = "=$$form.hours + (form.hours)!A1:B2 + IF(form.hours;;-form.hours)";
    expect(
      renameNamedReferenceInFormula(odfFormula, "form.hours", "form.regular_hours", {
        dialect: "openformula",
      }),
    ).toBe(
      "=$$form.regular_hours + (form.regular_hours)!A1:B2 + IF(form.regular_hours;;-form.regular_hours)",
    );
  });

  it("handles no-op, empty inputs, case-only renames, and unmatched formulas cleanly", () => {
    const ast = parseSync("=form.hours + 1");
    expect(renameNamedReference(ast, "", "form.new")).toBe(ast);
    expect(renameNamedReference(ast, "form.hours", "")).toBe(ast);
    expect(renameNamedReference(ast, "form.hours", "FORM.HOURS")).toBe(ast);

    const formula = "=  form.hours + 1";
    expect(renameNamedReferenceInFormula(formula, "", "form.new")).toBe(formula);
    expect(renameNamedReferenceInFormula(formula, "form.hours", "")).toBe(formula);
    expect(renameNamedReferenceInFormula(formula, "form.hours", "form.hours")).toBe(formula);
    expect(renameNamedReferenceInFormula(formula, "form.other", "form.new")).toBe(formula);
    expect(renameNamedReferenceInFormula(formula, "form.hours", "Form.Hours")).toBe(
      "=  Form.Hours + 1",
    );
  });
});
