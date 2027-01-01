import { folderMode, fileMode } from "./private-files.ts";
import { randomUUID } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  awaySessionId,
  readAwaySession,
  maxAudioBytes,
  maxAgentTextLength,
  maxFileBytes,
  maxImageBytes,
  maxItemBytes,
  maxMessageAttachmentBytes,
  maxPageHtmlBytes,
  maxProofVideoBytes,
  maxReadImageBytes,
  maxStoredAttachmentBytes,
  pageHtmlSchema,
  pageTitleSchema,
  permissionModes,
  safeCount,
  subagentLimits,
  subagentWord,
  sessionMoveItemSchema,
  type Attachment,
  type TimelineItem,
} from "@whaleshark/protocol";
import { attachmentsFolderName } from "./attachments/attachments.ts";
import { kindOf } from "./attachments/kinds.ts";
import { attachmentName, fileNameOf } from "./attachments/names.ts";
import { AttachmentStore } from "./attachments/store.ts";
import { isWav, wavHeaderBytes } from "./attachments/wav.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { buildHandover } from "./handover.ts";
import { cutString } from "./item-size.ts";
import { LinkStore } from "./link-store.ts";
import {
  attachmentsOf,
  event,
  issue,
  page,
  proofFiles,
  pull,
  queued,
  roster,
} from "./session-move-conversation.ts";
import {
  keepsMoveChoice,
  MoveProblem,
  type IncomingMove,
  type MovePackingOptions,
} from "./session-move-pack.ts";
import { check, Reader } from "./session-move-stream.ts";
import { SessionStore, type SessionRecord } from "./session-store.ts";
import { maxQueued, maxSessions } from "./sessions.ts";
import { isOpen } from "./timeline.ts";

const start = z.strictObject({ version: z.literal([1, 2]), members: roster });
const version = z.strictObject({
  title: pageTitleSchema,
  size: safeCount().max(maxPageHtmlBytes),
  version: safeCount().positive(),
  createdAt: safeCount(),
});
const proofSize = safeCount().max(maxProofVideoBytes).nullable();
const kinds = z.enum(["follow-up", "steer", "pending", "held"]);

interface FilePart {
  size: number;
  path: string;
  start: number;
  end: number;
}

function validateFile(reader: Reader, file: Attachment) {
  check(attachmentName(file.name) === file.name);
  check(
    file.size <=
      (file.kind === "image"
        ? maxImageBytes
        : file.kind === "audio"
          ? maxAudioBytes
          : maxFileBytes),
  );
  const head = reader.read(Math.min(wavHeaderBytes, file.size));
  reader.offset -= head.length;
  const type = kindOf(head);
  if (file.kind === "audio") check(file.mediaType === "audio/wav" && isWav(head));
  else check(type.kind === file.kind && type.mediaType === file.mediaType);
}

function saveItem(store: SessionStore, session: string, item: TimelineItem) {
  const body = JSON.stringify(item);
  check(Buffer.byteLength(body) <= maxItemBytes);
  store.insertItem(session, { id: item.id, seq: item.seq, rev: item.rev, open: false, body });
}

export class ImportConversation {
  #options: MovePackingOptions;
  #move: IncomingMove;
  #dir: string;
  #choices = new Map<string, IncomingMove["chosen"]>();
  #ids = new Map<string, string>();
  readonly files = new Set<string>();
  readonly session = randomUUID();

  constructor(options: MovePackingOptions, move: IncomingMove, dir: string) {
    this.#options = options;
    this.#move = move;
    this.#dir = dir;
  }

  #local(...key: string[]): string {
    const name = JSON.stringify(key);
    let id = this.#ids.get(name);
    if (!id) {
      check(this.#ids.size < 100_000);
      id = randomUUID();
      this.#ids.set(name, id);
    }
    return id;
  }

  async stage(reader: Reader, signal: AbortSignal) {
    const header = start.parse(reader.record());
    const accepted = new Map(this.#move.children?.map((child) => [child.id, child]));
    for (const m of header.members) {
      if (!m.parent || !m.choice) continue;
      signal.throwIfAborted();
      const child = accepted.get(m.id);
      const wanted = { agent: m.agent, mode: m.mode, ...m.choice, project: this.#move.project };
      if (this.#move.children && (wanted.fast || wanted.ultracode)) {
        check(
          child &&
            child.agent === m.agent &&
            (!child.model || child.model === wanted.model) &&
            (!child.thinkingLevel || child.thinkingLevel === wanted.thinkingLevel),
        );
        wanted.model = child.model;
        wanted.thinkingLevel = child.thinkingLevel;
        wanted.fast = wanted.fast && child.fast;
        wanted.ultracode = wanted.ultracode && child.ultracode;
      }
      const chosen = await this.#options.choose(wanted, this.#move.refreshed);
      if (child) {
        check(keepsMoveChoice(child, chosen));
        accepted.delete(m.id);
      }
      if (chosen) this.#choices.set(m.id, chosen);
    }
    check(!accepted.size);
    for (const part of this.#read(reader, false, header)) {
      signal.throwIfAborted();
      const file = join(this.#dir, "media", part.path);
      mkdirSync(dirname(file), { recursive: true, mode: folderMode(dirname(file)) });
      const target = createWriteStream(file, { flags: "wx", mode: fileMode(file) });
      await pipeline(
        part.size ? createReadStream(reader.path, { start: part.start, end: part.end }) : [],
        target,
        { signal },
      );
      if (dirname(part.path) === "pages")
        pageHtmlSchema.parse(new TextDecoder("utf8", { fatal: true }).decode(readFileSync(file)));
    }
  }

  commit() {
    const reader = new Reader(join(this.#dir, "stream"));
    try {
      const rows = this.#read(reader, true);
      check(rows.next().done);
    } finally {
      closeSync(reader.fd);
    }
  }

  *#read(reader: Reader, commit: boolean, header = start.parse(reader.record())) {
    const { db, now } = this.#options;
    const move = this.#move;
    const store = new SessionStore(db);
    const links = new LinkStore(db);
    const attachments = new AttachmentStore(db);
    const { members, version: format } = header;
    if (format === 1 && members.some((member) => member.queue))
      throw new MoveProblem(
        "Update the sending computer before moving a session with queued messages so their senders are kept.",
      );
    const [root] = members;
    if (move.code && members.length > 1 && !root.checkedWorktrees)
      throw new MoveProblem(
        "Update the sending computer to check child worktrees, or move without code.",
      );
    check(root.id === move.session && root.parent === null && root.archivedAt === undefined);
    check(
      members.filter((m) => m.archivedAt === undefined).length +
        Number(db.prepare("SELECT count(*) n FROM sessions WHERE archived_at IS NULL").get()?.n) <=
        maxSessions,
    );
    check(members.reduce((n, m) => n + m.queue, store.queuedCount()) <= maxQueued);
    const sessions = new Map<string, string>();
    const parents = new Map<string, string>();
    const depths = new Map<string, number>();
    const at = now();
    const records: SessionRecord[] = [];
    for (const m of members) {
      check(!sessions.has(m.id));
      const parent = m.parent === null ? null : sessions.get(m.parent);
      check(m === root || parent);
      const id = m === root ? this.session : this.#local("session", m.id);
      sessions.set(m.id, id);
      if (parent) parents.set(id, parent);
      const depth = parent ? (depths.get(parent) ?? 0) + 1 : 0;
      check(depth <= subagentLimits.depth);
      depths.set(id, depth);
      const choice = move.chosen;
      const mode =
        permissionModes[
          Math.min(
            ...[choice.mode, move.ceiling, m.mode, root.mode].map((value) =>
              permissionModes.indexOf(value),
            ),
          )
        ];
      check(mode);
      const selected = m === root ? choice : this.#choices.get(m.id);
      const record: SessionRecord = {
        id,
        parent,
        agent: m === root ? choice.agent : m.agent,
        project: move.project,
        mode,
        model: selected?.model ?? null,
        thinkingLevel: selected?.thinkingLevel ?? null,
        ...(selected?.fast && { fast: true }),
        ...(selected?.ultracode && { ultracode: true }),
        title: m.title,
        titleByUser: m.titleByUser,
        created: m.created,
        lastActivity: at,
        seq: m.seq,
        state: m.items === 0 ? "idle" : "done",
        queueVersion: 0,
        reference: undefined,
        context: null,
        unread: null,
        pinnedAt: null,
        snoozedUntil: null,
        archivedAt: m.archivedAt ?? null,
        archiveGroup:
          m.archivedAt !== undefined && m.archiveGroup
            ? this.#local("archive", m.archiveGroup)
            : null,
        continueAt: null,
        continueCount: 0,
        pullRequest: null,
        worktree: null,
      };
      records.push(record);
      if (commit) store.insertSession(record);
    }
    const sender = (session: string) => {
      const local = sessions.get(session);
      if (local) return local;
      if (readAwaySession(session)) return session;
      const away = awaySessionId({ role: "from", computer: move.computer, session });
      check(readAwaySession(away));
      return away;
    };
    const seen = new Map<string, { description: string; present: boolean; queued: boolean }>();
    const waiting: { ids: string[]; session: string; entry: string }[] = [];
    let bytes = attachments.storedBytes();
    const part = (path: string, size: number): FilePart => ({
      path,
      size,
      ...reader.segment(size),
    });
    const local = (id: string) => this.#local("attachment", id);
    const files = this.files;
    function* receiveFiles(list: Attachment[], session: string, entry?: string) {
      check(list.reduce((sum, file) => sum + file.size, 0) <= maxMessageAttachmentBytes);
      for (const file of list) {
        const key = file.id;
        const description = JSON.stringify(
          file.kind === "audio" ? { ...file, durationMs: undefined } : file,
        );
        file.id = local(key);
        const previous = seen.get(key);
        if (previous) {
          check(previous.description === description);
          if (entry) {
            check(previous.present && !previous.queued);
            previous.queued = true;
          } else if (commit && previous.queued) attachments.send([file.id], at);
          continue;
        }
        const present = z.boolean().parse(reader.record());
        check(present || !entry);
        seen.set(key, { description, present, queued: !!entry });
        if (!present) continue;
        validateFile(reader, file);
        bytes += file.size;
        check(bytes <= maxStoredAttachmentBytes);
        const folder = join(attachmentsFolderName, file.id);
        const name = fileNameOf(file.name);
        const data = part(join(folder, name), file.size);
        if (!commit) {
          files.add(folder);
          yield data;
        } else {
          attachments.insert({ ...file, file: name, since: at });
          if (!entry) attachments.send([file.id], at);
        }
      }
      if (commit && entry) waiting.push({ ids: list.map((file) => file.id), session, entry });
    }
    const saveReply = db.prepare("INSERT INTO quick_replies(session,message,text) VALUES(?,?,?)");
    let total = 0;
    for (const [index, m] of members.entries()) {
      const record = records[index];
      const id = record.id;
      const pageId = (old: string) => this.#local("page", id, old);
      const itemIds = new Set<string>();
      let previous = 0;
      for (let n = 0; n < m.items; n++) {
        check(++total <= 100_000);
        const { item, child, quickReply } = event.parse(reader.record());
        check(
          (item.kind === "unknown" || !isOpen(item)) &&
            !/\p{Cc}/u.test(item.id) &&
            item.seq > previous &&
            item.rev >= item.seq &&
            item.rev <= m.seq &&
            !itemIds.has(item.id),
        );
        itemIds.add(item.id);
        previous = item.seq;
        if (item.kind === "user" && item.from) item.from.session = sender(item.from.session);
        if (item.kind === "request" && item.answeredBy)
          item.answeredBy.session = sender(item.answeredBy.session);
        if (item.kind === "page") item.page = pageId(item.page);
        if (item.kind === "proof" && item.shows.kind === "prototype")
          item.shows.page = pageId(item.shows.page);
        if (item.kind === "build") {
          item.build = this.#local("build", item.build);
          item.state = "gone";
        }
        yield* receiveFiles(attachmentsOf(item), id);
        for (const name of proofFiles(item)) {
          const size = proofSize.parse(reader.record());
          check(item.kind === "proof");
          if (size === null) {
            check(item.shows.kind === "video" && name === "picture");
            continue;
          }
          if (name !== "video") check(size <= maxReadImageBytes);
          if (name === "video") check(item.shows.kind === "video" && size === item.shows.size);
          const folder = join("proofs", id);
          const data = part(join(folder, item.id, name), size);
          if (!commit) {
            files.add(folder);
            yield data;
          }
        }
        check(Buffer.byteLength(JSON.stringify(item)) <= maxItemBytes);
        if (commit) saveItem(store, id, item);
        if (quickReply !== undefined) {
          check(item.kind === "user");
          if (commit) saveReply.run(id, item.id, quickReply);
        }
        if (child !== null) {
          const target = sessions.get(child);
          check(item.kind === "subagent" && target && parents.get(target) === id);
          if (commit) store.linkRun(id, item.id, target);
        }
      }
      const queueIds = new Set<string>();
      for (let n = 0; n < m.queue; n++) {
        const { entry, origin, links: quotes, quickReply } = queued.parse(reader.record());
        check(!queueIds.has(entry.id));
        queueIds.add(entry.id);
        kinds.parse(entry.kind);
        if (origin) {
          const previous = origin.session;
          origin.session = sender(previous);
          if (subagentWord({ from: { session: previous }, text: entry.text }))
            entry.text = entry.text.replace(`" (${previous}) `, () => `" (${origin.session}) `);
        }
        if (commit) {
          store.restoreEntry(
            id,
            {
              ...entry,
              ...(origin && { origin }),
              kind: "held",
            },
            [...queueIds],
          );
          if (quickReply !== undefined) saveReply.run(id, entry.id, quickReply);
          if (quotes) store.saveQueueLinks(id, entry.id, quotes);
        }
        yield* receiveFiles(entry.attachments ?? [], id, entry.id);
      }
      for (let n = 0; n < m.pulls; n++) {
        const value = pull.parse(reader.record());
        if (commit) links.savePull(id, value, "named");
      }
      for (let n = 0; n < m.issues; n++) {
        const value = issue.parse(reader.record());
        if (commit) links.saveIssue(id, value, "named");
      }
      const pages = new Set<string>();
      for (let n = 0; n < m.pages; n++) {
        const p = page.parse(reader.record());
        check(!pages.has(p.id));
        pages.add(p.id);
        const key = pageId(p.id);
        const file = this.#local("html", key);
        if (!p.removed) {
          const data = part(join("pages", file), p.size);
          if (!commit) {
            files.add(data.path);
            yield data;
          }
        }
        if (commit)
          db.prepare(
            "INSERT INTO pages(id,session_id,title,size,file,created_at,updated_at,removed,version,restored_from,restored_as) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          ).run(
            key,
            id,
            p.title,
            p.size,
            file,
            p.createdAt,
            p.updatedAt,
            Number(p.removed),
            p.version,
            p.restored_from,
            p.restored_as,
          );
        for (let k = (p.versions ?? 1) - 1; k > 0; k--) {
          const v = version.parse(reader.record());
          check(v.version === p.version - k);
          const earlier = this.#local("html", key, String(v.version));
          const data = part(join("pages", earlier), v.size);
          if (!commit) {
            files.add(data.path);
            yield data;
          } else
            db.prepare(
              "INSERT INTO page_versions(page_id,version,title,size,file,created_at) VALUES(?,?,?,?,?,?)",
            ).run(key, v.version, v.title, v.size, earlier, v.createdAt);
        }
      }
      if (!commit) continue;
      const { handover, leftOut } = buildHandover(
        store,
        id,
        new GivenSecrets(),
        this.#options.usualAgentName,
        true,
      );
      const agent = (id: string) => ({
        id,
        name: cutString(this.#options.agentName(id) ?? id, maxAgentTextLength),
      });
      const from = agent(m.agent);
      const to = agent(record.agent);
      const seq = ++record.seq;
      saveItem(store, id, {
        id: randomUUID(),
        kind: "agent-switch",
        seq,
        rev: seq,
        time: at,
        from,
        to,
        handover,
        leftOut,
      });
      store.switchAgent(id, {
        ...record,
        pendingHandover: seq,
        earlierAgents: from.id === to.id ? [] : [from],
      });
      if (m === root) {
        const line = sessionMoveItemSchema.parse({
          kind: "session-move",
          direction: "from",
          computer: move.computer,
          name: move.name,
          session: move.session,
          code: move.code,
        });
        const last = ++record.seq;
        saveItem(store, id, { ...line, id: randomUUID(), seq: last, rev: last, time: at });
      }
      store.updateSession(record);
    }
    for (const { ids, session, entry } of waiting) attachments.queue(ids, session, entry, at);
  }
}
