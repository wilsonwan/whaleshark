import { spawnSync, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { gtkOwner, linuxFormats, publishFile } from "./file-clipboard";

const start = vi.hoisted(() =>
  vi.fn<(program: string, args: string[], options: SpawnOptions) => unknown>(),
);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: start,
}));

test.runIf(process.platform === "linux")(
  "an unfocused Wayland helper uses the X11 bridge and can outlive the app",
  async () => {
    vi.stubEnv("GDK_BACKEND", "wayland");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      unref: vi.fn(),
      kill: vi.fn(),
    });
    start.mockReturnValueOnce(child);
    const result = publishFile("/tmp/example.zip", () => true);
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

const fakeGtk = `
import ctypes, os, time
from unittest.mock import Mock
gtk = Mock()
ctypes.CDLL = lambda name: gtk
gtk.gdk_atom_intern_static_string.return_value = 1
gtk.gtk_clipboard_get.return_value = 2
gtk.gdk_selection_owner_get.return_value = int(os.environ['OWNED'])
def wait(seconds):
    assert seconds == 60 and gtk.gtk_main.called
    if os.environ['REPLACE']:
        path = os.environ['WHALESHARK_COPY']
        with open(path + '.new', 'w') as f:
            f.write('changed')
        os.replace(path + '.new', path)
time.sleep = wait
`;

test.runIf(process.platform === "linux").each(["refused", "released", "changed"])(
  "the clipboard owner handles a %s selection without the app",
  (state) => {
    const folder = mkdtempSync(join(process.cwd(), ".paste-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const path = join(folder, "notes");
    writeFileSync(path, "original");
    const result = spawnSync(
      "/usr/bin/python3",
      ["-I", "-c", fakeGtk + gtkOwner, ...Object.entries(linuxFormats(path)).flat()],
      {
        input: "publish\n",
        encoding: "utf8",
        env: {
          WHALESHARK_COPY: path,
          OWNED: state === "refused" ? "0" : "1",
          REPLACE: state === "changed" ? "1" : "",
        },
      },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(state === "refused" ? 1 : 0);
    expect(result.stdout).toBe(state === "refused" ? "prepared\n" : "prepared\nready\n");
    if (state === "released") expect(existsSync(folder)).toBe(false);
    else expect(readFileSync(path, "utf8")).toBe(state === "changed" ? "changed" : "original");
  },
);
