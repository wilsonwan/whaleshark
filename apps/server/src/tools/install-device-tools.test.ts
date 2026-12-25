import type { DeviceSetup } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { DeviceRefused, type PlatformSetup } from "../devices/platform.ts";
import { FakePlatform, tablet } from "../devices/test-platform.ts";
import { tick } from "./test-secrets.ts";
import { setup as setupSessions } from "./test-session-tools.ts";

const offer = { offer: "offer-1", download: 2_869_048_886, disk: 14_000_000_000, terms: "Terms" };
const refusal = (text: string) => ({ error: expect.stringContaining(text) as string });

/** On a computer that lacks what emulators need. */
async function setup(options: Parameters<typeof setupSessions>[0] = {}) {
  const platform = new FakePlatform();
  platform.devices = [];
  platform.tools = "missing";
  const put = (lacking: DeviceSetup | undefined) => {
    platform.lacking = lacking;
    platform.tell();
  };
  const lacking: DeviceSetup = { for: "emulators" };
  const progress = { received: 0, total: offer.download };
  const installed: string[] = [];
  const installing: PlatformSetup = {
    get busy() {
      return !!platform.lacking?.progress;
    },
    moreVersions: async () => [],
    offer: async () => offer,
    install: async (name) => {
      installed.push(name);
      put({ ...lacking, progress });
    },
    cancel: async () => put(lacking),
    close: async () => {},
  };
  platform.setup = installing;
  platform.lacking = lacking;
  const s = setupSessions({ mode: "full-access", devices: platform, ...options });
  s.sessions.send({ session: s.caller, text: "Test the app" });
  await tick();
  const line = () => s.data(s.caller).line;
  const last = () => s.sessions.fetch({ session: s.caller }).items.at(-1);
  const ask = async () => {
    const waiting = s.call("device_install_tools", {});
    await tick();
    const answer = async (choice: string) => {
      s.sessions.answer({
        session: s.caller,
        request: s.data(s.caller).request!.id,
        answer: { kind: "approval", choice },
      });
      await tick();
    };
    return { waiting, answer };
  };
  const ready = () => {
    platform.tools = "ready";
    platform.devices = [tablet];
    put(undefined);
  };
  return { ...s, platform, put, lacking, progress, installed, installing, line, last, ask, ready };
}

describe("asking for the Android tools", () => {
  test.each(["full-access", "ask"] as const)(
    "waits for the person in the mode %s, and then for the installation",
    async (mode) => {
      const { ask, last, installed, ready, line } = await setup({ mode });
      const { waiting, answer } = await ask();
      expect(last()).toMatchObject({
        kind: "request",
        outcome: "open",
        details: {
          asks: expect.stringMatching(/^Install the Android tools on .+\?$/),
          more: expect.stringContaining("https://developer.android.com/studio/terms"),
          reason: expect.stringContaining("2.9 GB to download, about 14 GB on the disk"),
          installs: "device-tools",
          choices: [{ label: "Accept and install" }, { label: "Not now" }],
        },
      });
      expect(line()).toMatchObject({
        text: expect.stringMatching(/^Install the Android tools on/),
      });
      expect(installed).toEqual([]);
      await answer("accept");
      expect(installed).toEqual([offer.offer]);
      ready();
      expect(await waiting).toEqual({ text: '{"installed":true}' });
    },
  );

  const unwanted = {
    text: expect.stringMatching(/"installed":false.*do not ask again/),
  };

  test("installs nothing when the person does not want it", async () => {
    const { ask, installed } = await setup();
    const { waiting, answer } = await ask();
    await answer("later");
    expect(await waiting).toEqual(unwanted);
    expect(installed).toEqual([]);
  });

  test("takes back the question when the person installs them in the Device tab", async () => {
    const { ask, last, put, lacking, progress, ready } = await setup();
    const { waiting } = await ask();
    put({ ...lacking, progress });
    await tick();
    expect(last()).toMatchObject({ kind: "request", outcome: "cancelled" });
    ready();
    expect(await waiting).toEqual({ text: '{"installed":true}' });
  });

  test("says when the installation failed, was cancelled or cannot begin", async () => {
    const { ask, put, lacking, installing } = await setup();
    const failing = await ask();
    await failing.answer("accept");
    put({ ...lacking, problem: "The disk is full." });
    expect(await failing.waiting).toMatchObject(refusal("The disk is full."));
    const cancelled = await ask();
    await cancelled.answer("accept");
    await installing.cancel();
    expect(await cancelled.waiting).toEqual(unwanted);
    installing.install = () => Promise.reject(new DeviceRefused("This needs 20 GB."));
    const refused = await ask();
    await refused.answer("accept");
    expect(await refused.waiting).toMatchObject(refusal("This needs 20 GB."));
  });

  test("does not ask when nothing is missing, or when it is on its way", async () => {
    const { call, put, lacking, progress, ready, last } = await setup();
    put({ ...lacking, progress });
    const waiting = call("device_install_tools", {});
    await tick();
    expect(last()).not.toMatchObject({ kind: "request" });
    ready();
    expect(await waiting).toEqual({ text: '{"installed":true}' });
    put({ for: "emulators", version: "15", progress });
    expect(await call("device_install_tools", {})).toEqual({ text: '{"installed":true}' });
  });

  test("the other tools lead to it", async () => {
    const { call, result, put, lacking, progress } = await setup();
    const leads = expect.stringContaining("device_install_tools asks the person");
    expect(await result("device_list", {})).toEqual({
      tools: "missing",
      note: leads,
      devices: [],
    });
    expect(await call("device_start", {})).toMatchObject({ error: leads });
    expect(await call("device_read", {})).toMatchObject({ error: leads });
    put({ ...lacking, progress });
    expect(await result("device_list", {})).toMatchObject({
      note: expect.stringContaining("being installed"),
    });
  });

  test("an agent cannot answer it for the person", async () => {
    const { ask, caller, data, call } = await setup();
    await ask();
    const { id } = data(caller).request!;
    const given = await call("session_answer", {
      session: caller,
      request: id,
      answers: [{ chosen: ["Accept and install"], written: null }],
    });
    expect(given).toMatchObject(refusal("not_allowed"));
    expect(data(caller).request!.id).toBe(id);
  });
});
