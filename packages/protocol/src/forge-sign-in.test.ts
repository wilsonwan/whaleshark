import { expect, test } from "vite-plus/test";
import { eventExamples, methodExamples } from "./examples.ts";
import {
  forgeSignInEvents,
  forgeSignInMethods,
  gitHubLinkSchema,
  oneTimeCodeSchema,
} from "./forge-sign-in.ts";

test("sign-in examples parse in full", () => {
  for (const [name, spec] of Object.entries(forgeSignInMethods)) {
    const examples = methodExamples[name as keyof typeof forgeSignInMethods];
    for (const params of examples.params) expect(spec.params.parse(params)).toEqual(params);
    for (const result of examples.result) expect(spec.result.parse(result)).toEqual(result);
  }
  for (const data of eventExamples["forge.signInChanged"])
    expect(forgeSignInEvents["forge.signInChanged"].data.parse(data)).toEqual(data);
});

test("a client sends only the forge and whether Git gets the account", () => {
  const { params } = forgeSignInMethods["forge.signIn"];
  for (const bad of [
    { forge: "github" },
    { forge: "gitlab", git: true },
    { forge: "github", git: "yes" },
    { forge: "github", git: true, hostname: "example.org" },
    { forge: "github", git: true, scopes: "admin:org" },
  ])
    expect(params.safeParse(bad).success).toBe(false);
});

test("a link leads to github.com over HTTPS and nowhere else", () => {
  expect(gitHubLinkSchema.safeParse("https://github.com/login/device").success).toBe(true);
  for (const bad of [
    "http://github.com/login/device",
    "https://github.com",
    "https://github.com.example.org/login/device",
    "https://github.com@example.org/login/device",
    "https://example.org/github.com/",
    "https://gist.github.com/login",
    "https://github.com:8443/login/device",
    "https://github.com/login?next=x",
    "https://github.com/login\n",
    "javascript:alert(1)",
  ])
    expect(gitHubLinkSchema.safeParse(bad).success, bad).toBe(false);
});

test("a one-time code is two groups of four", () => {
  expect(oneTimeCodeSchema.safeParse("1A2B-3C4D").success).toBe(true);
  for (const bad of ["1a2b-3c4d", "1A2B3C4D", "1A2B-3C4D-5E6F", "", "1A2B-3C4D\n"])
    expect(oneTimeCodeSchema.safeParse(bad).success, bad).toBe(false);
});
