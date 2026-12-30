import type { CarrierPlugin } from "../types.js";
import { createModel04Plugin, type Model04Data } from "./model-04.js";

/**
 * model-07: affiliate company that shares the model-04 rating manual.
 * Reuses the model-04 rating algorithm; the data file carries this company's own
 * base rates and assessment surcharge values.
 */
export function createModel07Plugin(data: Model04Data): CarrierPlugin {
  const base = createModel04Plugin(data);
  return {
    ...base,
    helpInsureNames: ["GARRISON PROPERTY AND CASUALTY INSURANCE COMPANY"],
  };
}
