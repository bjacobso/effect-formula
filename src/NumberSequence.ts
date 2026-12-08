import { Result } from "effect";
import type { Compatibility } from "./FunctionPack.js";
import type { Scalar, Value } from "./Value.js";
import { entries, isError, toNumber } from "./Value.js";

type FormulaError = Extract<Scalar, { _tag: "Error" }>;

/** Convert numeric arguments while preserving the distinction between values and references. */
export function numberSequence(
  args: readonly Value[],
  referenceArguments: readonly boolean[],
  errors: "propagate" | "ignore",
  compatibility?: Compatibility,
): Result.Result<readonly number[], FormulaError> {
  const numbers: number[] = [];
  for (const [index, arg] of args.entries()) {
    const referenced = arg._tag === "Range" || referenceArguments[index] === true;
    for (const value of entries(arg)) {
      if (isError(value)) {
        if (errors === "propagate") return Result.fail(value);
      } else if (value._tag === "Number") {
        numbers.push(value.value);
      } else if (!referenced && value._tag !== "Blank") {
        const converted = toNumber(value, compatibility);
        if (isError(converted)) {
          if (errors === "propagate") return Result.fail(converted);
        } else numbers.push(converted.value);
      }
    }
  }
  return Result.succeed(numbers);
}
