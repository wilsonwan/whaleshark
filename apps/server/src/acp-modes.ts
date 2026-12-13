import { RequestError } from "@agentclientprotocol/sdk";
import {
  maxAgentTextLength,
  permissionModes,
  type PermissionMode,
  type OfferedMode,
} from "@whaleshark/protocol";
import type { ModeSwitch } from "./adapter.ts";
import { chooseMode, readId, type ModeTarget } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import type { AcpLink } from "./acp-stream.ts";
import { acpTexts } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";

export function offeredModes(hooks: AcpHooks): OfferedMode[] {
  return permissionModes.flatMap((mode): OfferedMode[] => {
    const target = (hooks.modes ?? { "full-access": "app" })[mode];
    if (!readId(target) || (target === "app" && mode !== "full-access")) return [];
    return [{ mode, enforcedBy: target === "app" ? "app" : "agent" }];
  });
}

type Selection = {
  mode: PermissionMode;
  id: string;
  mismatch: boolean;
  observed?: string;
  wake: () => void;
};

export function currentMode(answer: unknown): string | null | undefined {
  if (!isObject(answer)) return undefined;
  const ids: unknown[] = [];
  if (isObject(answer.modes)) ids.push(answer.modes.currentModeId);
  if (Array.isArray(answer.configOptions)) {
    for (const option of answer.configOptions) {
      if (isObject(option) && option.category === "mode") ids.push(option.currentValue);
    }
  }
  if (!ids.length) return undefined;
  return ids.every((id) => id === ids[0]) ? (readId(ids[0]) ?? null) : null;
}

export class AcpModes {
  readonly #hooks: AcpHooks;
  readonly #clock: SessionClock;
  readonly #targets = new Map<string, ModeTarget>();
  readonly #blocked = new Set<PermissionMode>();
  #mode: PermissionMode;
  #initial?: string;
  #selection?: Selection;
  #openingMode: string | null | undefined;
  #verified = false;

  constructor(hooks: AcpHooks, mode: PermissionMode, clock: SessionClock) {
    this.#hooks = hooks;
    this.#mode = mode;
    this.#clock = clock;
  }

  get mode() {
    return this.#mode;
  }
  get verified() {
    return this.#verified;
  }
  canAdvance(child: boolean) {
    return (
      (!child || !this.#requiresPolicy(this.#mode)) &&
      this.#mode === "full-access" &&
      (!this.#hooks.modes || this.#hooks.modes["full-access"] === "app")
    );
  }

  #target(mode: PermissionMode) {
    const target = this.#hooks.modes?.[mode];
    return mode === "full-access" && (!this.#hooks.modes || target === "app")
      ? (this.#hooks.fullAccessBase ?? this.#initial)
      : target;
  }

  #refused(): ModeSwitch {
    return { outcome: "refused", text: acpTexts.modeUnavailable(this.#hooks.name) };
  }

  remember(mode: PermissionMode): ModeSwitch {
    if (!offeredModes(this.#hooks).some((offer) => offer.mode === mode)) return this.#refused();
    this.#mode = mode;
    return { outcome: "switched" };
  }

  #requiresPolicy(mode: PermissionMode) {
    return !this.#hooks.opening && this.#hooks.modeAllowed?.(mode, []) === false;
  }

  #readPolicy(answer: unknown) {
    const accepted =
      this.#hooks.clientAccepted?.(isObject(answer) ? answer._meta : undefined) !== false;
    const options =
      isObject(answer) && Array.isArray(answer.configOptions) ? answer.configOptions : undefined;
    if (options) this.#blocked.clear();
    for (const mode of permissionModes) {
      if (!accepted || this.#hooks.modeAllowed?.(mode, options ?? []) === false)
        this.#blocked.add(mode);
    }
  }

  #readTargets(answer: unknown, configOnly = false) {
    this.#readPolicy(answer);
    for (const { mode } of offeredModes(this.#hooks)) {
      const id = this.#target(mode);
      if (id === undefined) continue;
      const choice = chooseMode(answer, id);
      if (choice) this.#targets.set(id, choice.target);
      else if (
        !configOnly ||
        this.#requiresPolicy(mode) ||
        this.#targets.get(id)?.type === "config"
      )
        this.#targets.delete(id);
    }
  }

  open(answer: unknown, confirmed = false): ModeSwitch | undefined {
    if (this.#hooks.opening) {
      const target = this.#target(this.#mode);
      if (!confirmed || !target || !this.#hooks.modeAllowed?.(this.#mode, [], confirmed))
        return this.#refused();
      this.#targets.set(target, { type: "mode", modeId: target });
      const current = this.#openingMode === undefined ? currentMode(answer) : this.#openingMode;
      if (
        current !== target &&
        ((current !== "plan" && current !== "ask") ||
          !isObject(answer) ||
          !chooseMode({ modes: answer.modes }, target))
      )
        return this.#refused();
      this.#verified = current === target;
      return this.#verified ? { outcome: "switched" } : undefined;
    }
    const id = currentMode(answer);
    if (id === null || !offeredModes(this.#hooks).some((offer) => offer.mode === this.#mode))
      return this.#refused();
    this.#initial = id === "auto" || id === this.#hooks.modes?.auto ? undefined : id;
    this.#readTargets(answer);
    const target = this.#target(this.#mode);
    if (target === undefined) {
      if (id !== undefined || !this.canAdvance(false) || this.#hooks.fullAccessBase !== undefined)
        return this.#refused();
    } else if (!this.#targets.has(target)) return this.#refused();
    if (target !== id) return undefined;
    if (this.#blocked.has(this.#mode)) return this.#refused();
    this.#verified = true;
    return { outcome: "switched" };
  }

  /** True when the session must restore its mode. */
  update(update: Fields): boolean {
    let id: string | null | undefined;
    if (update.sessionUpdate === "current_mode_update") id = readId(update.currentModeId) ?? null;
    else if (update.sessionUpdate === "config_option_update") {
      id = currentMode(update);
      if (this.#hooks.opening && id === undefined) return false;
      if (id === undefined) {
        this.#readPolicy(update);
        for (const mode of permissionModes) {
          if (this.#requiresPolicy(mode)) this.#blocked.add(mode);
        }
        if (this.#selection) {
          this.#recordPolicy(this.#selection);
          return false;
        }
        if (!this.#blocked.has(this.#mode)) return false;
        this.#verified = false;
        return true;
      }
      if (!this.#hooks.opening) this.#readTargets(update, true);
    } else return false;
    if (this.#hooks.opening && !this.#targets.size) {
      this.#openingMode = id;
      return false;
    }
    const selection = this.#selection;
    if (selection) {
      this.#recordPolicy(selection);
      selection.observed = id ?? undefined;
      selection.mismatch ||= id !== selection.id;
      selection.wake();
      return false;
    }
    if (
      id === this.#target(this.#mode) &&
      id &&
      this.#targets.has(id) &&
      !this.#blocked.has(this.#mode)
    )
      return false;
    this.#verified = false;
    return true;
  }

  #recordPolicy(selection: Selection) {
    if (this.#requiresPolicy(selection.mode))
      selection.mismatch ||= this.#blocked.has(selection.mode) || !this.#targets.has(selection.id);
  }

  close() {
    this.#selection?.wake();
    this.#verified = false;
  }

  async select(
    mode: PermissionMode,
    link: AcpLink,
    sessionId: string,
    limit: number,
    observe?: (answer: unknown) => void,
  ): Promise<ModeSwitch> {
    const id = this.#target(mode);
    if (this.#verified && id === this.#target(this.#mode)) {
      return this.#blocked.has(mode) ? this.#refused() : this.remember(mode);
    }
    if (id === undefined || (this.#blocked.has(mode) && this.#requiresPolicy(mode)))
      return this.#refused();
    const target = this.#targets.get(id);
    if (!target) return this.#refused();
    const previous = this.#verified;
    this.#verified = false;
    const selection: Selection = { mode, id, mismatch: false, wake: () => {} };
    const observed = new Promise<void>((resolve) => (selection.wake = resolve));
    this.#selection = selection;
    let timer: unknown;
    const failed = { outcome: "failed", text: acpTexts.didNotAnswer(this.#hooks.name) } as const;
    try {
      if (target.type === "config") {
        const answer = await link.request(
          "session/set_config_option",
          { sessionId, configId: target.configId, value: id },
          limit,
        );
        observe?.(answer);
        if (currentMode(answer) === undefined) return failed;
        const choice = chooseMode(answer, id);
        if (
          currentMode(answer) !== id ||
          choice?.target.type !== "config" ||
          choice.target.configId !== target.configId ||
          !choice.current
        )
          return this.#refused();
        this.#readTargets(answer, true);
      } else {
        timer = this.#clock.setTimeout(selection.wake, limit);
        const answer = await link.request("session/set_mode", { sessionId, modeId: id }, limit);
        if (isObject(answer) && Array.isArray(answer.configOptions)) observe?.(answer);
        const state = currentMode(answer);
        if (this.#requiresPolicy(mode)) {
          this.#readPolicy(answer);
          if (this.#blocked.has(mode) || (state !== undefined && !chooseMode(answer, id)?.current))
            return this.#refused();
        }
        if (state === undefined) await observed;
        else if (state !== id) return this.#refused();
        if (!selection.mismatch && !selection.observed && state === undefined) return failed;
      }
      this.#recordPolicy(selection);
      await link.settled();
      if (selection.mismatch || !this.#targets.has(id) || this.#blocked.has(mode))
        return this.#refused();
      this.#verified = true;
      return this.remember(mode);
    } catch (error) {
      if (!(error instanceof RequestError)) return failed;
      if (error.code !== -32602 && error.code !== -32601)
        return { outcome: "failed", text: acpTexts.unreadableAnswer(this.#hooks.name) };
      this.#verified =
        previous && !selection.observed && !selection.mismatch && !this.#blocked.has(this.#mode);
      const text = cutString(error.message.replace(/\p{Cc}/gu, " ").trim(), maxAgentTextLength);
      return { outcome: "refused", text: text || acpTexts.modeUnavailable(this.#hooks.name) };
    } finally {
      if (timer !== undefined) this.#clock.clearTimeout(timer);
      this.#selection = undefined;
    }
  }
}
