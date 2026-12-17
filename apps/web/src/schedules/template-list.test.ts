import { expect, test } from "vite-plus/test";
import { validate, type Definition } from "./form";
import { templates } from "./template-list";

const now = Date.parse("2026-12-16T12:00Z");
const project = "a".repeat(22);

function definition(template: (typeof templates)[number]): Definition {
  return {
    name: template.name,
    enabled: false,
    prompt: template.prompt,
    trigger: { kind: "time", time: template.time(now, "Europe/London") },
    target:
      template.target === "self"
        ? { kind: "self", session: project }
        : { kind: "new", project, agent: "claude" },
    ...(template.script && { script: template.script }),
  };
}

test("every template makes an automation the server accepts", () => {
  expect(templates).toHaveLength(10);
  for (const template of templates)
    expect([template.name, validate(definition(template), undefined, now)]).toEqual([
      template.name,
      undefined,
    ]);
});

test("no template pushes, posts or deletes on its own", () => {
  for (const { prompt } of templates)
    expect(prompt).not.toMatch(/\b(git push|gh pr create|gh issue comment|rm -)/);
});

test("the morning template runs on weekdays and the last one tomorrow at nine", () => {
  expect(templates[0]!.time(now, "UTC")).toEqual({
    kind: "daily",
    days: ["mon", "tue", "wed", "thu", "fri"],
    times: ["08:30"],
    zone: "UTC",
  });
  const once = templates[9]!.time(now, "UTC");
  expect(once.kind === "once" && new Date(once.at).getHours()).toBe(9);
  expect(once.kind === "once" && once.at - now).toBeGreaterThan(0);
});
