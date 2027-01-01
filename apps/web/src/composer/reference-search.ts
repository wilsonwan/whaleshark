import {
  awaySessionId,
  composerReferencesFeature,
  errorCode,
  maxFindPaths,
  type ForgePullRequestSummary,
  type GitTarget,
} from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { agentChoices, agentSetup, pickerModels } from "../agents/preferences";
import { useLinked } from "../hub/context";
import { linkedRoute, type LinkedComputers } from "../hub/linked-computers";
import {
  connectionId,
  families,
  hasFeature,
  ready,
  splitId,
  useConnection,
  useFromSource,
  useSource,
  type SessionSource,
  type SourceState,
} from "../sessions";
import type { Draft } from "./drafts";
import { mention, type Offer, type ReferenceOffer, type Word } from "./offers";

type Links = ReturnType<LinkedComputers["picture"]>;
type Part = { rows: Offer[]; failure?: string; warning?: string };
type Search = Part & { loading: boolean };
const empty = () => undefined;
const idle = () => () => {};
const searchDelay = 120;

function ranked<T>(items: readonly T[], query: string, names: (row: T) => string[]) {
  const needle = query.toLowerCase();
  const first: T[] = [];
  const rest: T[] = [];
  for (const row of items) {
    const words = names(row).map((name) => name.toLowerCase());
    if (words.some((word) => word.startsWith(needle))) first.push(row);
    else if (words.some((word) => word.includes(needle))) rest.push(row);
  }
  return first.concat(rest).slice(0, maxFindPaths);
}

export function directoryOffers(
  state: SourceState,
  machine: string,
  project: string | undefined,
  session: string | undefined,
  query: string,
  links?: Pick<Links, "states">,
) {
  const here = state.machines.find((row) => row.id === machine)?.serverId;
  const computers = new Map(
    state.machines.filter((row) => ready(row.connection)).map((row) => [row.id, row]),
  );
  const tree = families(state.sessions);
  const mission = session ? tree.directory.get(session)?.mission : undefined;
  const owner = mission ?? (session ? tree.paths.get(session)?.parents.at(-1)?.mission : undefined);
  const matches = state.sessions
    .filter((row) => {
      if (row.id === session || !row.title) return false;
      if (row.machine !== machine && !computers.has(row.machine)) return false;
      if (!owner) return true;
      const other = row.mission ?? tree.paths.get(row.id)?.parents.at(-1)?.mission;
      if (other && (row.machine !== machine || other.id !== owner.id)) return false;
      return !(mission && !mission.part && row.mission?.id === mission.id);
    })
    .sort((a, b) => b.lastActivity - a.lastActivity);
  const sessions = ranked(matches, query, (row) => [row.title]).map((row): ReferenceOffer => {
    const local = row.machine === machine;
    const remote = computers.get(row.machine);
    const there = remote?.serverId;
    const id = computers.has(row.machine) ? (splitId(row.id)?.id ?? row.id) : row.id;
    const route =
      here &&
      there &&
      links &&
      linkedRoute(links.states.get(here), links.states.get(there), { uses: here, takes: there });
    const reference = local
      ? id
      : route && there
        ? awaySessionId({ role: "for", computer: there, session: id })
        : null;
    const folder = state.projects.find((p) => p.id === row.project);
    return {
      kind: "session",
      name: row.title,
      about: [!local && remote?.name, folder?.name, row.agentName, id].filter(Boolean).join(" · "),
      insertion: reference
        ? row.title + " (session_read " + JSON.stringify({ session: reference }) + ") "
        : row.title + " ",
      ...(!reference && { transcript: { machine: row.machine, id: row.id } }),
    };
  });
  const other = state.projects.filter(
    (p) =>
      p.machine === machine &&
      p.id !== project &&
      !p.archived &&
      !p.folderMissing &&
      !p.withoutFolder &&
      p.path,
  );
  const projects = ranked(other, query, (p) => [p.name, p.path.split("/").at(-1)!]).map(
    (p): ReferenceOffer => ({
      kind: "project",
      name: p.name,
      about: p.path,
      insertion: mention(p.path),
    }),
  );
  return { sessions, projects };
}

async function models(source: SessionSource, query: string): Promise<Part> {
  const listed = await source.listAgents();
  if (!listed.ok) return { rows: [], failure: listed.failure.message };
  const choices = agentChoices(source.getState()?.settings);
  const colon = query.lastIndexOf(":");
  const needle = colon < 0 ? query : query.slice(0, colon);
  const agent = colon < 0 ? "" : query.slice(colon + 1).toLowerCase();
  const agents = listed.value.filter(
    (a) =>
      a.state === "ready" &&
      a.capabilities.models &&
      !agentSetup(choices, a.id).off &&
      [a.id, a.name].some((name) => name.toLowerCase().includes(agent)),
  );
  const failures: string[] = [];
  const items = await Promise.all(
    agents.map(async (a) => {
      const reply = await source.listModels(a.id);
      if (!reply.ok) {
        failures.push(a.name + ": " + reply.failure.message);
        return [];
      }
      return pickerModels(reply.value, agentSetup(choices, a.id), null).map((model) => ({
        a,
        model,
      }));
    }),
  );
  const rows = ranked(items.flat(), needle, ({ model }) => [model.name, model.id]).map(
    ({ a, model }): ReferenceOffer => ({
      kind: "model",
      name: model.name,
      about: [a.name, model.provider, model.id].filter(Boolean).join(" · "),
      insertion:
        model.name + " (subagent_start " + JSON.stringify({ agent: a.id, model: model.id }) + ") ",
    }),
  );
  return { rows, failure: failures[0] };
}

async function pulls(
  source: SessionSource,
  project: string | undefined,
  session: string | undefined,
  query: string,
): Promise<Part> {
  const unavailable = "Pull requests need a folder with a supported repository.";
  if (!project) return { rows: [], failure: unavailable };
  const forge = source.forge(project, session);
  const number = /^\d+$/u.test(query) ? Number(query) : null;
  if (number !== null && (number < 1 || number > 2147483647)) return { rows: [] };
  const reply =
    number === null
      ? await forge.pullRequests({
          filter: { state: "all", sort: "updated", ...(query && { query }) },
        })
      : await forge.pullRequest({ number });
  if (!reply.ok) {
    const { code, message } = reply.failure;
    if (number !== null && code === errorCode.notFound) return { rows: [] };
    const missing =
      code === errorCode.notOnForge ||
      code === errorCode.notARepository ||
      code === errorCode.noRemote;
    return { rows: [], failure: missing ? unavailable + " " + message : message };
  }
  const page = reply.value;
  const { owner, name } = page.repository;
  const items: ForgePullRequestSummary[] = "items" in page ? [...page.items] : [page.pullRequest];
  if (!query) items.sort((a, b) => Number(!!b.sessions.length) - Number(!!a.sessions.length));
  return {
    rows: items.slice(0, maxFindPaths).map((item): ReferenceOffer => ({
      kind: "pull",
      name: "#" + item.number + " " + item.title,
      about: item.state,
      insertion: (item.url || owner + "/" + name + "#" + item.number) + " ",
    })),
    warning:
      "items" in page && (page.capped || page.unreadable || page.next)
        ? "More pull requests may match."
        : undefined,
  };
}

async function paths(source: SessionSource, target: GitTarget, query: string): Promise<Part> {
  const reply = hasFeature(source.getConnection(), composerReferencesFeature)
    ? await source.findFiles(target, query, true)
    : await source.findFiles(target, query);
  if (!reply.ok) return { rows: [], failure: reply.failure.message };
  const { paths, folders, complete } = reply.value;
  return {
    rows: [
      ...(folders ?? []).slice(0, maxFindPaths).map((path): Offer => ({ kind: "folder", path })),
      ...paths.slice(0, maxFindPaths).map((path): Offer => ({ kind: "file", path })),
    ],
    warning: complete ? undefined : "Not every file was searched.",
  };
}

async function chats(source: SessionSource, state: SourceState, query: string): Promise<Part> {
  const machines = source.forMachine
    ? state.machines
    : [{ id: source.machineId ?? "local", name: "This computer" }];
  const results = await Promise.all(
    machines.map(async (machine): Promise<{ rows: ReferenceOffer[]; failure?: string }> => {
      const from = source.forMachine?.(machine.id) ?? source;
      const status = from.getConnection();
      if (!ready(status) || !hasFeature(status, composerReferencesFeature)) return { rows: [] };
      const reply = await from.findChats(query);
      if (!reply.ok) return { rows: [], failure: reply.failure.message };
      return {
        rows: reply.value.chats.map((chat): ReferenceOffer => ({
          kind: "side",
          name: chat.title,
          about: [
            state.sessions.find((s) => s.id === chat.session)?.title ||
              splitId(chat.session)?.id ||
              chat.session,
            machine.name,
          ].join(" · "),
          insertion: chat.title + " ",
          transcript: { machine: machine.id, id: chat.id },
        })),
      };
    }),
  );
  return {
    rows: ranked(
      results.flatMap((part) => part.rows),
      query,
      (row) => [row.name],
    ),
    failure: results.find((part) => part.failure)?.failure,
  };
}

export function useReferenceSearch(
  target: GitTarget | null,
  word: Word | undefined,
  attempt: number,
  draft: Draft,
) {
  const source = useSource();
  const connection = useConnection();
  const linked = useLinked();
  const links = useSyncExternalStore<Links | undefined>(
    linked?.subscribe ?? idle,
    linked?.picture ?? empty,
  );
  const computers = useFromSource(
    (state) =>
      word &&
      state?.machines
        .map((row) => [row.id, row.serverId, connectionId(row.connection)].join("/"))
        .join(","),
  );
  const session = target?.session;
  const project = target?.project;
  const query = word?.query;
  const sign = word?.sign;
  const revision = draft.revision;
  const [result, setResult] = useState<Search>();
  const searching = useRef(false);
  useLayoutEffect(() => {
    searching.current = false;
    setResult(undefined);
  }, [source, connection, computers, session, project, sign, draft, links]);
  useLayoutEffect(() => {
    if (query === undefined || (!session && !project)) return;
    const state = source.getState();
    const current = state?.sessions.find((row) => row.id === session);
    const folder = project ?? current?.project;
    const machine =
      source.machineId ??
      current?.machine ??
      state?.projects.find((p) => p.id === folder)?.machine ??
      "local";
    let active = true;
    setResult((before) => ({
      loading: true,
      rows:
        sign === "@" && query.includes(":")
          ? []
          : (before?.rows.filter(
              (row) => "path" in row && row.path.toLowerCase().includes(query.toLowerCase()),
            ) ?? []),
    }));
    const wait = setTimeout(
      () => {
        const jobs: Promise<Part>[] = [];
        if (sign === "#") jobs.push(pulls(source, folder, session, query));
        else if (query.includes(":")) jobs.push(models(source, query));
        else {
          if (query && state) {
            const { sessions, projects } = directoryOffers(
              state,
              machine,
              folder,
              session,
              query,
              links,
            );
            jobs.push(
              Promise.resolve({ rows: sessions }),
              chats(source, state, query),
              Promise.resolve({ rows: projects }),
              models(source, query),
            );
          }
          jobs.push(paths(source, session ? { session } : { project: project! }, query));
        }
        const parts: Part[] = [];
        let pending = jobs.length;
        jobs.forEach((job, index) => {
          void job
            .catch(() => ({ rows: [], failure: "Search failed. Try again." }))
            .then((part) => {
              if (!active || draft.revision !== revision || source.getConnection() !== connection)
                return;
              parts[index] = part;
              setResult({
                rows: parts.flatMap((p) => p.rows),
                failure: parts.find((p) => p?.failure)?.failure,
                warning: parts.find((p) => p?.warning)?.warning,
                loading: --pending > 0,
              });
            });
        });
      },
      searching.current ? searchDelay : 0,
    );
    searching.current = true;
    return () => {
      active = false;
      clearTimeout(wait);
    };
  }, [
    source,
    connection,
    computers,
    session,
    project,
    query,
    sign,
    attempt,
    draft,
    revision,
    links,
  ]);
  return result;
}
