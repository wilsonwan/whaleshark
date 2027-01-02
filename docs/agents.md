# Agents

Whaleshark does not contain an agent. It runs the ones you install: Claude Code, Codex, Antigravity,
Pi, OpenCode, GitHub Copilot CLI and Grok Build. Each has its own account, price and limits.

## Add an ACP agent

On a phone, open the side menu and choose **Agents** under **Manage**. On a computer,
open **Settings**, then **Agents**. Press **Add agent** and choose the computer where it
will run. Only connected computers that support this appear.

Search the ACP registry by name, registry ID or description. The list shows programs
for the selected computer and packages it can run with `npx` or `uvx`. A pinned package
takes precedence when both are available. The server keeps the supporting files
that come with a program. For `.tar.bz2` downloads, the selected computer needs
`bzip2` in `/usr/bin` or `/bin`. Older servers offer packages and local commands.

Open an entry to review its version, command, arguments, defaults and download size
when known. Follow the documentation or source link to learn more. The program runs
with your access on that computer. **Back** returns to your search. Browsing and
reviewing do not download the program.

Press **Install** or **Update** to download and start a program. For a new package,
press **Add**. The server checks the published checksum when available, starts
the program and asks it to open a session. You can **Cancel** while a download is
being installed. If the check fails, the previous version stays in place. Check
the release before retrying. After installation the agent’s settings open.
Sign in if asked. A ready agent is available in **New session**.

If the connection drops during a download, reconnect to the same computer and
check **Agents** before trying again. Reconnecting never restarts a download.

To add a separate local agent, choose **Use your own command**. Enter a name of up to
128 characters and a program name or absolute path on the selected computer. Put
each argument on a separate line. Spaces stay within the argument and quotes are
passed literally. The command and each argument can have up to 4,096 characters.
You can enter up to 64 arguments.
On a phone, press **Add variable** for each secret and enter its name and value separately.
On a computer, enter secret variables as `NAME=value`, one per line.
If you turn your phone or unfold it, the form keeps your command and variable names.
Enter secret values again before you press **Add**.
If the computer disconnects before you press **Add**, keep the form open.
You can finish adding the command when that computer reconnects.

Check the name, command and variables before you press **Add**.
For secrets, you see only the variable names.
The program runs with your access to that computer.
If your command fails, correct it and try again. Closing the form clears
your entries, including secrets. On a phone, you can still see the result under **Agents**.
If the connection drops after you press **Add**, check the list before trying again.

Open the entry to see the command and variable names or to sign in if needed.
On a phone, you can also press **Check again** or update the program here. Once it is ready, you can choose it for a new session.

### Use the agent’s choices and commands

Open the model picker. For an added agent, choosing a model leaves the picker open.
On the desktop, press **Ctrl+1** through **Ctrl+9** to pick from the visible models.
You can search first to narrow the list. On the phone, open **Agent options** in the model sheet.

An agent can offer a profile, a mode and other choices for the session. You can change
the profile without changing the model. A mode such as planning describes how the agent
works. Check **Permissions** separately to decide what it may do. Switching models
keeps the choices the new model offers. If the agent stops offering a choice, select
an available one and try sending your draft again. If the list is empty, choose
**Forget unavailable choices**.

Type **/** even before the first message to see commands and skills the agent reports
for this folder. With **No folder**, you see the agent’s default commands.
The list can change as the agent runs. Checking the list sends no message.

### Sign in to an added agent

In **Agents**, open the agent on the computer that runs it. If Whaleshark cannot tell
whether you are signed in, you can still choose a sign-in method. Changing the shared
sign-in stops sessions of this agent on that computer. Their history stays.

Use the link the agent gives you, answer its terminal prompts here, or fill in the
named variables and save them as secrets. Only the device that started an interactive
sign-in gets its output and can answer or stop it. Wait while Whaleshark starts a fresh
copy of the program to check the result. If sign-in times out, try again from **Agents**.

### Permissions and reopening

If the program has no recognised permission modes, **Auto** means it decides when to ask.
When a program asks to edit files and sends the changes, you can review them on your
computer or phone. If Whaleshark cannot show a question, it declines it when the program
offers that choice so the turn can continue.

A program that cannot reopen conversations stays open while idle. If it stops,
start a new session.
If a program stops offering models, choose **Agent's default** to clear a saved model.
Stop any running turns before [removing](#remove-an-agent) a program.

To run a registry agent with a different executable, open its settings on the
computer where you added it. Choose **Use your own command** and **Save command**.
The server checks it before switching. The agent keeps its settings, variables and
conversations. While **Local command** is active, registry updates are hidden.
Choose **Use registry program** to check and restore the installed version.
Both executables stay on the computer.

If the registry is unavailable, you can browse the last saved list. Open **Add agent**
again to see newer versions and check the command before pressing **Update**.
If someone removed the program, open the list again to add it.
Automatic updates skip these entries. Press **Remove** and confirm to remove the program from the list.
You can still read its conversations. They show its name with **(removed)**.

## Install and sign in

Open **Settings**, then **Agents**. With more than one computer, choose one at the top. Each has its
own list.

| It says             | What to do                                         |
| ------------------- | -------------------------------------------------- |
| **Not installed**   | Press **Install**.                                 |
| **Signed out**      | Press **Sign in**, then **Open the sign-in page**. |
| **Needs an update** | Press **Update**.                                  |
| **Ready**           | Nothing. It can work.                              |
| **Installed**       | Press **Sign in** if you have not signed in yet.   |
| **Unknown**         | Press **Check again**.                             |

**Installed** means that Whaleshark cannot tell whether you are signed in. It becomes **Ready** after
a sign-in in the app, or after the agent's first answer.

An install asks nothing and needs no administrator password. You can leave the page: it goes on, and
every app that is connected shows it. With more than one, the next waits for the one before it. Pi
needs Node.js. If the computer has none, or one that is too old, Whaleshark gets one that only Pi
uses.

On a computer with Windows, each agent is installed by its own command for Windows, which Windows
PowerShell runs. OpenCode and Copilot CLI come from WinGet. Pi needs Node.js 22.19 or newer there
before you press **Install**.

**What will run** under an agent shows the command before you press **Install** or **Update**, and
what Whaleshark gets first, if anything. Whaleshark saves the installer's script and then runs it, so
that it cannot stop to ask something.

If an install fails, it says why. Press **Try again** when you have done what it says. **Details**
shows the command and what the installer wrote.

A sign-in shows only what you have to do: open a page, **Copy** a code that the page asks for, paste
a code or key that you got, or choose from a few buttons. It closes when the agent is ready. If the
agent asks something that Whaleshark does not know, open **Show details** and answer it there.

If a message fails because you are not signed in, the conversation has **Sign in** and **Send
again**. You do not have to type the message again.

On the phone, the sign-in goes on while you are in the browser. Come back to Whaleshark when you are
done there.

Pi and OpenCode can use several companies. They first ask which provider you use.

A sign-in page of OpenAI for OpenCode ends at an address that starts with `http://127.0.0.1`. If the
agent runs on another computer, that page does not open. Copy its address and paste it into
Whaleshark.

## Check for agent updates

Each computer checks for stable releases once a day, even when both apps are closed. In
**Settings → Agents**, you can see when it last checked or press **Check again**. If a publisher
cannot be reached, you can still use an agent that was ready.

An ↑ beside the installed version means an optional update is available. Open the agent to compare
the installed version with the latest release found at the last check. If you installed a newer
version since then, both versions stay visible and no update is offered. You can keep working,
sign in or press **Update** when available.
**Needs an update** means the installed version is too old to use. With two or more updates,
press **Update all**. Whaleshark skips agents at work and goes on if one fails.

**Check for agent updates** starts on. Turning it off can delay new models and pauses automatic
updates without changing your preference. You can still ask for models and install required updates.
Custom agents and agents without a known release source keep their usual local checks.

**Update agents by itself while nothing is running** starts off. With it on, a computer waits
at least 24 hours after first seeing a newer release. Another release during that wait does
not reset the clock if the first release is still newer than your installed version. The agent's
installer may install the latest version. If the publisher check fails, a computer can still
update an agent below the supported minimum.

The computer waits while any session is working or waiting for an answer, another setup is
running or Whaleshark is updating. That includes sessions kept working between turns,
background commands, subagents and side chats that are answering.
If an automatic update fails, the computer tries that release once more after 24 hours, then
leaves it for you.

## Name and colour

You can call an agent what you like and give it a colour, so that you can tell sessions apart at a
glance. Open the agent in **Settings**, then **Agents**. On a phone, open **Agents** in the side menu.

- **Name** is saved when you leave the field or press Enter. Empty it to go back to the usual name,
  which then stands in small text below the title of the page while you use your own.
- **Colour** has twelve colours, and you can choose any other. The mark of the agent is then drawn in
  it, and so are its lines and bars in **Usage**. A colour that would be hard to see is shown a little
  lighter or darker. **Usual colour** takes your choice away.

Both show wherever the agent does, and they are the same on all your computers. A computer with an
older server shows the usual name until you update that server. Widgets on the home screen of your
phone keep the usual names and colours.

## Remove an agent

**Remove** on the page of an agent takes it out of the list and out of all pickers on that computer,
and nothing new starts with it. With several computers, each has its own button.

- An agent that **Whaleshark knows by itself** stays installed and signed in. Its settings, name and
  colour stay too. You find it at the end of the list, under **Removed**. Press **Add back** to have it
  again as it was. While new sessions start with an agent, choose another in **Settings**, then
  **Sessions**, before you remove it.
- For an agent that **you added**, its command, its variables and your settings for it are removed from
  that computer. Its program stays. To have it back, add it again.

Your conversations stay in both cases. To keep an agent in the list and only stop using it, turn it off
instead.

## Choose a model

Press the name of the agent and model at the message box. You can choose:

- the **agent** and its **model**. Larger models are often better at hard work, but slower and more
  expensive.
- the **effort**: how long the model thinks before it answers. Not every model has this choice.

Open an agent in **Settings**, then **Agents** to choose which models you can pick. Switch off the
ones you do not use, or press **Hide all** for a whole provider. A star puts a model in the
favorites.

You can add up to 20 models by ID. If the list already has 100 models, each new ID replaces a
model near the end of the list. The default and models you added stay on the list. If the
catalogue also lists an ID you added, **Remove** frees up a slot. The model may still appear
under its catalogue name.

The page says whether a model that the agent adds later starts switched on or off. After **Hide all**
for every provider, or with more than 100 hidden models, new ones start switched off. Press **Show
all** for every provider to have them switched on again.

The list follows what you do in Whaleshark: after you sign in to an agent, install or update it, or
change a key, the new models show on all your devices. After you signed in elsewhere, such as in the
agent's own program, open the list again. New models show within about a minute. To look at once,
open the agent in **Settings**, then **Agents**, press **…** beside its name and then **Check
again**. On the phone, press the round arrow at the top of the agent's page.

To turn the agent off, or to sign in with another account, press **…** beside its name. On the
phone, press the name.

On the web and desktop, **Model to start with** sets the model to use when you switch to that
agent in a session. If the model is unavailable, the switch still goes ahead and you see why
the model could not be set.

What a new session starts with is in **Settings**, then **Sessions**, as **Agent and model**.

### Copilot context and agents

Open the effort menu beside the message box, or the model sheet on Android. **Context window**
appears below effort when a Copilot model offers several sizes. The check marks your choice.
**Default** marks the suggested size. If a conversation has no saved size, the picker leaves
all sizes unchecked. A larger window lets the model use more tokens at once.
When the agent reports equal prices, Whaleshark prefers the largest window at that price.
A larger window can cost more per token. Check the rates beside it before choosing. For example,
**2× input, 1.5× output** means the price doubles for input and rises by half for output. An
unknown price difference does not mean the windows cost the same.

The picker and the model list in **Agents** show the retirement schedule and data retention
when Copilot reports them. A scheduled retirement date can pass while a model still works.
Custom models show the reasoning levels and default that Copilot reports for that model.

Before sending the first message, open **Agent** to choose a personal agent from
`~/.copilot/agents` or a repository agent from `.github/agents`. Local Markdown files appear
before you commit them. Only trusted folders offer repository agents. Choosing an agent never
changes folder trust. If two files use the same selection name, rename one to choose between them.

Leave **Ordinary session** selected to start without a custom agent. An explicit model choice
takes precedence over the agent's model. The conversation keeps the agent when you reopen it.
After moving a project or moving a conversation into a worktree, keep the same agent file name
and source so Copilot can find it again. A repository agent must be present in the worktree.
With **Automatic**, a suggested window still lets the computers choose where to start. Choosing
a window or a custom agent yourself keeps the session on the current computer.
Start another conversation to choose a different agent. You can still change the context window
during the conversation. If Copilot cannot confirm the change, check the message before retrying.

## Fast mode and model prices

Open **Usage** and choose **Cost**. When a turn used fast mode, **Cost by speed** splits
spending between standard and fast answers. **Extra for fast mode** estimates the difference
for the same tokens at the two rates. It is already in the total. **Partial** means some
answers could not be compared. **Unknown** means none could be compared. A cost reported
by an agent always takes priority. If a model has no separate fast rate, Usage estimates
fast spending at its standard or personal price and leaves the extra unknown for those
answers. Older history without a speed keeps its usual estimate.

Choose 24 hours, 7 days, 30 days or 90 days and filter by computer or agent. Open a model
for its tokens, cache hit rate and costs. On desktop, press Enter on the selected row.
While Usage has focus, C, T and L switch between Cost, Tokens and Limits.

Use **Price overrides** on desktop or **Model prices** on the phone. Or open a model and
choose **Edit price** or **Set price**. Check the computer and choose one agent or
**Any agent**. Enter input and output prices in US dollars per million tokens. A blank
cache price uses the input price. Zero means free. **Personal price** marks your rates.

If two names mean the same model, enter the name to combine and type or choose the other
name under **Count as**. Give the final name its price. For example, two names with
840,000 input tokens each now show 1.68 million tokens together. At $2 per million that
costs $3.36. This changes past and future reports when you save. The original history and
the model the agent runs stay the same. **Reset** brings back the separate names and any
price you gave the first name. You can undo a reset before saving or discard the draft.

## Usage outside Whaleshark

**Usage** can also count what an agent did without Whaleshark, and show the limits of your plan. It
[asks you first](what-stays-private.md#what-usage-reads-from-your-agents). To change your answer, open
the agent in **Settings**, then **Agents**, and turn **Usage outside Whaleshark** on or off. On the
phone it is on the page of the agent too. Each computer has its own switch.

The switch says what Whaleshark would read: saved conversations, plan limits or both. Sessions in
Whaleshark always count. The switch is not there when the agent has neither, or when the server is an
older one.

## Custom limits

To see a company allowance or your own counter, open **Settings → Agents** on desktop and
choose one computer. Under **Custom limits**, choose **Add source**. Enter the full HTTPS
address, a bearer key if needed and a name if you want one. A service on the same computer
can also use loopback HTTP. Leave the name blank to show the host and port.

Choose **Check and save**. The selected computer reads the address and checks the whole
answer before changing anything. It keeps the key in a private file there. When you edit,
leave the key blank to keep it at the same address. A different address needs its own key.

The address should return JSON like this.

```json
{
  "accounts": [
    {
      "id": "engineering",
      "label": "Engineering",
      "windows": [
        {
          "id": "week",
          "label": "Weekly allowance",
          "percentUsed": 34.5,
          "resetsAt": 1800230400000
        }
      ]
    }
  ]
}
```

That gives Engineering **65.5% left** under **Usage → Limits → All agents** on desktop
and Android. You can return up to 16 accounts with up to 16 limits each. Give each a stable
ID and a short label. Use Unix milliseconds for the next reset, or `null` if unknown.
If a refresh fails, the card shows when the figures were last read and what went wrong.

Turn the source off to stop requests and hide its cards. **Disconnect** also clears the key.
The address and name stay available under **Edit**.

## Permission modes

The permission mode says how much an agent may do without asking you.

| Mode                   | What it means                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------- |
| **Ask for everything** | It asks before it changes a file, and before commands that do more than read.      |
| **Accept edits**       | It changes files in the session's folder without asking. It asks before most else. |
| **Auto**               | The agent decides which actions need you.                                          |
| **Full access**        | It never asks. It can do what your user can do on that computer.                   |

If Auto refuses a step and the agent stops for it, the session needs you. Your answer is a message to
the agent: it does not allow anything by itself, and Auto still checks the step. This works with
Claude Code and Codex.

**New sessions start in Full access.** To change that, open **Settings**, then **Sessions**, and
choose something else for **Permissions**.

Not every agent has every mode. Pi, for example, only has Full access. If your default is missing, a
session starts in the nearest stricter mode the agent has. If it has none as strict, choose a mode for
the session yourself. An automation without a mode then fails and says so: choose one for it, or change
the default.

In Ask for everything and Accept edits, OpenCode works without subagents. It does that work itself, so
that every question reaches you. If you change from Full access to one of these while its
subagents run, they are stopped, and the conversation says so.

You can change the mode during a session. Press the name of the agent and model.

### What asking protects

Asking lets you see a step before it happens. It keeps an agent from a mistake that you would have
stopped. It is not a wall around the agent: a command that you allow can do what your user can,
also in Whaleshark, unless it runs in a sandbox. So read a command before you allow it, and take
care with an answer that also allows the next ones.

A sandbox is a limit that the computer sets on a command, whatever the command tries.

| Agent                                         | Sandbox for its commands                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Codex**                                     | On in every mode except Full access. To leave it, a command needs your yes, or in Auto that of Codex's own reviewer. |
| **Antigravity**                               | On in Auto. In Accept edits it only asks, unless you turn the sandbox on in Antigravity. Off in Full access.         |
| **Claude Code**, **GitHub Copilot**, **Grok** | Off, unless you turn it on in the agent's own settings.                                                              |
| **OpenCode**                                  | None. Asking is all it has.                                                                                          |
| **Pi**                                        | None, and it never asks.                                                                                             |

If you want real distance, see [What agents can do](what-stays-private.md#what-agents-can-do).

## Trust

If a folder holds settings or instructions for agents, such as `CLAUDE.md`, `AGENTS.md`,
hooks or MCP servers, Whaleshark asks **Trust this folder?** before an agent uses them. A trusted
folder may run its own agent settings, hooks and tools, and tell agents what to do. Press **Don't
trust** for code you do not know. If the folder holds none, nothing is asked until such a file
appears. A new folder that you make in Whaleshark is trusted from the start. You can change it in the
folder's settings.

This is separate from the permission mode. Choose both.
