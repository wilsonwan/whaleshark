# Guests: let someone watch a session

You can let someone watch one session in a browser, with a link. They need no account and no
Whaleshark. They see that session and nothing else, until the link ends or you take it back.

You do this in the desktop app or on the phone. Guest links are off until you switch them on.

## Share a session

You need [a hub](hub.md) first. The links come from it, also for a session on another of your computers.

1. Open the menu of the session. In the desktop app it is the three dots at its top, or a right click on
   it in the list. On the phone, hold the session in the list, or press the three dots at its top.
2. Choose **Let someone watch…**
3. Write who it is for. Only you see this name.
4. Press **Make link**, then **Copy**, and send it to them. On the phone, **Share** hands it to the app
   you choose.

The first time, Whaleshark says what is still missing and has a button for it.

- **They see:** **From now on** shows only what comes after you made the link. **The whole
  conversation** shows everything before it too.
- **For:** after an hour, a day or a week the link ends by itself.

The link is shown only once, and works in the first browser that opens it. Nobody else can use it after
that, so send it only to the one it is for. If it gets lost, press the eye at the top of the session and
choose **New link**. The old one then ends. There can be ten links at one time.

If the link ends while the address is still on screen, you see **This link has ended.** in its place.

## What a guest sees

- The title of the session, what you write and what the agent answers.
- One line for each step, such as "Ran a command" or "Edited src/kite.ts". A line can have the name of a
  file in the folder, but never what is in the file, the command or its output.

In a long conversation, guests can press **Show earlier** to see older messages. If those messages
fail to load, they can press the same button to try again.

A guest cannot write, answer a question, open a file or see another session.

Whaleshark hides the secrets it can recognise. That is a help and not a promise: look at what the
session says before you share it.

## See who watches, and take a link back

While someone can look in, there is an eye with a number at the top of the session. It is blue while
somebody watches. Press it to see everybody, and press **Take back** to end a link. The page of the guest
goes empty at once. What they read before, they have read.

All links of all sessions are in **Settings**, then **Hub**, then **Guest links**. Your devices also get
a notice when guest links are switched on or a link is made. Press it to see the guests.

## Who can open the links

Choose this in **Settings**, then **Hub**, then **Guest links**:

| Choice                    | Who can open a link                                                       |
| ------------------------- | ------------------------------------------------------------------------- |
| **On** and the hub's name | Only a browser on the hub itself. Nothing is open to other computers      |
| **My Tailscale network**  | People and devices in your own [Tailscale](https://tailscale.com) network |
| **Anyone with the link**  | Everybody on the internet who has the link                                |

Another choice ends the links you made before.

For the last two, the hub fetches a small program of about 7 MB. The program joins your Tailscale network
as a device of its own, named `whaleshark-guests`. It does not touch the Tailscale that the hub may have.
Whaleshark leads you through what Tailscale asks: to sign in, and for some networks to allow one or two
things on its page.

- **The way in is open only while a link lives.** It closes an hour after the last one ended.
- **With Anyone with the link**, strangers can reach the door of the page. They see nothing without a
  link. The name of the page, such as `whaleshark-guests.your-network.ts.net`, stands in public lists for
  good. Whaleshark shows you the name and asks before it is used. If you do not want your network's name
  there, change it at Tailscale first.
- **Nothing goes through a server of ours.** With **Anyone with the link** the connection goes through
  servers of Tailscale, which cannot read it.

### Recommended: keep the new device apart

The device `whaleshark-guests` only has to be reached. It never needs to reach your other devices, and
Whaleshark keeps its program from trying. But your network may still allow it, because a new Tailscale
network lets every device reach every other. You can forbid it there too:

1. Open **Access controls** on Tailscale's website and define a tag, such as `tag:guests`.
2. Change the rule that starts from everything (`*`), so that it starts from `autogroup:member`. These are
   the devices of people, without the ones that have a tag.
3. Open **Machines** and give `whaleshark-guests` this tag.

Your own devices reach everything as before. This is not required.

## End it

- **One guest:** press **Take back**.
- **All of them:** switch it off in **Settings**, then **Hub**, then **Guest links**. Every link ends at
  once.
- **Tailscale too:** press **Sign out of Tailscale** in **Hub**, then **Tailscale**. Every link ends,
  [webhooks](webhooks.md) are switched off too, and the hub forgets the sign-in. The device can still
  stand in the list on Tailscale's website, where you can remove it.
