import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import { T0 } from "../test/sessions";
import { toolItem } from "../test/timeline";
import { TimelineEntry } from "./Items";
import { toolStatuses, type Tool, type ToolCall, type ToolStatus } from "./model";

const esc = "\u001b";

function draw(item: ToolCall) {
  return render(<TimelineEntry item={item} header={false} now={T0} />);
}

const tools: Record<Exclude<Tool["kind"], "edit">, Tool> = {
  command: { kind: "command", command: "pnpm build", output: null, exitCode: null },
  read: { kind: "read", path: "src/tunnel.ts", lines: { first: 10, last: 40 } },
  search: { kind: "search", query: "keepalive", path: "packages/ssh", results: null, output: null },
  fetch: { kind: "fetch", url: "https://example.com/health", output: null },
  other: { kind: "other", name: "update_plan", summary: "3 steps", input: null, output: null },
};

const verbs: Record<keyof typeof tools, readonly [string, string]> = {
  command: ["Running", "Ran"],
  read: ["Reading", "Read"],
  search: ["Searching", "Searched"],
  fetch: ["Fetching", "Fetched"],
  other: ["update_plan", "update_plan"],
};

const subjects: Record<keyof typeof tools, string> = {
  command: "pnpm build",
  read: "src/tunnel.ts lines 10–40",
  search: "keepalive in packages/ssh",
  fetch: "https://example.com/health",
  other: "3 steps",
};

const iconClasses: Record<ToolStatus, string> = {
  running: "text-muted",
  done: "text-done",
  failed: "text-error",
  declined: "text-muted",
  cancelled: "text-muted",
};

const line = () => screen.getByRole("article");
const subject = () => line().querySelector("[data-subject]")!;
const end = () => line().querySelector("[data-end]");

describe("tool lines", () => {
  const cases = Object.keys(tools).flatMap((kind) =>
    toolStatuses.map((status) => [kind as keyof typeof tools, status] as const),
  );

  test.each(cases)(
    "a %s tool line when %s shows its icon, verb, subject and duration",
    (kind, status) => {
      draw(toolItem(1, tools[kind], status));
      const icon = line().querySelector("[data-status]")!;
      expect(icon.getAttribute("data-status")).toBe(status);
      expect(icon.getAttribute("class")).toContain(iconClasses[status]);
      const words = { declined: "Declined", cancelled: "Cancelled" } as Partial<
        Record<ToolStatus, string>
      >;
      const endedVerb = kind === "other" ? undefined : words[status];
      expect(line().textContent).toContain(endedVerb ?? verbs[kind][status === "running" ? 0 : 1]);
      if (endedVerb) expect(line().textContent).not.toContain(verbs[kind][1]);
      expect(subject().textContent).toBe(subjects[kind]);
      const expected = [endedVerb ? null : words[status], status === "running" ? null : "0.4s"]
        .filter(Boolean)
        .join("");
      expect(end()?.textContent ?? "").toBe(expected);
      if (words[status] && !endedVerb) {
        expect(within(line()).getByText(words[status]).className).toContain("text-muted");
      }
    },
  );

  test("the subject is in the code font, and the row has no box", () => {
    draw(toolItem(1, tools.command));
    expect(subject().querySelector(".font-code")?.textContent).toBe("pnpm build");
    expect(subject().className).toContain("truncate");
    expect(line().querySelector(".border")).toBeNull();
  });

  test('a command with an exit code other than 0 shows "Exit 2" before the duration', () => {
    draw(toolItem(1, { ...tools.command, exitCode: 2 } as Tool, "failed", { duration: 12_400 }));
    expect(end()!.textContent).toBe("Exit 212s");
    expect(within(line()).getByText("Exit 2").className).toContain("text-error");
  });

  test("a command that exits with 0 shows no exit code", () => {
    draw(toolItem(1, { ...tools.command, exitCode: 0 } as Tool, "done", { duration: 125_000 }));
    expect(end()!.textContent).toBe("2m 05s");
  });

  test.each([
    [12, "12 results"],
    [1, "1 result"],
    [0, "No results"],
  ])("a search with %i results says %s", (results, words) => {
    draw(toolItem(1, { ...tools.search, results } as Tool));
    expect(end()!.textContent).toBe(`${words}0.4s`);
  });

  test("a read of a whole file and an other tool with no summary show no more than they have", () => {
    const { unmount } = draw(toolItem(1, { kind: "read", path: "a.ts", lines: null }));
    expect(subject().textContent).toBe("a.ts");
    unmount();
    draw(toolItem(1, { ...tools.other, summary: null } as Tool));
    expect(subject().textContent).toBe("");
    expect(line().textContent).toContain("update_plan");
  });

  test("a command on many lines shows its first, and its details show all of it", async () => {
    const command = "docker run \\\n  --rm whaleshark";
    draw(toolItem(1, { kind: "command", command, output: null, exitCode: 0 }));
    expect(subject().textContent).toBe("docker run \\");
    await userEvent.click(screen.getByRole("button"));
    expect(line().querySelector("[data-input]")!.textContent).toBe(command);
  });
});

describe("accessible names", () => {
  test("hold the verb, the subject, the status in words and what the right end shows", () => {
    const { unmount } = draw(toolItem(1, { ...tools.command, output: "ok" } as Tool, "running"));
    expect(screen.getByRole("button", { name: "Running pnpm build, running" })).toBeTruthy();
    unmount();
    for (const status of ["done", "failed"] as const) {
      const { unmount: next } = draw(
        toolItem(1, { ...tools.search, results: 12, output: "a" } as Tool, status),
      );
      expect(
        screen.getByRole("button", {
          name: `Searched keepalive in packages/ssh, ${status}, 12 results, 0.4s`,
        }),
      ).toBeTruthy();
      next();
    }
    for (const [status, word] of [
      ["declined", "Declined"],
      ["cancelled", "Cancelled"],
    ] as const) {
      const { unmount: next } = draw(
        toolItem(1, { ...tools.search, results: 12, output: "a" } as Tool, status),
      );
      expect(
        screen.getByRole("button", { name: `${word} keepalive in packages/ssh, 12 results, 0.4s` }),
      ).toBeTruthy();
      next();
    }
    draw(toolItem(1, { ...tools.command, output: "x", exitCode: 2 } as Tool, "failed"));
    expect(
      screen.getByRole("button", { name: "Ran pnpm build, failed, Exit 2, 0.4s" }),
    ).toBeTruthy();
  });

  test("a line is named once: its article has no name of its own", () => {
    const { unmount } = draw(toolItem(1, { ...tools.command, output: "ok" } as Tool));
    expect(line().hasAttribute("aria-label")).toBe(false);
    expect(line().querySelector(".sr-only")).toBeNull();
    unmount();
    draw(toolItem(1, tools.read, "declined", { duration: null }));
    expect(line().hasAttribute("aria-label")).toBe(false);
    expect(line().querySelector(".sr-only")!.textContent).toBe(
      "Declined src/tunnel.ts lines 10–40",
    );
    expect(line().querySelector("[data-subject]")!.closest('[aria-hidden="true"]')).toBeTruthy();
  });
});

describe("details", () => {
  const withOutput = (output: string) =>
    toolItem(1, { kind: "command", command: "pnpm test", output, exitCode: 0 });

  test("a line with output opens and closes on click, Enter and Space, starting closed", async () => {
    const user = userEvent.setup();
    draw(withOutput("all passed"));
    const button = screen.getByRole("button", { name: "Ran pnpm test, done, 0.4s" });
    const details = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(details.hidden).toBe(true);
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(details.hidden).toBe(false);
    expect(details.querySelector("[data-input]")!.textContent).toBe("pnpm test");
    expect(details.querySelector("[data-output]")!.textContent).toBe("all passed");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.focus();
    await user.keyboard("{Enter}");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard(" ");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  test("the details are a box that scrolls, with output in the code font that does not wrap", async () => {
    draw(withOutput("x"));
    await userEvent.click(screen.getByRole("button"));
    const box = screen.getByRole("region", { name: "Details" });
    for (const name of [
      "bg-surface",
      "border-line",
      "rounded-lg",
      "max-h-[320px]",
      "overflow-auto",
    ]) {
      expect(box.className).toContain(name);
    }
    expect(box.querySelector(".font-code")).toBeTruthy();
    expect(box.querySelector("[data-output]")!.className).toContain("whitespace-pre");
  });

  test("a line with nothing to show is not a button", () => {
    draw(toolItem(1, tools.search));
    expect(screen.queryByRole("button")).toBeNull();
    expect(line().querySelector('[aria-hidden="true"].contents')!.textContent).toBe(
      "Searchedkeepalive in packages/ssh0.4s",
    );
  });

  test("a search, a fetch or another tool shows its input, then its output", async () => {
    const user = userEvent.setup();
    const { unmount } = draw(
      toolItem(1, { kind: "other", name: "t", summary: null, input: '{"a":1}', output: "done" }),
    );
    await user.click(screen.getByRole("button"));
    expect(line().querySelector("[data-input]")!.textContent).toBe('{"a":1}');
    expect(line().querySelector("[data-output]")!.textContent).toBe("done");
    unmount();
    draw(toolItem(1, { kind: "fetch", url: "https://x.test", output: "ok" }));
    await user.click(screen.getByRole("button"));
    expect(line().querySelector("[data-input]")!.textContent).toBe("https://x.test");
  });

  test("an output longer than 2,000 lines shows its last 2,000, below a note", async () => {
    const output = Array.from({ length: 2300 }, (_, index) => `line ${index + 1}`).join("\n");
    draw(withOutput(output));
    await userEvent.click(screen.getByRole("button"));
    const shown = line().querySelector("[data-output]")!.textContent!.split("\n");
    expect(shown).toHaveLength(2000);
    expect(shown[0]).toBe("line 301");
    expect(shown.at(-1)).toBe("line 2300");
    expect(screen.getByText("Earlier output not shown").className).toContain("text-muted");
  });

  test("terminal colour codes are removed from the output", async () => {
    draw(withOutput(`${esc}[32m✓${esc}[39m 14 passed\r\n${esc}[2mdone${esc}[22m`));
    await userEvent.click(screen.getByRole("button"));
    expect(line().querySelector("[data-output]")!.textContent).toBe("✓ 14 passed\ndone");
    expect(screen.queryByText("Earlier output not shown")).toBeNull();
  });

  test("the box of a running command follows its end until the user scrolls it up", async () => {
    const running = (output: string, rev: number) =>
      toolItem(1, { kind: "command", command: "pnpm test", output, exitCode: null }, "running", {
        rev,
      });
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `l${i}`).join("\n");
    const { rerender } = draw(running(lines(5), 1));
    await userEvent.click(screen.getByRole("button"));
    const box = screen.getByRole("region", { name: "Details" });
    let height = 1000;
    let top = 0;
    Object.defineProperties(box, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, get: () => 320 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = Math.max(0, Math.min(value, height - 320));
        },
      },
    });
    const update = (count: number, rev: number) =>
      rerender(<TimelineEntry item={running(lines(count), rev)} header={false} now={T0} />);
    height = 1200;
    update(6, 2);
    expect(top).toBe(880);
    fireEvent.wheel(box, { deltaY: -100 });
    top = 500;
    fireEvent.scroll(box);
    height = 1400;
    update(7, 3);
    expect(top).toBe(500);
    fireEvent.wheel(box, { deltaY: 100 });
    top = 1080;
    fireEvent.scroll(box);
    height = 1600;
    update(8, 4);
    expect(top).toBe(1280);
  });

  test("scrolling inside the box is kept from the timeline, until the box is at its end", () => {
    const outer = { wheel: 0 };
    const { container } = render(
      <div onWheel={() => outer.wheel++}>
        <TimelineEntry
          item={toolItem(1, { kind: "command", command: "x", output: "a", exitCode: 0 })}
          header={false}
          now={T0}
        />
      </div>,
    );
    act(() => screen.getByRole("button").click());
    const box = within(container).getByRole("region", { name: "Details" });
    let top = 100;
    Object.defineProperties(box, {
      scrollHeight: { configurable: true, get: () => 1000 },
      clientHeight: { configurable: true, get: () => 320 },
      scrollTop: {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      },
    });
    fireEvent.wheel(box, { deltaY: -100 });
    expect(outer.wheel).toBe(0);
    top = 0;
    fireEvent.wheel(box, { deltaY: -100 });
    expect(outer.wheel).toBe(1);
  });
});
