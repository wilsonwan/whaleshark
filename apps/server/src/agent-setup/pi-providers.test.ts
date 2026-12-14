import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { ParsedParams } from "@whaleshark/protocol";
import { piProviders } from "./pi-providers.ts";

vi.mock(import("node:fs"), async (original) => ({ ...(await original()) }));
let home: string;
let path: string;
let data: string;
let script: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "provider-"));
  data = join(home, "data");
  mkdirSync(data);
  path = join(home, "custom", "models.json");
  mkdirSync(join(home, "custom"));
  script = join(home, "stand-in.mjs");
  writeFileSync(
    script,
    `import {writeFileSync,readFileSync,existsSync} from "node:fs";
 const args=process.argv.slice(2);
 if(args[0]==="auth"){
 writeFileSync("logout",args.join(" "));
 if(existsSync("fail"))process.exit(1);
 process.exit(0);
 }
 const source=readFileSync(args.at(-1),"utf8").replace('import { builtinProviders } from "@earendil-works/pi-ai/providers/all";','const builtinProviders=()=>[{id:"builtin"},{id:"ambient"}];');
 const mod=await import("data:text/javascript,"+encodeURIComponent(source));
 const providers=existsSync("custom/models.json")?JSON.parse(readFileSync("custom/models.json")).providers:{};
 mod.default({on:(event,fn)=>fn({}, {modelRegistry:{
 getAll:()=>Object.keys(providers??{}).map(provider=>({provider})),
 getRegisteredProviderIds:()=>["extension"],
 getProvider:id=>({auth:{oauth:id==="builtin"?{login(){}}:undefined,apiKey:id==="ambient"?{}:{login(){}}}})
 }})});`,
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const provider = {
  id: "local",
  api: "openai-completions",
  baseUrl: "http://localhost:5000",
  models: ["a", "b"],
} as const;
function run(params: ParsedParams<"agents.setupProviders">) {
  return piProviders(
    params,
    { command: process.execPath, args: [script] },
    { HOME: home, PI_CODING_AGENT_DIR: "~/custom" },
    data,
  );
}
const add = (id = "local") =>
  run({ agent: "pi", action: "add", provider: { ...provider, id, models: [...provider.models] } });
const remove = (id = "local") => run({ agent: "pi", action: "remove", id });
const list = () => run({ agent: "pi", action: "list" });
const read = () => JSON.parse(readFileSync(path, "utf8"));
test("Pi supplies methods even without a model, preserves unknown settings and logs out only owned providers", async () => {
  const initial = {
    future: true,
    providers: { other: { unknown: [true], apiKey: "EXAMPLE_ENV" } },
  };
  writeFileSync(path, JSON.stringify(initial), { mode: 0o640 });
  expect((await list()).providers).toEqual([
    { id: "builtin", account: true, apiKey: true, removable: false },
    { id: "other", account: false, apiKey: true, removable: false },
    { id: "extension", account: false, apiKey: true, removable: false },
  ]);
  for (const id of ["builtin", "ambient", "other", "extension"])
    await expect(add(id)).rejects.toThrow("already");
  await expect(remove("other")).rejects.toThrow("Only unchanged");
  expect(existsSync(join(home, "logout"))).toBe(false);
  const inode = statSync(path).ino;
  await add();
  expect(statSync(path).ino).not.toBe(inode);
  expect(statSync(path).mode & 0o777).toBe(0o640);
  expect(read()).toEqual({
    ...initial,
    providers: {
      ...initial.providers,
      local: { api: provider.api, baseUrl: provider.baseUrl, models: [{ id: "a" }, { id: "b" }] },
    },
  });
  expect((await list()).providers.find((row) => row.id === "local")?.removable).toBe(true);
  await remove();
  expect(readFileSync(join(home, "logout"), "utf8")).toBe("auth logout local");
  expect(read()).toEqual(initial);
});
test("logout failures and later manual changes preserve the entry", async () => {
  await add();
  expect(statSync(path).mode & 0o777).toBe(0o600);
  writeFileSync(join(home, "fail"), "");
  await expect(remove()).rejects.toThrow();
  const value = read();
  value.providers.local.future = true;
  writeFileSync(path, JSON.stringify(value));
  await expect(remove()).rejects.toThrow("Only unchanged");
  expect(read()).toEqual(value);
});
test("malformed files are left alone", async () => {
  for (const text of [
    "{",
    "null",
    "[]",
    '{"providers":[]}',
    '{"providers":{"p":null,"p":{}}}',
    '{"providers":{"p":{"models":[{"id":"a","id":"b"}]}}}',
    '{"future":9007199254740993}',
    '{"future":1.0000000000000001}',
    '{"future":1e-500}',
    '{"future":1e999}',
    '{"future":-0}',
    '{"a":1,"\\u0061":2}',
    " ".repeat(1024 * 1024) + "{}",
  ]) {
    writeFileSync(path, text);
    await expect(add()).rejects.toThrow();
    expect(readFileSync(path, "utf8") === text).toBe(true);
  }
});
test("untrusted discovery output fails closed", async () => {
  for (const code of [
    'console.log("x".repeat(262145))',
    'console.log("[{}]")',
    'console.log("broken")',
  ]) {
    writeFileSync(script, code);
    await expect(add()).rejects.toThrow("Could not manage");
    expect(existsSync(path)).toBe(false);
  }
});

test("Pi files and discovery output are accepted up to their byte limits", async () => {
  const json = JSON.stringify({ providers: {} });
  writeFileSync(path, json.padEnd(1024 * 1024));
  writeFileSync(script, 'process.stdout.write("[]".padEnd(256*1024))');
  expect(await list()).toEqual({ providers: [] });
  writeFileSync(path, JSON.stringify({ future: "x".repeat(1024 * 1024 - 40) }));
  await expect(add()).rejects.toThrow("exceed");
  expect(read().providers).toBeUndefined();
  expect(existsSync(join(data, "pi-providers.json"))).toBe(false);
});

test("add and remove preserve all unrelated JSON bytes including opaque provider entries", async () => {
  for (const text of [
    "{}",
    ' { "next" : [1.2000e+1,1e-7,true,"a:}"] }\n',
    '{"providers":{  }}',
    '{"providers":{"p":null,"q":{"models":[{}]},"other":[0,8,9]}}',
    '{"pro\\u0076iders" : { "x": 4 }, "n":false}',
  ]) {
    writeFileSync(path, text);
    await add();
    expect(read().providers.local.models).toEqual([{ id: "a" }, { id: "b" }]);
    await remove();
    expect(readFileSync(path, "utf8")).toBe(text);
  }
});
test("only an empty file created here disappears with its final provider", async () => {
  await add();
  await add("second");
  await remove();
  expect(read().providers.second).toBeDefined();
  await remove("second");
  expect(existsSync(path)).toBe(false);
  await add();
  writeFileSync(path, JSON.stringify({ ...read(), future: 1 }));
  await remove();
  expect(read()).toEqual({ future: 1 });
});
test("a last-minute edit cancels the rename and keeps ownership", async () => {
  writeFileSync(path, "{}");
  await add();
  const edited = JSON.stringify({ ...read(), external: 1 });
  const original = fs.chmodSync;
  const spy = vi.spyOn(fs, "chmodSync").mockImplementation((name, mode) => {
    original(name, mode);
    if (String(name).startsWith(path + ".")) writeFileSync(path, edited);
  });
  try {
    await expect(remove()).rejects.toThrow("changed");
  } finally {
    spy.mockRestore();
  }
  expect(readFileSync(path, "utf8")).toBe(edited);
  await remove();
  expect(read()).toEqual({ external: 1 });
});
test("once Pi removes a provider a cleanup failure still reports success", async () => {
  await add();
  const original = fs.renameSync;
  const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (to === join(data, "pi-providers.json")) throw new Error("injected");
    original(from, to);
  });
  try {
    expect((await remove()).providers.some((row) => row.id === "local")).toBe(false);
  } finally {
    spy.mockRestore();
  }
  expect(existsSync(path)).toBe(false);
  await list();
  expect(readFileSync(join(data, "pi-providers.json"), "utf8")).toBe("{}");
  await add();
  await remove();
  expect(existsSync(path)).toBe(false);
});

test("a replacement file belongs to its owner even when it has an empty provider map", async () => {
  await add();
  rmSync(path);
  const replacement = '{"providers":{}}';
  writeFileSync(path, replacement);
  await add("second");
  await remove("second");
  expect(readFileSync(path, "utf8")).toBe(replacement);
});
test("a byte-identical replacement is never deleted", async () => {
  await add();
  const text = readFileSync(path, "utf8");
  writeFileSync(path + ".new", text);
  fs.renameSync(path + ".new", path);
  await remove();
  expect(existsSync(path)).toBe(true);
});
test("a failed models replacement leaves ownership in place even when all further writes fail", async () => {
  writeFileSync(path, '{"providers":{}}');
  await add();
  const original = fs.renameSync;
  let full = false;
  const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    if (to === path) full = true;
    if (full) throw new Error("disk full");
    original(from, to);
  });
  try {
    await expect(remove()).rejects.toThrow("Could not manage");
  } finally {
    spy.mockRestore();
  }
  expect(read().providers.local).toBeDefined();
  expect((await list()).providers.find((row) => row.id === "local")?.removable).toBe(true);
  await remove();
  expect(read()).toEqual({ providers: {} });
});
test("reordering an added provider's fields and reformatting preserves entry ownership", async () => {
  await add();
  const { models, api, baseUrl } = read().providers.local;
  writeFileSync(path, JSON.stringify({ providers: { local: { models, api, baseUrl } } }, null, 4));
  expect((await list()).providers.find((row) => row.id === "local")?.removable).toBe(true);
  await remove();
  expect(existsSync(path)).toBe(true);
});

test.each(["{}", '{"providers":{}}'])(
  "damaged ownership cannot claim an existing models file starting with %s",
  async (initial) => {
    writeFileSync(path, initial);
    await add();
    const saved = readFileSync(path, "utf8");
    const file = join(data, "pi-providers.json");
    const original = readFileSync(file, "utf8");
    const created = initial === "{}" ? '"created":"providers",' : "";
    const change = (fields: string) => original.replace(/"entries":/, fields + '"entries":');
    const base = original.replace(created, "");
    const tampered = base.replace('"entries":', '"created":"file","entries":');
    for (const damaged of [
      tampered,
      base.replace('"entries":', '"created":"providers","created":"file","entries":'),
      base.replace('"entries":', '"crea\\u0074ed":"file","created":"providers","entries":'),
      base.replace('"entries":', '"created":"other","entries":'),
      change('"unknown":true,'),
      original.replace('"stamp":', '"stamp":null,"stamp":'),
      original.replace(/"entries":\[[^\]]+\]/, '"entries":[]'),
      original.replace(/"mode":\d+/, '"mode":"wrong"'),
      original.replace(/"hash":"[^"]+"/, '"hash":"' + "0".repeat(64) + '"'),
      original.replace(/"stamp":\{[^}]+\}/, '"stamp":{}'),
      original.replace(/"entries":\[[^\]]+\]/, '"entries":{}'),
      original.slice(0, -1),
      "[]",
      "null",
    ]) {
      writeFileSync(file, damaged);
      expect((await list()).providers.find((row) => row.id === "local")?.removable).toBe(false);
      await expect(remove()).rejects.toThrow();
      expect(existsSync(join(home, "logout"))).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(saved);
      expect(readFileSync(file, "utf8")).toBe(damaged);
    }
    writeFileSync(file, original);
    await remove();
    expect(readFileSync(path, "utf8")).toBe(initial);
  },
);
