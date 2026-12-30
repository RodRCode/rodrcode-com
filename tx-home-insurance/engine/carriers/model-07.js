import { createModel04Plugin } from "./model-04.js";
/**
 * model-07: affiliate company that shares the model-04 rating manual.
 * Reuses the model-04 rating algorithm; the data file carries this company's own
 * base rates and assessment surcharge values.
 */
export function createModel07Plugin(data) {
    const base = createModel04Plugin(data);
    return {
        ...base,
        helpInsureNames: ["GARRISON PROPERTY AND CASUALTY INSURANCE COMPANY"],
    };
}
