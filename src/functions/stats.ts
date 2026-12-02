import { Effect, Option } from "effect";
import { parseAddress } from "../Address.js";
import { matchesCriterion } from "../Criterion.js";
import { type FunctionPack, mergePacks, type SpecialCallHelpers } from "../FunctionPack.js";
import { evaluateMediumStats, mediumStatsNames } from "../MediumStats.js";
import type { Ast } from "../Parser.js";
import { smallExtra } from "../SmallExtra.js";
import { average } from "../Statistics.js";
import type { Value } from "../Value.js";
import { error, isError, number, scalar } from "../Value.js";

const smallStatsNames = new Set([
  "STDEV",
  "STDEVP",
  "VAR",
  "VARP",
  "COUNTIF",
  "SUMIF",
  "AVERAGEIF",
]);

function evaluateConditionalAggregate<E, R>(
  name: string,
  args: readonly Ast[],
  helpers: SpecialCallHelpers<E, R>,
): Option.Option<Effect.Effect<Value, E, R>> {
  if (name !== "COUNTIF" && name !== "SUMIF" && name !== "AVERAGEIF") return Option.none();
  return Option.some(
    Effect.gen(function* () {
      if (args.length < 2 || args.length > (name === "COUNTIF" ? 2 : 3)) return error("#VALUE!");
      const source = args[0]!;
      if (source._tag !== "Reference" && source._tag !== "Range") return error("#VALUE!");
      const sourceKeys = helpers.referenceKeys(source);
      if (Option.isNone(sourceKeys) || !sourceKeys.value[0]?.length) return error("#REF!");
      const criterion = scalar(yield* helpers.visit(args[1]!));
      if (isError(criterion)) return criterion;
      let resultKeys: readonly (readonly string[])[] = sourceKeys.value;
      if (args[2] && args[2]._tag !== "Missing") {
        const result = args[2];
        if (result._tag !== "Reference" && result._tag !== "Range") return error("#VALUE!");
        const offset = helpers.offsetReferenceKeys(source, result);
        if (Option.isNone(offset)) return error("#REF!");
        resultKeys = offset.value;
      }
      let matched = 0;
      let sum = 0;
      const averageValues: number[] = [];
      for (let row = 0; row < sourceKeys.value.length; row++)
        for (let col = 0; col < sourceKeys.value[row]!.length; col++) {
          const candidate = scalar(yield* helpers.get(sourceKeys.value[row]![col]!));
          if (!matchesCriterion(candidate, criterion, helpers.options.criteria)) continue;
          matched++;
          if (name === "COUNTIF") continue;
          const resultKey = resultKeys[row]![col]!;
          if ((name === "SUMIF" || name === "AVERAGEIF") && helpers.options.grid) {
            const address = parseAddress(resultKey);
            if (
              Option.isSome(address) &&
              (address.value.row > helpers.options.grid.rows ||
                address.value.column > helpers.options.grid.columns)
            )
              continue;
          }
          const value = scalar(yield* helpers.get(resultKey));
          if (isError(value)) return value;
          if (value._tag === "Number") {
            if (name === "SUMIF") sum += value.value;
            else averageValues.push(value.value);
          }
        }
      if (name === "COUNTIF") return number(matched);
      if (name === "SUMIF") return number(sum);
      return averageValues.length ? number(average(averageValues)) : error("#DIV/0!");
    }),
  );
}

/** ODF 1.4 Small Group statistics & conditional aggregate functions. */
export const smallStatsPack: FunctionPack = {
  name: "stats:small",
  names: smallStatsNames,
  evaluate: (name, args, context) =>
    name === "STDEV" || name === "STDEVP" || name === "VAR" || name === "VARP"
      ? smallExtra(name, args, context.referenceArguments)
      : Option.none(),
  evaluateSpecial: evaluateConditionalAggregate,
};

/** ODF 1.4 Medium Group statistics & multi-criteria aggregate functions (MEDIAN, PERCENTILE, SUMIFS, COUNTIFS, AVERAGEIFS, MAXIFS, MINIFS, ...). */
export const mediumStatsPack: FunctionPack = {
  name: "stats:medium",
  names: new Set(mediumStatsNames),
  evaluate: (name, args, context) => evaluateMediumStats(name, args, context.referenceArguments),
};

/** Combined Small + Medium Group statistics & conditional aggregate function pack. */
export const statsPack: FunctionPack = mergePacks("stats", smallStatsPack, mediumStatsPack);
