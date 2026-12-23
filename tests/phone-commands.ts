import { createInterface } from "node:readline";

export type Commands = Record<string, (...args: never[]) => unknown>;

/**
 * Does what a test of the phone asks for, until the end of stdin. Each line there is a JSON array of
 * a command and its arguments, and gets one line of stdout with its `value` or `error`.
 */
export async function answerCommands(commands: Commands): Promise<void> {
  for await (const line of createInterface({ input: process.stdin })) {
    const [command, ...args] = JSON.parse(line) as [string, ...never[]];
    let answer: object;
    try {
      answer = { value: (await commands[command]!(...args)) ?? null };
    } catch (error) {
      answer = { error: String(error) };
    }
    process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}
