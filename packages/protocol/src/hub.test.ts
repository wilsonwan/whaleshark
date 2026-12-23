import { expect, test } from "vite-plus/test";
import { hubMethods, maxHubMembers } from "./hub.ts";

test("a server of the hub is used by every computer that joined and by the hub itself", () => {
  const used = (computers: number) => ({
    hub: null,
    removed: [],
    mcp: [
      {
        server: "s1",
        computers: null,
        uses: Array.from({ length: computers }, (_, at) => ({
          computer: `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
          at,
        })),
      },
    ],
  });
  const { result } = hubMethods["hub.subscribe"];
  expect(result.safeParse(used(maxHubMembers + 1)).success).toBe(true);
  expect(result.safeParse(used(maxHubMembers + 2)).success).toBe(false);
});
