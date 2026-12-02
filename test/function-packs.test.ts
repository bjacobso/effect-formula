import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import {
  configureFunctions,
  emptyFunctions,
  evaluateCore,
  evaluateNamedCorePlain,
  functionPacks,
  memory,
  mergePacks,
  number,
  parseSync,
  pickFunctions,
  text,
} from "../src/core.js";
import { evaluate } from "../src/Engine.js";
import { databasePack } from "../src/functions/database.js";
import { datePack, smallDatePack } from "../src/functions/date.js";
import { financePack } from "../src/functions/finance.js";
import { allFunctionPacks, smallGroupPacks } from "../src/functions/index.js";
import { infoPack } from "../src/functions/info.js";
import { lookupPack } from "../src/functions/lookup.js";
import { mathPack, smallMathPack } from "../src/functions/math.js";
import { statsPack } from "../src/functions/stats.js";
import { smallTextPack, textPack } from "../src/functions/text.js";

describe("composable function packs & core entrypoint", () => {
  it("evaluateCore runs operators, control flow, and core aggregates with zero packs", () => {
    const services = Layer.merge(
      memory(
        new Map([
          ["name:A", number(10)],
          ["name:B", number(20)],
        ]),
      ),
      emptyFunctions,
    );
    const run = (formula: string) =>
      Effect.runSync(
        evaluateCore(parseSync(formula, { dialect: "excel" })).pipe(Effect.provide(services)),
      );

    expect(run("=A + B * 2")).toEqual(number(50));
    expect(run("=IF(A < B, SUM(A, B), 0)")).toEqual(number(30));
    expect(run("=IFERROR(1/0, 42)")).toEqual(number(42));
    // Non-core functions return #NAME? when no pack is registered
    expect(run("=ABS(-5)")).toEqual({ _tag: "Error", code: "#NAME?" });
    expect(run('=UPPER("hi")')).toEqual({ _tag: "Error", code: "#NAME?" });
    expect(run("=IRR(1)")).toEqual({ _tag: "Error", code: "#NAME?" });
  });

  it("functionPacks enables only the opted-in packs", () => {
    const services = Layer.merge(
      memory(new Map([["name:WORD", text("hello")]])),
      functionPacks(textPack, infoPack),
    );
    const run = (formula: string) =>
      Effect.runSync(
        evaluateCore(parseSync(formula, { dialect: "excel" })).pipe(Effect.provide(services)),
      );

    expect(run("=UPPER(WORD)")).toEqual(text("HELLO"));
    expect(run('=ISNUMBER(FIND("ll", WORD))')).toEqual({ _tag: "Boolean", value: true });
    // Math and finance packs were not included
    expect(run("=ROUND(3.14159, 2)")).toEqual({ _tag: "Error", code: "#NAME?" });
    expect(run("=PMT(0.05, 12, 1000)")).toEqual({ _tag: "Error", code: "#NAME?" });
  });

  it("explicitOnly restricts full evaluate() to only the configured packs", () => {
    const services = Layer.merge(memory(new Map()), functionPacks(smallMathPack));
    const run = (formula: string) =>
      Effect.runSync(
        evaluate(parseSync(formula, { dialect: "excel" })).pipe(Effect.provide(services)),
      );

    expect(run("=ROUND(3.14159, 2)")).toEqual(number(3.14));
    // Medium math and text are excluded when explicitOnly: true
    expect(run("=ROUNDUP(3.11, 1)")).toEqual({ _tag: "Error", code: "#NAME?" });
    expect(run('=UPPER("hi")')).toEqual({ _tag: "Error", code: "#NAME?" });
  });

  it("pickFunctions cherry-picks individual functions from a pack", () => {
    const minimalText = pickFunctions(textPack, ["LEN", "SUBSTITUTE", "FIND"]);
    const services = Layer.merge(
      memory(new Map([["name:PERKS", text("remote,gym")]])),
      functionPacks(minimalText, infoPack),
    );
    const run = (formula: string) =>
      Effect.runSync(
        evaluateCore(parseSync(formula, { dialect: "excel" })).pipe(Effect.provide(services)),
      );

    expect(run('=LEN(PERKS) - LEN(SUBSTITUTE(PERKS, ",", "")) + 1')).toEqual(number(2));
    expect(run('=ISNUMBER(FIND("remote", PERKS))')).toEqual({ _tag: "Boolean", value: true });
    // UPPER was not picked
    expect(run("=UPPER(PERKS)")).toEqual({ _tag: "Error", code: "#NAME?" });
  });

  it("mergePacks composes multiple packs cleanly", () => {
    const formPack = mergePacks("form", smallTextPack, smallDatePack, infoPack);
    expect(formPack.names.has("FIND")).toBe(true);
    expect(formPack.names.has("DATE")).toBe(true);
    expect(formPack.names.has("ISNUMBER")).toBe(true);
    expect(formPack.names.has("IRR")).toBe(false);
  });

  it("evaluateNamedCorePlain runs onboarded-style formulas with minimal packs", () => {
    const packs = [textPack, datePack, infoPack];

    expect(
      Effect.runSync(
        evaluateNamedCorePlain(
          '=IF(form.perks="", 0, LEN(form.perks) - LEN(SUBSTITUTE(form.perks, ",", "")) + 1)',
          { "form.perks": ["remote", "gym"] },
          { packs },
        ),
      ),
    ).toBe(2);

    expect(
      Effect.runSync(
        evaluateNamedCorePlain(
          '=TEXT(DATE(LEFT(form.d,4), MID(form.d,6,2), RIGHT(form.d,2)), "mm/dd/yyyy")',
          { "form.d": "2026-07-23" },
          { packs },
        ),
      ),
    ).toBe("07/23/2026");

    // Excluded finance function returns #NAME?
    expect(Effect.runSync(evaluateNamedCorePlain("=PMT(0.05, 12, 1000)", {}, { packs }))).toEqual({
      error: "#NAME?",
    });
  });

  it("configureFunctions supports combining custom functions, packs, and remove", () => {
    const services = Layer.merge(
      memory(new Map()),
      configureFunctions({
        packs: [mathPack],
        explicitOnly: true,
        remove: ["SQRT"],
        register: {
          DOUBLE: (args) =>
            Effect.succeed(args[0]?._tag === "Number" ? number(args[0].value * 2) : number(0)),
        },
      }),
    );
    const run = (formula: string) =>
      Effect.runSync(
        evaluateCore(parseSync(formula, { dialect: "excel" })).pipe(Effect.provide(services)),
      );

    expect(run("=DOUBLE(ROUND(3.6, 0))")).toEqual(number(8));
    expect(run("=SQRT(9)")).toEqual({ _tag: "Error", code: "#NAME?" });
  });

  it("exports all expected domain packs and presets", () => {
    expect(smallGroupPacks.length).toBe(8);
    expect(allFunctionPacks.length).toBe(13);
    expect(lookupPack.names.has("XLOOKUP")).toBe(true);
    expect(statsPack.names.has("SUMIFS")).toBe(true);
    expect(financePack.names.has("IRR")).toBe(true);
    expect(databasePack.names.has("DSUM")).toBe(true);
  });
});
