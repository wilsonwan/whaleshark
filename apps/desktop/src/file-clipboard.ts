import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { windowsProgram } from "./platform";

export const linuxFormats = (path: string) => {
  const uri = pathToFileURL(path).href;
  return {
    "text/uri-list": uri + "\r\n",
    "x-special/gnome-copied-files": "copy\n" + uri,
  };
};

// GTK requests each advertised target separately from the owner, including on repeated pastes.
const gtkOwner = `
from ctypes import CDLL, Structure, CFUNCTYPE, c_void_p, c_char_p, c_uint
import sys
gtk = CDLL('libgtk-3.so.0')
class Target(Structure):
    _fields_ = [('name', c_char_p), ('flags', c_uint), ('info', c_uint)]
if not gtk.gtk_init_check(None, None):
    sys.exit(1)
gtk.gdk_atom_intern_static_string.restype = c_void_p
gtk.gtk_clipboard_get.restype = c_void_p
atom = lambda name: c_void_p(gtk.gdk_atom_intern_static_string(name))
board = c_void_p(gtk.gtk_clipboard_get(atom(b'CLIPBOARD')))
values = [arg.encode() for arg in sys.argv[1:]]
targets = (Target * 2)(Target(values[0], 0, 0), Target(values[2], 0, 1))
@CFUNCTYPE(None, c_void_p, c_void_p, c_uint, c_void_p)
def give(board, selection, index, data):
    value = values[2 * index + 1]
    gtk.gtk_selection_data_set(c_void_p(selection), atom(values[2 * index]), 8, value, len(value))
@CFUNCTYPE(None, c_void_p, c_void_p)
def clear(board, data):
    gtk.gtk_main_quit()
print('prepared', flush=True)
if sys.stdin.readline().strip() != 'publish':
    sys.exit(1)
if not gtk.gtk_clipboard_set_with_data(board, targets, 2, give, clear, None):
    sys.exit(1)
print('ready', flush=True)
gtk.gtk_main()
`;

// SetFileDropList publishes CF_HDROP. Keep the copy while that list still names it.
export const windowsDrop = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$files = New-Object System.Collections.Specialized.StringCollection
[void]$files.Add($env:WHALESHARK_COPY)
[Console]::WriteLine('prepared')
if ([Console]::ReadLine() -ne 'publish') { exit 1 }
[System.Windows.Forms.Clipboard]::SetFileDropList($files)
[Console]::WriteLine('ready')
do {
  Start-Sleep -Seconds 2
  try { $held = [System.Windows.Forms.Clipboard]::GetFileDropList().Contains($env:WHALESHARK_COPY) }
  catch { $held = $true }
} while ($held)
`;

export async function publishFile(path: string, current: () => boolean, released: () => void) {
  const windows = process.platform === "win32";
  const program = windows
    ? windowsProgram(process.env, "WindowsPowerShell", "v1.0", "powershell.exe")
    : "/usr/bin/python3";
  if (!program) throw new Error("Clipboard unavailable");
  const args = windows
    ? [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        Buffer.from(windowsDrop, "utf16le").toString("base64"),
      ]
    : ["-I", "-c", gtkOwner, ...Object.entries(linuxFormats(path)).flat()];
  const child = spawn(program, args, {
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: windows ? { ...process.env, WHALESHARK_COPY: path } : process.env,
  });
  await new Promise<void>((resolve, reject) => {
    let ready = false;
    let answer = "";
    const fail = () => reject(new Error("Clipboard unavailable"));
    const timeout = setTimeout(() => {
      child.kill();
      fail();
    }, 15000);
    child.once("error", () => {
      clearTimeout(timeout);
      fail();
    });
    child.stdin.once("error", fail);
    child.stdout.on("data", (chunk: Buffer) => {
      answer += chunk.toString();
      if (answer.includes("prepared") && !child.stdin.writableEnded) {
        child.stdin.end(current() ? "publish\n" : "cancel\n");
      }
      if (answer.includes("ready")) {
        ready = true;
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (!ready) fail();
      else if (code === 0) released();
    });
  });
}
