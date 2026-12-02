import type { FunctionPack } from "../FunctionPack.js";
import { smallDatabase } from "../SmallDatabase.js";

const databaseNames = new Set([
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

/** ODF 1.4 Small Group database functions. */
export const databasePack: FunctionPack = {
  name: "database",
  names: databaseNames,
  evaluate: (name, args, context) => smallDatabase(name, args, context.options.criteria),
};
