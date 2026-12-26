import type { Device, DeviceList, Params } from "@whaleshark/protocol";
import { act, screen, waitFor } from "@testing-library/react";
import { expect } from "vite-plus/test";
import type { Desktop } from "../desktop";
import { showView } from "../history";
import { createWorkspace, renderApp } from "./app";
import { fakeMachines, localSummary } from "./machines";
import { connectedState, fakeServer, flush, machine, result, sessionEntity } from "./server";

export const pixel: Device = {
  id: "emulator-5554",
  name: "Pixel 9",
  kind: "emulator",
  platform: "android",
  version: "17",
  state: "ready",
};
export const tablet: Device = {
  ...pixel,
  id: "emulator-5556",
  name: "Pixel Tablet",
  version: "16",
};
export const phone: Device = {
  ...pixel,
  id: "phone-1",
  name: "Pixel 6",
  kind: "phone",
  connection: "wifi",
};
/** The app with one open session, connected to a server with these features. */
export async function startApp(features = ["devices"]) {
  const state = connectedState(1, "0.0.0", features);
  const fake = fakeServer(state);
  const machines = fakeMachines([localSummary(state)]);
  machines.part.server = () => fake.server;
  const desktop: Desktop = { server: fake.server, machines: machines.part };
  const workspace = createWorkspace(desktop);
  const { user } = renderApp({ workspace, desktop });
  await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
  await act(async () => {
    fake.subscribed(1, {
      epoch: "e",
      seq: 3,
      reset: true,
      entities: [
        machine("office", 1),
        { kind: "project", id: "p1", seq: 2, data: { name: "pantry", path: "/p" } } as never,
        sessionEntity("s1", 3),
      ],
    });
    await flush();
  });
  const id = await waitFor(() => {
    const [session] = workspace.source.getState()?.sessions ?? [];
    expect(session).toBeDefined();
    return session!.id;
  });
  await act(async () => showView({ kind: "session", id }));
  const requests = (method: string) => fake.requests.filter((each) => each.method === method);
  return {
    workspace,
    fake,
    user,
    requests,
    /** Gives the conversation of the session these items. */
    async timeline(...items: object[]) {
      await waitFor(() => expect(fake.waiting()).toContain("timeline.subscribe"));
      await act(async () => {
        fake.replyTo(
          "timeline.subscribe",
          result({ epoch: "t", seq: items.length, reset: true, older: false, items }),
        );
        await flush();
      });
    },
    async list(list: DeviceList) {
      await act(async () => {
        fake.replyTo("devices.list", result(list));
        await flush();
      });
    },
    async changed(list: DeviceList) {
      await act(async () =>
        fake.emit({ kind: "event", connection: 1, name: "devices.changed", data: list }),
      );
    },
    async attached() {
      const params = await waitFor(() => {
        const request = requests("devices.attach")[0];
        expect(request).toBeDefined();
        return request!.params as Params<"devices.attach">;
      });
      await act(async () => {
        fake.replyTo("devices.attach", result({}));
        await flush();
      });
      return params;
    },
    async frames(transfer: number, ...frames: Uint8Array[]) {
      await act(async () => {
        for (const bytes of frames)
          fake.frame({ kind: "data", machine: "local", connection: 1, transfer, bytes });
        await flush();
      });
    },
  };
}

export async function openDeviceTab(user: Awaited<ReturnType<typeof startApp>>["user"]) {
  if (!screen.queryByRole("heading", { name: "Open beside the session" }))
    await user.click(screen.getByRole("button", { name: "Tools pane" }));
  await user.click(await screen.findByRole("button", { name: /^Device/ }));
}
