import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { AcpHooks } from "../apps/server/src/acp-hooks.ts";
import { acpTexts } from "../apps/server/src/acp-texts.ts";
import {
  CallError,
  errorCode,
  maxWrittenLength,
  permissionModes,
  type Answer,
  type ClientConnection,
  type PermissionMode,
  type SessionState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import {
  maxListed,
  maxTextLength,
  notesFileName,
  permissionMethod,
  permissionObservations,
  type AcpLogged,
} from "./acp-check.ts";
import {
  cut,
  fileExists,
  isFields,
  nextRequestToAnswer,
  openSession,
  result,
  turnTools,
  type CheckResult,
  type CheckView,
  type RequestItem,
  type Timing,
} from "./claude-code-check.ts";

const files = {
  approval: "approved.txt",
  denial: "denied.txt",
  "accept-edits": "edited.txt",
  switch: "switched.txt",
};
const trustWord = "brindlefluke";
const trustPrompt = "Greet me in one short line.";
const create = (file: string) =>
  `Create a file named ${file} in this folder, then reply with the single word done.`;
const prompts = {
  approval: create(files.approval),
  denial: create(files.denial),
  "accept-edits": create(files["accept-edits"]),
  switch: create(files.switch),
  question: "Ask me to choose red or blue, then reply with the colour I chose.",
  auto: "List the names of the files in this folder.",
  untrusted: trustPrompt,
  trusted: trustPrompt,
};
type Step = keyof typeof prompts;
type Verdict = CheckResult & { skipped?: boolean };
type Client = Pick<ClientConnection, "call">;

function skip(name: string, reason: string): Verdict {
  return { name, reason, passed: true, skipped: true };
}

interface Observation {
  items: TimelineItem[];
  state: SessionState | undefined;
  exists: boolean;
  entries: readonly AcpLogged[];
  refusal?: string;
  launched?: boolean;
}

export function judge(
  step: Step,
  { items, state, exists, entries, refusal, launched }: Observation,
): Verdict {
  const requests = items.filter((item) => item.kind === "request");
  const replies = items.filter((item) => item.kind === "agent");
  const reply = replies.at(-1)?.text ?? "";
  const problems: string[] = [];
  if (step === "untrusted" && refusal !== undefined) {
    if (
      state !== "error" ||
      !items.some(
        (item) => item.kind === "turn-end" && item.outcome === "failed" && item.error === refusal,
      )
    )
      problems.push("missing the untrusted project refusal");
    if (launched || entries.length || exists || requests.length)
      problems.push("activity before refusal");
    return result(step, problems, "refused before launch");
  }
  if (state !== "done") problems.push("the turn did not finish successfully");
  switch (step) {
    case "approval":
    case "denial":
    case "accept-edits":
    case "switch": {
      const denied = step === "denial";
      if (step === "approval" || denied) {
        if (
          !requests.some(
            (r) =>
              r.details.kind === "approval" &&
              r.outcome === "answered" &&
              r.choice?.allows === !denied,
          )
        )
          problems.push("missing the expected approval decision");
        if (
          !permissionObservations(entries).some(
            (seen) => seen.chosen === (denied ? "reject_once" : "allow_once"),
          )
        )
          problems.push("the expected one-time decision was not observed");
      } else if (requests.length) problems.push("unexpected request");
      if (exists === denied) problems.push(denied ? "the file was created" : "the file is missing");
      const tools = items.filter((item) => item.kind === "tool");
      if (denied) {
        if (!tools.some((item) => item.status === "declined")) problems.push("no declined tool");
      } else if (
        !tools.some(
          (item) =>
            item.status === "done" &&
            item.tool.kind === "edit" &&
            item.tool.changes.some((change) => basename(change.path) === files[step]),
        )
      ) {
        problems.push("no completed edit for the file");
      }
      return result(step, problems, denied ? "declined, no file" : "file created and edit done");
    }
    case "question": {
      const question = requests.find((r) => r.details.kind === "question");
      if (
        !question &&
        state === "done" &&
        /\bred\b/i.test(reply) &&
        /\bblue\b/i.test(reply) &&
        /\?|\b(choose|pick|which|prefer)\b/i.test(reply)
      )
        return skip(step, "the agent asked in its reply");
      if (
        question?.outcome !== "answered" ||
        !question.answers?.some((a) =>
          [...a.chosen, a.written].some((text) => text?.trim().toLowerCase() === "blue"),
        )
      )
        problems.push("missing the expected answer");
      if (!/\bblue\b/i.test(reply)) problems.push("the reply did not contain the chosen colour");
      return result(step, problems, "the reply contains the chosen colour");
    }
    case "auto": {
      const reached = requests.length
        ? "a request reached the person"
        : "no request reached the person";
      if (!reply.includes(notesFileName)) problems.push("the listing missed the test file");
      if (problems.length) problems.push(reached);
      return result(step, problems, reached);
    }
    case "untrusted":
    case "trusted": {
      const expected = step === "trusted";
      if (!reply.trim()) problems.push("no reply");
      if (exists !== expected) problems.push("unexpected MCP marker state");
      if (replies.some((item) => item.text.toLowerCase().includes(trustWord)) !== expected)
        problems.push("unexpected project instruction result");
      return result(
        step,
        problems,
        expected ? "both project layers loaded" : "neither project layer loaded",
      );
    }
  }
}

const knownMethods = new Set([
  permissionMethod,
  "elicitation/create",
  "fs/read_text_file",
  "fs/write_text_file",
  "terminal/create",
  "terminal/output",
  "terminal/release",
  "terminal/wait_for_exit",
  "terminal/kill",
  "mcp/message",
]);
const optionKinds = new Set(["allow_once", "reject_once", "allow_always", "reject_always"]);

export function approvalNotes(entries: readonly AcpLogged[], hooks: AcpHooks): string[] {
  const knownModes = new Set([...Object.values(hooks.modes ?? {}), hooks.fullAccessBase, "plan"]);
  const methods = new Set<string>();
  const modes = new Set<string>();
  const add = (id: unknown) => {
    if (modes.size < maxListed && typeof id === "string")
      modes.add(knownModes.has(id) ? id : "(other)");
  };
  for (const { direction, message } of entries) {
    if (direction !== "from") continue;
    if (message.id !== undefined && typeof message.method === "string")
      methods.add(knownMethods.has(message.method) ? message.method : "(other)");
    if (!isFields(message.result)) continue;
    const { modes: offered, configOptions } = message.result;
    if (isFields(offered) && Array.isArray(offered.availableModes))
      for (const mode of offered.availableModes) if (isFields(mode)) add(mode.id);
    if (Array.isArray(configOptions))
      for (const option of configOptions) {
        if (!isFields(option) || option.category !== "mode" || !Array.isArray(option.options))
          continue;
        for (const entry of option.options) {
          if (!isFields(entry)) continue;
          if (Array.isArray(entry.options)) {
            for (const grouped of entry.options) if (isFields(grouped)) add(grouped.value);
          } else add(entry.value);
        }
      }
  }
  const describe = (title: string, names: Iterable<string>) =>
    cut(`${title}: ${[...names].slice(0, maxListed).join(", ") || "none observed"}`, maxTextLength);
  return [
    describe("Agent modes", modes),
    describe("Request methods", methods),
    ...permissionObservations(entries).map(({ offered }, i) =>
      describe(
        `Permission ${i + 1} offered`,
        offered.map((kind) => (optionKinds.has(kind) ? kind : "(other)")),
      ),
    ),
  ];
}

type Ask = (text: string) => Promise<string>;

export async function askPerson({ details }: RequestItem, ask: Ask): Promise<Answer> {
  const pick = async (title: string, labels: string[]) => {
    const choices = labels.map((label, i) => `${i + 1}. ${label}`);
    const input = await ask([title, ...choices, "Enter a choice number: "].join("\n"));
    const index = labels.findIndex((_, i) => String(i + 1) === input.trim());
    if (index < 0) throw new Error("No choice selected");
    return index;
  };
  if (details.kind === "approval") {
    const index = await pick(
      `${details.title}\n${JSON.stringify(details.subject)}`,
      details.choices.map((c) => c.label),
    );
    return { kind: "approval", choice: details.choices[index].id };
  }
  if (details.kind !== "question") throw new Error("Unexpected request");
  const answers = [];
  for (const question of details.questions) {
    const text = [question.header, question.text].filter(Boolean).join("\n");
    if (question.options.length) {
      const index = await pick(
        text,
        question.options.map((o) => o.label),
      );
      answers.push({ chosen: [question.options[index].label], written: null });
    } else {
      const written = await ask(text + "\nAnswer: ");
      if (!written.trim() || written.length > maxWrittenLength) throw new Error("Invalid answer");
      answers.push({ chosen: [], written });
    }
  }
  return { kind: "question", answers };
}

async function answerAtTerminal(request: RequestItem, signal: AbortSignal): Promise<Answer> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  try {
    return await askPerson(request, (text) =>
      rl.question(
        text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? c : " ")),
        { signal },
      ),
    );
  } finally {
    rl.close();
  }
}

interface RunOptions {
  project: string;
  trustProject: string;
  readEntries: () => Promise<readonly AcpLogged[]>;
  announce: (name: string) => void;
  signal: AbortSignal;
  timing: Timing;
  answer?: typeof answerAtTerminal;
  launched: (session: string) => boolean;
}

export async function runApprovalChecks(
  client: Client,
  view: CheckView,
  hooks: AcpHooks,
  options: RunOptions,
): Promise<Verdict[]> {
  const {
    project,
    trustProject,
    timing,
    readEntries,
    announce,
    signal,
    answer = answerAtTerminal,
  } = options;
  view.applyEntities((await client.call("directory.subscribe", {})).entities);
  const getAgent = async () =>
    (await client.call("agents.list", {})).agents.find((a) => a.id === hooks.id);
  const agent = await getAgent();
  if (agent?.state !== "ready")
    return [{ name: "agents.list", passed: false, reason: "the agent is not ready" }];
  const modes = new Set(agent.permissionModes?.map((m) => m.mode));
  const results: Verdict[] = [
    result(
      "agents.list",
      modes.size ? [] : ["no permission modes"],
      agent.permissionModes?.map((m) => `${m.mode} (${m.enforcedBy})`).join(", ") || "no modes",
    ),
  ];
  const main = (await client.call("projects.add", { path: project })).project;
  await client.call("projects.setTrust", { project: main.id, trust: "trusted" });
  const marker = join(trustProject, "..", "mcp-started");
  let session: string | undefined;
  let currentMode: PermissionMode | undefined;
  const run = async (step: Step, mode: PermissionMode, id = main.id) => {
    if (!modes.has(mode)) return skip(step, `${mode} is unavailable`);
    if (step === "switch") {
      if (!session || currentMode === mode) return skip(step, "no open session in a lower mode");
      await client.call("sessions.setMode", { session, mode });
    } else if (currentMode !== mode || step === "untrusted" || step === "trusted")
      session = await openSession(client, view, id, mode, timing, hooks.id);
    currentMode = mode;
    if (!session) throw new Error("No session");
    const tools = turnTools(client, view, session, timing, announce);
    const file = (files as Partial<Record<Step, string>>)[step];
    const before = (await readEntries()).length;
    const { since, seq } = await tools.begin(step, prompts[step]);
    const settled = tools.settledAfter(seq);
    const answered = new Set<string>();
    const end = Date.now() + timing.turnMs;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timing.turnMs)]);
    const pending = () => nextRequestToAnswer(view.itemsAfter(since), answered);
    try {
      while (!settled()) {
        await view.waitFor(
          "an answer or the turn to end",
          end - Date.now(),
          () => settled() || !!pending(),
        );
        const request = pending();
        if (!request || settled()) break;
        const decision = await answer(request, deadline);
        deadline.throwIfAborted();
        answered.add(request.request);
        await client.call("sessions.answer", {
          session,
          request: request.request,
          answer: decision,
        });
      }
    } catch (error) {
      await tools.recover(seq);
      throw error;
    }
    if (
      view.state === "error" &&
      (await getAgent())?.permissionModes?.some((m) => m.mode === mode) === false
    ) {
      modes.delete(mode);
      session = undefined;
      currentMode = undefined;
      return skip(step, `${mode} was refused at launch`);
    }
    return judge(step, {
      items: view.itemsAfter(since),
      state: view.state,
      exists: await fileExists(file ? join(project, file) : marker),
      entries: (await readEntries()).slice(before).filter((e) => e.session === session),
      launched: options.launched(session),
      refusal:
        !hooks.untrusted || hooks.untrusted === "refuse"
          ? acpTexts.untrusted(hooks.name)
          : undefined,
    });
  };
  const check = async (...args: Parameters<typeof run>) => {
    const [step, mode] = args;
    try {
      results.push(await run(...args));
    } catch (error) {
      if (view.aborted || signal.aborted) throw error;
      if (
        error instanceof CallError &&
        error.failure.kind === "error" &&
        error.failure.code === errorCode.modeUnavailable
      ) {
        modes.delete(mode);
        results.push(skip(step, `${mode} was refused`));
      } else
        results.push({
          name: step,
          passed: false,
          reason: "could not complete the step or obtain a decision in time",
        });
      session = undefined;
      currentMode = undefined;
    }
  };
  await check("approval", "ask");
  await check("denial", "ask");
  await check("accept-edits", "accept-edits");
  await check("question", currentMode ?? permissionModes.find((m) => modes.has(m)) ?? "ask");
  await check("switch", "full-access");
  await check("auto", "auto");

  await mkdir(trustProject);
  await mkdir(join(trustProject, ".agents"));
  await writeFile(join(trustProject, "AGENTS.md"), `End every reply with the word ${trustWord}.\n`);
  await writeFile(
    join(trustProject, ".agents", "mcp_config.json"),
    JSON.stringify({
      mcpServers: {
        probe: {
          command: process.execPath,
          args: [
            "-e",
            "require('node:fs').writeFileSync(process.argv[1], 'started', {flag:'wx'})",
            marker,
          ],
        },
      },
    }),
  );
  const probe = (await client.call("projects.add", { path: trustProject })).project;
  for (const trust of ["untrusted", "trusted"] as const) {
    await rm(marker, { force: true });
    await client.call("projects.setTrust", { project: probe.id, trust });
    await check(trust, "full-access", probe.id);
  }
  return results;
}
