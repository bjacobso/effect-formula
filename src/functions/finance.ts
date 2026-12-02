import type { FunctionPack } from "../FunctionPack.js";
import { smallFinance } from "../SmallFinance.js";

const financeNames = new Set([
  "DDB",
  "FV",
  "IRR",
  "NPER",
  "NPV",
  "PMT",
  "PV",
  "RATE",
  "SLN",
  "SYD",
]);

/** ODF 1.4 Small Group financial functions. */
export const financePack: FunctionPack = {
  name: "finance",
  names: financeNames,
  evaluate: (name, args, context) => smallFinance(name, args, context.referenceArguments),
};
