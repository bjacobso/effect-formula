import { Option } from "effect";
import { type CriterionOptions, matchesCriterion } from "./Criterion.js";
import { average, dispersion } from "./Statistics.js";
import type { Scalar, Value } from "./Value.js";
import { error, isError, number, scalar } from "./Value.js";

function headerIndex(headers: readonly Scalar[], label: Scalar): number {
  if (label._tag !== "Text") return -1;
  const wanted = label.value.toLowerCase();
  return headers.findIndex(
    (header) => header._tag === "Text" && header.value.toLowerCase() === wanted,
  );
}
function fieldIndex(headers: readonly Scalar[], field: Scalar): number {
  if (field._tag === "Number") return Math.trunc(field.value) - 1;
  return headerIndex(headers, field);
}
function numeric(name: string, values: readonly number[]): Scalar {
  if (name === "DSUM") return number(values.reduce((a, b) => a + b, 0));
  if (name === "DPRODUCT") return number(values.length ? values.reduce((a, b) => a * b, 1) : 0);
  if (name === "DMIN") return number(values.length ? values.reduce((a, b) => Math.min(a, b)) : 0);
  if (name === "DMAX") return number(values.length ? values.reduce((a, b) => Math.max(a, b)) : 0);
  if (name === "DAVERAGE") return values.length ? number(average(values)) : error("#DIV/0!");
  const sample = name === "DSTDEV" || name === "DVAR";
  if (values.length < (sample ? 2 : 1)) return error("#DIV/0!");
  return number(dispersion(values, sample, name.startsWith("DSTDEV")));
}

const names = new Set([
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
export function smallDatabase(
  name: string,
  args: readonly Value[],
  criterionOptions?: CriterionOptions,
): Option.Option<Value> {
  return names.has(name)
    ? Option.some(evaluateDatabase(name, args, criterionOptions))
    : Option.none();
}
function evaluateDatabase(
  name: string,
  args: readonly Value[],
  criterionOptions?: CriterionOptions,
): Value {
  if (args.length !== 3) return error("#VALUE!");
  const databaseArg = args[0]!;
  const criteriaArg = args[2]!;
  if (isError(databaseArg)) return databaseArg;
  if (isError(criteriaArg)) return criteriaArg;
  if (databaseArg._tag !== "Range" || criteriaArg._tag !== "Range") return error("#VALUE!");
  const database = databaseArg.rows;
  const criteria = criteriaArg.rows;
  const headers = database[0];
  const criterionHeaders = criteria[0];
  if (
    !headers?.length ||
    !criterionHeaders?.length ||
    criteria.length < 2 ||
    database.some((row) => row.length !== headers.length) ||
    criteria.some((row) => row.length !== criterionHeaders.length)
  )
    return error("#VALUE!");
  const field = scalar(args[1]!);
  if (isError(field)) return field;
  const fieldIsOptional = name === "DCOUNTA" || name === "DCOUNT";
  const selected = field._tag === "Blank" && fieldIsOptional ? -1 : fieldIndex(headers, field);
  if (selected < 0 && !(field._tag === "Blank" && fieldIsOptional)) return error("#VALUE!");
  if (selected >= headers.length) return error("#VALUE!");
  const criterionHeaderError = criterionHeaders.find(isError);
  if (criterionHeaderError) return criterionHeaderError;
  const criteriaColumns = criterionHeaders.map((header) => headerIndex(headers, header));
  if (criteriaColumns.some((index) => index < 0 || index >= headers.length))
    return error("#VALUE!");
  const matches = database
    .slice(1)
    .filter((row) =>
      criteria
        .slice(1)
        .some((condition) =>
          condition.every(
            (criterion, index) =>
              criterion._tag === "Blank" ||
              matchesCriterion(row[criteriaColumns[index]!]!, criterion, criterionOptions),
          ),
        ),
    );
  if (name === "DGET")
    return matches.length === 1
      ? matches[0]![selected]!
      : error(matches.length ? "#NUM!" : "#VALUE!");
  if (name === "DCOUNTA")
    return number(
      selected < 0
        ? matches.length
        : matches.filter((row) => row[selected]!._tag !== "Blank").length,
    );
  if (name === "DCOUNT")
    return number(
      selected < 0
        ? matches.length
        : matches.filter((row) => row[selected]!._tag === "Number").length,
    );
  const values: number[] = [];
  for (const row of matches) {
    const value = row[selected]!;
    if (isError(value)) return value;
    if (value._tag === "Number") values.push(value.value);
  }
  return numeric(name, values);
}
