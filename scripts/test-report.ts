import { runReport } from "./test-report-run.ts";
import { formatReport, parseReportArgs, type TestReport } from "./test-report-summary.ts";
import { readFileSync, writeFileSync } from "node:fs";

const root = process.cwd();
const args = parseReportArgs(process.argv.slice(2));
const readReport = (path: string) => JSON.parse(readFileSync(path, "utf8")) as TestReport;

const { report, exitCode } = args.from
  ? { report: readReport(args.from), exitCode: 0 }
  : await runReport(root, args);
if (args.save) writeFileSync(args.save, `${JSON.stringify(report, null, 2)}\n`);
const baseline = args.baseline ? readReport(args.baseline) : undefined;
console.log(formatReport(report, { top: args.top, ...(baseline ? { baseline } : {}) }));
process.exitCode = exitCode;
