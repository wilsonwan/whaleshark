import { expect, test } from "vite-plus/test";
import { isNetworkFolder, ownFolder, readFolder } from "./folder";
import { parseSystems } from "./systems";
import { ids, registry } from "./test-support";
import { wslArguments, wslErrorCode, wslProblem } from "./transport";

const id = (last: string) => `{00000000-0000-0000-0000-00000000000${last}}`;

test("reads names of any kind, and puts the one Windows starts first", () => {
  const systems = parseSystems(
    registry(ids.ubuntu, [
      { id: ids.debian, name: 'De "bian" \\ $HOME %PATH%' },
      { id: ids.ubuntu, name: "私の Ubuntu" },
    ]),
  );
  expect(systems.map(({ name, first }) => [name, first])).toEqual([
    ["私の Ubuntu", true],
    ['De "bian" \\ $HOME %PATH%', false],
  ]);
});

test("leaves out systems of other programs, of WSL 1 and half made ones", () => {
  const systems = parseSystems(
    registry(ids.ubuntu, [
      { id: id("1"), name: "docker-desktop" },
      { id: id("2"), name: "docker-desktop-data" },
      { id: id("3"), name: "rancher-desktop" },
      { id: id("4"), name: "podman-machine-default" },
      { id: id("5"), name: "Old", values: '"Version"=dword:00000001\r\n' },
      {
        id: id("6"),
        name: "Half",
        values: '"Version"=dword:00000002\r\n"State"=dword:00000003\r\n',
      },
      { id: ids.debian, name: "Debian" },
    ]),
  );
  expect(systems.map(({ name }) => name)).toEqual(["Debian"]);
});

test("reads the folder that holds the disk of a system", () => {
  const values = '"Version"=dword:00000002\r\n"BasePath"="C:\\\\Linux\\\\Ubuntu"\r\n';
  const [system] = parseSystems(registry(ids.ubuntu, [{ id: ids.ubuntu, name: "Ubuntu", values }]));
  expect(system?.folder).toBe("C:\\Linux\\Ubuntu");
});

test("knows a system that nobody has opened yet", () => {
  const values =
    '"Version"=dword:00000002\r\n"DefaultUid"=dword:00000000\r\n"RunOOBE"=dword:00000001\r\n';
  expect(
    parseSystems(registry(ids.ubuntu, [{ id: ids.ubuntu, name: "Ubuntu", values }])),
  ).toMatchObject([{ unopened: true }]);
  expect(parseSystems("")).toEqual([]);
});

test("a name is one argument, whatever is in it", () => {
  const name = 'My Linux & more"; $(id)';
  expect(wslArguments(name, "true").slice(0, 2)).toEqual(["--distribution", name]);
  expect(wslArguments(name, "true", true)).toContain("root");
});

test.each(["utf16le", "utf8"] as const)("finds the code of a failure in %s", (encoding) => {
  const text =
    "指定された名前のディストリビューションはありません。\r\nエラー コード: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n";
  const code = wslErrorCode({ stdout: Buffer.from(text, encoding), stderr: Buffer.alloc(0) });
  expect(code).toBe("Wsl/Service/WSL_E_DISTRO_NOT_FOUND");
  expect(wslProblem(code!, "Ubuntu")).toContain("no longer has");
  expect(wslErrorCode({ stdout: Buffer.from("hello"), stderr: Buffer.alloc(0) })).toBeUndefined();
});

test("says what to do while virtualisation is off", () => {
  expect(wslProblem("Wsl/Service/CreateInstance/CreateVm/HCS/0x80370102", "Ubuntu")).toContain(
    "firmware",
  );
});

test("reads folders of the chosen Linux system and tells other network folders apart", () => {
  expect(ownFolder("\\\\wsl.localhost\\Ubuntu\\home\\me\\a b", "Ubuntu")).toBe("/home/me/a b");
  expect(ownFolder("\\\\wsl$\\ubuntu\\", "Ubuntu")).toBe("/");
  expect(ownFolder("\\\\wsl$\\Debian\\home", "Ubuntu")).toBeUndefined();
  expect(ownFolder("C:\\Users\\me", "Ubuntu")).toBeUndefined();
  expect(isNetworkFolder("\\\\server\\share")).toBe(true);
  expect(readFolder("welcome\nWHALESHARK-FOLDER /mnt/c/a b\n")).toBe("/mnt/c/a b");
  expect(readFolder("welcome\n")).toBeUndefined();
});
