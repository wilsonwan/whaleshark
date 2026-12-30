import { expect, test } from "vite-plus/test";
import { methods } from "./methods.ts";
import { encodeMessage } from "./messages.ts";
import { directoryChangedSchema } from "./directory.ts";

const program = { kind: "command", command: "tool", args: [], env: {}, secretEnv: [] };
const http = {
  kind: "http",
  url: "https://example.org/",
  headers: {},
  secretHeaders: [],
  auth: "none",
};
const add = (transport: unknown, name = "notes") =>
  methods["mcp.add"].params.safeParse({ name, enabled: true, transport });
const names = (count: number) => Array.from({ length: count }, (_, i) => "X" + i);
const values = (count: number) => Object.fromEntries(names(count).map((n) => [n, ""]));

test("names, commands, arguments and URLs have character bounds", () => {
  expect(add(program, "a" + "_-0".repeat(10) + "1").success).toBe(true);
  for (const name of ["", "whaleshark", "A", "1app", "x.", "a".repeat(33), "a\n"])
    expect(add(program, name).success).toBe(false);
  for (const command of ["/opt/bin/tool", "🐋".repeat(1024)])
    expect(add({ ...program, command }).success).toBe(true);
  for (const command of ["", ".", "..", "bin/tool", "../tool", "x".repeat(1025)])
    expect(add({ ...program, command }).success).toBe(false);
  expect(add({ ...program, args: [...names(63), "🐋".repeat(4096)] }).success).toBe(true);
  for (const args of [[""], names(65), ["x".repeat(4097)]])
    expect(add({ ...program, args }).success).toBe(false);
  const url = http.url.padEnd(2048, "a");
  expect(add({ ...http, url }).success).toBe(true);
  for (const address of [
    url + "a",
    url + "/..",
    "https://name@example.org",
    "https://:password@example.org",
    url.slice(0, -1) + "🐋",
    "ftp://localhost",
    "http://example.org",
    "http://localhost.evil",
    "https://a:b@example.org",
    "relative",
  ])
    expect(add({ ...http, url: address }).success).toBe(false);
  for (const host of ["127.12.34.56", "localhost", "[::1]"])
    expect(add({ ...http, url: "http://" + host }).success).toBe(true);
  expect(add({ ...http, url: "HTTPS://EXAMPLE.ORG:443/a/../" })).toMatchObject({
    data: { transport: { url: http.url } },
  });
});

test("plain and secret names and values keep their separate limits", () => {
  for (const [base, field, secrets, max, count, bad] of [
    [program, "env", "secretEnv", 64, 32, "2wrong"],
    [http, "headers", "secretHeaders", 32, 16, "x y"],
  ] as const) {
    const named = (key: string, value = "") => add({ ...base, [field]: { [key]: value } }).success;
    const hidden = (keys: string[]) => add({ ...base, [secrets]: keys }).success;
    expect(named("X".repeat(128), "\t" + "🐋".repeat(4095))).toBe(true);
    expect(named("X", "a".repeat(4097))).toBe(false);
    expect(hidden(["X".repeat(128)])).toBe(true);
    for (const key of ["", bad, "X".repeat(129), "X\n", "X/"]) {
      expect(named(key)).toBe(false);
      expect(hidden([key])).toBe(false);
    }
    expect(add({ ...base, [field]: values(max) }).success).toBe(true);
    expect(add({ ...base, [field]: values(max + 1) }).success).toBe(false);
    expect(hidden(names(count))).toBe(true);
    expect(hidden(names(count + 1))).toBe(false);
    expect(hidden(["X", "X"])).toBe(false);
    expect(add({ ...base, [field]: { X: "" }, [secrets]: ["X"] }).success).toBe(false);
  }
  expect(add({ ...http, headers: { aUthorization: "" } }).success).toBe(false);
  expect(add({ ...http, headers: { X: "" }, secretHeaders: ["x"] }).success).toBe(false);
  expect(add({ ...http, secretHeaders: ["Authorization"] }).success).toBe(true);
});

test("control characters are refused except for tabs in values, and secrets count bytes", () => {
  const secret = (value: string | null) =>
    methods["mcp.setSecret"].params.safeParse({ id: "a", name: "X", kind: "env", value }).success;
  for (const c of ["\0", "\r", "\n", "\t", "\x7f", "\x85", "\u2028", "\u2029", "\ud800"]) {
    const value = "a" + c;
    for (const t of [
      { ...program, command: value },
      { ...program, args: [value] },
      { ...http, url: http.url + value },
    ])
      expect(add(t).success).toBe(false);
    expect(secret(value)).toBe(c === "\t");
    expect(add({ ...program, env: { X: value } }).success).toBe(c === "\t");
    expect(add({ ...http, headers: { X: value } }).success).toBe(c === "\t");
  }
  expect(secret(null)).toBe(true);
  expect(secret("")).toBe(false);
  expect(secret("🐋".repeat(4096))).toBe(true);
  expect(secret("🐋".repeat(4096) + "a")).toBe(false);
});

test("only commands accept an optional boolean startup choice", () => {
  expect(add(program).data?.transport).toEqual(program);
  for (const startWithSession of [false, true]) {
    const transport = { ...program, startWithSession };
    expect(add(transport).data?.transport).toEqual(transport);
    const patch = { id: "a", transport, ifUnchanged: { transport } };
    expect(methods["mcp.update"].params.parse(patch)).toEqual(patch);
    expect(add({ ...http, startWithSession }).data?.transport).toEqual(http);
  }
  for (const startWithSession of [null, 0, "true"])
    expect(add({ ...program, startWithSession }).success).toBe(false);
});

test("switch ids and patches are bounded", () => {
  const switchFor = (id: string) =>
    methods["mcp.setSwitch"].params.safeParse({ server: "id", id, scope: "agent", on: null })
      .success;
  expect(switchFor("x".repeat(64))).toBe(true);
  for (const id of ["", "a\n", "x".repeat(65)]) expect(switchFor(id)).toBe(false);
  expect(methods["mcp.update"].params.safeParse({ id: "id" }).success).toBe(false);
  expect(methods["mcp.update"].params.safeParse({ id: "id", enabled: false }).success).toBe(true);
});

test("a directory event fits under 4 MiB at the stored and switch limits", () => {
  const servers = names(50).map((n, i) => {
    const secretEnv = names(32);
    const args = Array<string>(15).fill("x".repeat(4096));
    const stored = {
      id: n.padEnd(36, "a"),
      name: "s" + i,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
      transport: { ...program, secretEnv, args },
    };
    args.push("x".repeat(65536 - JSON.stringify(stored).length - 3));
    expect(JSON.stringify(stored).length).toBe(65536);
    return {
      ...stored,
      status: "needs-secret",
      transport: {
        ...stored.transport,
        secretEnv: secretEnv.map((name) => ({ name, set: false })),
      },
    };
  });
  const switches = names(1000).map((n) => ({
    server: servers[0]!.id,
    scope: "project",
    id: n.padEnd(64, "a"),
    on: false,
  }));
  const replySize = (result: Record<string, unknown>) =>
    encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).length;
  expect(replySize({ server: servers[0] })).toBeLessThan(66 * 1024);
  const imported = names(200).map((id, index) =>
    index < 50 ? { id, server: servers[index] } : { id, error: "limit_reached" },
  );
  expect(replySize({ servers: imported })).toBeLessThan(4 * 1024 * 1024);
  const found = names(200).map((id) => ({
    id,
    agent: "claudecode",
    file: ".claude.json",
    name: "example",
    transport: servers[0]!.transport,
  }));
  expect(replySize({ found })).toBeLessThan(13 * 1024 * 1024);
  expect(replySize({})).toBeLessThan(128);
  const data = {
    epoch: "e",
    previous: 1,
    seq: 2,
    entities: [{ kind: "mcp", id: "machine", seq: 2, data: { servers, switches } }],
  };
  expect(directoryChangedSchema.safeParse(data).success).toBe(true);
  expect(encodeMessage({ type: "event", name: "directory.changed", data }).length).toBeLessThan(
    4 * 1024 * 1024,
  );
});

test("OAuth protocol limits count encoded bytes and keep credentials out of copied definitions", () => {
  const clientId = "🐋".repeat(256);
  const settings = {
    ...http,
    auth: "oauth",
    clientId,
    clientSecret: "unlisted",
    clientSecretSet: true,
  };
  expect(add(settings).data?.transport).toEqual({ ...http, auth: "oauth", clientId });
  for (const value of ["", clientId + "a", "a\t", "\ud800"])
    expect(add({ ...settings, clientId: value }).success).toBe(false);
  const server = "s".repeat(64);
  const redirect = (port: string) => "http://127.0.0.1:" + port + "/mcp/callback";
  const start = (value: string) =>
    methods["mcp.signInStart"].params.safeParse({ server, redirect: value }).success;
  for (const port of ["1", "80", "65535"]) expect(start(redirect(port))).toBe(true);
  for (const value of ["", "0", "65536", "01", "+1", "1.1"]
    .map(redirect)
    .concat([
      redirect("1") + "#",
      "http://localhost:1/mcp/callback",
      redirect("1") + "?",
      redirect("1") + "/",
      redirect("1").replace("http", "https"),
    ]))
    expect(start(value)).toBe(false);
  const code = "🐋".repeat(1024),
    state = "A-_".repeat(14) + "0";
  const finish = (change: Record<string, unknown>) =>
    methods["mcp.signInFinish"].params.safeParse({ server, state, code, ...change }).success;
  expect(finish({})).toBe(true);
  for (const invalid of [
    { code: "" },
    { code: code + "a" },
    { code: "\n" },
    { code: "\ud800" },
    { state: state.slice(1) },
    { state: state + "0" },
    { state: "!".repeat(43) },
    { server: server + "0" },
  ])
    expect(finish(invalid)).toBe(false);
  const secret = (value: string | null) =>
    methods["mcp.setSecret"].params.safeParse({
      id: server,
      kind: "oauth",
      name: "clientSecret",
      value,
    }).success;
  expect(secret(null)).toBe(true);
  expect(secret("🐋".repeat(4096))).toBe(true);
  expect(secret("🐋".repeat(4096) + "a")).toBe(false);
  const address = (size: number) => "https://issuer.example/".padEnd(size, "x");
  const result = {
    issuer: address(2048),
    authorizationUrl: address(16384),
    tokenEndpoint: address(2048),
    confirmClientSecret: true,
  };
  const schema = methods["mcp.signInStart"].result;
  expect(schema.safeParse(result).success).toBe(true);
  expect(encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).length).toBeLessThan(
    32768,
  );
  for (const field of ["issuer", "authorizationUrl", "tokenEndpoint"] as const) {
    for (const value of [
      result[field] + "x",
      "https://someone@issuer.example",
      "http://localhost",
      "https://issuer.example/#",
      "https://issuer.example/?a=1&%61=2",
      "https://issuer.example/%ff",
      "https://issuer.example/%00",
      "https://issuer.example/%",
    ])
      expect(schema.safeParse({ ...result, [field]: value }).success).toBe(false);
  }
});
