import { expect, test } from "vite-plus/test";
import { missionIdSchema, notificationSchema } from "@whaleshark/protocol";
import { newId } from "./store.ts";

test("a notice can carry the id of every ask", () => {
  const ids = Array.from({ length: 500 }, newId);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) {
    expect(missionIdSchema.safeParse(id).success).toBe(true);
    const notice = { id: "notice", session: "one", cause: "needs-you", at: 1 };
    const request = { id, kind: "question" };
    expect(notificationSchema.safeParse({ ...notice, request }).success).toBe(true);
  }
});
