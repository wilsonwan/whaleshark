import { Answering, unsentAnswerCount } from "./answering";
import { writeSavedSetting } from "../saved-settings";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { connectedState } from "../test/server";
import { useFastClock } from "../test/fast-clock";
import { Draft, draftFor } from "../composer";
import type { FileChange } from "../diff";
import { failed, type ConnectionStatus, type Outcome, type Session } from "../sessions";
import {
  answerAttachmentsFeature,
  errorCode,
  maxWrittenLength,
  pendingAttachmentKeepMs,
  sayInsteadFeature,
} from "@whaleshark/protocol";
import {
  createMockDictationSource,
  createMockSource,
  currentView,
  getHistory,
  goBack,
  type MockOptions,
  renderApp,
  showView,
  toggleSidebar,
} from "../test/app";
import { agentWith, deferred, done } from "../test/agents";
import {
  approvalRequest,
  messageRequest,
  questionRequest,
  secretRequest,
  toolsRequest,
  trustRequest,
} from "../test/requests";
import { friends, missionId } from "../test/missions";
import { minute, needing, openItem, project, session, T0 } from "../test/sessions";
import { approvalChoices, requestClosedText, type Request } from "./model";

beforeEach(useFastClock);

const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

const requests = new WeakMap<Session, Request>();

const asking = (request: Request, id = "a", at = T0 - minute) => {
  const entry = needing(id, request.kind, at, {}, request);
  requests.set(entry, request);
  return entry;
};

function start(sessions: Session[], connection?: ConnectionStatus) {
  const timelines = Object.fromEntries(
    sessions.flatMap((entry) => {
      const request = requests.get(entry);
      return request ? [[entry.id, [openItem(request)]]] : [];
    }),
  );
  const source = createMockSource({ projects: [project("p1")], sessions, timelines }, quietAgent);
  if (connection) vi.spyOn(source, "getConnection").mockReturnValue(connection);
  return { ...renderApp({ source }), source };
}

function ask(source: ReturnType<typeof start>["source"], entry: Session) {
  const request = requests.get(entry);
  if (request) source.write(entry.id, openItem(request));
  act(() => source.put({ sessions: [entry] }));
}

const loading = () => screen.queryByText("Loading the request…");

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
  await waitFor(() => expect(loading()).toBeNull());
}

const card = (name: string) => screen.getByRole("region", { name });
const queryCard = () => document.querySelector<HTMLElement>("[data-request-card]");
const buttonNames = (element: HTMLElement) =>
  within(element)
    .getAllByRole("button")
    .filter((button) => !button.closest("h2") && button.textContent)
    .map((button) => button.textContent);

function holdAnswers(source: ReturnType<typeof start>["source"]) {
  const real = source.answer.bind(source);
  const held: Array<() => Promise<void>> = [];
  const spy = vi.spyOn(source, "answer").mockImplementation(
    (session, request, answer) =>
      new Promise<Outcome<void>>((resolve) => {
        held.push(() => real(session, request, answer).then(resolve));
      }),
  );
  return {
    spy,
    release: () =>
      act(async () => {
        await Promise.all(held.splice(0).map((go) => go()));
      }),
  };
}

describe("the card", () => {
  test("shows only while the session needs you, beside the composer, and leaves the focus alone", async () => {
    const { source } = start([session("a", { state: "working" })]);
    await open();
    expect(queryCard()).toBeNull();
    const composer = screen.getByRole("textbox", { name: "Message" });
    composer.focus();
    ask(source, asking(approvalRequest()));
    const region = await screen.findByRole("region", { name: "Run this command?" });
    expect(document.activeElement).toBe(composer);
    expect(screen.getByRole("region", { name: "Conversation" }).contains(region)).toBe(false);
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(queryCard()).toBeNull();
  });
});

describe("an approval", () => {
  test("asks in its own words, shows what the agent called it, the command and a long reason in that order, and scrolls them apart from the choices", async () => {
    const title = "Send input to a terminal";
    const reason = "Build " + "output".repeat(1_000);
    start([asking(approvalRequest("r1", { title, reason }))]);
    await open();
    const region = card("Run this command?");
    const body = within(region.querySelector<HTMLElement>("[data-card-body]")!);
    const parts = [
      within(region).getByRole("heading", { name: "Run this command?" }),
      body.getByText(title),
      body.getByText("pnpm test"),
      body.getByText(reason),
    ];
    for (const [index, part] of parts.slice(1).entries())
      expect(
        parts[index]!.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    expect(body.queryByRole("button")).toBeNull();
    expect(within(region).getByRole("button", { name: "Allow" })).toBeTruthy();
  });

  test("whose server does not say how far each choice reaches shows its command in full, and a button per choice with the careful ones first and the first that allows last and primary, each sending its own choice", async () => {
    const command = `${"x".repeat(10_000)}\nsecond line`;
    const choices = approvalChoices([
      { id: "yes", label: "Allow it", allows: true },
      { id: "always", label: "Allow the tests", allows: true },
      { id: "no", label: "Deny", allows: false },
    ]);
    const { user, source } = start([
      asking(approvalRequest("r1", { subject: { kind: "command", command }, choices })),
    ]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Run this command?");
    expect(region.querySelector("pre")?.textContent).toBe(command);
    expect(buttonNames(region)).toEqual(["Deny", "Allow the tests", "Allow it"]);
    const approve = within(region).getByRole("button", { name: "Allow it" });
    expect(approve.className).toContain("bg-accent");
    expect(within(region).getByRole("button", { name: "Deny" }).className).not.toContain(
      "bg-accent",
    );
    await user.click(within(region).getByRole("button", { name: "Allow the tests" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "always" });
  });

  test("for the Android tools says what they need and where the terms are, without the name of the tool", async () => {
    const { user, source } = start([asking(toolsRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Install the Android tools on office?");
    within(region).getByText("To run apps, office needs Google’s emulator.");
    within(region).getByText(/developer\.android\.com\/studio\/terms/);
    expect(within(region).queryByText("device_install_tools")).toBeNull();
    expect(buttonNames(region)).toEqual(["Not now", "Accept and install"]);
    await user.click(within(region).getByRole("button", { name: "Accept and install" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "accept" });
  });

  test.each([
    "The new address is live.\nYou can link to it now.",
    '{"text":"The new address is live."}',
    "# Done\n**You** can [link](https://example.com) to it.",
  ])("shows a message to another project to the letter: %j", async (words) => {
    const { user, source } = start([asking(messageRequest(words))]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Allow messages between this project and “The website”?");
    const box = within(region).getByRole("figure");
    within(box).getByText("Message");
    expect(box.querySelector("p")!.textContent).toBe(words);
    within(region).getByText(/^What is shared stays in both projects/);
    expect(region.textContent).not.toContain("Message to “");
    expect(within(region).queryByRole("link", { name: "The website" })).toBeNull();
    expect(buttonNames(region)).toEqual(["Deny", "Always allow", "Allow once"]);
    await user.click(within(region).getByRole("button", { name: "Always allow" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "always" });
  });

  test("marks hidden characters in a message to another project", async () => {
    start([asking(messageRequest("Pay\u202E now"))]);
    await open();
    const box = within(queryCard()!).getByRole("figure");
    expect(box.querySelector('[data-hidden-character="U+202E"]')).not.toBeNull();
  });

  test("leads to the project that a message is for, and folds at the rest of its title", async () => {
    const source = createMockSource(
      {
        projects: [project("p1")],
        sessions: [asking(messageRequest("It is live.", missionId))],
        timelines: { a: [openItem(messageRequest("It is live.", missionId))] },
      },
      { ...quietAgent, missions: [friends().mission] },
    );
    const answer = vi.spyOn(source, "answer");
    const { user } = renderApp({ source });
    await open();
    const composer = screen.getByRole("textbox", { name: "Message" });
    await user.type(composer, "Say it kindly");
    const name = "Allow messages between this project and “The website”?";
    const title = within(card(name)).getByRole("button", { name });
    await user.click(title);
    expect(title.getAttribute("aria-expanded")).toBe("false");
    await user.click(title);
    await user.click(within(card(name)).getByRole("link", { name: "The website" }));
    expect(currentView(getHistory())).toEqual({
      kind: "mission",
      machine: "local",
      id: missionId,
    });
    await open();
    expect(card(name)).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Message" }).textContent).toBe("Say it kindly");
    expect(answer).not.toHaveBeenCalled();
  });

  test("the title of a message makes room for the way to the next request", async () => {
    const { source } = start([asking(messageRequest("It is live."))]);
    source.write("a", openItem(messageRequest("Orders are open.", undefined, "r2")));
    await open();
    const region = queryCard()!;
    const next = within(region).getByRole("button", { name: "1 of 2 · Next request" });
    const title = next.previousElementSibling!;
    expect(title.textContent).toContain("Allow messages between this project");
    const kept = [...region.classList].flatMap((name) => {
      const inside = /^\[&(.+)\]:shrink-0$/.exec(name)?.[1];
      return inside ? [...region.querySelectorAll(`:scope${inside}`)] : [];
    });
    expect(kept).toContain(title.parentElement);
    expect(kept).not.toContain(title);
  });

  test("shows file changes as diffs, every line of each file", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => ({
      kind: "added" as const,
      text: `line ${index}`,
    }));
    const changes: FileChange[] = [
      {
        change: "modified",
        path: "a.ts",
        binary: false,
        hunks: [{ oldStart: 1, newStart: 1, lines: lines.slice(0, 30) }],
      },
      {
        change: "added",
        path: "b.ts",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines }],
      },
    ];
    start([
      asking(approvalRequest("r1", { title: "Edit 2 files", subject: { kind: "edit", changes } })),
    ]);
    await open();
    const region = card("Edit these 2 files?");
    const first = within(region).getByRole("region", { name: "Diff of a.ts" });
    expect(first.querySelectorAll("[data-line]")).toHaveLength(30);
    const second = within(region).getByRole("region", { name: "Diff of b.ts" });
    expect(second.querySelectorAll("[data-line]")).toHaveLength(40);
    expect(within(region).queryByText(/lines not shown/)).toBeNull();
    expect(buttonNames(region).slice(-2)).toEqual(["Deny", "Allow"]);
  });

  test.each(["allow", "deny", "elsewhere"])(
    "the pre-push question shows every path and closes on %s",
    async (action) => {
      const asks = "Run repository scripts before pushing?";
      const reason =
        "These scripts run on the computer hosting this session. Approval applies to this push only.";
      const branch = "feature/" + "long".repeat(40);
      const hooks = ["/work/.git/hooks/pre-push", "/work/hidden\u202e/pre-push"];
      const request = approvalRequest("r1", {
        title: asks,
        asks,
        reason,
        subject: {
          kind: "tool",
          name: "pull_request_create",
          input: JSON.stringify({ branch, remote: "origin", hooks }),
        },
        choices: approvalChoices([
          { id: "allow", label: "Allow once", allows: true, reach: "once" },
          { id: "deny", label: "Do not push", allows: false },
        ]),
      });
      const { user, source } = start([asking(request)]);
      const answer = vi.spyOn(source, "answer");
      await open();
      const region = card(asks);
      const body = within(region);
      body.getByText(reason);
      expect(body.getByText("Branch").nextElementSibling?.textContent).toBe(branch);
      expect(body.getByText("Remote").nextElementSibling?.textContent).toBe("origin");
      const paths = body.getByText("Hooks").nextElementSibling!;
      expect(paths.textContent).toBe(hooks.join("\n"));
      expect(paths.querySelector('[data-hidden-character="U+202E"]')).not.toBeNull();
      expect(buttonNames(region)).toEqual(["Do not push", "Allow"]);
      expect(body.queryByRole("combobox")).toBeNull();
      if (action === "elsewhere") {
        act(() => source.put({ sessions: [session("a", { state: "working" })] }));
        expect(answer).not.toHaveBeenCalled();
      } else {
        await user.click(
          body.getByRole("button", { name: action === "allow" ? "Allow" : "Do not push" }),
        );
        expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: action });
      }
      await waitFor(() => expect(queryCard()).toBeNull());
    },
  );

  test("keeps the reason before another tool's name and input", async () => {
    start([
      asking(
        approvalRequest("r1", {
          title: "Use a tool",
          reason: "Check the page",
          subject: { kind: "tool", name: "browser_navigate", input: '{ "url": "https://x" }' },
        }),
      ),
    ]);
    await open();
    const region = card("Use this tool?");
    const reason = within(region).getByText("Check the page");
    const tool = within(region).getByText("browser_navigate");
    expect(reason.compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(region).getByText("Url").nextElementSibling?.textContent).toBe("https://x");
    const details = within(region).getByText("Details").closest("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("pre")?.textContent).toBe('{ "url": "https://x" }');
  });
});

test("says what a yes allows beyond the command", async () => {
  start([asking(approvalRequest("r1", { more: "Runs outside the sandbox" }))]);
  await open();
  expect(within(card("Run this command?")).getByText("Runs outside the sandbox")).toBeTruthy();
});

describe("how far a yes reaches", () => {
  const asks = "Install the package zod?";
  const reaching = approvalChoices([
    { id: "once", label: "Allow once", allows: true, reach: "once" },
    { id: "session", label: "Allow for this session", allows: true, reach: "session" },
    { id: "folder", label: "Allow — It", allows: true, reach: "always", words: "In this folder" },
    { id: "deny", label: "Deny", allows: false },
  ]);

  test.each([true, false])(
    "the exact folder rule needs a separate press when negotiated (%s)",
    async (supported) => {
      const request = approvalRequest("r1", {
        asks: "Run the tests?",
        subject: { kind: "command", command: "npm test" },
        choices: approvalChoices([reaching[0]!, reaching[1]!, reaching[3]!]),
        folderChoice: {
          id: "allow-folder",
          allows: true,
          label: "Allow in this folder",
          words: "Exactly npm test",
          reach: "always",
          project: "p1",
          path: "/work/site",
        },
      });
      const { user, source } = start(
        [asking(request)],
        supported
          ? undefined
          : {
              source: "server",
              state: connectedState(1, "0.0.0", [], "cellar"),
              live: true,
              tooOld: false,
              machine: "cellar",
            },
      );
      const answer = vi.spyOn(source, "answer");
      await open();
      const line = within(card("Run the tests?")).getByRole("combobox");
      expect(line.textContent).toBe("Only this time");
      await user.click(line);
      await screen.findByRole("option", { name: "Only this time" });
      const option = screen.queryByRole("option", { name: /including future sessions/ });
      if (!supported) {
        expect(option).toBeNull();
        return;
      }
      await user.click(option!);
      expect(screen.getByText("Exactly npm test")).toBeTruthy();
      expect(screen.getByText("/work/site")).toBeTruthy();
      expect(answer).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Allow in this folder" }));
      expect(answer).toHaveBeenCalledExactlyOnceWith("a", "r1", {
        kind: "approval",
        choice: "allow-folder",
      });
      expect(await screen.findByText(/You allowed a command in this folder/)).toBeTruthy();
      ask(source, asking({ ...request, id: "r2" }));
      await waitFor(() =>
        expect(within(card("Run the tests?")).getByRole("combobox").textContent).toBe(
          "Only this time",
        ),
      );
    },
  );

  test("a rule stays visible until the final press, which sends only its ID", async () => {
    const asks = "List the files?";
    const rule = {
      id: "allow-session",
      label: "Allow ls * for this session",
      allows: true,
      reach: "session",
      words: "ls *",
    } as const;
    const choices = approvalChoices([rule, reaching[0]!, reaching[3]!]);
    const reason = "ls * covers ls with any ordinary arguments.";
    const request = approvalRequest("r1", {
      asks,
      reason,
      subject: { kind: "command", command: "ls -la" },
      choices,
    });
    const { user, source } = start([asking(request)]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card(asks);
    expect(within(region).getByText("ls -la")).toBeTruthy();
    expect(within(region).getByText(reason)).toBeTruthy();
    const line = within(region).getByRole("combobox");
    expect(line.textContent).toBe("Only this time");
    await user.click(line);
    const words = "For the rest of this session: ls *";
    await user.click(await screen.findByRole("option", { name: words }));
    expect(line.textContent).toBe(words);
    expect(answer).not.toHaveBeenCalled();
    await user.click(within(region).getByRole("button", { name: "Allow for now" }));
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", "r1", {
      kind: "approval",
      choice: "allow-session",
    });
    expect(await screen.findByText(/Allow ls \* for this session/)).toBeTruthy();
    ask(source, asking({ ...request, id: "r2" }));
    await waitFor(() =>
      expect(within(card(asks)).getByRole("combobox").textContent).toBe("Only this time"),
    );
  });

  test("the full tool input and a wrapping rule are visible together", async () => {
    const asks = "Create a ticket?";
    const input = '{"title":"Fix","fields":{"number":"2","assigned":false}}';
    const words = "create from " + "tickets".repeat(4) + " with these exact inputs";
    const choices = approvalChoices([
      { id: "allow-once", label: "Allow once", allows: true, reach: "once" },
      {
        id: "allow-session",
        label: `Allow ${words} for this session`,
        allows: true,
        reach: "session",
        words,
      },
      { id: "deny", label: "Deny", allows: false },
    ]);
    const { user } = start([
      asking(
        approvalRequest("r1", {
          asks,
          choices,
          subject: { kind: "tool", name: "tickets".repeat(4) + ".create", input },
        }),
      ),
    ]);
    await open();
    const region = card(asks);
    const actual = within(region).getByText(input);
    expect(actual.closest("details:not([open])")).toBeNull();
    const line = within(region).getByRole("combobox");
    await user.click(line);
    const full = "For the rest of this session: " + words;
    const option = await screen.findByRole("option", { name: full });
    expect(option.querySelector(".wrap-anywhere")?.textContent).toBe(full);
    await user.click(option);
    expect(line.querySelector(".wrap-anywhere")?.textContent).toBe(full);
    expect(region.contains(actual)).toBe(true);
  });

  test("a long native rule stays in the picker and selected value outside the scrolling command", async () => {
    const rule = "Bash(" + "nested/".repeat(20) + "build:*)";
    const choices = approvalChoices([
      reaching[0]!,
      { ...reaching[1]!, words: "The rules shown on this card" },
      reaching[3]!,
    ]);
    const { user, source } = start([
      asking(
        approvalRequest("r1", {
          asks,
          choices,
          reason: `Session rules: ${rule}\nBuild the project`,
          subject: { kind: "command", command: "nested/".repeat(20) + "build" },
        }),
      ),
    ]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card(asks);
    const line = within(region).getByRole("combobox");
    expect(line.closest("[data-card-body]")).toBeNull();
    await user.click(line);
    const full = "For the rest of this session: " + rule;
    const option = await screen.findByRole("option", { name: full });
    expect(option.querySelector(".wrap-anywhere")?.textContent).toBe(full);
    await user.click(option);
    expect(line.querySelector(".wrap-anywhere")?.textContent).toBe(full);
    expect(answer).not.toHaveBeenCalled();
    await user.click(within(region).getByRole("button", { name: "Allow for now" }));
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", "r1", {
      kind: "approval",
      choice: "session",
    });
  });

  test("older labels keep the short default and a duration alone is never repeated", async () => {
    const choices = approvalChoices([
      { id: "old", label: "Allow once", allows: true },
      { id: "old-session", label: "Allow for this session", allows: true },
      { id: "no", label: "Deny", allows: false },
    ]);
    const { user, source } = start([asking(approvalRequest("r1", { asks, choices }))]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const line = within(card(asks)).getByRole("combobox");
    expect(line.textContent).toBe("Only this time");
    await user.click(line);
    await user.click(await screen.findByRole("option", { name: "For the rest of this session" }));
    await user.click(within(card(asks)).getByRole("button", { name: "Allow for now" }));
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", "r1", {
      kind: "approval",
      choice: "old-session",
    });
  });

  test("asks in the words of the server, lists only what the agent offers, and the button says what was picked", async () => {
    const { user, source } = start([asking(approvalRequest("r1", { asks, choices: reaching }))]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card(asks);
    expect(region.querySelector("pre")?.textContent).toBe("pnpm test");
    const line = within(region).getByRole("combobox", { name: "How far this reaches" });
    expect(line.textContent).toBe("Only this time");
    expect(buttonNames(region)).toEqual(["Deny", "Allow"]);
    await user.click(line);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Only this time",
      "For the rest of this session",
      "Always: In this folder",
    ]);
    await user.click(screen.getByRole("option", { name: "For the rest of this session" }));
    expect(buttonNames(region)).toEqual(["Deny", "Allow for now"]);
    await user.click(line);
    await user.click(await screen.findByRole("option", { name: "Always: In this folder" }));
    await user.click(within(region).getByRole("button", { name: "Always allow" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "folder" });
  });

  test("shows no line when the only yes is for this time, and says it when the only yes lasts", async () => {
    const only = (index: number) => approvalChoices([reaching[index]!, reaching[3]!] as never);
    start([asking(approvalRequest("r1", { asks, choices: only(0) }))]);
    await open();
    expect(within(card(asks)).queryByRole("combobox")).toBeNull();
    expect(within(card(asks)).queryByText("Only this time")).toBeNull();
    cleanup();
    start([asking(approvalRequest("r1", { asks, choices: only(2) }))]);
    await open();
    expect(within(card(asks)).getByText("Always: In this folder")).toBeTruthy();
    expect(buttonNames(card(asks))).toEqual(["Deny", "Always allow"]);
  });
});

test.each(["Your answer", "What to do instead"])("Return can add a line in %s", async (name) => {
  writeSavedSetting("composer.returnKey", "newline");
  const question = name === "Your answer";
  const { user, source } = start([asking(question ? questionRequest() : approvalRequest())]);
  const answer = vi.spyOn(source, "answer");
  await open();
  if (question) await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
  const field = screen.getByRole("textbox", { name });
  await user.type(field, "First{Enter}then");
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true, keyCode: 229 });
  expect(answer).not.toHaveBeenCalled();
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(answer).toHaveBeenCalledExactlyOnceWith(
    "a",
    "r1",
    question
      ? {
          kind: "question",
          answers: [
            { chosen: [], written: "First\nthen" },
            { chosen: ["Tests"], written: null },
          ],
        }
      : { kind: "approval", choice: "deny", instead: "First\nthen" },
  );
});

describe("what to do instead", () => {
  const field = () => screen.queryByRole("textbox", { name: "What to do instead" });

  test("words turn the buttons into Send, which refuses with them, and the conversation keeps them", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Run this command?");
    await user.click(field()!);
    await user.keyboard("{Enter}");
    expect(answer).not.toHaveBeenCalled();
    await user.paste("  Only the web tests ");
    expect(buttonNames(region)).toEqual(["Send"]);
    expect(within(region).queryByRole("combobox")).toBeNull();
    await user.clear(field()!);
    expect(buttonNames(region)).toEqual(["Deny", "Allow"]);
    await user.click(field()!);
    await user.paste("Only the web tests");
    await user.keyboard("{Enter}");
    expect(answer).toHaveBeenCalledExactlyOnceWith("a", "r1", {
      kind: "approval",
      choice: "deny",
      instead: "Only the web tests",
    });
    expect(await screen.findByText("You denied a command: “Only the web tests”")).toBeTruthy();
  });

  test("the words stay when the answer fails", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    vi.spyOn(source, "answer").mockResolvedValue({
      ok: false,
      failure: { message: "The queue is full.", code: errorCode.invalidParams },
    });
    await open();
    await user.click(field()!);
    await user.paste("Only the web tests");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("The queue is full.")).toBeTruthy();
    expect((field() as HTMLTextAreaElement).value).toBe("Only the web tests");
  });

  test.each([
    [[sayInsteadFeature], true],
    [[], false],
  ])("a server with the features %j shows the field: %s", async (features, shown) => {
    const { source } = start([asking(approvalRequest())]);
    const status = {
      source: "server",
      machine: "cellar",
      live: true,
      tooOld: false,
      state: { state: "connected", machine: "cellar", features },
    } as unknown as ConnectionStatus;
    vi.spyOn(source, "getConnection").mockReturnValue(status);
    await open();
    expect(!!field()).toBe(shown);
    expect(buttonNames(card("Run this command?"))).toEqual(["Deny", "Allow"]);
  });
});

describe("hidden characters", () => {
  const marked = () =>
    [...queryCard()!.querySelectorAll<HTMLElement>("[data-hidden-character]")].map(
      (mark) => mark.dataset.hiddenCharacter,
    );
  const name = (code: number) => `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;

  test.each([0x202e])(
    "U+%i is marked in each field of an approval, a trust request that shows its folder in the code font with why, Trust and Don't trust, and a secret request, whose label stays plain",
    async (code) => {
      const hidden = String.fromCodePoint(code);
      const subject = { kind: "command", command: `cat a${hidden}b` } as const;
      start([asking(approvalRequest("r1", { subject }))]);
      await open();
      expect(marked()).toEqual([name(code)]);
      cleanup();
      const folder = `/code/a${hidden}b\u200b`;
      const trust = start([asking({ ...trustRequest(), folder })]);
      const answer = vi.spyOn(trust.source, "answer");
      await open();
      expect(marked()).toEqual([name(code), "U+200B"]);
      const trustRegion = card("Trust this folder?");
      expect(trustRegion.querySelector("p.font-code")!.textContent).toBe(folder);
      expect(
        within(trustRegion).getByText("Its scripts run only in a trusted folder."),
      ).toBeTruthy();
      expect(buttonNames(trustRegion)).toEqual(["Don't trust", "Trust"]);
      const trustButton = within(trustRegion).getByRole("button", { name: "Trust" });
      expect(trustButton.className).toContain("bg-accent");
      await trust.user.click(trustButton);
      expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "trust", trusted: true });
      cleanup();
      const what = `**key**${hidden}`;
      start([asking({ ...secretRequest(), what, why: "Why\u200b" })]);
      await open();
      const region = card("Give Sample agent a secret?");
      expect(within(region).getByLabelText(what)).toBeTruthy();
      expect(marked()).toEqual([name(code), "U+200B"]);
      expect(region.querySelector("strong")).toBeNull();
    },
  );
});

describe("a question", () => {
  test("Pi confirmation keeps the message separate and Alt+2 chooses No only inside the card", async () => {
    const entry = asking({
      id: "r1",
      kind: "question",
      questions: [
        {
          header: null,
          text: "Proceed?\nFirst line\nSecond line",
          piDialog: { method: "confirm", titleLength: 8 },
          written: false,
          multiple: false,
          options: [
            { label: "Yes", description: null },
            { label: "No", description: null },
          ],
        },
      ],
    });
    const { user, source } = start([entry]);
    const send = vi.spyOn(source, "answer");
    await open();
    const region = within(queryCard()!);
    expect(region.getByText("Proceed?")).toBeTruthy();
    expect(region.getByText(/First line/).textContent).toBe("First line\nSecond line");
    const no = region.getByRole("radio", { name: /No/ });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "2", altKey: true });
    expect(no.getAttribute("aria-checked")).toBe("false");
    queryCard()!.focus();
    fireEvent.keyDown(queryCard()!, { key: "2", altKey: true });
    expect(no.getAttribute("aria-checked")).toBe("true");
    await user.click(region.getByRole("button", { name: "Send answer" }));
    expect(send).toHaveBeenCalledWith("a", "r1", {
      kind: "question",
      answers: [{ chosen: ["No"], written: null }],
    });
    await waitFor(() => expect(queryCard()).toBeNull());
    expect(await screen.findByText(/Proceed\? · No/)).toBeTruthy();
  });

  test("Pi editor starts with the prefill, preserves edits on refresh and sends line breaks", async () => {
    const entry = asking({
      id: "r1",
      kind: "question",
      questions: [
        {
          header: null,
          text: "🦈 Notes\nFirst\r\n\tdraft",
          piDialog: { method: "editor", titleLength: 8 },
          written: true,
          multiple: false,
          options: [],
        },
      ],
    });
    const { source, user } = start([entry]);
    const send = vi.spyOn(source, "answer");
    await open();
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
    expect(screen.getByText("🦈 Notes")).toBeTruthy();
    expect(field().value).toBe("First\n\tdraft");
    fireEvent.change(field(), { target: { value: "My\n\tdraft" } });
    act(() => source.put({ sessions: [{ ...entry, piStatus: ["Reading"] }] }));
    expect(field().value).toBe("My\n\tdraft");
    await user.click(screen.getByRole("button", { name: "Send answer" }));
    expect(send).toHaveBeenCalledWith("a", "r1", {
      kind: "question",
      answers: [{ chosen: [], written: "My\r\n\tdraft" }],
    });
  });

  test("Pi input uses its hint only as a placeholder and can send an explicit empty answer", async () => {
    const entry = asking({
      id: "r1",
      kind: "question",
      questions: [
        {
          header: null,
          text: "Name",
          piDialog: { method: "input", titleLength: 4, placeholder: "Your name" },
          written: true,
          multiple: false,
          options: [{ label: "Send empty answer", description: null }],
        },
      ],
    });
    const { source, user } = start([entry]);
    const send = vi.spyOn(source, "answer");
    await open();
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>("Your name").value).toBe("");
    await user.click(screen.getByRole("radio", { name: /Send empty answer/ }));
    await user.click(screen.getByRole("button", { name: "Send answer" }));
    expect(send).toHaveBeenCalledWith("a", "r1", {
      kind: "question",
      answers: [{ chosen: ["Send empty answer"], written: null }],
    });
    expect(await screen.findByText("Name · Send empty answer")).toBeTruthy();
  });

  test("shows each question with its text and options, and its header as a tooltip, named by its text, and Dismiss sends a dismissal", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Sample agent has 2 questions");
    expect(within(region).getByTitle("Scope").textContent).toBe("Which part first?");
    const radios = within(region).getByRole("radiogroup", { name: "Which part first?" });
    expect(within(radios).getAllByRole("radio")).toHaveLength(2);
    expect(within(region).getByText("The reconnect loop.")).toBeTruthy();
    const checks = within(region).getByRole("group", { name: "Which checks?" });
    expect(within(checks).getAllByRole("checkbox")).toHaveLength(2);
    expect(within(region).getAllByRole("textbox", { name: "Your answer" })).toHaveLength(1);
    expect(buttonNames(region)).toEqual(["Dismiss", "Send answers"]);
    await user.click(within(region).getByRole("button", { name: "Dismiss" }));
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "question", answers: null });
  });

  test.each([true, false])(
    "no picker when the server is old or the agent takes no files (%s)",
    async (old) => {
      const entry = asking(questionRequest());
      const { source } = start([entry]);
      if (!old)
        vi.spyOn(source, "listAgents").mockResolvedValue({
          ok: true,
          value: [{ ...agentWith(entry.agent, {}), name: entry.agentName }],
        });
      const status = {
        source: "server",
        machine: "studio",
        live: true,
        tooOld: false,
        state: {
          state: "connected",
          machine: "studio",
          features: old ? [] : [answerAttachmentsFeature],
        },
      } as unknown as ConnectionStatus;
      vi.spyOn(source, "getConnection").mockReturnValue(status);
      await open();
      expect(
        within(card("Sample agent has 2 questions")).queryByLabelText("Choose files or images"),
      ).toBeNull();
    },
  );

  function withFiles(request: Request = questionRequest()) {
    const status = {
      source: "server",
      machine: "cellar",
      live: true,
      tooOld: false,
      state: {
        state: "connected",
        connection: 1,
        machine: "cellar",
        features: [answerAttachmentsFeature],
      },
    } as unknown as ConnectionStatus;
    const { source, user } = start([asking(request)], status);
    const attachment = {
      name: "plan.txt",
      id: "plan",
      kind: "file" as const,
      size: 1,
      mediaType: null,
    };
    const file = Object.assign(new File(["x"], "plan.txt"), {
      arrayBuffer: async () => new Uint8Array([120]).buffer,
    });
    return { source, user, attachment, file };
  }

  test("folded questions exclude pending and failed uploads", async () => {
    const request = questionRequest();
    const [first, second] = request.questions;
    const { source, user, attachment, file } = withFiles({
      ...request,
      questions: [{ ...first, multiple: true, minItems: 2, maxItems: 2 }, second],
    });
    const upload = deferred<Outcome<typeof attachment>>();
    const started = vi.spyOn(source, "upload").mockReturnValue(upload.promise);
    await open();
    const region = within(card("Sample agent has 2 questions"));
    for (const name of [/Loop/, /Ports/, /Tests/]) {
      await user.click(region.getByRole("checkbox", { name }));
    }
    const send = region.getByRole("button", { name: "Send answers" });
    expect(send.getAttribute("aria-disabled")).toBe("false");
    fireEvent.drop(region.getByRole("textbox", { name: "Your answer" }), {
      dataTransfer: { files: [file] },
    });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    expect(send.getAttribute("aria-disabled")).toBe("true");
    const heading = region.getByRole("button", { name: "Sample agent has 2 questions" });
    await user.click(heading);
    expect(heading.textContent).toContain("1 of 2 answered");
    await act(async () => upload.resolve(failed("Upload failed")));
    expect(heading.textContent).toContain("1 of 2 answered");
  });

  test("an upload finishes in the message box when another device answers", async () => {
    const { source, user, attachment, file } = withFiles();
    const upload = deferred<Outcome<typeof attachment>>();
    const started = vi.spyOn(source, "upload").mockReturnValue(upload.promise);
    await open();
    const field = await screen.findByRole("textbox", { name: "Your answer" });
    await user.type(field, "Here");
    fireEvent.drop(field, { dataTransfer: { files: [file] } });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
      "Here",
    );
    expect(screen.getByText("plan.txt")).toBeTruthy();
    await act(async () => upload.resolve({ ok: true, value: attachment }));
    expect(draftFor("a", "cellar").read().chips).toMatchObject([
      { state: "ready", file: attachment },
    ]);
  });

  test("a local upload survives when another window submits the restored text", async () => {
    const { source, user, attachment, file } = withFiles();
    const upload = deferred<Outcome<typeof attachment>>();
    const started = vi.spyOn(source, "upload").mockReturnValue(upload.promise);
    await open();
    const field = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(field, "Here");
    await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
    fireEvent.drop(field, { dataTransfer: { files: [file] } });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    cleanup();
    const other = withFiles();
    await open();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" }).value).toBe(
      "Here",
    );
    await other.user.click(screen.getByRole("button", { name: "Send answers" }));
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    await act(async () => upload.resolve({ ok: true, value: attachment }));
    const box = draftFor("a", "cellar").read();
    expect(box.text).toBe("");
    expect(box.chips).toMatchObject([{ state: "ready", file: attachment }]);
  });

  test.each(["picker", "paste", "drop"])(
    "a file from %s stays with its answer after reopening and retrying",
    async (method) => {
      const { source, user, attachment, file } = withFiles();
      const written = method === "picker" ? "Here" : null;
      vi.spyOn(source, "upload").mockResolvedValue({ ok: true, value: attachment });
      await open();
      const before = within(card("Sample agent has 2 questions"));
      const input = await before.findByLabelText("Choose files or images");
      const field = before.getByRole("textbox", { name: "Your answer" });
      if (written) await user.type(field, written);
      const files = [file];
      if (method === "picker") fireEvent.change(input, { target: { files } });
      else if (method === "paste") fireEvent.paste(field, { clipboardData: { files } });
      else fireEvent.drop(field, { dataTransfer: { files } });
      await before.findByLabelText(/plan.txt, .*ready/);

      cleanup();
      const reopened = withFiles();
      const answer = vi.spyOn(reopened.source, "answer").mockResolvedValue(failed("Try again"));
      await open();
      const region = within(card("Sample agent has 2 questions"));
      await region.findByLabelText("Choose files or images");
      expect(region.getByText("plan.txt")).toBeTruthy();
      await reopened.user.click(region.getByRole("checkbox", { name: /Tests/ }));
      await reopened.user.click(region.getByRole("button", { name: "Send answers" }));
      expect(answer).toHaveBeenCalledWith("a", "r1", {
        kind: "question",
        answers: [
          { chosen: [], written, attachments: [attachment] },
          { chosen: ["Tests"], written: null },
        ],
      });
      expect(region.getByText("plan.txt")).toBeTruthy();
      await reopened.user.click(region.getByRole("button", { name: /Remove plan.txt/ }));
      expect(region.queryByText("plan.txt")).toBeNull();
    },
  );

  function answerWindow(
    { id, questions }: Extract<Request, { kind: "question" }> = questionRequest(),
  ) {
    const box = new Draft();
    const answer = new Answering(
      "cellar",
      "a",
      { id, seq: 1 },
      "p1",
      () => box,
      () => {},
    );
    const field = answer.fieldsFor(questions)[0]!;
    answer.restore(questions, false);
    const file = { name: "plan.txt", id: "plan", kind: "file" as const, size: 1, mediaType: null };
    const upload = () => field.update({ chips: [{ state: "ready", file, since: Date.now() }] });
    return { answer, field, box, upload };
  }

  test("an untouched or undone Pi prefill never becomes unsent writing when another device answers", () => {
    const editor: Request = {
      id: "r1",
      kind: "question",
      questions: [
        {
          header: null,
          text: "Notes\nFirst\r\ndraft",
          piDialog: { method: "editor", titleLength: 5 },
          multiple: false,
          written: true,
          options: [],
        },
      ],
    };
    const { answer, field, box } = answerWindow(editor);
    expect(answer.hasUnsentWriting).toBe(false);
    field.update({ text: "changed" });
    expect(answer.hasUnsentWriting).toBe(true);
    field.update({ text: "First\ndraft" });
    expect(answer.hasUnsentWriting).toBe(false);
    answer.close();
    expect(box.read().text).toBe("");
    const edited = answerWindow(editor);
    edited.field.update({ text: "Keep mine" });
    edited.answer.close();
    expect(edited.box.read().text).toBe("Keep mine");
    const other = answerWindow(editor);
    answerWindow(editor).upload();
    other.answer.close();
    expect(other.box.read().text).toBe("");
    expect(other.box.read().chips).toHaveLength(1);
  });

  test("reopening a cleared Pi editor leaves the draft empty", () => {
    const request: Request = {
      id: "r1",
      kind: "question",
      questions: [
        {
          header: null,
          text: "Notes\nPrefill",
          piDialog: { method: "editor", titleLength: 5 },
          multiple: false,
          written: true,
          options: [],
        },
      ],
    };
    const { field } = answerWindow(request);
    expect(field.read().text).toBe("Prefill");
    field.update({ text: "" });
    expect(answerWindow(request).field.read().text).toBe("");
  });

  test("different questions edited in two windows survive reopening", () => {
    const first = answerWindow();
    const second = answerWindow();
    first.field.update({ text: "Here" });
    second.answer.choose(questionRequest().questions[1]!, 1, [0]);
    expect(answerWindow().field.read().text).toBe("Here");
    first.field.update({ text: "Here too" });
    const reopened = answerWindow();
    expect(reopened.field.read().text).toBe("Here too");
    expect(reopened.answer.read().chosen[1]).toEqual([0]);
  });

  test("clearing different questions in two windows leaves no saved answer", () => {
    const first = answerWindow();
    const question = questionRequest().questions[1]!;
    first.field.update({ text: "Here" });
    first.answer.choose(question, 1, [0]);
    const second = answerWindow();
    first.field.update({ text: "" });
    second.answer.choose(question, 1, []);
    expect(answerWindow().answer.read().chosen).toEqual([]);
  });

  test("clearing text beside a file survives a change to another question", () => {
    const first = answerWindow();
    first.field.update({ text: "Here" });
    first.upload();
    answerWindow().answer.choose(questionRequest().questions[1]!, 1, [0]);
    first.field.update({ text: "" });
    expect(first.field.read().text).toBe("");
    expect(answerWindow().field.read().text).toBe("");
    first.field.remove(first.field.read().chips[0]!);
    expect(answerWindow().field.read().text).toBe("");
  });

  function failedSave(request = questionRequest()) {
    const first = answerWindow(request);
    const { field } = first;
    field.update({ text: "Here" });
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    field.update({ text: "Here too" });
    expect(answerWindow(request).field.read().text).toBe("Here");
    return first;
  }

  test("a failed save keeps the latest writing when the question closes", () => {
    const { answer, box } = failedSave();
    answer.close();
    expect(box.read().text).toBe("Here too");
  });

  test("a failed save keeps the latest writing when another window changes a choice", () => {
    const request = questionRequest();
    const question = request.questions[1]!;
    const later = { ...question, text: "Which checks next?" };
    request.questions.push(later);
    const { field, answer } = failedSave(request);
    answerWindow(request).answer.choose(question, 1, [0]);
    answer.choose(later, 2, [1]);
    expect(field.read().text).toBe("Here too");
    const reopened = answerWindow(request);
    expect(reopened.field.read().text).toBe("Here too");
    expect(reopened.answer.read().chosen).toEqual([[], [0], [1]]);
  });

  test("a failed save keeps an upload when another window changes a choice", () => {
    const first = answerWindow();
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    first.upload();
    answerWindow().answer.choose(questionRequest().questions[1]!, 1, [0]);
    first.field.update({ text: "Here" });
    expect(answerWindow().field.read().chips).toMatchObject([{ file: { id: "plan" } }]);
  });

  test("a radio choice replaces newer writing and the visible file together", () => {
    const first = answerWindow();
    first.field.update({ text: "First" });
    first.upload();
    answerWindow().field.update({ text: "Newer" });
    first.answer.choose(questionRequest().questions[0]!, 0, [0]);
    expect(first.field.read()).toMatchObject({ text: "", chips: [] });
    const reopened = answerWindow();
    expect(reopened.field.read()).toMatchObject({ text: "", chips: [] });
    expect(reopened.answer.read().chosen[0]).toEqual([0]);
  });

  function closedPage({ source, attachment }: ReturnType<typeof withFiles>, sent: boolean) {
    const attachments = sent ? [attachment] : [];
    const { id, ...details } = questionRequest();
    return vi.spyOn(source, "fetchTimeline").mockImplementation(async (_, before) => {
      if (before !== 2) return { items: [], hasOlder: false };
      return {
        items: [
          {
            id,
            kind: "request",
            request: id,
            details,
            time: T0,
            seq: 1,
            rev: 2,
            outcome: "answered",
            answers: [
              { chosen: [], written: "Phone", attachments },
              { chosen: ["Tests"], written: null },
            ],
          },
        ],
        hasOlder: false,
      };
    });
  }

  test("reopening outside the newest page leaves a sent answer file out of the box", async () => {
    answerWindow().upload();
    const other = withFiles();
    act(() => other.source.put({ sessions: [session("a", { state: "working" })] }));
    closedPage(other, true);
    await open();
    expect(unsentAnswerCount(other.source, "cellar")).toBe(0);
    expect(draftFor("a", "cellar").read().chips).toEqual([]);
  });

  test("reconnecting after a phone answer outside the newest page recovers the draft", async () => {
    const desktop = withFiles();
    const { source, user, file, attachment } = desktop;
    const subscriptions = vi.spyOn(source, "subscribeTimeline");
    vi.spyOn(source, "upload").mockResolvedValue({ ok: true, value: attachment });
    await open();
    const field = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(field, "Here");
    fireEvent.drop(field, { dataTransfer: { files: [file] } });
    await screen.findByLabelText(/plan.txt, .*ready/);
    const connected = source.getConnection();
    const connection = vi.spyOn(source, "getConnection");
    connection.mockReturnValue({ ...connected, live: false } as ConnectionStatus);
    act(() => source.put({ sessions: [asking(questionRequest())] }));
    const fetch = closedPage(desktop, false);
    connection.mockReturnValue(connected);
    await act(async () => {
      source.put({ sessions: [session("a", { state: "working" })] });
      for (const [, listener] of subscriptions.mock.calls)
        listener.reload({
          items: [{ id: "later", kind: "notice", time: T0, seq: 600, rev: 600, text: "Later" }],
          hasOlder: true,
        });
    });
    expect(fetch).toHaveBeenCalledWith("a", 2);
    expect(draftFor("a", "cellar").read()).toMatchObject({
      text: "Here",
      chips: [{ state: "ready", file: attachment }],
    });
  });

  test("clearing a stale window keeps newer writing and the uploaded file", () => {
    const first = answerWindow();
    first.field.update({ text: "First" });
    first.upload();
    answerWindow().field.update({ text: "Newer" });
    first.field.update({ text: "" });
    expect(answerWindow().field.read()).toMatchObject({
      text: "Newer",
      chips: [{ state: "ready", file: { id: "plan" } }],
    });
  });

  test("typing in a stale window keeps a removed file out of the answer", () => {
    const first = answerWindow();
    first.upload();
    const other = answerWindow();
    other.field.remove(other.field.read().chips[0]!);
    first.field.update({ text: "Here" });
    expect(answerWindow().field.read()).toMatchObject({ text: "Here", chips: [] });
  });

  test("a radio choice in a stale window moves the unseen file to the message box", () => {
    const first = answerWindow();
    answerWindow().upload();
    first.answer.choose(questionRequest().questions[0]!, 0, [0]);
    expect(first.field.read().chips).toEqual([]);
    expect(first.answer.read().chosen[0]).toEqual([0]);
    expect(first.box.read().chips).toMatchObject([{ state: "ready", file: { id: "plan" } }]);
  });

  test("two windows recover the same upload only once when the question closes", async () => {
    const { source, attachment, file } = withFiles();
    vi.spyOn(source, "upload").mockResolvedValue({ ok: true, value: attachment });
    await open();
    fireEvent.drop(screen.getByRole("textbox", { name: "Your answer" }), {
      dataTransfer: { files: [file] },
    });
    await screen.findByLabelText(/plan.txt, .*ready/);
    cleanup();
    const other = withFiles();
    await open();
    expect(screen.getByLabelText(/plan.txt, .*ready/)).toBeTruthy();
    await other.user.type(screen.getByRole("textbox", { name: "Your answer" }), "Here");
    const { id, ...details } = questionRequest();
    act(() => {
      source.write("a", {
        id,
        kind: "request",
        request: id,
        details,
        time: T0,
        outcome: "cancelled",
      });
    });
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    const box = draftFor("a", "cellar").read();
    expect(box.text).toBe("Here");
    expect(box.chips).toMatchObject([{ state: "ready", file: attachment }]);
  });

  test("a file sent by another window stays out of the message box", async () => {
    const { source, attachment, file } = withFiles();
    const local = { ...attachment, name: "notes.txt", id: "notes" };
    const upload = deferred<Outcome<typeof attachment>>();
    vi.spyOn(source, "upload")
      .mockResolvedValueOnce({ ok: true, value: attachment })
      .mockReturnValueOnce(upload.promise);
    await open();
    fireEvent.drop(screen.getByRole("textbox", { name: "Your answer" }), {
      dataTransfer: { files: [file, file] },
    });
    await screen.findByLabelText(/plan.txt, .*ready/);
    cleanup();
    const other = withFiles();
    const send = vi.spyOn(other.source, "answer").mockResolvedValue(done());
    await open();
    await other.user.click(screen.getByRole("checkbox", { name: /Tests/ }));
    await act(async () => upload.resolve({ ok: true, value: local }));
    await other.user.click(screen.getByRole("button", { name: "Send answers" }));
    expect(send).toHaveBeenCalledOnce();
    const { id, ...details } = questionRequest();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    act(() => {
      source.write("a", {
        id,
        kind: "request",
        request: id,
        details,
        time: T0,
        outcome: "answered",
        answers: [
          { chosen: [], written: null, attachments: [attachment] },
          { chosen: ["Tests"], written: null },
        ],
      });
    });
    expect(draftFor("a", "cellar").read().chips).toMatchObject([{ state: "ready", file: local }]);
  });

  test("editing in another window keeps an upload it has never seen", async () => {
    const { source, attachment, file } = withFiles();
    const upload = deferred<Outcome<typeof attachment>>();
    const started = vi.spyOn(source, "upload").mockReturnValue(upload.promise);
    await open();
    fireEvent.drop(screen.getByRole("textbox", { name: "Your answer" }), {
      dataTransfer: { files: [file] },
    });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    cleanup();
    const other = withFiles();
    await open();
    await act(async () => upload.resolve({ ok: true, value: attachment }));
    await other.user.click(screen.getByRole("checkbox", { name: /Tests/ }));
    cleanup();
    withFiles();
    await open();
    expect(screen.getByLabelText(/plan.txt, .*ready/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: /Tests/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  test("a failed upload leaves no placeholder when the answer reopens", async () => {
    const { source, user, file, attachment } = withFiles();
    vi.spyOn(source, "upload")
      .mockResolvedValueOnce(failed("Upload failed"))
      .mockResolvedValueOnce({ ok: true, value: { ...attachment, name: "notes.txt" } });
    await open();
    const field = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(field, "Here");
    fireEvent.drop(field, { dataTransfer: { files: [file, file] } });
    await screen.findByLabelText(/plan.txt, .*failed/);
    await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
    cleanup();
    withFiles();
    await open();
    expect(screen.getByLabelText(/notes.txt, .*ready/)).toBeTruthy();
    expect(screen.queryByText("plan.txt")).toBeNull();
    expect(screen.queryByLabelText("Upload failed")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Send answers" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  test("an expired upload must be removed before sending the restored text", async () => {
    const { source, user, attachment, file } = withFiles();
    vi.spyOn(source, "upload").mockResolvedValue({ ok: true, value: attachment });
    await open();
    const field = screen.getByRole("textbox", { name: "Your answer" });
    await user.type(field, "Here");
    fireEvent.drop(field, { dataTransfer: { files: [file] } });
    await screen.findByLabelText(/plan.txt, .*ready/);
    await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
    cleanup();
    vi.setSystemTime(Date.now() + pendingAttachmentKeepMs);
    const reopened = withFiles();
    await open();
    expect(screen.getByText(/Remove this attachment and add it again/)).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send answers" });
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await reopened.user.click(screen.getByRole("button", { name: /Remove plan.txt/ }));
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
  });

  test("exactly two choices include a written answer", async () => {
    const question = {
      text: "Choose exactly 2. A written answer counts as one. other",
      header: null,
      multiple: true,
      written: true,
      minItems: 2,
      maxItems: 2,
      options: [
        { label: "A", description: null },
        { label: "B", description: null },
      ] as const,
    };
    const { user } = start([asking({ ...questionRequest(), questions: [question] })]);
    await open();
    const region = within(card("Sample agent has a question"));
    const send = region.getByRole("button", { name: "Send answer" });
    await user.click(region.getByRole("checkbox", { name: "A" }));
    expect(send.getAttribute("aria-disabled")).toBe("true");
    const written = region.getByRole("textbox", { name: "Your answer" });
    await user.type(written, "extra");
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    await user.click(region.getByRole("checkbox", { name: "B" }));
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.clear(written);
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    expect(region.getByText(question.text).parentElement?.textContent).toBe(question.text);
  });

  test("Send answers is enabled only when every question is answered, and sends the answers", async () => {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Sample agent has 2 questions");
    const send = within(region).getByRole("button", { name: "Send answers" });
    expect(send.getAttribute("aria-disabled") ?? String(send.hasAttribute("disabled"))).toBe(
      "true",
    );
    await user.click(within(region).getByRole("textbox", { name: "Your answer" }));
    await user.paste("Ports first");
    expect(send.getAttribute("aria-disabled")).toBe("true");
    await user.click(within(region).getByRole("checkbox", { name: /Tests/ }));
    await user.click(within(region).getByRole("checkbox", { name: /Lint/ }));
    expect(send.getAttribute("aria-disabled")).not.toBe("true");
    await user.click(send);
    expect(answer).toHaveBeenCalledWith("a", "r1", {
      kind: "question",
      answers: [
        { chosen: [], written: "Ports first" },
        { chosen: ["Tests", "Lint"], written: null },
      ],
    });
  });
});

describe("a secret", () => {
  const field = () => screen.getByLabelText<HTMLInputElement>("API key for staging");
  const button = (name: string) =>
    within(card("Give Sample agent a secret?")).getByRole("button", { name });
  const editValue = (value: string) => fireEvent.change(field(), { target: { value } });
  const disabled = () => button("Provide").getAttribute("aria-disabled") === "true";
  const feedback = () => document.getElementById(field().getAttribute("aria-describedby")!)!;
  const cleared = (input: HTMLInputElement) => {
    expect(input.value === "").toBe(true);
    expect(input.type).toBe("password");
  };

  test.each([true, false])(
    "an MCP key stays private when saving or declining (save %s)",
    async (save) => {
      const mcp = { name: "notes", variable: "NOTES_KEY", scope: "project" as const };
      const { source, user } = start([
        asking({
          ...secretRequest(),
          mcp,
          why: "The program notes-reader receives NOTES_KEY for the current folder.",
        }),
      ]);
      const answer = vi.spyOn(source, "answer");
      await open();
      const region = card("Save NOTES_KEY for notes?");
      const input = within(region).getByLabelText<HTMLInputElement>("NOTES_KEY");
      const submit = within(region).getByRole("button", { name: "Save key" });
      expect(region.textContent).toContain("notes-reader");
      expect(region.textContent).toContain("The agent never receives it");
      expect(input.type).toBe("password");
      for (const value of ["abc", "abcd\u0001", "🐋".repeat(2049)]) {
        fireEvent.change(input, { target: { value } });
        expect(submit.getAttribute("aria-disabled")).toBe("true");
      }
      fireEvent.change(input, { target: { value: "sample-notes-key" } });
      await user.click(within(region).getByRole("button", { name: "Show" }));
      expect(input.type).toBe("text");
      if (save) await user.type(input, "{Enter}");
      else await user.click(within(region).getByRole("button", { name: "Decline" }));
      cleared(input);
      expect(answer).toHaveBeenCalledWith("a", "r1", {
        kind: "secret",
        value: save ? "sample-notes-key" : null,
      });
      await waitFor(() => expect(queryCard()).toBeNull());
      await waitFor(() =>
        expect(document.body.textContent).toContain(
          save ? "NOTES_KEY saved privately" : "NOTES_KEY declined",
        ),
      );
      expect(document.body.textContent).not.toContain("You gave a secret");
      expect(JSON.stringify((await source.fetchTimeline("a")).items)).not.toContain(
        "sample-notes-key",
      );
    },
  );

  test("a hidden null character makes the secret invalid and explains how to retry", async () => {
    start([asking(secretRequest())]);
    await open();
    editValue("sample\0value");
    expect(disabled()).toBe(true);
    expect(feedback().textContent).toBe(
      "The secret contains a hidden null character. Clear the field and type the secret again.",
    );
  });

  test("paste checks internal and trailing line breaks before insertion", async () => {
    start([asking(secretRequest())]);
    await open();
    const input = field();
    const insert = (value: string) => {
      expect(fireEvent.paste(input, { clipboardData: { getData: () => value } })).toBe(false);
    };
    for (const br of ["\n", "\r\n", "\r"]) {
      editValue("test-218");
      input.setSelectionRange(4, 5);
      insert("ab" + br + "cd");
      expect(input.value === "test-218").toBe(true);
      expect(feedback().textContent).toBe("A secret of several lines cannot be given here");
      insert(" 🐳 " + br + br);
      expect(input.value === "test 🐳 218").toBe(true);
      expect(feedback().textContent).toBe("The line break at the end was left out");
      editValue("edited");
      expect(feedback().textContent).toBe("");
    }
  });

  test("Provide clears and masks before sending, waits for the directory, and never stores the value", async () => {
    const writes = vi.spyOn(Storage.prototype, "setItem");
    onTestFinished(() => writes.mockRestore());
    const { source, user } = start([asking(secretRequest()), session("b")]);
    await open();
    const input = field();
    const invented = "  🐳 sample  ";
    editValue(invented);
    await user.click(button("Show"));
    const answer = vi
      .spyOn(source, "answer")
      .mockImplementation(async (_session, _request, given) => {
        cleared(input);
        expect(given.kind === "secret" && given.value === invented).toBe(true);
        return { ok: true, value: undefined };
      });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(answer.mock.calls.length).toBe(0);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => {
      await Promise.resolve();
    });
    cleared(input);
    cleared(field());
    expect(field().disabled).toBe(true);
    for (const name of ["Provide", "Decline", "Show"]) {
      expect(button(name).getAttribute("aria-disabled")).toBe("true");
      await user.click(button(name));
    }
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(answer.mock.calls.length).toBe(1);
    expect(
      JSON.stringify([
        localStorage,
        source.getState(),
        location.href,
        document.body.innerHTML,
      ]).includes(invented),
    ).toBe(false);
    await open("b");
    await open();
    cleared(field());
    expect(field().disabled).toBe(true);
    await user.click(button("Decline"));
    expect(answer.mock.calls.length).toBe(1);
    expect(JSON.stringify([writes.mock.calls, localStorage])).not.toContain(invented);
    ask(source, asking(secretRequest("r2")));
    await waitFor(() => expect(field().disabled).toBe(false));
    cleared(field());
  });

  test("a failed answer needs fresh input, and Decline still sends a refusal", async () => {
    const { source, user } = start([asking(secretRequest())]);
    await open();
    const message = "The server refused.";
    const answer = vi
      .spyOn(source, "answer")
      .mockResolvedValue({ ok: false, failure: { message } });
    editValue("temporary-218");
    await user.click(button("Show"));
    await user.dblClick(button("Provide"));
    expect(await screen.findByText(message)).toBeTruthy();
    cleared(field());
    expect(disabled()).toBe(true);
    expect(field().disabled).toBe(false);
    expect(button("Decline").getAttribute("aria-disabled")).not.toBe("true");
    expect(answer.mock.calls.length).toBe(1);
    editValue("replacement-218");
    expect(disabled()).toBe(false);
    await user.click(button("Decline"));
    expect(answer).toHaveBeenLastCalledWith("a", "r1", { kind: "secret", value: null });
  });

  test("shows what is asked and why in a password field that shows and hides, and Enter provides the value, which is then in no element", async () => {
    const { user, source } = start([asking(secretRequest())]);
    const answer = vi.spyOn(source, "answer");
    await open();
    const region = card("Give Sample agent a secret?");
    expect(within(region).queryByText("Secret")).toBeNull();
    expect(within(region).getByText("To read health checks.")).toBeTruthy();
    const input = within(region).getByLabelText<HTMLInputElement>("API key for staging");
    expect(input.type).toBe("password");
    expect(input.getAttribute("spellcheck")).toBe("false");
    expect(input.getAttribute("autocomplete")).toBe("off");
    await user.click(within(region).getByRole("button", { name: "Show" }));
    expect(input.type).toBe("text");
    await user.click(within(region).getByRole("button", { name: "Hide" }));
    expect(input.type).toBe("password");
    const provide = within(region).getByRole("button", { name: "Provide" });
    expect(provide.getAttribute("aria-disabled")).toBe("true");
    await user.click(input);
    await user.paste("hunter2-key");
    expect(provide.getAttribute("aria-disabled")).not.toBe("true");
    await user.type(input, "{Enter}");
    expect(answer).toHaveBeenCalledWith("a", "r1", { kind: "secret", value: "hunter2-key" });
    expect(document.body.innerHTML).not.toContain("hunter2");
    for (const element of document.querySelectorAll("input, textarea")) {
      expect((element as HTMLInputElement).value).not.toContain("hunter2");
    }
    await waitFor(() => expect(queryCard()).toBeNull());
    expect(document.body.innerHTML).not.toContain("hunter2");
    expect(JSON.stringify((await source.fetchTimeline("a")).items)).not.toContain("hunter2");
  });
});

describe("answering", () => {
  test("returning to an answer in flight cannot submit it twice", async () => {
    const { user, source } = start([asking(approvalRequest()), asking(trustRequest(), "b")]);
    const { spy, release } = holdAnswers(source);
    await open();
    const deny = () => within(card("Run this command?")).getByRole("button", { name: "Deny" });
    await user.click(deny());
    await user.click(screen.getByRole("button", { name: "Next request" }));
    expect(card("Trust this folder?")).toBeTruthy();
    act(goBack);
    await screen.findByRole("region", { name: "Run this command?" });
    expect(deny().getAttribute("aria-busy")).toBe("true");
    await user.click(deny());
    expect(spy).toHaveBeenCalledTimes(1);
    await release();
    expect(queryCard()).toBeNull();
  });

  test("Deny sends a refusal, every button is busy and in the tab order while it is on its way, the clicked one shows a pending clock, and focus then moves to the composer", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    const { spy, release } = holdAnswers(source);
    await open();
    const region = card("Run this command?");
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    expect(spy).toHaveBeenCalledWith("a", "r1", { kind: "approval", choice: "deny" });
    const choices = ["Allow", "Deny"].map((name) => within(region).getByRole("button", { name }));
    for (const button of choices) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(button.tabIndex).toBe(0);
    }
    expect(choices[1]!.querySelector("[data-pending]")).not.toBeNull();
    expect(choices[0]!.querySelector("[data-pending]")).toBeNull();
    expect(queryCard()).not.toBeNull();
    await release();
    expect(queryCard()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });
});

describe("other sessions waiting", () => {
  test.each(["button", "command"])(
    "the %s visits every waiting session in time order and wraps without answering",
    async (path) => {
      const { user, source } = start([
        asking(questionRequest(), "a", T0 - 2 * minute),
        asking(trustRequest(), "b", T0 - minute),
        asking(approvalRequest(), "c", T0 - 3 * minute),
        session("d"),
      ]);
      const answer = vi.spyOn(source, "answer");
      await open("d");
      if (path === "command") act(toggleSidebar);
      const advance = async (title: string) => {
        if (path === "button") {
          await user.click(screen.getByRole("button", { name: "Next request" }));
        } else {
          await user.keyboard("{Control>}k{/Control}");
          const menu = within(await screen.findByRole("dialog", { name: "Command palette" }));
          await waitFor(() => expect(document.activeElement).toBe(menu.getByRole("combobox")));
          await user.paste("> next request");
          await user.keyboard("{Enter}");
        }
        await waitFor(() => expect(document.activeElement).toBe(card(title)));
        const next = screen.getByRole("button", {
          name: "Next request",
          description: "2 other sessions waiting",
        });
        if (path === "command") expect(next.title).toContain("next request in time order");
      };
      const first = screen.getByRole("button", {
        name: "Next request",
        description: "3 other sessions waiting",
      });
      if (path === "command") expect(first.title).toContain("oldest request");
      await advance("Run this command?");
      await user.keyboard("{Enter}");
      expect(document.activeElement).toBe(card("Run this command?"));
      await user.tab();
      expect(document.activeElement).toBe(
        within(card("Run this command?")).getByRole("button", { name: "Run this command?" }),
      );
      await advance("Sample agent has 2 questions");
      await advance("Trust this folder?");
      await advance("Run this command?");
      expect(answer).not.toHaveBeenCalled();
    },
  );

  test("counts the other sessions and wraps from the newest request to the oldest", async () => {
    const { user, source } = start([
      asking(approvalRequest("r1"), "a", T0 - minute),
      asking(trustRequest("r2"), "b", T0 - 5 * minute),
      asking(secretRequest("r3"), "c", T0 - 10 * minute),
      session("d"),
    ]);
    await open("a");
    const region = card("Run this command?");
    expect(within(region).queryByRole("button", { name: "Next request" })).toBeNull();
    const others = screen.getByRole("button", {
      name: "Next request",
      description: "2 other sessions waiting",
    });
    await user.click(others);
    expect(card("Give Sample agent a secret?")).toBeTruthy();
    act(() => source.remove({ sessions: ["b"] }));
    expect(
      screen.getByRole("button", { name: "Next request", description: "1 other session waiting" }),
    ).toBeTruthy();
    act(() => source.remove({ sessions: ["a"] }));
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
  });

  test("reopening the app restores choices, writing and instructions until confirmed", async () => {
    const sessions = () => [asking(questionRequest()), asking(approvalRequest(), "b")];
    const { user } = start(sessions());
    const field = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
    const tests = () => screen.getByRole("checkbox", { name: /Tests/ });
    await open();
    await user.type(field("Your answer"), "Ports first");
    await user.click(tests());
    await open("b");
    await user.type(field("What to do instead"), "Run lint");
    cleanup();
    const reopened = start(sessions());
    await open();
    expect(field("Your answer").value).toBe("Ports first");
    expect(tests().getAttribute("aria-checked")).toBe("true");
    await reopened.user.click(screen.getByRole("button", { name: "Send answers" }));
    await open("b");
    expect(field("What to do instead").value).toBe("Run lint");
    act(() => reopened.source.put({ sessions: [session("b")] }));
    expect(field("Message").value).toBe("Run lint");
    cleanup();
    start(sessions());
    await open();
    expect(field("Your answer").value).toBe("");
    expect(tests().getAttribute("aria-checked")).toBe("false");
    await open("b");
    expect(field("What to do instead").value).toBe("");
  });

  test.each(["submit", "close"])(
    "older instructions never replace a newer edit on %s",
    async (action) => {
      const first = start([asking(approvalRequest())]);
      const field = () =>
        screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" });
      await open();
      await first.user.type(field(), "Run");
      cleanup();
      const second = start([asking(approvalRequest())]);
      await open();
      await second.user.type(field(), " lint");
      cleanup();
      if (action === "submit") {
        const { user } = renderApp({ source: first.source });
        await open();
        expect(field().value).toBe("Run");
        await user.click(screen.getByRole("button", { name: "Send" }));
      } else act(() => first.source.put({ sessions: [session("a")] }));
      expect(draftFor("a", "local").read().text).toBe("Run lint");
      act(() => second.source.put({ sessions: [session("a")] }));
      expect(draftFor("a", "local").read().text).toBe("Run lint");
    },
  );

  test("submitting removes the saved copy and a failure restores it", async () => {
    const { user, source } = start([asking(approvalRequest())]);
    await open();
    const reply = deferred<Outcome<void>>();
    vi.spyOn(source, "answer").mockReturnValue(reply.promise);
    await user.type(screen.getByRole("textbox", { name: "What to do instead" }), "Lint{Enter}");
    cleanup();
    const other = createMockSource(
      { projects: [project("p1")], sessions: [asking(approvalRequest())] },
      quietAgent,
    );
    expect(unsentAnswerCount(other, "local")).toBe(0);
    await act(async () => reply.resolve(failed("Try again")));
    expect(unsentAnswerCount(other, "local")).toBe(1);
    start([asking(approvalRequest())]);
    await open();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" }).value,
    ).toBe("Lint");
  });

  test("a missing project drops its saved answer on reopening", async () => {
    const { user } = start([asking(questionRequest())]);
    await open();
    await user.type(screen.getByRole("textbox", { name: "Your answer" }), "Ports first");
    cleanup();
    const source = createMockSource({ projects: [project("p2")], sessions: [] }, quietAgent);
    expect(unsentAnswerCount(source, "local")).toBe(1);
    renderApp({ source });
    expect(unsentAnswerCount(source, "local")).toBe(0);
  });

  test("reopening keeps a choice without writing in its own session", async () => {
    const sessions = () => [asking(questionRequest()), asking(questionRequest(), "b")];
    const { user } = start(sessions());
    const tests = () => screen.getByRole("checkbox", { name: /Tests/ });
    await open();
    await user.click(tests());
    cleanup();
    const reopened = start(sessions());
    expect(unsentAnswerCount(reopened.source, "local")).toBe(1);
    await open("b");
    expect(tests().getAttribute("aria-checked")).toBe("false");
    await open();
    expect(tests().getAttribute("aria-checked")).toBe("true");
  });

  test.each(["changed", "closed"])(
    "reopening after the question %s recovers the writing once",
    async (how) => {
      const { user } = start([asking(questionRequest())]);
      await open();
      await user.type(screen.getByRole("textbox", { name: "Your answer" }), "Ports first");
      await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
      cleanup();
      const changed = questionRequest();
      changed.questions[1].options.reverse();
      start([how === "changed" ? asking(changed) : session("a")]);
      await open();
      if (how === "changed") {
        expect(
          screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" }).value,
        ).toBe("");
        expect(screen.getByRole("checkbox", { name: /Tests/ }).getAttribute("aria-checked")).toBe(
          "false",
        );
      }
      const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
      await waitFor(() => expect(message().value).toBe("Ports first"));
      cleanup();
      start([session("a")]);
      await open();
      expect(message().value).toBe("Ports first");
    },
  );

  test("opening another request keeps the question and message drafts with their session until the request closes", async () => {
    const { user, source } = start([
      asking(questionRequest(), "a"),
      asking(questionRequest(), "b"),
    ]);
    const answer = vi.spyOn(source, "answer");
    const written = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
    const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const tests = () => screen.getByRole("checkbox", { name: /Tests/ });
    await open();
    await user.type(message(), "Follow up");
    await user.type(written(), "Ports first");
    await user.click(tests());
    await user.click(screen.getByRole("button", { name: "Next request" }));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "b" });
    expect(written().value).toBe("");
    expect(message().value).toBe("");
    expect(document.activeElement).toBe(card("Sample agent has 2 questions"));
    act(goBack);
    await screen.findByRole("textbox", { name: "Your answer" });
    expect(written().value).toBe("Ports first");
    expect(tests().getAttribute("aria-checked")).toBe("true");
    expect(message().value).toBe("Follow up");
    expect(answer).not.toHaveBeenCalled();
    await open("b");
    act(() => source.put({ sessions: [session("a")] }));
    ask(source, asking(questionRequest(), "a"));
    await open("a");
    expect(written().value).toBe("");
    expect(tests().getAttribute("aria-checked")).toBe("false");
  });

  test("when the sidebar is hidden the title bar keeps one control and the command still works after answering", async () => {
    const { user, source } = start([asking(secretRequest(), "a"), asking(approvalRequest(), "b")]);
    const answer = vi.spyOn(source, "answer");
    await open();
    act(toggleSidebar);
    const field = () => screen.getByLabelText<HTMLInputElement>("API key for staging");
    const original = field();
    await user.type(original, "sample-value");
    const next = screen.getByRole("button", { name: "Next request" });
    expect(screen.getByRole("main").contains(next)).toBe(true);
    expect(card("Give Sample agent a secret?").contains(next)).toBe(false);
    await user.click(next);
    expect(original.value).toBe("");
    expect(answer).not.toHaveBeenCalled();
    await user.click(within(card("Run this command?")).getByRole("button", { name: "Deny" }));
    expect(queryCard()).toBeNull();
    expect(screen.getByRole("button", { name: "Next request" })).toBe(next);
    await user.keyboard("{Control>}k{/Control}");
    const menu = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await waitFor(() => expect(document.activeElement).toBe(menu.getByRole("combobox")));
    await user.paste("> next secret");
    expect(menu.getByRole("option", { name: /^Next request/ })).toBeTruthy();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(card("Give Sample agent a secret?")));
    expect(field().value).toBe("");
    expect(answer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Next request" })).toBeNull();
  });
});

describe("announcements", () => {
  const liveText = () =>
    [...document.querySelectorAll('[data-view="session"] > div > [aria-live="polite"]')]
      .map((region) => region.textContent)
      .join("");

  test("a request arriving for the open session is announced by its kind", async () => {
    const words: Array<[Request, string]> = [
      [approvalRequest("r1"), "Approval needed"],
      [questionRequest("r2"), "Question from the agent"],
      [secretRequest("r3"), "Secret requested"],
      [trustRequest("r4"), "Trust needed"],
    ];
    const { source } = start([session("a", { state: "working" })]);
    await open();
    expect(liveText()).toBe("");
    for (const [request, text] of words) {
      ask(source, asking(request));
      expect(liveText()).toContain(text);
    }
  });
});

describe("loading the request", () => {
  function holdDetails(source: ReturnType<typeof start>["source"]) {
    const real = source.requestDetails.bind(source);
    const held: Array<() => Promise<void>> = [];
    const spy = vi.spyOn(source, "requestDetails").mockImplementation(
      (session, request) =>
        new Promise<Outcome<Request>>((resolve) => {
          held.push(() => real(session, request).then(resolve));
        }),
    );
    return {
      spy,
      release: () =>
        act(async () => {
          await Promise.all(held.splice(0).map((go) => go()));
        }),
    };
  }

  const withoutItem = () => {
    const request = approvalRequest();
    const source = createMockSource(
      { projects: [project("p1")], sessions: [asking(request)], timelines: { a: [] } },
      quietAgent,
    );
    source.requestDetails = async () => ({ ok: true, value: request });
    return { ...renderApp({ source }), source };
  };

  const failedLoad = (message: string): Outcome<Request> => ({ ok: false, failure: { message } });

  test("when the conversation does not hold the request, shows a polite loading line until the details arrive, asking once", async () => {
    const { source } = withoutItem();
    const { spy, release } = holdDetails(source);
    await act(async () => {
      showView({ kind: "session", id: "a" });
    });
    const region = screen.getByRole("region", { name: "Approval needed" });
    const line = within(region).getByText("Loading the request…").closest("[role=status]")!;
    expect(line).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Allow" })).toBeNull();
    await release();
    expect(card("Run this command?")).toBeTruthy();
    expect(loading()).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("a", "r1");
  });

  test("shows the failure and Try again, which loads the request; Stop still works", async () => {
    const { user, source } = withoutItem();
    vi.spyOn(source, "requestDetails").mockResolvedValueOnce(failedLoad("The connection dropped."));
    const stop = vi.spyOn(source, "stop").mockResolvedValue({ ok: true, value: undefined });
    await open();
    const region = card("Approval needed");
    const line = within(region).getByText("The connection dropped.").closest("[role=status]")!;
    expect(line).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledWith("a");
    await user.click(within(region).getByRole("button", { name: "Try again" }));
    await screen.findByRole("region", { name: "Run this command?" });
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("a failed answer", () => {
  test("shows its message above the buttons, announced, with the buttons enabled again, except after request_closed until the source reports another request", async () => {
    const { user, source } = start([asking(approvalRequest("r1"))]);
    vi.spyOn(source, "answer")
      .mockResolvedValueOnce({
        ok: false,
        failure: { message: "The server refused.", code: errorCode.invalidParams },
      })
      .mockResolvedValue({
        ok: false,
        failure: { message: requestClosedText, code: errorCode.requestClosed },
      });
    await open();
    const region = card("Run this command?");
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    const alert = await within(region).findByRole("alert");
    expect(alert.textContent).toBe("The server refused.");
    expect(
      alert.compareDocumentPosition(within(region).getByRole("button", { name: "Deny" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const name of ["Allow", "Deny"]) {
      expect(within(region).getByRole("button", { name }).getAttribute("aria-disabled")).not.toBe(
        "true",
      );
    }
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(within(region).getByRole("alert").textContent).toBe(requestClosedText),
    );
    for (const name of ["Allow", "Deny"]) {
      const button = within(region).getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(button.getAttribute("aria-busy")).toBeNull();
    }
    act(() => source.put({ sessions: [asking(approvalRequest("r1"), "a", T0)] }));
    expect(
      within(card("Run this command?"))
        .getByRole("button", { name: "Deny" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    ask(
      source,
      asking(approvalRequest("r2", { subject: { kind: "command", command: "pnpm build" } })),
    );
    await screen.findByText("pnpm build");
    const next = card("Run this command?");
    expect(
      within(next).getByRole("button", { name: "Deny" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(screen.queryByText(requestClosedText)).toBeNull();
  });
});

describe("several requests", () => {
  test("show the oldest, then the next once the source reports it", async () => {
    const first = approvalRequest("r1");
    const second = approvalRequest("r2", { subject: { kind: "command", command: "pnpm build" } });
    const entry = asking(first);
    const { source } = start([entry]);
    source.write("a", openItem(second));
    await open();
    expect(card("Run this command?")).toBeTruthy();
    expect(screen.queryByText("pnpm build")).toBeNull();
    expect(screen.getAllByText("Waiting for you")).toHaveLength(2);
    source.write("a", {
      ...openItem(first),
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    } as never);
    const next = needing("a", "approval", T0, {}, second, 2);
    act(() => source.put({ sessions: [next] }));
    await screen.findByText("pnpm build");
    const region = card("Run this command?");
    expect(
      within(region).getByRole("button", { name: "Deny" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});

test("folds to what is asked and stays folded in another session and back", async () => {
  const { user } = start([asking(approvalRequest()), session("b")]);
  await open();
  const heading = () =>
    within(card("Run this command?")).getByRole("button", { name: /^Run this command/ });
  expect(heading().getAttribute("aria-expanded")).toBe("true");
  await user.click(heading());
  expect(heading().getAttribute("aria-expanded")).toBe("false");
  expect(heading().textContent).toBe("Run this command?pnpm test");
  await open("b");
  await open();
  expect(heading().getAttribute("aria-expanded")).toBe("false");
});

test("a folded question says how many answers it has", async () => {
  const { user } = start([asking(questionRequest())]);
  await open();
  await user.type(screen.getByRole("textbox", { name: "Your answer" }), "Ports first");
  const heading = screen.getByRole("button", { name: "Sample agent has 2 questions" });
  await user.click(heading);
  expect(heading.textContent).toContain("1 of 2 answered");
  await user.click(heading);
  expect(screen.getByRole("textbox", { name: "Your answer" })).toHaveProperty(
    "value",
    "Ports first",
  );
});

test("a single question that is folded says what is asked", async () => {
  const request = questionRequest();
  const [first] = request.questions;
  const { user } = start([asking({ ...request, questions: [first] })]);
  await open();
  const heading = screen.getByRole("button", { name: "Sample agent has a question" });
  await user.click(heading);
  expect(heading.textContent).toContain(first.text);
});

test("folding clears a secret that was not given", async () => {
  const { user } = start([asking(secretRequest())]);
  await open();
  await user.type(screen.getByLabelText("API key for staging"), "sample-value");
  const heading = screen.getByRole("button", { name: "Give Sample agent a secret?" });
  await user.click(heading);
  expect(document.querySelector("[data-request-card] input")).toHaveProperty("value", "");
  await user.click(heading);
  expect(screen.getByLabelText("API key for staging")).toHaveProperty("value", "");
});

async function asked(
  request: Request = questionRequest(),
  title = "Sample agent has 2 questions",
  name = "Your answer",
) {
  const ticks = new Set<() => void>();
  const dictation = createMockDictationSource({
    pieces: ["Ports first"],
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: {
      start: async () => async () => {},
      inputs: async () => [],
      watchInputs: () => () => {},
    },
  });
  const entry = asking(request);
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [entry],
      timelines: { a: [openItem(request)] },
    },
    quietAgent,
  );
  const answer = vi.spyOn(source, "answer");
  const { user } = renderApp({ source, dictation });
  await open();
  const region = within(card(title));
  const tick = () =>
    act(async () => {
      for (let turn = 0; turn < 3; turn++) for (const run of ticks) run();
    });
  const field = region.getByRole<HTMLTextAreaElement>("textbox", { name });
  const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  return { user, source, answer, region, tick, field, message };
}

describe("dictating an answer", () => {
  test("Cancel restores the choice displaced by speech and choosing again ends dictation", async () => {
    const { user, region, tick, field, answer } = await asked();
    const choice = region.getByRole("radio", { name: /Loop/ });
    await user.click(choice);
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await tick();
    expect(field.value).toBe("Ports first");
    expect(choice.getAttribute("aria-checked")).toBe("false");
    await user.click(region.getByRole("button", { name: "Cancel dictation" }));
    expect(field.value).toBe("");
    expect(choice.getAttribute("aria-checked")).toBe("true");
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await tick();
    await user.click(choice);
    expect(region.queryByRole("button", { name: "Stop dictation" })).toBeNull();
    expect(field.value).toBe("");
    expect(choice.getAttribute("aria-checked")).toBe("true");
    expect(answer).not.toHaveBeenCalled();
  });

  test("can be stopped while the computer is away", async () => {
    const { user, source, region } = await asked();
    await user.click(region.getByRole("button", { name: "Dictate" }));
    vi.spyOn(source, "getConnection").mockReturnValue({
      source: "server",
      state: {
        state: "unavailable",
        message: "Gone",
        connectedBefore: true,
        socket: "",
        machine: "local",
      },
      machine: "test machine",
      live: false,
      tooOld: false,
    });
    act(() => source.put({ sessions: [asking(questionRequest())] }));
    await user.click(region.getByRole("button", { name: "Stop dictation" }));
    expect(region.queryByRole("button", { name: "Stop dictation" })).toBeNull();
  });

  test("after coming back the next words follow what was typed in the answer", async () => {
    const { user, region, tick, field } = await asked();
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await user.type(field, "Check");
    await act(async () => showView({ kind: "usage" }));
    expect(field.isConnected).toBe(false);
    await act(async () => goBack());
    await tick();
    const back = await screen.findByDisplayValue<HTMLTextAreaElement>(/Ports first/);
    expect(back.value).toBe("Check Ports first");
  });

  test("Cancel restores the choice after a correction too, once the field is empty", async () => {
    const { user, region, tick, field } = await asked();
    const choice = region.getByRole("radio", { name: /Loop/ });
    await user.click(choice);
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await tick();
    fireEvent.change(field, { target: { value: "Ports first!" } });
    fireEvent.change(field, { target: { value: "Ports first" } });
    expect(choice.getAttribute("aria-checked")).toBe("false");
    fireEvent.change(field, { target: { value: "" } });
    await user.click(region.getByRole("button", { name: "Cancel dictation" }));
    expect(field.value).toBe("");
    expect(choice.getAttribute("aria-checked")).toBe("true");
  });

  test("an overlong piece keeps the edited answer and stops pending delivery", async () => {
    const { user, answer, region, tick, field } = await asked(
      approvalRequest(),
      "Run this command?",
      "What to do instead",
    );
    await user.click(region.getByRole("button", { name: "Dictate" }));
    const typed = "m".repeat(maxWrittenLength);
    fireEvent.change(field, { target: { value: typed } });
    await user.click(region.getByRole("button", { name: "Send" }));
    await tick();
    expect(answer).not.toHaveBeenCalled();
    expect(field.value).toBe(typed);
    expect(region.getByRole("region", { name: "Dictation" }).textContent).toContain(
      "10,000 characters. Nothing was sent.",
    );
  });

  test("its microphone writes in the field and takes the place of a choice", async () => {
    const { user, region, tick, field, message } = await asked();
    await user.click(region.getByRole("radio", { name: /Loop/ }));
    await user.click(region.getByRole("button", { name: "Dictate" }));
    expect(region.getByRole("img", { name: /^Listening with / })).toBeTruthy();
    await user.click(region.getByRole("button", { name: "Stop dictation" }));
    await tick();
    await waitFor(() => expect(field.value).toBe("Ports first"));
    expect(region.getByRole("radio", { name: /Loop/ }).getAttribute("aria-checked")).toBe("false");
    expect(message().value).toBe("");
  });

  test("what to do instead can be spoken: Send waits for the words, and refuses with them", async () => {
    const { user, answer, region, tick } = await asked(
      approvalRequest(),
      "Run this command?",
      "What to do instead",
    );
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await user.click(region.getByRole("button", { name: "Send" }));
    expect(answer).not.toHaveBeenCalled();
    await tick();
    await waitFor(() =>
      expect(answer).toHaveBeenCalledWith("a", "r1", {
        kind: "approval",
        choice: "deny",
        instead: "Ports first",
      }),
    );
  });

  test("the shortcut writes where the focus is", async () => {
    const { user, region, field, message } = await asked();
    await user.click(field);
    await user.keyboard("{Control>}{Shift>}D{/Shift}{/Control}");
    expect(region.getByRole("button", { name: "Stop dictation" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Stop dictation" })).toBeNull(),
    );
    await user.click(message());
    await user.keyboard("{Control>}{Shift>}D{/Shift}{/Control}");
    expect(screen.getByRole("button", { name: "Stop dictation" })).toBeTruthy();
    expect(region.queryByRole("button", { name: "Stop dictation" })).toBeNull();
  });

  test("Send answers waits for the text that is still being spoken", async () => {
    const { user, answer, region, tick } = await asked();
    await user.click(region.getByRole("checkbox", { name: /Tests/ }));
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await user.click(region.getByRole("button", { name: "Send answers" }));
    expect(answer).not.toHaveBeenCalled();
    await tick();
    await waitFor(() =>
      expect(answer).toHaveBeenCalledWith("a", "r1", {
        kind: "question",
        answers: [
          { chosen: [], written: "Ports first" },
          { chosen: ["Tests"], written: null },
        ],
      }),
    );
  });
});

describe("dictating an answer from another page", () => {
  test("it goes on, and going back opens the folded card at its field", async () => {
    const { user, region, tick, field, message } = await asked();
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await user.click(screen.getByRole("button", { name: /^Sample agent has 2 questions/ }));
    act(() => showView({ kind: "usage" }));
    const away = within(screen.getByRole("region", { name: "Dictation in another place" }));
    expect(away.getByRole("status").textContent).toBe("Listening");
    await user.click(away.getByRole("button", { name: "Go back" }));
    const back = within(card("Sample agent has 2 questions"));
    const answer = back.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
    expect(answer.closest("[hidden]")).toBeNull();
    expect(document.activeElement).toBe(answer);
    await user.click(back.getByRole("button", { name: "Stop dictation" }));
    await tick();
    await waitFor(() => expect(answer.value).toBe("Ports first"));
    expect(field.isConnected).toBe(false);
    expect(message().value).toBe("");
  });

  test("when the request is answered elsewhere, the words can be copied", async () => {
    const { user, source, region, tick } = await asked();
    await user.click(region.getByRole("button", { name: "Dictate" }));
    await act(async () => source.put({ sessions: [session("a", { state: "working" })] }));
    await tick();
    const away = within(await screen.findByRole("region", { name: "Dictation in another place" }));
    expect(away.getByRole("status").textContent).toBe(
      "The question no longer waits for an answer.",
    );
    expect(away.queryByRole("button", { name: "Go back" })).toBeNull();
    await user.click(away.getByRole("button", { name: "Copy text" }));
    expect(await navigator.clipboard.readText()).toBe("Ports first");
  });
});

describe("a written answer that nothing took", () => {
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const inBox = " What you wrote is in the box.";

  test.each([
    ["Your answer", questionRequest(), "The question no longer waits for an answer."],
    ["What to do instead", approvalRequest(), "The request no longer waits for an answer."],
  ])(
    "%s stands in the message box when the request closes elsewhere",
    async (name, request, why) => {
      const { user, source } = start([asking(request)]);
      await open();
      await user.type(box(), "Follow up");
      await user.type(await screen.findByRole("textbox", { name }), "Ports first");
      act(() => source.put({ sessions: [session("a", { state: "working" })] }));
      expect(box().value).toBe("Follow up\nPorts first");
      expect(screen.getByText(why + inBox).className).toContain("text-muted");
      await user.type(box(), "!");
      expect(screen.queryByText(why + inBox)).toBeNull();
    },
  );

  const closed = failed<void>(requestClosedText, errorCode.requestClosed);

  function startAnswering() {
    const { user, source } = start([asking(questionRequest())]);
    const answer = vi.spyOn(source, "answer");
    const send = async (words: string) => {
      await user.type(await screen.findByRole("textbox", { name: "Your answer" }), words);
      await user.click(screen.getByRole("checkbox", { name: /Tests/ }));
      await user.click(screen.getByRole("button", { name: "Send answers" }));
    };
    return { source, answer, send };
  }

  test("it stands there too when the request had closed as it was sent", async () => {
    const { source, answer, send } = startAnswering();
    answer.mockResolvedValueOnce(closed);
    await open();
    await send("Too late");
    await screen.findByText(requestClosedText);
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(box().value).toBe("Too late");
  });

  test("it stands there too when the card has gone before the answer is refused", async () => {
    const { source, answer, send } = startAnswering();
    const reply = deferred<Outcome<void>>();
    answer.mockReturnValueOnce(reply.promise);
    await open();
    await send("At once");
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(box().value).toBe("");
    await act(async () => reply.resolve(closed));
    expect(box().value).toBe("At once");
  });

  test("it does not stand there once it was taken", async () => {
    const { source, answer, send } = startAnswering();
    answer.mockResolvedValueOnce(done());
    await open();
    await send("In time");
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    const away = { ...source.getConnection(), source: "server", state: { state: "waiting" } };
    const connection = vi.spyOn(source, "getConnection");
    connection.mockReturnValue(away as unknown as ConnectionStatus);
    act(() => source.put({ sessions: [asking(questionRequest())] }));
    connection.mockRestore();
    act(() => source.put({ sessions: [session("a", { state: "working" })] }));
    expect(queryCard()).toBeNull();
    expect(box().value).toBe("");
  });
});

test("the conversation link opens the same card without scrolling to a floating button", async () => {
  const observers = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      notify: () => void;
      constructor(notify: () => void) {
        this.notify = notify;
      }
      observe(element: Element) {
        observers.set(element, this.notify);
      }
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const { user } = start([asking(approvalRequest())]);
  await open();
  const region = card("Run this command?");
  const title = within(region).getByRole("button", { name: "Run this command?" });
  await user.click(title);
  const conversation = card("Conversation");
  let top = 0;
  Object.defineProperties(conversation, {
    clientHeight: { get: () => (title.getAttribute("aria-expanded") === "true" ? 300 : 500) },
    scrollHeight: { value: 1000 },
    scrollTop: {
      get: () => top,
      set: (next: number) => {
        top = Math.min(1000 - conversation.clientHeight, next);
      },
    },
  });
  const resize = () => act(() => observers.get(conversation)!());
  resize();
  expect(top).toBe(500);
  const focus = vi.spyOn(region, "focus");
  fireEvent.scroll(conversation);
  await user.click(within(conversation).getByRole("button", { name: /^Show request:/ }));
  resize();
  expect(top).toBe(700);
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  fireEvent.wheel(conversation, { deltaY: -100 });
  conversation.scrollTop = 125;
  fireEvent.scroll(conversation);
  await user.click(title);
  resize();
  expect(top).toBe(125);
  fireEvent.scroll(conversation);
  expect(screen.queryByRole("button", { name: /^Needs you/ })).toBeNull();
  await user.click(within(conversation).getByRole("button", { name: /^Show request:/ }));
  resize();
  expect(conversation.scrollTop).toBe(125);
  expect(document.activeElement).toBe(region);
  expect(title.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelectorAll("[data-request-card]")).toHaveLength(1);
});

test("cycling and following the second line preserve separate drafts, and a message answers neither", async () => {
  const { user, source } = start([asking(questionRequest("r1"))]);
  source.write("a", openItem(questionRequest("r2")));
  const answer = vi.spyOn(source, "answer");
  const send = vi.spyOn(source, "send");
  await open();
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your answer" });
  await user.type(field(), "First");
  await user.click(screen.getByRole("button", { name: "1 of 2 · Next request" }));
  expect(field().value).toBe("");
  await user.type(field(), "Second");
  expect(unsentAnswerCount(source, "local")).toBe(2);
  await user.click(screen.getByRole("button", { name: "2 of 2 · Next request" }));
  expect(field().value).toBe("First");
  await user.click(
    within(card("Conversation")).getAllByRole("button", { name: /^Show request:/ })[1]!,
  );
  expect(field().value).toBe("Second");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "Meanwhile{Enter}");
  expect(send).toHaveBeenCalledOnce();
  expect(answer).not.toHaveBeenCalled();
  expect(field().value).toBe("Second");
});

test("digits choose in a focused single-choice question without sending or intercepting text", async () => {
  const { user, source } = start([asking(questionRequest())]);
  const answer = vi.spyOn(source, "answer");
  await open();
  const region = card("Sample agent has 2 questions");
  expect([...region.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual(["1", "2"]);
  const radios = within(region).getAllByRole("radio");
  region.focus();
  await user.keyboard("2");
  expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "1");
  expect(radios[1]!.getAttribute("aria-checked")).toBe("true");
  const field = within(region).getByRole("textbox", { name: "Your answer" });
  await user.type(field, "2");
  expect(field).toHaveProperty("value", "2");
  expect(radios[1]!.getAttribute("aria-checked")).toBe("false");
  await user.click(within(region).getAllByRole("checkbox")[0]!);
  await user.keyboard("1");
  expect(field).toHaveProperty("value", "2");
  expect(answer).not.toHaveBeenCalled();
});

test.each([9, 10])("the last numbered option is nine, with %i choices", async (size) => {
  const request = questionRequest();
  const first = request.questions[0];
  const options = Array.from({ length: size - 1 }, (_, at) => ({
    label: String(at + 2),
    description: null,
  }));
  const { user } = start([
    asking({ ...request, questions: [{ ...first, options: [first.options[0], ...options] }] }),
  ]);
  await open();
  const region = card("Sample agent has a question");
  expect(region.querySelectorAll("kbd").length).toBe(size === 9 ? 9 : 0);
  region.focus();
  await user.keyboard("9");
  expect(within(region).getAllByRole("radio")[8]!.getAttribute("aria-checked")).toBe(
    String(size === 9),
  );
});
