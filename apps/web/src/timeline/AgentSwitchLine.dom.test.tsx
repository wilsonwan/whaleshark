import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { TimelineEntry } from "./Items";
import type { AgentSwitch } from "./model";

const item: AgentSwitch = {
  id: "x",
  seq: 1,
  rev: 1,
  time: 1,
  kind: "agent-switch",
  from: { id: "before", name: "First" },
  to: { id: "after", name: "Second" },
  handover: "  **hello**\r\n<a>🐋</a>\n\u200b ",
  leftOut: 0,
};

test("two switches keep their own names and records, including exact markup, and return focus to the line", async () => {
  const user = userEvent.setup();
  const copy = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(Error())
    .mockResolvedValue(undefined);
  const next = {
    ...item,
    id: "y",
    seq: 2,
    rev: 2,
    from: { ...item.to, name: "Renamed" },
    to: item.from,
    leftOut: 3,
    handover: "🐋".repeat(60000),
  };
  render(
    <>
      {[item, next].map((row) => (
        <TimelineEntry key={row.id} now={3} header={false} item={row} />
      ))}
    </>,
  );
  const line = screen.getByRole("button", { name: "Show handover for Second" });
  const other = screen.getByRole("button", { name: "Show handover for First" });
  expect(line.textContent).toBe("Switched from First to Second");
  expect(other.textContent).toBe(
    "Switched from Renamed to First, 3 earlier entries left out of the handover",
  );
  await user.click(line);
  const dialog = await screen.findByRole("dialog", { name: "Handover for Second" });
  const content = within(dialog).getByRole("region", { name: "Handover text" });
  expect(content.querySelector("strong,a")).toBeNull();
  expect(copy).not.toHaveBeenCalled();
  const button = within(dialog).getByRole("button", { name: "Copy" });
  await user.click(button);
  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  expect(content.textContent).toBe(item.handover);
  await user.click(button);
  expect(copy).toHaveBeenLastCalledWith(item.handover);
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(line));
  await user.click(other);
  const record = (await screen.findByRole("region", { name: "Handover text" })).querySelector(
    "pre",
  )!;
  expect(record.childNodes).toHaveLength(1);
  expect(record.firstChild?.nodeValue).toBe(next.handover);
  await user.click(screen.getByRole("button", { name: "Copy" }));
  expect(copy).toHaveBeenLastCalledWith(next.handover);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(other));
});

test("the switch line distinguishes stored names that match after clipping", () => {
  const name = "x".repeat(80);
  const row = {
    ...item,
    from: { id: "one", name: name + "1" },
    to: { id: "two", name: name + "2" },
  };
  render(<TimelineEntry item={row} now={3} header={false} />);
  expect(
    screen.getByRole("button", { name: "Show handover for " + name + "… (two)" }).textContent,
  ).toBe("Switched from " + name + "… (one) to " + name + "… (two)");
});
