import { render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { ok, SourceProvider, type MachineSettings, type SessionSource } from "../sessions";
import { sampleSettings } from "../sessions/mock";
import { createMockSource, renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { UsageCharts } from "./UsageCharts";
import type { Report } from "./report";

const figures: Report["totals"] = {
  input: 60,
  output: 40,
  cacheRead: 0,
  cacheWrite: 0,
  turns: 2,
  reportedCostMicros: 3_000_000,
  estimatedCostMicros: 0,
  unpricedTokens: 0,
  cacheSavingsMicros: 0,
  cacheHitRate: null,
  priced: "reported",
};
const reported: SessionSource["usageReport"] = async ({ buckets }) => {
  const days = buckets!.length;
  const line = (first: [number, number], last: [number, number]) =>
    Array.from({ length: days }, (_, i): [number, number] =>
      i === 0 ? first : i === days - 1 ? last : [0, 0],
    );
  return ok({
    totals: figures,
    sessions: 2,
    rows: [{ agent: "codex", model: "Reef", ...figures }],
    trend: [
      { agent: "codex", values: line([50, 1_000_000], [50, 2_000_000]) },
      { agent: "grok", values: line([0, 0], [0, 0]) },
      { agent: "copilot", values: line([0, 0], [0, 0]) },
      { agent: "pi", values: line([0, 0], [0, 0]) },
      { agent: "antigravity", values: line([0, 0], [0, 0]) },
    ],
    next: null,
    pricesAsOf: "2026-10-01",
    overridden: 0,
  });
};

async function openCost(
  usageReport: SessionSource["usageReport"],
  agentDetails: MachineSettings["agentDetails"] = {},
) {
  const settings = { ...sampleSettings, agentDetails };
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")], settings });
  vi.spyOn(source, "usageReport").mockImplementation(usageReport);
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Cost" }));
  return user;
}

test.each([
  ["reported", "Reported cost"],
  ["estimated", "Estimated API cost"],
] as const)("an idle computer keeps the %s cost headline", (priced, label) => {
  const idle: Report = {
    totals: {
      ...figures,
      input: 0,
      output: 0,
      turns: 0,
      reportedCostMicros: 0,
      priced: "unpriced",
    },
    rows: [],
    pricesAsOf: null,
    overridden: 0,
    next: null,
  };
  const active = {
    ...idle,
    totals:
      priced === "reported"
        ? figures
        : { ...figures, priced, reportedCostMicros: 0, estimatedCostMicros: 3_000_000 },
  };
  const source = createMockSource({ projects: [], sessions: [] });
  for (const reports of [
    [idle, active],
    [active, idle],
  ]) {
    const view = render(
      <SourceProvider source={source}>
        <UsageCharts reports={reports} dates={[0]} showTokens={false} by="model" group={vi.fn()} />
      </SourceProvider>,
    );
    expect(screen.getByText(label).nextElementSibling?.textContent).toBe("$3.00");
    view.unmount();
  }
});

test("agents without use stand below the others with nothing spent", async () => {
  await openCost(reported);
  await screen.findByText("Grok Build");
  const listed = screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(listed.slice(listed.indexOf("Codex$3.00"))).toEqual([
    "Codex$3.00",
    "Antigravity$0.00",
    "GitHub Copilot$0.00",
    "Grok Build$0.00",
    "Pi$0.00",
  ]);
});

test("the legend follows the metric and breaks equal costs by name", async () => {
  const user = await openCost(async (query) => {
    const result = await reported(query);
    if (!result.ok) return result;
    const points = (tokens: number, first: number, last: number) =>
      query.buckets!.map((_, index): [number, number] =>
        index === 0 ? [tokens, first] : [0, index === 1 ? last : 0],
      );
    return ok({
      ...result.value,
      trend: [
        { agent: "grok", values: points(60, 100000, 200000) },
        { agent: "copilot", values: points(30, 300000, 0) },
        { agent: "codex", values: points(10, 2400000, 0) },
      ],
    });
  });
  const legend = () =>
    screen
      .getAllByRole("listitem")
      .map((item) => item.textContent)
      .slice(-3);
  await waitFor(() =>
    expect(legend()).toEqual(["Codex$2.40", "GitHub Copilot$0.30", "Grok Build$0.30"]),
  );
  await user.click(screen.getByRole("button", { name: "Tokens" }));
  await waitFor(() => expect(legend()).toEqual(["Grok Build60", "GitHub Copilot30", "Codex10"]));
});

test("the arrow keys read the chart one day at a time", async () => {
  const user = await openCost(reported);
  const chart = await screen.findByRole("slider", { name: "Cost by agent" });
  const read = () => chart.getAttribute("aria-valuetext");
  expect(read()).toMatch(/: Codex \$2$/);
  chart.focus();
  await user.keyboard("{ArrowLeft}");
  expect(read()).toMatch(/: Codex \$0$/);
  await user.keyboard("{Home}");
  expect(read()).toMatch(/: Codex \$1$/);
  await user.keyboard("{ArrowLeft}");
  expect(chart.getAttribute("aria-valuenow")).toBe("0");
  await user.keyboard("{Escape}");
  expect(read()).toMatch(/: Codex \$2$/);
});

test("the figures stay while another period is read, and an empty period says so", async () => {
  let answer = () => {};
  let empty = false;
  const user = await openCost(async (query) => {
    if (!empty) return reported(query);
    await new Promise<void>((done) => {
      answer = done;
    });
    return ok({
      totals: { ...figures, turns: 0 },
      sessions: 0,
      rows: [],
      trend: [],
      next: null,
      pricesAsOf: "2026-10-01",
      overridden: 0,
    });
  });
  await screen.findByRole("slider", { name: "Cost by agent" });
  empty = true;
  await user.click(screen.getByRole("button", { name: "30d" }));
  const chart = screen.getByRole("slider", { name: "Cost by agent" });
  expect(chart.closest("[aria-busy=true]")).toBeTruthy();
  answer();
  await waitFor(() =>
    expect(screen.getByText("No usage in this period").getAttribute("role")).toBe("status"),
  );
  expect(screen.queryByRole("slider")).toBeNull();
});

test("an agent has the person's name and colour in its line, rows and filter", async () => {
  const colour = "#7757dc";
  const user = await openCost(reported, { codex: { name: "Night shift", colour } });
  const graph = await screen.findByRole("img", { name: "Cost by agent" });
  const line = graph.querySelectorAll("path")[1]!;
  expect(line.getAttribute("stroke")).toContain(colour);
  expect(line.getAttribute("stroke-dasharray")).toBe("5 3");
  expect(screen.getAllByText("Night shift").length).toBeGreaterThan(0);
  expect(screen.queryByText("Codex")).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "Usage agent" }));
  expect(await screen.findByRole("option", { name: "Night shift" })).toBeTruthy();
});
