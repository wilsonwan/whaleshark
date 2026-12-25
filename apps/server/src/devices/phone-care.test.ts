import { expect, onTestFinished, test } from "vite-plus/test";
import { setupConnection, setupHandlers } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { Devices } from "./devices.ts";
import { createDeviceHandlers } from "./handlers.ts";
import { FakePlatform, noBuilds, phone, pixel, roomy } from "./test-platform.ts";

const settled = () => new Promise((resolve) => setImmediate(resolve));

async function setup() {
  const platform = new FakePlatform();
  platform.devices = [pixel, phone];
  const clock = new TestClock();
  const devices = new Devices({
    platform,
    clock,
    log: () => {},
    isWorking: () => true,
    ...roomy(),
  });
  onTestFinished(() => devices.stop());
  const made = setupConnection({
    handlers: { ...setupHandlers(), ...createDeviceHandlers(devices, noBuilds) },
  });
  made.hello();
  let id = 0;
  const call = async (method: string, params: unknown) => {
    made.request(++id, method, params);
    await settled();
  };
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      clock.advance(1_000);
      await settled();
    }
  };
  await call("devices.list", { watch: true });
  return { platform, asked: platform.phones.asked, devices, call, pass, made };
}

const attach = { device: phone.id, transfer: 7, quality: "high" };

test("a phone is put back when it is found and when nobody looks at it any more", async () => {
  const { asked, call, pass } = await setup();
  expect(asked).toEqual([`put back ${phone.id}`]);
  await call("devices.attach", attach);
  await pass(60);
  await call("devices.detach", { transfer: 7 });
  await pass(2);
  await call("devices.attach", attach);
  await pass(20);
  expect(asked).toHaveLength(1);
  await call("devices.detach", { transfer: 7 });
  await pass(8);
  expect(asked).toEqual([`put back ${phone.id}`, `put back ${phone.id}`]);
});

test("only an agent keeps a phone on, and a server that stops puts it back", async () => {
  const { asked, call, pass, devices } = await setup();
  await call("devices.attach", attach);
  await pass(20);
  expect(asked).toHaveLength(1);
  const { signal } = new AbortController();
  await devices.uses.run(phone.id, "one", "tap", signal, async () => {});
  await pass(20);
  expect(asked.filter((each) => each === `keep on ${phone.id}`)).toHaveLength(3);
  await devices.stop();
  expect(asked.at(-1)).toBe(`put back ${phone.id}`);
});

test("the list says that the phone sleeps which somebody looks at", async () => {
  const { platform, call, pass, made } = await setup();
  platform.phones.areOn = false;
  await pass(10);
  const listed = () => {
    const event = made.sent.findLast((message) => message.type === "event");
    return (event?.data as { devices: unknown[] } | undefined)?.devices[1];
  };
  expect(listed()).toBeUndefined();
  await call("devices.attach", attach);
  await pass(2);
  expect(listed()).toEqual({ ...phone, isAsleep: true });
  platform.phones.areOn = true;
  await pass(2);
  expect(listed()).toEqual(phone);
});
