import type { AdapterEvent, AgentAdapter } from "../adapter.ts";
import type { GivenSecrets } from "../given-secrets.ts";
import type { SideChatSource } from "../sessions.ts";
import type { SessionTools } from "../tools/endpoint.ts";
import { releasing } from "../tools/releasing.ts";
import type { SideChatsOptions } from "./side-chats.ts";
import type { SideChatRecord } from "./store.ts";

/** What a session's agent knows, also when it went back and has not gone on yet. */
export const conversationOf = ({ reference, copyOf }: SideChatSource["session"]) =>
  reference === undefined ? copyOf : { reference };

export async function openCopy(
  options: SideChatsOptions,
  source: SideChatSource,
  adapter: AgentAdapter,
  tools: SessionTools,
  record: Pick<SideChatRecord, "id" | "agent" | "reference" | "usageSoFar">,
  secrets: GivenSecrets,
  generation: number,
  current: () => boolean,
  report: (event: AdapterEvent) => void,
  openingSignal?: AbortSignal,
) {
  const { session } = source;
  const { id, agent, reference } = record;
  const inherited = await options.environment();
  const trusted = await source.trusted();
  if (!current()) return undefined;
  const variables = options.variables(agent);
  const ofProject = options.projectVariables(session.project);
  secrets.addVariables(generation, [...variables.secrets, ...ofProject.secrets]);
  const granted = tools.grant(id);
  const same = session.agent === agent;
  try {
    const copyOf = reference === undefined ? conversationOf(session) : undefined;
    const usageSoFar = reference ? record.usageSoFar : options.usage.soFar(session.id);
    const opened = await adapter.open({
      refreshCatalogue: options.autoRefresh?.(),
      sessionId: id,
      openingSignal,
      folder: source.folder,
      ...(source.movedFrom && { movedFrom: source.movedFrom }),
      mode: "ask",
      model: same ? session.model : null,
      thinkingLevel: same ? session.thinkingLevel : null,
      ...(same && session.fast && { fast: true }),
      trusted,
      reference,
      ...(copyOf && { copyOf }),
      usageSoFar,
      imported: !!copyOf && !usageSoFar && options.usage.imported(session.agent, copyOf.reference),
      onlyTools: true,
      tools:
        tools === options.emptyTools
          ? { ...granted.tools, preAllowed: [], servers: [] }
          : granted.tools,
      report: (event) => {
        if (event.type === "exited") granted.revoke();
        if (event.type === "reference") options.store.addCopy(agent, event.reference);
        if (current()) report(event);
      },
      drop: (reason) =>
        options.log(`Dropped an event in side chat ${id}: ${secrets.scrub(reason)}`),
      rawLog: (line) => options.rawLog.write(id, secrets.scrub(line)),
      log: (line) => options.log(secrets.scrub(line)),
      clean: source.cleanCopy(secrets),
      env: { ...inherited, ...variables.env, ...ofProject.env },
      processes: options.processesFor(session.id),
    });
    return releasing(opened, granted.revoke, () => secrets.forget(generation));
  } catch (error) {
    granted.revoke();
    throw error;
  }
}
