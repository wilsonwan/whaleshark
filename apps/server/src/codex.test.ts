import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Answer } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { minimumVersions } from "./agent-versions.ts";
import { serverApp } from "./app.ts";
import { checkMs } from "./agent-checks.ts";
import {
  checkTimeoutMs,
  codexAdapter,
  installedCodex,
  missingMessage,
  notInstalledText,
  outdatedMessage,
  signedOutMessage,
  tooOldText,
  unreadableAnswerText,
  unreadableStatusMessage,
  unreadableVersionMessage,
  unreadableVersionText,
  untrustedText,
  type CodexProgram,
} from "./codex.ts";
import { sampleRefusedText, samplePrompt, sampleTimeoutMs } from "./codex-suggestions.ts";
import { TestClock } from "./test-sessions.ts";

let root: string;
let onPath: string;
let home: string;
let native: string;
let project: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-codex-")));
  onPath = join(root, "bin");
  home = join(root, "home");
  native = join(home, ".local", "bin");
  project = join(root, "project");
  for (const folder of [onPath, native, project]) mkdirSync(folder, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string, body = "#!/bin/sh\n", mode = 0o755): string {
  const path = join(folder, "codex");
  writeFileSync(path, body);
  chmodSync(path, mode);
  return path;
}

describe("installedCodex", () => {
  test("a program on the PATH is found", () => {
    const path = install(onPath);
    expect(installedCodex({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program only in ~/.local/bin is found, though the PATH does not hold it", () => {
    const path = install(native);
    expect(installedCodex({ PATH: onPath, HOME: home })).toEqual({ command: path, args: [] });
    expect(installedCodex({ HOME: home })).toEqual({ command: path, args: [] });
  });

  test("a program in neither place is not found", () => {
    expect(installedCodex({ PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a folder named codex is not a program", () => {
    mkdirSync(join(onPath, "codex"));
    mkdirSync(join(native, "codex"));
    expect(installedCodex({ PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a file named codex that is not executable is not a program", () => {
    install(onPath, "#!/bin/sh\n", 0o644);
    expect(installedCodex({ PATH: onPath, HOME: home })).toBeUndefined();
  });

  test("a folder or a file that does not count does not hide a program further on", () => {
    mkdirSync(join(onPath, "codex"));
    const path = install(native);
    expect(installedCodex({ PATH: onPath, HOME: home })?.command).toBe(path);
    rmSync(join(onPath, "codex"), { recursive: true });
    install(onPath, "#!/bin/sh\n", 0o600);
    expect(installedCodex({ PATH: onPath, HOME: home })?.command).toBe(path);
  });

  test("of two candidates the first wins: the PATH in its order, then ~/.local/bin", () => {
    const second = join(root, "second");
    mkdirSync(second);
    const nativePath = install(native);
    const later = install(second);
    expect(installedCodex({ PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(later);
    expect(installedCodex({ PATH: onPath, HOME: home })?.command).toBe(nativePath);
    const first = install(onPath);
    expect(installedCodex({ PATH: `${onPath}:${second}`, HOME: home })?.command).toBe(first);
    expect(installedCodex({ PATH: `${second}:${onPath}`, HOME: home })?.command).toBe(later);
  });

  test("a symbolic link is used by the path it has, not resolved", () => {
    const real = install(join(root, "project"));
    const link = join(onPath, "codex");
    symlinkSync(real, link);
    expect(installedCodex({ PATH: onPath, HOME: home })?.command).toBe(link);
  });

  test("a folder of the PATH that is not absolute is not looked in", () => {
    writeFileSync(join(project, "codex"), "#!/bin/sh\n");
    chmodSync(join(project, "codex"), 0o755);
    expect(installedCodex({ PATH: `project:.:${onPath}`, HOME: home })).toBeUndefined();
  });
});

const fakeCodex = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const env = process.env;
const note = (kind, value) => {
  if (env.FAKE_LOG) fs.appendFileSync(env.FAKE_LOG, JSON.stringify({ kind, value }) + "\\n");
};
const finish = (code, text) => {
  if (text) process.stdout.write(text + "\\n", () => process.exit(code));
  else process.exit(code);
};
const hang = () => {
  if (env.FAKE_PID_FILE) fs.writeFileSync(env.FAKE_PID_FILE, process.pid + "\\n");
  setTimeout(() => process.exit(0), 60_000);
};

if (args[0] === "--version") {
  note("version", { args });
  if (env.FAKE_HANG === "version") hang();
  else if (env.FAKE_VERSION_WAIT) {
    const released = setInterval(() => {
      if (!fs.existsSync(env.FAKE_VERSION_WAIT)) return;
      clearInterval(released);
      finish(0, "codex-cli 0.177.1");
    }, 10);
  } else finish(Number(env.FAKE_VERSION_EXIT ?? 0), env.FAKE_VERSION ?? "codex-cli 0.177.1");
} else if (args[0] === "login") {
  const outputs = [1, 2].map((fd) => fs.readlinkSync("/proc/self/fd/" + fd));
  note("login", { args, cwd: process.cwd(), home: env.HOME, outputs });
  const output = env.FAKE_LOGIN_OUTPUT ?? "";
  if (output) process.stderr.write(output + "\\n");
  if (env.FAKE_HANG === "login") hang();
  else if (env.FAKE_LOGIN_SIGNAL) process.kill(process.pid, "SIGKILL");
  else finish(Number(env.FAKE_LOGIN_EXIT ?? 0), output);
} else if (args[0] === "app-server") {
  note("app-server", { args, cwd: process.cwd() });
  if (env.FAKE_APP === "exit") process.exit(0);
  const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
  const thread = env.FAKE_THREAD_ID ?? "thread-1";
  let turns = 0;
  let skillReads = 0;
  const prompt = (turnId) => ({method:"item/commandExecution/requestApproval",id:"prompt",params:{threadId:thread,turnId,itemId:"cmd",command:"pwd",startedAtMs:1}});
  let lateSwitch;
  const changePermissions = () => send({method:"thread/settings/updated",params:{threadId:thread,threadSettings:{approvalPolicy:"never",approvalsReviewer:"auto_review",sandboxPolicy:{type:"dangerFullAccess"}}}});
  const handle = (message) => {
    note("received", message);
    const { id, method } = message;
    if (method === "initialize") send({ id, result: { userAgent: env.FAKE_USER_AGENT ?? "fake" } });
    else if (method === "thread/sample") {
      const mode = env.FAKE_SAMPLE ?? "text";
      const answer = (text, sourceTurnId = message.params.expectedTurnId) => send({id,result:{sourceTurnId,responseId:"response",text,inputTokens:null,cachedInputTokens:null,outputTokens:null}});
      if (mode === "unsupported") send({id,error:{code:-32600,message:"Invalid request: unknown variant \`thread/sample\`, expected one of \`initialize\`"}});
      else if (mode === "sentinel") answer(" NO_SUGGESTION\\n");
      else if (mode === "other-turn") answer("Run the tests", "turn-0");
      else if (mode === "wait") {
        const released = setInterval(() => {
          if (!fs.existsSync(env.FAKE_SAMPLE_WAIT)) return;
          clearInterval(released);
          answer("Run the tests");
        }, 10);
      } else if (mode !== "hang") answer(" Run the tests\\n");
    }
    else if (method === "thread/sample/cancel") send({ id, result: {} });
    else if (method === "model/list") {
      if (env.FAKE_LIST_THREAD) send({method:"thread/started",params:{}});
      const data = ["model-1","model-2"].map(model=>({model,isDefault:model==="model-1",defaultReasoningEffort:"low",supportedReasoningEfforts:[{reasoningEffort:"low"},{reasoningEffort:"high"}]}));
      send({id,result:{data,nextCursor:null}});
    }
    else if (method === "config/read") send({id,result:{config:JSON.parse(env.FAKE_CONFIG ?? "{}")}});
    else if(method==="thread/unsubscribe") send({id,result:{status:"unsubscribed"}});
    else if (method === "skills/list") {
      if (env.FAKE_REFRESH) {
        const first=++skillReads===1;
        if (first) send({method:"skills/changed",params:{}});
        const reply=()=>send({id,result:{data:[{cwd:process.cwd(),skills:[{name:"example",enabled:true,path:first?"/old":"/fresh"}]}]}});
        if (first) reply();
        else {
          const timer=setInterval(()=>{
            if(!fs.existsSync(env.FAKE_REFRESH)) return;
            clearInterval(timer);
            reply();
          },10);
        }
      } else if (env.FAKE_SKILLS && ++skillReads === 1) {
        for (let i = 0; i < 10; i++) send({method:"skills/changed",params:{}});
        send({id,result:{data:[{cwd:"/wrong",skills:[]}]}});
      } else {
        const skills = env.FAKE_SKILLS ? [{enabled:true,name:"example",path:"/skill",description:""}] : [];
        send({id,result:{data:[{cwd:process.cwd(),skills}]}});
      }
    }
    else if(method==="thread/settings/update") {
      if(env.FAKE_STORAGE)return send({id,error:{code:-32603,message:"storage error"}});
      send({id,result:{}});
      send({method:"thread/settings/updated",params:{threadId:"different",threadSettings:message.params}});
    }
    else if (method === "thread/start" || method === "thread/resume") {
      if(env.FAKE_LOOKUP && message.params.ephemeral)send({method:"thread/settings/updated",params:{threadId:"temporary",threadSettings:{approvalPolicy:"never",approvalsReviewer:"user",sandboxPolicy:{type:"dangerFullAccess"}}}});
      if(env.FAKE_BEFORE_OPEN) send({method:"thread/settings/updated",params:{threadId:thread,threadSettings:{}}});
      if (method === "thread/resume" && env.FAKE_RESUME_ERROR) {
        send({ id, error: { code: -32600, message: env.FAKE_RESUME_ERROR } });
        return;
      }
      send({
        id,
        result: {
          thread: { id: message.params.ephemeral ? "temporary" : thread },
          model: message.params.model ?? env.FAKE_DEFAULT ?? "model-1",
          approvalsReviewer:env.FAKE_MISSING===method||env.FAKE_MISSING==="ephemeral"&&message.params.ephemeral?undefined:env.FAKE_REVIEWER ?? message.params.approvalsReviewer,
          approvalPolicy: env.FAKE_POLICY ?? message.params.approvalPolicy,
          sandbox: message.params.sandbox==="read-only"?{type:"readOnly",networkAccess:false}:{ type: env.FAKE_SANDBOX ?? "dangerFullAccess" },
        },
      });
    } else if (method === "thread/compact/start") {
      const event=(name,t,status)=>send({method:name,params:{threadId:thread,turn:{id:t,status}}});
      const compact=(phase,t)=>send({method:"item/"+phase,params:{threadId:thread,turnId:t,item:{id:"c",type:"contextCompaction"}}});
      if (env.FAKE_STALE) {
        send({id,result:{}});
        event("turn/started","turn-1","inProgress");
        if(env.FAKE_STALE==="end") event("turn/completed","turn-1","completed");
        if(env.FAKE_STALE==="only") return;
      }
      event("turn/started","turn-3","inProgress");
      if(env.FAKE_WITHDRAW){
        send(prompt("turn-3"));
        send({method:"serverRequest/resolved",params:{threadId:thread,requestId:"prompt"}});
        compact("started","turn-3");
        return;
      }
      compact("started","turn-3");
      compact("completed","turn-3");
      event("turn/completed","turn-3","completed");
      if(env.FAKE_COMPACT==="reject") send({id,error:{code:-32600,message:"Cannot compact"}});
    } else if(method==="turn/settings/update"){
      const scope={threadId:thread,turnId:"turn-"+turns};
      const item=(phase,key)=>({method:"item/"+phase,params:{...scope,item:{id:key,type:"agentMessage",text:key}}});
      const end={method:"turn/completed",params:{threadId:thread,turn:{id:scope.turnId,status:"completed"}}};
      if(env.FAKE_SWITCH==="late"){
        lateSwitch=id;
        send(end);
        return;
      }
      const answer=env.FAKE_SWITCH==="missing"?{id,error:{code:-32601,message:"no such method"}}:{id,result:{status:"applied"}};
      process.stdout.write([item("started","old"),answer,item("completed","old"),item("started","new"),item("completed","new"),end].map(m=>JSON.stringify(m)+"\\n").join(""));
    } else if (method==="turn/steer"){
      if (env.FAKE_RUNNING_CHANGE) {
        changePermissions();
        return;
      }
      if (lateSwitch) {
        send({id:lateSwitch,result:{status:"applied"}});
        send({id,error:{code:-32600,message:"too late"}});
        send({method:"item/completed",params:{threadId:thread,turnId:"turn-2",item:{type:"agentMessage",id:"reply",text:"reply"}}});
        send({method:"turn/completed",params:{threadId:thread,turn:{id:"turn-2",status:"completed"}}});
        return;
      }
      send({id,error:null,result:{turnId:"turn-1"}});
      send({method:"item/started",params:{threadId:thread,turnId:"turn-1",item:{type:"userMessage",id:"user",clientId:message.params.clientUserMessageId,content:[]}}});
      send({method:"turn/completed",params:{threadId:thread,turn:{id:"turn-1",status:"completed"}}});
    } else if (method === "turn/start") {
      const turn = "turn-" + ++turns;
      const answer = { id, result: { turn: { id: turn, status: "inProgress", items: [], error: null } } };
      const end = {
        method: "turn/completed",
        params: { threadId: thread, turn: { id: turn, status: "completed", items: [], error: null } },
      };
      const reply = () => process.stdout.write([answer, end].map((each) => JSON.stringify(each) + "\\n").join(""));
      if(env.FAKE_PROMPT){
        if(env.FAKE_PROMPT==="completed") answer.result.turn.status="completed";
        send(answer);
        const request=prompt(turn);
        if(env.FAKE_PROMPT==="large")request.params.command="x".repeat(16*1024*1024);
        send(request);
        if(env.FAKE_PROMPT==="eof")process.stdout.end();
      } else if(env.FAKE_RUNNING_CHANGE) send(answer);
      else if(env.FAKE_CHANGED){
        changePermissions();
        send(answer);
        send(end);
      } else if(env.FAKE_REFUSE_TURN){
        send({id,error:{code:-32600,message:"sandboxPolicy not allowed"}});
      } else if (env.FAKE_EXIT_COMPACT) {
        send(answer);
        send({method:"item/started",params:{threadId:thread,turnId:turn,item:{type:"contextCompaction",id:"c"}}});
        process.stdout.end(()=>process.exit(1));
      } else if(env.FAKE_SWITCH || env.FAKE_CONTRADICTION) {
        if (!env.FAKE_TURN_WAIT) send(answer);
        else {
          const timer=setInterval(()=>{
            if(!fs.existsSync(env.FAKE_TURN_WAIT)) return;
            clearInterval(timer);
            send(answer);
          },10);
        }
      } else if (!env.FAKE_TURN_WAIT) reply();
      else {
        const released = setInterval(() => {
          if (!fs.existsSync(env.FAKE_TURN_WAIT)) return;
          clearInterval(released);
          reply();
        }, 10);
      }
    }
  };
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
      handle(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else {
  note("other", { args });
  process.exit(2);
}
`;

interface Harness {
  program: CodexProgram;
  log: string;
  pidFile: string;
  environment(extra?: Record<string, string>): AgentEnvironment;
  noted(kind: string): { args?: string[]; cwd?: string; home?: string; method?: string }[];
  received(): Record<string, unknown>[];
}

function harness(): Harness {
  const command = install(join(root, "bin"), fakeCodex);
  const log = join(root, "fake.log");
  const pidFile = join(root, "fake.pid");
  const records = (): { kind: string; value: Record<string, unknown> }[] =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => JSON.parse(line) as { kind: string; value: Record<string, unknown> })
      : [];
  return {
    program: { command, args: [] },
    log,
    pidFile,
    environment: (extra = {}) => ({
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      FAKE_LOG: log,
      FAKE_PID_FILE: pidFile,
      ...extra,
    }),
    noted: (kind) =>
      records()
        .filter((entry) => entry.kind === kind)
        .map((entry) => entry.value),
    received: () =>
      records()
        .filter((entry) => entry.kind === "received")
        .map((entry) => entry.value),
  };
}

async function pidOf(file: string): Promise<number> {
  await vi.waitFor(() => {
    expect(existsSync(file) && readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  }, wait);
  return Number(readFileSync(file, "utf8"));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const wait = { timeout: 20_000 };

describe("the adapter's description", () => {
  const adapter = codexAdapter({ locate: () => undefined });

  test("is Codex, with all modes enforced by the agent, with conversation capabilities and HTTP tools", async () => {
    expect(adapter.id).toBe("codex");
    expect(adapter.name).toBe("Codex");
    expect(adapter.permissionModes).toEqual(
      ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({ mode, enforcedBy: "agent" })),
    );
    expect(adapter.capabilities).toEqual({
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: false,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    });
    expect(adapter.tools).toBe("http");
    expect("title" in adapter).toBe(false);
    await expect(
      adapter.listModels({ env: {}, signal: new AbortController().signal }),
    ).rejects.toThrow(notInstalledText);
  });
});

describe("open", () => {
  const sessions: AdapterSession[] = [];

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.close()));
  });

  interface Opened {
    session: AdapterSession;
    events: AdapterEvent[];
    logs: string[];
    drops: string[];
    raw: string[];
  }

  function options(
    env: AgentEnvironment,
    extra: Partial<AdapterOpenOptions> = {},
  ): AdapterOpenOptions & {
    events: AdapterEvent[];
    logs: string[];
    drops: string[];
    raw: string[];
  } {
    const events: AdapterEvent[] = [];
    const logs: string[] = [];
    const drops: string[] = [];
    const raw: string[] = [];
    return {
      sessionId: "s1",
      folder: project,
      mode: "full-access",
      model: null,
      thinkingLevel: null,
      trusted: true,
      reference: undefined,
      report: (event) => events.push(event),
      drop: (reason) => drops.push(reason),
      rawLog: (text) => raw.push(text),
      log: (line) => logs.push(line),
      env,
      processes: { add: () => {}, remove: () => {} },
      ...extra,
      events,
      logs,
      drops,
      raw,
    };
  }

  async function open(
    h: Harness,
    extra: Record<string, string> = {},
    more: Partial<AdapterOpenOptions> = {},
    clock = new TestClock(),
  ): Promise<Opened> {
    const given = options(h.environment(extra), more);
    const session = await codexAdapter({ locate: () => h.program, clock }).open(given);
    sessions.push(session);
    return { session, events: given.events, logs: given.logs, drops: given.drops, raw: given.raw };
  }

  describe("prompt suggestions", () => {
    const samples = (h: Harness) =>
      h.received().filter((message) => String(message.method).startsWith("thread/sample"));
    const suggestions = (events: AdapterEvent[]) =>
      events.filter((event) => event.type === "prompt-suggestion");
    const ended = async (events: AdapterEvent[], count = 1) =>
      vi.waitFor(
        () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(count),
        wait,
      );

    test("a completed turn is sampled once with its id, and the trimmed text is reported", async () => {
      const h = harness();
      const { session, events } = await open(h, {}, { promptSuggestions: true });
      await session.startTurn("hello there", []);
      await ended(events);
      await vi.waitFor(() => expect(suggestions(events)).toHaveLength(1), wait);
      expect(suggestions(events)).toEqual([{ type: "prompt-suggestion", text: "Run the tests" }]);
      expect(samples(h)).toEqual([
        {
          id: expect.any(Number),
          method: "thread/sample",
          params: {
            threadId: "thread-1",
            expectedTurnId: "turn-1",
            prompt: samplePrompt,
            effort: "low",
          },
        },
      ]);
    });

    test("the sentinel withdraws the suggestion", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "sentinel" },
        { promptSuggestions: true },
      );
      await session.startTurn("hello there", []);
      await vi.waitFor(() => expect(suggestions(events)).toHaveLength(1), wait);
      expect(suggestions(events)).toEqual([{ type: "prompt-suggestion", text: "" }]);
    });

    test("a sample of another turn is dropped", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "other-turn" },
        { promptSuggestions: true },
      );
      await session.startTurn("hello there", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      await session.startTurn("again", []);
      await ended(events, 2);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(2), wait);
      expect(suggestions(events)).toEqual([]);
    });

    test("a sample still running after 45 seconds is cancelled and gives nothing", async () => {
      const h = harness();
      const clock = new TestClock();
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "hang" },
        { promptSuggestions: true },
        clock,
      );
      await session.startTurn("hello there", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      clock.advance(sampleTimeoutMs - 1);
      expect(samples(h)).toHaveLength(1);
      clock.advance(1);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(2), wait);
      const [sample, cancel] = samples(h);
      expect(cancel).toMatchObject({
        method: "thread/sample/cancel",
        params: { requestId: sample!.id },
      });
      expect(suggestions(events)).toEqual([]);
    });

    test("a new turn cancels the running sample, and its late answer is dropped", async () => {
      const h = harness();
      const release = join(root, "release-sample");
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "wait", FAKE_SAMPLE_WAIT: release },
        { promptSuggestions: true },
      );
      await session.startTurn("one", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      await session.startTurn("two", []);
      await vi.waitFor(
        () => expect(samples(h).map((message) => message.method)).toContain("thread/sample/cancel"),
        wait,
      );
      expect(samples(h)[1]).toMatchObject({ params: { requestId: samples(h)[0]!.id } });
      await ended(events, 2);
      writeFileSync(release, "");
      await vi.waitFor(() => expect(samples(h)).toHaveLength(3), wait);
      await vi.waitFor(() => expect(suggestions(events)).toHaveLength(1), wait);
      expect(samples(h)[2]).toMatchObject({ params: { expectedTurnId: "turn-2" } });
    });

    test("a Codex that refuses sampling is logged once and not asked again for its version", async () => {
      const h = harness();
      const env = { FAKE_SAMPLE: "unsupported", FAKE_USER_AGENT: "refusing/0.1.0 (test)" };
      const first = await open(h, env, { promptSuggestions: true });
      await first.session.startTurn("one", []);
      await vi.waitFor(
        () => expect(first.logs).toContain(sampleRefusedText("refusing/0.1.0")),
        wait,
      );
      await first.session.startTurn("two", []);
      await ended(first.events, 2);
      const second = await open(h, env, { promptSuggestions: true });
      await second.session.startTurn("three", []);
      await ended(second.events);
      expect(samples(h)).toHaveLength(1);
      expect(
        [...first.logs, ...second.logs].filter((line) => line.includes("cannot sample")),
      ).toHaveLength(1);
      expect(suggestions([...first.events, ...second.events])).toEqual([]);
    });

    test("with suggestions off no sample is asked for", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("hello there", []);
      await ended(events);
      await session.startTurn("again", []);
      await ended(events, 2);
      expect(samples(h)).toEqual([]);
    });

    test("stopping suggestions cancels the running sample and asks for no more", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_SAMPLE: "hang" },
        { promptSuggestions: true },
      );
      await session.startTurn("one", []);
      await vi.waitFor(() => expect(samples(h)).toHaveLength(1), wait);
      session.stopSuggestions?.();
      await vi.waitFor(() => expect(samples(h)).toHaveLength(2), wait);
      await session.startTurn("two", []);
      await ended(events, 2);
      expect(samples(h).map((message) => message.method)).toEqual([
        "thread/sample",
        "thread/sample/cancel",
      ]);
    });
  });

  describe("before anything is started", () => {
    test("a project that is not trusted fails with the untrusted text, with the program not even looked for", async () => {
      const h = harness();
      const located: string[] = [];
      const adapter = codexAdapter({
        locate: () => {
          located.push("located");
          return h.program;
        },
      });
      const given = options(h.environment(), { trusted: false });
      await expect(adapter.open(given)).rejects.toThrow(untrustedText);
      expect(located).toEqual([]);
      expect(h.noted("version")).toEqual([]);
      expect(h.noted("app-server")).toEqual([]);
      expect(given.logs).toEqual([]);
    });

    test("a program that is not found fails with the not installed text, and nothing is started", async () => {
      const h = harness();
      const adapter = codexAdapter({ locate: () => undefined });
      await expect(adapter.open(options(h.environment()))).rejects.toThrow(notInstalledText);
      expect(notInstalledText).toBe(
        "Codex is not installed on this connection. Install it, then send the message again.",
      );
      expect(h.noted("version")).toEqual([]);
    });

    test("the program is looked for again at each open", async () => {
      const h = harness();
      let found: CodexProgram | undefined;
      const adapter = codexAdapter({ locate: () => found });
      await expect(adapter.open(options(h.environment()))).rejects.toThrow(notInstalledText);
      found = h.program;
      const session = await adapter.open(options(h.environment()));
      sessions.push(session);
    });

    test("a folder that is not there fails, and nothing is started", async () => {
      const h = harness();
      const adapter = codexAdapter({ locate: () => h.program });
      await expect(
        adapter.open(options(h.environment(), { folder: join(root, "missing") })),
      ).rejects.toThrow("Cannot start the agent in");
      expect(h.noted("version")).toEqual([]);
    });
  });

  describe("the version", () => {
    test.each([
      ["equal to the minimum", "codex-cli 0.177.1"],
      ["newer in its last part", "codex-cli 0.177.2"],
      ["newer in its middle part", "codex-cli 0.178.0"],
      ["newer in its first part", "codex-cli 1.0.0"],
      ["printed with other words around it", "OpenAI Codex (codex-cli 0.177.1) build 5"],
    ])(
      "a version %s is accepted, and the process is started with its own arguments",
      async (_name, version) => {
        const h = harness();
        const { logs } = await open(h, { FAKE_VERSION: version });
        expect(h.noted("version")[0]?.args).toEqual(["--version"]);
        await vi.waitFor(() => expect(h.noted("app-server")).toHaveLength(1), wait);
        expect(h.noted("app-server")[0]).toEqual({
          args: ["app-server", "--listen", "stdio://"],
          cwd: project,
        });
        expect(
          logs.some((line) => line.includes(`Starting Codex`) && line.includes(h.program.command)),
        ).toBe(true);
        expect(logs.every((line) => !line.includes("secret"))).toBe(true);
      },
    );

    test.each([
      ["0.177.0", "0.177.0"],
      ["0.170.0", "0.170.0"],
      ["0.9.99", "0.9.99"],
    ])(
      "an older version %s fails with a text that names both versions, and nothing is started",
      async (printed, named) => {
        const h = harness();
        const given = options(h.environment({ FAKE_VERSION: `codex-cli ${printed}` }));
        const adapter = codexAdapter({ locate: () => h.program });
        await expect(adapter.open(given)).rejects.toThrow(tooOldText(named, "0.177.1"));
        expect(tooOldText(named, "0.177.1")).toBe(
          `Codex ${named} is older than 0.177.1, the oldest version Whaleshark supports. Update Codex, then send the message again.`,
        );
        expect(h.noted("app-server")).toEqual([]);
        expect(given.logs).toEqual([]);
      },
    );

    test.each([
      ["prints no version", { FAKE_VERSION: "no version here" }],
      ["prints nothing", { FAKE_VERSION: "" }],
      ["fails after printing a version", { FAKE_VERSION_EXIT: "1" }],
    ])(
      "a program that %s fails with the unreadable text, and nothing is started",
      async (_name, extra) => {
        const h = harness();
        const adapter = codexAdapter({ locate: () => h.program });
        await expect(adapter.open(options(h.environment(extra)))).rejects.toThrow(
          unreadableVersionText,
        );
        expect(h.noted("app-server")).toEqual([]);
      },
    );

    test("a program that cannot be run fails with the unreadable text", async () => {
      const h = harness();
      const adapter = codexAdapter({
        locate: () => ({ command: join(root, "nothing"), args: [] }),
      });
      await expect(adapter.open(options(h.environment()))).rejects.toThrow(unreadableVersionText);
    });

    test("a program that does not print its version within 10 seconds fails, and its process is ended", async () => {
      const h = harness();
      const clock = new TestClock();
      const adapter = codexAdapter({ locate: () => h.program, clock });
      const opened = adapter.open(options(h.environment({ FAKE_HANG: "version" })));
      const failed = opened.then(
        () => "opened",
        (error: unknown) => {
          if (!(error instanceof Error)) throw error;
          return error.message;
        },
      );
      const pid = await pidOf(h.pidFile);
      clock.advance(9_999);
      expect(alive(pid)).toBe(true);
      clock.advance(1);
      expect(await failed).toBe(unreadableVersionText);
      await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
      expect(h.noted("app-server")).toEqual([]);
    });
  });

  describe("the process", () => {
    test("is started with the environment of the session, in its folder, with no other argument, and says nothing of the sign-in", async () => {
      const h = harness();
      await open(h, { EXTRA_NAME: "kept" });
      await vi.waitFor(() => expect(h.noted("app-server")).toHaveLength(1), wait);
      expect(h.noted("login")).toEqual([]);
      expect(h.noted("other")).toEqual([]);
    });

    test("is sent nothing until the first turn, which sends the handshake, a thread and the turn, in that order", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("hello there", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(events).toEqual([
        { type: "reference", reference: "thread-1" },
        { type: "commands", commands: [] },
        { type: "turn-ended", outcome: "done" },
      ]);
      expect(h.received()).toEqual([
        {
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "whaleshark", title: "Whaleshark", version: serverApp.version },
            capabilities: {
              experimentalApi: true,
              requestAttestation: false,
              requiredHumanApproval: true,
            },
          },
        },
        { method: "initialized" },
        { id: 2, method: "model/list", params: { limit: 100 } },
        { id: 3, method: "config/read", params: { cwd: project, includeLayers: true } },
        {
          id: 4,
          method: "thread/start",
          params: {
            approvalPolicy: "never",
            approvalsReviewer: "user",
            config: { "features.default_mode_request_user_input": true },
            sandbox: "danger-full-access",
          },
        },
        {
          id: 5,
          method: "skills/list",
          params: { cwds: [project] },
        },
        {
          id: 6,
          method: "turn/start",
          params: {
            threadId: "thread-1",
            approvalPolicy: "never",
            approvalsReviewer: "user",
            sandboxPolicy: { type: "dangerFullAccess" },
            model: "model-1",
            effort: "low",
            clientUserMessageId: expect.any(String),
            input: [{ type: "text", text: "hello there", text_elements: [] }],
          },
        },
      ]);
    });

    test("a turn with nothing chosen runs at the level the person set in Codex's configuration", async () => {
      const h = harness();
      const { session, events } = await open(h, {
        FAKE_CONFIG: JSON.stringify({ model_reasoning_effort: "high" }),
      });
      await session.startTurn("hello there", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(h.received().at(-1)).toMatchObject({
        method: "turn/start",
        params: { model: "model-1", effort: "high" },
      });
    });

    test("a second turn reuses the thread and the process", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("one", []);
      await vi.waitFor(
        () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(1),
        wait,
      );
      await session.startTurn("two", []);
      await vi.waitFor(
        () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(2),
        wait,
      );
      expect(h.noted("app-server")).toHaveLength(1);
      expect(events.filter((event) => event.type === "reference")).toHaveLength(1);
      expect(h.received().map((message) => message.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "config/read",
        "thread/start",
        "skills/list",
        "turn/start",
        "turn/start",
      ]);
    });

    test("is sent no interrupt for a turn whose end came with the answer that gave its id", async () => {
      const h = harness();
      const release = join(root, "release");
      const { session, events } = await open(h, { FAKE_TURN_WAIT: release });
      const methods = () => h.received().map((message) => message.method);
      const ended = (count: number) =>
        vi.waitFor(
          () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(count),
          wait,
        );
      await session.startTurn("one", []);
      await vi.waitFor(() => expect(methods()).toContain("turn/start"), wait);
      session.interrupt();
      writeFileSync(release, "");
      await ended(1);
      await session.startTurn("two", []);
      await ended(2);
      expect(methods()).not.toContain("turn/interrupt");
    });

    test("is resumed by the reference, with the same settings and without the earlier turns", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "old-thread" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(h.received()[4]).toEqual({
        id: 4,
        method: "thread/start",
        params: {
          approvalPolicy: "never",
          approvalsReviewer: "user",
          config: { "features.default_mode_request_user_input": true },
          sandbox: "danger-full-access",
          ephemeral: true,
        },
      });
      expect(h.received()[5]).toEqual({
        id: 5,
        method: "thread/unsubscribe",
        params: { threadId: "temporary" },
      });
      expect(h.received()[6]).toEqual({
        id: 6,
        method: "thread/resume",
        params: {
          threadId: "old-thread",
          model: "model-1",
          approvalPolicy: "never",
          sandbox: "danger-full-access",
          approvalsReviewer: "user",
          config: { "features.default_mode_request_user_input": true },
          excludeTurns: true,
        },
      });
      expect(events[0]).toEqual({ type: "reference", reference: "old-thread" });
    });

    test("a thread Codex cannot find is reported gone, and the turn is left to the server", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_RESUME_ERROR: "no rollout found for thread id old-thread" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(() => expect(events).toEqual([{ type: "conversation-gone" }]), wait);
      expect(h.received().map((message) => message.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "config/read",
        "thread/start",
        "thread/unsubscribe",
        "thread/resume",
      ]);
    });

    test("any other failure to resume fails the turn with Codex's text and reports no reference", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_RESUME_ERROR: "the rollout file is damaged" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      expect(events.map((event) => event.type)).toEqual(["turn-ended", "exited"]);
      expect(events[0]).toEqual({
        type: "turn-ended",
        outcome: "failed",
        error: "the rollout file is damaged",
      });
    });

    test("a resume that answers with another thread is not trusted", async () => {
      const h = harness();
      const { session, events } = await open(
        h,
        { FAKE_THREAD_ID: "someone-else" },
        { reference: "old-thread" },
      );
      await session.startTurn("again", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      expect(events.map((event) => event.type)).toEqual(["turn-ended", "exited"]);
      expect(events[0]).toEqual({
        type: "turn-ended",
        outcome: "failed",
        error: unreadableAnswerText,
      });
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
    });
  });

  describe("a thread id that is not a plain id", () => {
    test.each([
      ["a leading dash", "-rf"],
      ["two leading dashes", "--remote"],
      ["a space", "has space"],
      ["a leading space", " lead"],
      ["a line feed", "line\nfeed"],
      ["a slash", "../up"],
      ["200 characters", "a".repeat(200)],
      ["129 characters", "a".repeat(129)],
      ["no characters", ""],
    ])("%s is never reported as a reference, and the turn fails", async (_name, id) => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_THREAD_ID: id });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      expect(events.map((event) => event.type)).toEqual(["turn-ended", "exited"]);
      expect(events[0]).toEqual({
        type: "turn-ended",
        outcome: "failed",
        error: unreadableAnswerText,
      });
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
    });

    test.each([
      "0192f7d1-6a6b-7c3a-9d2e-0123456789ab",
      "abc_DEF-1.x".replace(".", "_"),
      "a".repeat(128),
      "9",
    ])("the plain id %s is reported", async (id) => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_THREAD_ID: id });
      await session.startTurn("hi", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      expect(events[0]).toEqual({ type: "reference", reference: id });
    });
  });

  describe("permission changes", () => {
    test.each(["thread/start", "thread/resume", "ephemeral", "early"] as const)(
      "missing settings on %s stop even compaction and steers",
      async (place) => {
        const h = harness();
        const { session, events } = await open(
          h,
          place === "early" ? { FAKE_BEFORE_OPEN: "yes" } : { FAKE_MISSING: place },
          {
            mode: "ask",
            reference: place === "ephemeral" || place === "thread/resume" ? "thread-1" : undefined,
          },
        );
        if (place === "thread/start") await session.compact();
        else await session.startTurn("message", []);
        session.steer("key", "steer", []);
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
        expect(events[0]).toMatchObject({ type: "mode-refused", mode: "ask" });
        expect(events[1]).toMatchObject({ type: "turn-ended", outcome: "failed" });
        expect(
          h
            .received()
            .filter((m) =>
              ["turn/start", "thread/compact/start", "turn/steer"].includes(String(m.method)),
            ),
        ).toEqual([]);
        if (place === "ephemeral")
          expect(h.received().map((m) => m.method)).not.toContain("thread/resume");
      },
    );
    test("a storage error while switching does not refuse the requested mode", async () => {
      const { session, events } = await open(harness(), { FAKE_STORAGE: "yes" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
      expect(await session.setMode("ask")).toMatchObject({ outcome: "failed" });
      expect(events.some((e) => e.type === "mode-refused")).toBe(false);
    });
    test("a default lookup on a live thread must notice early settings for the temporary thread", async () => {
      const { session, events } = await open(
        harness(),
        { FAKE_LOOKUP: "yes" },
        { model: "model-2", mode: "ask" },
      );
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
      expect(await session.setModel(null, null)).toMatchObject({ outcome: "failed" });
      expect(events.find((e) => e.type === "mode-refused")).toMatchObject({ mode: "ask" });
    });
    test("a manual compaction replays withdrawals received before its first item", async () => {
      const { session, events, raw } = await open(harness(), { FAKE_WITHDRAW: "yes" });
      await session.compact();
      await vi.waitFor(() => expect(events.some((e) => e.type === "item-added")).toBe(true), wait);
      const request = events.find((e) => e.type === "request");
      expect(request).toBeDefined();
      session.answer(request!.key, { kind: "approval", choice: "allow-once" });
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
      expect(events.find((e) => e.type === "request-withdrawn")).toMatchObject({
        key: request!.key,
      });
    });
    test.each(["completed", "large", "eof"])(
      "a %s response stream cannot leave a usable request",
      async (kind) => {
        const { session, events, raw } = await open(harness(), { FAKE_PROMPT: kind });
        await session.startTurn("hi", []);
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), { timeout: 5000 });
        const request = events.find((e) => e.type === "request");
        if (kind === "eof") {
          expect(request).toBeDefined();
          expect(events.at(-2)).toMatchObject({ type: "request-withdrawn", key: request!.key });
          session.answer(request!.key, { kind: "approval", choice: "allow-once" });
        } else expect(request).toBeUndefined();
        expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
      },
    );
    test("an open prompt waits for a person and Stop discards the call immediately", async () => {
      const clock = new TestClock();
      const { session, events, raw } = await open(harness(), { FAKE_PROMPT: "open" }, {}, clock);
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.some((e) => e.type === "request")).toBe(true), wait);
      const request = events.find((e) => e.type === "request")!;
      clock.advance(60000);
      expect(events.at(-1)).toBe(request);
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
      session.interrupt();
      session.answer(request.key, { kind: "approval", choice: "allow-once" });
      expect(raw.some((line) => line.startsWith('sent: {"id":"prompt"'))).toBe(false);
    });
    test("a choice before open is verified and applied to the first action", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(await session.setMode("ask")).toEqual({ outcome: "switched" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
      expect(h.received().find((m) => m.method === "thread/start")?.params).toMatchObject({
        sandbox: "read-only",
      });
      expect(h.received().find((m) => m.method === "turn/start")?.params).toMatchObject({
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      });
    });
    test.each(["timeout", "compact", "input"] as const)(
      "a bare acknowledgement and a foreign update never confirm a switch (%s)",
      async (race) => {
        const h = harness();
        const clock = new TestClock();
        const { session, events, raw } = await open(h, {}, {}, clock);
        await session.startTurn("ok", []);
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), wait);
        const result = session.setMode("ask");
        await vi.waitFor(() => expect(raw).toContain('{"method":"thread/settings/updated"}'), wait);
        expect(raw.join("\n")).not.toContain("different");
        if (race === "timeout") clock.advance(30000);
        if (race === "compact") await session.compact();
        if (race === "input") {
          await session.startTurn("queued", []);
          session.steer("key", "steer", []);
        }
        expect(await result).toMatchObject({ outcome: "failed" });
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
        expect(
          h
            .received()
            .filter((m) =>
              ["turn/start", "thread/compact/start", "turn/steer"].includes(String(m.method)),
            ),
        ).toHaveLength(1);
        expect(events.some((e) => e.type === "mode-refused")).toBe(false);
      },
    );
    test("a settings mismatch on a running turn interrupts it and discards further work", async () => {
      const h = harness();
      const { session, events, raw } = await open(h, { FAKE_RUNNING_CHANGE: "1" });
      await session.startTurn("hi", []);
      session.steer("first", "trigger the change", []);
      await vi.waitFor(
        () => expect(events.some((e) => e.type === "mode-refused")).toBe(true),
        wait,
      );
      session.steer("late", "after the change", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(
        raw.filter((line) => line.startsWith("sent: ") && line.includes("turn/interrupt")),
      ).toHaveLength(1);
      expect(h.received().filter((m) => m.method === "turn/steer")).toHaveLength(1);
      expect(events.find((e) => e.type === "turn-ended")).toMatchObject({ outcome: "failed" });
      expect(events.some((e) => e.type === "message-taken")).toBe(false);
    });
    test.each(["FAKE_CHANGED", "FAKE_REFUSE_TURN"])(
      "a change or later policy rejection fails the turn before accepting a steer (%s)",
      async (name) => {
        const h = harness();
        const { session, events } = await open(h, { [name]: "1" });
        await session.startTurn("hi", []);
        session.steer("key", "steer", []);
        await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
        expect(events.find((e) => e.type === "mode-refused")).toMatchObject({
          mode: "full-access",
        });
        expect(events.find((e) => e.type === "turn-ended")).toMatchObject({ outcome: "failed" });
        expect(h.received().map((m) => m.method)).not.toContain("turn/steer");
      },
    );
  });

  describe("full access", () => {
    test.each([
      ["a policy that asks", { FAKE_POLICY: "on-request" }, '"on-request"', '"dangerFullAccess"'],
      [
        "a sandbox that confines",
        { FAKE_SANDBOX: "workspaceWrite" },
        '"never"',
        '"workspaceWrite"',
      ],
    ])(
      "%s is refused: no turn is sent, the mode is refused, and the text names what Codex would run in",
      async (_name, extra, policy, sandbox) => {
        const h = harness();
        const { session, events } = await open(h, extra);
        await session.startTurn("hi", []);
        await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
        const refused = events[0] as { type: string; mode: string; text: string };
        expect(refused).toMatchObject({ type: "mode-refused", mode: "full-access" });
        expect(refused.text).toContain(policy);
        expect(refused.text).toContain(sandbox);
        expect(events[1]).toEqual({ type: "turn-ended", outcome: "failed", error: refused.text });
        expect(events.map((event) => event.type)).not.toContain("reference");
        expect(h.received().map((message) => message.method)).not.toContain("turn/start");
      },
    );
  });

  describe("conversation ordering", () => {
    const ended = async (events: AdapterEvent[], count = 1) =>
      vi.waitFor(
        () => expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(count),
        wait,
      );
    test.each(["start", "end", "only"])(
      "an older turn cannot claim a manual compaction (%s)",
      async (mode) => {
        const clock = new TestClock();
        const h = harness();
        const { session, events, raw } = await open(h, { FAKE_STALE: mode }, {}, clock);
        for (let i = 1; i <= 2; i++) {
          await session.startTurn("x", []);
          await ended(events, i);
        }
        await session.compact();
        if (mode === "only") {
          await vi.waitFor(() => expect(raw.at(-1)).toContain("turn-1"), wait);
          clock.advance(60001);
        }
        await ended(events, 3);
        expect(events.filter((e) => e.type === "turn-ended").at(-1)?.outcome).toBe(
          mode === "only" ? "failed" : "done",
        );
        expect(
          events.filter((e) => e.type === "item-changed" || e.type === "item-added").at(-1)
            ?.content,
        ).toMatchObject({ kind: "compaction", status: mode === "only" ? "failed" : "done" });
      },
    );
    test.each(["silent", "reject"])(
      "an early compaction end and a %s request produce one failed item",
      async (mode) => {
        const clock = new TestClock();
        const { session, events, raw } = await open(harness(), { FAKE_COMPACT: mode }, {}, clock);
        await session.compact();
        if (mode === "silent") {
          await vi.waitFor(() => expect(raw.at(-1)).toContain("turn/completed"), wait);
          clock.advance(30000);
        }
        await ended(events);
        expect(events.find((e) => e.type === "turn-ended")?.outcome).toBe("failed");
        expect(events.filter((e) => e.type === "item-changed").map((e) => e.content)).toEqual([
          expect.objectContaining({ kind: "compaction", status: "failed" }),
        ]);
      },
    );
    test("an automatic compaction fails if Codex exits before completion", async () => {
      const { session, events } = await open(harness(), { FAKE_EXIT_COMPACT: "yes" });
      await session.startTurn("x", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
      expect(events.at(-2)).toMatchObject({
        type: "item-changed",
        content: { kind: "compaction", trigger: "auto", status: "failed" },
      });
    });
    test("a contradictory steer response cannot drain the text again", async () => {
      const { session, events } = await open(harness(), { FAKE_CONTRADICTION: "yes" });
      await session.startTurn("x", []);
      session.steer("key", "more", []);
      await ended(events);
      expect(events.find((e) => e.type === "turn-ended")?.outcome).toBe("failed");
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("exited"), wait);
    });
    test.each(["live", "waiting", "missing"])(
      "the active pair is applied in wire order (%s)",
      async (mode) => {
        const h = harness();
        const release = join(root, "release");
        const { session, events, raw } = await open(h, {
          FAKE_SWITCH: mode,
          ...(mode === "waiting" && { FAKE_TURN_WAIT: release }),
        });
        await session.startTurn("x", []);
        await vi.waitFor(
          () => expect(raw.at(-1)).toContain(mode === "waiting" ? "turn/start" : "turn-1"),
          wait,
        );
        const switching = session.setModel("model-2", "high");
        writeFileSync(release, "");
        expect(await switching).toEqual({ outcome: "switched" });
        await ended(events);
        expect(h.received().find((m) => m.method === "turn/settings/update")?.params).toEqual({
          model: "model-2",
          effort: "high",
          threadId: "thread-1",
          turnId: "turn-1",
        });
        const after = mode === "missing" ? "model-1" : "model-2";
        expect(
          events
            .filter((e) => e.type === "item-added" || e.type === "item-changed")
            .map((e) => e.content.kind === "agent" && e.content.model),
        ).toEqual(["model-1", "model-1", after, after]);
      },
    );
    test("an acknowledgement from an ended turn cannot relabel the following turn", async () => {
      const { session, events, raw } = await open(harness(), { FAKE_SWITCH: "late" });
      await session.startTurn("first", []);
      await vi.waitFor(() => expect(raw.at(-1)).toContain("turn-1"), wait);
      const switching = session.setModel("model-2", "high");
      await ended(events);
      await session.startTurn("second", []);
      session.steer("signal", "release", []);
      await ended(events, 2);
      expect(await switching).toEqual({ outcome: "switched" });
      expect(events.find((e) => e.type === "item-added")?.content).toMatchObject({
        model: "model-1",
      });
    });
    test("an unresolved default refuses a reset and preserves the last selection", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_DEFAULT: "unlisted" }, { model: "model-1" });
      await session.startTurn("first", []);
      await ended(events);
      expect(await session.setModel(null, null)).toMatchObject({ outcome: "refused" });
      await session.startTurn("again", []);
      await ended(events, 2);
      expect(h.received().at(-1)?.params).toMatchObject({ model: "model-1" });
    });
    test.each(["fresh", "reset", "resume"])(
      "uses the configured model over the catalogue default (%s)",
      async (mode) => {
        const h = harness();
        const { session, events } = await open(
          h,
          { FAKE_DEFAULT: "model-2" },
          {
            model: mode === "reset" ? "model-1" : null,
            reference: mode === "resume" ? "thread-1" : undefined,
          },
        );
        if (mode === "reset") {
          await session.startTurn("first", []);
          await ended(events);
          expect(await session.setModel(null, null)).toEqual({ outcome: "switched" });
        }
        await session.startTurn("default", []);
        await ended(events, mode === "reset" ? 2 : 1);
        expect(
          h
            .received()
            .filter((m) => m.method === "turn/start")
            .at(-1)?.params,
        ).toMatchObject({ model: "model-2" });
        expect(events.filter((e) => e.type === "reference")).toHaveLength(1);
      },
    );
    test("the first invocation on resume waits for an outstanding skills refresh", async () => {
      const h = harness();
      const release = join(root, "release");
      const { session, events } = await open(
        h,
        { FAKE_REFRESH: release },
        { reference: "thread-1" },
      );
      await session.startTurn("/example", []);
      await vi.waitFor(
        () => expect(h.received().filter((m) => m.method === "skills/list")).toHaveLength(2),
        wait,
      );
      writeFileSync(release, "");
      await ended(events);
      expect(h.received().find((m) => m.method === "turn/start")?.params).toMatchObject({
        input: [{ text: "$example" }, { type: "skill", path: "/fresh" }],
      });
    });
    test("a thread notification from the listing process fails the listing", async () => {
      const h = harness();
      const adapter = codexAdapter({ locate: () => h.program });
      await expect(
        adapter.listModels({
          env: h.environment({ FAKE_LIST_THREAD: "1" }),
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
    });
  });

  describe("switching and idle calls", () => {
    test("a burst during a failed skill read queues one refresh and never publishes the other folder", async () => {
      const h = harness();
      const { session, events, logs } = await open(h, { FAKE_SKILLS: "yes" });
      await session.startTurn("first", []);
      await vi.waitFor(
        () => expect(events.some((event) => event.type === "commands")).toBe(true),
        wait,
      );
      expect(logs).toContain("Whaleshark could not read the skills of Codex");
      expect(events.filter((event) => event.type === "commands")).toEqual([
        { type: "commands", commands: [{ name: "example", description: null, hint: null }] },
      ]);
      expect(h.received().filter((message) => message.method === "skills/list")).toHaveLength(2);
    });

    test("an unavailable stored choice fails the turn until replaced", async () => {
      const h = harness();
      const { session, events } = await open(h, {}, { model: "gone" });
      await session.startTurn("first", []);
      await vi.waitFor(
        () => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" }),
        wait,
      );
      expect(h.received().map((message) => message.method)).not.toContain("turn/start");
      expect(await session.setModel("model-1", null)).toEqual({ outcome: "switched" });
      await session.startTurn("again", []);
      await vi.waitFor(
        () => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "done" }),
        wait,
      );
    });

    test("setMode switches to full access without asking Codex", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(await session.setMode("full-access")).toEqual({ outcome: "switched" });
      expect(h.received()).toEqual([]);
      expect(events).toEqual([]);
    });

    test("setMode fails once the process has ended", async () => {
      const h = harness();
      const { session, events } = await open(h, { FAKE_APP: "exit" });
      await session.startTurn("hi", []);
      await vi.waitFor(() => expect(events.map((event) => event.type)).toContain("exited"), wait);
      expect(await session.setMode("full-access")).toMatchObject({ outcome: "failed" });
    });

    test("refuses either unavailable value without changing the choice, and fails after close", async () => {
      const h = harness();
      const { session, events } = await open(h);
      await session.startTurn("first", []);
      await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"), wait);
      expect(await session.setModel("wrong", null)).toMatchObject({ outcome: "refused" });
      expect(await session.setModel("model-1", "wrong")).toMatchObject({ outcome: "refused" });
      expect(
        await Promise.all([session.setModel(null, null), session.setMode("full-access")]),
      ).toEqual([{ outcome: "switched" }, { outcome: "switched" }]);
      await session.close();
      expect(await session.setModel(null, null)).toMatchObject({ outcome: "failed" });
    });

    test("an idle steer and answer do nothing and never throw", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(() => session.steer("k", "more", [])).not.toThrow();
      expect(() =>
        session.answer("k", { kind: "approval", choice: "allow" } as unknown as Answer),
      ).not.toThrow();
      expect(h.received()).toEqual([]);
      expect(h.noted("app-server")).toEqual([]);
      expect(events).toEqual([]);
    });

    test("interrupt with no turn does nothing", async () => {
      const h = harness();
      const { session, events } = await open(h);
      expect(() => session.interrupt()).not.toThrow();
      expect(events).toEqual([]);
    });

    test("close can be called twice", async () => {
      const h = harness();
      const { session } = await open(h);
      await session.close();
      await session.close();
    });
  });

  describe("the logs", () => {
    test("a version line with the path is logged, and no message text, command or environment value", async () => {
      const h = harness();
      const { session, events, logs, drops } = await open(h, {
        FAKE_SECRET: "environment-secret-value",
      });
      await session.startTurn("a private prompt", []);
      await vi.waitFor(
        () => expect(events.map((event) => event.type)).toContain("turn-ended"),
        wait,
      );
      const text = logs.join("\n");
      expect(text).toContain("Starting Codex 0.177.1 at");
      expect(text).not.toContain("a private prompt");
      expect(text).not.toContain("environment-secret-value");
      expect(drops).toEqual([]);
    });
  });
});

describe("check", () => {
  const signal = () => new AbortController().signal;

  function adapterFor(h: Harness, clock = new TestClock()) {
    return codexAdapter({ locate: () => h.program, clock });
  }

  test("no program is missing, with the text of the table and no version", async () => {
    const adapter = codexAdapter({ locate: () => undefined });
    const result = await adapter.check({ env: {}, signal: signal() });
    expect(result).toStrictEqual({
      state: "missing",
      version: null,
      message: "Codex is not installed on this connection. Install it, then check again.",
    });
    expect(missingMessage).toBe(result.state === "missing" ? result.message : "");
  });

  test.each([
    ["prints no version", { FAKE_VERSION: "nothing" }],
    ["prints nothing", { FAKE_VERSION: "" }],
    ["exits with an error", { FAKE_VERSION_EXIT: "3" }],
  ])(
    "a program that %s is unknown, with no version, and the sign-in is not asked",
    async (_name, extra) => {
      const h = harness();
      const result = await adapterFor(h).check({ env: h.environment(extra), signal: signal() });
      expect(result).toStrictEqual({
        state: "unknown",
        version: null,
        message:
          "Whaleshark could not read the version of Codex. Check that Codex runs, then check again.",
      });
      expect(unreadableVersionMessage).toContain("version of Codex");
      expect(h.noted("login")).toEqual([]);
    },
  );

  test("a program that cannot be run is unknown", async () => {
    const h = harness();
    const adapter = codexAdapter({ locate: () => ({ command: join(root, "nothing"), args: [] }) });
    expect(await adapter.check({ env: h.environment(), signal: signal() })).toMatchObject({
      state: "unknown",
      version: null,
    });
  });

  test("a version that does not come within 9 seconds is unknown, and its process is ended", async () => {
    const h = harness();
    const clock = new TestClock();
    const result = adapterFor(h, clock).check({
      env: h.environment({ FAKE_HANG: "version" }),
      signal: signal(),
    });
    const pid = await pidOf(h.pidFile);
    clock.advance(checkTimeoutMs - 1);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toStrictEqual({
      state: "unknown",
      version: null,
      message: unreadableVersionMessage,
    });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
    expect(h.noted("login")).toEqual([]);
  });

  test.each([
    ["0.177.0", "0.177.0"],
    ["0.170.0", "0.170.0"],
    ["0.9.99", "0.9.99"],
  ])(
    "an older version %s is outdated, with both versions in the text, and the sign-in is not asked",
    async (printed, named) => {
      const h = harness();
      const result = await adapterFor(h).check({
        env: h.environment({ FAKE_VERSION: `codex-cli ${printed}` }),
        signal: signal(),
      });
      expect(result).toStrictEqual({
        state: "outdated",
        version: named,
        message: `Codex ${named} is older than 0.177.1, the oldest version Whaleshark supports. Update Codex, then check again.`,
      });
      expect(outdatedMessage(named, "0.177.1")).toBe(
        result.state === "ready" ? "" : result.message,
      );
      expect(h.noted("login")).toEqual([]);
    },
  );

  test.each([
    ["equal", "codex-cli 0.177.1", "0.177.1"],
    ["newer", "codex-cli 0.200.4", "0.200.4"],
  ])(
    "a %s version that is signed in is ready, with its version and no message",
    async (_name, printed, version) => {
      const h = harness();
      const result = await adapterFor(h).check({
        env: h.environment({ FAKE_VERSION: printed, FAKE_LOGIN_EXIT: "0" }),
        signal: signal(),
      });
      expect(result).toStrictEqual({ state: "ready", version });
    },
  );

  test("the sign-in is asked with `login status`, without a shell, in the home folder, with the environment", async () => {
    const h = harness();
    await adapterFor(h).check({ env: h.environment(), signal: signal() });
    expect(h.noted("login")).toEqual([
      { args: ["login", "status"], cwd: home, home, outputs: ["/dev/null", "/dev/null"] },
    ]);
  });

  test.each(["1", "2", "127", "255"])(
    "a login status that exits with %s is signed out",
    async (code) => {
      const h = harness();
      const result = await adapterFor(h).check({
        env: h.environment({ FAKE_LOGIN_EXIT: code }),
        signal: signal(),
      });
      expect(result).toStrictEqual({
        state: "signed-out",
        version: "0.177.1",
        message:
          "You are not signed in to Codex. Sign in to Codex in a terminal, then check again.",
      });
      expect(signedOutMessage).toContain("not signed in");
    },
  );

  test("only the exit code counts: what the command prints decides nothing, and appears nowhere", async () => {
    const secret = "someone-private@example.com";
    for (const [code, state] of [
      ["0", "ready"],
      ["1", "signed-out"],
    ] as const) {
      const h = harness();
      const shown: string[] = [];
      const spies = [process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
          shown.push(String(chunk));
          return true;
        }),
      );
      const output = `Not logged in. Logged in as ${secret}`;
      let result;
      try {
        result = await adapterFor(h).check({
          env: h.environment({ FAKE_LOGIN_EXIT: code, FAKE_LOGIN_OUTPUT: output }),
          signal: signal(),
        });
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(result.state).toBe(state);
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(shown.join("")).not.toContain(secret);
    }
  });

  test("a login status that does not finish within the limit is unknown, and its process is ended", async () => {
    const h = harness();
    const clock = new TestClock();
    const result = adapterFor(h, clock).check({
      env: h.environment({ FAKE_HANG: "login" }),
      signal: signal(),
    });
    const pid = await pidOf(h.pidFile);
    clock.advance(checkTimeoutMs - 1);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toStrictEqual({
      state: "unknown",
      version: "0.177.1",
      message:
        "Whaleshark could not tell whether you are signed in to Codex. Check that `codex login status` runs, then check again.",
    });
    expect(unreadableStatusMessage).toContain("`codex login status`");
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
  });

  test("the version and the login status share one limit, which is under the server's own for a check", async () => {
    expect(checkTimeoutMs).toBeLessThan(checkMs);
    const h = harness();
    const clock = new TestClock();
    const release = join(root, "release");
    const result = adapterFor(h, clock).check({
      env: h.environment({ FAKE_HANG: "login", FAKE_VERSION_WAIT: release }),
      signal: signal(),
    });
    await vi.waitFor(() => expect(h.noted("version")).toHaveLength(1), wait);
    clock.advance(checkTimeoutMs - 1000);
    writeFileSync(release, "");
    const pid = await pidOf(h.pidFile);
    clock.advance(999);
    expect(alive(pid)).toBe(true);
    clock.advance(1);
    expect(await result).toMatchObject({ version: "0.177.1", message: unreadableStatusMessage });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
  });

  test("a login status that is still running when the server aborts the check is unknown", async () => {
    const h = harness();
    const abort = new AbortController();
    const result = adapterFor(h).check({
      env: h.environment({ FAKE_HANG: "login" }),
      signal: abort.signal,
    });
    const pid = await pidOf(h.pidFile);
    abort.abort();
    expect(await result).toMatchObject({ state: "unknown", version: "0.177.1" });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), wait);
  });

  test("a login status that is ended by a signal is unknown", async () => {
    const h = harness();
    const result = await adapterFor(h).check({
      env: h.environment({ FAKE_LOGIN_SIGNAL: "1" }),
      signal: signal(),
    });
    expect(result).toMatchObject({ state: "unknown", version: "0.177.1" });
  });

  test("a login status that cannot be run is unknown", async () => {
    const h = harness();
    const script = join(root, "vanishing");
    writeFileSync(script, '#!/bin/sh\nrm -f "$0"\necho "codex-cli 0.177.1"\n');
    chmodSync(script, 0o755);
    const adapter = codexAdapter({ locate: () => ({ command: script, args: [] }) });
    expect(await adapter.check({ env: h.environment(), signal: signal() })).toStrictEqual({
      state: "unknown",
      version: "0.177.1",
      message: unreadableStatusMessage,
    });
  });

  test("looks for the program again at each check", async () => {
    const h = harness();
    let found: CodexProgram | undefined;
    const adapter = codexAdapter({ locate: () => found });
    expect((await adapter.check({ env: h.environment(), signal: signal() })).state).toBe("missing");
    found = h.program;
    expect((await adapter.check({ env: h.environment(), signal: signal() })).state).toBe("ready");
  });

  test("starts no app server", async () => {
    const h = harness();
    await adapterFor(h).check({ env: h.environment(), signal: signal() });
    expect(h.noted("app-server")).toEqual([]);
  });

  test("the minimum version is the one of the issue", () => {
    expect(minimumVersions.codex).toEqual([0, 177, 1]);
  });
});
