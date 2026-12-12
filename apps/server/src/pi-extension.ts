import { closeSync, fstatSync, readSync, writeSync } from "node:fs";

interface Pi {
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
  if (input.match(/"\s*:/gu)?.length !== 2) return;
  const grant: unknown = JSON.parse(input);
  if (!grant || typeof grant !== "object" || !("url" in grant) || !("token" in grant)) return;
  const { url, token } = grant;
  if (typeof url !== "string" || typeof token !== "string" || !/^[\w-]{43}$/u.test(token)) return;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/u.exec(url);
  if (!match || Number(match[1]) > 65535) return;
  return { url, token };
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
      pi.registerMcpServer("whaleshark", {
        url: grant.url,
        headers: { Authorization: "Bearer " + grant.token },
        exposure: "direct",
        timeout: 86400,
      });
      reply = "1";
    }
  } catch {
    reply = "0";
  }
  try {
    writeSync(3, reply);
  } catch {
    return;
  } finally {
    closeSync(3);
  }
}
