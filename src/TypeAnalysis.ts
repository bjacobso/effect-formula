import { Effect, Option } from "effect";
import type { FormulaAnalysisOptions } from "./Analysis.js";
import {
  type FunctionRegistryService,
  isNamedValue,
  offsetReferenceKeys,
  rangeKeys,
  referenceKeys,
} from "./Engine.js";
import type { FormulaType, FunctionSignature } from "./FunctionSignature.js";
import type { Ast, SourceSpan } from "./Parser.js";
import { isError, toBoolean, toNumber } from "./Value.js";

const builtInSignatures: Readonly<Record<string, FunctionSignature>> = {
  ABS: { parameters: ["Number"], returns: "Number" },
  ACOS: { parameters: ["Number"], returns: "Number" },
  ACOSH: { parameters: ["Number"], returns: "Number" },
  ACOT: { parameters: ["Number"], returns: "Number" },
  ACOTH: { parameters: ["Number"], returns: "Number" },
  ADDRESS: {
    parameters: ["Number", "Number"],
    optionalParameters: ["Number", "Boolean", "Text"],
    returns: "Text",
  },
  ASIN: { parameters: ["Number"], returns: "Number" },
  ASINH: { parameters: ["Number"], returns: "Number" },
  ATAN: { parameters: ["Number"], returns: "Number" },
  ATAN2: { parameters: ["Number", "Number"], returns: "Number" },
  ATANH: { parameters: ["Number"], returns: "Number" },
  CEILING: { parameters: ["Number"], optionalParameters: ["Number", "Number"], returns: "Number" },
  CHAR: { parameters: ["Number"], returns: "Text" },
  CLEAN: { parameters: ["Text"], returns: "Text" },
  CODE: { parameters: ["Text"], returns: "Number" },
  COMBIN: { parameters: ["Number", "Number"], returns: "Number" },
  CORREL: { parameters: ["Value", "Value"], returns: "Number" },
  COS: { parameters: ["Number"], returns: "Number" },
  COSH: { parameters: ["Number"], returns: "Number" },
  COT: { parameters: ["Number"], returns: "Number" },
  COVAR: { parameters: ["Value", "Value"], returns: "Number" },
  CSC: { parameters: ["Number"], returns: "Number" },
  DATE: { parameters: ["Number", "Number", "Number"], returns: "Number" },
  DATEDIF: { parameters: ["Value", "Value", "Text"], returns: "Number" },
  DATEVALUE: { parameters: ["Text"], returns: "Number" },
  DAYS: { parameters: ["Value", "Value"], returns: "Number" },
  DAYS360: { parameters: ["Value", "Value"], optionalParameters: ["Boolean"], returns: "Number" },
  DDB: {
    parameters: ["Number", "Number", "Number", "Number"],
    optionalParameters: ["Number"],
    returns: "Number",
  },
  DEGREES: { parameters: ["Number"], returns: "Number" },
  DOLLAR: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Text" },
  EDATE: { parameters: ["Value", "Number"], returns: "Number" },
  EOMONTH: { parameters: ["Value", "Number"], returns: "Number" },
  EVEN: { parameters: ["Number"], returns: "Number" },
  EXACT: { parameters: ["Text", "Text"], returns: "Boolean" },
  EXP: { parameters: ["Number"], returns: "Number" },
  FACT: { parameters: ["Number"], returns: "Number" },
  FIND: { parameters: ["Text", "Text"], optionalParameters: ["Number"], returns: "Number" },
  FIXED: { parameters: ["Number"], optionalParameters: ["Number", "Boolean"], returns: "Text" },
  FLOOR: { parameters: ["Number"], optionalParameters: ["Number", "Number"], returns: "Number" },
  FORECAST: { parameters: ["Number", "Value", "Value"], returns: "Number" },
  FV: {
    parameters: ["Number", "Number", "Number"],
    optionalParameters: ["Number", "Number"],
    returns: "Number",
  },
  INT: { parameters: ["Number"], returns: "Number" },
  INTERCEPT: { parameters: ["Value", "Value"], returns: "Number" },
  ISBLANK: { parameters: ["Value"], returns: "Boolean" },
  ISERR: { parameters: ["Value"], returns: "Boolean" },
  ISERROR: { parameters: ["Value"], returns: "Boolean" },
  ISLOGICAL: { parameters: ["Value"], returns: "Boolean" },
  ISNA: { parameters: ["Value"], returns: "Boolean" },
  ISNONTEXT: { parameters: ["Value"], returns: "Boolean" },
  ISNUMBER: { parameters: ["Value"], returns: "Boolean" },
  ISOWEEKNUM: { parameters: ["Value"], returns: "Number" },
  ISTEXT: { parameters: ["Value"], returns: "Boolean" },
  LARGE: { parameters: ["Value", "Number"], returns: "Number" },
  LEFT: { parameters: ["Text"], optionalParameters: ["Number"], returns: "Text" },
  LEN: { parameters: ["Text"], returns: "Number" },
  LN: { parameters: ["Number"], returns: "Number" },
  LOG: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  LOG10: { parameters: ["Number"], returns: "Number" },
  LOWER: { parameters: ["Text"], returns: "Text" },
  MID: { parameters: ["Text", "Number", "Number"], returns: "Text" },
  MOD: { parameters: ["Number", "Number"], returns: "Number" },
  MROUND: { parameters: ["Number", "Number"], returns: "Number" },
  NA: { parameters: [], returns: "Error" },
  NETWORKDAYS: {
    parameters: ["Value", "Value"],
    optionalParameters: ["Value"],
    returns: "Number",
  },
  NOT: { parameters: ["Boolean"], returns: "Boolean" },
  NOW: { parameters: [], returns: "Number" },
  NPER: {
    parameters: ["Number", "Number", "Number"],
    optionalParameters: ["Number", "Number"],
    returns: "Number",
  },
  NUMBERVALUE: {
    parameters: ["Value"],
    optionalParameters: ["Text", "Text"],
    returns: "Number",
  },
  ODD: { parameters: ["Number"], returns: "Number" },
  PERCENTILE: { parameters: ["Value", "Number"], returns: "Number" },
  PERMUT: { parameters: ["Number", "Number"], returns: "Number" },
  PI: { parameters: [], returns: "Number" },
  PMT: {
    parameters: ["Number", "Number", "Number"],
    optionalParameters: ["Number", "Number"],
    returns: "Number",
  },
  POWER: { parameters: ["Number", "Number"], returns: "Number" },
  PROPER: { parameters: ["Text"], returns: "Text" },
  PV: {
    parameters: ["Number", "Number", "Number"],
    optionalParameters: ["Number", "Number"],
    returns: "Number",
  },
  QUARTILE: { parameters: ["Value", "Number"], returns: "Number" },
  QUOTIENT: { parameters: ["Number", "Number"], returns: "Number" },
  RADIANS: { parameters: ["Number"], returns: "Number" },
  RAND: { parameters: [], returns: "Number" },
  RANDBETWEEN: { parameters: ["Number", "Number"], returns: "Number" },
  RANK: { parameters: ["Number", "Value"], optionalParameters: ["Number"], returns: "Number" },
  RATE: {
    parameters: ["Number", "Number", "Number"],
    optionalParameters: ["Number", "Number", "Number"],
    returns: "Number",
  },
  REPLACE: { parameters: ["Text", "Number", "Number", "Text"], returns: "Text" },
  REPT: { parameters: ["Text", "Number"], returns: "Text" },
  RIGHT: { parameters: ["Text"], optionalParameters: ["Number"], returns: "Text" },
  ROUND: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  ROUNDDOWN: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  ROUNDUP: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  SEARCH: { parameters: ["Text", "Text"], optionalParameters: ["Number"], returns: "Number" },
  SEC: { parameters: ["Number"], returns: "Number" },
  SIGN: { parameters: ["Number"], returns: "Number" },
  SIN: { parameters: ["Number"], returns: "Number" },
  SINH: { parameters: ["Number"], returns: "Number" },
  SLN: { parameters: ["Number", "Number", "Number"], returns: "Number" },
  SLOPE: { parameters: ["Value", "Value"], returns: "Number" },
  SMALL: { parameters: ["Value", "Number"], returns: "Number" },
  SQRT: { parameters: ["Number"], returns: "Number" },
  SQRTPI: { parameters: ["Number"], returns: "Number" },
  SUBSTITUTE: {
    parameters: ["Text", "Text", "Text"],
    optionalParameters: ["Number"],
    returns: "Text",
  },
  SYD: { parameters: ["Number", "Number", "Number", "Number"], returns: "Number" },
  TAN: { parameters: ["Number"], returns: "Number" },
  TANH: { parameters: ["Number"], returns: "Number" },
  TEXT: { parameters: ["Value", "Text"], returns: "Text" },
  TIME: { parameters: ["Number", "Number", "Number"], returns: "Number" },
  TIMEVALUE: { parameters: ["Text"], returns: "Number" },
  TODAY: { parameters: [], returns: "Number" },
  TRIM: { parameters: ["Text"], returns: "Text" },
  TRUNC: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  UNICHAR: { parameters: ["Number"], returns: "Text" },
  UNICODE: { parameters: ["Text"], returns: "Number" },
  UPPER: { parameters: ["Text"], returns: "Text" },
  WEEKNUM: { parameters: ["Value"], optionalParameters: ["Number"], returns: "Number" },
  WORKDAY: { parameters: ["Value", "Number"], optionalParameters: ["Value"], returns: "Number" },
  YEARFRAC: {
    parameters: ["Value", "Value"],
    optionalParameters: ["Number"],
    returns: "Number",
  },
};

const datePartFunctions = new Set(["DAY", "HOUR", "MINUTE", "MONTH", "SECOND", "WEEKDAY", "YEAR"]);
const timePartFunctions = new Set(["HOUR", "MINUTE", "SECOND"]);
const databaseFunctions = new Set([
  "DAVERAGE",
  "DCOUNT",
  "DCOUNTA",
  "DGET",
  "DMAX",
  "DMIN",
  "DPRODUCT",
  "DSTDEV",
  "DSTDEVP",
  "DSUM",
  "DVAR",
  "DVARP",
]);
const numberSequenceMinCount: Readonly<Record<string, number>> = {
  SUM: 0,
  SUMSQ: 0,
  MIN: 0,
  MAX: 0,
  PRODUCT: 0,
  AVERAGE: 1,
  STDEVP: 1,
  VARP: 1,
  STDEV: 2,
  VAR: 2,
  GCD: 1,
  LCM: 1,
  MEDIAN: 1,
  MODE: 1,
  AVEDEV: 1,
  GEOMEAN: 1,
  HARMEAN: 1,
};

function isValidDateText(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  if (hour >= 24 || minute >= 60 || second >= 60) return false;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

function isValidTimeText(value: string): boolean {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return false;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  return hour < 24 && minute < 60 && second < 60;
}
export interface TypeDiagnostic {
  readonly path: string;
  readonly severity: "definite" | "possible";
  readonly message: string;
  readonly span?: SourceSpan;
}
export interface FormulaTypeAnalysis {
  /** Possible result categories. Numeric overflow and other value-dependent errors are not enumerated. */
  readonly types: readonly FormulaType[];
  readonly diagnostics: readonly TypeDiagnostic[];
}
export type FormulaInputType = FormulaType | readonly FormulaType[];
export interface TypeAnalysisOptions extends FormulaAnalysisOptions {
  readonly registry?: FunctionRegistryService;
}

/** Analyze supported AST operations against host-declared reference types. */
export const analyzeFormulaTypes = (
  ast: Ast,
  inputTypes: Readonly<Record<string, FormulaInputType>>,
  config: FunctionRegistryService | TypeAnalysisOptions = {},
  legacyOptions: FormulaAnalysisOptions = {},
): Effect.Effect<FormulaTypeAnalysis> =>
  Effect.sync(() => {
    const registry = "functions" in config ? config : config.registry;
    const options = "functions" in config ? legacyOptions : config;
    const diagnostics: TypeDiagnostic[] = [];
    const report = (
      node: Ast,
      path: string,
      severity: TypeDiagnostic["severity"],
      message: string,
    ): void => {
      diagnostics.push({ path, severity, message, ...(node.span ? { span: node.span } : {}) });
    };
    const unique = (types: readonly FormulaType[]): readonly FormulaType[] => [...new Set(types)];
    const referenceTypes = (key: string, node: Ast, path: string): readonly FormulaType[] => {
      const declared = Option.fromNullishOr(inputTypes[key]);
      if (Option.isSome(declared))
        return typeof declared.value === "string" ? [declared.value] : declared.value;
      report(node, path, "possible", `No declared type for ${key}`);
      return ["Unknown"];
    };
    const knownBoolean = (node: Ast): Option.Option<boolean> => {
      if (node._tag === "Literal") {
        const converted = toBoolean(node.value, options.compatibility);
        return isError(converted) ? Option.none() : Option.some(converted.value);
      }
      if (
        node._tag === "Call" &&
        node.args.length === 0 &&
        (node.name === "TRUE" || node.name === "FALSE") &&
        !registry?.disabled?.has(node.name) &&
        !registry?.functions.has(node.name)
      )
        return Option.some(node.name === "TRUE");
      return Option.none();
    };
    const conversion = (
      node: Ast,
      types: readonly FormulaType[],
      target: "Number" | "Boolean" | "Text",
      path: string,
    ): readonly FormulaType[] => {
      const result: FormulaType[] = [];
      let possible = false;
      let definite = false;
      for (const type of types) {
        if (type === "Error" || type === "Unknown") {
          result.push(type);
        } else if (type === "Range") {
          result.push("Error");
          definite = true;
        } else if (target === "Boolean" && type === "Text") {
          if (options.compatibility === "hyperformula") {
            if (node._tag === "Literal" && node.value._tag === "Text") {
              if (isError(toBoolean(node.value, options.compatibility))) {
                result.push("Error");
                definite = true;
              } else result.push("Boolean");
            } else {
              result.push("Boolean", "Error");
              possible = true;
            }
          } else {
            result.push("Error");
            definite = true;
          }
        } else if (target === "Number" && type === "Text") {
          if (node._tag === "Literal" && node.value._tag === "Text") {
            if (isError(toNumber(node.value, options.compatibility))) {
              result.push("Error");
              definite = true;
            } else result.push("Number");
          } else {
            result.push("Number", "Error");
            possible = true;
          }
        } else result.push(target);
      }
      if (definite || possible)
        report(
          node,
          path,
          possible || result.some((type) => type === target) ? "possible" : "definite",
          `Cannot guarantee conversion to ${target}`,
        );
      return unique(result);
    };
    const knownInteger = (node: Ast): Option.Option<number> => {
      if (node._tag === "Missing") return Option.some(0);
      if (node._tag !== "Literal") return Option.none();
      const converted = toNumber(node.value, options.compatibility);
      return isError(converted) ? Option.none() : Option.some(Math.trunc(converted.value));
    };
    const expandCellTypes = (
      keys: readonly string[],
      node: Ast,
      argPath: string,
    ): { readonly types: readonly (readonly FormulaType[])[]; readonly hasUnknown: boolean } => {
      let hasUnknown = false;
      const types = keys.map((key): readonly FormulaType[] => {
        const declared = Option.fromNullishOr(inputTypes[key]);
        if (Option.isNone(declared)) {
          hasUnknown = true;
          return ["Unknown"];
        }
        const entry = typeof declared.value === "string" ? [declared.value] : declared.value;
        if (entry.includes("Unknown")) hasUnknown = true;
        return entry;
      });
      if (hasUnknown) report(node, argPath, "possible", "Type of some range cells is unknown");
      return { types, hasUnknown };
    };
    const analyzeNumberSequence = (args: readonly Ast[], path: string, offset: number) => {
      let certainNumbers = 0;
      let possibleNumbers = 0;
      let definiteError = false;
      let possibleError = false;
      let unknown = false;
      for (const [index, arg] of args.entries()) {
        const argPath = `${path}.args[${offset + index}]`;
        const referenced =
          (arg._tag === "Reference" && !isNamedValue(arg, options.compatibility)) ||
          arg._tag === "Range";
        let candidates: readonly (readonly FormulaType[])[];
        if (arg._tag === "Range") {
          const cells = rangeKeys(arg.start, arg.end, options.maxRangeCells ?? 10000, options.grid);
          if (Option.isNone(cells)) {
            report(arg, argPath, "definite", "Cannot expand range");
            definiteError = true;
            continue;
          }
          const expanded = expandCellTypes(cells.value.flat(), arg, argPath);
          if (expanded.hasUnknown) unknown = true;
          candidates = expanded.types;
        } else candidates = [infer(arg, argPath)];
        for (const types of candidates) {
          const converted = referenced
            ? unique([
                ...types.filter(
                  (type) => type === "Number" || type === "Error" || type === "Unknown",
                ),
                ...(types.includes("Range")
                  ? [arg._tag === "Range" ? ("Error" as const) : ("Unknown" as const)]
                  : []),
              ])
            : unique([
                ...(types.includes("Blank") ? ["Blank" as const] : []),
                ...(types.includes("Range") ? ["Unknown" as const] : []),
                ...conversion(
                  arg,
                  types.filter((type) => type !== "Blank" && type !== "Range"),
                  "Number",
                  argPath,
                ),
              ]);
          if (converted.includes("Number")) possibleNumbers += 1;
          if (
            referenced
              ? types.length === 1 && types[0] === "Number"
              : converted.length === 1 && converted[0] === "Number"
          )
            certainNumbers += 1;
          if (converted.includes("Error")) {
            possibleError = true;
            if (converted.length === 1) definiteError = true;
          }
          if (converted.includes("Unknown")) {
            unknown = true;
            possibleNumbers += arg._tag === "Range" ? 1 : Number.POSITIVE_INFINITY;
          }
        }
      }
      return { certainNumbers, possibleNumbers, definiteError, possibleError, unknown };
    };
    const inspectLookupSource = (
      sourceNode: Ast,
      sourcePath: string,
      fnName: string,
    ): Option.Option<
      | { readonly kind: "expanded"; readonly keys: readonly (readonly string[])[] }
      | { readonly kind: "dynamic"; readonly types: readonly FormulaType[] }
    > => {
      if (sourceNode._tag === "Range") {
        const cells = rangeKeys(
          sourceNode.start,
          sourceNode.end,
          options.maxRangeCells ?? 10000,
          options.grid,
        );
        if (Option.isNone(cells)) {
          report(sourceNode, sourcePath, "definite", "Cannot expand range");
          return Option.none();
        }
        return Option.some({ kind: "expanded", keys: cells.value });
      }
      const types = infer(sourceNode, sourcePath);
      const isRefOrIntersect =
        sourceNode._tag === "Reference" ||
        (sourceNode._tag === "Binary" && sourceNode.operator === "!");
      if (types.every((type) => type === "Error")) return Option.none();
      if (!isRefOrIntersect && !types.includes("Range") && !types.includes("Unknown")) {
        report(sourceNode, sourcePath, "definite", `${fnName} expects a range or reference`);
        return Option.none();
      }
      return Option.some({ kind: "dynamic", types });
    };
    const infer = (node: Ast, path: string): readonly FormulaType[] => {
      switch (node._tag) {
        case "Missing":
          return ["Blank"];
        case "Literal":
          return [node.value._tag];
        case "Reference": {
          return referenceTypes(node.key, node, path);
        }
        case "Range":
          return ["Range"];
        case "Unary": {
          const value = infer(node.value, `${path}.value`);
          return node.operator === "+"
            ? value
            : conversion(node.value, value, "Number", `${path}.value`);
        }
        case "Binary": {
          const leftPath = `${path}.left`;
          const rightPath = `${path}.right`;
          const left = infer(node.left, leftPath);
          const right = infer(node.right, rightPath);
          if (node.operator === "!") return ["Unknown"];
          if (node.operator === "&" || ["=", "<>", "<", "<=", ">", ">="].includes(node.operator)) {
            const resultType = node.operator === "&" ? "Text" : "Boolean";
            const result: FormulaType[] = [];
            if (
              left.includes("Error") ||
              right.includes("Error") ||
              left.includes("Range") ||
              right.includes("Range")
            )
              result.push("Error");
            if (left.includes("Unknown") || right.includes("Unknown")) result.push("Unknown");
            if (
              left.some((type) => !["Error", "Range", "Unknown"].includes(type)) &&
              right.some((type) => !["Error", "Range", "Unknown"].includes(type))
            )
              result.push(resultType);
            if (left.includes("Range") || right.includes("Range"))
              report(
                left.includes("Range") ? node.left : node.right,
                path,
                result.includes(resultType) ? "possible" : "definite",
                "A range cannot be used as a scalar",
              );
            return unique(result);
          }
          const numericLeft = conversion(node.left, left, "Number", leftPath);
          const numericRight = conversion(node.right, right, "Number", rightPath);
          const result: FormulaType[] = [];
          if (numericLeft.includes("Error") || numericRight.includes("Error")) result.push("Error");
          if (numericLeft.includes("Unknown") || numericRight.includes("Unknown"))
            result.push("Unknown");
          if (numericLeft.includes("Number") && numericRight.includes("Number"))
            result.push("Number");
          return unique(result);
        }
        case "Call": {
          if (registry?.disabled?.has(node.name)) return ["Error"];
          const custom = registry?.functions.has(node.name) === true;
          const signature = custom
            ? registry?.signatures?.get(node.name)
            : builtInSignatures[node.name];
          if (signature) {
            const minArguments = signature.parameters.length;
            const maxArguments = minArguments + (signature.optionalParameters?.length ?? 0);
            if (node.args.length < minArguments || node.args.length > maxArguments) {
              report(
                node,
                path,
                "definite",
                minArguments === maxArguments
                  ? `${node.name} expects ${minArguments} argument${minArguments === 1 ? "" : "s"}`
                  : `${node.name} expects ${minArguments} to ${maxArguments} arguments`,
              );
              return ["Error"];
            }
            const args = node.args.map((arg, index) => infer(arg, `${path}.args[${index}]`));
            const parameters = [
              ...signature.parameters,
              ...(signature.optionalParameters ?? []),
            ].slice(0, node.args.length);
            const converted = parameters.map((parameter, index) =>
              parameter === "Value"
                ? args[index]!
                : conversion(node.args[index]!, args[index]!, parameter, `${path}.args[${index}]`),
            );
            const result: FormulaType[] = [];
            if (
              converted.some(
                (types, index) => parameters[index] !== "Value" && types.includes("Error"),
              )
            )
              result.push("Error");
            if (
              converted.some(
                (types, index) => parameters[index] !== "Value" && types.includes("Unknown"),
              )
            )
              result.push("Unknown");
            if (
              converted.every(
                (types, index) =>
                  parameters[index] === "Value" || types.includes(parameters[index] as FormulaType),
              )
            )
              result.push(signature.returns);
            return unique(result);
          }
          if (custom) {
            for (const [index, arg] of node.args.entries()) infer(arg, `${path}.args[${index}]`);
            return ["Unknown"];
          }
          if (["N", "T", "VALUE", "ROWS", "COLUMNS"].includes(node.name)) {
            if (node.args.length !== 1) {
              report(node, path, "definite", `${node.name} expects 1 argument`);
              return ["Error"];
            }
            const arg = node.args[0]!;
            const argPath = `${path}.args[0]`;
            const types = infer(arg, argPath);
            if (node.name === "VALUE") {
              const converted = conversion(arg, types, "Text", argPath);
              return unique(
                converted.flatMap((type): readonly FormulaType[] =>
                  type === "Text" ? ["Number", "Error"] : [type],
                ),
              );
            }
            const dimension = node.name === "ROWS" || node.name === "COLUMNS";
            if (!dimension && types.includes("Range"))
              report(
                arg,
                argPath,
                types.length === 1 ? "definite" : "possible",
                "A range cannot be used as a scalar",
              );
            return unique(
              types.map((type): FormulaType =>
                type === "Error" || type === "Unknown"
                  ? type
                  : type === "Range" && !dimension
                    ? "Error"
                    : node.name === "T"
                      ? "Text"
                      : "Number",
              ),
            );
          }
          if (datePartFunctions.has(node.name)) {
            const maxArguments = node.name === "WEEKDAY" ? 2 : 1;
            if (node.args.length < 1 || node.args.length > maxArguments) {
              report(
                node,
                path,
                "definite",
                maxArguments === 1
                  ? `${node.name} expects 1 argument`
                  : `${node.name} expects 1 to ${maxArguments} arguments`,
              );
              return ["Error"];
            }
            const firstNode = node.args[0]!;
            const firstPath = `${path}.args[0]`;
            const firstTypes = infer(firstNode, firstPath);
            const acceptTime = timePartFunctions.has(node.name);
            const convertedFirst: FormulaType[] = [];
            let possibleFirst = false;
            let definiteFirst = false;
            for (const type of firstTypes) {
              if (type === "Number" || type === "Error" || type === "Unknown") {
                convertedFirst.push(type);
              } else if (type === "Text") {
                if (firstNode._tag === "Literal" && firstNode.value._tag === "Text") {
                  if (
                    isValidDateText(firstNode.value.value) ||
                    (acceptTime && isValidTimeText(firstNode.value.value))
                  )
                    convertedFirst.push("Number");
                  else {
                    convertedFirst.push("Error");
                    definiteFirst = true;
                  }
                } else {
                  convertedFirst.push("Number", "Error");
                  possibleFirst = true;
                }
              } else {
                convertedFirst.push("Error");
                definiteFirst = true;
              }
            }
            if (definiteFirst || possibleFirst)
              report(
                firstNode,
                firstPath,
                possibleFirst || convertedFirst.includes("Number") ? "possible" : "definite",
                `Cannot guarantee conversion to ${acceptTime ? "Date or Time" : "Date"}`,
              );
            if (!node.args[1]) return unique(convertedFirst);
            const secondPath = `${path}.args[1]`;
            const second = conversion(
              node.args[1],
              infer(node.args[1], secondPath),
              "Number",
              secondPath,
            );
            const result: FormulaType[] = [];
            if (convertedFirst.includes("Error") || second.includes("Error")) result.push("Error");
            if (convertedFirst.includes("Unknown") || second.includes("Unknown"))
              result.push("Unknown");
            if (convertedFirst.includes("Number") && second.includes("Number"))
              result.push("Number");
            return unique(result);
          }
          if (node.name === "AND" || node.name === "OR" || node.name === "XOR") {
            if (node.args.length === 0) {
              report(node, path, "definite", `${node.name} expects at least 1 argument`);
              return ["Error"];
            }
            let definiteError = false;
            let possibleError = false;
            let unknown = false;
            for (const [index, arg] of node.args.entries()) {
              const argPath = `${path}.args[${index}]`;
              if (arg._tag === "Range") {
                const cells = rangeKeys(
                  arg.start,
                  arg.end,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                );
                if (Option.isNone(cells)) {
                  report(arg, argPath, "definite", "Cannot expand range");
                  definiteError = true;
                  continue;
                }
                const expanded = expandCellTypes(cells.value.flat(), arg, argPath);
                if (expanded.hasUnknown) unknown = true;
                for (const cellTypes of expanded.types) {
                  if (cellTypes.every((type) => type === "Error" || type === "Range"))
                    definiteError = true;
                  else if (cellTypes.includes("Error") || cellTypes.includes("Range"))
                    possibleError = true;
                }
              } else {
                const types = infer(arg, argPath);
                const hasRange = types.includes("Range");
                if (hasRange) unknown = true;
                const nonRange = types.filter((type) => type !== "Range");
                if (nonRange.length > 0) {
                  const converted = conversion(arg, nonRange, "Boolean", argPath);
                  if (converted.includes("Error")) {
                    possibleError = true;
                    if (!hasRange && converted.length === 1) definiteError = true;
                  }
                  if (converted.includes("Unknown")) unknown = true;
                }
              }
            }
            if (definiteError) return ["Error"];
            return unique([
              "Boolean",
              ...(possibleError ? ["Error" as const] : []),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "NPV") {
            if (node.args.length < 2) {
              report(node, path, "definite", "NPV expects at least 2 arguments");
              return ["Error"];
            }
            const ratePath = `${path}.args[0]`;
            const rate = conversion(
              node.args[0]!,
              infer(node.args[0]!, ratePath),
              "Number",
              ratePath,
            );
            const sequence = analyzeNumberSequence(node.args.slice(1), path, 1);
            if (sequence.definiteError || (!rate.includes("Number") && !rate.includes("Unknown")))
              return ["Error"];
            const result: FormulaType[] = [];
            if (rate.includes("Number")) result.push("Number");
            if (rate.includes("Error") || sequence.possibleError) result.push("Error");
            if (rate.includes("Unknown") || sequence.unknown) result.push("Unknown");
            return unique(result);
          }
          if (node.name === "IRR") {
            if (node.args.length < 1 || node.args.length > 2) {
              report(node, path, "definite", "IRR expects 1 to 2 arguments");
              return ["Error"];
            }
            const sequence = analyzeNumberSequence([node.args[0]!], path, 0);
            const guess = node.args[1]
              ? conversion(
                  node.args[1],
                  infer(node.args[1], `${path}.args[1]`),
                  "Number",
                  `${path}.args[1]`,
                )
              : (["Number"] as const);
            if (
              sequence.definiteError ||
              sequence.possibleNumbers < 2 ||
              (!guess.includes("Number") && !guess.includes("Unknown"))
            )
              return ["Error"];
            return unique([
              ...(guess.includes("Number") ? ["Number" as const] : []),
              "Error",
              ...(sequence.unknown || guess.includes("Unknown") ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "COUNTIF" || node.name === "SUMIF" || node.name === "AVERAGEIF") {
            const maxArguments = node.name === "COUNTIF" ? 2 : 3;
            if (node.args.length < 2 || node.args.length > maxArguments) {
              report(
                node,
                path,
                "definite",
                maxArguments === 2
                  ? "COUNTIF expects 2 arguments"
                  : `${node.name} expects 2 to 3 arguments`,
              );
              return ["Error"];
            }
            const source = node.args[0]!;
            const sourceKeys = referenceKeys(source, options.maxRangeCells ?? 10000, options.grid);
            if (Option.isNone(sourceKeys) || !sourceKeys.value[0]?.length) {
              report(
                source,
                `${path}.args[0]`,
                "definite",
                `${node.name} expects a cell reference or range`,
              );
              return ["Error"];
            }
            const criterionNode = node.args[1]!;
            const criterionPath = `${path}.args[1]`;
            const criterionTypes = infer(criterionNode, criterionPath);
            if (criterionTypes.includes("Range"))
              report(
                criterionNode,
                criterionPath,
                criterionTypes.length === 1 ? "definite" : "possible",
                "A range cannot be used as a scalar",
              );
            let resultKeys: readonly (readonly string[])[] = sourceKeys.value;
            if (node.args[2]) {
              const offset = offsetReferenceKeys(
                source,
                node.args[2],
                options.maxRangeCells ?? 10000,
                options.grid,
              );
              if (Option.isNone(offset)) {
                report(
                  node.args[2],
                  `${path}.args[2]`,
                  "definite",
                  `${node.name} expects a cell reference or range`,
                );
                return ["Error"];
              }
              resultKeys = offset.value;
            }
            if (criterionTypes.every((type) => type === "Error" || type === "Range"))
              return ["Error"];
            let possibleError =
              criterionTypes.includes("Error") || criterionTypes.includes("Range");
            let unknown = criterionTypes.includes("Unknown");
            if (node.name === "COUNTIF")
              return unique([
                "Number",
                ...(possibleError ? ["Error" as const] : []),
                ...(unknown ? ["Unknown" as const] : []),
              ]);
            const resultNode = node.args[2] ?? source;
            const resultPath = node.args[2] ? `${path}.args[2]` : `${path}.args[0]`;
            const expanded = expandCellTypes(resultKeys.flat(), resultNode, resultPath);
            if (expanded.hasUnknown) unknown = true;
            let hasPossibleNumber = false;
            for (const cellTypes of expanded.types) {
              if (cellTypes.includes("Number") || cellTypes.includes("Unknown"))
                hasPossibleNumber = true;
              if (cellTypes.includes("Error") || cellTypes.includes("Range")) possibleError = true;
            }
            if (node.name === "AVERAGEIF") {
              if (!hasPossibleNumber) return ["Error"];
              return unique(["Number", "Error", ...(unknown ? ["Unknown" as const] : [])]);
            }
            return unique([
              "Number",
              ...(possibleError ? ["Error" as const] : []),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "MATCH") {
            if (node.args.length < 2 || node.args.length > 3) {
              report(node, path, "definite", "MATCH expects 2 to 3 arguments");
              return ["Error"];
            }
            const lookupNode = node.args[0]!;
            const lookupPath = `${path}.args[0]`;
            const lookupTypes = infer(lookupNode, lookupPath);
            if (lookupTypes.includes("Range"))
              report(
                lookupNode,
                lookupPath,
                lookupTypes.length === 1 ? "definite" : "possible",
                "A range cannot be used as a scalar",
              );
            const source = inspectLookupSource(node.args[1]!, `${path}.args[1]`, "MATCH");
            if (
              Option.isSome(source) &&
              source.value.kind === "expanded" &&
              source.value.keys.length > 1 &&
              (source.value.keys[0]?.length ?? 0) > 1
            ) {
              report(
                node.args[1]!,
                `${path}.args[1]`,
                "definite",
                "MATCH expects a single row or column",
              );
              return ["Error"];
            }
            const mode = node.args[2]
              ? conversion(
                  node.args[2],
                  infer(node.args[2], `${path}.args[2]`),
                  "Number",
                  `${path}.args[2]`,
                )
              : (["Number"] as const);
            if (
              Option.isNone(source) ||
              lookupTypes.every((type) => type === "Error" || type === "Range") ||
              (!mode.includes("Number") && !mode.includes("Unknown"))
            )
              return ["Error"];
            const unknown =
              lookupTypes.includes("Unknown") ||
              mode.includes("Unknown") ||
              (source.value.kind === "dynamic" && source.value.types.includes("Unknown"));
            return unique([
              ...(mode.includes("Number") ? ["Number" as const] : []),
              "Error",
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "HLOOKUP" || node.name === "VLOOKUP") {
            if (node.args.length < 3 || node.args.length > 4) {
              report(node, path, "definite", `${node.name} expects 3 to 4 arguments`);
              return ["Error"];
            }
            const lookupNode = node.args[0]!;
            const lookupPath = `${path}.args[0]`;
            const lookupTypes = infer(lookupNode, lookupPath);
            if (lookupTypes.includes("Range"))
              report(
                lookupNode,
                lookupPath,
                lookupTypes.length === 1 ? "definite" : "possible",
                "A range cannot be used as a scalar",
              );
            const source = inspectLookupSource(node.args[1]!, `${path}.args[1]`, node.name);
            const indexNode = node.args[2]!;
            const indexPath = `${path}.args[2]`;
            const indexTypes = conversion(
              indexNode,
              infer(indexNode, indexPath),
              "Number",
              indexPath,
            );
            const approximateTypes = node.args[3]
              ? conversion(
                  node.args[3],
                  infer(node.args[3], `${path}.args[3]`),
                  "Boolean",
                  `${path}.args[3]`,
                )
              : (["Boolean"] as const);
            if (
              Option.isNone(source) ||
              lookupTypes.every((type) => type === "Error" || type === "Range") ||
              (!indexTypes.includes("Number") && !indexTypes.includes("Unknown")) ||
              (!approximateTypes.includes("Boolean") && !approximateTypes.includes("Unknown"))
            )
              return ["Error"];
            let cellTypes: readonly FormulaType[];
            if (source.value.kind === "expanded") {
              const limit =
                node.name === "HLOOKUP"
                  ? source.value.keys.length
                  : (source.value.keys[0]?.length ?? 0);
              const knownOrdinal = knownInteger(indexNode);
              let targetKeys: readonly string[];
              if (Option.isSome(knownOrdinal)) {
                if (knownOrdinal.value < 1 || knownOrdinal.value > limit) {
                  report(indexNode, indexPath, "definite", `${node.name} index is out of range`);
                  return ["Error"];
                }
                targetKeys =
                  node.name === "HLOOKUP"
                    ? source.value.keys[knownOrdinal.value - 1]!
                    : source.value.keys.map((row) => row[knownOrdinal.value - 1]!);
              } else targetKeys = source.value.keys.flat();
              cellTypes = unique(
                expandCellTypes(targetKeys, node.args[1]!, `${path}.args[1]`).types.flat(),
              );
            } else {
              cellTypes =
                source.value.types.includes("Range") || source.value.types.includes("Unknown")
                  ? ["Unknown"]
                  : source.value.types.filter((type) => type !== "Error");
            }
            const unknown =
              lookupTypes.includes("Unknown") ||
              indexTypes.includes("Unknown") ||
              approximateTypes.includes("Unknown");
            return unique(["Error", ...cellTypes, ...(unknown ? ["Unknown" as const] : [])]);
          }
          if (node.name === "INDEX") {
            if (node.args.length < 1 || node.args.length > 4) {
              report(node, path, "definite", "INDEX expects 1 to 4 arguments");
              return ["Error"];
            }
            const source = inspectLookupSource(node.args[0]!, `${path}.args[0]`, "INDEX");
            const rowTypes = node.args[1]
              ? conversion(
                  node.args[1],
                  infer(node.args[1], `${path}.args[1]`),
                  "Number",
                  `${path}.args[1]`,
                )
              : (["Number"] as const);
            const colTypes = node.args[2]
              ? conversion(
                  node.args[2],
                  infer(node.args[2], `${path}.args[2]`),
                  "Number",
                  `${path}.args[2]`,
                )
              : (["Number"] as const);
            const areaTypes = node.args[3]
              ? conversion(
                  node.args[3],
                  infer(node.args[3], `${path}.args[3]`),
                  "Number",
                  `${path}.args[3]`,
                )
              : (["Number"] as const);
            if (
              Option.isNone(source) ||
              (!rowTypes.includes("Number") && !rowTypes.includes("Unknown")) ||
              (!colTypes.includes("Number") && !colTypes.includes("Unknown")) ||
              (!areaTypes.includes("Number") && !areaTypes.includes("Unknown"))
            )
              return ["Error"];
            const knownRow = node.args[1] ? knownInteger(node.args[1]) : Option.some(0);
            const knownCol = node.args[2] ? knownInteger(node.args[2]) : Option.some(0);
            const knownArea = node.args[3] ? knownInteger(node.args[3]) : Option.some(1);
            if (
              (Option.isSome(knownArea) && knownArea.value !== 1) ||
              (Option.isSome(knownRow) && knownRow.value < 0) ||
              (Option.isSome(knownCol) && knownCol.value < 0)
            ) {
              report(node, path, "definite", "INDEX position is out of range");
              return ["Error"];
            }
            const unknown =
              rowTypes.includes("Unknown") ||
              colTypes.includes("Unknown") ||
              areaTypes.includes("Unknown");
            if (source.value.kind === "expanded") {
              const rowCount = source.value.keys.length;
              const colCount = source.value.keys[0]?.length ?? 0;
              if (
                (Option.isSome(knownRow) && knownRow.value > rowCount) ||
                (Option.isSome(knownCol) && knownCol.value > colCount)
              ) {
                report(node, path, "definite", "INDEX position is out of range");
                return ["Error"];
              }
              if (Option.isSome(knownRow) && Option.isSome(knownCol) && Option.isSome(knownArea)) {
                if (knownRow.value === 0 || knownCol.value === 0) return ["Range"];
                return referenceTypes(
                  source.value.keys[knownRow.value - 1]![knownCol.value - 1]!,
                  node.args[0]!,
                  `${path}.args[0]`,
                );
              }
              const expanded = expandCellTypes(
                source.value.keys.flat(),
                node.args[0]!,
                `${path}.args[0]`,
              );
              const canBeRange =
                !Option.isSome(knownRow) ||
                knownRow.value === 0 ||
                !Option.isSome(knownCol) ||
                knownCol.value === 0;
              return unique([
                "Error",
                ...(canBeRange ? ["Range" as const] : []),
                ...expanded.types.flat(),
                ...(unknown ? ["Unknown" as const] : []),
              ]);
            }
            const sourceUnknown = source.value.types.includes("Unknown");
            if (
              Option.isSome(knownRow) &&
              Option.isSome(knownCol) &&
              (knownRow.value === 0 || knownCol.value === 0)
            )
              return unique([
                "Range",
                "Error",
                ...(unknown || sourceUnknown ? ["Unknown" as const] : []),
              ]);
            const cellTypes =
              source.value.types.includes("Range") || sourceUnknown
                ? (["Unknown"] as const)
                : source.value.types.filter((type) => type !== "Error");
            return unique([
              "Error",
              "Range",
              ...cellTypes,
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (databaseFunctions.has(node.name)) {
            if (node.args.length !== 3) {
              report(node, path, "definite", `${node.name} expects 3 arguments`);
              return ["Error"];
            }
            let definiteError = false;
            let unknown = false;
            let expandedDatabase: Option.Option<readonly (readonly string[])[]> = Option.none();
            const checkRangeArg = (
              arg: Ast,
              argPath: string,
              minRows: number,
            ): Option.Option<readonly (readonly string[])[]> => {
              if (arg._tag === "Range") {
                const cells = rangeKeys(
                  arg.start,
                  arg.end,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                );
                if (Option.isNone(cells)) {
                  report(arg, argPath, "definite", "Cannot expand range");
                  definiteError = true;
                  return Option.none();
                }
                if (cells.value.length < minRows) {
                  report(
                    arg,
                    argPath,
                    "definite",
                    `${node.name} criteria range must have at least ${minRows} rows`,
                  );
                  definiteError = true;
                  return Option.none();
                }
                return cells;
              }
              const types = infer(arg, argPath);
              if (types.includes("Unknown")) unknown = true;
              if (!types.includes("Range") && !types.includes("Unknown")) {
                report(arg, argPath, "definite", `${node.name} expects a range`);
                definiteError = true;
              }
              return Option.none();
            };
            expandedDatabase = checkRangeArg(node.args[0]!, `${path}.args[0]`, 1);
            const fieldNode = node.args[1]!;
            const fieldPath = `${path}.args[1]`;
            const fieldTypes = infer(fieldNode, fieldPath);
            const fieldIsOptional = node.name === "DCOUNT" || node.name === "DCOUNTA";
            const isValidField = (type: FormulaType) =>
              type === "Number" || type === "Text" || (fieldIsOptional && type === "Blank");
            if (
              fieldTypes.some(
                (type) => !isValidField(type) && type !== "Error" && type !== "Unknown",
              )
            ) {
              const hasValid = fieldTypes.some((type) => isValidField(type) || type === "Unknown");
              report(
                fieldNode,
                fieldPath,
                hasValid ? "possible" : "definite",
                "Invalid database field specification",
              );
              if (!hasValid) definiteError = true;
            }
            if (fieldTypes.every((type) => type === "Error")) definiteError = true;
            if (fieldTypes.includes("Unknown")) unknown = true;
            checkRangeArg(node.args[2]!, `${path}.args[2]`, 2);
            if (definiteError) return ["Error"];
            if (node.name === "DGET") {
              if (Option.isSome(expandedDatabase)) {
                const dataKeys = expandedDatabase.value.slice(1).flat();
                if (dataKeys.length === 0) return ["Error"];
                const expanded = expandCellTypes(dataKeys, node.args[0]!, `${path}.args[0]`);
                return unique([
                  "Error",
                  ...expanded.types.flat(),
                  ...(unknown ? ["Unknown" as const] : []),
                ]);
              }
              return ["Error", "Unknown"];
            }
            return unique(["Number", "Error", ...(unknown ? ["Unknown" as const] : [])]);
          }
          if (
            ["COUNT", "COUNTA", "COUNTBLANK"].includes(node.name) ||
            node.name in numberSequenceMinCount
          ) {
            if (
              node.name === "COUNTBLANK" &&
              (node.args.length !== 1 || !["Reference", "Range"].includes(node.args[0]?._tag ?? ""))
            ) {
              report(node, path, "definite", "COUNTBLANK expects one reference");
              return ["Error"];
            }
            if (node.name === "COUNT" || node.name === "COUNTA" || node.name === "COUNTBLANK") {
              for (const [index, arg] of node.args.entries()) infer(arg, `${path}.args[${index}]`);
              return ["Number"];
            }
            const minNumbers = numberSequenceMinCount[node.name]!;
            const sequence = analyzeNumberSequence(node.args, path, 0);
            if (sequence.definiteError) return ["Error"];
            const result: FormulaType[] = [];
            if (minNumbers === 0 || sequence.possibleNumbers >= minNumbers) result.push("Number");
            if (sequence.possibleError || (minNumbers > 0 && sequence.certainNumbers < minNumbers))
              result.push("Error");
            if (sequence.unknown) result.push("Unknown");
            return unique(result);
          }
          if (node.name === "TRUE" || node.name === "FALSE")
            return node.args.length === 0 ? ["Boolean"] : ["Error"];
          if (node.name === "IFERROR") {
            if (node.args.length !== 2) {
              report(node, path, "definite", "IFERROR expects 2 arguments");
              return ["Error"];
            }
            const first = infer(node.args[0]!, `${path}.args[0]`);
            if (node.args[0]?._tag === "Literal" && node.args[0].value._tag !== "Error")
              return first;
            const fallback = infer(node.args[1]!, `${path}.args[1]`);
            if (first.length === 1 && first[0] === "Error") return fallback;
            return unique([...first.filter((type) => type !== "Error"), ...fallback]);
          }
          if (node.name === "IFNA") {
            if (node.args.length !== 2) {
              report(node, path, "definite", "IFNA expects 2 arguments");
              return ["Error"];
            }
            const first = infer(node.args[0]!, `${path}.args[0]`);
            if (node.args[0]?._tag === "Literal" && node.args[0].value._tag !== "Error")
              return first;
            const fallback = infer(node.args[1]!, `${path}.args[1]`);
            return unique([...first, ...fallback]);
          }
          if (node.name === "IFS") {
            if (node.args.length < 2 || node.args.length % 2 !== 0) {
              report(node, path, "definite", "IFS expects an even number of arguments");
              return ["Error"];
            }
            const result: FormulaType[] = [];
            let guaranteedMatch = false;
            for (let i = 0; i < node.args.length; i += 2) {
              const condNode = node.args[i]!;
              const cond = conversion(
                condNode,
                infer(condNode, `${path}.args[${i}]`),
                "Boolean",
                `${path}.args[${i}]`,
              );
              if (cond.includes("Error")) result.push("Error");
              if (cond.includes("Unknown")) result.push("Unknown");
              const known = knownBoolean(condNode);
              if (Option.isSome(known) && known.value === false) continue;
              const valNode = node.args[i + 1]!;
              result.push(
                ...(valNode._tag === "Missing"
                  ? (["Number"] as const)
                  : infer(valNode, `${path}.args[${i + 1}]`)),
              );
              if (Option.isSome(known) && known.value === true) {
                guaranteedMatch = true;
                break;
              }
            }
            if (!guaranteedMatch) result.push("Error");
            return unique(result);
          }
          if (node.name === "SWITCH") {
            if (node.args.length < 3) {
              report(node, path, "definite", "SWITCH expects at least 3 arguments");
              return ["Error"];
            }
            const exprTypes = infer(node.args[0]!, `${path}.args[0]`);
            const result: FormulaType[] = [];
            if (exprTypes.includes("Error")) result.push("Error");
            if (exprTypes.includes("Unknown")) result.push("Unknown");
            const pairEnd = node.args.length - ((node.args.length - 1) % 2);
            for (let i = 1; i < pairEnd; i += 2) {
              const keyTypes = infer(node.args[i]!, `${path}.args[${i}]`);
              if (keyTypes.includes("Error")) result.push("Error");
              if (keyTypes.includes("Unknown")) result.push("Unknown");
              const valNode = node.args[i + 1]!;
              result.push(
                ...(valNode._tag === "Missing"
                  ? (["Number"] as const)
                  : infer(valNode, `${path}.args[${i + 1}]`)),
              );
            }
            if (pairEnd < node.args.length) {
              const defNode = node.args[pairEnd]!;
              result.push(
                ...(defNode._tag === "Missing"
                  ? (["Number"] as const)
                  : infer(defNode, `${path}.args[${pairEnd}]`)),
              );
            } else {
              result.push("Error");
            }
            return unique(result);
          }
          if (node.name === "CONCATENATE") {
            if (node.args.length === 0) {
              report(node, path, "definite", "CONCATENATE expects at least 1 argument");
              return ["Error"];
            }
            let definiteError = false;
            let possibleError = false;
            let unknown = false;
            for (const [index, arg] of node.args.entries()) {
              const converted = conversion(
                arg,
                infer(arg, `${path}.args[${index}]`),
                "Text",
                `${path}.args[${index}]`,
              );
              if (converted.includes("Error")) {
                possibleError = true;
                if (converted.length === 1) definiteError = true;
              }
              if (converted.includes("Unknown")) unknown = true;
            }
            if (definiteError) return ["Error"];
            return unique([
              "Text",
              ...(possibleError ? ["Error" as const] : []),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "SUMPRODUCT") {
            if (node.args.length === 0) {
              report(node, path, "definite", "SUMPRODUCT expects at least 1 argument");
              return ["Error"];
            }
            let unknown = false;
            let possibleError = false;
            for (const [index, arg] of node.args.entries()) {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Unknown")) unknown = true;
              if (types.includes("Error")) possibleError = true;
            }
            return unique([
              "Number",
              ...(possibleError ? ["Error" as const] : []),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (["SUMIFS", "COUNTIFS", "AVERAGEIFS", "MAXIFS", "MINIFS"].includes(node.name)) {
            const hasTarget = node.name !== "COUNTIFS";
            const minArgs = hasTarget ? 3 : 2;
            const pairStart = hasTarget ? 1 : 0;
            if (node.args.length < minArgs || (node.args.length - pairStart) % 2 !== 0) {
              report(node, path, "definite", `${node.name} has invalid argument count`);
              return ["Error"];
            }
            let possibleError = node.name === "AVERAGEIFS";
            let unknown = false;
            for (const [index, arg] of node.args.entries()) {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Error")) possibleError = true;
              if (types.includes("Unknown")) unknown = true;
            }
            return unique([
              "Number",
              ...(possibleError ? ["Error" as const] : []),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "XLOOKUP") {
            if (node.args.length < 3 || node.args.length > 6) {
              report(node, path, "definite", "XLOOKUP expects 3 to 6 arguments");
              return ["Error"];
            }
            const lookupTypes = infer(node.args[0]!, `${path}.args[0]`);
            const lookupSource = inspectLookupSource(node.args[1]!, `${path}.args[1]`, "XLOOKUP");
            const returnSource = inspectLookupSource(node.args[2]!, `${path}.args[2]`, "XLOOKUP");
            const fallbackTypes =
              node.args[3] && node.args[3]._tag !== "Missing"
                ? infer(node.args[3], `${path}.args[3]`)
                : undefined;
            const matchModeTypes =
              node.args[4] && node.args[4]._tag !== "Missing"
                ? conversion(
                    node.args[4],
                    infer(node.args[4], `${path}.args[4]`),
                    "Number",
                    `${path}.args[4]`,
                  )
                : (["Number"] as const);
            const searchModeTypes =
              node.args[5] && node.args[5]._tag !== "Missing"
                ? conversion(
                    node.args[5],
                    infer(node.args[5], `${path}.args[5]`),
                    "Number",
                    `${path}.args[5]`,
                  )
                : (["Number"] as const);
            if (
              Option.isNone(lookupSource) ||
              Option.isNone(returnSource) ||
              lookupTypes.every((type) => type === "Error" || type === "Range") ||
              (!matchModeTypes.includes("Number") && !matchModeTypes.includes("Unknown")) ||
              (!searchModeTypes.includes("Number") && !searchModeTypes.includes("Unknown"))
            )
              return ["Error"];
            let cellTypes: readonly FormulaType[];
            if (returnSource.value.kind === "expanded") {
              cellTypes = unique(
                expandCellTypes(
                  returnSource.value.keys.flat(),
                  node.args[2]!,
                  `${path}.args[2]`,
                ).types.flat(),
              );
            } else {
              cellTypes =
                returnSource.value.types.includes("Range") ||
                returnSource.value.types.includes("Unknown")
                  ? ["Unknown"]
                  : returnSource.value.types.filter((type) => type !== "Error");
            }
            const unknown =
              lookupTypes.includes("Unknown") ||
              matchModeTypes.includes("Unknown") ||
              searchModeTypes.includes("Unknown");
            return unique([
              ...cellTypes,
              ...(fallbackTypes ?? ["Error" as const]),
              ...(unknown ? ["Unknown" as const] : []),
            ]);
          }
          if (node.name === "ROW" || node.name === "COLUMN") {
            if (node.args.length !== 1) {
              report(node, path, "definite", `${node.name} expects 1 argument`);
              return ["Error"];
            }
            const target = node.args[0]!;
            if (
              target._tag === "Reference" ||
              target._tag === "Range" ||
              (target._tag === "Binary" && target.operator === "!")
            ) {
              return ["Number"];
            }
            report(target, `${path}.args[0]`, "definite", `${node.name} expects a reference`);
            return ["Error"];
          }
          if (node.name === "INDIRECT") {
            if (node.args.length < 1 || node.args.length > 2) {
              report(node, path, "definite", "INDIRECT expects 1 to 2 arguments");
              return ["Error"];
            }
            const refTypes = conversion(
              node.args[0]!,
              infer(node.args[0]!, `${path}.args[0]`),
              "Text",
              `${path}.args[0]`,
            );
            const a1Types =
              node.args[1] && node.args[1]._tag !== "Missing"
                ? conversion(
                    node.args[1],
                    infer(node.args[1], `${path}.args[1]`),
                    "Boolean",
                    `${path}.args[1]`,
                  )
                : (["Boolean"] as const);
            if (
              (!refTypes.includes("Text") && !refTypes.includes("Unknown")) ||
              (!a1Types.includes("Boolean") && !a1Types.includes("Unknown"))
            )
              return ["Error"];
            return ["Unknown", "Error"];
          }
          if (node.name === "OFFSET") {
            if (node.args.length < 3 || node.args.length > 5) {
              report(node, path, "definite", "OFFSET expects 3 to 5 arguments");
              return ["Error"];
            }
            const base = node.args[0]!;
            if (
              base._tag !== "Reference" &&
              base._tag !== "Range" &&
              !(base._tag === "Binary" && base.operator === "!")
            ) {
              report(base, `${path}.args[0]`, "definite", "OFFSET expects a reference");
              return ["Error"];
            }
            for (let i = 1; i < node.args.length; i++) {
              const arg = node.args[i]!;
              if (arg._tag === "Missing") continue;
              const num = conversion(
                arg,
                infer(arg, `${path}.args[${i}]`),
                "Number",
                `${path}.args[${i}]`,
              );
              if (!num.includes("Number") && !num.includes("Unknown")) return ["Error"];
            }
            return ["Unknown", "Error"];
          }
          if (node.name === "CHOOSE") {
            if (node.args.length < 2) {
              report(node, path, "definite", "CHOOSE expects at least 2 arguments");
              return ["Error"];
            }
            const indexNode = node.args[0]!;
            const index = conversion(
              indexNode,
              infer(indexNode, `${path}.args[0]`),
              "Number",
              `${path}.args[0]`,
            );
            if (!index.includes("Number") && !index.includes("Unknown")) return ["Error"];
            if (indexNode._tag === "Literal") {
              const known = toNumber(indexNode.value);
              if (!isError(known)) {
                const selected = Math.trunc(known.value);
                if (selected < 1 || selected >= node.args.length) {
                  report(indexNode, `${path}.args[0]`, "definite", "CHOOSE index is out of range");
                  return ["Error"];
                }
                return infer(node.args[selected]!, `${path}.args[${selected}]`);
              }
            }
            return unique([
              "Error",
              ...(index.includes("Unknown") ? ["Unknown" as const] : []),
              ...node.args
                .slice(1)
                .flatMap((arg, offset) => infer(arg, `${path}.args[${offset + 1}]`)),
            ]);
          }
          if (node.name === "IF") {
            if (node.args.length < 1 || node.args.length > 3) {
              report(node, path, "definite", "IF expects one to three arguments");
              return ["Error"];
            }
            const conditionNode = node.args[0]!;
            const condition = conversion(
              conditionNode,
              infer(conditionNode, `${path}.args[0]`),
              "Boolean",
              `${path}.args[0]`,
            );
            if (
              node.args.length === 1 ||
              (!condition.includes("Boolean") && !condition.includes("Unknown"))
            )
              return condition;
            const known = knownBoolean(conditionNode);
            if (Option.isSome(known)) {
              const selected = known.value ? node.args[1] : node.args[2];
              if (!selected) return ["Boolean"];
              return selected._tag === "Missing"
                ? ["Number"]
                : infer(selected, `${path}.args[${known.value ? 1 : 2}]`);
            }
            const result: FormulaType[] = [];
            if (condition.includes("Error")) result.push("Error");
            if (condition.includes("Unknown")) result.push("Unknown");
            if (node.args[1]?._tag === "Missing") result.push("Number");
            else result.push(...infer(node.args[1]!, `${path}.args[1]`));
            if (!node.args[2]) result.push("Boolean");
            else if (node.args[2]._tag === "Missing") result.push("Number");
            else result.push(...infer(node.args[2], `${path}.args[2]`));
            return unique(result);
          }
          for (const [index, arg] of node.args.entries()) infer(arg, `${path}.args[${index}]`);
          return ["Unknown"];
        }
      }
    };
    return { types: infer(ast, "root"), diagnostics };
  });
