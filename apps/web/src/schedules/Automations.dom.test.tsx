import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { flush, result } from "../test/server";
import { project } from "../test/sessions";
import { sample, setup, summary } from "./fixtures";

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const open = () => act(() => showView({ kind: "schedules", machine: "local" }));

test("an empty connection offers the templates, and a chosen one is saved switched off", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const write = vi.spyOn(source.schedules!, "write");
  const { user } = renderApp({ source });
  open();
  expect(await screen.findByText(/^No automations on .* yet$/)).toBeTruthy();
  const grid = screen.getByRole("list", { name: "Templates" });
  expect(within(grid).getAllByRole("button")).toHaveLength(10);
  await user.click(within(grid).getByRole("button", { name: /^Morning briefing/ }));
  const dialog = within(screen.getByRole("dialog", { name: "New automation" }));
  expect(dialog.getByLabelText("Name")).toHaveProperty("value", "Morning briefing");
  expect(dialog.getByText(/^Next: /)).toBeTruthy();
  expect(dialog.getByRole("switch", { name: "On" }).getAttribute("aria-checked")).toBe("false");
  expect(write).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Save" }));
  expect(write.mock.calls[0]?.[2]).toMatchObject({
    name: "Morning briefing",
    enabled: false,
    trigger: {
      kind: "time",
      time: { kind: "daily", days: ["mon", "tue", "wed", "thu", "fri"], times: ["08:30"] },
    },
    target: { kind: "new", project: "p1" },
  });
  expect(await screen.findByRole("button", { name: "Morning briefing" })).toBeTruthy();
});

test("a template with a check script says it must be approved before it runs", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: /^Failed CI on the main branch/ }));
  expect(
    screen.getByRole("switch", { name: "Run a script first" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByText(/must be approved before it runs/)).toBeTruthy();
  expect(screen.getByText(/^Exit 0 runs the automation/)).toBeTruthy();
});

test("the next three run times follow the schedule as it changes", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const { user } = renderApp({ source });
  open();
  await user.click(await screen.findByRole("button", { name: "New automation" }));
  const next = () => screen.getByText(/^Next: /).textContent!;
  expect(next().split(", ")).toHaveLength(3);
  const before = next();
  const minutes = screen.getByLabelText("Minutes");
  await user.clear(minutes);
  await user.type(minutes, "120");
  expect(next()).not.toBe(before);
  await user.clear(minutes);
  expect(screen.queryByText(/^Next: /)).toBeNull();
});

test("Last run failed shows only the automations whose last run failed", async () => {
  const other = "b".repeat(22);
  const failed = summary(1, other);
  failed.data.lastRun = { outcome: "failed", at: 1 };
  const { source, fake } = await setup([summary(), failed]);
  const { user } = renderApp({ source });
  open();
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: sample }));
    fake.replyTo("schedules.get", result({ schedule: { ...sample, id: other, name: "Nightly" } }));
    await flush();
  });
  expect(button(sample.name)).toBeTruthy();
  await user.click(button("Last run failed"));
  expect(screen.queryByRole("button", { name: sample.name })).toBeNull();
  expect(button("Nightly")).toBeTruthy();
  await user.click(button("All"));
  await user.type(screen.getByRole("searchbox", { name: "Search automations" }), "zzz");
  expect(screen.getByText("No automations match “zzz”.")).toBeTruthy();
});

test("Duplicate makes a switched off copy named with (copy)", async () => {
  const { source, fake, requests } = await setup();
  const { user } = renderApp({ source });
  open();
  const plain = { ...sample, check: null };
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: plain }));
    await flush();
  });
  await user.click(button(/Actions for/));
  await user.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
  await act(async () => {
    fake.replyTo("schedules.get", result({ schedule: { ...plain, enabled: true } }));
    await flush();
  });
  await waitFor(() => expect(requests().map((r) => r.method)).toEqual(["schedules.create"]));
  expect(requests()[0]!.params).toEqual({
    name: "Review builds (copy)",
    enabled: false,
    prompt: sample.prompt,
    trigger: sample.trigger,
    target: sample.target,
  });
});
