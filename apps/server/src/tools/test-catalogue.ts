import { z } from "zod";
import {
  maxResultBytes,
  defineTool,
  textInput,
  type ToolCall,
  type ToolEntry,
} from "./catalogue.ts";
import { firstTools } from "./first-tools.ts";

export const lookupQuery = "look up a record";
export const lookupResult = "The record says 42.";
export const largeResultBytes = maxResultBytes + 1024;
export const badToolName = "Bad-Name";
export const waitingText = "A test tool is waiting until its call is cancelled.";

function noticeThenWait({
  signal,
  sessions,
  session,
}: ToolCall<unknown>): Promise<{ text: string }> {
  sessions.addNotice(session, waitingText);
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve({ text: "Cancelled." }), { once: true });
  });
}

const empty = z.object({});

/** Tools only the test entry serves, beside the real ones. */
export const testOnlyTools: readonly ToolEntry[] = [
  defineTool({
    name: "test_lookup",
    title: "Look up a test record",
    description: "Looks up a record of the test catalogue. Only tests serve it.",
    area: "tests",
    input: z.object({ key: textInput(20).optional() }),
    core: false,
    askFirst: false,
    needsTurn: false,
    run: () => ({ text: lookupResult }),
  }),
  defineTool({
    name: "test_wait",
    title: "Wait until cancelled",
    description: "Waits until the call is cancelled. Only tests serve it.",
    area: "tests",
    input: empty,
    core: false,
    askFirst: false,
    needsTurn: false,
    run: noticeThenWait,
  }),
  defineTool({
    name: "test_turn_wait",
    title: "Wait during a turn",
    description:
      "Works only during a turn, and waits until the call is cancelled. Only tests serve it.",
    area: "tests",
    input: empty,
    core: false,
    askFirst: true,
    needsTurn: true,
    run: noticeThenWait,
  }),
  defineTool({
    name: "test_large",
    title: "Answer too much",
    description: `Returns ${largeResultBytes} bytes, more than a result may hold. Only tests serve it.`,
    area: "tests",
    input: empty,
    core: false,
    askFirst: false,
    needsTurn: false,
    run: () => ({ text: "x".repeat(largeResultBytes) }),
  }),
];

export function testTools(): ToolEntry[] {
  return [...firstTools(), ...testOnlyTools];
}

/** The real tools and one whose name breaks the catalogue's rules, which stops the server at start. */
export function badTools(): ToolEntry[] {
  return [
    ...firstTools(),
    defineTool({
      name: badToolName,
      title: "Broken",
      description: "Has a name the catalogue refuses.",
      area: "tests",
      input: empty,
      core: false,
      askFirst: false,
      needsTurn: false,
      run: () => ({ text: "" }),
    }),
  ];
}
