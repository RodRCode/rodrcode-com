import type { CarrierPlugin } from "../types.js";
import { createModel04Plugin, type Model04Data, type Model04Tables } from "./model-04.js";
export function createModel05Plugin(data: Model04Data, sharedTables?: Model04Tables): CarrierPlugin {
  return createModel04Plugin(data, sharedTables);
}
