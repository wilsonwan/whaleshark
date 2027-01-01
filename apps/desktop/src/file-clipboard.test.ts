import { spawnSync, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { gtkOwner, linuxFormats, publishFile } from "./file-clipboard";
import { markPaste, reclaimPastes } from "./paste-copies";

const start = vi.hoisted(() =>
  vi.fn<(program: string, args: string[], options: SpawnOptions) => unknown>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: start,
}));

function mockOwner() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    unref: vi.fn(),
    kill: vi.fn(),
  });
  start.mockReturnValueOnce(child);
  return child;
}

test.runIf(process.platform === "linux")(
  "an unfocused Wayland helper uses the X11 bridge and can outlive the app",
  async () => {
    vi.stubEnv("GDK_BACKEND", "wayland");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const child = mockOwner();
    const result = publishFile("/tmp/example.zip", () => true, "/tmp/marker");
    child.stdout.write("prepared\n");
    expect(String(child.stdin.read())).toBe("publish\n");
    child.stdout.write("ready\n");
    await result;
    const options = start.mock.lastCall![2];
    expect(options.env?.GDK_BACKEND).toBe("x11");
    expect(process.env.GDK_BACKEND).toBe("wayland");
    expect(options.detached).toBe(true);
    expect(child.unref).toHaveBeenCalledOnce();
    expect(child.stdout.destroyed).toBe(true);
  },
);

test("Windows starts the clipboard owner through a hidden, attached command interpreter", async () => {
  if (process.platform !== "win32") vi.stubEnv("SystemRoot", "C:\\Windows");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const child = mockOwner();
  const folder = mkdtempSync(join(process.cwd(), ".paste-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, "draft & notes.txt");
  writeFileSync(path, "notes");
  const result = publishFile(path, () => true, join(folder, "marker"), "win32");
  child.stdout.write("prepared\r\n");
  expect(String(child.stdin.read())).toBe("publish\n");
  child.stdout.write("ready\r\n");
  await result;
  const [program, args, options] = start.mock.lastCall!;
  expect(program).toMatch(/\\System32\\cmd\.exe$/i);
  expect(options.detached).toBeFalsy();
  expect(options.windowsHide).toBe(true);
  expect(options.windowsVerbatimArguments).toBe(true);
  expect(args.at(-1)).toMatch(
    /^""[^"]+\\powershell\.exe" -NoProfile -NonInteractive -STA -EncodedCommand [a-zA-Z0-9+/=]+"$/,
  );
  expect(args.join(" ")).not.toContain(path);
  expect(options.env?.WHALESHARK_COPY).toBe(path);
  expect(child.unref).toHaveBeenCalledOnce();
  if (process.platform === "win32") {
    const check = spawnSync(program, args, {
      ...options,
      input: "cancel\n",
      encoding: "utf8",
      timeout: 15000,
    });
    expect(check.stdout.trim()).toBe("prepared");
  }
});

const fakeGtk = `
import ctypes, os, time
from unittest.mock import Mock
gtk = Mock()
ctypes.CDLL = lambda name: gtk
gtk.gdk_atom_intern_static_string.return_value = 1
gtk.gtk_clipboard_get.return_value = 2
gtk.gdk_selection_owner_get.return_value = int(os.environ['OWNED'])
if os.environ.get('INTERRUPT') == 'owned':
    gtk.gtk_main.side_effect = lambda: os._exit(0)
def wait(seconds):
    assert seconds == 60 and gtk.gtk_main.called
    with open(os.environ['WHALESHARK_MARKER']) as marker:
        assert marker.read() == str(os.getpid())
    if os.environ.get('INTERRUPT'):
        os._exit(0)
    if os.environ['REPLACE']:
        path = os.environ['WHALESHARK_COPY']
        with open(path + '.new', 'w') as f:
            f.write('changed')
        os.replace(path + '.new', path)
time.sleep = wait
`;

test
  .runIf(process.platform === "linux")
  .each(["refused", "released", "changed", "owned", "waiting"])(
  "the clipboard owner handles a %s selection without the app",
  async (state) => {
    const root = mkdtempSync(join(process.cwd(), ".paste-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const folder = mkdtempSync(join(root, "paste-"));
    const path = join(folder, "notes");
    writeFileSync(path, "original");
    const interrupted = state === "owned" || state === "waiting";
    const result = spawnSync(
      "/usr/bin/python3",
      ["-I", "-c", fakeGtk + gtkOwner, ...Object.entries(linuxFormats(path)).flat()],
      {
        input: "publish\n",
        encoding: "utf8",
        env: {
          WHALESHARK_COPY: path,
          WHALESHARK_MARKER: await markPaste(path),
          INTERRUPT: interrupted ? state : "",
          OWNED: state === "refused" ? "0" : "1",
          REPLACE: state === "changed" ? "1" : "",
        },
      },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(state === "refused" ? 1 : 0);
    expect(result.stdout).toBe(state === "refused" ? "prepared\n" : "prepared\nready\n");
    if (interrupted) {
      expect(readFileSync(path, "utf8")).toBe("original");
      await reclaimPastes(root);
    }
    if (state === "released" || interrupted) expect(existsSync(folder)).toBe(false);
    else expect(readFileSync(path, "utf8")).toBe(state === "changed" ? "changed" : "original");
  },
);
