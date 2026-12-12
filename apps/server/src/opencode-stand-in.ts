import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Rule } from "./opencode-permissions.ts";
import { OpenCodeScripts } from "./opencode-stand-in-scripts.ts";

const [version, scenario, ...args] = process.argv.slice(2);
if (args[0] === "--version") {
  if (version === "hang") {
    writeFileSync(join(homedir(), "version-pid"), String(process.pid));
    setInterval(() => {}, 60_000);
  } else process.stdout.write(`opencode v${version}\n`, () => process.exit(0));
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
  agent: string;
  location: { directory: string };
  permissions: Rule[];
}

async function serve() {
  const { readBody, bodyMs } = await import("./tools/endpoint.ts");
  const password = process.env.OPENCODE_PASSWORD;
  if (!password) process.exit(1);
  const expected = "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
  const store = join(homedir(), ".opencode-stand-in");
  let session: Session | undefined;
  let resumed = false;
  let events: ServerResponse | undefined;
  let scripts: OpenCodeScripts | undefined;
  let origin = "";
  let finishSwitch: (() => void) | undefined;

  const server = createServer(async (req, res) => {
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
      }
      return;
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
      "agent" | "location" | "permissions"
    > & { id: string; text: string; decision: string; answer: unknown };
    if (req.method === "POST" && pathname === "/api/session") {
      if (scenario === "refuse") return json({}, 400);
      mkdirSync(store, { recursive: true });
      session = {
        id: `ses_${randomUUID()}`,
        agent: scenario === "plan" ? "plan" : "build",
        location: body.location,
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
      resumed = true;
      return json({ data: session });
    }
    if (!session || session.id !== id) return json({}, 404);
    if (req.method === "PATCH" && route === "") {
      if (scripts?.script === "refuse-mode") return json({}, 400);
      if (scripts?.script === "fail-mode") return json({}, 503);
      if (scripts?.script === "late-mode") {
        process.stderr.write("Waiting to switch mode\n");
        await new Promise<void>((resolve) => {
          finishSwitch = resolve;
        });
      }
      session.permissions = body.permissions;
      writeFileSync(join(store, id), JSON.stringify(session));
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && route === "/agent" && body.agent === "build") {
      session.agent = body.agent;
      res.writeHead(204).end();
      return;
    }
    if (req.method === "POST" && route === "/prompt") {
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
      if (script === "malformed")
        res.writeHead(200, { "content-type": "application/json" }).end("{");
      else if (script === "shape") json({ data: { id: 5 } });
      else json({ data: item });
      scripts ??= new OpenCodeScripts(id, () => session?.permissions ?? []);
      scripts.stream = events;
      const trustFile = join(store, "trusted-folder");
      const trusted = existsSync(trustFile)
        ? readFileSync(trustFile, "utf8") === process.cwd()
        : undefined;
      await scripts.play(
        item,
        {
          ...session,
          trusted,
          folder: process.cwd(),
          args,
          names: Object.keys(process.env).sort(),
        },
        resumed,
      );
      return;
    }
    if (!scripts) return json({}, 400);
    if (req.method === "GET" && (route === "/form" || route === "/permission"))
      return json({ data: scripts.pending(route) });
    if (req.method === "GET" && route === "/message") {
      const page = await scripts.page(searchParams);
      return page ? json(page) : json({ message: "Unexpected pagination" }, 400);
    }
    if (req.method === "POST" && route === "/interrupt" && searchParams.get("resume") === "false") {
      finishSwitch?.();
      json({ interrupted: true });
      await scripts.interrupt();
      return;
    }
    const response = /^\/(permission|form)\/([\w-]+)(\/reply)?$/.exec(route);
    if (
      response &&
      (response[3] ? req.method === "POST" : req.method === "DELETE" && response[1] === "form")
    ) {
      if (scripts.script === "ask-fail") return json({}, 503);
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
  });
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
