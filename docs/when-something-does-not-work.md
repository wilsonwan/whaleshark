# When something does not work

Start with the check in the app. It tries each step and says which one fails.

- **Desktop:** **Settings**, then **Connections**, then the menu of the connection, then
  **Check the connection…**.
- **Phone:** open the connection, then **Connection help**.
  If you’re connected through the hub, the check passes even when no direct address answers.

## A slow computer

In **Settings**, open **Connections** and choose the computer to see how full the disk is and which sessions use the most processor time and memory. Under **In use now**, open a session by its title or choose **View processes** to see its programs here. The computer totals include everything running on it. **Processes** shows Whaleshark and its work. In this list, 100% means one processor core. A dash means a measurement is unavailable.

On desktop, **History** shows up to an hour of readings from this connection. Choose a time range to see which programs used the most processor time, including ones that finished. Expand a branch under **Running processes** to see its children. On the phone, expand a program to see its process ID and disk activity. Both apps stop taking readings when you leave the page.

On Linux, choose **Interrupt** to ask a program to finish. Check its name, process ID, session and computer before confirming. If it keeps running, you can separately confirm **Force stop**, which can lose unfinished work. Stopping a program leaves the conversation in place. Windows supports viewing processes only.

## The connection

| You see                                                               | What it means                                      | What to do                                                                                             |
| --------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **The server on … is not running**                                    | It stopped, or it has not started yet              | Wait a minute, then press **Try again**                                                                |
| **Cannot find** and a name                                            | No computer has that name                          | Check the spelling, or use the address                                                                 |
| **Connection refused**                                                | The computer is on, but SSH is not                 | [Turn on the SSH server](connect-a-computer.md#1-prepare-the-linux-computer)                           |
| **Connection timed out**, **No route to host**                        | The computer is off, asleep or on another network  | Turn it on. Away from home, use [Tailscale](connect-a-computer.md#from-outside-your-home)              |
| **needs you to sign in**, **did not accept the sign-in**              | It does not know your key                          | Press **Sign in** and type the password, or [copy the key](connect-a-computer.md#3-copy-the-key) again |
| **does not know this computer yet**, **does not know this phone yet** | It takes no password, and does not know your key   | Copy the line under the message, run it in a terminal on that computer, then press **Try again**       |
| **cannot be reached**                                                 | The computer is off, asleep or on another network  | Read the reason under the message, then press **Try again**                                            |
| **is offline**                                                        | The computer is off, asleep or on another network  | Turn it on or wake it. The app tries again when you come back to it, or press **Try again**            |
| **The host key of … changed**                                         | It is a different computer, or was installed again | See [below](#the-host-key-has-changed)                                                                 |
| **Whaleshark is not installed on …**                                  | The computer has no server                         | Press **Install the server**                                                                           |
| **The check was cut off**                                             | The connection ended during the check              | Press **Check again**                                                                                  |
| **This build of the app carries no server release**                   | You built this app yourself                        | [Install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout)                    |
| **This build of the app has no server to install**                    | You built this app yourself                        | [Install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout)                    |
| **Not supported**                                                     | The server cannot run there                        | Read the reason. See [What you need](../README.md#what-you-need)                                       |
| **needs an update**, **is too old for the server**                    | One of them is too old                             | Press **Update**, or update this app if it says so                                                     |
| **Whaleshark did not open**                                           | An earlier Whaleshark is stuck while it closes     | End the process that the message names, or restart the computer. Then open Whaleshark again            |
| **The update did not work**                                           | The old server still runs there                    | Read the reason under the name of the computer, then press **Try again**                               |
| **The server stops when you log out**                                 | Linux ends your programs when you leave            | Press **Keep it running**                                                                              |

On Windows, the server runs in Linux on the same computer:

| You see                                     | What to do                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **This computer has no Linux yet**          | Press **Set up Linux on this computer**. [What that does](get-started.md#linux-on-windows)                      |
| **Linux on this computer needs one change** | Press **Turn it on**. This restarts that Linux system                                                           |
| **… has no user yet**                       | Open it from the Start menu, choose a user name and a password, then press **Try again**                        |
| **Windows did not get permission**          | Press **Try again**, then **Yes** when Windows asks                                                             |
| **do not allow Linux on it**                | The people who manage the computer forbid it. Ask them, or [connect to another computer](connect-a-computer.md) |
| **virtualisation is turned off**            | Turn it on in the settings that the computer shows before Windows starts                                        |

When a phone cannot connect to [a Windows computer](connect-your-phone.md#a-windows-computer), first
see that Whaleshark runs there and that the computer is awake. Then open **Settings**, then
**Connections** on the computer:

| You see                                             | What to do                                                                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Windows does not count it as private**            | See [what a public network means](connect-your-phone.md#when-windows-counts-your-network-as-public)                                     |
| **no longer lets phones in**                        | Press **Add a phone**, then **Yes** when Windows asks. You can close the code, and the phones that were let in connect again            |
| **until Windows allows the new version**            | Press **Allow**, then **Yes** when Windows asks. [Why](connect-your-phone.md#after-an-update-of-whaleshark)                             |
| **uses port 28222**                                 | Another program is in the way. Close it, or restart Windows                                                                             |
| **block all incoming connections**                  | In the settings of Windows, open **Windows Security**, then **Firewall & network protection**, then your network, and turn that off     |
| **The people who manage this computer decide**      | Ask them to let phones through to Whaleshark                                                                                            |
| **a firewall from another maker**                   | If the phone does not connect, allow Whaleshark in that program                                                                         |
| Nothing wrong, and the phone still does not connect | See that both are on the same network. A guest Wi-Fi often keeps devices apart. [Tailscale](https://tailscale.com/download) works there |

If **Keep it running** needs an administrator, run this on the Linux computer, with your user name:

```sh
sudo loginctl enable-linger sam
```

## The host key has changed

Each computer has a host key, so that nobody can pretend to be it. If you installed the computer
again, a new key is normal. If you did not, do not connect, and ask the person who manages it.

If you know why it changed: on the desktop, run `ssh-keygen -R 192.168.1.20` in a terminal, with
your address. On the phone, open **Connection settings** and press **Forget host key**. Then connect
again and compare the fingerprint.

## Agents and sessions

If you moved or renamed a folder, open **Files** in one of its sessions and press **Choose another
place**. Pick the folder on that computer to keep its sessions, automations and settings.
OpenCode moves each conversation when you next use it. If Pi or a program you added cannot resume
a conversation, put the folder back where it was to keep working there.

| You see                                                | What to do                                                                                                                                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Start** cannot be pressed in **Getting started**     | You need an agent that is ready and a folder                                                                                                                                |
| **Not installed**, but you installed the agent         | Press **Check again**. If that does not help, use **Install** in Whaleshark                                                                                                 |
| A session does nothing and shows a question            | The agent waits for [your answer](working-in-a-session.md#answer-the-agent)                                                                                                 |
| **GitHub is not signed in on …**                       | Press **Sign in**                                                                                                                                                           |
| **could not download GitHub's tool**                   | See that the computer with the server is on the internet, then press **Try again**                                                                                          |
| **GitHub needs you to sign in again on …**             | GitHub no longer takes the sign-in that the computer kept. Press **Sign in**                                                                                                |
| **GitHub's tool is missing on …, or it is too old**    | You installed `gh` yourself and it is old, or Whaleshark has none for that processor. [Install the newest one](https://github.com/cli/cli/blob/trunk/docs/install_linux.md) |
| **The microphone is blocked**                          | Allow the microphone in the privacy settings of your system                                                                                                                 |
| Dictation hears nothing, or the wrong microphone       | Open **Settings**, then **Dictation**, and press **Record** next to **Test microphone**. Under **Microphones**, put the one you want first                                  |
| **Notifications** come late or never on the phone      | Open **Settings**, then **Notifications**, and press **Allow background use**                                                                                               |
| No notice when a session starts while the phone sleeps | Open **Settings**, then **Hub**, then **Computers on the hub**. It says which computer [does not reach the hub](hub.md#see-who-has-joined), and why                         |

## When something was slow

Each computer keeps [a record of what happened](what-stays-private.md#the-record-of-what-happened): what
its server did, how long that took and what failed, without your messages, names or code. It is in
`~/.whaleshark/record` and stays on that computer, unless you
[send it to a receiver of your own](what-stays-private.md#send-the-record-to-a-receiver).

Open **Settings**, then **Diagnostics**, on the desktop or on the phone. It shows what failed, what got
slower, where the time went and the longest turns, for all your computers or for one. **Ask an agent**
writes what was found into a new session on that computer, and you decide whether to send it.

To see more, ask the record on that computer in a terminal, also while the server does not run:

```sh
~/.local/share/whaleshark/server/current/whaleshark record summary --since 1h
```

It lists what failed and what was slow. `record show` with an id from that list, or with the id of a
session, says where the time went, such as "4 min 10 s: 2 min waited for you, 1 min 30 s the tests".
`record help` explains the rest. From another computer, put `ssh` and the name of the computer before
the command, and leave out the `~/`.

To let someone else look, [make a file to pass on](what-stays-private.md#a-file-to-pass-on).

## When the phone app closed by itself

Open it again. A line above your sessions says that it closed and when. Press **See why** to read the
reason, also without any connection. From there you can copy or share the report.

To find it later, open **Settings**, then **Diagnostics**, then **Why the app closed**. The phone keeps
only the last report, for seven days, and [sends it nowhere](what-stays-private.md). Read it before you
pass it on: a message in it can quote something that was open in the app.

There is no line after you closed or stopped the app yourself, or after an update.

## Report a problem

1. On the desktop, choose **Help**, then **Report a problem…**. On the phone, open **Settings**, then
   **About**, then **Report a problem**.
2. Say what happened and what you expected.
3. Press **Show details** to see what is added: versions, and no names or addresses.
4. Press **Open on GitHub**, read the page, and submit it. You need a GitHub account.

The report is public. Leave out names, passwords and private code. Report a security problem
[privately](../SECURITY.md) instead.
