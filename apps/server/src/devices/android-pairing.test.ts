import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { SessionClock } from "../timeline.ts";
import { Adb } from "./adb.ts";
import { AndroidPairing, readServices } from "./android-pairing.ts";
import { DeviceRefused } from "./platform.ts";
import { FakeAdb } from "./test-adb.ts";

const phone = "adb-0A1B2C-x1Y2z3";
const code = "048213";
const showsCode = `${phone}\t_adb-tls-pairing._tcp\t192.168.0.7:37123`;
const canConnect = `${phone}\t_adb-tls-connect._tcp\t192.168.0.7:41235`;
const noClient = "Failed: Unable to start pairing client.";
const wrongCode = "Failed: Wrong password or connection was dropped.";

let fake: FakeAdb;
let pairing: AndroidPairing;
let asked: string[];
let services: string[];
let waited: number;
const answers = new Map<string, string>();

/** Lets no time pass, and counts what would have. */
const clock: SessionClock = {
  now: () => waited,
  setTimeout: (run, ms) => {
    waited += ms;
    return setImmediate(run);
  },
  clearTimeout: () => {},
};

beforeEach(async () => {
  fake = new FakeAdb();
  const adb = new Adb(await fake.listen());
  pairing = new AndroidPairing({ adb: () => adb, clock });
  asked = [];
  services = [];
  waited = 0;
  answers.clear();
  fake.says = (service) => {
    if (service === "mdns:services") return services.map((line) => `${line}\n`).join("");
    asked.push(service);
    return answers.get(service);
  };
});
afterEach(() => fake.close());

const paired = (address: string) => `Successfully paired to ${address} [guid=${phone}]`;

test("finds the phone that shows the code, pairs, and connects it once it is there", async () => {
  const name = `${phone}._adb-tls-connect._tcp`;
  const other = "adb-9Z-abc\t_adb-tls-connect._tcp\t192.168.0.9:40000";
  const looks = [[], [showsCode, other], [other], [canConnect, other]];
  const says = fake.says;
  fake.says = (service) => {
    if (service === "mdns:services") services = looks.shift() ?? [];
    return says(service);
  };
  answers.set(`pair:${code}:192.168.0.7:37123`, paired("192.168.0.7:37123"));
  answers.set(`connect:${name}`, `already connected to ${name}`);
  await expect(pairing.pair(code)).resolves.toBe("connected");
  expect(asked).toEqual([`pair:${code}:192.168.0.7:37123`, `connect:${name}`]);
});

test("asks for the address when no phone is found, or when the found one cannot be reached", async () => {
  await expect(pairing.pair(code)).resolves.toBe("not-found");
  expect(waited).toBe(5_000);
  expect(asked).toEqual([]);
  services = [showsCode];
  answers.set(`pair:${code}:192.168.0.7:37123`, noClient);
  await expect(pairing.pair(code)).resolves.toBe("not-found");
});

test("pairs at an address, and connects at the other address of the phone", async () => {
  const at = "100.64.0.7:37123";
  answers.set(`pair:${code}:${at}`, paired(at));
  await expect(pairing.pair(code, at)).resolves.toBe("paired");
  answers.set("connect:100.64.0.7:41235", "connected to 100.64.0.7:41235");
  await expect(pairing.connect("100.64.0.7:41235")).resolves.toBeUndefined();
  answers.set("connect:100.64.0.7:1", "failed to connect to '100.64.0.7:1': Connection refused");
  await expect(pairing.connect("100.64.0.7:1")).rejects.toThrow(/No phone answers there/);
});

test("says why a phone does not pair, without the code", async () => {
  services = [showsCode];
  answers.set(`pair:${code}:192.168.0.7:37123`, wrongCode);
  const refused = await pairing.pair(code).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(DeviceRefused);
  expect((refused as Error).message).toMatch(/did not take this code/);
  expect((refused as Error).message).not.toContain(code);
  answers.set(`pair:${code}:192.168.0.8:1`, noClient);
  await expect(pairing.pair(code, "192.168.0.8:1")).rejects.toThrow(/No phone answers there/);
});

test("an adb that finds and pairs nothing asks for the address, and one that ended is said", async () => {
  fake.says = () => undefined;
  await expect(pairing.pair(code)).resolves.toBe("not-found");
  await fake.close();
  await expect(pairing.pair(code)).rejects.toThrow(/Android tools of this computer do not answer/);
});

test("reads what adb found in the network", () => {
  const text = `${showsCode}\n${canConnect}\nadb-1\t_adb._tcp\t192.168.0.3:5555\n\nodd line\n`;
  expect(readServices(text, "code")).toEqual([{ name: phone, address: "192.168.0.7:37123" }]);
  expect(readServices(text, "connection")).toEqual([{ name: phone, address: "192.168.0.7:41235" }]);
});
