import { Effect } from "effect";
import {
  type FormulaAnalysisError,
  type FormulaAnalysisOptions,
  formulaInputs,
} from "./Analysis.js";
import type { FunctionRegistryService } from "./Engine.js";
import type { Ast } from "./Parser.js";
import {
  analyzeFormulaTypes,
  type FormulaInputType,
  type FormulaTypeAnalysis,
} from "./TypeAnalysis.js";

export interface FormulaGraphAnalysis {
  readonly formulas: ReadonlyMap<string, FormulaTypeAnalysis>;
  readonly dependencies: ReadonlyMap<string, readonly string[]>;
  readonly cycles: readonly (readonly string[])[];
}

/** Analyze formula results in dependency order, using declared types for non-formula inputs. */
export const analyzeFormulaGraph = (
  formulas: ReadonlyMap<string, Ast>,
  inputTypes: Readonly<Record<string, FormulaInputType>>,
  options: FormulaAnalysisOptions = {},
  registry?: FunctionRegistryService,
): Effect.Effect<FormulaGraphAnalysis, FormulaAnalysisError> =>
  Effect.gen(function* () {
    const sources = new Map(formulas);
    const dependencies = new Map<string, readonly string[]>();
    for (const [key, ast] of sources) dependencies.set(key, yield* formulaInputs(ast, options));

    let nextIndex = 0;
    const indices = new Map<string, number>();
    const lowlinks = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const components: string[][] = [];

    const strongConnect = (key: string): void => {
      const index = nextIndex++;
      indices.set(key, index);
      lowlinks.set(key, index);
      stack.push(key);
      onStack.add(key);

      for (const dependency of dependencies.get(key) ?? []) {
        if (!sources.has(dependency)) continue;
        if (!indices.has(dependency)) {
          strongConnect(dependency);
          lowlinks.set(key, Math.min(lowlinks.get(key)!, lowlinks.get(dependency)!));
        } else if (onStack.has(dependency)) {
          lowlinks.set(key, Math.min(lowlinks.get(key)!, indices.get(dependency)!));
        }
      }

      if (lowlinks.get(key) === index) {
        const component: string[] = [];
        while (stack.length > 0) {
          const member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
          if (member === key) break;
        }
        component.reverse();
        components.push(component);
      }
    };

    for (const key of sources.keys()) if (!indices.has(key)) strongConnect(key);

    const analysisOptions = registry ? { ...options, registry } : options;
    const resolvedTypes: Record<string, FormulaInputType> = { ...inputTypes };
    const results = new Map<string, FormulaTypeAnalysis>();
    const cycles: string[][] = [];

    for (const component of components) {
      const isCycle =
        component.length > 1 ||
        (component.length === 1 && (dependencies.get(component[0]!) ?? []).includes(component[0]!));

      if (isCycle) {
        cycles.push(component);
        for (const key of component) {
          const ast = sources.get(key)!;
          const result: FormulaTypeAnalysis = {
            types: ["Error"],
            diagnostics: [
              {
                path: "root",
                severity: "definite",
                message: "Cyclic formula dependency",
                ...(ast.span ? { span: ast.span } : {}),
              },
            ],
          };
          results.set(key, result);
          resolvedTypes[key] = result.types;
        }
        continue;
      }

      const key = component[0]!;
      const ast = sources.get(key)!;
      const result = yield* analyzeFormulaTypes(ast, resolvedTypes, analysisOptions);
      results.set(key, result);
      resolvedTypes[key] = result.types;
    }

    return { formulas: results, dependencies, cycles };
  });
