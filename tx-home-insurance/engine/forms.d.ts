import type { FormFilterMode, FormGroup } from "./types.js";
export declare function classifyForm(formStr: string | null | undefined): FormGroup;
export declare function formatFormGroupLabel(group: FormGroup): string;
export declare function matchesFormFilter(candidateGroup: FormGroup, anchorGroup: FormGroup, mode: FormFilterMode): boolean;
