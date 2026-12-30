import { expect, test } from "vite-plus/test";
import { eventExamples, methodExamples } from "./examples.ts";
import { phoneEvents, phoneMethods } from "./phones.ts";

test("both phone lists distinguish a managed connection, another connection and an older server", () => {
  const replies = methodExamples["phones.subscribe"].result;
  const schemas = [phoneMethods["phones.subscribe"].result, phoneEvents["phones.changed"].data];
  for (const schema of schemas) {
    const [old, local, managed] = replies.map((value) => schema.parse(value));
    expect(old).not.toHaveProperty("currentId");
    expect(local?.currentId).toBeNull();
    expect(managed?.currentId).toBe(managed?.phones[0]?.id);
    expect(managed?.phones[0]?.byHub).toBe(true);
    for (const currentId of ["", "A".repeat(32), "0".repeat(31), "1".repeat(33), 123]) {
      expect(schema.safeParse({ phones: [], currentId }).success).toBe(false);
    }
  }
  expect(eventExamples["phones.changed"]).toEqual(replies);
});

test("signing out others accepts no exemptions and returns two counts and the manual-key warning", () => {
  const { params, result } = phoneMethods["phones.signOutOthers"];
  expect(params.parse({})).toEqual({});
  for (const field of ["id", "currentId", "key", "name", "keep"]) {
    expect(params.safeParse({ [field]: "a".repeat(32) }).success).toBe(false);
  }
  const counts = { removed: 2, keptByHub: 1, keyElsewhere: true };
  expect(result.parse(counts)).toEqual(counts);
  for (const n of [-1, 0.5, "1", undefined]) {
    expect(result.safeParse({ ...counts, removed: n }).success).toBe(false);
    expect(result.safeParse({ ...counts, keptByHub: n }).success).toBe(false);
  }
  expect(result.safeParse({ removed: 0, keptByHub: 0 }).success).toBe(false);
});
