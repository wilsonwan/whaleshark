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
it, called WSL 2, and the app can set that Linux up for you. A
[phone can connect to it](docs/connect-your-phone.md#a-windows-computer) while the app runs, also with
its window closed. This is new. The whole way was tried on Windows 11 Home in a virtual machine, with
the phone app in an emulator, but not yet on a person's own computer or with a real phone.

macOS and iOS are not supported. **If you only have a Mac, you cannot run the server yet.** You need
a Linux or Windows computer.

## Install

There is no finished version yet, but you can try a **nightly**. A nightly is made automatically from
the newest work. No person has to try it first, so it can break.

1. Open the [list of releases](https://github.com/wilsonwan/whaleshark/releases).
2. Take the newest one that is called **Whaleshark**, then a version with **nightly** in it. Skip
   **Nightly feed**: there is nothing to install in it.
3. Under **Download**, press the file for your system. If you see no links there, open **Assets**
   below the list of changes:

| For                               | File                                       |
| --------------------------------- | ------------------------------------------ |
| Windows 11 x64                    | `Whaleshark-Setup-<version>-x64.exe`       |
| Linux x64 with a screen           | `Whaleshark-<version>-x86_64.AppImage`     |
| Android 14 or later               | `whaleshark-android-<version>.apk`         |
| A Linux computer without a screen | None. An app on another device installs it |

You do not need the other files. The apps use them to install the server and to check downloads.

You can also [build the app](CONTRIBUTING.md#build-the-apps) from the source code. An app you build
yourself cannot install the server on another computer or in WSL, so
[install it there](CONTRIBUTING.md#install-the-server-from-a-checkout) by hand.

**Linux**

1. Put the `.AppImage` file in a folder where it can stay.
2. In a terminal in that folder, run `chmod +x Whaleshark-*.AppImage`.
3. Open the file.
4. Press **Install the server** to run agents on this computer.

**Windows**

1. Open `Whaleshark-Setup-<version>-x64.exe`. Windows may warn you, because the file is not signed
   for Windows.
2. Whaleshark opens by itself when it is installed. The first time, this can take half a minute.
   Later, you find it in the Start menu.
3. If Windows has Linux in it, press **Install the server** to run agents on this computer. If not,
   press [**Set up Linux on this computer**](docs/get-started.md#linux-on-windows) first, or
   [connect to a Linux computer](docs/connect-a-computer.md).

To remove it again, see [Remove Whaleshark from Windows](docs/remove-from-windows.md).

**Android**

1. Download the `.apk` file on your phone. The browser may warn that the file might be harmful,
   because it is an app from outside the store. In Chrome, press **Download anyway**.
2. Open the file. If the message about it is gone, look in **Downloads** in the browser's menu.
3. The phone asks whether the browser may install apps. Press **Settings**, turn on **Allow from this
   source**, and press **Install**. You can turn it off again afterwards.
4. Google Play Protect may also stop at an app it does not know, and offer to scan it. That is normal
   for an app from outside the store.
5. Open **Whaleshark Nightly**.

**A phone and a computer without a screen**

This is all you need. You do not need the desktop app.

1. [Turn on the SSH server](docs/connect-a-computer.md#1-prepare-the-linux-computer) of the Linux
   computer, and write down its user name, address and fingerprint.
2. On the phone, press **Use address and password** and sign in once. Then press **Let in**, so that
   the phone does not need the password again.
3. Press **Install the server**.

[Connect your phone](docs/connect-your-phone.md) shows each step.

## Your first session

1. Connect the app to the computer with the server. On that computer itself, this happens by itself.
2. Install an agent and sign in to it.
3. Add a project: a folder with your code, or a new, empty one.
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
