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
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { ParsedParams } from "@whaleshark/protocol";
import { piProviders } from "./pi-providers.ts";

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
function run(params: ParsedParams<"agents.piProviders">) {
  return piProviders(
    params,
    { command: process.execPath, args: [script] },
    { HOME: home, PI_CODING_AGENT_DIR: "~/custom" },
    data,
  );
}
const add = (id = "local") =>
  run({ action: "add", provider: { ...provider, id, models: [...provider.models] } });
const remove = (id = "local") => run({ action: "remove", id });
const list = () => run({ action: "list" });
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
    '{"providers":{"p":null}}',
    '{"providers":{"p":{"models":[{}]}}}',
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
  expect(readFileSync(join(data, "pi-providers.json"), "utf8").trim()).toBe("{}");
});
