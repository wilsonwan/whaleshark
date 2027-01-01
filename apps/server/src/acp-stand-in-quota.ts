import { existsSync, appendFileSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function frame(message: object) {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

export async function playQuota(args: string[], signedIn: boolean) {
  const folder = process.cwd();
  if (
    args.join(" ") !== "--headless --stdio" ||
    process.env.CI !== "true" ||
    readdirSync(folder).length ||
    statSync(folder).mode & 0o077
  )
    process.exit(2);
  function readScript(models: boolean) {
    const path = join(homedir(), models ? "models" : "quota");
    return (
      existsSync(path)
        ? JSON.parse(readFileSync(path, "utf8"))
        : {
            result: {
              models: ["one", "two", "three", "four", "auto"].map((id) => ({
                id,
                name: "Model " + id,
                ...(id === "two" && {
                  capabilities: { limits: { max_output_tokens: 64000 } },
                  billing: {
                    tokenPrices: {
                      maxPromptTokens: 136000,
                      inputPrice: 2,
                      outputPrice: 10,
                      longContext: { maxPromptTokens: 872000, inputPrice: 4, outputPrice: 15 },
                    },
                  },
                  warningText: { dataRetention: "Kept for one day" },
                }),
                supportedReasoningEfforts: id === "four" ? [] : ["low", "medium", "high"],
                defaultReasoningEffort: id === "two" ? "medium" : "low",
              })),
            },
          }
    ) as {
      result: unknown;
      mode?: string;
      stdout?: number;
      stderr?: number;
    };
  }
  const start =
    'Content-Length: 102\r\n\r\n{"jsonrpc":"2.0","id":1,"method":"connect","params":{"supportedTaskKinds":["agent","client","shell"]}}';
  const list = frame({ id: 2, method: "models.list", params: {} });
  const quota = frame({ id: 2, method: "account.getQuota", params: {} });
  const status = frame({ id: 2, method: "auth.getStatus", params: {} });
  const modelScript = readScript(true);
  const connect = frame({
    id: 1,
    result: {
      ok: modelScript.mode !== "refuse",
      protocolVersion: 4,
      version: "1.0.125",
      taskKinds: ["agent", "shell", "client"],
    },
  });
  let received = "";
  let connected = false;
  let script: ReturnType<typeof readScript> | undefined;
  for await (const chunk of process.stdin) {
    received += String(chunk);
    if (!connected) {
      if (!start.startsWith(received)) process.exit(3);
      if (start !== received) continue;
      connected = true;
      received = "";
      process.stdout.write(connect);
      continue;
    }
    if (!script && received === status) {
      const reported = signedIn
        ? { isAuthenticated: true }
        : { isAuthenticated: false, statusMessage: "Not authenticated" };
      const answered = frame({ id: 2, result: reported });
      process.stdout.write(answered + frame({ method: "account.authChanged", params: {} }));
      process.exit(0);
    }
    if (!script && status.startsWith(received)) continue;
    if (script || (!list.startsWith(received) && !quota.startsWith(received))) process.exit(3);
    if (received !== list && received !== quota) continue;
    const models = received === list;
    received = "";
    script = models ? modelScript : readScript(false);
    const notice = frame({
      method: "account.authChanged",
      params: {
        authInfo: script.mode === "signed-out" ? null : { login: "private-account-🐳" },
        selectionId: "private-selection",
      },
    });
    const answer = frame(
      script.mode === "error"
        ? { id: 2, error: { code: -1, message: "private" } }
        : { id: 2, result: script.result },
    );
    appendFileSync(
      join(homedir(), models ? "model-reads" : "quota-reads"),
      JSON.stringify({ pid: process.pid, folder, ...(models && { method: "models.list" }) }) + "\n",
    );
    if (script.mode === "hold") continue;
    if (script.mode === "eof") process.exit(0);
    if (script.mode === "closed") {
      process.stdout.end();
      continue;
    }
    if (script.stderr) process.stderr.write("x".repeat(script.stderr));
    const result = script.result;
    let filled = answer;
    if (script.stdout) {
      const target = script.stdout - Buffer.byteLength(connect + notice);
      const padded = (length: number) => frame({ id: 2, result, padding: "x".repeat(length) });
      filled = padded(target - (padded(target).length - target));
    }
    process.stdout.write(notice + filled);
    if (script.mode === "duplicate") process.stdout.write(answer);
  }
  if (!script || received || script.mode === "fail") process.exitCode = 1;
}
