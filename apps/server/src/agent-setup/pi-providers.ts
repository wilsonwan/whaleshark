import { folderMode } from "../private-files.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { errorCode, setupProviderList, type ParsedParams } from "@whaleshark/protocol";
import type { AgentEnvironment } from "../agent-environment.ts";
import { modelsFile, readFile } from "./pi-models-file.ts";
import { MethodError } from "../method-error.ts";
import { execProgram } from "../program-exec.ts";
import { programs } from "../program.ts";
import { fields } from "../pi-rpc.ts";
import { piFolder, type PiProgram } from "../pi-program.ts";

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

type Request = ParsedParams<"agents.setupProviders">;
function refusal(message: string) {
  return new MethodError(errorCode.invalidParams, message);
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function entryDigest(value: unknown) {
  if (!fields(value)) return;
  const { baseUrl, api, models, ...other } = value;
  return digest({ baseUrl, api, models, ...other });
}

const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const ownershipSchema = z.strictObject({
  stamp: z.strictObject({
    identity: z.string().regex(/^\d+:\d+:-?\d+$/),
    hash: hashSchema,
    mode: z.int().min(0).max(0o777),
  }),
  created: z.enum(["file", "providers"]).optional(),
  entries: z.array(hashSchema).min(1),
  checksum: hashSchema,
});
type RecordData = Omit<z.output<typeof ownershipSchema>, "checksum">;

function checksum(
  origin: string,
  { stamp, created, entries }: RecordData,
  owned: Record<string, unknown>,
) {
  return digest([
    origin,
    stamp.identity,
    stamp.hash,
    stamp.mode,
    created ?? null,
    entries.map((id) => [id, owned[id]]),
  ]);
}

function readOwnership(path: string) {
  try {
    const file = readFile(path);
    const records = new Map<string, RecordData>();
    const referenced = new Set<string>();
    for (const [id, value] of Object.entries(file.value)) {
      if (!hashSchema.safeParse(id).success) return;
      if (typeof value === "string") {
        if (!hashSchema.safeParse(value).success) return;
        continue;
      }
      const parsed = ownershipSchema.safeParse(value);
      if (!parsed.success) return;
      const record = parsed.data;
      for (const entry of record.entries) {
        if (referenced.has(entry) || typeof file.value[entry] !== "string") return;
        referenced.add(entry);
      }
      if (record.checksum !== checksum(id, record, file.value)) return;
      records.set(id, record);
    }
    if (referenced.size + records.size !== Object.keys(file.value).length) return;
    return { ...file, records };
  } catch {
    return;
  }
}

export async function piProviders(
  params: Request,
  program: PiProgram,
  env: AgentEnvironment,
  dataDir: string,
  system = programs,
) {
  const folder = piFolder(env);
  const path = join(folder, "models.json");
  const ownedPath = join(dataDir, "pi-providers.json");
  const options = {
    env,
    cwd: env.HOME,
    timeout: 15000,
    maxBuffer: 256 * 1024,
    killSignal: "SIGKILL" as const,
  };
  function execute(args: string[]) {
    const start = system.start(program.command, [...program.args, ...args], env, env.HOME);
    return new Promise<string>((resolve, reject) => {
      execProgram(system, start, options, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
  }
  const file = modelsFile(path);
  const temp = mkdtempSync(join(dataDir, "pi-list-"));
  try {
    const script = join(temp, "providers.js");
    writeFileSync(script, extension);
    const stdout = await execute(["--mode", "rpc", "--no-session", "--extension", script]);
    const rows = setupProviderList.parse(JSON.parse(stdout));
    file.unchanged();
    const { providers } = file;
    const ownership = readOwnership(ownedPath);
    if (!ownership) {
      if (params.action !== "list")
        throw refusal("Cannot verify provider ownership. Check Whaleshark’s Pi provider records.");
      return {
        providers: rows
          .filter((row) => row.account || row.apiKey)
          .map((row) => ({ ...row, removable: false })),
      };
    }
    const owned = { ...ownership.value };
    const origin = digest(path);
    const previous = ownership.records.get(origin);
    const key = (id: string) => digest([path, id]);
    const present = new Set(Object.keys(providers).map(key));
    const entries = new Set<string>();
    for (const hash of previous?.entries ?? []) {
      if (present.has(hash)) entries.add(hash);
      else delete owned[hash];
    }
    const ours = (id: string) =>
      entries.has(key(id)) && owned[key(id)] === entryDigest(providers[id]);
    let created: "file" | "providers" | undefined;
    if (
      file.stamp &&
      previous &&
      previous.stamp.identity === file.stamp.identity &&
      previous.created
    ) {
      if (previous.stamp.hash === file.stamp.hash) created = previous.created;
      else if (entries.size && Object.keys(providers).every(ours)) created = "providers";
    }
    const save = (stamp: typeof file.stamp) => {
      if (entries.size && stamp) {
        const record = { stamp, created, entries: [...entries] };
        owned[origin] = { ...record, checksum: checksum(origin, record, owned) };
      } else delete owned[origin];
      const json = JSON.stringify(owned);
      if (json !== ownership.text) ownership.replace(json);
    };
    function cleanup(stamp: typeof file.stamp) {
      try {
        save(stamp);
      } catch {
        return;
      }
    }
    if (params.action === "list" && previous !== undefined) cleanup(file.stamp);
    for (const row of rows) row.removable = ours(row.id);
    if (params.action === "add") {
      const { id, baseUrl, api, models: ids } = params.provider;
      if (Object.hasOwn(providers, id) || rows.some((row) => row.id === id))
        throw refusal("Pi already has this provider.");
      const entry = { baseUrl, api, models: ids.map((model) => ({ id: model })) };

      rows.push({ id, account: false, apiKey: true, removable: true });
      setupProviderList.parse(rows);
      mkdirSync(folder, { recursive: true, mode: folderMode(folder) });
      if (!file.exists) created = "file";
      else if (!("providers" in file.value)) created = "providers";
      owned[key(id)] = entryDigest(entry);
      entries.add(key(id));
      let recorded = false;
      try {
        file.replace(file.add(id, entry), (stamp) => {
          save(stamp);
          recorded = true;
        });
      } catch (error) {
        if (recorded) readFile(ownedPath).replace(ownership.exists ? ownership.text : undefined);
        throw error;
      }
    }
    if (params.action === "remove") {
      const { id } = params;
      if (!ours(id))
        throw refusal("Only unchanged providers added through Whaleshark can be removed.");
      await execute(["auth", "logout", id]);
      const stamp = file.replace(file.remove(id, created));
      delete owned[key(id)];
      entries.delete(key(id));
      cleanup(stamp);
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
