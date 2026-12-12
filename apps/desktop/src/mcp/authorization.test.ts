import { randomBytes } from "node:crypto";
import { expect, test } from "vite-plus/test";
import { authorization } from "./authorization";

const redirect = "http://127.0.0.1:1234/mcp/callback";
function reply() {
  const state = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    state,
    redirect_uri: redirect,
    response_type: "code",
    code_challenge_method: "S256",
  });
  return {
    issuer: "https://issuer.example",
    tokenEndpoint: "https://token.example/issue",
    authorizationUrl: "https://browser.example/authorize?" + params,
    confirmClientSecret: true,
  };
}

test("enforces authorization URL and endpoint limits", () => {
  const grant = reply();
  grant.issuer = (grant.issuer + "/").padEnd(2048, "x");
  grant.tokenEndpoint = grant.tokenEndpoint.padEnd(2048, "y");
  grant.authorizationUrl = (grant.authorizationUrl + "&hint=").padEnd(16384, "z");
  expect(!!authorization(grant, redirect)).toBe(true);
  for (const key of ["issuer", "tokenEndpoint", "authorizationUrl"] as const)
    expect(!!authorization({ ...grant, [key]: grant[key] + "x" }, redirect)).toBe(false);
});

test("checks all three addresses as HTTPS before use without resolving any host", () => {
  const grant = reply();
  for (const key of ["issuer", "tokenEndpoint", "authorizationUrl"] as const) {
    const checked = (address: string) =>
      !!authorization(
        {
          ...grant,
          [key]:
            address + (key === "authorizationUrl" ? new URL(grant.authorizationUrl).search : ""),
        },
        redirect,
      );
    for (const host of [
      "localhost",
      "sub.LOCALHOST.",
      "127.1",
      "0x7f000001",
      "2130706433",
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "169.254.0.1",
      "172.16.0.1",
      "192.168.0.1",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "[::1]",
      "[::]",
      "[fd00::1]",
      "[fe80::1]",
      "[::ffff:10.1.2.3]",
      "[2001::1]",
      "[2001:db8::1]",
      "[2002::1]",
      "[3fff::1]",
      "public.example:0",
    ])
      expect(checked("https://" + host)).toBe(false);
    for (const address of [
      "http://public.example",
      "file:///tmp",
      "https://user:pass@public.example",
      "https://@public.example",
      "https://public.example/#",
      "https://public.example/\t",
      "https://public.example/%00",
      "https://public.example/%fa",
    ])
      expect(checked(address)).toBe(false);
    for (const host of ["8.8.8.8", "[2606:4700:4700::1111]", "public.example:443"])
      expect(checked("https://" + host)).toBe(true);
  }
});

test("requires a unique exact redirect and state and rejects conflicting OAuth fields", () => {
  const grant = reply();
  const checked = (authorizationUrl: string) =>
    !!authorization({ ...grant, authorizationUrl }, redirect);
  for (const [key, values] of Object.entries({
    state: [null, "", "a".repeat(42), "a".repeat(44), "!".repeat(43)],
    redirect_uri: [null, redirect + "#", redirect + "/", redirect.replace("1234", "1235")],
    response_type: ["token"],
    code_challenge_method: ["plain"],
  }))
    for (const value of values) {
      const url = new URL(grant.authorizationUrl);
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
      expect(checked(url.href)).toBe(false);
    }
  for (const key of ["state", "%73tate", "redirect_uri", "response_type", "a=a&a"])
    expect(checked(grant.authorizationUrl + "&" + key + "=x")).toBe(false);
  expect(!!authorization({ ...grant, confirmClientSecret: 1 }, redirect)).toBe(false);
});

test.each([
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "scope",
])("only the authorization URL accepts the exact reserved name %s", (key) => {
  const grant = reply();
  const url = new URL(grant.authorizationUrl);
  if (!url.searchParams.has(key)) url.searchParams.set(key, "example");
  expect(!!authorization({ ...grant, authorizationUrl: url.href }, redirect)).toBe(true);
  url.searchParams.set(key.toUpperCase(), "example");
  expect(!!authorization({ ...grant, authorizationUrl: url.href }, redirect)).toBe(false);
  for (const name of [key, key.toUpperCase()])
    expect(
      !!authorization(
        { ...grant, tokenEndpoint: grant.tokenEndpoint + "?" + name + "=x" },
        redirect,
      ),
    ).toBe(false);
});

test.each([
  "code",
  "error",
  "client_secret",
  "code_verifier",
  "access_token",
  "refresh_token",
  "id_token",
  "grant_type",
  "response_mode",
  "request",
  "request_uri",
])("neither endpoint accepts the conflicting parameter %s", (key) => {
  const grant = reply();
  for (const name of [key, key.toUpperCase()]) {
    expect(
      !!authorization(
        { ...grant, authorizationUrl: grant.authorizationUrl + "&" + name + "=x" },
        redirect,
      ),
    ).toBe(false);
    expect(
      !!authorization(
        { ...grant, tokenEndpoint: grant.tokenEndpoint + "?" + name + "=x" },
        redirect,
      ),
    ).toBe(false);
  }
});
