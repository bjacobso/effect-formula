export { functionPacks } from "../CoreEngine.js";
export { type FunctionPack, mergePacks, pickFunctions } from "../FunctionPack.js";
export { databasePack } from "./database.js";
export { datePack, mediumDatePack, smallDatePack } from "./date.js";
export { financePack } from "./finance.js";
export { infoPack } from "./info.js";
export { lookupPack, mediumLookupPack, smallLookupPack } from "./lookup.js";
export { mathPack, mediumMathPack, smallMathPack } from "./math.js";
export { mediumStatsPack, smallStatsPack, statsPack } from "./stats.js";
export { mediumTextPack, smallTextPack, textPack } from "./text.js";

import type { FunctionPack } from "../FunctionPack.js";
import { databasePack } from "./database.js";
import { mediumDatePack, smallDatePack } from "./date.js";
import { financePack } from "./finance.js";
import { infoPack } from "./info.js";
import { mediumLookupPack, smallLookupPack } from "./lookup.js";
import { mediumMathPack, smallMathPack } from "./math.js";
import { mediumStatsPack, smallStatsPack } from "./stats.js";
import { mediumTextPack, smallTextPack } from "./text.js";

/** All ODF 1.4 Small Group built-in function packs. */
export const smallGroupPacks: readonly FunctionPack[] = [
  infoPack,
  smallMathPack,
  smallTextPack,
  smallDatePack,
  smallLookupPack,
  smallStatsPack,
  financePack,
  databasePack,
];

/** All ODF 1.4 Medium Group & modern built-in function packs. */
export const mediumGroupPacks: readonly FunctionPack[] = [
  mediumMathPack,
  mediumTextPack,
  mediumDatePack,
  mediumLookupPack,
  mediumStatsPack,
];

/** All built-in function packs (Small Group + Medium Group + modern). */
export const allFunctionPacks: readonly FunctionPack[] = [...smallGroupPacks, ...mediumGroupPacks];
