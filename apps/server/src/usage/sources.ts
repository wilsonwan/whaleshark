import {
  maxAgents,
  maxAgentTextLength,
  type Result,
  type SettingsValues,
  type UsageSource,
} from "@whaleshark/protocol";
import type { AgentAdapter, AgentCheck } from "../adapter.ts";
import { cutString } from "../item-size.ts";
import type { NativeHistory } from "./native.ts";

interface Options {
  adapters: readonly AgentAdapter[];
  settings: Pick<SettingsValues, "agentDetails" | "agentPreferences" | "usageSources">;
  history: Pick<NativeHistory, "exists">;
  check: (adapter: AgentAdapter) => Promise<Pick<AgentCheck, "state">>;
}

/** The agents that a person can allow or refuse. It reads no conversation and asks for no limits. */
export async function usageSources(options: Options): Promise<Result<"usage.sources">> {
  const { adapters, settings, history, check } = options;
  const found = await Promise.all(
    adapters.slice(0, maxAgents).map(async (adapter): Promise<UsageSource[]> => {
      const { id, name, capabilities } = adapter;
      const isOff = settings.agentPreferences?.[id]?.off === true;
      if (isOff && settings.usageSources?.[id] === undefined) return [];
      const [hasHistory, limits] = await Promise.all([
        history.exists(id),
        capabilities.limits && check(adapter).then(({ state }) => state !== "missing"),
      ]);
      if (!hasHistory && !limits) return [];
      const shown = settings.agentDetails?.[id]?.name ?? cutString(name, maxAgentTextLength);
      return [{ agent: id, name: shown, history: hasHistory, limits }];
    }),
  );
  return { agents: found.flat() };
}
