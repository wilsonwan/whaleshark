# Get started

This page uses the desktop app. With only a phone, start with
[Connect your phone](connect-your-phone.md) and come back for the
[first session](#start-a-session).

First [install the app](../README.md#install) for your system. It opens **Getting started** the first
time, with the steps below. Press **Set up later** to leave it. **Help**, then **Getting started**,
opens it again.

## 1. Computer

Agents work in a server. This step is not there when the server runs already.

**On Linux**, press **Install the server** and confirm. The server starts now and keeps working
when you close the app. It usually starts with the computer. If it starts only when you log in,
the app shows a command an administrator can run to keep it working after you log out.

To keep receiving desktop notifications when you close the window, open **Settings**, then
**General**. Under **Your devices**, turn on **Keep running in the background**. This applies
only to this copy of the app. Closing the window now hides it. Choose **Open** from the system
tray icon to return to the same session, or **Quit** to stop desktop notifications. The Linux
server keeps running. If the desktop has no usable tray, the switch is unavailable and closing
the window quits the app. If the tray disappears, Whaleshark shows the window again. When
the tray returns, background mode resumes automatically if you had it turned on.

If the app does not open and a terminal shows **Cannot mount AppImage**, install the `fuse3` package,
for example with `sudo apt install fuse3`.

**On Windows**, the server runs in Linux, which you add once. Press **Set up Linux on this
computer**; [Linux on Windows](#linux-on-windows) says what that does. Then press **Install the
server** and confirm. It is downloaded, and starts each time you open the app. If you have more than
one Linux system, choose one under **Linux system**.

- If the server has stopped, press **Repair** and confirm. If the app has a newer server,
  it installs that version.
- If the app says that systemd is off, press **Turn it on**. This restarts that Linux system, so save
  your work in it first. Windows does not restart.
- When you close the app, agents that are working finish first. Then the server stops. Automations do
  not run while the app is closed or Windows sleeps, and
  [your phone](connect-your-phone.md#a-windows-computer) cannot connect. The app can also
  [keep running when you close its window](connect-your-phone.md#keep-whaleshark-running).

Do you have a Linux computer as well? You can [connect to it](connect-a-computer.md) instead.

## 2. Agents

Choose an agent that says **Ready**. New sessions start with it. One is enough.
If your saved choice is unavailable, **Getting started** highlights a ready agent for your first
session. Press **Continue** to use it without changing your saved choice.

If none is ready:

1. Press **Install** on the agent you want, and wait until it is there.
2. Press **Sign in** in the same place, and do what it shows. It closes when the agent is ready.

You need an account with the company that makes the agent. [Agents](agents.md) says more.

## 3. Permissions

Choose how much agents may do without asking. **Full access** is chosen at first, which means that they
never ask. That is quickest, and right for a folder that you can restore with Git. Choose **Ask for
everything**, if the agent has it, when there is no copy of the files, or when you want to see each
step first. You can change this later in **Settings**, then **Sessions**, and for each session.

## 4. Look

Choose light, dark, or the look of your system, and how large everything and the messages are.

## 5. GitHub

Whaleshark uses GitHub for pull requests, checks and publishing.

If you are not signed in, press **Sign in**, then **Get a code**. Press **Open GitHub** and enter the
code there. Press **Skip** if you do not use GitHub.

Signing in uses [GitHub's own tool](https://cli.github.com) on the computer with the server. If that
computer has none, Whaleshark downloads it first, about 15 MB, and keeps it in its own folder there.
If the step shows a command in place of **Sign in**, run that in a terminal, then press
**Check again**.

## 6. Notifications

Whaleshark can tell you when an agent asks something, finishes or fails. Press **Send a test** to see
whether your system shows it.

You can answer in the notification where your system shows buttons in it. **Deny** is there for every
approval. **Allow** is there only when the notification shows all of what the agent wants to do, so a
long command, or a change of files, has to be opened first. On Windows and macOS you can also write
the answer to a question there. Several
files that wait together have no buttons there: press the notification to see each file.

Your devices also tell each other what changed on your computers: when a device was let in, another
computer became [the hub](hub.md), an MCP server was shared through the hub, or guest links were
switched on. That is one quiet notice, with the names of the computers. The app in which you did it
yourself shows none.

## 7. Folder

Agents work in a folder on the computer with the server. Here you add the first one.

- **Git folders on this computer** lists the Git folders that Whaleshark finds in your home folder and
  in usual places there, such as `code`, `projects` and `Documents`. Tick the ones you want. Nothing
  is added until you press **Add it and start**. On Windows, **In Windows** below it lists the ones
  in your Windows folders, such as `Documents`, `Desktop` and `source\repos`. Agents and Git are
  slower in those.
- **Make a new folder** is for something that you start from nothing. Type a name and press **Make
  folder**. The folder goes into `projects` in your home folder, or press **Change…** and choose
  another place. If the computer has Git, the new folder starts with Git, a README and a first
  commit, so a new worktree works at once.
- **Another folder or repository** opens **Add folder**. See [Add a folder](#add-a-folder).

The agent can change the files in this folder. Use Git, or keep a copy, so that you can go back.

Then press **Start**.

## Add a folder

Press **Add folder**. You also find it in the folder choice of **New session**, and in the command
search under "github" or "clone". One field takes a folder or a repository, and a new session in it
opens when it is added.

- Before you type, it shows the folders where agents worked before, then what is in the place for
  new folders.
- Type a part of a name to find a folder or one of your repositories on GitHub. If there is no such
  folder, **Make a new folder** makes it, with Git, a README and a first commit, so a new worktree
  works at once. If the name is taken, it gets a number, and you see that before. If Git does not
  know your name and email address yet, Whaleshark shows the two commands that set them.
- Type a path, such as `~/work/notes`, for a folder anywhere on the computer, or press **Look
  elsewhere** and go there. On Windows, **Choose a Windows folder…** there takes one that you see in
  File Explorer. Agents and Git are much slower there than in a folder in Linux, so a clone is the
  better start for a lot of code.
- Type `owner/name`, or paste an address, for any repository on GitHub. You see what it is, and
  whether it is private or public. Press it to clone it. An address on another Git host works too.
  A whole `git clone` or `gh repo clone` command can be pasted too. Only the repository is taken from
  it: options such as a branch, and the name of a folder, are left out.
- What is **Already added** opens in place of a second copy.
- If you are not signed in to GitHub, press **Sign in to GitHub** there. A public repository needs no
  sign-in.

New folders and clones go into `projects` in your home folder. To use another one, go to **Settings**,
**Folders**, **New folders** and press **Change…**. Each computer has its own.

When you clone a repository for a new session, you can start writing straight away. The line below
the message shows how far the clone has got. **No progress** means the numbers and phase have
stayed the same for ten seconds. The clone keeps going. Use **Cancel** to stop it.

Press **Send** to start in the cloned folder once it is ready. **Edit** takes the message back
without stopping the clone. If you leave the message unsent, it stays a draft. You can work in
another session and use **Open draft** on the clone notice to return. Keep the app running for
a waiting message to send. While it waits, **New session here** on the same computer returns
to that draft. If you start another clone there, it downloads separately and the message stays
with the first clone. To replace the waiting message with work from an issue or pull request,
press **Edit** in **New session** first.

To use the draft in another folder on the same computer, choose **Change folder** and select
the folder. If a message is waiting, press **Edit** first. The text and attachments stay in the
composer. A running clone continues, but its completion no longer changes the chosen folder.

If cloning stops or fails, the message and attachments stay in the box. Open **Details** for the
Git error. Choose **Try again** to clone again, then press **Send** again when you are ready.
If the computer no longer knows the clone, check **Folders** before trying again.

If the folder holds settings or instructions for agents, Whaleshark asks **Trust this folder?**. Press
**Trust** only if you know where the folder comes from. A folder without them asks nothing.

A private repository is cloned with the GitHub sign-in of that computer. If GitHub's tool there is
set to SSH, your SSH key is used.

## One folder on several computers

Connected to more than one computer, you add a folder once. Under **Repositories also on**, tick the computers
that get it too. Each uses its own copy if it has one already, and clones the repository if not. One
that is off gets it when it is back. If a clone on an additional computer fails while the app is
closed, the sidebar shows why when you reopen the app. Press **Try again** or **Dismiss** there.

A folder that is on several computers is one line everywhere in the app. It is the same folder when
it comes from the same Git address. Without one, the name decides: if two such folders
only share a name, choose **These are different folders** in the menu of the folder.

In **Settings**, **Folders**, press a folder to see its computers, to add it to another one, or to
all with **Add everywhere**. Choose one computer at the top to add what your others have. A new name
counts for all computers. Whether you trust the folder is decided on each computer. When you remove a
folder, choose from which computers. It leaves Whaleshark, and stays on the disk.

## Arrange your folders

In **Settings → Folders**, **Folder order** starts on **Automatic**. Pinned folders come first.
Use **Pin** or **Unpin** in a folder’s menu to change which ones lead the list.

Choose **Manual** to keep the current order, or just move a folder. You can move any folder, even
one you haven’t pinned.

- On desktop, group the sidebar by folder. Drag a heading over the top or bottom half of another
  heading. The line shows where the folder and its sessions will go. Drop there, or press **Escape**
  to cancel. With the folder name focused, **Alt+Up** or **Alt+Down** moves it one place.
- In **Settings → Folders**, choose **Move up** or **Move down** in the folder’s menu. This works
  even when the folder has no sessions.
- On your phone, open **Folders** to choose the order. Open a folder and use **Move up** or
  **Move down** in its menu. In Manual, the sessions list groups conversations by folder.

Your order follows you across devices that share settings. New folders go at the end. A new
message or session leaves the folder in place. Moving folders keeps your pins, including their
order in the new session picker. Switch to **Automatic** to put pins first again. Switch back
to **Manual** to use your saved order.

## The page of a folder

Each folder has a page with its sessions and **New session here**. To open it, press the name of the
folder above a session, or choose **Go to folder…** in the command palette.

Under **New sessions here** you choose how sessions in this folder start: the agent and model, the
permissions, whether they work in a new worktree, and whether agents may use the folder's own
settings and hooks. Its name, its icon and **Remove folder…** are in the menu at the top.

Use [Title instructions](working-in-a-session.md#choose-how-sessions-are-named) to tell the
writer how to name sessions in this folder. Leave it blank to use each computer’s instructions.

Computers share the folder's name, icon, agent, model, worktree choice and title instructions.
Permissions and the folder's own settings and hooks stay with each computer. **Add** brings the
folder to a computer that does not have it yet.

### Choose which agents can work here

Open **Agents in this folder** on the folder page. If several computers have the folder,
find the switches under the computer you want. Each switch follows that computer until
you change it. **Set here** marks a choice that stays in effect even if the computer’s
setting changes. Choose **Use computer setting** to follow it again.

You can turn an agent on here while leaving it off elsewhere. It still needs to be installed
and signed in, and its permissions stay the same. The switches also apply to worktrees,
automations and work that one agent hands to another.

Turning an agent off in the computer settings keeps it out of new sessions and agent
switches. You can still write in existing conversations unless you turn it off in the folder.

Turning an agent off in the folder lets its current answer finish. You can still answer open
questions and read the conversation. Waiting messages stay on hold for you to send, including
subagent reports and follow-up instructions after you deny a request. Switch agents or choose
**Choose folder agents** to turn it back on. A new session uses another available
agent if your preferred one is off. If all are off, your draft waits until you enable one.

### Choose a folder icon

Open the menu at the top of the folder page and choose **Change icon…**. The preview beside the
folder name changes as you try each option.

- In **Symbols**, search by name or keyword, choose a symbol and pick a colour.
- In **Emoji**, pick a suggestion or type or paste one emoji. Flags and joined emoji work too.
- In **Initials**, edit the suggested letters and choose a colour. You can use one or two letters
  or digits.
- In **Pictures**, choose a picture by its path in the folder, or choose the first letter. If the
  picture disappears or a device cannot show it, that device shows the grey letter until it can
  show the picture again. The picture files stay as they are.

Press **Save** to use the icon on the connected computers that keep choices for this folder. If
one refuses, you can try saving again. When a computer supports only pictures and the letter, the
picker offers those two choices. **Cancel**, **Escape** or **Back** on the phone discards your edit.

To go back to automatic selection, choose **Use automatic icon** in the folder menu. Each computer
uses the best picture it finds for that device, or one grey letter if there is none.

## Start a session

1. **Start** opens a new session in your folder. Later, press **New session** and choose a folder.
2. Write what you want, for example: "Explain what this code does. Do not change anything."
3. Press **Send**.
4. If Whaleshark asks **Trust this folder?**, press **Trust** only if you know where the folder
   comes from. A trusted folder may run its own agent settings and tools, and tell agents what to do.

On the web and desktop, you can open another conversation and come back to **New session**.
Your unfinished message keeps its folder.

On your phone, you can share text or a picture from another app to Whaleshark. If you’re offline,
your phone keeps it until a connection works or you press **Discard**. For a picture, choose a
folder and an agent that accepts pictures. A waiting picture stays with the computer you chose.
If the message is full, remove an attachment to make room.

Already started in a terminal? On **New session**, choose the computer and press
[**Continue from the command line**](working-in-a-session.md#continue-from-the-command-line).
On your phone, it’s below the message box.

To use another agent or change what it may do, press the name of the agent and model.

Next: [Working in a session](working-in-a-session.md).

## When a session’s folder is missing

If a message cannot start because the folder is gone, look at the path at the end of the
conversation. You can still edit your message while you decide what to do.

- **Choose another place** if you renamed or moved the folder. Browse or type its new path on the
  same computer. This updates every session that uses the folder there. Check the warning before
  accepting a different repository or one Whaleshark cannot recognise.
- **Continue in an empty folder** if you only need the conversation. Press **Continue** to give
  this session its own empty folder. The heading says **No folder**. No files move and other
  sessions keep their original folder.
- **Check again** if you put the folder back. Whaleshark checks the original path and tells you
  if it is still missing or the computer could not check it.

When the folder is ready, press **Resume** to send a message that could not start, with its
attachments and quotes. Nothing is sent automatically. If you edit a message that came back into
the box, press **Send** to send your changes. If the failed message is already in the conversation,
**Resume** leaves any newer draft in the box. When the agent has already worked on a message,
you can send a new one. These choices do not restore lost files or missing worktrees.

## Linux on Windows

Windows 11 can have Linux in it. The part that does this is called WSL 2 and comes from Microsoft.

Whaleshark sets it up for you:

1. Press **Set up Linux on this computer**, then **Set up Linux**. This downloads about 760 MB.
2. Press **Yes** when Windows asks for permission. It names **Windows PowerShell**, a part of Windows
   that Whaleshark uses for this.
3. If Windows needs a restart, save your work and press **Restart Windows**. Whaleshark opens again
   after you sign in, and goes on by itself. It also goes on if you close it in between.

This adds Ubuntu, a Linux system, with a user named after your Windows user. That user has no
password, and Linux does not ask for one before a program changes the system. Agents run as that user,
so they can change everything in that Linux. As in any Linux on Windows, programs in it can also reach your Windows files and start Windows programs.

**You already have Linux in WSL 2?** Whaleshark uses it and sets up nothing.

If Whaleshark says that virtualisation is off, it has to be turned on in the settings that the computer
shows before Windows starts. The maker of the computer explains how. On a computer from work, ask the
people who manage it.
