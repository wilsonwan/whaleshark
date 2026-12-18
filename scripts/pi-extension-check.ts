import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Duplex } from "node:stream";

export async function probeExtension(
  path: string,
  folder: string,
  input: string,
  refuse = false,
  node = process.execPath,
) {
  const probe = fileURLToPath(new URL("./pi-extension-probe.ts", import.meta.url));
  const child = spawn(node, ["--disable-sigusr1", probe, path, ...(refuse ? ["--refuse"] : [])], {
    cwd: folder,
    env: { HOME: folder },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
    timeout: 10000,
  });
  const pipe = child.stdio[3] as Duplex;
  let reply = "";
  let digest = "";
  pipe.on("error", () => {});
  pipe.on("data", (bytes: Buffer) => {
    reply = (reply + bytes.toString()).slice(0, 2);
  });
  child.stdout!.on("data", (bytes: Buffer) => {
    digest = (digest + bytes.toString()).slice(0, 66);
  });
  let diagnostic = false;
  child.stderr!.on("data", () => {
    diagnostic = true;
  });
  pipe.end(input);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 && !diagnostic ? resolve() : reject(new Error("Pi extension probe failed")),
    );
  });
  return { reply, digest: digest.trim() };
}

export async function checkPiExtension(path: string, folder: string, node = process.execPath) {
  const stat = lstatSync(path);
  if (!stat.isFile() || (stat.mode & 0o777) !== 0o644 || stat.size > 65536)
    throw new Error("Expected a small Pi extension with mode 0644");
  const url = "http://127.0.0.1:65535/mcp";
  const token = randomBytes(32).toString("base64url");
  const module = readFileSync(path, "utf8");
  if (module.includes(token) || module.includes(url)) throw new Error("Unexpected Pi session data");
  const { reply, digest } = await probeExtension(
    path,
    folder,
    JSON.stringify({ url, token }).padEnd(4096),
    false,
    node,
  );
  const expected = [
    [
      "whaleshark",
      { url, headers: { Authorization: "Bearer " + token }, exposure: "direct", timeout: 86400 },
    ],
  ];
  if (
    reply !== "1" ||
    digest !== createHash("sha256").update(JSON.stringify(expected)).digest("hex")
  )
    throw new Error("Pi did not receive the expected MCP server");
}
