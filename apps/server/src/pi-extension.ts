import { closeSync, fstatSync, readSync, writeSync } from "node:fs";

interface Pi {
  getActiveTools(): string[];
  on(
    event: "tool_call",
    handler: (call: { toolName: string }) => { block: true; reason: string } | undefined,
  ): void;
  registerMcpServer(
    name: string,
    config: {
      url: string;
      headers: { Authorization: string };
      exposure: "direct";
      timeout: number;
    },
  ): void;
}

function readGrant() {
  const bytes = Buffer.alloc(4097);
  let size = 0;
  while (size < bytes.length) {
    const count = readSync(3, bytes, size, bytes.length - size, null);
    if (!count) break;
    size += count;
  }
  if (size === bytes.length) return;
  const input = bytes.toString("utf8", 0, size);

  const grant: unknown = JSON.parse(input);
  if (!grant || typeof grant !== "object" || !("url" in grant) || !("token" in grant)) return;
  const { url, token } = grant;
  if (typeof url !== "string" || typeof token !== "string" || !/^[\w-]{43}$/u.test(token)) return;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/u.exec(url);
  if (!match || Number(match[1]) > 65535) return;
  const servers: [string, string][] = [];
  const seen = new Set(["whaleshark"]);
  if ("servers" in grant) {
    if (!Array.isArray(grant.servers) || grant.servers.length > 50) return;
    for (const pair of grant.servers) {
      if (!Array.isArray(pair) || pair.length !== 2) return;
      const name: unknown = pair[0];
      const id: unknown = pair[1];
      if (
        typeof name !== "string" ||
        typeof id !== "string" ||
        !/^[a-z][a-z0-9_-]{0,31}$/.test(name) ||
        seen.has(name) ||
        !/^[a-f0-9-]{36}$/.test(id)
      )
        return;
      seen.add(name);
      servers.push([name, id]);
    }
  }
  let only: string[] | undefined;
  if ("only" in grant) {
    if (!Array.isArray(grant.only) || grant.only.length > 50) return;
    const names: unknown[] = grant.only;
    if (!names.every((name) => typeof name === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(name)))
      return;
    only = names as string[];
  }
  const read = { url, token, ...(servers.length && { servers }), ...(only && { only }) };
  if (input.trim() !== JSON.stringify(read)) return;
  return { url, token, servers, only };
}

function answer(reply: string) {
  try {
    writeSync(3, reply);
  } catch {
    return;
  } finally {
    closeSync(3);
  }
}

const connectTimeoutMs = 20_000;
const connectPollMs = 20;

export function holdTo(
  pi: Pick<Pi, "on" | "getActiveTools">,
  only: readonly string[],
  answer: (reply: string) => void,
) {
  const allowed = new Set(only.map((name) => "mcp__whaleshark__" + name));
  pi.on("tool_call", ({ toolName }) =>
    allowed.has(toolName)
      ? undefined
      : { block: true, reason: "Only reading is possible here, with the tools of whaleshark." },
  );
  const deadline = Date.now() + connectTimeoutMs;
  const look = () => {
    let active: string[];
    try {
      active = pi.getActiveTools();
    } catch {
      if (!allowed.size) return answer("0");
      active = [];
    }
    if (active.some((name) => !allowed.has(name))) return answer("0");
    if (active.length === allowed.size) return answer("1");
    if (Date.now() >= deadline) return answer("0");
    setTimeout(look, connectPollMs);
  };
  setTimeout(look, 0);
}

let loaded = false;

export default function register(pi: Pi) {
  if (loaded) return;
  loaded = true;
  try {
    if (!fstatSync(3).isSocket()) return;
  } catch {
    return;
  }
  let reply = "0";
  try {
    const grant = readGrant();
    if (grant) {
      if (grant.only?.length === 0) return holdTo(pi, grant.only, answer);
      pi.registerMcpServer("whaleshark", {
        url: grant.url,
        headers: { Authorization: "Bearer " + grant.token },
        exposure: "direct",
        timeout: 86400,
      });
      if (grant.only) return holdTo(pi, grant.only, answer);
      reply = "1";
      for (const [name, id] of grant.servers) {
        try {
          pi.registerMcpServer(name, {
            url: grant.url + "/s/" + id,
            headers: { Authorization: "Bearer " + grant.token },
            exposure: "direct",
            timeout: 300,
          });
          reply += "1";
        } catch {
          reply += "0";
        }
      }
    }
  } catch {
    reply = "0";
  }
  answer(reply);
}
