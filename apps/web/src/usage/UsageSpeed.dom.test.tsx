import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { ok, SourceProvider } from "../sessions";
import { UsageCharts } from "./UsageCharts";
import { computer, openUsage, pass, summary, together } from "./test-usage";

function timedComputer(delay: number) {
  const source = computer();
  vi.spyOn(source, "usageReport").mockImplementation(async ({ buckets }) => {
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    return ok(summary("Reef " + buckets!.length));
  });
  return source;
}

async function firstFigures() {
  const start = Date.now();
  if (!screen.queryByText("Reef 7")) await pass(300);
  if (!screen.queryByText("Reef 7")) await pass(2700);
  expect(screen.getByText("Reef 7")).toBeTruthy();
  return Date.now() - start;
}

test("the wait for the seven-day figures on reopening and on returning to the period", async () => {
  vi.useFakeTimers();
  const source = timedComputer(300);
  const first = openUsage(source);
  expect(await firstFigures()).toBe(300);
  first.unmount();
  openUsage(source);
  const reopen = await firstFigures();
  await pass(300);
  fireEvent.click(screen.getByText("30d"));
  await pass(300);
  expect(screen.getByText("Reef 30")).toBeTruthy();
  fireEvent.click(screen.getByText("7d"));
  const back = await firstFigures();
  console.info({ reopen, back });
  expect({ reopen, back }).toEqual({ reopen: 0, back: 0 });
  expect(source.usageReport).toHaveBeenCalledTimes(4);
});

test("the wait for the first figures when one of three computers takes three seconds", async () => {
  vi.useFakeTimers();
  const { source } = together({
    Bay: timedComputer(300),
    Coast: timedComputer(300),
    Deep: timedComputer(3000),
  });
  openUsage(source);
  const first = await firstFigures();
  console.info({ first });
  expect(first).toBe(300);
  expect(screen.getByText(/Reading usage on Deep/)).toBeTruthy();
  expect(screen.getByText("2 sessions")).toBeTruthy();
  await pass(3000 - first);
  expect(screen.getByText("Reported cost").nextElementSibling?.textContent).toBe("$3.00");
});

test("drawing a breakdown of 2,000 rows", () => {
  const source = computer();
  const report = summary("Reef");
  report.rows = Array.from({ length: 2000 }, (_, i) => ({
    ...report.totals,
    session: String(i),
    agent: "codex",
    title: "Dive " + i,
  }));
  const start = performance.now();
  render(
    <SourceProvider source={source}>
      <UsageCharts reports={[report]} dates={[0]} showTokens={false} by="session" group={vi.fn()} />
    </SourceProvider>,
  );
  const draw = performance.now() - start;
  const drawn = document.querySelectorAll('[title^="Dive "]').length;
  console.info({ draw, drawn });
  expect(drawn).toBeGreaterThan(0);
  expect(drawn).toBeLessThan(25);
  expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("2000");
});
