import { expect, test, vi } from "vite-plus/test";
import { phoneVariable } from "../attach.ts";
import { temporaryFolder } from "../test-support.ts";
import { PhonesWorld } from "./test-phones.ts";

const read = vi.hoisted(() => vi.fn<(path: string) => Promise<string>>());
const unavailable = new Map([
  ["200", "ENOENT"],
  ["201", "ESRCH"],
  ["202", "EPERM"],
  ["203", "EACCES"],
]);
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  readdir: async () => ["100", "101", "102", "103", ...unavailable.keys()],
  readFile: read,
}));

test.for(["environ", "status"])(
  "a failed %s read closes the socket and leaves the removed pairing's SSH commands for retry",
  async (file, { onTestFinished }) => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    const world = new PhonesWorld(path);
    const { id } = await world.letIn(2, "Tablet");
    const close = vi.fn();
    world.phones.connected(id, close);
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    onTestFinished(() => kill.mockRestore());
    let firstScan = true;
    read.mockImplementation(async (path) => {
      const [, , pid, field] = path.split("/");
      const code = pid && unavailable.get(pid);
      if (code) throw Object.assign(new Error("Unavailable"), { code });
      if (firstScan && pid === "100" && field === file)
        throw Object.assign(new Error("Too many open files"), { code: "EMFILE" });
      const command = pid === "100" || (firstScan && pid === "102");
      if (field === "environ") return command ? `${phoneVariable}=${id}\0` : "";
      const name = command ? "node" : "sshd-session";
      const parent = command ? Number(pid) + 1 : 1;
      return `Name:\t${name}\nPPid:\t${parent}\nUid:\t${process.getuid!()}\n`;
    });

    await expect(world.phones.signOutOthers({})).rejects.toThrow(/still be open/);
    expect(close).toHaveBeenCalledOnce();
    expect(world.phones.list().phones).toEqual([]);
    expect(kill).toHaveBeenCalledExactlyOnceWith(103, "SIGTERM");

    firstScan = false;
    kill.mockClear();
    expect(await world.phones.signOutOthers({})).toMatchObject({ removed: 0 });
    expect(kill).toHaveBeenCalledExactlyOnceWith(101, "SIGTERM");
    expect(close).toHaveBeenCalledOnce();
  },
);
