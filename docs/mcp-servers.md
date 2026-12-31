# MCP servers

MCP servers give agents extra tools, such as your issues, notes or a database. You add one once on a
computer, and all agents there that can use it get it. Each computer has its own list. With
[a hub](hub.md), one server can also [work for all your computers](#use-one-server-on-all-your-computers).

Open **Settings**, then **MCP servers**. With more than one computer, choose one at the top.

This page describes the phone app. The desktop app has the same page and does the same.

## Ask an agent to add a local program

In a session, tell the agent which program to run, its public arguments and whether to use it in
this folder or every folder on this computer. For example, “Add a local MCP server named notes.
Run notes-reader with --local for this folder only. It needs a key named NOTES_KEY.”

If asked, check the program, arguments and folders before pressing **Allow once**. For a key,
check the destination again and use **Save key** in the private request. On the phone, press
**Enter key** first. Even in Full access, you choose whether to save the key. **Decline** leaves
the server out. Enter the key only in this private field. A regular secret request gives the
value to the agent.

The computer stores the key privately and supplies it to the program without giving it to the
agent. Check the addition in **Settings** → **MCP servers**. Start a new session to use the tools.
The program starts on demand.

The agent can add a new local name with at most one key. Use Settings for web addresses, sign-in,
other environment variables, more keys, hub sharing, edits or removal.

## Use an app in a conversation

On the phone and the desktop, a tool used by Codex can show a small app under its step.
Scroll to the step to load it. The app can follow your light or dark theme. On the desktop it can
use your colours and fonts too.

Press **Full screen** for more room. On the desktop, the app can also open full screen just after
you press something in it. Press **Exit full screen** to return to the conversation.
On the phone, drag up or down to scroll the conversation. In full screen, the same drag scrolls
the app. Press **Back** to return.

The app can use read-only tools on the same server. For other tools, check the name and
what will be sent before you press **Allow**. You also choose whether to open a link or
add text to your message. You still press **Send** yourself.

When you return, Whaleshark shows the saved view if it still has it. If the original
connection closed before the app loaded, that step can no longer show the app.
You can still read the step.

If the server is away, scroll away and back to try loading the app again.
Whaleshark also tries again when it reconnects if the step is in view. Neither runs the tool again.

## Add one with a web address

1. Press **Add**, or **+** when you already have some.
2. Type a **Name** and the **Web address** that the maker of the server gives you.
3. Press **Add** at the bottom.

If the server needs both a key and sign-in, add the key first. Whaleshark can then show whether
you are signed in.

If the server asks you to sign in, press **Sign in**. The page opens in
the browser of your phone, also when the computer has no screen. When you are done there, Whaleshark
comes back by itself. If it does not, the page says so, and you go back to Whaleshark yourself.

You have ten minutes. You can leave Whaleshark for the browser or for a password app in that time.
**Cancel** stops the sign-in. If the connection is lost, or if Android closes Whaleshark while you
are away, the sign-in stops as well. Whaleshark says so, and you press **Sign in** again.

## Use a key instead

Open **More** and choose **Key**. After you save, Whaleshark asks for the key. It goes to the computer
and is saved only there. The app never shows it again.

Most servers want the word **Bearer** before the key. Whaleshark adds it for you, and you can turn that
off. If a server wants its key in another header, press **Add a header**, type its name and turn on
**Keep secret**.

If a server wants you to register an app with it first, type the **Client ID** that you get under
**More**. Use `http://127.0.0.1/mcp/callback` as the address to go back to.

## Add a program

Some servers are programs that run on the computer. Press **Program** at the top of the form, and type
the program and its arguments, one on each line. Under **More** you can add variables. Turn on **Keep
secret** for one that holds a key.

Agents can run this program as you, so add only one that you trust. It runs only in folders that you
trust.

### Choose when the program starts

By default, a local program starts when an agent uses a tool. The first time an agent connects,
Whaleshark may run the program briefly to find out which tools it offers. It stops the program
after it has the list unless the agent has already sent work.

Other sessions on the same computer can reuse the list when the folder, program settings and
connection match. If the program asks the agent for information such as which folders it can
access, the list stays with that connection. After 15 minutes, the next connection checks again.
Changing the command or a saved key, or the program reporting a change to its tools, also clears
the list.

Once an agent uses the program, it stays available for more work. After ten minutes of inactivity
with no requests waiting, it stops. The next request starts it again.

Turn on **Start with every session** below the program settings if the program needs to watch
files or listen on a port before an agent uses a tool. It starts when an eligible session connects
and runs until that connection closes. Changing this switch takes effect on the next connection.
It leaves work in progress alone. The switch appears on computers that support this choice.

## Choose who gets it

On the phone, a new server is on for every session by default. On desktop, a new local server is
off unless you select **Offer to every session**. A copy added from a folder on desktop starts off too.
Turning a server off keeps its key and its sign-in.

Open the server to choose for one agent or one folder: **As usual**, **On** or **Off**. **Off** for
the folder or the agent always wins.

## Use one server on all your computers

If you use [a hub](hub.md), an MCP server can run there for the agents on your other computers. You add it
once, and enter its key or sign in once.

When you add a server, choose under **Where it runs**:

- **On the hub, for your computers**. This is chosen at first for a server with a web address.
- **Only on** the computer whose list you opened. This is chosen at first for a program, because a program
  often needs the files of one computer.

Know this before you put one on the hub:

- The hub sees what agents send to the server and what it returns.
- The key and the sign-in are kept only on the hub. Your other computers never get them, and the apps never
  show them.
- A program runs on the hub with the rights of your account there.
- Agents get the tools of the server. Prompts, resources and questions from a server do not come through
  the hub.

Agents see it with `hub-` in front of its name, such as `hub-tickets`. The question before an agent uses a
tool comes where the session runs, and says that the server runs on the hub. A server of your own cannot
get a name that begins with `hub-`. If a computer already had one with the same name, its own keeps the
name and the one of the hub is left out there. The page says so.

### Choose which computers can use it

Open the server and look under **Computers that can use it**:

- **Every computer** is every one that uses the hub, also one that joins later.
- **Chosen ones** are only those with a check mark. One that joins later cannot use it until you choose it.

**Last used** shows which computer used it last, and when. What was in the calls is not kept.

### Leave it out on one computer

Choose that computer at the top of **MCP servers**. The servers of the hub are under **On the hub**. Turn
off the switch, or open the server to leave it out for one folder or one agent.

### Move one you already have

Nothing moves by itself.

1. Open the server and press **Move to the hub…**.
2. Choose which computers can use it, and press **Move to the hub**.
3. Enter its key or sign in again. They are not copied. What you chose for agents and folders does not
   move either.

If you edit the original before the move finishes, the move stops. Check the copy on the hub
before using it. It still has the old settings.

The old one stays on until the one on the hub works for that computer. Then it switches off, even for
folders and agents set to **On**. Turning off the hub copy leaves the old one off.
If you turn the old one back on, your choices apply again.
Press **Remove…** there when you no longer need it. **Do not move** stops a move that is not done yet.

A server with an address that means the computer itself, such as `localhost`, cannot move: on the hub, that
address would lead to the hub.

For a server that is already on the hub's own list, open it there and press **Let other computers use
it…**. **Only for … again**, with the name of the hub, takes it back.

### When the hub is off

Sessions go on without these tools and say so in one line. The tools are back at the latest in the next
session. If the page says that the server on the hub is too old, press **Update** there.

## Import the ones you have

Press **Import servers**.

- **From agents** shows the servers in the settings of the agents on that computer. Choose the ones
  you want and press **Import**. The agents keep their own. Each one is off until you turn it on.
- **From a folder** shows the servers in the files of a folder. Press one to add a copy.

## When a row says something

| It says         | What to do             |
| --------------- | ---------------------- |
| **Signed out**  | Press **Sign in**.     |
| **Needs a key** | Press **Add the key**. |

For a server on the hub, the button also names the hub, because the key or the sign-in is saved there.

If the page says that the server is too old, press **Update**.

## Sign out or remove

Open the server. **Sign out** ends the sign-in for all agents on that computer. **Remove** takes
away access immediately and stops any running copies of the program. Its keys and choices for
agents and folders no longer apply.

For a local program, the computer keeps a private recovery copy under `mcp/removed` in its
Whaleshark data folder. Each copy has a `server.json` with the program settings and choices,
and a separate `secrets` folder if it had saved keys. To set it up again, use **Add** with those
settings, enter any keys and reapply the choices. Keep the recovery folder private.
