import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { errorCode, piProviderList, type ParsedParams } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import { readBounded } from "../bundle/manifest.ts";
import { MethodError } from "../method-error.ts";
import { piFolder, type PiProgram } from "../pi-program.ts";
import { fields } from "../pi-rpc.ts";

const extension = `import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { writeFileSync } from "node:fs";
export default function register(pi) {
  pi.on("session_start", (_, ctx) => {
    const registry = ctx.modelRegistry;
    const ids = new Set(builtinProviders().map(provider => provider.id));
    for (const model of registry.getAll()) ids.add(model.provider);
    for (const id of registry.getRegisteredProviderIds()) ids.add(id);
    const rows = Array.from(ids, id => {
      const auth = registry.getProvider(id)?.auth;
      return { id, account: !!auth?.oauth?.login, apiKey: !!auth?.apiKey?.login, removable: false };
    });
    writeFileSync(1, JSON.stringify(rows));
    process.exit(0);
  });
}`;
const execute = promisify(execFile);
const limit = 1024 * 1024;
type Request = ParsedParams<"agents.piProviders">;
function refusal(message: string) {
  return new MethodError(errorCode.invalidParams, message);
}

function read(path: string) {
  try {
    const stat = lstatSync(path);
    const value: unknown = JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(readBounded(path, limit)),
    );
    if (fields(value)) return { value, mode: stat.mode & 0o777 };
  } catch (error) {
    if (fields(error) && error.code === "ENOENT")
      return { value: {} as Record<string, unknown>, mode: 0o600 };
  }
  throw refusal("Cannot read Pi’s models or provider records. Check the file size and JSON.");
}

function write(path: string, value: unknown, mode: number) {
  const json = JSON.stringify(value, null, 2) + "\n";
  if (Buffer.byteLength(json) > limit) throw refusal("The provider file would exceed 1 MiB.");
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, json, { flag: "wx", mode: 0o600 });
    chmodSync(temp, mode);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function models(path: string) {
  const { value, mode } = read(path);
  if (!("providers" in value)) value.providers = {};
  if (
    !fields(value.providers) ||
    !Object.values(value.providers).every(
      (entry) =>
        fields(entry) &&
        (!("models" in entry) ||
          (Array.isArray(entry.models) &&
            entry.models.every(
              (model) => fields(model) && typeof model.id === "string" && model.id.length > 0,
            ))),
    )
  )
    throw refusal("Pi’s models.json has an invalid provider or model. No changes were made.");
  return { value, mode, providers: value.providers };
}

export async function piProviders(
  params: Request,
  program: PiProgram,
  env: AgentEnvironment,
  dataDir: string,
) {
  const folder = resolve(env.HOME, piFolder(env));
  const path = join(folder, "models.json");
  const ownedPath = join(dataDir, "pi-providers.json");
  const options = {
    env,
    cwd: env.HOME,
    timeout: 15000,
    maxBuffer: 256 * 1024,
    killSignal: "SIGKILL" as const,
  };
  const initial = models(path);
  const temp = mkdtempSync(join(dataDir, "pi-list-"));
  try {
    const script = join(temp, "providers.js");
    writeFileSync(script, extension);
    const { stdout } = await execute(
      program.command,
      [...program.args, "--mode", "rpc", "--no-session", "--extension", script],
      options,
    );
    const rows = piProviderList.parse(JSON.parse(stdout));
    const { value, mode, providers } = models(path);
    if (digest(initial.value) !== digest(value)) throw refusal("Pi’s models changed. Try again.");
    const owned = read(ownedPath).value;
    const key = (id: string) => digest([path, id]);
    const ours = (id: string) =>
      Object.hasOwn(providers, id) && owned[key(id)] === digest(providers[id]);
    for (const row of rows) row.removable = ours(row.id);
    if (params.action === "add") {
      const { id, baseUrl, api, models: ids } = params.provider;
      if (Object.hasOwn(providers, id) || rows.some((row) => row.id === id))
        throw refusal("Pi already has this provider.");
      const entry = { baseUrl, api, models: ids.map((model) => ({ id: model })) };
      providers[id] = entry;
      rows.push({ id, account: false, apiKey: true, removable: true });
      piProviderList.parse(rows);
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      owned[key(id)] = digest(entry);
      write(ownedPath, owned, 0o600);
      try {
        write(path, value, mode);
      } catch (error) {
        delete owned[key(id)];
        write(ownedPath, owned, 0o600);
        throw error;
      }
    }
    if (params.action === "remove") {
      const { id } = params;
      if (!ours(id))
        throw refusal("Only unchanged providers added through Whaleshark can be removed.");
      await execute(program.command, [...program.args, "auth", "logout", id], options);
      const current = models(path);
      if (digest(current.value) !== digest(value)) throw refusal("Pi’s models changed. Try again.");
      delete providers[id];
      write(path, value, current.mode);
      delete owned[key(id)];
      write(ownedPath, owned, 0o600);
    }
    return {
      providers: rows.filter(
        (row) =>
          (row.account || row.apiKey) && (params.action !== "remove" || row.id !== params.id),
      ),
    };
  } catch (error) {
    if (error instanceof MethodError) throw error;
    throw new MethodError(
      errorCode.agentUnavailable,
      "Could not manage Pi providers. Check Pi and its configuration.",
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
