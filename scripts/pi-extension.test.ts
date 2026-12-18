import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { piExtension } from "../apps/server/src/pi-grant.ts";
import { checkPiExtension, probeExtension } from "./pi-extension-check.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pi-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("the extension installs just the supplied server once, closes the pipe and writes no files", async () => {
  await checkPiExtension(piExtension, home);
  expect(readdirSync(home)).toEqual([]);
});

test("invalid or refused grants send one failure byte without registering a server", async () => {
  const url = "http://127.0.0.1:1/mcp";
  const token = randomBytes(32).toString("base64url");
  const grant = JSON.stringify({ url, token });
  const rejected = { reply: "0", digest: createHash("sha256").update("[]").digest("hex") };
  const inputs = [
    "",
    "{",
    "null",
    grant + "{}",
    `{"url":"other",${grant.slice(1)}`,
    grant.padEnd(4097),
    JSON.stringify({ url, token, other: true }),
    ...[token.slice(1), token.slice(1) + "=", 1].map((token) => JSON.stringify({ url, token })),
    ...[
      "https://127.0.0.1:1/mcp",
      "http://localhost:1/mcp",
      url + "/",
      url.replace("/mcp", "/other"),
      ...["0", "65536", "100000"].map((port) => "http://127.0.0.1:" + port + "/mcp"),
    ].map((url) => JSON.stringify({ url, token })),
  ];
  const [accepted, refused, ...invalid] = await Promise.all([
    probeExtension(piExtension, home, grant),
    probeExtension(piExtension, home, grant, true),
    ...inputs.map((input) => probeExtension(piExtension, home, input)),
  ]);
  expect(accepted.reply).toBe("1");
  expect(refused).toEqual(rejected);
  expect(invalid).toEqual(inputs.map(() => rejected));
}, 20000);
