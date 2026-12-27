import { sessionsGoOnFeature, settingsEntityId } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { Desktop, DesktopSetup } from "../desktop";
import type { UpdateStage } from "../machines";
import { openSettings } from "../shell";
import { openConnections, renderNotice } from "../test/connection-notice";
import { renderApp, createWorkspace } from "../test/app";
import {
  anvilId,
  connectedState,
  fakeMachines,
  forgeId,
  localSummary,
  sshState,
  sshSummary,
  unfoldComputer,
} from "../test/machines";
import { fakeServer, sessionEntity, sourceOf } from "../test/server";
import { waitingWords, whatStops } from "./ServerUpdate";

const older: UpdateStage = { state: "older", asks: false };
const waiting: UpdateStage = {
  state: "waiting",
  busy: true,
  keepOpen: false,
  updateId: "aaaaaaaaaaaa",
};
const updating: UpdateStage = { state: "updating", keepOpen: false };
const failed: UpdateStage = { state: "failed", problem: "There is no space.", asks: false };

const row = (
  title: string,
  state: "working" | "needs-you" | "background" = "working",
  kinds: string[] = [],
) => ({
  title,
  state,
  background: kinds.map((kind) => ({ id: kind, kind, text: "x", since: 1, canStop: true })),
});

function setupApi() {
  const done = async () => ({ ok: true as const });
  return {
    jobs: async () => [],
    resume: vi.fn(done),
    probe: vi.fn(async () => ({ ok: true as const, report: { current: "1.0.0" } })),
    install: vi.fn(done),
    update: vi.fn(done),
    hurryUpdate: vi.fn<DesktopSetup["hurryUpdate"]>(done),
    cancelUpdate: vi.fn<DesktopSetup["cancelUpdate"]>(done),
    updateStops: vi.fn<DesktopSetup["updateStops"]>(async () => true),
    cancelInstall: vi.fn(done),
    rollbackPreview: vi.fn(done),
    rollback: vi.fn(done),
    enableLinger: vi.fn(done),
    onProgress: () => () => {},
  } satisfies DesktopSetup;
}

/** The app with this computer, Forge and Anvil, or only the notice of this computer. */
function start(
  stages: { forge?: UpdateStage; anvil?: UpdateStage; here?: UpdateStage },
  version = "1.0.0",
  isNotice = false,
) {
  const list = (
    { forge, anvil, here }: typeof stages,
    now = version,
    forgeState: object = connectedState(2),
    hereState = connectedState(1, now),
  ) => [
    localSummary(hereState, { update: here }),
    sshSummary(forgeId, "Forge", sshState(forgeId, forgeState), { update: forge }),
    sshSummary(anvilId, "Anvil", sshState(anvilId, connectedState(3)), { update: anvil }),
  ];
  const machines = fakeMachines(list(stages));
  const api = setupApi();
  const fake = fakeServer(connectedState(1, version));
  const server = { ...fake.server, install: vi.fn(async () => ({ ok: true as const })) };
  machines.part.server = (id) =>
    id === "local" ? server : fakeServer(sshState(id, connectedState(2))).server;
  const desktop: Desktop = {
    app: { version: "2.0.0" },
    instance: { kind: "default" },
    carriedServer: { version: "2.0.0" },
    server,
    machines: machines.part,
    setup: api,
  };
  const { user } = isNotice
    ? renderNotice({ desktop, source: sourceOf(fake) })
    : renderApp({ desktop, workspace: createWorkspace(desktop) });
  const asksForTheDirectory = () =>
    waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  return {
    api,
    user,
    fake,
    asksForTheDirectory,
    set: (...next: Parameters<typeof list>) => act(async () => machines.set(list(...next))),
  };
}
async function connections() {
  openConnections();
  return within(await screen.findByRole("group", { name: "Connections" }));
}
async function rowOf(name: string) {
  return within((await connections()).getByRole("group", { name }));
}

test("one press on the row updates, without a question", async () => {
  const { api, user, set } = start({ forge: older });
  const row = await rowOf("Forge");
  expect(row.getByText("The server is older")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Update the server on Forge" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith(forgeId);
  expect(screen.queryByRole("dialog", { name: "Update now?" })).toBeNull();
  await set({ forge: { ...updating, phase: "preparing" } });
  expect(row.getByText("Getting ready…")).toBeTruthy();
  await set({ forge: updating });
  expect(row.getByText("Installing…")).toBeTruthy();
  expect(row.queryByText("Keep the app open.")).toBeNull();
  expect(row.queryByRole("button", { name: /Update/ })).toBeNull();
  await set({});
  expect(row.queryByRole("status")).toBeNull();
  expect(row.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

test("automatic updates count quiet time only after other work ends", async () => {
  const { set } = start({ forge: { ...waiting, automatic: true } });
  const row = await rowOf("Forge");
  expect(row.getByText("Waits for work to finish")).toBeTruthy();
  await set({ forge: { ...waiting, automatic: true, busy: false } });
  expect(row.getByText("Waits for a quiet moment")).toBeTruthy();
});

test("while the server starts again the row shows that step", async () => {
  const { set } = start({ forge: older });
  await rowOf("Forge");
  const row = unfoldComputer("Forge");
  await row.findByRole("button", { name: "Check again" });
  await set({ forge: { ...updating, phase: "restarting" } }, "1.0.0", { state: "connecting" });
  expect(row.getByText("Starting again…")).toBeTruthy();
  expect(row.queryByText(/Installed server/)).toBeNull();
  expect(row.queryByRole("button", { name: "Check again" })).toBeNull();
});

test("a server that nobody can ask is updated after one question", async () => {
  const { api, user } = start({ forge: { state: "older", asks: true } });
  const row = await rowOf("Forge");
  const press = () => user.click(row.getByRole("button", { name: "Update the server on Forge" }));
  await press();
  const question = within(await screen.findByRole("dialog", { name: "Update now?" }));
  expect(question.getByText(/cannot tell whether something runs on Forge/)).toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(question.getByRole("button", { name: "Cancel" })),
  );
  await user.keyboard("{Enter}");
  expect(api.update).not.toHaveBeenCalled();
  await press();
  await user.click(await screen.findByRole("button", { name: "Update now" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith(forgeId, "now");
});

test("a replacement closes the question about the earlier update", async () => {
  const { user, set, api } = start({ forge: { ...waiting, updateId: "aaaaaaaaaaaa" } });
  const row = await rowOf("Forge");
  await user.click(row.getByRole("button", { name: "Update now" }));
  await screen.findByRole("dialog", { name: "Update now?" });
  await set({ forge: { ...waiting, updateId: "bbbbbbbbbbbb" } });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Update now?" })).toBeNull());
  expect(api.hurryUpdate).not.toHaveBeenCalled();
});

test("a refused replacement offers Try again alongside the waiting controls", async () => {
  const problem = "The program folder cannot be used.";
  const { api, user } = start({ forge: { ...waiting, automatic: true, problem } });
  const row = await rowOf("Forge");
  expect(row.getByText(problem)).toBeTruthy();
  expect(row.getByRole("button", { name: "Cancel" })).toBeTruthy();
  expect(row.getByRole("button", { name: "Update now" })).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Try again to update the server on Forge" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith(forgeId);
});

test("a waiting update can be cancelled, or hurried after a word about what stops", async () => {
  const { api, user } = start({ forge: waiting });
  const row = await rowOf("Forge");
  expect(row.getByText("Waits for work to finish")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Cancel" }));
  expect(api.cancelUpdate).toHaveBeenCalledExactlyOnceWith(forgeId, "aaaaaaaaaaaa");
  await user.click(row.getByRole("button", { name: "Update now" }));
  const question = within(await screen.findByRole("dialog", { name: "Update now?" }));
  expect(question.getByText(/This stops what runs on Forge now/)).toBeTruthy();
  expect(api.hurryUpdate).not.toHaveBeenCalled();
  await user.click(question.getByRole("button", { name: "Update now" }));
  expect(api.hurryUpdate).toHaveBeenCalledExactlyOnceWith(forgeId, "aaaaaaaaaaaa");
});

test("Update now goes at once when nothing runs there, and says when it could not", async () => {
  const { api, user } = start({ forge: { ...waiting, busy: false } });
  api.updateStops.mockResolvedValue(false);
  api.hurryUpdate.mockResolvedValue({ ok: false, message: "Forge cannot be reached." });
  const row = await rowOf("Forge");
  await user.click(row.getByRole("button", { name: "Update now" }));
  expect((await row.findByRole("alert")).textContent).toBe("Forge cannot be reached.");
  expect(screen.queryByRole("dialog", { name: "Update now?" })).toBeNull();
});

test("an update that needs the app says to keep it open, and does not hurry past work", async () => {
  start({ forge: { ...waiting, keepOpen: true } });
  const row = await rowOf("Forge");
  expect(row.getByText("Keep the app open.")).toBeTruthy();
  expect(row.queryByRole("button", { name: "Update now" })).toBeNull();
  expect(row.getByRole("button", { name: "Cancel" })).toBeTruthy();
});

test("a failure is one line on the row with Try again", async () => {
  const { api, user } = start({ forge: failed });
  const row = await rowOf("Forge");
  expect(row.getByText("The update did not work")).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Try again to update the server on Forge" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith(forgeId);
});

test("Update all begins every older server, and is there for two or more", async () => {
  const { api, user, set } = start({ forge: older, anvil: failed });
  const page = await connections();
  expect(page.getByText("2 older servers")).toBeTruthy();
  await user.click(page.getByRole("button", { name: "Update all" }));
  expect(api.update.mock.calls).toEqual([[forgeId], [anvilId]]);
  const list = page.getByText("2 older servers").parentElement!.parentElement!;
  await set({ forge: older, anvil: updating });
  expect(list.querySelector(".h-11\\.5")).toBeTruthy();
  expect(page.queryByRole("button", { name: "Update all" })).toBeNull();
  await set({ forge: older, anvil: { state: "older", asks: true } });
  expect(page.queryByRole("button", { name: "Update all" })).toBeNull();
});

test("the side bar has nothing about updates", async () => {
  start({ here: older, forge: waiting, anvil: failed });
  await screen.findByRole("button", { name: /^Connections/ });
  expect(screen.queryByRole("button", { name: /Update|Try again|Cancel/ })).toBeNull();
  expect(screen.queryByText(/Updates when|did not work|older server/)).toBeNull();
});

test("a page that needs a newer server updates it and goes on by itself", async () => {
  const { api, user, fake, set, asksForTheDirectory } = start({ here: older }, "0.0.1", true);
  await asksForTheDirectory();
  await act(async () =>
    fake.replyTo("directory.subscribe", {
      outcome: "error",
      code: "unknown_method",
      message: "No such method",
    }),
  );
  const notice = within(await screen.findByRole("region", { name: "Connection" }));
  await user.click(notice.getByRole("button", { name: "Update the server on this computer" }));
  expect(api.update).toHaveBeenCalledExactlyOnceWith("local");
  await set({ here: updating });
  expect(notice.getByText("Installing…")).toBeTruthy();
  await set({}, "2.0.0");
  act(() => fake.setState(connectedState(4, "2.0.0")));
  await asksForTheDirectory();
  await act(async () => fake.subscribed(4, { epoch: "e", seq: 1, reset: true, entities: [] }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Connection" })).toBeNull());
});

test("the page of a computer switches its updates off for that computer alone", async () => {
  const { user, fake, asksForTheDirectory } = start({}, "2.0.0");
  await asksForTheDirectory();
  await act(async () =>
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [
        {
          kind: "settings",
          id: settingsEntityId,
          seq: 1,
          data: {
            defaultPermissionMode: "ask",
            defaultProjectTrust: "ask",
            updateByItself: true,
            onlyHere: [],
          },
        },
      ],
    }),
  );
  await connections();
  const row = unfoldComputer("This computer");
  const byItself = await row.findByRole("switch", { name: "Update by itself" });
  expect(byItself.getAttribute("aria-checked")).toBe("true");
  await user.click(byItself);
  await waitFor(() => expect(fake.waiting()).toContain("settings.update"));
  expect(fake.requests.find(({ method }) => method === "settings.update")!.params).toMatchObject({
    updateByItself: false,
    scope: "here",
  });
});

test("the switch is also in the settings that can be the same everywhere", async () => {
  renderApp();
  act(() => openSettings("sessions"));
  const page = within(await screen.findByRole("group", { name: "Sessions" }));
  expect(page.getByRole("switch", { name: "Update by itself" })).toBeTruthy();
});

test("the words name what waits and what stops", () => {
  expect(waitingWords([])).toBe("Waits for work to finish");
  expect(waitingWords([row("Paint the fence", "needs-you")])).toBe("“Paint the fence” needs you");
  expect(waitingWords([row("a", "needs-you"), row("b", "needs-you")])).toBe("2 sessions need you");
  expect(whatStops("Forge", [row("a")])).toBe("This stops the work in “a” on Forge.");
  expect(
    whatStops(
      "Forge",
      ["a", "b", "c", "d", "e"].map((title) => row(title)),
    ),
  ).toBe("This stops the work in “a”, “b”, “c” and 2 more on Forge.");
});

test("a waiting update names what runs in the background, and what Update now ends", () => {
  const subagent = row("a", "background", ["subagent"]);
  expect(waitingWords([subagent])).toBe("Waits for a subagent in “a”");
  expect(whatStops("Forge", [subagent])).toBe("This stops a subagent in “a” on Forge.");
  const commands = row("b", "background", ["command", "command"]);
  expect(waitingWords([commands])).toBe("Waits for 2 commands in “b”");
  expect(waitingWords([row("c", "background", ["other"])])).toBe(
    "Waits for background work in “c”",
  );
  expect(waitingWords([row("d", "background", ["command", "subagent"])])).toBe(
    "Waits for 2 background tasks in “d”",
  );
  expect(waitingWords([subagent, commands])).toBe("Waits for background work in 2 sessions");
  expect(waitingWords([subagent, row("e")])).toBe("Waits for 1 agent to finish");
  expect(waitingWords([row("a"), row("b")])).toBe("Waits for 2 agents to finish");
  expect(whatStops("Forge", [subagent, row("e")])).toBe(
    "This stops the work in “a” and “e” on Forge.",
  );
});

test("a session that rests while its subagent runs is named while the update waits", async () => {
  const { fake, asksForTheDirectory } = start({ here: waiting });
  await asksForTheDirectory();
  const background = [{ id: "b", kind: "subagent", text: "Review", since: 1, canStop: true }];
  await act(async () =>
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [
        { kind: "project", id: "p1", seq: 1, data: { name: "garden", path: "/garden" } },
        sessionEntity("s", 1, { state: "done", title: "Paint the fence", background }),
      ],
    }),
  );
  const shown = await rowOf("This computer");
  expect(shown.getByText("Waits for a subagent in “Paint the fence”")).toBeTruthy();
});

test("a session that waits for the person is named while the update waits", async () => {
  const { fake, asksForTheDirectory } = start({ here: waiting });
  await asksForTheDirectory();
  await act(async () =>
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [
        { kind: "project", id: "p1", seq: 1, data: { name: "garden", path: "/garden" } },
        sessionEntity("s", 1, {
          state: "needs-you",
          title: "Paint the fence",
          request: { id: "r1", kind: "question", at: 1, seq: 1 },
        }),
      ],
    }),
  );
  const row = await rowOf("This computer");
  expect(row.getByText("“Paint the fence” needs you")).toBeTruthy();
});

test("resumable turns are counted and named", async () => {
  const forge = connectedState(2, "1.0.0", [sessionsGoOnFeature]);
  const { api, user, fake, set, asksForTheDirectory } = start({});
  const here = connectedState(1, "1.0.0", [sessionsGoOnFeature]);
  await set({ here: { ...waiting, keepOpen: true }, forge: waiting }, "1.0.0", forge, here);
  await asksForTheDirectory();
  await act(async () =>
    fake.subscribed(1, {
      epoch: "e",
      seq: 1,
      reset: true,
      entities: [
        { kind: "project", id: "p1", seq: 1, data: { name: "garden", path: "/garden" } },
        sessionEntity("s", 1, { state: "working", title: "Paint the fence" }),
      ],
    }),
  );
  const shown = await rowOf("This computer");
  expect(shown.getByText("Waits for 1 agent to finish")).toBeTruthy();
  await user.click(shown.getByRole("button", { name: "Update now" }));
  const question = within(await screen.findByRole("dialog", { name: "Update now?" }));
  expect(
    question.getByText("This stops the work in “Paint the fence” on this computer."),
  ).toBeTruthy();
  expect(api.hurryUpdate).not.toHaveBeenCalled();
});
