import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { failed, SourceProvider } from "../sessions";
import { project, sourceOf } from "../test/sessions";
import { SendAgainProvider } from "./send-again";
import { UntrustedEnd } from "./UntrustedEnd";

const button = (name: string) => screen.queryByRole("button", { name });

function show(end = "e") {
  const source = sourceOf(
    [
      { ...project("p1", "one", "/srv/one"), trust: "untrusted" },
      { ...project("p2", "two", "/srv/two"), trust: "untrusted" },
    ],
    [],
  );
  const send = vi.fn<() => Promise<string | null>>(async () => null);
  render(
    <SourceProvider source={source}>
      <SendAgainProvider value={{ end, project: "p1", send }}>
        <UntrustedEnd id="e" />
      </SendAgainProvider>
    </SourceProvider>,
  );
  return { source, send, user: userEvent.setup() };
}

test("Trust and send again names the folder, trusts only that project and only when pressed", async () => {
  const { source, send, user } = show();
  const trusts = () => source.getState()!.projects.map(({ trust }) => trust);
  expect(screen.getByText("/srv/one")).toBeTruthy();
  expect(screen.getByText(/^Trusting this folder lets an agent/)).toBeTruthy();
  expect(trusts()).toEqual(["untrusted", "untrusted"]);
  await user.click(button("Trust and send again")!);
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  expect(trusts()).toEqual(["trusted", "untrusted"]);
});

test("a trust that is not taken sends nothing and says why", async () => {
  const { source, send, user } = show();
  vi.spyOn(source, "setProjectTrust").mockResolvedValue(failed("Not now."));
  await user.click(button("Trust and send again")!);
  expect((await screen.findByRole("alert")).textContent).toBe("Not now.");
  expect(send).not.toHaveBeenCalled();
});

test("a project trusted since only needs Send again", async () => {
  const { source } = show();
  await act(async () => {
    await source.setProjectTrust("p1", "trusted");
  });
  expect(button("Trust and send again")).toBeNull();
  expect(button("Send again")).toBeTruthy();
});

test("an end that the conversation went on from has no button", () => {
  show("later");
  expect(button("Trust and send again")).toBeNull();
});
