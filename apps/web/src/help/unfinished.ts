import type { Report } from "./report";

type Typed = Pick<Report, "happened" | "expected">;

const nothing: Typed = { happened: "", expected: "" };
let typed = nothing;

export const unfinishedReport = () => typed;

export function keepUnfinishedReport(report: Typed) {
  typed = report;
}

export function forgetUnfinishedReport() {
  typed = nothing;
}
