import { Option } from "effect";
import type { FunctionPack } from "../FunctionPack.js";
import type { Scalar, Value } from "../Value.js";
import { bool, error, isError, number, scalar } from "../Value.js";

const infoNames = new Set([
  "TRUE",
  "FALSE",
  "NA",
  "N",
  "ISBLANK",
  "ISERROR",
  "ISERR",
  "ISNA",
  "ISNUMBER",
  "ISTEXT",
  "ISLOGICAL",
  "ISNONTEXT",
]);

function evaluateInfo(name: string, args: readonly Value[]): Scalar {
  switch (name) {
    case "TRUE":
      return args.length ? error("#VALUE!") : bool(true);
    case "FALSE":
      return args.length ? error("#VALUE!") : bool(false);
    case "NA":
      return args.length ? error("#VALUE!") : error("#N/A");
    case "N": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return isError(value)
        ? value
        : value._tag === "Number"
          ? value
          : value._tag === "Boolean"
            ? number(value.value ? 1 : 0)
            : number(0);
    }
    case "ISBLANK":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Blank") : error("#VALUE!");
    case "ISERROR":
      return args.length === 1 ? bool(isError(scalar(args[0]!))) : error("#VALUE!");
    case "ISERR": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return bool(isError(value) && value.code !== "#N/A");
    }
    case "ISNA": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return bool(isError(value) && value.code === "#N/A");
    }
    case "ISNUMBER":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Number") : error("#VALUE!");
    case "ISTEXT":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Text") : error("#VALUE!");
    case "ISLOGICAL":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Boolean") : error("#VALUE!");
    case "ISNONTEXT":
      return args.length === 1 ? bool(scalar(args[0]!)._tag !== "Text") : error("#VALUE!");
    default:
      return error("#NAME?");
  }
}

/** Logical constants and IS* / N information functions. */
export const infoPack: FunctionPack = {
  name: "info",
  names: infoNames,
  evaluate: (name, args) =>
    infoNames.has(name) ? Option.some(evaluateInfo(name, args)) : Option.none(),
};
