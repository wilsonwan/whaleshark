import { act, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { liveSource, onLocal, result } from "../test/server";

const setting = (allowPortForwardStreams?: boolean) =>
  ({
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { defaultPermissionMode: "auto", defaultProjectTrust: "ask", allowPortForwardStreams },
  }) as const;
const toggle = () => screen.getByRole("switch", { name: "Allow port forwarding from Windows" });
async function open() {
  act(() => openSettings("connections"));
  await screen.findByRole("dialog", { name: "Connections" });
}
test("the named machine accepts Space only when its directory publishes a policy, and remains authoritative", async () => {
  const { source, fake } = await liveSource({ entities: [setting()] });
  const { user } = renderApp({ source });
  await open();
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
  await user.click(toggle());
  expect((await source.updateSettings({ allowPortForwardStreams: true })).ok).toBe(false);
  expect(fake.waiting()).not.toContain("settings.update");
  await act(async () => fake.changed(1, "e1", 1, 2, [{ ...setting(true), seq: 2 }]));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  toggle().focus();
  await user.keyboard(" ");
  expect(fake.requests.find((r) => r.method === "settings.update")?.params).toEqual({
    allowPortForwardStreams: false,
  });
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
  await act(async () => fake.replyTo("settings.update", result({})));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => fake.changed(1, "e1", 2, 3, [{ ...setting(false), seq: 3 }]));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  act(() => fake.setState({ state: "connecting", ...onLocal }));
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
});
