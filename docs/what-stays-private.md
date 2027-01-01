# What stays private

There is no Whaleshark account and no Whaleshark service in the middle. Your apps connect straight to
your own computers.

## What stays on your computers

- Your sessions, your settings and the list of your folders are kept on the computer with the server, in
  `~/.whaleshark`.
- The [files of a project](projects.md#give-a-project-files) are kept there too, on the computer of that
  project. The agents of its threads can read them. Removed ones stay there as well.
- [Settings that are the same everywhere](same-settings-everywhere.md) are copied between your own
  computers by your app, and go nowhere else. Keys and passwords are not among them.
- The text of a message you did not send stays on the device you wrote it on.
- The apps reach another computer only over SSH, which encrypts what they send.
- [The list of your computers](your-computers-everywhere.md) goes the same way: names, user names, addresses
  and public host keys, and no password or private key.
- If you choose [a hub](hub.md), your computers hand the titles and short texts of their notices to it.
  It is one of your own computers, and it cannot open the others. An MCP server that you put on the hub
  makes the hub see what agents send to it and what it returns. When the hub leads your devices to
  your computers, it sees which device reaches which computer, when and how much, and never what.
- If you [let your computers work for each other](hub.md#let-your-computers-work-for-each-other), they
  speak with each other over SSH, directly or through the hub, which cannot read it. Your app gives each
  the public key of the other. The private halves stay where they were made. The agents of a computer that
  may use another one can read its sessions and the names of its projects. What they write goes to it.
- If you let [a guest](guests.md) watch a session, what that session says goes to their browser. Nobody
  can until you make a link. With **Anyone with the link** it goes through servers of Tailscale, which
  cannot read it.
- The private half of the phone's key stays on the phone. The desktop app's own key stays in its data folder.
- **Usage** always counts your sessions in Whaleshark. It [asks first](#what-usage-reads-from-your-agents)
  before it reads what your agents did outside Whaleshark, and the numbers go only to your own apps.
- Whaleshark collects no usage statistics and sends no crash reports. When the phone app closes by itself,
  the phone keeps [the reason](when-something-does-not-work.md#when-the-phone-app-closed-by-itself) for
  seven days, for you alone. Only the last one is kept.
- Each computer keeps [a record of what happened](#the-record-of-what-happened) for itself.
- With **This phone** selected for dictation on Android, the sound stays on the phone. Whaleshark
  keeps no recording or preview and sends nothing for clean-up. The final words become ordinary
  draft text. When you press **Send**, the message goes to the session’s computer, or waits on
  the phone until that computer reconnects. This choice stays on this phone. If offline speech
  is unavailable, Whaleshark asks you to choose where to dictate.
- Dictation with **A model on a computer** turns speech into text on the computer you choose. The
  sound goes no further.
- **Test microphone** in **Settings** records and plays inside the app, and the recording is not kept.
- **Read aloud** with **A model on a computer** sends the text to the computer you choose and no
  further.
- When a computer has no tools for Android, **Device** in the tools pane asks Google for the list of
  them, and downloads them from Google once you accept. The list of versions for a new emulator does the same. Google sees the address of that computer, as with any
  download, and nothing of what you do.
- In the desktop **Browser**, public websites receive requests from your desktop. Your chosen
  search engine receives search words only when you press Enter. The search settings stay on
  this device. **Recent pages** keeps titles and addresses, including search queries, in the
  window’s memory. The list stays out of conversations, settings sync and agent tools.
- Websites use temporary storage separate from development pages, agent pages and your system
  browser. Closing the page clears that storage. Switching from a shared development page to
  a website stops sharing. Websites have no **Share with agent** switch.
- **Agent browser access** is on by default on each computer. Only you can change it. A folder
  can override that computer’s setting for itself and its worktrees. Choose **Use computer setting**
  to undo the override. Changes apply when the agent next starts, including for pages you share.
- **Agent page** has separate cookies and storage. Only **Share with agent** gives access to
  **Your page**. **Stop** leaves the agent’s page with you. After Stop or closing the page, the
  agent must wait for your next message to open another, even across a reconnect.
- A picture of **Agent page** goes from the desktop to the session’s computer and the agent.
  Private fields are covered and app controls and overlays are left out. Other visible words and
  images can still be private. Use made-up data. The computer keeps the picture for up to a day
  for the agent to use as proof. A proof keeps its own copy in the conversation, available on
  desktop and phone after the page closes. The server’s activity log leaves out the image bytes.
- When an agent films the browser that you share, the film goes from your app to the computer of the
  session and stays there. One that the agent never shows you is deleted after a day. Whaleshark's record
  holds nothing of the page.
- A session’s Linux desktop has its own screen, clipboard and session bus. It does not show the
  screen of anyone signed in there. Its pictures and your input travel over your existing connection.
  Guests cannot see or control it. **Paste text on desktop** puts the whole text, including tabs and line breaks,
  on that desktop’s clipboard and then restores the previous text. Typing characters such as emoji
  can also use the clipboard. Programs on that desktop can
  read the clipboard. **A separate screen is not a sandbox.** Programs run as the agent’s user
  and can read and change the files that user can access.
- The screen of an emulator goes to your app while you look at it, and to an agent that you let work
  when it reads the screen, takes a picture or reads the log. Whaleshark's record holds nothing of it.
  What you type on an emulator with your phone goes only to that emulator, and the app asks the keyboard
  of the phone not to learn from it.
- **Read aloud** with the phone's own voice stays on the phone, unless you choose a voice marked
  **Online**.

## What Usage reads from your agents

Agents save their conversations on the computer where they run, also when you use them without
Whaleshark. **Usage** can count that work too, and show how much is left of your plan. It asks before
it does:

- For each agent you choose whether Whaleshark may read its saved conversations and ask it for your
  plan limits. Until you answer, and after a no, Whaleshark opens none of its conversations for Usage
  and does not ask it for limits.
- Your sessions in Whaleshark count in any case. So do limits that an agent reports by itself while it
  works in one of them.
- Each computer has its own answers. They are the same on every device that is connected to it.
- From the saved conversations Whaleshark takes the numbers of tokens, the cost, the model, the time and
  the folder. They stay on that computer and go only to your own apps.
- To change an answer, press **Change** at the end of **Usage**, or open the
  [page of the agent](agents.md#usage-outside-whaleshark). After a no, its work outside Whaleshark leaves
  all numbers at once. Nothing is deleted.

When you add a project, Whaleshark suggests folders where agents worked before. For that it also
looks into the saved conversations of agents that you have not answered for. It leaves out an agent
that you refused.

## The record of what happened

The server keeps a record of what it did and how long that took, so that you can find out why
something was slow or failed. It is on by default because it stays on the computer. It leaves it only
if you [name a receiver](#send-the-record-to-a-receiver) or make a file to pass on.

The apps add what you waited for there: how long opening a session, sending a message and connecting
took, and whether it worked. An app gives that only to the computer it was about. What it could not
give yet, such as a connection that failed, waits in the memory of the app, at most 100 entries, and
is gone when the app closes.

- **Where:** in the folder `~/.whaleshark/record` on the computer with the server. Only your user can
  read it.
- **What is in it:** times, sizes, counts, outcomes and error codes, the agent, the model, the kind of
  tool, such as "ran a command that tests", the version of Whaleshark and of the system, and ids that
  Whaleshark made.
- **What is not in it:** messages, answers, titles, commands, output, code, names of files, folders,
  computers or people, addresses, texts of errors, and keys. A model or tool that is not publicly known
  is written as "other".
- **How long:** it takes at most 32 MB. The oldest part goes when it is full, which takes days or weeks.
- **How to switch it off:** open **Settings**, then **Diagnostics**, and turn off **Keep a record of
  what happened**, on the desktop or on the phone. That also deletes it. Each computer has its own switch.

**Settings**, then **Diagnostics** shows what the record says: what failed, what got slower and where
the time went. Each computer reads its own record and answers only your app. The titles of the sessions
there come from your app, not from the record.

### A file to pass on

When you want someone else to look at a problem, press **Save to a file** in **Settings**, then
**Diagnostics**. The file has the record of the computers and the time you chose there, at most the last
seven days. In a terminal, this makes a file from the last three hours of one computer:

```sh
~/.local/share/whaleshark/server/current/whaleshark record export --since 3h --out what-happened.jsonl
```

- Sessions, folders and everything else with an id get a short number in place of it, such as
  "session-1". The id of the computer's server is left out.
- The times stay as they were, and so do the versions, the agent and the names of public models.
- It is plain text with one entry on each line. Read it before you pass it on.
- Nothing sends it or attaches it to a report. You do that yourself.

### Send the record to a receiver

If you run a telemetry service of your own, a computer can send its record there. This is off, and
nothing is sent, until you give an address. Each computer has its own setting, on the desktop:

1. Open **Settings**, then **Diagnostics**.
2. At **Send the record to a receiver**, press **Set up…**.
3. Type the address, and a key if the service wants one. It must take OpenTelemetry (OTLP) over HTTP as
   JSON, with the key as a bearer token.
4. Press **Test**. This sends two empty messages.
5. Press **Save**.

From then on the computer sends each new entry of its record, with the same content as the record and
nothing from before. The ids are sent too, so the receiver can tell your sessions and computers apart, but
not what they are called. The receiver also sees the internet address the computer sends from.

- **The address** must use `https://`. `http://` works only for a service on the same computer.
- **The key** is stored on the computer that sends, in `~/.whaleshark/record-receiver`. Only your user
  can read it, and no app gets it back.
- **When the receiver does not answer**, the computer tries again for as long as it runs, and keeps at
  most 4 MB waiting in its memory. What is lost there is still in the record on the computer.
- **To stop**, press **Edit…**, then **Stop sending**. That deletes the address and the key. Turning off
  the record stops it too.

## What goes to others

- **The company behind the agent** gets what the agent sends it: your messages, and the code and
  output that it reads. Its rules apply, not ours. Look them up before you use private code. Whaleshark can also ask it about your sign-in and,
  if you [allow that](#what-usage-reads-from-your-agents), about your plan limits.
- **Short texts**, such as the title of a session, are written by a model as well. The text goes to
  the company of the session's agent, or to the one you choose in **Settings**, then **Sessions**, as
  **Written by**. The writer receives your [title instructions](working-in-a-session.md#choose-how-sessions-are-named)
  separately from the messages it uses to name a session. The instructions stay out of the
  conversation. If you add or remove a key for **Model by API key**, the other apps connected
  to that computer show whether the key is set. The key stays on the computer. **Test** sends a
  fixed sample to the selected model. The **Git writing model** can receive changes and context
  for commits, pull requests and branch names. You can choose it separately from **Written by**.
- **Dictation**, if you choose **A cloud service**, sends your recordings to the company you choose.
  The computer you choose holds the key and sends them.
- **Clean-up by model** starts off. When enabled, the writer shown in **Dictation** receives
  dictated text and up to 250 characters of your draft on either side of the insertion. It never
  receives audio for clean-up. It may charge for usage. Your instructions and correction phrase
  are saved on the computer doing the transcription and included in its request. **Skip** stops
  waiting and cannot take back text already sent. Older versions send individual pieces without
  nearby draft text.
- **Read aloud**, if you choose **A cloud service**, sends the text of the answers you listen to, also
  in a voice conversation, to the company you choose. It may charge you for that. The computer you
  choose holds the key and sends the text.
- **One key for each company** serves both dictation and read aloud on a computer, unless you add a
  separate one. You still allow each of the two on its own. A custom address never shares its key.
- **A receiver of the record**, if you [name one](#send-the-record-to-a-receiver), gets the record of
  what happened from the computer you set it for.
- **GitHub** gets what you publish, and is asked about the pull requests of your folders, if you are
  signed in there.
- **Git** can contact the place your code comes from, for example before it makes a worktree.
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
change everything your user can, also outside the folder and in Whaleshark itself.

In the other [permission modes](agents.md#permission-modes) it asks you first, or decides itself when
to ask. That helps against mistakes, but a command that you allow outside a sandbox can still do
everything your user can. [What asking protects](agents.md#what-asking-protects) says which agents
have a sandbox.

For real distance, run Whaleshark's server and its agents where your files are not:

- as another user of the computer, one that cannot read your files, or
- in a virtual machine, which keeps more apart.

Do not let that user use `sudo` or Docker: with either, it can reach the whole computer. In a virtual
machine, do not share your own folders with it. Then [connect to it](connect-a-computer.md) like to
any other computer, sign in there only to what the agents need, and choose another one as your
[hub](hub.md).

## Problem reports

The app sends no report by itself. A [report](when-something-does-not-work.md#report-a-problem) opens as
a page on GitHub. It becomes public when you submit it.
