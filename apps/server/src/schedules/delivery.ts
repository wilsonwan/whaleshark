import type { ParsedParams, Result, PermissionMode, Schedule } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";

export class DeliveryBlockedByMove extends MethodError {
  constructor() {
    super("session_busy", "A move is in progress in this folder.");
  }
}

export const scheduleDelivery = Symbol("schedule");

export interface Scheduled {
  id?: string;
  signal: AbortSignal;
  /** What it does in a session that works, unless it waits there. */
  into?: "steer" | "fresh";
  mode?: () => PermissionMode;
  guard?: () => void;
  validateFolder?: () => Promise<string>;
  report?: (scrub: (text: string) => string) => string;
  created: (session: string) => void;
  accepted: () => void;
}

export function scheduled(params: object) {
  const delivery = (params as { [scheduleDelivery]?: Scheduled })[scheduleDelivery];
  if (delivery?.signal.aborted) throw new MethodError("cancelled", "The server is stopping");
  delivery?.guard?.();
  return delivery;
}

export function scheduleChoices(target: Schedule["target"]) {
  if (target.kind === "self") return ["self", target.session];
  const base = target.worktree?.base;
  return [
    target.project,
    target.agent,
    target.model,
    target.thinkingLevel,
    target.mode,
    target.worktree?.hint,
    base && base.kind !== "current" ? base.branch : undefined,
    base?.kind === "remote" ? base.remote : undefined,
  ];
}

/** A target as it is stored: waiting is the same as saying nothing. */
export function storedTarget(target: Schedule["target"], old?: Schedule["target"]) {
  if (target.kind === "new") return target;
  const { delivery, ...rest } = target;
  const kept = old?.kind === "self" && old.session === target.session ? old.delivery : undefined;
  const chosen = delivery ?? kept;
  return chosen === undefined || chosen === "queue" ? rest : { ...rest, delivery: chosen };
}

export interface DeliverySessions {
  start: (params: ParsedParams<"sessions.start">) => Promise<Result<"sessions.start">>;
  send: (
    params: ParsedParams<"sessions.send">,
  ) => Result<"sessions.send"> | Promise<Result<"sessions.send">>;
}

export async function deliverPrompt(
  sessions: DeliverySessions,
  source: { [scheduleDelivery]: Scheduled },
  target: ParsedParams<"sessions.start"> | string,
  text: string,
) {
  const session =
    typeof target === "string"
      ? target
      : (await sessions.start({ ...target, ...source })).session.id;
  source[scheduleDelivery].signal.throwIfAborted();
  await sessions.send({ session, text, delivery: "queue", ...source });
}
