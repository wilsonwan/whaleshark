import { appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function frame(message: object) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

export async function playQuota(args: string[]) {
  const folder = process.cwd();
  if (
    args.join(" ") !== "--headless --stdio" ||
    process.env.CI !== "true" ||
    readdirSync(folder).length ||
    statSync(folder).mode & 0o077
  )
    process.exit(2);
  const script = JSON.parse(readFileSync(join(homedir(), "quota"), "utf8")) as {
    result: unknown;
    mode?: string;
    stdout?: number;
    stderr?: number;
  };
  const requests = [
    'Content-Length: 102\r\n\r\n{"jsonrpc":"2.0","id":1,"method":"connect","params":{"supportedTaskKinds":["agent","client","shell"]}}',
    'Content-Length: 64\r\n\r\n{"jsonrpc":"2.0","id":2,"method":"account.getQuota","params":{}}',
  ];
  const connect = frame({
    id: 1,
    result: {
      ok: true,
      protocolVersion: 4,
      version: "1.0.125",
      taskKinds: ["agent", "shell", "client"],
    },
  });
  const notice = frame({
    method: "account.authChanged",
    params: { authInfo: { login: "private-account-🐳" }, selectionId: "private-selection" },
  });
  const answer = frame({ id: 2, result: script.result });
  let received = "";
  for await (const chunk of process.stdin) {
    received += String(chunk);
    const expected = requests[0];
    if (!expected || !expected.startsWith(received)) process.exit(3);
    if (expected !== received) continue;
    received = "";
    requests.shift();
    if (requests.length) {
      process.stdout.write(connect);
      continue;
    }
    appendFileSync(
      join(homedir(), "quota-reads"),
      JSON.stringify({ pid: process.pid, folder }) + "\n",
    );
    if (script.mode === "hold") continue;
    if (script.mode === "eof") process.exit(0);
    if (script.mode === "closed") {
      process.stdout.end();
      continue;
    }
    if (script.stderr) process.stderr.write("x".repeat(script.stderr));
    let filled = answer;
    if (script.stdout) {
      const target = script.stdout - Buffer.byteLength(connect + notice);
      const padded = (length: number) =>
        frame({ id: 2, result: script.result, padding: "x".repeat(length) });
      filled = padded(target - (padded(target).length - target));
    }
    process.stdout.write(notice + filled);
    if (script.mode === "duplicate") process.stdout.write(answer);
  }
  if (requests.length || received || script.mode === "fail") process.exitCode = 1;
}
