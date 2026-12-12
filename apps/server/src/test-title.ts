import { appendFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const titleAnswers = ["normal", "long", "empty", "failure", "hang", "held"] as const;
export type TitleAnswer = (typeof titleAnswers)[number];

export async function testTitle(
  answer: string,
  text: string,
  options: Record<string, unknown>,
): Promise<string> {
  const folder = process.cwd();
  const report = {
    pid: process.pid,
    folder,
    files: readdirSync(folder),
    mode: statSync(folder).mode & 0o777,
    ...options,
  };
  appendFileSync(join(homedir(), "title-calls"), JSON.stringify(report) + "\n");
  if (answer === "held") {
    while (!existsSync(join(homedir(), "release-title"))) await delay(20);
  }
  switch (answer) {
    case "long":
      return '\n"**Title: Fix\u0001 the build.**"\n'.padEnd(20_000, "x");
    case "empty":
      return "";
    case "failure":
      process.exit(1);
    case "hang":
      setInterval(() => {}, 60_000);
      return new Promise<never>(() => {});
    default:
      return "Task " + text.trim().split(/\s+/u).slice(0, 7).join(" ");
  }
}
