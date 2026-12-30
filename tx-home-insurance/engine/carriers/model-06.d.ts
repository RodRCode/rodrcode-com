import type { CarrierPlugin } from "../types.js";
import { type Model04Data } from "./model-04.js";
/**
 * model-06: affiliate company that shares the model-04 rating manual.
 * Reuses the model-04 rating algorithm; the data file carries this company's own
 * base rates and assessment surcharge values.
 */
export declare function createModel06Plugin(data: Model04Data): CarrierPlugin;
