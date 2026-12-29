# Connect your phone

The phone app does the same work as the desktop app.

**Do agents run on your Windows computer?** Then go to
[A Windows computer](#a-windows-computer).

The phone connects straight to a Linux computer, so the desktop app does not have to run, or even
exist. You need Android 14 or later. The phone must be on the same network as the computer, or both
must use [Tailscale](connect-a-computer.md#from-outside-your-home). After that, one computer that the
phone always reaches can [lead it to the others](hub.md#reach-a-computer-through-the-hub).

## 1. Add the computer

**From your list**, when the phone is connected to one of your computers already: open **Settings**, then
**Connections**, and press **Connect** next to the other one. See
[Your computers on every device](your-computers-everywhere.md).

**With a code.** This is the shortest way, and you type nothing. Use it when Whaleshark is open on
the computer, or on another computer that is connected to it:

1. On the computer, open **Settings**, then **Connections**, and press **Add a phone**. If it says that
   something is missing, it also says what to do.
2. On the phone, press **Scan a code** in **Getting started**. Later, use **Menu**, **Connections**,
   **Add a connection**, then **Scan a code**. No camera? Open **Details** on the computer, press **Copy
   as text**, and paste it into **Paste a code** on the phone.
3. Both now show a number. When it is the same, press **Let in** on the computer.

The phone connects by itself, so go on with step 4. The code works for five minutes.
If the code matches a saved connection, the phone keeps the address that worked for next time.

**With its address**, when Whaleshark is not on the computer yet, or the computer has no screen. The
computer needs an SSH server.
[Prepare the Linux computer](connect-a-computer.md#1-prepare-the-linux-computer) shows how to turn it
on, and how to find the address and the user name.

1. In **Getting started**, press **Connect manually**. Later, use **Menu**, **Connections**,
   **Add a connection**, then **Connect manually**.
2. Fill in **Computer's address** and **User name**. You can also paste both at once, as
   `sam@192.168.1.20`. If the computer uses another port than 22, it is under **More**.
3. Press **Add**. If Android asks whether Whaleshark may find and connect to nearby devices, press
   **Allow**. It needs this to reach a computer on your own network.

## 2. Sign in, if you typed the address

The phone says that this is the **first connection** to the computer. If it is your own computer on
your own network, press **Trust and connect**. To be sure, open **How to check** and compare the
fingerprint there with the one of the computer. Then type the password of your user on the computer.
**Show** lets you see what you type.

The phone asks **Let this phone in without a password?** Press **Let in**, and you do not need the
password again, also not to install Whaleshark there. The app does not store the password. If you
press **Not now**, each step below asks for the password again.

If the phone says that it could not be let in, or you do not want to use the password at all, add its
key by hand:

1. On the phone, open **Settings**, then **Phone key**.
2. Press **Copy** or **Share**, and send the line to a place where you can copy it on the computer.
   This line is not secret.
3. In a terminal on the computer, run this with your line between the quotes:

   ```sh
   mkdir -p ~/.ssh && chmod 700 ~/.ssh
   echo 'PASTE THE LINE HERE' >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   ```

4. On the phone, connect again.

## 3. Put Whaleshark on the computer

If Whaleshark is not on the computer yet, the phone puts it there by itself when you add the
connection. It shows each step and goes on when it is done. You can look around meanwhile, but keep the
app open. **Cancel** stops it.

If it did not work, the phone says why, and **Try again** starts it once more. If you closed the app in
the middle or lost the connection, it goes on by itself the next time the phone connects, until it has
worked once or you press **Cancel**.

If you removed Whaleshark from the computer later, press **Install** in **Connection help**, or
**Install the server** on the page of the computer.

If agents have to go on working after you log out of the computer, open **Settings**, then
**Connections**, then the computer, then **Server**, and press **Keep it running** if it is there.

If you see **This build of the app has no server to install**,
[install the server by hand](../CONTRIBUTING.md#install-the-server-from-a-checkout).

### Updates of the server

When the app on your phone or your desktop is newer than the server on a computer, it updates the
server by itself at a quiet moment. Agents need not finish first: they go on by themselves after the
update. An agent that was compacting its conversation does that again, and then gets the messages
that waited. If that did not work, the computer's row says so, and **Try again** starts it once more. Press the computer to see why.
If a newer update fails to replace one that is waiting, **Try again** retries the newer update.
**Update now** and **Cancel** still apply to the waiting one.

To decide yourself, open **Settings**, then
**Connections**, then the computer, and switch off **Update by itself**.

You can also press **Update** next to the computer there, or on a page that needs a
newer server. **Update all**, above the computers, does every one at once.

- If something of your own runs there, such as a command in a terminal, a dictation or a download, the
  update waits until that is done, and then for a minute without one. **Update now** asks before it
  stops work. If you confirm only the sessions it names, other work can still hold up the update.
  The phone tells you when this happens. Try again once that work finishes. **Cancel** drops the update.
- For an agent that is in the middle of a command, it waits a minute at most.
- A server from before this was possible still waits until its agents are done.
- You can close the app. The computer finishes the update alone. Only where it says **Keep the app
  open** must it stay open.
- If your phone sees another device updating a server that is too old, it reconnects when the update
  installs the version that came with your phone app.
- If the new server does not start, the computer goes back to the one it had.

To **Roll back** to an earlier server, cancel any waiting update first. The apps wait for a
release newer than the one you cancelled before updating by themselves. You can still press
**Update**. If a folder is downloading or other work is running, wait for it to finish, then
press **Roll back** again.

## 4. When the computer is ready

One page then says that the computer is ready, and what you can do next. You need not choose anything.
Press **Done** when you like, and start a session as in
[Get started](get-started.md#start-a-session).

- **Agents:** each is ready, or has a button to install it or to sign in. **More agents** shows those
  that are not installed. After setup, you can [add an ACP agent](agents.md#add-an-acp-agent)
  from the side menu. If the list fails to load, press **Try again**.
- **Permissions** is there for the first computer on the phone. It says how much agents may do there
  without asking. **Full access** means that they never ask, which is quickest, and right for a folder
  that you can restore with Git. Press it and choose **Ask for everything** when there is no copy of
  the files, or when you want to see each step first. You find it later in **Settings**, then
  **Sessions**.
- **Folders:** press **Add** next to a folder of your other computers, or next to one where agents
  worked before. **Another folder** finds any other. See [Add a folder](#add-a-folder).
- **Tell me when an agent needs me** switches on notifications. **Allow background use** makes them
  come on time. To hear of sessions that start while the phone sleeps, choose [a hub](hub.md).

  Each session has one notification. When you answer in it, it shows that the agent works, and then the
  result. If the connection drops while you reply, open the session after reconnecting. If the
  question is still waiting, your reply is in the answer box. Press **Send** to try again.

  If the notification says **Answer not sent**, tap it to open the session and answer there.

To use GitHub, open **Forge**, press **Sign in**, then **Get a code**. **Copy** the code, press **Open
GitHub** and enter it there. Then come back to Whaleshark. If the computer has no GitHub tool yet,
Whaleshark downloads it there first.

## At home and elsewhere

You add a computer once. While the phone is connected, it learns every address of the computer on your
network and in Tailscale, and it uses the one that works. At home that can be the local address,
elsewhere the one of Tailscale. The page of the connection shows the addresses and which one is in use.

The phone uses such an address only when the computer there shows a host key that you accepted before.
It never asks for a password there. So [let this phone in](#2-sign-in-if-you-typed-the-address) on the
computer, or use Tailscale SSH.

## Add a folder

Press **Add a folder** in **Settings**, **Folders**, or in the folder choice of a new session. One
field takes a folder or a repository, and a new session in it opens when it is added.

- Before you type, it shows the folders where agents worked before, then what is in the place for
  new folders.
- Type a part of a name to find a folder or one of your repositories on GitHub. If there is no such
  folder, **Make a new folder** makes it, with Git, a README and a first commit, so a new worktree
  works at once. If the name is taken, it gets a number, and you see that before. If Git on the
  computer does not know your name and email address yet, the app shows the two commands that set
  them.
- Type a path, such as `~/work/notes`, for a folder anywhere on the computer, or press **Look
  elsewhere** and go there.
- Type `owner/name`, or paste an address, for any repository on GitHub. You see what it is, and
  whether it is private or public. Press it to clone it.
  A whole `git clone` or `gh repo clone` command can be pasted too. Only the repository is taken from
  it: options such as a branch, and the name of a folder, are left out.
- If the computer is not signed in to GitHub, press **Sign in** there. A public repository needs no
  sign-in.

New folders and clones go into `projects` in the home folder of the computer. To use another one, open
**Settings**, **Sessions** and press **Place for new folders**. Each computer has its own.

You can leave the page while the computer clones a repository. The list of sessions shows how far it
is, with **Cancel**, and says why if it fails, with **Try again**. If a clone fails while the app is
closed, you can try again when you reopen it. This includes computers you chose under **Also on**.
When the clone finishes, the folder is chosen for your next session.

If the folder holds settings or instructions for agents, Whaleshark asks **Trust this folder?**. Press
**Trust** only if you know where the folder comes from. A folder without them asks nothing.

With more than one computer, tick under **Also on** which others get the folder too, as in
[One folder on several computers](get-started.md#one-folder-on-several-computers).

Press a folder in that list, or **Folder** in the details of a session, for
[its page](get-started.md#the-page-of-a-folder): its sessions, **New session here** and how new ones
start.

## See which devices have access

If you lose a phone, open **Connections** on another device. You can check the last time it
connected and take away its access without setting up a hub.

- **On a computer**, open **Settings**, then **Connections**. Under **Phones** or **Phones and
  other devices**, each device has a row and each saved computer has a column.
- **On Android**, open **Menu**, then **Connections** and choose a computer. Below the names of
  phones connected now, **Devices on** that computer lists its pairings, including computers and
  disconnected phones.

A green dot and **Now** mean the device is connected. Otherwise you see when it last connected,
or **Never connected** if the computer has no time recorded. **No pairing** means the computer
reported none for that device. **Offline** means the app could not check. **This device** marks
the pairing you are using when the server can identify it.

Devices with the same key share a row, even when they have different names on different computers.
Two phones called the same thing can have separate rows. Without a key to match, a pairing gets
its own row on each computer.

Open a row to see the name on each computer, when the device was added if known and its last
connection. Press **Remove** beside a computer and check both names before confirming. This ends
that pairing and its open connections on that computer. Pairings elsewhere stay as they were.
Use another device to remove the pairing you are using.

### Sign out other devices

On a computer, press **Sign out other devices** beside the device heading. This covers **all saved
computers**, including any that are offline. On Android, the button below the list names the one
computer it covers. Repeat there for each computer you want to check.

Read the names in the question. **Cancel** leaves connections and codes alone. When you confirm,
each computer that carries out the request keeps your current connection and ends the other direct
pairings, including ones that are offline. All its outstanding pairing codes stop working, even if
someone has scanned a code and is waiting for you to answer. Directly paired devices need to pair
again to use that route. Their saved computers and local data stay in place.

### Finish an incomplete removal

- Check the result for each computer. Connect to any that were offline, update older servers and
  fix any reported problem with the keys file or disconnect. Press **Try again**. Only computers
  where the request failed are tried again, even after **Disconnect** and **Connect**.
  Reconnecting by itself never repeats the request. If you changed where a saved connection
  leads, check the new destination and choose **Sign out other devices** again to confirm the list.
  An older server can still list devices and remove one pairing at a time.
- **Added by hand** means access is managed separately. These connections appear while connected.
  A key may also be on a line you added yourself, even after you remove its pairing. Check
  `~/.ssh/authorized_keys` on that computer and remove the matching handwritten line if you want
  to end that access too. Close any remaining connections made by hand separately.
- A [hub approval](hub.md#take-a-device-away) can still let a device in. Connect to the hub from
  another device and use **Remove everywhere** in **Devices of the hub**. Check that the other
  computers have received the change.

If the app tells you the pairing ended, you can grant access again. On Android, choose **Scan a
code** on the connection page and [use a new code](#1-add-the-computer). On a computer, use
**Pair again** when another connection can pass the request on. After approval, only the saved
connection you chose switches to the app's key. Other connections to the same computer keep
their settings. You can also follow the instructions to connect by hand.

## A Windows computer

This is new. It was tried on a test computer with Windows Server, but not yet with a real phone and a
person's own computer.

You need no terminal, and nothing from step 1 to 3 above. The phone must be on the same network as
the computer, or both must use [Tailscale](https://tailscale.com/download).

**The phone can connect only while Whaleshark runs on the computer**, and the computer is awake. To
close the window and still connect, [keep it running](#keep-whaleshark-running).

1. On the computer, open **Settings**, then **Connections**, and press **Add a phone**.
2. Read what the phone will be able to do, and press **Continue**. Add only your own phone.
3. Press **Yes** when Windows asks for permission. It names **Windows PowerShell**, a part of Windows
   that Whaleshark uses for this. This lets phones through the firewall of Windows,
   to Whaleshark only. If Windows has a rule that blocks Whaleshark, the app says before that this
   turns it off.
4. Wait for the code. The first time, Linux gets an SSH server for phones, which takes a minute or
   two.
5. On the phone, press **Scan a code** in **Getting started**. Later, use **Menu**, **Connections**,
   **Add a connection**, then **Scan a code**.
6. Both show a number. When it is the same, press **Let in** on the computer.

Then go on with [step 4](#4-when-the-computer-is-ready).

### Keep Whaleshark running

After the first phone is let in, the app offers **Keep running in the background**. You can also turn
it on later in **Settings** of Whaleshark, then **Windows**.

Whaleshark then stays next to the clock of Windows when you close its window, and starts when you
sign in. Phones can connect, and automations run. Click its icon to open the window. Windows can hide
the icon behind the small arrow there.

To stop it, right-click the icon and choose **Quit**. Agents that are working finish first.

### When Windows counts your network as public

Windows calls each network private or public, and keeps other devices out on a public one. Many home
networks are marked as public by mistake. **Add a phone** says so when it matters. At home, do one of
these:

- **Make the network private.** In the settings of Windows, open **Network & internet**, then your
  Wi-Fi or Ethernet network, and choose **Private network**. This is the better choice, because it
  counts for this network only.
- **Choose "Phones on this network may connect too"** in **Add a phone**. This then holds for every
  public network that the computer joins, also the one in a café. Others there can reach the door for
  phones, but only a phone that you let in gets through it. To take this back, open **Settings** of
  Whaleshark, then **Windows**, press **Stop allowing**, and press **Yes** when Windows asks.

### After an update of Whaleshark

Windows lets in one version of the program. After an update, Whaleshark asks once whether Windows may
let phones in to the new version. Press **Allow**, then **Yes** when Windows asks. The phones that you
let in connect again, and what you chose about public networks stays.

If you pressed **Later**, the same button is in **Settings**, then **Connections**.

### What this changes, and how to undo it

- The door for phones is open only while a code is shown or a phone is let in. When you remove the last
  phone under **Connections**, the door closes and the SSH server for phones goes from Linux. An SSH
  server that you had yourself stays as it is.
- The rules in the firewall of Windows stay, also after you remove Whaleshark, because removing them
  needs an administrator. They name only the Whaleshark program, so they let nothing in without it.
  To delete them, press Start and open **Windows Defender Firewall with Advanced Security**, choose
  **Inbound Rules**, and delete those that start with **Whaleshark phones**. If phones are still let
  in, they cannot connect until you press **Add a phone** again.
- When you turn **Keep running in the background** off, or remove Whaleshark, it no longer starts when
  you sign in.

## Widgets for the home screen

Press and hold an empty place on the home screen, choose **Widgets**, then **Whaleshark**.

- **Sessions** shows your pinned sessions and those that run. You can also choose **Recently finished**
  to see sessions that finished, stopped or ended with an error in the last 24 hours. Idle sessions
  appear only under **Pinned**. When sessions need you, press the number at the top to open the next
  one. The microphone and the plus start a session by voice or by text.
  If all the computers you chose are offline, the widget shows their last known sessions and the
  oldest known reading time. While some are connected, only questions from those computers count.
  If you turn off every computer, the widget says **No computers selected**.
- **Usage limits** shows what is left of the limits of your agents. Make it small, and it shows only
  the limit with the least left. The time is the oldest reading among the limits you choose.
  If a refresh fails, the widget shows **Last known** and the reading time if available. The small
  widget says **Stale**. If a computer that supplied a balance disconnects, the widget keeps the last
  balance until you reconnect or forget that computer. Balances from other computers keep updating.
  With no reading to show, it says **Unavailable**.

When you place a widget, you choose what it shows. To change that later, press and hold the widget
and press the pencil. The time in a widget says when it was last read: a widget changes while the
app is connected.

Titles stay out of the widgets while **App lock** is on, or while **Show what is asked** is off.

## Remove the connection

On the phone, open **Settings**, then **Connections**, then the computer, then **Connection settings**, and press
**Remove connection**. The key of the phone stays on the computer. To take it away as well, open
[Connections on another device](#see-which-devices-have-access) and press **Remove** at the phone.
Without Whaleshark there, delete the line of the phone from the file `~/.ssh/authorized_keys`.
