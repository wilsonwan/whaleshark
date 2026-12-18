import { expect, test } from "vite-plus/test";
import { agentPreferenceSchema, agentVariablesSchema, maxAgentVariables } from "./index.ts";

test("a variable is plain with its value, or secret with only its name, and names are unique", () => {
  const rows = [
    { name: "PLAIN", value: "" },
    { name: "SERVICE_TOKEN", secret: true },
  ];
  expect(agentPreferenceSchema.parse({ env: rows })).toEqual({ env: rows });
  for (const env of [
    [{ name: "SERVICE_TOKEN", secret: true, value: "leaked" }],
    [{ name: "SERVICE_TOKEN", secret: false }],
    [{ name: "1BAD", value: "x" }],
    [{ name: "LINE", value: "a\nb" }],
    [
      { name: "TWICE", value: "a" },
      { name: "TWICE", secret: true },
    ],
    Array.from({ length: maxAgentVariables + 1 }, (_, index) => ({ name: `V${index}`, value: "" })),
  ])
    expect(agentVariablesSchema.safeParse(env).success).toBe(false);
});
