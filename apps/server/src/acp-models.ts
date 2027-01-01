import { readJsonFile, writeJsonFile } from "./dictation/json-file.ts";
import { RequestError } from "@agentclientprotocol/sdk";
import {
  agentModelSchema,
  maxModels,
  maxThinkingLevels,
  maxModelDescriptionLength,
  maxModelNameLength,
  maxThinkingLevelNameLength,
  modelIdSchema,
  thinkingLevelIdSchema,
  type AgentModel,
  type ThinkingLevel,
} from "@whaleshark/protocol";
import type { ModelSwitch } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { readId } from "./acp-answers.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import type { AcpLink } from "./acp-stream.ts";
import { acpTexts } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";

function selector(options: unknown[], category: string) {
  const matches = options.filter(
    (row): row is Fields =>
      isObject(row) &&
      (category === "contextTier" ? row.id === category : row.category === category),
  );
  if (!matches.length) return;
  const [row] = matches;
  const id = readId(row?.id);
  if (
    !row ||
    matches.length !== 1 ||
    row.type !== "select" ||
    !Array.isArray(row.options) ||
    !id ||
    options.some((other) => other !== row && isObject(other) && other.id === id)
  )
    return null;
  return { id, current: row.currentValue, options: row.options as unknown[] };
}

function* entries(options: unknown[]) {
  for (const row of options) {
    if (!isObject(row)) continue;
    if (Array.isArray(row.options)) {
      for (const child of row.options as unknown[]) if (isObject(child)) yield child;
    } else yield row;
  }
}

export function label(value: unknown, limit: number, clean: TextCleaner) {
  return typeof value === "string" && value ? clean.line(value, limit) : null;
}

export function modelOptions(answer: unknown, clean: TextCleaner, legacy = false) {
  if (!isObject(answer)) return;
  const config = Array.isArray(answer.configOptions) ? answer.configOptions : [];
  const selected = selector(config, "model");
  const state = legacy && isObject(answer.models) ? answer.models : undefined;
  const model =
    selected === undefined && state && Array.isArray(state.availableModels)
      ? {
          id: null,
          current: state.currentModelId,
          options: state.availableModels
            .filter(isObject)
            .map((row) => ({ ...row, value: row.modelId })),
        }
      : selected;
  if (!model) return;
  const level = model.id === null ? undefined : selector(config, "thought_level");
  const window = selector(config, "contextTier");
  const tiers = window
    ? [...entries(window.options)].map((row) => thinkingLevelIdSchema.safeParse(row.value).data)
    : [];
  const tier = tiers.find((id) => id && id === window?.current);
  const levels: ThinkingLevel[] = [];
  if (level)
    for (const entry of entries(level.options)) {
      const id = thinkingLevelIdSchema.safeParse(entry.value).data;
      if (id && clean.whole(id) === id && !levels.some((row) => row.id === id))
        levels.push({ id, name: label(entry.name, maxThinkingLevelNameLength, clean) ?? id });
      if (levels.length === maxThinkingLevels) break;
    }
  const models: AgentModel[] = [];
  const ids = new Set<string>();
  for (const entry of entries(model.options)) {
    const id = modelIdSchema.safeParse(entry.value).data;
    if (!id || clean.whole(id) !== id || ids.has(id)) continue;
    const current = id === model.current;
    const parsed = agentModelSchema.safeParse({
      id,
      name: label(entry.name, maxModelNameLength, clean) ?? id,
      description: label(entry.description, maxModelDescriptionLength, clean),
      default: current,
      thinkingLevels: current ? levels : [],
      defaultThinkingLevel: current
        ? (levels.find((row) => row.id === level?.current)?.id ?? null)
        : null,
    });
    if (!parsed.success) continue;
    models.push(parsed.data);
    ids.add(id);
    if (models.length === maxModels) break;
  }
  if (!models.length) return;
  const current = models.find((row) => row.default);
  return {
    models,
    retiredLevel:
      current && level && !current.defaultThinkingLevel && levels.length
        ? thinkingLevelIdSchema.safeParse(level.current).data
        : undefined,
    retired: !current ? modelIdSchema.safeParse(model.current).data : undefined,
    modelId: model.id,
    levelId: level?.id,
    current,
    tier,
    tiers,
    ambiguous:
      window === null ||
      (!!window && (!tier || tiers.includes(undefined) || new Set(tiers).size !== tiers.length)) ||
      level === null ||
      (!!level && !current?.defaultThinkingLevel),
  };
}

type Options = NonNullable<ReturnType<typeof modelOptions>>;
type Pair = { model: string; level: string | null; tier?: string };

function effective(state?: Options): Pair | undefined {
  if (state?.current && !state.ambiguous)
    return { model: state.current.id, level: state.current.defaultThinkingLevel, tier: state.tier };
}

function omitsModelOptions(answer: unknown) {
  return (
    isObject(answer) &&
    Array.isArray(answer.configOptions) &&
    !answer.configOptions.some(
      (row: unknown) =>
        isObject(row) && (row.category === "model" || row.category === "thought_level"),
    )
  );
}

export class AcpModels {
  readonly #hooks: AcpHooks;
  readonly #show: (id?: string, name?: string) => void;
  readonly #clean: TextCleaner;
  #state?: Options;
  #replayed?: Options;

  #initial?: Pair;
  #catalog?: AgentModel[];
  #selectedDefault?: Pair;
  #check?: (state: Options | undefined, answer: unknown) => void;

  constructor(hooks: AcpHooks, clean: TextCleaner, show: (id?: string, name?: string) => void) {
    this.#clean = clean;
    this.#hooks = hooks;
    this.#show = show;
  }

  replay(update: unknown) {
    this.#replayed = modelOptions(update, this.#clean, this.#hooks.custom) ?? this.#replayed;
  }

  initialize(reply: unknown) {
    this.#catalog = this.#hooks.initializeModels?.(reply, this.#clean);
  }

  get resetOnResume() {
    return (
      !this.#hooks.sessionModelDefaults ||
      this.#catalog?.some((row) => row.default) ||
      this.#initial !== undefined
    );
  }

  get selection() {
    return effective(this.#state);
  }

  /**
   * For a conversation that was opened again without a chosen level: the agent does not say which
   * level is the default of its model, so the level that the conversation was left with stands for it.
   */
  keepLevel() {
    if (this.#hooks.sessionModelDefaults) this.#selectedDefault = effective(this.#state);
  }

  observe(answer: unknown, fresh = false, resume = false) {
    const state =
      modelOptions(answer, this.#clean, this.#hooks.custom) ??
      this.#replayed ??
      (resume ? this.#state : undefined);
    this.#replayed = undefined;
    if (
      !fresh &&
      this.#state?.modelId === null &&
      isObject(answer) &&
      !("models" in answer) &&
      Array.isArray(answer.configOptions) &&
      selector(answer.configOptions, "model") === undefined
    )
      return;
    this.#state = state;
    if (fresh) this.#initial = effective(state);
    const model = state?.current;
    this.#show(model?.id, model?.name);
    this.#check?.(state, answer);
  }

  conversationDefaults(path: string, reference: string, fresh: boolean) {
    const saved = fresh ? undefined : readJsonFile(path);
    if (fresh || (this.#hooks.custom && saved === undefined)) {
      this.#initial = effective(this.#state);
      if (this.#initial) writeJsonFile(path, { reference, initial: this.#initial });
      return;
    }
    if (!isObject(saved) || saved.reference !== reference || !isObject(saved.initial)) return;
    const model = modelIdSchema.safeParse(saved.initial.model);
    const level = thinkingLevelIdSchema.nullable().safeParse(saved.initial.level);
    if (!model.success || !level.success) return;
    const current = this.#state?.current;
    if (
      this.#hooks.custom &&
      (!this.#state?.models.some((row) => row.id === model.data) ||
        (current?.id === model.data &&
          level.data !== null &&
          !current.thinkingLevels.some((item) => item.id === level.data)))
    ) {
      this.#initial = effective(this.#state);
      return;
    }
    this.#initial = { model: model.data, level: level.data };
  }

  async change(
    model: string | null,
    level: string | null,
    link: Pick<AcpLink, "request" | "settled">,
    sessionId: string,
    policy: (answer: Fields) => boolean,
    fail: () => void,
    contextTier?: string,
  ): Promise<ModelSwitch> {
    const text = contextTier ? acpTexts.contextRefused : acpTexts.modelRefused(this.#hooks.name);
    const refused = { outcome: "refused", text } as const;
    const failed = { outcome: "failed", text } as const;
    const retired =
      this.#state?.retired ?? (this.#state?.retiredLevel ? this.#state.current?.id : undefined);
    const prior: Pair | undefined =
      effective(this.#state) ?? (retired ? { model: retired, level: null } : undefined);
    const target =
      model ??
      this.#catalog?.find((row) => row.default)?.id ??
      this.#initial?.model ??
      this.#hooks.defaults?.model;
    if (!prior || !target) return refused;
    if (!this.#state?.models.some((row) => row.id === target))
      return model === null || contextTier ? refused : { ...refused, unlisted: true };
    const desired =
      level ??
      this.#catalog?.find((row) => row.id === target)?.defaultThinkingLevel ??
      (this.#initial?.model === target
        ? this.#initial.level
        : this.#selectedDefault?.model === target
          ? this.#selectedDefault.level
          : this.#hooks.defaults?.level(target));
    if (
      this.#hooks.sessionModelDefaults &&
      level !== null &&
      !thinkingLevelIdSchema.safeParse(level).success
    )
      return refused;
    if (this.#state.modelId === null) {
      if (level !== null) return refused;
      if (prior.model === target) return { outcome: "switched" };
      try {
        await link.request("session/set_model", { sessionId, modelId: target }, 9000);
        const models = this.#state.models.map((row) => ({ ...row, default: row.id === target }));
        const current = models.find((row) => row.default);
        this.#state = { ...this.#state, models, current };
        this.#show(target, current?.name);
        return { outcome: "switched" };
      } catch (error) {
        if (error instanceof RequestError) return refused;
        fail();
        return failed;
      }
    }
    let wrote = false;
    let uncertain = false;
    const write = async (
      configId: string,
      value: string,
      expected: { model: string; level?: string | null; tier?: string },
    ) => {
      const before = this.selection ?? (retired ? prior : undefined);
      const levelId = this.#state?.levelId;
      if (!before) return false;
      let replied = false;
      let mismatch = false;
      let selectedLevel: string | null | undefined;
      this.#check = (state, answer) => {
        if (!replied && !state && omitsModelOptions(answer)) return;
        const current = effective(state);
        if (!current) {
          mismatch = true;
          return;
        }
        if (
          !replied &&
          current.model === before.model &&
          current.level === before.level &&
          current.tier === before.tier
        )
          return;
        if (
          current.model !== expected.model ||
          (expected.tier !== undefined && current.tier !== expected.tier)
        )
          mismatch = true;
        else if (expected.level !== undefined) mismatch ||= current.level !== expected.level;
        else if (this.#hooks.sessionModelDefaults) {
          if (selectedLevel === undefined) selectedLevel = current.level;
          else mismatch ||= current.level !== selectedLevel;
        } else mismatch ||= state?.levelId === levelId && current.level !== before.level;
      };
      try {
        await link.request(
          "session/set_config_option",
          { sessionId, configId, value },
          9000,
          (answer) => {
            replied = true;
            if (!isObject(answer) || !Array.isArray(answer.configOptions)) {
              uncertain = true;
              return;
            }
            this.observe(answer);
            if (!policy(answer) || !this.selection) uncertain = true;
          },
        );
        wrote = true;
        await link.settled();
        return replied && !uncertain && !mismatch && !!this.selection;
      } catch (error) {
        if (!(error instanceof RequestError) || (error.code !== -32602 && error.code !== -32601))
          uncertain = true;
        else {
          await link.settled();
          const current = effective(this.#state);
          if (!current) uncertain = true;
          else if (
            current.model !== prior.model ||
            current.level !== prior.level ||
            current.tier !== prior.tier
          )
            wrote = true;
        }
        return false;
      } finally {
        this.#check = undefined;
      }
    };
    const chooseModel = async (id: string, thinking: string | null | undefined) => {
      const state = this.#state;
      if (!state || state.modelId === null) return false;
      const changed = state.current?.id !== id;
      if (
        changed &&
        (!(await write(state.modelId, id, { model: id })) || this.#state?.modelId !== state.modelId)
      )
        return false;
      const next = this.#state;
      if (!next?.current || next.current.id !== id || (next.ambiguous && !next.retiredLevel))
        return false;
      if (
        next.retiredLevel &&
        level === null &&
        !next.current.thinkingLevels.some((row) => row.id === thinking)
      )
        thinking = next.current.thinkingLevels[0]?.id;
      const selected = changed && this.#hooks.sessionModelDefaults === true;
      if (selected) this.#selectedDefault = effective(next);
      if (thinking === undefined) return !next.levelId || selected;
      if (next.current.defaultThinkingLevel === thinking) return true;
      if (
        !thinking ||
        !next.levelId ||
        !next.current.thinkingLevels.some((row) => row.id === thinking)
      )
        return false;
      return (
        (await write(next.levelId, thinking, { model: id, level: thinking })) &&
        this.#state?.levelId === next.levelId
      );
    };
    const apply = async (id: string, thinking: string | null | undefined, tier?: string) => {
      if (!(await chooseModel(id, thinking))) return false;
      const selected = this.selection;
      if (!selected || selected.model !== id) return false;
      if (!tier || selected.tier === tier) return true;
      if (!this.#state?.tiers.includes(tier)) return false;
      return write("contextTier", tier, { model: id, level: selected.level, tier });
    };
    if (
      await apply(target, desired, contextTier ?? (target === prior.model ? prior.tier : undefined))
    )
      return { outcome: "switched" };
    if (uncertain || (wrote && (retired || !(await apply(prior.model, prior.level, prior.tier))))) {
      fail();
      return failed;
    }
    return refused;
  }
}
