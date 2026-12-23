import { expect, test } from "vite-plus/test";
import { accessNumberExamples } from "./access-examples.ts";
import {
  accessCommitment,
  accessNumber,
  accessOpeningSchema,
  accessRandom,
  type AccessOpening,
} from "./access.ts";
import { computerOfSetting, computerSettingName, listedComputerSchema } from "./computers.ts";

test.each(accessNumberExamples)("$says", async ({ opening, value, commitment, number }) => {
  expect(accessOpeningSchema.parse(opening)).toEqual(opening);
  expect(await accessCommitment(opening)).toBe(commitment);
  expect(await accessNumber(opening, value)).toBe(number);
});

test("random values are 32 bytes and never the same", () => {
  const [a, b] = [accessRandom(), accessRandom()];
  expect(atob(a)).toHaveLength(32);
  expect(a).not.toBe(b);
});

test("everything in an opening changes its commitment and its number", async () => {
  const { opening, value } = accessNumberExamples[0]!;
  const [computer] = opening.computers;
  const changed: AccessOpening[] = [
    { ...opening, random: accessRandom() },
    { ...opening, key: accessRandom() },
    { ...opening, name: "Pixel 7" },
    { ...opening, computers: [{ ...computer!, id: "00000000-0000-4000-8000-000000000000" }] },
    { ...opening, computers: [{ ...computer!, hostKeys: [{ type: "ssh-rsa", encoded: "AAAA" }] }] },
    { ...opening, computers: [computer!, computer!] },
  ];
  const all = [opening, ...changed];
  expect(new Set(await Promise.all(all.map(accessCommitment))).size).toBe(all.length);
  const numbers = await Promise.all(all.map((item) => accessNumber(item, value)));
  expect(numbers.slice(1)).not.toContain(numbers[0]);
});

test.each(["two\nlines", "Pixel\u202e6", "\u200b", " Pixel", "", "a".repeat(65)])(
  "a request does not take the name %j",
  (name) => {
    const { opening } = accessNumberExamples[0]!;
    expect(accessOpeningSchema.safeParse({ ...opening, name }).success).toBe(false);
  },
);

test("the list knows its settings by the computer's id", () => {
  const id = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
  expect(computerOfSetting(computerSettingName(id))).toBe(id);
  for (const name of ["computer.kiln", "server.computer", `computer/${id}`, id])
    expect(computerOfSetting(name)).toBeUndefined();
});

test("an address or a user that ssh could read as an option is not on the list", () => {
  const computer = {
    id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
    name: "Kiln",
    user: "sam",
    addresses: [{ address: "192.0.2.7", port: 22 }],
    hostKeys: [],
  };
  expect(listedComputerSchema.parse(computer)).toEqual(computer);
  for (const wrong of [
    { user: "-oProxyCommand=x" },
    { user: "sam\nHost *" },
    { addresses: [{ address: "-oProxyCommand=x", port: 22 }] },
    { addresses: [{ address: "a b", port: 22 }] },
  ])
    expect(listedComputerSchema.safeParse({ ...computer, ...wrong }).success).toBe(false);
});
