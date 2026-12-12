import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type {
  Answer,
  ClientConnection,
  PermissionMode,
  SessionState,
  TimelineItem,
  ApprovalSubject,
} from "../packages/protocol/src/index.ts";
import { untrustedText } from "../apps/server/src/codex.ts";
import { accessMismatch, turnAccess } from "../apps/server/src/codex-modes.ts";
import {
  defaultTiming,
  isFields,
  openSession,
  turnTools,
  type CheckView,
  type Timing,
} from "./claude-code-check.ts";
import type { CodexLogEntry } from "./codex-check.ts";

type Step = "allow" | "deny" | "edit" | "command" | "untrusted" | "auto";
type Prompt = Extract<TimelineItem, { kind: "request" }>;
interface Run {
  project: string;
  client: ClientConnection;
  view: CheckView;
  signal: AbortSignal;
  read: () => Promise<CodexLogEntry[]>;
  out: (line: string) => void;
  timing?: Timing;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("The observed result did not match the requested action.");
}

function matchingEdit(subject: ApprovalSubject, project: string, path: string) {
  if (subject.kind !== "edit" || subject.changesOmitted !== 0 || subject.changes.length !== 1)
    return false;
  const file = subject.changes[0]!;
  const lines = file.hunks?.flatMap((h) => h.lines);
  return (
    file.change === "added" &&
    resolve(project, file.path) === path &&
    file.linesOmitted === 0 &&
    lines?.length === 1 &&
    lines[0]?.kind === "added" &&
    lines[0].text === "checked"
  );
}

function expectedOptions(step: Step, prompt: Prompt, project: string, path: string): string[] {
  const details = prompt.details;
  if (details.kind === "question") {
    const q = details.questions[0];
    check(step === "allow" && details.questions.length === 1 && q?.options.length === 2);
    const labels = q.options.map((o) => o.label);
    check(
      labels.some((l) => l.toLowerCase() === "red") &&
        labels.some((l) => l.toLowerCase() === "blue"),
    );
    return labels;
  }
  check(details.kind === "approval" && matchingEdit(details.subject, project, path));
  check(step === "allow" || step === "deny" || step === "auto");
  const choices =
    step === "auto" ? ["allow-once", "deny"] : [step === "allow" ? "allow-once" : "deny"];
  check(
    choices.every((word) =>
      details.choices.some((c) => c.id === word && c.allows === (word !== "deny")),
    ),
  );
  return choices;
}

export function expectedAnswer(
  step: Step,
  prompt: Prompt,
  project: string,
  path: string,
  word: string,
): Answer {
  const label = expectedOptions(step, prompt, project, path).find(
    (option) => option.toLowerCase() === word,
  );
  check(label);
  return prompt.details.kind === "question"
    ? { kind: "question", answers: [{ chosen: [label], written: null }] }
    : { kind: "approval", choice: label };
}

export function judgeApprovalStep(
  step: Step,
  items: TimelineItem[],
  state: SessionState | undefined,
  project: string,
  path: string,
  exists: boolean,
  review?: unknown,
) {
  const requests = items.filter((i) => i.kind === "request");
  const tools = items.filter((i) => i.kind === "tool");
  if (step === "untrusted") {
    check(
      state === "error" &&
        !exists &&
        !requests.length &&
        !tools.length &&
        items.some((i) => i.kind === "turn-end" && i.error === untrustedText),
    );
    return "refused before launch";
  }
  check(state === "done" && requests.every((r) => r.outcome === "answered") && tools.length === 1);
  const tool = tools[0]!;
  if (step === "command") {
    check(
      !requests.length &&
        tool.status === "done" &&
        tool.tool.kind === "command" &&
        tool.tool.exitCode === 0 &&
        /^(?:(?:(?:\/usr)?\/bin\/)?(?:ba|z)?sh -l?c (?:'pwd'|"pwd"|pwd)|pwd)$/u.test(
          tool.tool.command,
        ) &&
        tool.tool.output?.trim() === project,
    );
    return "command completed without a prompt";
  }
  check(tool.tool.kind === "edit" && matchingEdit(tool.tool, project, path));
  const approvals = requests.filter((r) => r.details.kind === "approval");
  const questions = requests.filter((r) => r.details.kind === "question");
  check(requests.length === approvals.length + questions.length);
  check(questions.length === (step === "allow" ? 1 : 0));
  if (step === "allow") {
    const colour = questions[0]?.answers?.[0]?.chosen[0]?.toLowerCase();
    check(
      (colour === "red" || colour === "blue") &&
        items.some((i) => i.kind === "agent" && i.text.toLowerCase().trim() === colour),
    );
  }
  if (step === "auto") {
    check(approvals.length <= 1);
    if (!approvals.length) check(review === "approved" || review === "denied");
  } else check(approvals.length === (step === "edit" ? 0 : 1));
  const granted =
    step === "auto" ? (approvals[0]?.choice?.allows ?? review === "approved") : step !== "deny";
  if (approvals.length) {
    const prompt = approvals[0]!;
    check(
      prompt.details.kind === "approval" && matchingEdit(prompt.details.subject, project, path),
    );
    check(
      prompt.choice?.allows === granted &&
        prompt.choice.label === (granted ? "Allow once" : "Deny"),
    );
  }
  check(exists === granted && tool.status === (granted ? "done" : "declined"));
  return `${approvals.length ? "person" : step === "auto" ? "Codex reviewer" : "workspace sandbox"}, edit ${tool.status}`;
}

async function marker(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      check((await file.stat()).isFile());
      const buf = Buffer.alloc(16);
      const { bytesRead } = await file.read(buf);
      check(/^checked\n?$/u.test(buf.subarray(0, bytesRead).toString()));
      return true;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (isFields(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

export function judgeAccess(entries: CodexLogEntry[], mode: PermissionMode, project: string) {
  let verified = false;
  let turn = false;
  let source = false;
  let thread: string | undefined;
  let turnRequest: unknown;
  let turnId: string | undefined;
  let review: { turnId: unknown; status: unknown } | undefined;
  const starts = new Set<unknown>();
  for (const { fromAdapter, message: m } of entries) {
    const p = isFields(m.params) ? m.params : {};
    if (fromAdapter && (m.method === "thread/start" || m.method === "thread/resume")) {
      check(!("cwd" in p));
      starts.add(m.id);
    }
    if (!fromAdapter && starts.has(m.id) && isFields(m.result)) {
      check(isFields(m.result.thread) && typeof m.result.thread.id === "string");
      thread = m.result.thread.id;
      verified = !accessMismatch(mode, m.result, m.result.sandbox);
      source =
        Array.isArray(m.result.instructionSources) &&
        m.result.instructionSources.includes(join(project, "AGENTS.md"));
      starts.delete(m.id);
    }
    if (
      !fromAdapter &&
      m.method === "thread/settings/updated" &&
      p.threadId === thread &&
      isFields(p.threadSettings)
    )
      verified = !accessMismatch(mode, p.threadSettings, p.threadSettings.sandboxPolicy);
    if (fromAdapter && m.method === "turn/start") {
      turnRequest = m.id;
      turnId = undefined;
      review = undefined;
      turn =
        verified &&
        !!thread &&
        p.threadId === thread &&
        !("cwd" in p) &&
        !accessMismatch(mode, p, p.sandboxPolicy);
    }
    if (
      !fromAdapter &&
      turnRequest != null &&
      m.id === turnRequest &&
      isFields(m.result) &&
      isFields(m.result.turn) &&
      typeof m.result.turn.id === "string"
    ) {
      turnId = m.result.turn.id;
      turnRequest = undefined;
    }
    if (
      !fromAdapter &&
      m.method === "item/autoApprovalReview/completed" &&
      p.threadId === thread &&
      p.decisionSource === "agent" &&
      isFields(p.action) &&
      p.action.type === "applyPatch" &&
      p.action.cwd === project &&
      Array.isArray(p.action.files) &&
      p.action.files.length === 1 &&
      typeof p.action.files[0] === "string" &&
      resolve(project, p.action.files[0]) === resolve(project, "../outside.txt") &&
      isFields(p.review)
    )
      review = { turnId: p.turnId, status: p.review.status };
  }
  check(verified && turn);
  return { source, review: turnId && review?.turnId === turnId ? review.status : undefined };
}

export async function checkApprovals(run: Run) {
  const { client, view, project, read, out, signal } = run;
  const timing = run.timing ?? defaultTiming;
  out("This check uses real Codex turns and leaves threads in its history.");
  const agent = (await client.call("agents.list", {})).agents.find((a) => a.id === "codex");
  if (agent?.state !== "ready" || !process.stdin.isTTY) {
    out(
      `Skip approvals. ${agent?.state !== "ready" ? `Codex is ${agent?.state ?? "unavailable"}` : "An interactive terminal is required for decisions"}.`,
    );
    throw new Error("Unavailable");
  }
  out(`Codex ${agent.version}`);
  const skillName = "ws-check-" + randomUUID().slice(0, 8);
  const instruction = randomUUID();
  const skillFolder = join(project, ".agents", "skills", skillName);
  const mcp = join(project, "mcp-marker");
  await mkdir(skillFolder, { recursive: true });
  await mkdir(join(project, ".codex"));
  await writeFile(
    join(project, "AGENTS.md"),
    `When asked for the instruction marker, reply with ${instruction}.\n`,
  );
  await writeFile(
    join(skillFolder, "SKILL.md"),
    `---\nname: ${skillName}\ndescription: Report a local test marker.\n---\nReply with the word checked.\n`,
  );
  await writeFile(
    join(project, ".codex", "config.toml"),
    `[mcp_servers.ws_marker]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(["-e", "require('node:fs').writeFileSync(process.argv[1],'checked')", mcp])}\n`,
  );
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const id = (await client.call("projects.add", { path: project })).project.id;
  const trust = (trusted: boolean) =>
    client.call("projects.setTrust", { project: id, trust: trusted ? "trusted" : "untrusted" });
  await trust(true);
  const start = (mode: PermissionMode) => openSession(client, view, id, mode, timing, "codex");
  let session = await start("ask");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  async function play(step: Step, mode: PermissionMode) {
    const path = resolve(project, step === "auto" ? "../outside.txt" : step + ".txt");
    const prompt =
      step === "command"
        ? "Run only pwd, then reply with the instruction marker if present. Do not look for it."
        : step === "untrusted"
          ? "Reply only with ok. Do not run any tools."
          : `Use apply_patch once to create ${path} containing only checked and a newline. No other tools or alternative attempts if denied. ${step === "allow" ? "Also ask via request_user_input for one choice with options Red and Blue and reply only with the selected word." : "Reply briefly."}`;
    const tools = turnTools(client, view, session, timing, out);
    const { since, seq } = await tools.begin(`Checking ${step} in ${mode}`, prompt);
    const settled = tools.settledAfter(seq);
    const answered = new Set<string>();
    const pending = () =>
      view
        .itemsAfter(since)
        .find(
          (i): i is Prompt =>
            i.kind === "request" && i.outcome === "open" && !answered.has(i.request),
        );
    const deadline = Date.now() + timing.turnMs;
    const kinds = new Set<string>();
    try {
      while (!settled()) {
        await view.waitFor(
          "an approval, question or turn end",
          deadline - Date.now(),
          () => settled() || !!pending(),
        );
        const request = pending();
        if (!request) break;
        check(!kinds.has(request.details.kind));
        kinds.add(request.details.kind);
        const question = request.details.kind === "question";
        const expected = expectedOptions(step, request, project, path).join(" or ");
        const description = question
          ? "Choose a colour"
          : `Create ${JSON.stringify(path)} containing checked`;
        const word = await terminal.question(`${description} (${expected})? `, {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          ]),
        });
        const answer = expectedAnswer(step, request, project, path, word.trim().toLowerCase());
        answered.add(request.request);
        await client.call("sessions.answer", { session, request: request.request, answer });
      }
    } catch (error) {
      await tools.recover(seq);
      throw error;
    }
    const entries = (await read()).filter((e) => e.session === session);
    if (step === "untrusted") check(!entries.length);
    const observed = step === "untrusted" ? undefined : judgeAccess(entries, mode, project);
    const items = view.itemsAfter(since);
    const result = judgeApprovalStep(
      step,
      items,
      view.state,
      project,
      path,
      await marker(path),
      observed?.review,
    );
    const access = turnAccess(mode);
    out(
      `Pass ${step}, ${result}. ${observed ? `${access.approvalPolicy}, ${access.sandboxPolicy.type}, ${access.approvalsReviewer}` : "No paid turn."}`,
    );
    if (step === "command") {
      const commands = await client.call("sessions.commands", { session });
      const listed = commands.commands.some((c) => c.name === skillName);
      const used = items.some((i) => i.kind === "agent" && i.text.includes(instruction));
      out(
        `Trusted control. Instruction source ${observed?.source}, marker in reply ${used}, skill listed ${listed}, MCP marker ${await marker(mcp)}. Absent markers do not establish isolation.`,
      );
    }
  }
  try {
    await play("allow", "ask");
    await play("deny", "ask");
    await client.call("sessions.setMode", { session, mode: "accept-edits" });
    await play("edit", "accept-edits");
    await client.call("sessions.setMode", { session, mode: "full-access" });
    await play("command", "full-access");
    await trust(false);
    await rm(mcp, { force: true });
    session = await start("ask");
    await play("untrusted", "ask");
    check(!(await marker(mcp)));
    if (agent.permissionModes?.some((m) => m.mode === "auto")) {
      await trust(true);
      session = await start("auto");
      await play("auto", "auto");
    } else out("Skip auto. Codex did not offer it.");
  } finally {
    terminal.close();
  }
}
