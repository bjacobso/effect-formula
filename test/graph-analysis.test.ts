import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";
import {
  analyzeFormulaGraph,
  bool,
  configureFunctions,
  FunctionRegistry,
  number,
  parseSync,
  text,
} from "../src/index.js";

describe("formula graph type analysis", () => {
  it("propagates possible result types through forward references", async () => {
    const formulas = new Map([
      ["field:total", parseSync("=[subtotal]+[tax]")],
      ["field:message", parseSync('=IF([flag];[total];"none")')],
      ["field:subtotal", parseSync("=[price]*[quantity]")],
    ]);
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(formulas, {
        "field:price": "Number",
        "field:quantity": "Number",
        "field:tax": "Number",
        "field:flag": "Boolean",
      }),
    );
    expect(graph.formulas.get("field:subtotal")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:total")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:message")).toEqual({
      types: ["Number", "Text"],
      diagnostics: [],
    });
    expect(graph.dependencies.get("field:total")).toEqual(["field:subtotal", "field:tax"]);
    expect(graph.cycles).toEqual([]);
  });

  it("passes possible conversion errors to dependent formulas", async () => {
    const formulas = new Map([
      ["field:subtotal", parseSync("=[price]*2")],
      ["field:total", parseSync("=[subtotal]+1")],
    ]);
    const graph = await Effect.runPromise(analyzeFormulaGraph(formulas, { "field:price": "Text" }));
    expect(graph.formulas.get("field:subtotal")?.types).toEqual(["Error", "Number"]);
    expect(graph.formulas.get("field:total")?.types).toEqual(["Error", "Number"]);
  });

  it("uses a registered function signature across formula dependencies", async () => {
    const profile = configureFunctions({
      register: { DOUBLE: () => Effect.succeed(number(2)) },
      signatures: { DOUBLE: { parameters: ["Value"], returns: "Number" } },
    });
    const graph = await Effect.runPromise(
      Effect.gen(function* () {
        const registry = yield* FunctionRegistry;
        return yield* analyzeFormulaGraph(
          new Map([
            ["field:after", parseSync("=[computed]+1")],
            ["field:computed", parseSync("=DOUBLE([input])")],
          ]),
          { "field:input": "Text" },
          {},
          registry,
        );
      }).pipe(Effect.provide(profile)),
    );
    expect(graph.formulas.get("field:computed")?.types).toEqual(["Number"]);
    expect(graph.formulas.get("field:after")?.types).toEqual(["Number"]);
  });

  it("propagates built-in function types through formula dependencies", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:root", parseSync("=SQRT([length])")],
          ["field:length", parseSync("=LEN([trimmed])")],
          ["field:trimmed", parseSync("=TRIM([name])")],
        ]),
        { "field:name": "Text" },
      ),
    );
    expect(graph.formulas.get("field:trimmed")).toEqual({ types: ["Text"], diagnostics: [] });
    expect(graph.formulas.get("field:length")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:root")).toEqual({ types: ["Number"], diagnostics: [] });
  });

  it("propagates VALUE conversion uncertainty through formula dependencies", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:total", parseSync("=[parsed]+1")],
          ["field:parsed", parseSync("=VALUE([input])")],
        ]),
        { "field:input": "Text" },
      ),
    );
    expect(graph.formulas.get("field:parsed")?.types).toEqual(["Number", "Error"]);
    expect(graph.formulas.get("field:total")?.types).toEqual(["Error", "Number"]);
  });

  it("propagates IFERROR and CHOOSE result categories", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:display", parseSync('=CHOOSE([choice];[safe];"none")')],
          ["field:safe", parseSync("=IFERROR([raw];0)")],
        ]),
        { "field:choice": "Number", "field:raw": ["Number", "Error"] },
      ),
    );
    expect(graph.formulas.get("field:safe")?.types).toEqual(["Number"]);
    expect(graph.formulas.get("field:display")?.types).toEqual(["Error", "Number", "Text"]);
  });

  it("infers SUM over formula cells", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["cell:B1", parseSync("=SUM(A1:A2)")],
          ["cell:A1", parseSync("=2")],
        ]),
        { "cell:A2": "Number" },
      ),
    );
    expect(graph.dependencies.get("cell:B1")).toEqual(["cell:A1", "cell:A2"]);
    expect(graph.formulas.get("cell:B1")?.types).toEqual(["Number"]);
  });

  it("passes grid bounds through range input and type analysis", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([["cell:B1", parseSync("=SUM([.A:.A])")]]),
        { "cell:A1": "Number", "cell:A2": "Number" },
        { grid: { rows: 2, columns: 2 } },
      ),
    );
    expect(graph.dependencies.get("cell:B1")).toEqual(["cell:A1", "cell:A2"]);
    expect(graph.formulas.get("cell:B1")?.types).toEqual(["Number"]);
  });

  it("marks cycle members and propagates their error downstream", async () => {
    const formulas = new Map([
      ["field:after", parseSync("=[a]+1")],
      ["field:a", parseSync("=[b]+1", { captureSpans: true })],
      ["field:b", parseSync("=[a]+1", { captureSpans: true })],
    ]);
    const graph = await Effect.runPromise(analyzeFormulaGraph(formulas, {}));
    expect(graph.cycles).toEqual([["field:a", "field:b"]]);
    expect(graph.formulas.get("field:a")).toEqual({
      types: ["Error"],
      diagnostics: [
        {
          path: "root",
          severity: "definite",
          message: "Cyclic formula dependency",
          span: { start: 1, end: 6 },
        },
      ],
    });
    expect(graph.formulas.get("field:b")?.types).toEqual(["Error"]);
    expect(graph.formulas.get("field:after")?.types).toEqual(["Error"]);
  });

  it("conservatively reports a cycle in a skipped IF branch", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(new Map([["field:self", parseSync("=IF(FALSE();[self];1)")]]), {}),
    );
    expect(graph.cycles).toEqual([["field:self"]]);
    expect(graph.formulas.get("field:self")?.types).toEqual(["Error"]);
  });

  it("reports undeclared inputs and rejects unbounded ranges", async () => {
    const unknown = await Effect.runPromise(
      analyzeFormulaGraph(new Map([["field:total", parseSync("=[missing]+1")]]), {}),
    );
    expect(unknown.formulas.get("field:total")).toEqual({
      types: ["Unknown"],
      diagnostics: [
        { path: "root.left", severity: "possible", message: "No declared type for field:missing" },
      ],
    });
    const unbounded = await Effect.runPromise(
      Effect.result(analyzeFormulaGraph(new Map([["cell:B1", parseSync("=SUM([.A:.A])")]]), {})),
    );
    expect(Result.isFailure(unbounded)).toBe(true);
  });

  it("handles empty graphs and constant formulas", async () => {
    const empty = await Effect.runPromise(analyzeFormulaGraph(new Map(), {}));
    expect(empty.formulas.size).toBe(0);
    expect(empty.dependencies.size).toBe(0);
    expect(empty.cycles).toEqual([]);

    const constants = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:num", parseSync("=42")],
          ["field:pi", parseSync("=PI()")],
        ]),
        {},
      ),
    );
    expect(constants.dependencies.get("field:num")).toEqual([]);
    expect(constants.formulas.get("field:num")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(constants.formulas.get("field:pi")).toEqual({ types: ["Number"], diagnostics: [] });
  });

  it("propagates types through multi-hop diamond dependencies and prefers formula keys over external inputs", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:final", parseSync("=[left]+[right]")],
          ["field:right", parseSync("=[base]*3")],
          ["field:left", parseSync("=[base]+1")],
          ["field:base", parseSync("=[seed]*2")],
        ]),
        {
          "field:seed": "Number",
          // Declared external type must be overridden by the formula with the same key.
          "field:base": "Text",
        },
      ),
    );
    expect(graph.cycles).toEqual([]);
    expect(graph.formulas.get("field:base")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:left")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:right")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("field:final")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.dependencies.get("field:final")).toEqual(["field:left", "field:right"]);
  });

  it("handles whole-row and whole-column ranges with bounds, maxRangeCells, and range cycles", async () => {
    const boundedRow = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["cell:A2", parseSync("=SUM([.1:.1])")],
          ["cell:B1", parseSync("=A1*2")],
        ]),
        { "cell:A1": "Number", "cell:C1": "Text" },
        { grid: { rows: 2, columns: 3 } },
      ),
    );
    expect(boundedRow.dependencies.get("cell:A2")).toEqual(["cell:A1", "cell:B1", "cell:C1"]);
    expect(boundedRow.formulas.get("cell:A2")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(boundedRow.cycles).toEqual([]);

    const unboundedRow = await Effect.runPromise(
      Effect.result(analyzeFormulaGraph(new Map([["cell:A2", parseSync("=SUM([.1:.1])")]]), {})),
    );
    expect(Result.isFailure(unboundedRow)).toBe(true);

    const tooLarge = await Effect.runPromise(
      Effect.result(
        analyzeFormulaGraph(
          new Map([["cell:B1", parseSync("=SUM([.A:.A])")]]),
          {},
          { grid: { rows: 5, columns: 2 }, maxRangeCells: 3 },
        ),
      ),
    );
    expect(Result.isFailure(tooLarge)).toBe(true);

    const selfRangeCycle = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([["cell:A2", parseSync("=SUM([.A:.A])")]]),
        { "cell:A1": "Number" },
        { grid: { rows: 2, columns: 2 } },
      ),
    );
    expect(selfRangeCycle.cycles).toEqual([["cell:A2"]]);
    expect(selfRangeCycle.formulas.get("cell:A2")?.types).toEqual(["Error"]);
  });

  it("propagates types and detects cycles across sheet-qualified formula keys", async () => {
    const graph = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["cell:Summary!C1", parseSync("=[Sales.B1]+['Q1 Sales'.A1]")],
          ["cell:Sales!B1", parseSync("=SUM([.A:.A])", { currentSheet: "Sales" })],
          ["cell:Sales!A1", parseSync("=10", { currentSheet: "Sales" })],
          ["cell:A1", parseSync('="default-sheet"')],
        ]),
        {
          "cell:Sales!A2": "Number",
          "cell:Q1%20Sales!A1": "Number",
        },
        { grid: { rows: 2, columns: 2 } },
      ),
    );
    expect(graph.cycles).toEqual([]);
    expect(graph.dependencies.get("cell:Sales!B1")).toEqual(["cell:Sales!A1", "cell:Sales!A2"]);
    expect(graph.formulas.get("cell:Sales!B1")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(graph.formulas.get("cell:Summary!C1")).toEqual({ types: ["Number"], diagnostics: [] });
    // Default sheet cell:A1 stays isolated from cell:Sales!A1.
    expect(graph.formulas.get("cell:A1")).toEqual({ types: ["Text"], diagnostics: [] });

    const crossSheetCycle = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["cell:Sheet1!A1", parseSync("=[Sheet2.A1]+1")],
          ["cell:Sheet2!A1", parseSync("=[Sheet1.A1]+1")],
        ]),
        {},
      ),
    );
    expect(crossSheetCycle.cycles).toEqual([["cell:Sheet1!A1", "cell:Sheet2!A1"]]);
    expect(crossSheetCycle.formulas.get("cell:Sheet1!A1")?.types).toEqual(["Error"]);
    expect(crossSheetCycle.formulas.get("cell:Sheet2!A1")?.types).toEqual(["Error"]);
  });

  it("respects function profile overrides, untyped overrides, removals, and optional parameters", async () => {
    const profile = configureFunctions({
      register: {
        ABS: () => Effect.succeed(text("overridden")),
        SQRT: () => Effect.succeed(number(1)),
        OPT: () => Effect.succeed(bool(true)),
      },
      signatures: {
        ABS: { parameters: ["Number"], returns: "Text" },
        OPT: { parameters: ["Number"], optionalParameters: ["Text"], returns: "Boolean" },
      },
      remove: ["LEN"],
    });
    const graph = await Effect.runPromise(
      Effect.gen(function* () {
        const registry = yield* FunctionRegistry;
        return yield* analyzeFormulaGraph(
          new Map([
            ["field:absText", parseSync("=ABS([n])")],
            ["field:absDownstream", parseSync("=UPPER([absText])")],
            ["field:untypedOverride", parseSync("=SQRT([n])")],
            ["field:untypedDownstream", parseSync("=[untypedOverride]+1")],
            ["field:removed", parseSync("=LEN([label])")],
            ["field:removedDownstream", parseSync("=[removed]+1")],
            ["field:removedCaught", parseSync("=IFERROR([removed];0)")],
            ["field:opt1", parseSync("=OPT([n])")],
            ["field:opt2", parseSync('=OPT([n];"tag")')],
          ]),
          { "field:n": "Number", "field:label": "Text" },
          {},
          registry,
        );
      }).pipe(Effect.provide(profile)),
    );
    expect(graph.formulas.get("field:absText")).toEqual({ types: ["Text"], diagnostics: [] });
    expect(graph.formulas.get("field:absDownstream")).toEqual({ types: ["Text"], diagnostics: [] });
    expect(graph.formulas.get("field:untypedOverride")).toEqual({
      types: ["Unknown"],
      diagnostics: [],
    });
    expect(graph.formulas.get("field:untypedDownstream")).toEqual({
      types: ["Unknown"],
      diagnostics: [],
    });
    expect(graph.formulas.get("field:removed")?.types).toEqual(["Error"]);
    expect(graph.formulas.get("field:removedDownstream")?.types).toEqual(["Error"]);
    expect(graph.formulas.get("field:removedCaught")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(graph.formulas.get("field:opt1")).toEqual({ types: ["Boolean"], diagnostics: [] });
    expect(graph.formulas.get("field:opt2")).toEqual({ types: ["Boolean"], diagnostics: [] });
  });

  it("narrows non-cyclic lazy branches and conservatively flags cycles in IFERROR and CHOOSE", async () => {
    const lazyDag = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:bad", parseSync('="oops"+1')],
          ["field:good", parseSync("=10")],
          ["field:ifPick", parseSync("=IF(TRUE();[good];[bad])")],
          ["field:choosePick", parseSync("=CHOOSE(2;[bad];[good])")],
          ["field:ifErrorFallback", parseSync("=IFERROR([bad];[good])")],
          ["field:ifErrorLiteral", parseSync("=IFERROR(1;[bad])")],
        ]),
        {},
      ),
    );
    expect(lazyDag.cycles).toEqual([]);
    expect(lazyDag.formulas.get("field:ifPick")).toEqual({ types: ["Number"], diagnostics: [] });
    expect(lazyDag.formulas.get("field:choosePick")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(lazyDag.formulas.get("field:ifErrorFallback")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
    expect(lazyDag.formulas.get("field:ifErrorLiteral")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });

    const lazyCycles = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:ifErrorSelf", parseSync("=IFERROR(1;[ifErrorSelf])")],
          ["field:chooseSelf", parseSync("=CHOOSE(1;10;[chooseSelf])")],
        ]),
        {},
      ),
    );
    expect(lazyCycles.cycles).toEqual([["field:ifErrorSelf"], ["field:chooseSelf"]]);
    expect(lazyCycles.formulas.get("field:ifErrorSelf")?.types).toEqual(["Error"]);
    expect(lazyCycles.formulas.get("field:chooseSelf")?.types).toEqual(["Error"]);
  });

  it("reports indirect, overlapping SCC, and disjoint cycles along with downstream dependents", async () => {
    const overlapping = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:a", parseSync("=[b]+[c]", { captureSpans: true })],
          ["field:b", parseSync("=[a]+1", { captureSpans: true })],
          ["field:c", parseSync("=IFERROR([b];0)", { captureSpans: true })],
          ["field:after", parseSync("=[c]+1")],
          ["field:recovered", parseSync("=IFERROR([c];99)")],
        ]),
        {},
      ),
    );
    expect(overlapping.cycles).toEqual([["field:a", "field:b", "field:c"]]);
    for (const member of ["field:a", "field:b", "field:c"]) {
      const analysis = overlapping.formulas.get(member);
      expect(analysis?.types).toEqual(["Error"]);
      expect(analysis?.diagnostics).toHaveLength(1);
      expect(analysis?.diagnostics[0]?.message).toBe("Cyclic formula dependency");
      expect(analysis?.diagnostics[0]?.span).toBeDefined();
    }
    expect(overlapping.formulas.get("field:after")).toEqual({
      types: ["Error"],
      diagnostics: [],
    });
    expect(overlapping.formulas.get("field:recovered")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });

    const disjoint = await Effect.runPromise(
      analyzeFormulaGraph(
        new Map([
          ["field:x1", parseSync("=[x2]+1")],
          ["field:x2", parseSync("=[x3]+1")],
          ["field:x3", parseSync("=[x1]+1")],
          ["field:y1", parseSync("=[y2]+1")],
          ["field:y2", parseSync("=[y1]+1")],
          ["field:healthy", parseSync("=[input]*2")],
        ]),
        { "field:input": "Number" },
      ),
    );
    expect(disjoint.cycles).toEqual([
      ["field:x1", "field:x2", "field:x3"],
      ["field:y1", "field:y2"],
    ]);
    expect(disjoint.formulas.get("field:healthy")).toEqual({
      types: ["Number"],
      diagnostics: [],
    });
  });
});
