import {
  itemContentSchema,
  type ItemContent,
  type QuestionAnswer,
  type RequestDetails,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { secretMark } from "./given-secrets.ts";
import { mayChangeFiles } from "./reported-events.ts";
import type { RefusalRequest } from "./requests.ts";
import { StepText, type Scrub } from "./session-line-text.ts";

const allowLabel = "Let it do this";
const leaveOutLabel = "Go on without it";
const allowText =
  "I allow the step that was just refused, exactly as you tried it. Try it again, and do nothing beyond it.";
const leaveOutText =
  "Do not do the step that was just refused. Go on without it, or find another way that does not need it.";

const maxRepeatedCommand = 2000;

/** Marks an answer to the question, which `send` closes with the start of the turn. */
export const refusalAnswer = Symbol("refusal answer");

/** The refused step that the turn still stands at, once the agent reported `event`. */
export function refusedAfter(
  refused: ItemContent | undefined,
  event: Extract<AdapterEvent, { type: "item-added" | "item-changed" }>,
): ItemContent | undefined {
  if (event.refusedByAgent) return itemContentSchema.safeParse(event.content).data;
  return event.type === "item-added" && mayChangeFiles(event.content) ? undefined : refused;
}

function stepWords(step: ItemContent, scrub: Scrub): string {
  const words = new StepText("Using a tool", scrub);
  words.item("refused", step.kind === "tool" ? { ...step, status: "running" } : step, true);
  return words.text;
}

export function refusalQuestion(
  step: ItemContent,
  scrub: Scrub,
): Extract<RequestDetails, { kind: "question" }> {
  const words = stepWords(step, scrub);
  const sentence = words.endsWith("…") ? words : `${words}.`;
  return {
    kind: "question",
    questions: [
      {
        header: "Auto",
        text: `Auto did not allow this step: ${sentence} What should the agent do now?`,
        options: [
          {
            label: allowLabel,
            description:
              "The agent hears that you allow exactly this step. Auto checks it again and can still refuse.",
          },
          {
            label: leaveOutLabel,
            description: "The agent finds another way or leaves this step out.",
          },
        ],
        multiple: false,
        written: true,
      },
    ],
  };
}

function wholeCommand(step: ItemContent, scrub: Scrub): string | undefined {
  if (step.kind !== "tool" || step.tool.kind !== "command") return undefined;
  const { command } = step.tool;
  const isWhole =
    /\S/u.test(command) &&
    command.length <= maxRepeatedCommand &&
    !command.includes(secretMark) &&
    scrub(command) === command;
  return isWhole ? command : undefined;
}

function codeBlock(text: string): string {
  const ticks = Array.from(text.matchAll(/`+/gu), ([run]) => run.length);
  const fence = "`".repeat(Math.max(2, ...ticks) + 1);
  return `${fence}\n${text}\n${fence}`;
}

/** What the agent is sent for the person's answer. */
export function refusalMessage(
  { refused }: Pick<RefusalRequest, "refused">,
  { chosen, written }: QuestionAnswer,
  scrub: Scrub,
): string {
  const parts: string[] = [];
  if (chosen.includes(allowLabel)) {
    parts.push(allowText);
    const command = wholeCommand(refused, scrub);
    if (command !== undefined) parts.push(codeBlock(command));
  }
  if (chosen.includes(leaveOutLabel)) parts.push(leaveOutText);
  if (written) parts.push(written);
  return parts.join("\n\n");
}
