import { type FunctionPack, mergePacks } from "../FunctionPack.js";
import { evaluateMediumDate, mediumDateNames } from "../MediumDate.js";
import { smallDate } from "../SmallDate.js";

const smallDateNames = new Set([
  "DATE",
  "DAY",
  "HOUR",
  "MINUTE",
  "MONTH",
  "NOW",
  "SECOND",
  "TIME",
  "TODAY",
  "WEEKDAY",
  "YEAR",
]);

/** ODF 1.4 Small Group date & time functions. */
export const smallDatePack: FunctionPack = {
  name: "date:small",
  names: smallDateNames,
  evaluate: (name, args, context) => smallDate(name, args, context.options),
};

/** ODF 1.4 Medium Group date & time functions. */
export const mediumDatePack: FunctionPack = {
  name: "date:medium",
  names: new Set(mediumDateNames),
  evaluate: (name, args, context) => evaluateMediumDate(name, args, context.options),
};

/** Combined Small + Medium Group date & time function pack. */
export const datePack: FunctionPack = mergePacks("date", smallDatePack, mediumDatePack);
