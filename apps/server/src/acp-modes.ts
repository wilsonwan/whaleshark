import { RequestError } from "@agentclientprotocol/sdk";
import {
  maxAgentTextLength,
  permissionModes,
  type PermissionMode,
  type AcpSelection,
  type OfferedMode,
} from "@whaleshark/protocol";
import type { ModeSwitch } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { chooseMode, readId, type ModeTarget } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import type { AcpLink } from "./acp-stream.ts";
import { legacyMode } from "./acp-offers.ts";
import { acpTexts } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";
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

export function permissionChoice(
  hooks: AcpHooks,
  mode: PermissionMode,
  answer: unknown,
  current?: string,
) {
  const setting = hooks.permissionOption;
  const value = setting?.values[mode];
  const id = hooks.modes?.[mode];
  if (
    !setting ||
    !value ||
    !id ||
    !isObject(answer) ||
    !Array.isArray(answer.configOptions) ||
    hooks.clientAccepted?.(answer._meta) === false ||
    hooks.modeAllowed?.(mode, answer.configOptions) === false
  )
    return;
  const base = chooseMode(answer, id);
  const actual = current ?? currentMode(answer);
  if (!actual || !base) return;
  const options: unknown[] = answer.configOptions.filter(
    (entry: unknown) => isObject(entry) && entry.id === setting.id,
  );
  const [option] = options;
  if (
    options.length !== 1 ||
    !isObject(option) ||
    option.type !== "select" ||
    !Array.isArray(option.options) ||
    !option.options.some((entry: unknown) => isObject(entry) && entry.value === value)
  )
    return;
  const permission: ModeTarget = { type: "config", configId: setting.id, value };
  return {
    base: actual === id,
    current: actual === id && option.currentValue === value,
    selector: base.target,
    target: actual === id && option.currentValue !== value ? permission : base.target,
  };
}

export function confirmsSelection(
  target: ModeTarget | undefined,
  choice: ReturnType<typeof permissionChoice>,
  setting: string,
) {
  if (!target || !choice?.base) return false;
  if (target.type === "mode") return true;
  if (target.configId === setting) return choice.current;
  return choice.selector.type === "config" && choice.selector.configId === target.configId;
}

export class SelectionEvidence {
  invalid = false;
  #matched = false;
  latest?: boolean;
  superseded = 0;

  update(target: ModeTarget, choice: ReturnType<typeof permissionChoice>, setting: string) {
    const valid =
      choice &&
      (target.type === "mode" ||
        (target.configId === setting
          ? choice.base
          : choice.selector.type === "config" && choice.selector.configId === target.configId));
    const matches = valid ? confirmsSelection(target, choice, setting) : undefined;
    if (matches === undefined) this.invalid = true;
    if (this.latest === false) this.superseded++;
    this.latest = matches;
    this.#matched ||= matches === true;
  }

  reply(matches: boolean) {
    if (this.latest === false && !this.#matched && matches) this.superseded++;
    if (this.invalid || !matches || (this.#matched && !this.latest)) return false;
    this.latest = true;
    return true;
  }
}

export class AcpModes {
  readonly #log?: (line: string) => void;
  readonly #clean: TextCleaner;
  #settings?: unknown;
  #current?: string;
  #selecting?: { mode: PermissionMode; drift?: ModeTarget | null };
  #confirm?: (state: unknown, current?: string) => boolean;
  readonly #hooks: AcpHooks;
  readonly #clock: SessionClock;
  readonly #targets = new Map<string, ModeTarget>();
  readonly #blocked = new Set<PermissionMode>();
  #mode: PermissionMode;
  #initial?: string;
  #selection?: Selection;
  #openingMode: string | null | undefined;
  #verified = false;
  choices: AcpSelection = [];

  constructor(
    hooks: AcpHooks,
    mode: PermissionMode,
    clock: SessionClock,
    clean: TextCleaner,
    log?: (line: string) => void,
  ) {
    this.#clean = clean;
    this.#log = log;
    this.#hooks = hooks;
    this.#mode = mode;
    this.#clock = clock;
  }

  get mode() {
    return this.#mode;
  }
  get selectingSettings() {
    return this.#selecting !== undefined;
  }
  get verified() {
    return this.#verified;
  }
  get customMode() {
    if (!this.#hooks.custom) return;
    const target = this.#targets.get(this.#target(this.#mode) ?? "");
    const selector = target?.type === "config" ? target.configId : legacyMode;
    if (!target) return;
    const value = this.choices.find((item) => item.id === selector)?.value;
    return permissionModes.some((mode) => mode === value) ? undefined : value;
  }
  /** Whether a value of the mode selector belongs to Permissions, which alone may set it. */
  ownsMode(value: string) {
    return (
      permissionModes.some((mode) => mode === value) ||
      offeredModes(this.#hooks).some(({ mode }) => this.#target(mode) === value)
    );
  }
  canAdvance(child: boolean) {
    return (
      !this.customMode &&
      (!child || !this.#requiresPolicy(this.#mode)) &&
      this.#mode === "full-access" &&
      (!this.#hooks.modes ||
        this.#hooks.modes["full-access"] === "app" ||
        !!this.#hooks.permissionOption)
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
    if (this.#hooks.permissionOption) {
      this.#settings = answer;
      const choice = permissionChoice(this.#hooks, this.#mode, answer);
      if (!choice) return this.#refused();
      if (!choice.current) return undefined;
      this.#verified = true;
      return { outcome: "switched" };
    }
    const id = currentMode(answer);
    if (this.#hooks.custom && this.#mode === "auto" && this.#hooks.modes?.auto === "initial") {
      this.#verified = true;
      return { outcome: "switched" };
    }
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
    if (this.#hooks.custom && this.#hooks.modes?.auto === "initial") return false;
    if (this.#hooks.permissionOption) {
      if (update.sessionUpdate === "config_option_update") {
        this.#current = undefined;
        this.#settings = update;
        if (this.#confirm) {
          this.#confirm(update);
          return false;
        }
      } else if (update.sessionUpdate === "current_mode_update") {
        this.#current = readId(update.currentModeId) ?? "";
        if (this.#confirm?.(this.#settings, this.#current)) return false;
      } else return false;
      const choice = permissionChoice(
        this.#hooks,
        this.#selecting?.mode ?? this.#mode,
        this.#settings,
        this.#current,
      );
      if (choice?.current) return false;
      if (this.#selecting && !this.#confirm && this.#selecting.drift !== null)
        this.#selecting.drift = choice?.target ?? null;
      this.#verified = false;
      return true;
    }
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
      ((id === this.#target(this.#mode) && id && this.#targets.has(id)) ||
        (id && this.#verified && id === this.customMode)) &&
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
    this.#confirm?.(undefined);
    this.#selection?.wake();
    this.#verified = false;
  }

  async #selectSettings(
    mode: PermissionMode,
    link: AcpLink,
    sessionId: string,
    limit: number,
    observe?: (answer: unknown) => void,
  ): Promise<ModeSwitch> {
    const failed = { outcome: "failed", text: acpTexts.didNotAnswer(this.#hooks.name) } as const;
    if (this.#settings === undefined) return failed;
    let restore: ModeTarget | undefined;
    for (let step = 0; step < 2; step++) {
      const choice = permissionChoice(this.#hooks, mode, this.#settings, this.#current);
      if (!choice) return this.#refused();
      if (!restore && choice.current) {
        this.#verified = true;
        return this.remember(mode);
      }
      const target = restore ?? choice.target;
      const previous = this.#verified;
      this.#verified = false;
      const setting = this.#hooks.permissionOption!.id;
      const selectingSetting = target.type === "config" && target.configId === setting;
      const evidence = new SelectionEvidence();
      let confirmed = false;
      let expired = false;
      let waiting = false;
      let resolve: () => void = () => {};
      const promise = new Promise<void>((wake) => {
        resolve = wake;
      });
      this.#selecting = { mode };
      const finish = (success: boolean) => {
        this.#clock.clearTimeout(timer);
        this.#confirm = undefined;
        confirmed = success;
        resolve();
      };
      const timer = this.#clock.setTimeout(() => {
        expired = true;
        finish(false);
      }, limit);
      this.#confirm = (state, current) => {
        const next = permissionChoice(this.#hooks, mode, state, current);
        if (current !== undefined && selectingSetting && next?.base) return true;
        evidence.update(target, next, setting);
        if (waiting && (evidence.invalid || evidence.latest)) finish(!evidence.invalid);
        return current === undefined || !selectingSetting;
      };
      const reply = (answer: unknown) => {
        if (!this.#confirm) return;
        if (isObject(answer) && ("configOptions" in answer || "modes" in answer)) {
          observe?.(answer);
          const next = permissionChoice(this.#hooks, mode, answer);
          this.#current = undefined;
          this.#settings = answer;
          finish(evidence.reply(confirmsSelection(target, next, setting)));
        } else if (evidence.invalid || evidence.latest) finish(!evidence.invalid);
        else waiting = true;
      };
      try {
        if (target.type === "mode")
          await link.request(
            "session/set_mode",
            { sessionId, modeId: target.modeId },
            limit,
            reply,
          );
        else
          await link.request(
            "session/set_config_option",
            { sessionId, configId: target.configId, value: target.value },
            limit,
            reply,
          );
        await promise;
        await link.settled();
        if (expired) this.#settings = undefined;
        if (!confirmed || this.#selecting.drift === null) return this.#refused();
        restore = this.#selecting.drift;
        if (restore) continue;
        if (permissionChoice(this.#hooks, mode, this.#settings, this.#current)?.current) {
          this.#verified = true;
          return this.remember(mode);
        }
      } catch (error) {
        if (!(error instanceof RequestError) || (error.code !== -32602 && error.code !== -32601)) {
          if (expired || evidence.latest === undefined) this.#settings = undefined;
          return failed;
        }
        this.#verified = previous && evidence.latest === undefined && !evidence.invalid;
        return this.#refused();
      } finally {
        this.#clock.clearTimeout(timer);
        this.#confirm = undefined;
        this.#selecting = undefined;
        this.#log?.(
          `Selection ${selectingSetting ? "allow_all" : "mode"} confirmed=${confirmed} superseded=${evidence.superseded}`,
        );
      }
    }
    return this.#refused();
  }

  async select(
    mode: PermissionMode,
    link: AcpLink,
    sessionId: string,
    limit: number,
    observe?: (answer: unknown) => void,
  ): Promise<ModeSwitch> {
    if (this.#hooks.permissionOption)
      return this.#selectSettings(mode, link, sessionId, limit, observe);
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
      const text = this.#clean.line(error.message.trim(), maxAgentTextLength);
      return { outcome: "refused", text: text || acpTexts.modeUnavailable(this.#hooks.name) };
    } finally {
      if (timer !== undefined) this.#clock.clearTimeout(timer);
      this.#selection = undefined;
    }
  }
}
