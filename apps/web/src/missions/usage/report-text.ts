import { missionLimits } from "@whaleshark/protocol";
import { plainText } from "../../git";
import { tokens } from "../../usage/report";
import { fileCount } from "../library-words";
import { type Kinds, kinds, type UsedModel, type UsedRow } from "./figures";

export interface ReportFacts {
  title: string;
  at: number;
  done: number;
  /** Missing for a server that keeps no files. */
  files: number | undefined;
  totals: Kinds;
  rows: readonly UsedRow[];
}

const names = {
  input: "input",
  output: "output",
  cacheWrite: "cache write",
  cacheRead: "cache read",
} as const;

const full = (count: bigint | string | number) => BigInt(count).toLocaleString();
const parts = (used: Kinds) => kinds.map((kind) => `${names[kind]} ${full(used[kind])}`).join(", ");
const figures = (used: Kinds) => `${full(tokens(used))} tokens (${parts(used)})`;

function rest({ models, ...used }: UsedRow["figures"]): Kinds | undefined {
  if (models.length < missionLimits.usageModels) return undefined;
  const left = { input: 0n, output: 0n, cacheWrite: 0n, cacheRead: 0n };
  for (const kind of kinds) {
    left[kind] = BigInt(used[kind]);
    for (const { tokens: own } of models) {
      if (!own) return undefined;
      left[kind] -= BigInt(own[kind]);
    }
    if (left[kind] < 0n) return undefined;
  }
  const { input, output, cacheWrite, cacheRead } = left;
  return input + output + cacheWrite + cacheRead > 0n
    ? {
        input: input.toString(),
        output: output.toString(),
        cacheWrite: cacheWrite.toString(),
        cacheRead: cacheRead.toString(),
      }
    : undefined;
}

/**
 * What a project used, as Markdown that also reads well as it is. `nameOf` gives the agent and the
 * model by the names that the app shows.
 */
export function reportText(
  { title, at, done, files, totals, rows }: ReportFacts,
  nameOf: (model: UsedModel) => string,
): string {
  const date = new Date(at).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const lines = rows.flatMap((row) => {
    const { models } = row.figures;
    const others = rest(row.figures);
    return [
      `- ${[`${row.name}: ${full(row.tokens)} tokens`, row.share, ...row.made].filter(Boolean).join(", ")}`,
      ...models.map((model) => {
        const name = plainText(nameOf(model));
        return model.tokens ? `  - ${name}: ${figures(model.tokens)}` : `  - ${name}`;
      }),
      ...(others ? [`  - Other models: ${figures(others)}`] : []),
    ];
  });
  return [
    `# ${plainText(title)}`,
    "",
    date,
    "",
    `- ${done === 1 ? "1 thread" : `${done} threads`} done`,
    ...(files === undefined ? [] : [`- ${fileCount(files)}`]),
    `- ${figures(totals)}`,
    "",
    "## Threads",
    "",
    ...lines,
    "",
  ].join("\n");
}
