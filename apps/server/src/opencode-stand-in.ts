import type { IncomingMessage, ServerResponse } from "node:http";
import type { Rule } from "./opencode-permissions.ts";
import type { OpenCodeScripts } from "./opencode-stand-in-scripts.ts";

const [version, scenario, ...args] = process.argv.slice(2);
if (
  process.env.WHALESHARK_NO_FAST_PATH !== "1" &&
  args.length === 1 &&
  args[0] === "--version" &&
  version !== "hang"
) {
  process.stdout.write(`opencode v${version}\n`, () => process.exit(0));
  await new Promise(() => {});
}

const [
  { spawn },
  { randomUUID },
  { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync },
  { createServer },
  { homedir },
  { join },
  { setTimeout },
  { fileURLToPath },
] = await Promise.all([
  import("node:child_process"),
  import("node:crypto"),
  import("node:fs"),
  import("node:http"),
  import("node:os"),
  import("node:path"),
  import("node:timers/promises"),
  import("node:url"),
]);
if (args[0] === "--version") {
  if (version === "hang") {
    writeFileSync(join(homedir(), "version-pid"), String(process.pid));
    setInterval(() => {}, 60_000);
  } else process.stdout.write(`opencode v${version}\n`, () => process.exit(0));
} else if (args[0] === "api") {
  const folder = process.cwd();
  const home = homedir();
  const empty = readdirSync(folder).length === 0;
  if (
    JSON.stringify(args) !== JSON.stringify(["api", "--standalone", "experimental.usage.limits"]) ||
    !empty ||
    (statSync(folder).mode & 0o777) !== 0o700 ||
    process.env.OPENCODE_CONFIG_DIR !== folder ||
    process.env.OPENCODE_CONFIG !== undefined ||
    process.env.OPENCODE_PTY_HANDOFF !== undefined ||
    process.env.OPENCODE_CONFIG_PROJECT_DISABLE !== "1" ||
    process.env.OPENCODE_DISABLE_CLAUDE_CODE !== "1" ||
    process.env.OPENCODE_CONFIG_CONTENT !==
      JSON.stringify({
        plugins: [],
        policies: [
          { action: "mcp.use", resource: "*", effect: "deny" },
          { action: "plugin.use", resource: "*", effect: "deny" },
        ],
      })
  )
    process.exit(1);
  const hold = scenario === "hold" || existsSync(join(home, "limits-hold"));
  let descendant: number | undefined;
  if (hold || scenario === "orphan") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], {
      stdio: "ignore",
    });
    descendant = child.pid;
    child.unref();
  }
  writeFileSync(
    join(home, "limit-reads"),
    JSON.stringify({ folder, pid: process.pid, descendant }) + "\n",
    {
      flag: "a",
    },
  );
  if (hold) {
    setInterval(() => {}, 60000);
  } else {
    const reply = readFileSync(join(home, "limits-reply"), "utf8");
    if (scenario === "binary-stderr") process.stderr.write(Buffer.of(255));
    if (scenario === "stderr" || scenario === "exact")
      process.stderr.write("x".repeat(65536 + Number(scenario === "stderr")));
    if (scenario === "stdout" || scenario === "exact")
      process.stdout.write(reply.padEnd(262144 + Number(scenario === "stdout")));
    else if (scenario === "bad") process.stdout.write("private");
    else process.stdout.write(reply);
    if (scenario === "fail") {
      process.stderr.write("private");
      process.exitCode = 1;
    }
  }
} else if (
  args[0] === "serve" &&
  args[1] === "--hostname" &&
  args[2] === "127.0.0.1" &&
  args[3] === "--port"
) {
  if (scenario === "foreground" || scenario === "starting") {
    process.on("SIGTERM", () => {});
  } else process.stdin.resume().on("end", () => process.exit(0));
  if (scenario === "starting") {
    writeFileSync(join(homedir(), "starting-pid"), String(process.pid));
    setInterval(() => {}, 60_000);
  } else if (scenario === "never") process.stderr.write("Waiting to listen\n");
  else if (scenario === "taken") process.stderr.write("EADDRINUSE\n", () => process.exit(1));
  else await serve();
} else process.exit(1);

interface Session {
  id: string;
  title?: string;
  agent: string;
  location: { directory: string };
  permissions: Rule[];
  model?: { providerID: string; id: string; variant: string };
  inbox?: { id: string; sessionID: string; type: string }[];
}

async function serve() {
  const [{ readBody, bodyMs }, { OpenCodeScripts }] = await Promise.all([
    import("./tools/endpoint.ts"),
    import("./opencode-stand-in-scripts.ts"),
  ]);
  const password = process.env.OPENCODE_PASSWORD;
  if (!password) process.exit(1);
  const expected = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  const store = join(homedir(), ".opencode-stand-in");
  let session: Session | undefined;
  let resumed = false;
  let missing: { id: string; delivered: boolean } | undefined;
  let events: ServerResponse | undefined;
  let scripts: OpenCodeScripts | undefined;
  let origin = "";
  let tools: import("./fake-tool-scripts.ts").FakeTools | undefined;

  const models = [
    {
      id: "example",
      name: "Example",
      providerID: "test",
      type: "chat",
      variants: [{ id: "high" }, { id: "low" }, { id: "refused" }],
      capabilities: { input: ["text", "image"] },
    },
    {
      id: "plain",
      name: "Plain",
      providerID: "test",
      type: "chat",
      variants: [],
      capabilities: { input: ["text"] },
    },
  ];
  if (existsSync(join(process.cwd(), "opencode.json"))) models.push({ ...models[0]!, id: "local" });
  const account = { ...models[0]!, id: "own", name: "Own", providerID: "account" };
  let listed = scenario === "models-steps" || scenario === "models-late" ? [] : models;
  let loading = false;
  async function load() {
    if (loading) return;
    loading = true;
    if (!listed.length) {
      await setTimeout(100);
      listed = models;
      if (scenario === "models-late") events?.write('data: {"type":"plugin.updated"}\n\n');
      await setTimeout(100);
      listed = [account, ...models];
      events?.write('data: {"type":"model.updated"}\n\n');
    }
    if (scenario !== "models-late") events?.write('data: {"type":"plugin.updated"}\n\n');
  }
  let commands = [{ name: "review", description: "Review changes" }];
  let finishSteer: (() => void) | undefined;
  let usage = 0;
  const server = createServer((req, res) => void handle(req, res));
  async function handle(req: IncomingMessage, res: ServerResponse) {
    function json(value: unknown, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    }
    if (scenario !== "unprotected" && req.headers.authorization !== expected) return json({}, 401);
    const { pathname, searchParams } = new URL(req.url ?? "", origin);
    if (req.method === "GET" && pathname === "/api/info") {
      return json(
        scenario === "bad-info" ? { version: 0 } : { version, pid: process.pid, urls: [origin] },
      );
    }
    if (req.method === "GET" && pathname === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      events = res;
      if (scripts) {
        scripts.stream = res;
        if (scripts.script === "loop") res.end();
        if (scripts.script === "drop-stream") await scripts.rename("Replayed title");
      }
      return;
    }

    if (pathname === "/api/model" || pathname === "/api/model/default") {
      void load();
      if (process.env.OPENCODE_CONFIG_CONTENT && pathname === "/api/model") {
        writeFileSync(
          join(homedir(), "listing"),
          JSON.stringify({
            pid: process.pid,
            folder: process.cwd(),
            config: process.env.OPENCODE_CONFIG_CONTENT,
          }) + "\n",
          { flag: "a" },
        );
        if (scenario === "models-hang") return;
        if (scenario === "models-fail") return json({}, 503);
      }
      return json({ data: pathname.endsWith("default") ? (listed[0] ?? null) : listed });
    }
    if (pathname === "/api/integration") {
      if (scenario === "providers-fail") return json({}, 503);
      return json({
        data: [
          { id: "acme", name: "Acme Cloud", methods: [{ type: "key" }, { type: "env" }] },
          { id: "both", name: "Both", methods: [{ type: "key" }, { type: "oauth", id: "web" }] },
          { id: "local", name: "Local", methods: [{ type: "external", id: "local" }] },
          { id: "variable", name: "Variable", methods: [{ type: "env" }] },
          { id: "not valid", name: "Not valid", methods: [{ type: "key" }] },
        ],
      });
    }
    if (pathname === "/api/provider") return json({ data: [{ id: "test", name: "Test Cloud" }] });
    if (pathname === "/api/command") return json({ data: commands });
    if (req.method === "GET" && pathname === "/api/session") {
      const data = existsSync(store)
        ? readdirSync(store)
            .filter((name) => /^ses_\w+$/.test(name))
            .map((name) => JSON.parse(readFileSync(join(store, name), "utf8")) as Session)
        : [];
      return json({ data, cursor: {} });
    }
    if (pathname === `/api/experimental/session/${session?.id}/context/usage`)
      return json({
        data: {
          sessionID: session?.id,
          throughSeq: ++usage,
          window: { measured: 321, limit: 4096 },
        },
      });
    if (req.method === "GET" && pathname === "/api/mcp") {
      if (scenario === "mcp-unreadable") return json({ data: null });
      if (scenario === "mcp-unsupported") return json({}, 404);
      const data = [];
      if (tools && !(scripts && scenario === "mcp-missing"))
        data.push({ name: "whaleshark", status: { status: "connected" } });
      if (scenario === "mcp-clash" || (scripts && scenario === "mcp-late-clash"))
        data.push({ name: "whaleshark.extra", status: { status: "disabled" } });
      return json({ location: { directory: process.cwd() }, data });
    }
    if (req.method === "GET" && pathname === "/api/config") {
      const config = [];
      for (const file of [
        join(homedir(), ".config", "opencode", "opencode.json"),
        join(process.cwd(), "opencode.json"),
      ]) {
        if (existsSync(file))
          config.push({ type: "document", info: JSON.parse(readFileSync(file, "utf8")) });
      }
      return json(config);
    }
    const read = await readBody(req, scenario === "small-body" ? 1 : 16 * 1024 * 1024, bodyMs);
    if (read.kind === "too-large") return json({}, 413);
    if (read.kind !== "read") return json({}, 400);
    const body = JSON.parse(read.bytes.toString("utf8") || "{}") as Pick<
      Session,
      "agent" | "location" | "permissions" | "title"
    > & {
      id: string;
      text: string;
      decision: string;
      answer: unknown;
      name: string;
      model: NonNullable<Session["model"]>;
      directory: string;
      delivery: string;
      resume: boolean;
      files?: { uri: string; name: string }[];
    };
    if (req.method === "PUT" && pathname === "/api/experimental/mcp/whaleshark") {
      const { config } = body as unknown as {
        config: {
          type: string;
          url: string;
          oauth: boolean;
          protocol: string;
          headers: Record<string, string>;
        };
      };
      const token = /^Bearer ([\w-]{43})$/.exec(config.headers.Authorization)?.[1];
      if (
        tools ||
        !token ||
        token === password ||
        config.type !== "remote" ||
        config.oauth !== false ||
        config.protocol !== "legacy" ||
        !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(config.url) ||
        Object.keys(config.headers).length !== 1
      )
        return json({}, 400);
      const { FakeTools } = await import("./fake-tool-scripts.ts");
      tools = await FakeTools.received({ url: config.url, token });
      if (scenario === "mcp-refused") return json({ message: token }, 403);
      if (scenario === "mcp-lost") return res.destroy();
      if (scenario === "mcp-hang") return;
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && pathname === "/api/session") {
      if (scenario === "refuse") return json({}, 400);
      mkdirSync(store, { recursive: true });
      session = {
        id: `ses_${randomUUID()}`,
        agent: scenario === "plan" ? "plan" : "build",
        location: body.location,
        title: body.title,
        permissions: body.permissions,
      };
      writeFileSync(join(store, session.id), JSON.stringify(session));
      return json({ data: session });
    }
    const match = /^\/api\/session\/(ses_[\w-]+)(.*)$/.exec(pathname);
    if (!match) return json({}, 404);
    const [, id, route] = match;
    if (req.method === "GET" && route === "") {
      if (!existsSync(join(store, id))) return json({ message: "Unknown session" }, 404);
      session = JSON.parse(readFileSync(join(store, id), "utf8")) as Session;
      resumed = !scripts;
      return json({
        data: {
          ...session,
          time: { created: 1, updated: 1, busy: scripts?.script ? Date.now() : undefined },
        },
      });
    }
    if (req.method === "POST" && route === "/fork") {
      const source = JSON.parse(readFileSync(join(store, id), "utf8")) as Session;
      session = { ...source, id: `ses_${randomUUID()}` };
      writeFileSync(join(store, session.id), JSON.stringify(session));
      return json({ data: session });
    }
    if (!session || session.id !== id) return json({}, 404);
    if (req.method === "POST" && route === "/move" && body.directory === process.cwd()) {
      session.location.directory = body.directory;
      writeFileSync(join(store, id), JSON.stringify(session));
      res.writeHead(204).end();
      return;
    }
    if (req.method === "PATCH" && route === "") {
      if (scripts?.script === "refuse-mode") return json({}, 400);
      if (scripts?.script === "fail-mode") return json({}, 503);
      session.permissions = body.permissions;
      writeFileSync(join(store, id), JSON.stringify(session));
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && route === "/agent" && body.agent === "build") {
      session.agent = body.agent;
      writeFileSync(join(store, id), JSON.stringify(session));
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && route === "/model") {
      if (
        body.model.variant === "refused" ||
        (scenario === "refuse-default" && body.model.id === "example")
      )
        return json({}, 400);
      session.model = body.model;
      if (scenario === "partial") session.model.variant = "wrong";
      writeFileSync(join(store, id), JSON.stringify(session));
      return res.writeHead(204).end();
    }
    if (route === "/inbox") return json({ data: session.inbox ?? [] });
    if (req.method === "DELETE" && route.startsWith("/inbox/")) {
      session.inbox = session.inbox?.filter((entry) => entry.id !== route.slice(7));
      writeFileSync(join(store, id), JSON.stringify(session));
      return res.writeHead(204).end();
    }
    if (missing && route === "/message/" + missing.id)
      return missing.delivered
        ? json({ data: { id: missing.id, type: "user", sessionID: id } })
        : json({}, 503);
    if (route.startsWith("/message/")) return json({}, 404);
    if (req.method === "POST" && route === "/compact" && events) {
      scripts ??= new OpenCodeScripts(id, () => session?.permissions ?? []);
      scripts.stream = events;
      json({ data: { id: body.id, sessionID: id, type: "compaction", delivery: "steer" } });
      return scripts.compact(body.id);
    }
    if (req.method === "POST" && (route === "/prompt" || route === "/command")) {
      if (route === "/command") {
        if (!commands.some((c) => c.name === body.name) || body.id) return json({}, 400);
        body.id = "msg_" + randomUUID();
      }
      if (
        !events ||
        session.agent === "plan" ||
        typeof body.text !== "string" ||
        !body.id?.startsWith("msg_")
      )
        return json({ message: "Unexpected prompt" }, 400);
      const script = body.text.split(" ")[0];
      if (script === "silent") {
        process.stderr.write("Waiting to reply\n");
        return;
      }
      if (script === "secret") {
        process.stderr.write(`echo ${password} and ${password}\n`);
        return json({ message: `Rejected ${password} and ${password}` }, 400);
      }
      if (script === "denied") return json({}, 401);
      const item = {
        id: body.id,
        sessionID: id,
        type: "user",
        payload: { text: body.text },
        delivery: "steer",
        time: { created: 1 },
      };
      if (body.resume === false && scripts) {
        if (body.delivery !== "steer") return json({}, 400);
        if (body.text === "lost-taken" || body.text === "lost-unknown") {
          missing = { id: body.id, delivered: body.text === "lost-taken" };
          return res.destroy();
        }
        if (body.text === "refuse-steer") return json({}, 400);
        if (scripts.script === "steer-keep" || body.text === "pending") {
          (session.inbox ??= []).push(item);
          writeFileSync(join(store, id), JSON.stringify(session));
          if (body.text === "pending")
            await new Promise<void>((resolve) => {
              finishSteer = resolve;
            });
        } else await scripts.steer(body.id, body.text, body.files);
        return json({ data: item });
      }
      if (session.inbox?.length) return json({ message: "An uncleared steer ran." }, 400);
      if (route === "/command") res.writeHead(204).end();
      else json({ data: item });
      scripts ??= new OpenCodeScripts(id, () => session?.permissions ?? []);
      scripts.stream = events;
      const trustFile = join(store, "trusted-folder");
      const trusted = existsSync(trustFile)
        ? readFileSync(trustFile, "utf8") === process.cwd()
        : undefined;
      if (script === "commands") commands = [{ name: "check", description: "Check changes" }];
      scripts.tools = tools;
      if (scenario === "mcp-shutdown" && tools) {
        events?.write('data: {"type":"location.shutdown","data":{}}\n\n');
        tools = undefined;
      }
      await scripts.play(
        item,
        {
          ...session,
          command: route === "/command" ? body.name : undefined,
          files: body.files?.map((file) => ({
            name: file.name,
            value: file.uri.startsWith("file:")
              ? readFileSync(fileURLToPath(file.uri), "utf8")
              : file.uri,
          })),
          trusted,
          folder: process.cwd(),
          args,
          names: Object.keys(process.env).sort(),
        },
        resumed,
      );
      return;
    }
    if (req.method === "GET" && route === "/message" && !scripts && session.id === "ses_old") {
      if (searchParams.get("cursor") === "older")
        return json({
          data: [{ id: "msg_first", type: "user", text: "First message" }],
          cursor: {},
        });
      if (Number(searchParams.get("limit")) > 10)
        return json({ data: [{ output: "x".repeat(16 * 1024 * 1024) }] });
      return json({
        data: [
          {
            id: "msg_old",
            type: "assistant",
            time: { created: 1, completed: 2 },
            model: { id: "example", providerID: "test" },
            content: [{ type: "text", text: "Earlier reply 1" }],
          },
          { id: "msg_compact", type: "compaction", status: "completed", reason: "auto" },
          { id: "msg_user", type: "user", text: session.title },
        ],
        cursor: { next: "older" },
      });
    }
    if (!scripts) return json({}, 400);
    if (req.method === "GET" && (route === "/form" || route === "/permission"))
      return json({ data: scripts.pending(route) });
    if (req.method === "GET" && route === "/message") {
      const page = await scripts.page(searchParams);
      return page ? json(page) : json({ message: "Unexpected pagination" }, 400);
    }
    if (req.method === "POST" && route === "/interrupt" && searchParams.get("resume") === "false") {
      finishSteer?.();
      json({ interrupted: true });
      await scripts.interrupt();
      return;
    }
    const response = /^\/(permission|form)\/([\w-]+)(\/reply)?$/.exec(route);
    if (
      response &&
      (response[3] ? req.method === "POST" : req.method === "DELETE" && response[1] === "form")
    ) {
      if (response[1] === "permission" && !["once", "reject"].includes(body.decision))
        return json({}, 400);
      const reply = body.decision ?? body.answer ?? null;
      writeFileSync(
        join(store, id + ".replies"),
        JSON.stringify({ id: response[2], reply }) + "\n",
        { flag: "a" },
      );
      res.writeHead(204).end();
      await scripts.answer(response[2], reply);
      return;
    }
    json({ message: "Unexpected route" }, 400);
  }
  server.listen(Number(args[4]), "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") process.exit(1);
    origin = `http://127.0.0.1:${address.port}`;
    if (scenario === "long")
      process.stdout.write(`server listening on http://0.0.0.0:${"é".repeat(2100)}\n`);
    process.stdout.write(
      `server listening on ${scenario === "nonloopback" ? origin.replace("127.0.0.1", "0.0.0.0") : origin}\n`,
    );
  });
}
