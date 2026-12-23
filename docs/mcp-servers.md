# MCP servers

MCP servers give agents extra tools, such as your issues, notes or a database. You add one once on a
computer, and all agents there that can use it get it. Each computer has its own list.

Open **Settings**, then **MCP servers**. With more than one computer, choose one at the top.

This page describes the phone app. The desktop app has the same page and does the same.

## Add one with a web address

1. Press **Add**, or **+** when you already have some.
2. Type a **Name** and the **Web address** that the maker of the server gives you.
3. Press **Add** at the bottom.

If the server wants you to sign in, Whaleshark offers that next. Press **Sign in**. The page opens in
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

Agents can run this program as you, so add only one that you trust. It runs only in projects that you
trust.

## Choose who gets it

A server is on for every session unless you turn it off with its switch. Turning it off keeps its key
and its sign-in.

Open the server to choose for one agent or one project: **As usual**, **On** or **Off**. **Off** for
the project or the agent always wins.

## Import the ones you have

Press **Import servers**.

- **From agents** shows the servers in the settings of the agents on that computer. Choose the ones
  you want and press **Import**. The agents keep their own. Each one is off until you turn it on.
- **From a project** shows the servers in the files of a project. Press one to add a copy.

## When a row says something

| It says         | What to do             |
| --------------- | ---------------------- |
| **Signed out**  | Press **Sign in**.     |
| **Needs a key** | Press **Add the key**. |

If the page says that the server is too old, press **Update the server**.

## Sign out or remove

Open the server. **Sign out** ends the sign-in for all agents on that computer. **Remove** also
deletes its keys and what you chose for agents and projects.
