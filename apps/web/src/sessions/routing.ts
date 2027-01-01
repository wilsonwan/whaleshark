import { noFolderFeature, sessionFolderMoveFeature } from "@whaleshark/protocol";
import { hasFeature } from "./ready";
import { routeForge } from "../forge/source";
import { moveReason } from "./worktree-actions";
import type { ArchivePart } from "./merged-archive";
import { cloneStore, type CloneSnapshot } from "./clones";
import type { SessionSource, SourceMachine } from "./data";
import { appFailures, failed, ok, type Outcome } from "./project-actions";
import { missingMachine, splitId } from "./whole-id";

export const staleReset = failed<never>(appFailures.not_connected);

type Explicit = SessionSource<[machine: string]>;
type Directory = Pick<
  Explicit,
  | "subscribe"
  | "getState"
  | "subscribeConnection"
  | "getConnection"
  | "subscribeNotifications"
  | "retain"
  | "searchArchived"
  | "searchInside"
  | "loadArchived"
>;
const noop = () => {};
const empty = cloneStore(async () => failed(missingMachine)).actions.getClones();
const clones = new WeakMap<CloneSnapshot, CloneSnapshot>();

export function routed(
  directory: Directory,
  part: (machine: string) => ArchivePart | undefined,
  known: (id: string) => boolean,
  flush: () => void,
): Explicit {
  function currentPrices(shown: SourceMachine | undefined, source: SessionSource) {
    return (
      shown?.connection === source.getConnection() &&
      JSON.stringify(shown.settings?.priceOverrides ?? []) ===
        JSON.stringify(source.getState()?.settings?.priceOverrides ?? []) &&
      JSON.stringify(shown.settings?.modelAliases ?? []) ===
        JSON.stringify(source.getState()?.settings?.modelAliases ?? [])
    );
  }
  function problem(machine: string) {
    return known(machine) ? appFailures.not_connected : missingMachine;
  }
  async function call<T>(
    machine: string,
    run: (source: SessionSource, target: ArchivePart) => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    const target = part(machine);
    if (!target?.ready()) return failed(problem(machine));
    const outcome = await run(target.source, target);
    return target.retired.aborted ? failed(appFailures.connection_lost) : outcome;
  }
  function entity<T>(
    whole: string,
    run: (source: SessionSource, id: string, target: ArchivePart) => Promise<Outcome<T>>,
  ) {
    const parsed = splitId(whole);
    if (!parsed) return Promise.resolve(failed<T>(missingMachine));
    return call(parsed.machine, (source, target) => run(source, parsed.id, target));
  }
  function subscribe(whole: string, start: (target: ArchivePart, id: string) => () => void) {
    const parsed = splitId(whole);
    const target = parsed && part(parsed.machine);
    if (!parsed || !target || target.retired.aborted) return noop;
    const stop = start(target, parsed.id);
    target.retired.addEventListener("abort", stop, { once: true });
    return () => {
      target.retired.removeEventListener("abort", stop);
      if (!target.retired.aborted) stop();
    };
  }
  return {
    forge: (project, session) => routeForge(project, part, session),
    findChats: (machine, query) =>
      call(machine, async (s, { translate }) => {
        const result = await s.findChats(query);
        return result.ok
          ? ok({
              chats: result.value.chats.map((chat) => ({
                ...chat,
                id: translate.key(chat.id),
                session: translate.key(chat.session),
              })),
            })
          : result;
      }),
    ...directory,
    watch: (params) =>
      entity(params.session, (source, session) => source.watch({ ...params, session })),
    mcpApp: (params) =>
      entity(
        params.session,
        (source, session) => source.mcpApp?.({ ...params, session }) ?? Promise.resolve(staleReset),
      ),
    links: (method, params) =>
      entity(params.session, (source, session) => source.links(method, { ...params, session })),
    keep: (id, kept) => entity(id, (s, key) => s.keep(key, kept)),
    pin: (id, ...args) => entity(id, (s, key) => s.pin(key, ...args)),
    setAutoArchive: (id, never) => entity(id, (s, key) => s.setAutoArchive(key, never)),
    unpin: (id) => entity(id, (s, key) => s.unpin(key)),
    suggestName: (id, title) => entity(id, (s, key) => s.suggestName(key, title)),
    rename: (id, ...args) => entity(id, (s, key) => s.rename(key, ...args)),
    snooze: (id, ...args) => entity(id, (s, key) => s.snooze(key, ...args)),
    wake: (id, ...args) => entity(id, (s, key) => s.wake(key, ...args)),
    goOn: (id, on) => entity(id, (s, key) => s.goOn(key, on)),
    archive: (id) => entity(id, (s, key) => s.archive(key)),
    inspectMove: (id) => entity(id, (s, key) => s.inspectMove(key)),
    expectMove: (params) =>
      entity(params.project, (s, project) => s.expectMove({ ...params, project })),
    decideMove: async (params) => {
      const result = await entity(params.session, (s, session) =>
        s.decideMove({ ...params, session }),
      );
      flush();
      return result;
    },
    startMove: async (params) => {
      const result = await entity(params.session, (s, session) =>
        s.startMove({ ...params, session }),
      );
      flush();
      return result;
    },
    stopMove: (id) => entity(id, (s, key) => s.stopMove(key)),
    reclaimMove: (id) => entity(id, (s, key) => s.reclaimMove(key)),
    privateFiles: (id) => entity(id, (s, key) => s.privateFiles(key)),
    deleteSession: (id, ...args) => entity(id, (s, key) => s.deleteSession(key, ...args)),
    unarchive: (id) => entity(id, (s, key) => s.unarchive(key)),
    markRead: (id, ...args) => entity(id, (s, key) => s.markRead(key, ...args)),
    markUnread: (id) => entity(id, (s, key) => s.markUnread(key)),
    markSeen: (id) => entity(id, (s, key) => s.markSeen(key)),
    switchAgent: (id, ...args) => entity(id, (s, key) => s.switchAgent(key, ...args)),
    restartAgent: (id) => entity(id, (s, key) => s.restartAgent(key)),
    listCommands: (id) => entity(id, (s, key) => s.listCommands(key)),
    startGit: (target) =>
      target.session !== undefined
        ? entity(target.session, (s, session) => s.startGit({ session }))
        : entity(target.project, (s, project) => s.startGit({ project })),
    prepareWorktree: (id, base, preparation) =>
      entity(id, (s, key) => s.prepareWorktree(key, base, preparation)),
    releaseWorktree: (id, preparation) =>
      entity(id, (s, key) => s.releaseWorktree(key, preparation)),
    listBases: (id) => entity(id, (s, key) => s.listBases(key)),
    setWorktreeSettings: (id, change) => entity(id, (s, key) => s.setWorktreeSettings(key, change)),
    moveToWorktree: async (whole, branch) => {
      const parsed = splitId(whole);
      const target = parsed && part(parsed.machine);
      if (!parsed || !target?.ready()) return failed(appFailures.not_connected, "not_connected");
      const connection = target.source.getConnection();
      if (
        directory.getState()?.machines.find((m) => m.id === parsed.machine)?.connection !==
        connection
      )
        return failed(appFailures.not_connected, "not_connected");
      const row = target.source.getState()?.sessions.find((s) => s.id === parsed.id);
      if (!row) return failed("Session not found.", "not_found");
      const reason = moveReason(target.source, row);
      if (reason) return failed(reason);
      const outcome = await target.source.moveToWorktree(parsed.id, branch);
      if (target.retired.aborted) return failed(appFailures.connection_lost, "connection_lost");
      return outcome.ok
        ? ok({ ...outcome.value, session: target.translate.session(outcome.value.session) })
        : outcome;
    },
    worktreeDetails: (id) => entity(id, (s, key) => s.worktreeDetails(key)),
    cleanupSetup: (id) => entity(id, (s, key) => s.cleanupSetup(key)),
    setupAfterCleanup: (id, cleanup) => entity(id, (s, key) => s.setupAfterCleanup(key, cleanup)),
    worktreeSetup: (id) => entity(id, (s, key) => s.worktreeSetup(key)),
    retryWorktreeSetup: (id, attempt) => entity(id, (s, key) => s.retryWorktreeSetup(key, attempt)),
    cancelWorktreeSetup: (id, attempt) =>
      entity(id, (s, key) => s.cancelWorktreeSetup(key, attempt)),
    readTerminal: (id, terminal) => entity(id, (s, key) => s.readTerminal(key, terminal)),
    checkWorktree: (id) => entity(id, (s, key) => s.checkWorktree(key)),
    removeWorktree: (id, fingerprint, remove) =>
      entity(id, (s, key) => s.removeWorktree(key, fingerprint, remove)),
    listCopilotAgents: (target) =>
      target.session !== undefined
        ? entity(target.session, (s, session) => s.listCopilotAgents({ session }))
        : entity(target.project!, (s, project) => s.listCopilotAgents({ project })),
    listSkills: (agent, target) => {
      if ((target.session !== undefined) === (target.project !== undefined))
        return Promise.resolve(failed(missingMachine));
      return target.session !== undefined
        ? entity(target.session, (s, session) => s.listSkills(agent, { session }))
        : entity(target.project!, (s, project) => s.listSkills(agent, { project }));
    },
    readSkill: (agent, target, name) => {
      if ((target.session !== undefined) === (target.project !== undefined))
        return Promise.resolve(failed(missingMachine));
      return target.session !== undefined
        ? entity(target.session, (s, session) => s.readSkill(agent, { session }, name))
        : entity(target.project!, (s, project) => s.readSkill(agent, { project }, name));
    },
    findFiles: (target, ...args) => {
      if ((target.session !== undefined) === (target.project !== undefined))
        return Promise.resolve(failed(missingMachine));
      return target.session !== undefined
        ? entity(target.session, (s, session) => s.findFiles({ session }, ...args))
        : entity(target.project!, (s, project) => s.findFiles({ project }, ...args));
    },
    send: (id, ...args) => entity(id, (s, key) => s.send(key, ...args)),
    sessionPoints: (id) => entity(id, (s, key) => s.sessionPoints(key)),
    goBack: (id, ...args) => entity(id, (s, key) => s.goBack(key, ...args)),
    undoGoBack: (id, files) => entity(id, (s, key) => s.undoGoBack(key, files)),
    copySession: (id, item) =>
      entity(id, async (s, key, { translate }) => {
        const copy = await s.copySession(key, item);
        return copy.ok ? ok(translate.key(copy.value)) : copy;
      }),
    queue: (id) =>
      entity(id, async (s, key, { translate }) => {
        const entries = await s.queue(key);
        return entries.ok ? ok(entries.value.map(translate.sender)) : entries;
      }),
    unqueue: (id, ...args) => entity(id, (s, key) => s.unqueue(key, ...args)),
    editQueued: (id, ...args) => entity(id, (s, key) => s.editQueued(key, ...args)),
    moveQueued: (id, ...args) => entity(id, (s, key) => s.moveQueued(key, ...args)),
    sendQueued: (id, ...args) => entity(id, (s, key) => s.sendQueued(key, ...args)),
    restoreQueued: (id, entry) => entity(id, (s, key) => s.restoreQueued(key, entry)),
    setModel: (id, ...args) => entity(id, (s, key) => s.setModel(key, ...args)),
    compact: (id) => entity(id, (s, key) => s.compact(key)),
    stop: (id) => entity(id, (s, key) => s.stop(key)),
    stopSubagent: (id, item) =>
      entity(id, async (source, key) => {
        const connection = source.getConnection();
        const shown = directory.getState();
        const current = source.getState()?.sessions.find((row) => row.id === key);
        if (
          !shown?.machines.some((row) => row.connection === connection) ||
          current?.agent !== shown.sessions.find((row) => row.id === id)?.agent
        )
          return failed(appFailures.connection_lost);
        return source.stopSubagent(key, item);
      }),
    stopBackground: (id, ...args) => entity(id, (s, key) => s.stopBackground(key, ...args)),
    listPorts: (id) => entity(id, (s, key) => s.listPorts(key)),
    stopPort: (id, ...args) => entity(id, (s, key) => s.stopPort(key, ...args)),
    listSideChats: (id, archived) =>
      entity(id, async (source, key, { translate }) => {
        const result = await source.listSideChats(key, archived);
        return result.ok ? ok(result.value.map((row) => translate.sideChat(row))) : result;
      }),
    watchSideChatList: (whole, listener) =>
      subscribe(whole, ({ source, retired }, id) =>
        source.watchSideChatList(id, () => {
          if (!retired.aborted) listener();
        }),
      ),
    openSideChat: (id, replace, check, choice) =>
      entity(id, async (s, key, { translate }) => {
        const target = replace && splitId(replace);
        if (replace && (!target || translate.key(target.id) !== replace))
          return failed(missingMachine);
        if (choice && "chat" in choice) {
          const parsed = splitId(choice.chat);
          if (!parsed || translate.key(parsed.id) !== choice.chat) return failed(missingMachine);
          choice = { chat: parsed.id };
        }
        const chat = await s.openSideChat(key, target ? target.id : undefined, check, choice);
        return chat.ok ? ok(translate.sideChat(chat.value)) : chat;
      }),
    sideChatReceived: (id, question) => entity(id, (s, key) => s.sideChatReceived(key, question)),
    askSideChat: (id, ...args) => entity(id, (s, key) => s.askSideChat(key, ...args)),
    stopSideChat: (id) => entity(id, (s, key) => s.stopSideChat(key)),
    deleteSideChat: (id) => entity(id, (s, key) => s.deleteSideChat(key)),
    restoreSideChat: (id) =>
      entity(id, async (s, key, { translate }) => {
        const chat = await s.restoreSideChat(key);
        return chat.ok ? ok(translate.sideChat(chat.value)) : chat;
      }),
    watchSideChat: (whole, listener) =>
      subscribe(whole, ({ source, translate, retired }, id) =>
        source.watchSideChat(id, (chat) => {
          if (!retired.aborted) listener(translate.sideChat(chat));
        }),
      ),
    answer: (id, ...args) => entity(id, (s, key) => s.answer(key, ...args)),
    requestDetails: (id, request) => entity(id, (s, key) => s.requestDetails(key, request)),
    setMode: (id, mode) => entity(id, (s, key) => s.setMode(key, mode)),
    favicon: (id, host) => entity(id, (s, key) => s.favicon(key, host)),
    readPicture: (id, ...args) => entity(id, (s, key) => s.readPicture(key, ...args)),
    readVideo: (id, ...args) => entity(id, (s, key) => s.readVideo(key, ...args)),
    listPages: (id) => entity(id, (s, key) => s.listPages(key)),
    restorePage: (id, page, version) => entity(id, (s, key) => s.restorePage(key, page, version)),
    projectIcon: (whole) => {
      const parsed = splitId(whole);
      return (parsed && part(parsed.machine)?.source.projectIcon(parsed.id)) ?? null;
    },
    watchProjectIcon: (whole, listener) =>
      subscribe(whole, ({ source }, id) => source.watchProjectIcon(id, listener)),
    setProjectApart: (id, apart) => entity(id, (s, key) => s.setProjectApart(key, apart)),
    renameProject: (id, name) => entity(id, (s, key) => s.renameProject(key, name)),
    async setProjectArchived(id, archived) {
      const result = await entity(id, (s, key) => s.setProjectArchived(key, archived));
      flush();
      return result;
    },
    moveToFolder: (id, project, destination) =>
      entity(id, async (s, session, { translate }) => {
        const folder = splitId(project);
        const target = destination === noFolderFeature ? noFolderFeature : splitId(destination)?.id;
        if (
          !folder ||
          translate.key(folder.id) !== project ||
          !target ||
          (destination !== noFolderFeature && translate.key(target) !== destination)
        )
          return failed<string>(missingMachine);
        if (!hasFeature(s.getConnection(), sessionFolderMoveFeature))
          return failed<string>("This server cannot move sessions to folders.");
        const reply = await s.moveToFolder(session, folder.id, target);
        flush();
        return reply.ok ? ok(translate.key(reply.value)) : reply;
      }),
    continueWithoutFolder: (id, project) =>
      entity(id, async (s, session, { translate }) => {
        const folder = splitId(project);
        if (!folder || translate.key(folder.id) !== project) return failed<string>(missingMachine);
        const reply = await s.continueWithoutFolder(session, folder.id);
        flush();
        return reply.ok ? ok(translate.key(reply.value)) : reply;
      }),
    projectMissing: (id) => entity(id, (s, key) => s.projectMissing(key)),
    relocateProject: (id, path, confirm) =>
      entity(id, (s, key) => s.relocateProject(key, path, confirm)),
    holdsSomethingToTrust: (id) => entity(id, (s, key) => s.holdsSomethingToTrust(key)),
    reviewRepositoryCommand: (id, command, allow) =>
      entity(id, (s, key) => s.reviewRepositoryCommand(key, command, allow)),
    setProjectChoices: (id, change) => entity(id, (s, key) => s.setProjectChoices(key, change)),
    listProjectIcons: (id) => entity(id, (s, key) => s.listProjectIcons(key)),
    setProjectTrust: (id, trust) => entity(id, (s, key) => s.setProjectTrust(key, trust)),
    setProjectVariables: (id, env, changed) =>
      entity(id, (s, key) => s.setProjectVariables(key, env, changed)),
    setProjectSecret: (id, ...args) => entity(id, (s, key) => s.setProjectSecret(key, ...args)),
    projectRemoval: (id) => entity(id, (s, key) => s.projectRemoval(key)),
    removeProject: (id, sessions) => entity(id, (s, key) => s.removeProject(key, sessions)),
    timelinePosition(whole, boundary) {
      const parsed = splitId(whole);
      return parsed
        ? part(parsed.machine)?.source.timelinePosition(parsed.id, boundary)
        : undefined;
    },
    findTimeline: (whole, query, before) =>
      entity(whole, (source, id) => source.findTimeline(id, query, before)),
    async fetchTimeline(whole, before) {
      const parsed = splitId(whole);
      const target = parsed && part(parsed.machine);
      if (!parsed || !target?.ready()) throw Error(problem(parsed?.machine ?? ""));
      const page = await target.source.fetchTimeline(parsed.id, before);
      if (target.retired.aborted) throw Error(appFailures.connection_lost);
      return target.translate.page(page);
    },
    async fetchEdits(whole, before) {
      const parsed = splitId(whole);
      const target = parsed && part(parsed.machine);
      if (!parsed || !target?.ready()) throw Error(problem(parsed?.machine ?? ""));
      const page = await target.source.fetchEdits(parsed.id, before);
      if (target.retired.aborted) throw Error(appFailures.connection_lost);
      return page && { ...target.translate.page(page), commandsRan: page.commandsRan };
    },
    showReference: (whole, settled) =>
      subscribe(whole, (target, id) => {
        if (!settled) return target.source.showReference(id);
        return target.source.showReference(id, () => {
          flush();
          settled();
        });
      }),
    subscribeTimeline(whole, listener) {
      return subscribe(whole, (target, id) =>
        target.source.subscribeTimeline(id, {
          quickReply: (reply) => {
            if (!target.retired.aborted) listener.quickReply?.({ ...reply, session: whole });
          },
          item: (item) => {
            if (!target.retired.aborted) listener.item(target.translate.item(item));
          },
          held: (page) => {
            if (!target.retired.aborted) listener.held?.(target.translate.page(page));
          },
          caughtUp: () => {
            if (!target.retired.aborted) listener.caughtUp?.();
          },
          reload: (page) => {
            if (!target.retired.aborted) listener.reload(target.translate.page(page));
          },
        }),
      );
    },
    startComparison: (request) =>
      entity(request.project, async (s, project, target) => {
        const outcome = await s.startComparison({ ...request, project });
        if (!outcome.ok) return outcome;
        return ok({
          results: outcome.value.results.map((r) =>
            r.state === "not-started" ? r : { ...r, session: target.translate.key(r.session) },
          ),
        });
      }),
    async startSession(request) {
      const parsed = splitId(request.project);
      const target = parsed && part(parsed.machine);
      if (!parsed || !target?.ready())
        return { outcome: "not-started", failure: { message: problem(parsed?.machine ?? "") } };
      const result = await target.source.startSession({ ...request, project: parsed.id });
      if (target.retired.aborted)
        return { outcome: "not-started", failure: { message: appFailures.connection_lost } };
      return result.outcome === "not-started"
        ? result
        : { ...result, session: target.translate.key(result.session) };
    },
    listFolderApprovals: (machine) =>
      call(machine, async (s, { translate }) => {
        const reply = await s.listFolderApprovals();
        return reply.ok
          ? ok(reply.value.map((row) => ({ ...row, project: translate.key(row.project) })))
          : reply;
      }),
    revokeFolderApprovals: (machine, ids) => call(machine, (s) => s.revokeFolderApprovals(ids)),
    cleanupPlan: (machine, signal) =>
      call(machine, async (s, { translate }) => {
        const reply = await s.cleanupPlan(signal);
        if (!reply.ok) return reply;
        const { proposed, skipped, names } = reply.value;
        const qualify = <T extends { session: string }>(item: T) => ({
          ...item,
          session: translate.key(item.session),
        });
        return ok({
          ...reply.value,
          proposed: proposed.map(qualify),
          skipped: skipped.map(qualify),
          names:
            names &&
            new Map(
              [...names].map(([id, row]) => [
                translate.key(id),
                { ...row, project: translate.key(row.project) },
              ]),
            ),
        });
      }),
    cleanCaches: (machine, selection) =>
      call(machine, async (s, { translate }) => {
        const sessions: string[] = [];
        for (const item of selection.sessions) {
          const key = splitId(item);
          if (key?.machine !== machine) return failed(missingMachine);
          sessions.push(key.id);
        }
        const reply = await s.cleanCaches({ plan: selection.plan, sessions });
        return reply.ok
          ? ok({
              results: reply.value.results.map((item) => ({
                ...item,
                session: translate.key(item.session),
              })),
            })
          : reply;
      }),
    cleanUp: (machine, selection) =>
      call(machine, async (s, { translate }) => {
        const ids = (items: string[]) =>
          items.flatMap((item) => {
            const key = splitId(item);
            return key?.machine === machine ? [key.id] : [];
          });
        const remove = ids(selection.remove);
        const deleteBranches = ids(selection.deleteBranches);
        if (
          remove.length !== selection.remove.length ||
          deleteBranches.length !== selection.deleteBranches.length
        )
          return failed(missingMachine);
        const reply = await s.cleanUp({ plan: selection.plan, remove, deleteBranches });
        return reply.ok
          ? ok({
              results: reply.value.results.map((item) => ({
                ...item,
                session: translate.key(item.session),
              })),
            })
          : reply;
      }),
    computerProcesses: (machine) =>
      call(machine, async (source, { translate }) => {
        const reply = await source.computerProcesses();
        return reply.ok
          ? ok({
              ...reply.value,
              processes: reply.value.processes.map((row) =>
                row.session ? { ...row, session: translate.key(row.session) } : row,
              ),
            })
          : reply;
      }),
    stopProcess: (machine, params) => {
      const key = splitId(params.session);
      if (!key || key.machine !== machine) return Promise.resolve(failed(missingMachine));
      return call(machine, (source) => source.stopProcess({ ...params, session: key.id }));
    },
    computerUse: (machine) =>
      call(machine, async (source, { translate }) => {
        const reply = await source.computerUse();
        return reply.ok
          ? ok({
              ...reply.value,
              sessions: reply.value.sessions.map((row) => ({
                ...row,
                session: translate.key(row.session),
              })),
            })
          : reply;
      }),
    diagnostics: (machine, params) =>
      call(machine, async (source, { translate }) => {
        const reply = await source.diagnostics(params);
        return reply.ok
          ? ok({
              ...reply.value,
              turns: reply.value.turns.map((turn) => ({
                ...turn,
                session: translate.key(turn.session),
              })),
            })
          : reply;
      }),
    exportRecord: (machine, hours) => call(machine, (source) => source.exportRecord(hours)),
    recordReceiver: (machine) => call(machine, (source) => source.recordReceiver()),
    setRecordReceiver: (machine, params) =>
      call(machine, (source) => source.setRecordReceiver(params)),
    removeRecordReceiver: (machine) => call(machine, (source) => source.removeRecordReceiver()),
    testRecordReceiver: (machine, params) =>
      call(machine, (source) => source.testRecordReceiver(params)),
    usageReport: (machine, params) =>
      call(machine, async (source) => {
        const shown = directory.getState()?.machines.find((row) => row.id === machine);
        const stale = () => failed<never>("The connection or prices changed. Refresh usage.");
        if (!currentPrices(shown, source)) return stale();
        const reply = await source.usageReport(params);
        return currentPrices(shown, source) ? reply : stale();
      }),
    usageSources: (machine) => call(machine, (s) => s.usageSources()),
    limitSource: (machine) => call(machine, (s) => s.limitSource()),
    setLimitSource: (machine, params) => call(machine, (s) => s.setLimitSource(params)),
    enableLimitSource: (machine, enabled) => call(machine, (s) => s.enableLimitSource(enabled)),
    disconnectLimitSource: (machine) => call(machine, (s) => s.disconnectLimitSource()),
    customLimits: (machine, params) => call(machine, (s) => s.customLimits(params)),
    usageLimits: (machine, params) => call(machine, (s) => s.usageLimits(params)),
    spendReset: (machine, params) => {
      const target = part(machine);
      const shown = directory.getState()?.machines.find((row) => row.id === machine);
      if (!target?.ready() || shown?.connection !== target.source.getConnection())
        return Promise.resolve(staleReset);
      return call(machine, (source) => source.spendReset(params));
    },
    acpOffers: (machine, params) => {
      const { target } = params;
      if (target?.session)
        return entity(target.session, (s, session) =>
          s.acpOffers({ ...params, target: { session } }),
        );
      if (target?.project)
        return entity(target.project, (s, project) =>
          s.acpOffers({ ...params, target: { project } }),
        );
      return call(machine, (s) => s.acpOffers(params));
    },
    changeAcp: (machine, change) => call(machine, (s) => s.changeAcp(change)),
    listAgents: (machine, ...args) => call(machine, (s) => s.listAgents(...args)),
    listModels: (machine, ...args) => call(machine, (s) => s.listModels(...args)),
    upload: (machine, ...args) => call(machine, (s) => s.upload(...args)),
    uploadRecording: (machine, ...args) => call(machine, (s) => s.uploadRecording(...args)),
    readRecording: (machine, id) => call(machine, (s) => s.readRecording(id)),
    readMedia: (machine, source, part) =>
      "session" in source
        ? entity(source.session, (s, session) => s.readMedia({ ...source, session }, part))
        : call(machine, (s) => s.readMedia(source, part)),
    openMedia: (machine, source, ...args) =>
      "session" in source
        ? entity(source.session, (s, session) => s.openMedia({ ...source, session }, ...args))
        : call(machine, (s) => s.openMedia(source, ...args)),
    listFolder: (machine, params) =>
      call(machine, async (s, target) => {
        const reply = await s.listFolder(params);
        if (!reply.ok) return reply;
        const qualify = <T extends { project?: string }>(entry: T) =>
          entry.project === undefined
            ? entry
            : { ...entry, project: target.translate.key(entry.project) };
        return ok({ ...qualify(reply.value), entries: reply.value.entries.map(qualify) });
      }),
    findGitFolders: (machine, place) => call(machine, (source) => source.findGitFolders(place)),
    listRepositories: (machine, params) =>
      call(machine, (source) => source.listRepositories(params)),
    projectRepositories: (machine) =>
      call(machine, async (source, { translate }) => {
        const found = await source.projectRepositories();
        return found.ok
          ? ok(found.value.map((entry) => ({ ...entry, project: translate.key(entry.project) })))
          : found;
      }),
    titleApiState: (machine) => call(machine, (source) => source.titleApiState()),
    checkTitleApi: (machine, params) => call(machine, (source) => source.checkTitleApi(params)),
    setTitleKey: (machine, params) => call(machine, (source) => source.setTitleKey(params)),
    removeTitleKey: (machine) => call(machine, (source) => source.removeTitleKey()),
    previewArchive: (machine, proposal) =>
      call(machine, (source) => source.previewArchive(proposal)),
    updateSettings: (machine, change) =>
      call(machine, async (source) => {
        if ("priceOverrides" in change || "modelAliases" in change) {
          const shown = directory.getState()?.machines.find((row) => row.id === machine);
          if (!shown?.settings || !source.getState()?.settings || !currentPrices(shown, source))
            return failed(
              "The connection or prices changed. Check the latest prices before saving.",
            );
        }
        const outcome = await source.updateSettings(change);
        flush();
        return outcome;
      }),
    checkWindowsShells: (machine) => call(machine, (source) => source.checkWindowsShells()),
    followSharedSettings: (machine, names) =>
      call(machine, (source) => source.followSharedSettings(names)),
    getLaunch: (machine, agent) => call(machine, (source) => source.getLaunch(agent)),
    setLaunch: (machine, params) => call(machine, (source) => source.setLaunch(params)),
    setAgentSecret: (machine, ...args) => call(machine, (source) => source.setAgentSecret(...args)),
    listCli: (machine) => call(machine, (s) => s.listCli()),
    continueCli: (machine, id, confirmed) =>
      call(machine, async (s, { translate }) => {
        const result = await s.continueCli(id, confirmed);
        return result.ok ? ok(translate.key(result.value)) : result;
      }),
    projectPlaces: (machine) => call(machine, (source) => source.projectPlaces()),
    readRepository: (machine, repository) =>
      call(machine, (source) => source.readRepository(repository)),
    addProject: (machine, path) =>
      call(machine, async (s, target) => {
        const result = await s.addProject(path);
        return result.ok ? ok(target.translate.project(result.value)) : result;
      }),
    createProject: (machine, input) =>
      call(machine, async (s, target) => {
        const session = input.session && splitId(input.session);
        if (input.session && (!session || session.machine !== machine))
          return failed(missingMachine);
        const result = await s.createProject(session ? { ...input, session: session.id } : input);
        if (!result.ok) return result;
        return ok({ ...result.value, project: target.translate.project(result.value.project) });
      }),
    freeName: (machine, input) => call(machine, (s) => s.freeName(input)),
    bringProject: (machine, what) =>
      call(machine, async (s, { translate }) => {
        const brought = await s.bringProject(what);
        return brought.ok && "project" in brought.value
          ? ok({ project: translate.key(brought.value.project) })
          : brought;
      }),
    retryConnection: (machine) => part(machine)?.source.retryConnection(),
    forgeSignIn: (machine) => part(machine)?.source.forgeSignIn() ?? null,
    setupProviders: (machine, params) => call(machine, (s) => s.setupProviders(params)),
    setupStart: (machine, params) => call(machine, (s) => s.setupStart(params)),
    setupStop: (machine, params) => call(machine, (s) => s.setupStop(params)),
    setupInput: (machine, params) => call(machine, (s) => s.setupInput(params)),
    setupRuns: (machine, receive) =>
      call(machine, (s, target) =>
        s.setupRuns((runs) => {
          if (!target.retired.aborted) receive?.(runs);
        }),
      ),
    subscribeSetup: (machine, listener) => part(machine)?.source.subscribeSetup(listener) ?? noop,
    startClone: (machine, input) => call(machine, (s) => s.startClone(input)),
    cancelClone: (machine, id) => call(machine, (s) => s.cancelClone(id)),
    dismissClone: (machine, id) => part(machine)?.source.dismissClone(id),
    retryClones: (machine) => part(machine)?.source.retryClones(),
    subscribeClones: (machine, listener) => part(machine)?.source.subscribeClones(listener) ?? noop,
    getClones(machine) {
      const target = part(machine);
      if (!target) return empty;
      const snapshot = target.source.getClones();
      const held = clones.get(snapshot);
      if (held) return held;
      const next = {
        ...snapshot,
        clones: snapshot.clones.map((job) =>
          job.state === "done" ? { ...job, project: target.translate.key(job.project) } : job,
        ),
      };
      clones.set(snapshot, next);
      return next;
    },
  };
}

export function bind(source: Explicit, machine: string): SessionSource {
  return {
    ...source,
    listFolderApprovals: () => source.listFolderApprovals(machine),
    revokeFolderApprovals: (ids) => source.revokeFolderApprovals(machine, ids),
    cleanupPlan: (signal) => source.cleanupPlan(machine, signal),
    cleanCaches: (selection) => source.cleanCaches(machine, selection),
    cleanUp: (selection) => source.cleanUp(machine, selection),
    computerProcesses: () => source.computerProcesses(machine),
    stopProcess: (params) => source.stopProcess(machine, params),
    computerUse: () => source.computerUse(machine),
    diagnostics: (params) => source.diagnostics(machine, params),
    exportRecord: (hours) => source.exportRecord(machine, hours),
    recordReceiver: () => source.recordReceiver(machine),
    setRecordReceiver: (params) => source.setRecordReceiver(machine, params),
    removeRecordReceiver: () => source.removeRecordReceiver(machine),
    testRecordReceiver: (params) => source.testRecordReceiver(machine, params),
    usageReport: (params) => source.usageReport(machine, params),
    usageSources: () => source.usageSources(machine),
    limitSource: () => source.limitSource(machine),
    setLimitSource: (params) => source.setLimitSource(machine, params),
    enableLimitSource: (enabled) => source.enableLimitSource(machine, enabled),
    disconnectLimitSource: () => source.disconnectLimitSource(machine),
    customLimits: (params) => source.customLimits(machine, params),
    usageLimits: (params) => source.usageLimits(machine, params),
    spendReset: (params) => source.spendReset(machine, params),
    acpOffers: (params) => source.acpOffers(machine, params),
    changeAcp: (change) => source.changeAcp(machine, change),
    findChats: (query) => source.findChats(machine, query),
    listAgents: (...args) => source.listAgents(machine, ...args),
    listModels: (...args) => source.listModels(machine, ...args),
    upload: (...args) => source.upload(machine, ...args),
    uploadRecording: (...args) => source.uploadRecording(machine, ...args),
    readRecording: (id) => source.readRecording(machine, id),
    readMedia: (...args) => source.readMedia(machine, ...args),
    openMedia: (...args) => source.openMedia(machine, ...args),
    listFolder: (params) => source.listFolder(machine, params),
    findGitFolders: (place) => source.findGitFolders(machine, place),
    listRepositories: (params) => source.listRepositories(machine, params),
    projectRepositories: () => source.projectRepositories(machine),
    listCli: () => source.listCli(machine),
    continueCli: (id, confirmed) => source.continueCli(machine, id, confirmed),
    projectPlaces: () => source.projectPlaces(machine),
    readRepository: (repository) => source.readRepository(machine, repository),
    addProject: (path) => source.addProject(machine, path),
    createProject: (input) => source.createProject(machine, input),
    freeName: (input) => source.freeName(machine, input),
    bringProject: (what) => source.bringProject(machine, what),
    updateSettings: (change) => source.updateSettings(machine, change),
    previewArchive: (proposal) => source.previewArchive(machine, proposal),
    checkWindowsShells: () => source.checkWindowsShells(machine),
    followSharedSettings: (names) => source.followSharedSettings(machine, names),
    titleApiState: () => source.titleApiState(machine),
    checkTitleApi: (params) => source.checkTitleApi(machine, params),
    setTitleKey: (params) => source.setTitleKey(machine, params),
    removeTitleKey: () => source.removeTitleKey(machine),
    getLaunch: (agent) => source.getLaunch(machine, agent),
    setLaunch: (params) => source.setLaunch(machine, params),
    setAgentSecret: (...args) => source.setAgentSecret(machine, ...args),
    retryConnection: () => source.retryConnection(machine),
    forgeSignIn: () => source.forgeSignIn(machine),
    setupProviders: (params) => source.setupProviders(machine, params),
    setupStart: (params) => source.setupStart(machine, params),
    setupStop: (params) => source.setupStop(machine, params),
    setupInput: (params) => source.setupInput(machine, params),
    setupRuns: (receive) => source.setupRuns(machine, receive),
    subscribeSetup: (listener) => source.subscribeSetup(machine, listener),
    getClones: () => source.getClones(machine),
    subscribeClones: (listener) => source.subscribeClones(machine, listener),
    retryClones: () => source.retryClones(machine),
    startClone: (input) => source.startClone(machine, input),
    cancelClone: (id) => source.cancelClone(machine, id),
    dismissClone: (id) => source.dismissClone(machine, id),
  };
}
