# The hub: notices also when nothing is open

Your phone keeps a connection to a computer only while a session there works or needs you. When an
automation starts at night, or you start a session on your desktop while the phone sleeps, the phone
does not hear of it.

A **hub** solves this. It is one of your own computers that is always on. Your other computers hand
their notices to it, and the phone keeps one quiet connection to the hub instead of one to each
computer. There is no account and no service of ours or of Google in the middle.

The hub can also run [MCP servers](mcp-servers.md#use-one-server-on-all-your-computers) for the agents
on all your computers, so that you set one up only once.

A hub can also lead your devices to a computer that they cannot reach directly. That is off until you
[switch it on](#reach-a-computer-through-the-hub).

You can also [approve a device once](#approve-a-device-once) for computers you choose.

It can also bring your computers together, so that
[one may work on another](#let-your-computers-work-for-each-other). That is off as well. Once they are
linked, you can [move a session to another computer](move-a-session.md).

The hub also makes the links with which [someone can watch a session](guests.md) in a browser. That is
off too, until you switch it on.

You do not need a hub. Without one, everything works as before.

## Which computer to choose

Choose one that is never turned off, such as a small server at home. If you have only one computer,
choose that one: your phone then hears of its sessions also when nothing was working before.

- **A laptop or a desktop** can be the hub, but notices wait while it sleeps or is off.
- **A Windows computer** works only for its own notices for now. Other computers cannot hand theirs
  to it yet. The page says so before you choose.
- Your other computers and your phone must be able to reach the hub: on the same network, or through
  [Tailscale](connect-a-computer.md#from-outside-your-home). They need not reach each other.

## Turn it on

You can do this in the desktop app or on the phone. Both have the same page.

1. Open **Settings**, then **Hub**.
2. Choose a computer. The page marks one as **Suggested**. On the desktop, press **Choose** next to
   it.

The computers that the app is connected to join by themselves. One that is not connected now says **Not
a member**, and joins the next time that it is.

The choice goes to your other devices with [your settings](same-settings-everywhere.md), so **Same
settings on all my devices** must be on. Another device does not use the hub before you say so there:
its **Hub** page names the computer. Switch on **Use on this phone**, or press **Use it in this app** on
the desktop. If you did not choose that computer yourself, do not do this. Open **Computers on the hub**
and press **Turn off the hub**.

## On the phone

The phone needs two things from Android, and asks for them when you switch on **Get notices on this
phone**. **Hub**, then **Notices**, shows what is still missing:

- **Allow notifications**, to show you the notices.
- **Allow background use**, so that Android does not cut the connection while the phone sleeps.

Android shows a small lasting notification while the phone listens to the hub. It makes no sound. When
the phone is in deep sleep, a notice can come some minutes late. The phone fetches what it missed, and
the hub keeps notices for a day.

Tap a notice to open its session. The phone then connects to that computer itself. When it cannot
reach the computer directly, it can go [through the hub](#reach-a-computer-through-the-hub). The hub
cannot read your answers.

To stop this for one phone only, switch off **Get notices on this phone**.

The desktop app takes no notices from the hub, because it is connected to your computers while it
runs.

## See who has joined

Open **Settings**, then **Hub**, then **Computers on the hub**. It lists your computers under
**Computers that send their notices**:

| You see                           | What it means                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------- |
| **Member · Reached**              | It works                                                                                      |
| **Member · Not reached now**      | It has joined, but the hub has not heard of it just now. The line says when it last did       |
| **Not a member**                  | Connect this device once to that computer and to the hub                                      |
| **Checking**                      | This device waits for the hub to say who has joined                                           |
| **Its server is too old to join** | Press **Update** there                                                                        |
| **Waiting for the hub**           | The SSH server of the hub takes no new connections for a moment. The computer joins by itself |
| **Could not join**                | The line below says why. Do what it says, then press **Try again**                            |
| **Member · Cannot reach the hub** | The computer has no way to the hub. The line below says what helps                            |

**This app has no host key for the hub** means that the desktop app cannot be sure which computer the
hub is, so it does not pass its address on. Run `ssh` with the address of the hub once in a terminal,
compare the fingerprint, and try again.

Press a computer to remove it. The hub takes nothing more from it at once, and it loses the MCP servers
of the hub, also in the middle of a call. It stays away, also when you choose another hub, until you
press **Add**.

## When the hub uses Tailscale SSH

With **Tailscale SSH** switched on, Tailscale itself answers SSH at the Tailscale address of the hub, in
place of the SSH server there. Your computers notice this and hand over their notices, use the MCP
servers and lead your devices as always. There is nothing to set up, as long as the SSH rules of your
tailnet let the computer sign in to the account that runs Whaleshark on the hub.

- **The rules ask for a check.** With `"action": "check"`, Tailscale wants a person to confirm in a
  browser. Whaleshark works in the background and cannot do that. Change it to `"accept"` for the hub, or
  run `tailscale set --ssh=false` on the hub so that its own SSH server answers again.
- **The rules do not let the computer in.** Allow it in **Access controls** on Tailscale's website, or
  switch Tailscale SSH off on the hub as above.

The rules of your tailnet decide who may sign in like this, and whoever may has a terminal on the hub.
Whaleshark still refuses a computer that you removed from the hub, but it does not take away that
terminal. To do that, change the rules.

A computer remembers at which address it last reached the hub and tries that one first. A laptop that
joined at home goes on through Tailscale when you leave, and the other way round.

You need not keep these addresses up to date. Each time a computer hands something to the hub, the hub
says where it can be reached now, on your network and in Tailscale, and the computer keeps that. It
uses such an address only when the hub shows one of the host keys there that it had when the computer
joined.

## Approve a device once

This needs a version of the app and servers that supports devices of the hub. Until the app offers
the switch, let each device in separately as before.

1. Connect to each computer you want to include. Once it has joined, open **Hub**, then **Computers on
   the hub**, and switch on **Let in the devices of my hub** there. It starts off on every computer. You
   can leave it off on any of them.
2. On a device that Whaleshark let in on the hub, connect to the hub and approve the new phone or
   desktop app for the hub. Check the device first. Pairing it or adding a key by hand alone does
   not put it on this list.
3. Connect the new device to the hub. It can now find the computers you included and sign in with
   its own key. If a computer's host key differs from one it already knows, stop and check the
   computer. A computer that is away picks up the change next time it reaches the hub.

If you remove a connection on one device, the hub leaves it off that device. You can
[connect again](your-computers-everywhere.md#connect-to-a-computer-from-the-list) when you want to.

The hub can have 32 devices. Each computer also has room for 32, including ones you let in there
yourself. If it is full, remove a device you no longer use.

### Take a device away

On the phone or in the desktop app, connect to the hub and remove the device from the hub's list.
Use another device if you are removing the one in your hand. This ends its connections and takes
away access on the hub and each computer with the switch on, even where you let it in separately
before. **Still to do on moon** means moon has yet to confirm. Until it does, the device may still
get in there. Only approving it again at the hub brings it back on the list.

If a computer reports the same key on a line you wrote yourself, remove that line yourself from
`~/.ssh/authorized_keys` there. Check computers you left out separately. This switch and removal
do not change the rules of Tailscale SSH.

Switch off, remove a computer, change hubs or turn off the hub, and the lines that came from the
hub go away. Review which devices would lose access first, especially the one you are using.
Choose the ones to keep on that computer. They become devices you let in there yourself. Lines
that were already there stay. If you cancel any review while changing hubs or turning off the
hub, every computer keeps its settings. If a new device appears after you review a computer,
the app asks you to try again. A new hub needs its own approval on each computer.

## Reach a computer through the hub

Your laptop or phone is away from home, and a computer there has no address that it can reach. When
both can reach the hub, the hub can lead the app to that computer. This works in the desktop app and on
the phone, also when you have only a phone.

Open **Settings**, then **Hub**, then **Computers on the hub**, and switch on **Reach my computers
through the hub**. This is one switch for all your computers. The SSH server of each computer can then
be reached from the hub. A computer that is not connected now follows when it is next connected.

There is nothing more to do. The app always tries the computer itself first. When it does not answer
for some seconds, the app goes through the hub. **Connections** then says **through the hub** next to
its address, on the phone when you open the computer there. Sessions, notices, terminals and the pages
of its programs work as always, only a little slower. When the phone leaves your Wi-Fi, it goes on
through the hub by itself. A connection through the hub stays when the computer can be reached
directly again. The next one is direct.

The list below the switch says for each computer whether the hub can lead to it. To leave one out,
switch it off there.

- Each computer keeps one connection to the hub for this. No computer opens a new port.
- The computer needs an SSH server. One without it, such as a Windows computer that only runs the app,
  cannot be reached like this.
- The hub leads to a computer only when this app has been connected to it before, or another of your
  devices let it in, or it got its first host key from the hub as an approved device.
- The SSH server of the computer sees these connections as coming from the computer itself
  (127.0.0.1), so its rules by address do not see the real device.
- Another of your devices does not use this before you say so there, on its **Hub** page.

Switch it off, remove a computer, or turn off the hub, and the connections through it end at once. To
switch it on again for a computer, your app must be able to reach that computer directly once. So when
the app is connected through the hub at that moment, it asks first and names the computers.

## Let your computers work for each other

You can link your computers. An agent on one can then start sessions and subagents on another, follow
them, and hear when they end. You ask for it in your own words, for example "run the tests on the desktop
as well", and the agent chooses the computer. The coordinator of a project can
[start a thread there](projects.md#a-thread-on-another-computer) too.

Open **Settings**, then **Hub**, then **Computers on the hub**. Each computer has two switches under
**Work on other computers**. Both are off until you switch them on:

- **Its agents may use my other computers**: work may go out from this computer.
- **Takes work from my other computers**: work may come in to this computer.

A link goes one way, from a computer with the first switch on to one with the second switch on. For both
ways, switch on both on both computers. A link is not passed on: when the laptop may use the desktop,
and the desktop may use the server, the laptop may not use the server through the desktop.

- **You switch it on in an app.** The app must be connected to both computers once, because it gives each
  the key of the other. It says so while it waits for one of them.
- **Another of your devices asks first.** It makes no link for a switch that was not pressed in it before
  you press **Use it in this app** there.
- **Switching off works at once** on each computer that is connected, and ends what is open. A computer
  that is away hears of it when it is next connected. The other side has closed its door by then, so
  nothing goes through in the meantime.
- **The computers find each other by themselves**: on the same network, through Tailscale, or through the
  hub. The way through the hub needs **Reach my computers through the hub**.
- **A computer that takes work** needs an SSH server, and cannot be the Linux of a Windows computer for
  now.

What an agent can do on a linked computer:

- **It sees** which linked computers can be reached, which of its projects and agents they have, and how busy
  they are.
- **It works with the sessions there as with those at home**: it may read, message, wait for and stop them.
  It never gets a higher permission mode there than it has at home. When you lower its mode, the work that
  it started there gets the lower mode too, or stops when its agent there has none that low. Only you answer
  a permission request there.
- **The other computer uses its own copy of the project.** The project must be there already. Nothing is
  cloned by itself. In a Git repository, work begins at a branch that was pushed to `origin`, or to the only
  remote when it has another name. What you did not commit or push stays behind, and the agent is told so.
  Files cannot be attached for another computer.
- **When the connection breaks**, the work there goes on. The agent is told after two minutes, and hears of
  the end when the computer is back.
- **Results come back by themselves**, from a subagent and from a session that an agent started there for
  you. For such a session, both computers need a version of Whaleshark that can do this. With an older one,
  the agent is told to look for itself.
- **You see the session in your list**, below the one that started it, with the name of its computer. The
  line in the conversation opens it. The app must be connected to both computers. When one of them is away,
  the session shows that and stays as it was last known.
- **Some sessions stay at home**: one that another computer asked for, one that began with an issue or a
  pull request, and one that guests may write to cannot use other computers.

### Let a computer choose where work goes

When you do not name a computer, new work starts at home. Switch on **Share the work** below a computer
to change that. An agent there may then leave the computer open, and the server gives the work to the
computer with the most room, which can also be the one at home. This is off at first. When you name a
computer, the work goes there, whatever the settings below say.

On Android, open **Settings → Hub → Computers on the hub**. Connect to each computer to see its
sharing settings below its switches. If they are missing, check that the computer knows this hub
and has a server that supports sharing. Changing a setting leaves the switches and the confirmation
on this phone alone.

On the phone and in the desktop app, a new session begins with **Automatic** when a computer with
the folder shares its work. The app asks that computer to choose among connected computers with
an active copy of the folder. The conversation opens on the one it chooses. Tap **Automatic** and
pick a name to decide for yourself, including the computer you started on. You can switch back
to **Automatic** in the same list. On Android, a saved draft remembers the computer you picked
even after the app restarts.

On the phone, voice conversations, sessions without a folder, messages with files, work on an
issue or pull request and sessions using ultracode stay on the original computer. A new worktree
can run elsewhere only when it starts from a remote branch. If fetching that branch fails,
**Start without fetching** retries on the computer already chosen while the request stays the same.

- **A computer is left out** when it cannot be reached, does not have the folder, or the agent is not
  signed in there or is at its limit.
- **Among the others, room counts**: how busy the processors were in the last minute, how much memory is
  free, how long work waited for the computer when it runs Linux, and how many agents work there. Work that
  was just given to a computer counts as well, so that several starts do not all go to the same one.
- **A computer that is often away**, such as a laptop that you close, comes last.
- **When all are full**, the work waits in line, and the agent hears that it waits. A new session of yours
  waits while you stay on its page, which shows its place. **Stop waiting** keeps your text.

Each computer that takes work, or shares its own, has these settings:

- **Gets shared work**: **Prefer**, **Normal**, **Less often** or **Never by itself**.
- **Agents at once**: how many may work there before it counts as full. At first this goes by the size of the
  computer: one for every two processors and every 3 GB of memory, whichever is fewer.
- **Permissions of that work**, on a computer that takes work: the most that the work of the others may do
  there. **The same as at home** means that the permission mode of the agent that asks counts. A
  lower choice also counts for the work that already runs there. On the phone, choose **Inherit**
  to use the requesting agent’s permissions. A cap can only restrict them.

On Android, **Never chosen automatically** still lets you name that computer. Set **Agents at once**
from 1 to 100 or reset it to the size-based value. A full computer gets no more shared work.

Choose with care which computers may use the others. An agent on a computer whose first switch is on
can reach further than that computer. This counts most for the hub itself.

### Compare shared work settings

Open **Settings → Hub → Computers on the hub → Work on other computers**. Above the individual
computers, open a value or **Values differ** to see which computers use each value. You can
close the list without changing anything. When values differ, choose **Use this on all connected
computers** under one of them to copy it once.

- **Share the work** applies where agents may already use other computers.
- **Gets shared work** applies where the computer takes work from others or shares its own work.
- **Agents at once** applies to those same computers except the ones never chosen automatically.
  Each name shows whether the limit comes from size or was chosen, with the size default beside
  a chosen limit. Copying a number sets an explicit limit only where the number differs. A computer
  already using that number by size keeps following its size.

The list explains which computers are unavailable. Offline computers and older servers that lack
the setting are skipped. Nothing waits to be sent on reconnect. A refusal leaves successful changes
in place. Check an unconfirmed save before trying again. You can still change each computer below
or reset its limit to the size default. Copying a setting never grants access, confirms a link
or changes a permission cap.

## What the hub can see and do

- The hub sees the titles and short texts of the notices, and which computer sent them.
- When it leads to your computers, it sees which device reaches which computer, when, and how much
  goes through. It does not see what that is: the app and the computer speak SSH with each other
  through it, and the app checks the host key of the computer as always.
- With **Let in the devices of my hub** on, whoever controls the hub, or one approved device,
  can let further devices in on these computers. The hub knows the devices' public keys and names,
  who approved them and when, and the addresses and host keys of the computers that opt in.
  Trust the hub and each device you approve as much as those computers.
- With this switch off, being the hub gives it no key to that computer and no way to open it.
- When MCP servers run on it, the hub also sees what the agents on your computers send to these servers,
  and what the servers return. It keeps their keys and sign-ins. It keeps nothing of the calls, only
  which computer last used which server, and when.
- A computer that has joined can hand over its own notices, ask for the device list,
  use the MCP servers that you allow it, let the hub lead your devices to it, and be led to another
  computer that has joined. Its membership key cannot open the hub, read the notices of others,
  change the list of servers or read their keys.
- When you [link your computers](#let-your-computers-work-for-each-other), the hub can lead one to
  another. It sees which computer reaches which, when, and how much goes through, and not what that is.
  Each of the two computers knows the key of the other from your app and not from the hub. With device
  approval off, leading a connection alone gives the hub no access to either computer. That is
  different when you let the agents of the hub itself use your other computers: whoever controls the hub
  can then do the same.
- To lead them, the hub lets a computer that has joined knock at the SSH server of another one that has
  **Reach my computers through the hub** on. It gets no further than the sign-in there without a key.

So someone who takes over your hub can read these notices, hold them back, or invent some. They can also
read and change what goes to and from the MCP servers there, and use the keys of these servers.
While the hub leads to other computers, it can knock at the SSH server of each, as anyone on the
same network can, and cut or delay these connections. Agents read what the MCP servers
return, so a false answer can mislead an agent there. The question before an agent uses a tool still
comes from the computer where the session runs. When a notice surprises you, open the session: the app
shows what the computer itself says.

Each computer makes a key of its own for this and never sends the private half. The hub keeps the
public half in `~/.ssh/authorized_keys`, on a line that allows only these tasks. A
computer that takes work keeps one such line for each computer that may use it. That line runs one
program of Whaleshark and nothing else: no terminal, no files and no other connections.
[Tailscale SSH](#when-the-hub-uses-tailscale-ssh) does not read this file and goes by the rules of your
tailnet.

## Turn it off, or choose another

Open **Settings**, then **Hub**, then **Computers on the hub**, and press **Turn off the hub**. This is
for all your devices. The keys and lines go away on every computer that is connected. The page names the
others under **Still to clean up**. They clean up by themselves when one of your apps is next connected
to them.

**Choose another computer** lets your computers join the new hub. MCP servers do not move with it. They
stay on the earlier hub, only for that computer, and the page says so. Set them up on the new hub if your
other computers need them.
