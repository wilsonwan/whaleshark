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

The computers that the app is connected to join by themselves. One that is not connected now says
**Joins when it is connected**, and does so the next time.

The choice goes to your other devices with [your settings](same-settings-everywhere.md), so **Same
settings on all my devices** must be on. Another device does not use the hub before you say so there:
its **Hub** page names the computer. Press **Use it on this phone** or **Use it in this app**. If you
did not choose that computer yourself, do not press it, and press **Turn off the hub**.

## On the phone

The phone needs two things from Android, and the **Hub** page asks for what is missing:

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

The page lists your computers under **Computers that send their notices**:

| You see                             | What it means                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------- |
| **Reaches the hub**                 | It works                                                                                      |
| **Last heard …**                    | It has joined. This device is not connected to it, so the hub says when it last heard of it   |
| **Joins when it is connected**      | Connect this device to that computer once                                                     |
| **Joins when the hub is connected** | Connect this device to the hub once                                                           |
| **Its server is too old to join**   | Press **Update** there                                                                        |
| **Waiting for the hub**             | The SSH server of the hub takes no new connections for a moment. The computer joins by itself |
| **Could not join**                  | The line below says why. Do what it says, then press **Try again**                            |
| **Cannot reach the hub**            | The computer has no way to the hub. The line below says what helps                            |

**This app has no host key for the hub** means that the desktop app cannot be sure which computer the
hub is, so it does not pass its address on. Run `ssh` with the address of the hub once in a terminal,
compare the fingerprint, and try again.

Press the cross next to a computer to remove it. The hub takes nothing more from it at once, and it loses
the MCP servers of the hub, also in the middle of a call. It stays away, also when you choose another
hub, until you press **Add**.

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

## Reach a computer through the hub

Your laptop or phone is away from home, and a computer there has no address that it can reach. When
both can reach the hub, the hub can lead the app to that computer. This works in the desktop app and on
the phone, also when you have only a phone.

Open **Settings**, then **Hub**, and switch on **Reach my computers through the hub**. This is one
switch for all your computers. The SSH server of each computer can then be reached from the hub. A
computer that is not connected now follows when it is next connected.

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
  devices let it in, because the app must know the host key.
- The SSH server of the computer sees these connections as coming from the computer itself
  (127.0.0.1), so its rules by address do not see the real device.
- Another of your devices does not use this before you say so there, on its **Hub** page.

Switch it off, remove a computer, or turn off the hub, and the connections through it end at once. To
switch it on again for a computer, your app must be able to reach that computer directly once. So when
the app is connected through the hub at that moment, it asks first and names the computers.

## What the hub can see and do

- The hub sees the titles and short texts of the notices, and which computer sent them.
- When it leads to your computers, it sees which device reaches which computer, when, and how much
  goes through. It does not see what that is: the app and the computer speak SSH with each other
  through it, and the app checks the host key of the computer as always.
- It has no key to your other computers. It cannot open them, read your code there or answer for you.
- When MCP servers run on it, the hub also sees what the agents on your computers send to these servers,
  and what the servers return. It keeps their keys and sign-ins. It keeps nothing of the calls, only
  which computer last used which server, and when.
- A computer that has joined can do three things on the hub, and only in its own name: hand over notices,
  use the MCP servers that you allow it, and let the hub lead your devices to it. It cannot open the
  hub, read the notices of others, change the list of servers or read their keys.

So someone who takes over your hub can read these notices, hold them back, or invent some. They can also
read and change what goes to and from the MCP servers there, and use the keys of these servers. The hub
itself cannot open your other computers. While it leads to them, it can knock at the SSH server of each,
as anyone on the same network can, and cut or delay these connections. Agents read what the MCP servers
return, so a false answer can mislead an agent there. The question before an agent uses a tool still
comes from the computer where the session runs. When a notice surprises you, open the session: the app
shows what the computer itself says.

Each computer makes a key of its own for this and never sends the private half. The hub keeps the
public half in `~/.ssh/authorized_keys`, on a line that allows nothing but these three things.
[Tailscale SSH](#when-the-hub-uses-tailscale-ssh) does not read this file and goes by the rules of your
tailnet.

## Turn it off, or choose another

Open **Settings**, then **Hub**, and press **Turn off the hub**. This is for all your devices. The keys
and lines go away on every computer that is connected. The page names the others under **Still to clean
up**. They clean up by themselves when one of your apps is next connected to them.

**Choose another computer** lets your computers join the new hub. MCP servers do not move with it. They
stay on the earlier hub, only for that computer, and the page says so. Set them up on the new hub if your
other computers need them.
