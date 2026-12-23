# Whaleshark

Whaleshark runs coding agents, such as Claude Code, Codex and OpenCode, on your own computers.
You give an agent a task from the desktop app or from your phone, answer its questions, and look
at what it changed. The two apps are equals: use both, or only one.

## What you need

| Part            | What it does                                | Where it runs                                                 |
| --------------- | ------------------------------------------- | ------------------------------------------------------------- |
| The server      | Runs the agents, next to your code          | Linux with systemd, x64 or arm64. On Windows 11 x64, in WSL 2 |
| The desktop app | Starts and follows sessions on your servers | Linux x64, Windows 11 x64                                     |
| The phone app   | Does the same from your phone               | Android 14 or later                                           |

You need one computer for the server, and at least one of the two apps. The server's computer does
not need a screen.

**A Windows computer alone is enough.** The server then runs in the Linux that Windows can have in
it, called WSL 2, and the app can set that Linux up for you. This is new: it works on a test computer
with Windows Server. It has not been tried on a person's own computer yet, and neither has the restart
that Windows can need during the setup. A [phone can connect to it](docs/connect-your-phone.md#a-windows-computer)
while the app runs, also with its window closed. That has not been tried with a real phone yet.

macOS and iOS are not supported. **If you only have a Mac, you cannot run the server yet.** You need
a Linux or Windows computer.

## Install

**There is no release to download yet.** For now, [build the app](CONTRIBUTING.md#build-the-apps)
from the source code. An app you build yourself cannot install the server on another computer or
in WSL, so [install it there](CONTRIBUTING.md#install-the-server-from-a-checkout) by hand.

**Linux**

1. Put the `.AppImage` file in a folder where it can stay.
2. In a terminal in that folder, run `chmod +x Whaleshark-*.AppImage`.
3. Open the file.
4. Press **Install the server** to run agents on this computer.

**Windows**

1. Open `Whaleshark-Setup-<version>-x64.exe`. Windows may warn you, because the file is not signed
   for Windows.
2. Open Whaleshark from the Start menu.
3. If Windows has Linux in it, press **Install the server** to run agents on this computer. If not,
   [get Linux first](docs/get-started.md#linux-on-windows), or
   [connect to a Linux computer](docs/connect-a-computer.md).

**Android**

1. Open the `.apk` file on your phone and allow the installation.
2. Open Whaleshark.
3. [Connect it to a Linux computer](docs/connect-your-phone.md).

The phone can also install the server on that computer and update it, without the desktop app. This
needs an app from a release.

## Your first session

1. Connect the app to the computer with the server. On that computer itself, this happens by itself.
2. Install an agent and sign in to it.
3. Add a project: a folder with your code.
4. Open **New session**, write what you want, and press **Send**.
5. Answer when the agent asks something, then look at what it changed.

A new session starts in **Full access**: the agent does not ask before it acts.
[Choose another mode](docs/agents.md#permission-modes) if you want to be asked.

## More

- [The guide](docs/README.md)
- [Report a problem](docs/when-something-does-not-work.md#report-a-problem)
- [Contributing](CONTRIBUTING.md)
- [Security](SECURITY.md)
- [Licence](LICENSE)
