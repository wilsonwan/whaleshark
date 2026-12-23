# What stays private

There is no Whaleshark account and no Whaleshark service in the middle. Your apps connect straight to
your own computers.

## What stays on your computers

- Your sessions, projects and settings are kept on the computer with the server, in the folder
  `~/.whaleshark`.
- [Settings that are the same everywhere](same-settings-everywhere.md) are copied between your own
  computers by your app, and go nowhere else. Keys and passwords are not among them.
- The text of a message you did not send stays on the device you wrote it on.
- The apps reach another computer only over SSH, which encrypts what they send.
- [The list of your computers](your-computers-everywhere.md) goes the same way: names, user names, addresses
  and public host keys, and no password or private key.
- If you choose [a hub](hub.md), your computers hand the titles and short texts of their notices to it.
  It is one of your own computers, and it cannot open the others. An MCP server that you put on the hub
  makes the hub see what agents send to it and what it returns. When the hub leads the desktop app to
  your computers, it sees which device reaches which computer, when and how much, and never what.
- The private half of the phone's key stays on the phone. The desktop app's own key stays in its data folder.
- Whaleshark collects no usage statistics and sends no crash reports.
- Dictation with **A model on a computer** turns speech into text on the computer you choose. The
  sound goes no further.
- **Read aloud** with **A model on a computer** sends the text to the computer you choose and no
  further.
- **Read aloud** with the phone's own voice stays on the phone, unless you choose a voice marked
  **Online**.

## What goes to others

- **The company behind the agent** gets what the agent sends it: your messages, and the code and
  output that it reads. Its rules apply, not ours. Look them up before you use private code. Whaleshark can also ask it about your sign-in and your limits.
- **Short texts**, such as the title of a session, are written by a model as well. The text goes to
  the company of the session's agent, or to the one you choose in **Settings**, then **Sessions**, as
  **Written by**.
- **Dictation**, if you choose **A cloud service**, sends your recordings to the company you choose.
  The computer you choose holds the key and sends them.
- **Read aloud**, if you choose **A cloud service**, sends the text of the answers you listen to, also
  in a voice conversation, to the company you choose. It may charge you for that. The computer you
  choose holds the key and sends the text.
- **One key for each company** serves both dictation and read aloud on a computer, unless you add a
  separate one. You still allow each of the two on its own. A custom address never shares its key.
- **GitHub** gets what you publish, and is asked about the pull requests of your projects, if you are
  signed in there.
- **Git** can contact the place your project comes from, for example before it makes a worktree.
- **[MCP servers](mcp-servers.md) and other tools** that you add get what the agent sends them. Their
  keys and sign-ins are saved on the computer that uses them, or only on the hub for a server that runs
  there.

## What the apps download

- Once a day, the app asks GitHub if there is a new version. GitHub sees your internet address. You
  can turn this off in **Settings**, then **About**.
- Speech models, voices, agents and the server are downloaded when you ask for them.
- GitHub's tool is downloaded from GitHub when you sign in there and the computer has none. A newer one
  comes with an update of Whaleshark.

## What agents can do

An agent works as your user on the computer with the server. In **Full access** it can read and
change everything your user can, also outside the project. Choose a
[permission mode](agents.md#permission-modes) that fits, and give it a user without private files if
you want more distance.

## Problem reports

The app sends no report by itself. A [report](when-something-does-not-work.md#report-a-problem) opens as
a page on GitHub. It becomes public when you submit it.
