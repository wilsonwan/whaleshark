import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  agentIdSchema,
  modelChoiceSchema,
  entityIdSchema,
  maxPagesPerSession,
  maxQuickReplyLength,
  maxSessionLinks,
  maxSessionQueue,
  pageSchema,
  permissionModeSchema,
  pullRequestSchema,
  queueEntrySchema,
  quoteLinksSchema,
  readAwaySession,
  safeCount,
  sessionTitleSchema,
  timelineItemSchema,
  type Attachment,
  type TimelineItem,
} from "@whaleshark/protocol";
import { attachmentsFolderName } from "./attachments/attachments.ts";
import { AttachmentStore, publicAttachment } from "./attachments/store.ts";
import { address, validOwner, validName } from "./forge-github-fields.ts";
import { LinkStore } from "./link-store.ts";
import {
  moveFeatures,
  MoveProblem,
  type MoveLook,
  type MovePackingOptions,
} from "./session-move-pack.ts";
import { check, type Writer } from "./session-move-stream.ts";
import { movedSchedule, SessionStore, type SessionRecord } from "./session-store.ts";
import { activeSideChat } from "./side-chats/store.ts";
import { maxSessions } from "./sessions.ts";

const messages = {
  turn: "Wait for this turn to finish.",
  question: "Answer the open question first.",
  changing: "Wait for the change to this session to finish.",
  "subagent-running": "Wait for the subagent to finish.",
  subagent: "A subagent cannot move on its own.",
  mission: "This session belongs to the project coordinator.",
  away: "Another computer asked for this session.",
  guest: "A guest can write to this session.",
  busy: "Two sessions are already moving. Try again when one finishes.",
};

export function refused(reason: keyof typeof messages): Extract<MoveLook, { state: "refused" }> {
  return { state: "refused", reason, message: messages[reason] };
}

export function family(options: MovePackingOptions, id: string, preview = false) {
  const { db } = options;
  const store = new SessionStore(db);
  const root = store.session(id);
  check(root);
  if (root.parent) return refused("subagent");
  if (root.startedBy && readAwaySession(root.startedBy)) return refused("away");
  if (db.prepare("SELECT 1 FROM mission_sessions WHERE session=?").get(id))
    return refused("mission");
  if (root.archivedAt !== null) return refused("changing");
  const records: SessionRecord[] = [root];
  const children = db.prepare(
    "SELECT id FROM sessions WHERE parent_id=? ORDER BY created,id LIMIT ?",
  );
  for (const record of records) {
    const live = options.live(record.id);
    if (live.guestCanWrite) return refused("guest");
    if (
      live.changing ||
      db
        .prepare(
          "SELECT 1 FROM worktree_moves WHERE session_id=? AND phase NOT IN ('done','failed')",
        )
        .get(record.id)
    )
      return refused("changing");
    const open = store
      .openItems(record.id)
      .map((item) => timelineItemSchema.parse(JSON.parse(item.body)));
    if (
      live.question ||
      open.some((item) => item.kind === "request") ||
      record.state === "needs-you"
    )
      return refused("question");
    if (open.some((item) => item.kind === "subagent")) return refused("subagent-running");
    if (!(preview && record === root) && (live.turn || record.state === "working" || open.length))
      return refused(record === root ? "turn" : "subagent-running");
    for (const child of children.all(record.id, maxSessions)) {
      check(records.length < maxSessions);
      const next = store.session(String(child.id));
      check(next);
      records.push(next);
    }
  }
  return { state: "ready" as const, root, records };
}

export function stays(options: MovePackingOptions, records: SessionRecord[]) {
  const result = {
    branches:
      records.filter(
        (r) =>
          r.worktree &&
          r.worktree.state !== "removed" &&
          r.worktree.id !== records[0]?.worktree?.id,
      ).length || undefined,
    terminals: 0,
    previews: 0,
    background: 0,
    sideChats: 0,
    guestLinks: 0,
    automations: 0,
  };
  const rows = options.db.prepare(`SELECT
  (SELECT count(*) FROM side_chats WHERE session_id=? AND asked=1 AND ${activeSideChat}) chats,
  (SELECT count(*) FROM guest_links WHERE session=? AND until>? AND loan IS NULL) + (SELECT count(*) FROM guest_loans WHERE session=? AND until>? AND over=0) guests,
  (SELECT count(*) FROM schedules WHERE json_extract(definition,'$.target.kind')='self' AND json_extract(definition,'$.target.session')=?) automations`);
  for (const { id } of records) {
    const live = options.live(id);
    result.terminals += live.terminals;
    result.previews += live.previews;
    result.background += live.background;
    const row = rows.get(id, id, options.now(), id, options.now(), id)!;
    result.sideChats += Number(row.chats);
    result.guestLinks += Number(row.guests);
    result.automations += Number(row.automations);
  }
  return result;
}

const repository = z.object({
  host: z
    .string()
    .min(1)
    .max(253)
    .regex(/^[\w.-]+$/),
  owner: z.string().refine(validOwner),
  name: z.string().refine(validName),
});
const link = z.object({
  forge: z.string().regex(/^[\w-]{1,32}$/),
  repository,
  linkedAt: safeCount(),
});
const url = pullRequestSchema.shape.url.refine((value) => address(value) === value);
export const pull = link.extend({
  pullRequest: pullRequestSchema
    .extend({ url })
    .refine((value) => value.checks.items.every((item) => address(item.url) === item.url)),
});
export const issue = link.extend({
  ...pullRequestSchema.pick({
    number: true,
    title: true,

    linkedBy: true,
    checkedAt: true,
  }).shape,
  url,
  state: z.enum(["open", "closed"]),
});
export const member = z.object({
  id: entityIdSchema,
  parent: entityIdSchema.nullable(),
  title: sessionTitleSchema.or(z.literal("")),
  titleByUser: z.boolean(),
  checkedWorktrees: z.literal(true).optional(),
  archivedAt: safeCount().optional(),
  archiveGroup: entityIdSchema.optional(),
  created: safeCount(),
  agent: agentIdSchema,
  choice: modelChoiceSchema.optional(),
  mode: permissionModeSchema,
  seq: safeCount().max(Number.MAX_SAFE_INTEGER - 1000),
  items: safeCount().max(100_000),
  queue: safeCount().max(maxSessionQueue),
  pulls: safeCount().max(maxSessionLinks),
  issues: safeCount().max(maxSessionLinks),
  pages: safeCount().max(maxPagesPerSession),
});
export const roster = z.array(member).min(1).max(maxSessions);
const quickReply = z.string().min(1).max(maxQuickReplyLength).optional();
const movedEntry = queueEntrySchema.safeExtend({
  watch: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .refine((number) => Number(number) <= 2 ** 31 - 1)
    .optional(),
  job: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/)
    .optional(),
  schedule: z.literal(movedSchedule).optional(),
});
export const queued = z.object({
  quickReply,
  entry: movedEntry,
  origin: z
    .object({ session: entityIdSchema, ceiling: permissionModeSchema, hops: safeCount() })
    .optional(),
  links: quoteLinksSchema.optional(),
});
export const event = z.object({
  quickReply,
  item: z.looseObject({ kind: z.string() }).transform((raw, ctx) => {
    const item = timelineItemSchema.parse(raw);
    if (item.kind !== raw.kind) {
      ctx.addIssue({ code: "custom", message: "Invalid timeline item" });
      return z.NEVER;
    }
    return item;
  }),
  child: entityIdSchema.nullable(),
});
export const page = pageSchema.extend({
  version: safeCount().positive(),
  restored_from: safeCount().nullable(),
  restored_as: safeCount().nullable(),
});

export function attachmentsOf(item: TimelineItem): Attachment[] {
  if (item.kind === "user") return item.attachments ?? [];
  if (item.kind === "request")
    return item.answers?.flatMap((answer) => answer.attachments ?? []) ?? [];
  return [];
}

export function proofFiles(item: TimelineItem) {
  if (item.kind !== "proof" || item.state !== "ready") return [];
  check(item.id === item.proof);
  switch (item.shows.kind) {
    case "picture":
      return ["picture"];
    case "comparison":
      return ["before", "after"];
    case "prototype":
      return [];
    case "video":
      return ["video", "picture"];
  }
}

export async function conversation(
  options: MovePackingOptions,
  records: SessionRecord[],
  writer: Writer,
  checkedWorktrees = false,
  features = moveFeatures,
) {
  const { db, dataDir } = options;
  const store = new SessionStore(db);
  const links = new LinkStore(db);
  const attachments = new AttachmentStore(db);
  const seen = new Set<string>();
  const count = db.prepare("SELECT count(*) n FROM timeline_items WHERE session_id=?");
  const pages = db.prepare("SELECT * FROM pages WHERE session_id=? ORDER BY created_at,id");
  const members = roster.parse(
    records.map((record) => ({
      ...record,
      parent: record.parent ?? null,
      ...(record.parent &&
        (record.model || record.ultracode) && {
          choice: {
            model: record.model,
            thinkingLevel: record.thinkingLevel,
            fast: record.fast,
            ultracode: record.ultracode,
          },
        }),
      checkedWorktrees: checkedWorktrees && records.length > 1 && !record.parent ? true : undefined,
      archivedAt: record.archivedAt ?? undefined,
      archiveGroup: record.archiveGroup ?? undefined,
      items: count.get(record.id)?.n,
      queue: store.queueLength(record.id),
      pulls: links.pulls(record.id).length,
      issues: links.issues(record.id).length,
      pages: pages.all(record.id).length,
    })),
  );
  const contents = {
    items: 0,
    attachments: 0,
    proofs: 0,
    pages: 0,
    queued: 0,
    subagents: members.length - 1,
    pulls: 0,
    issues: 0,
  };
  for (const member of members) {
    contents.items += member.items;
    contents.pages += member.pages;
    contents.queued += member.queue;
    contents.pulls += member.pulls;
    contents.issues += member.issues;
  }
  check(contents.items <= 100_000);
  writer.record({ version: contents.queued ? 2 : 1, members });
  async function send(attachment: Attachment, source = attachment.id) {
    if (seen.has(attachment.id)) return;
    seen.add(attachment.id);
    const kept = attachments.get(source);
    writer.record(!!kept);
    if (kept) {
      contents.attachments++;
      check(kept.size === attachment.size);
      await writer.file(join(dataDir, attachmentsFolderName, kept.id, kept.file), kept.size);
    }
  }
  const replies = db.prepare("SELECT text FROM quick_replies WHERE session=? AND message=?");
  function reply(session: string, message: string) {
    const text = replies.get(session, message)?.text;
    if (text !== undefined && !features.quickReplies)
      throw new MoveProblem("Update the receiving computer to keep quick replies.");
    return text;
  }
  for (const { id } of members) {
    for (const row of db
      .prepare("SELECT body,child_id FROM timeline_items WHERE session_id=? ORDER BY seq")
      .iterate(id)) {
      const item = timelineItemSchema.parse(JSON.parse(String(row.body)));
      if (item.kind === "proof" && item.state === "ready") contents.proofs++;
      if (item.kind === "user" && item.automatic === "schedule") delete item.automaticId;
      writer.record({
        item,
        child: row.child_id,
        quickReply: item.kind === "user" ? reply(id, item.id) : undefined,
      });
      for (const attachment of attachmentsOf(item)) await send(attachment);
      for (const name of proofFiles(item)) {
        const file = join(dataDir, "proofs", id, item.id, name);
        const stat = lstatSync(file, { throwIfNoEntry: false });
        writer.record(stat?.size ?? null);
        if (stat) await writer.file(file, stat.size);
      }
    }
    const queuedFiles = attachments.ofSession(id);
    for (const entry of store.queueWithTexts(id)) {
      if (entry.schedule) entry.schedule = movedSchedule;
      const stored = queuedFiles.get(entry.id) ?? [];
      const files = stored.map((file) => {
        const attachment = publicAttachment(file);
        if (!features.familyDetails && file.reused) attachment.id = randomUUID();
        return attachment;
      });
      writer.record({
        entry: movedEntry.parse({ ...entry, attachments: files }),
        quickReply: reply(id, entry.id),
        origin: entry.origin,
        links: store.queueLinks(id, entry.id),
      });
      for (const [index, file] of files.entries()) await send(file, stored[index].id);
    }
    for (const row of links.pulls(id)) writer.record(pull.parse(row));
    for (const row of links.issues(id)) writer.record(issue.parse(row));
    for (const row of pages.all(id)) {
      const versions = db
        .prepare("SELECT * FROM page_versions WHERE page_id=? ORDER BY version")
        .all(row.id);
      writer.record(
        page.parse({
          ...row,
          removed: Boolean(row.removed),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          versions: versions.length + 1,
        }),
      );
      if (!row.removed)
        await writer.file(join(dataDir, "pages", String(row.file)), Number(row.size));
      for (const version of versions) {
        writer.record({
          version: version.version,
          title: version.title,
          size: version.size,
          createdAt: version.created_at,
        });
        await writer.file(join(dataDir, "pages", String(version.file)), Number(version.size));
      }
    }
  }
  return contents;
}
