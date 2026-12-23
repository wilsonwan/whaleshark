import { screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { ok, type SessionSource } from "../sessions";
import { createMockSource, renderApp } from "../test/app";
import { project, session } from "../test/sessions";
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
      { agent: "pi", values: line([0, 0], [0, 0]) },
    ],
    next: null,
    pricesAsOf: "2026-10-01",
    overridden: 0,
  });
};

async function openCost(usageReport: SessionSource["usageReport"]) {
  const source = createMockSource({ projects: [project("p")], sessions: [session("s")] });
  vi.spyOn(source, "usageReport").mockImplementation(usageReport);
  const { user } = renderApp({ source });
  await user.click(await screen.findByRole("button", { name: "Usage" }));
  await user.click(await screen.findByRole("button", { name: "Cost" }));
  return user;
}

test("agents without use are counted in one line and not listed", async () => {
  await openCost(reported);
  expect(await screen.findByText("2 agents without use")).toBeTruthy();
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toContain("Codex$3.00");
  expect(screen.queryByText("Grok Build")).toBeNull();
  expect(screen.queryByText("$0.00", { selector: "li *" })).toBeNull();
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
