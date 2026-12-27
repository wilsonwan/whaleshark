# Your computers on every device

When you connect one device to a computer, your other devices learn about it. You do not type its
address again, and you do not copy a key. There is no account for this and no service in the middle.
Your own apps and computers pass the list on, together with
[your settings](same-settings-everywhere.md).

It works in the desktop app and in the phone app. Each can ask, and each can let another device in: two
phones are enough, and so are two desktop apps.

## Connect to a computer from the list

Open **Settings**, then **Connections**. **Your other computers** shows those that this device does
not use yet. Nothing connects before you ask for it.

1. Press **Connect** next to the computer. If this device was connected to it before and can still get
   in, it is connected now.
2. If not, the app asks you to open Whaleshark on a device that is connected to that computer.
3. That device shows a card with the name of the one that asks, and a number. Both show the same
   number.
4. Press **Let in** there if the numbers are the same.
5. The first device asks too: does the other device show the same number? Press **Yes, connect** if it
   does.

**Connect all** does this for all of them with one number and one card. If the device that lets you in
is not connected to one of them, the app says which one is left.

Press **Let in** only if you asked for it yourself and the number is the same. A device that is let in
can do everything on that computer that you can.

If the numbers differ, or the other device shows none, press **No, stop**. Nothing connects. If you
pressed **Let in** already, open **Connections** in a desktop app that is connected to that computer,
open the row of the device under **Phones and other devices** and press **Remove**.

A request ends after five minutes. Then press **Ask again**.

This device must be connected to at least one of your computers, because the request goes through it.

**Use the password instead** opens the form for [a connection by hand](connect-a-computer.md), with the
address and user name filled in. The app says that this is the first connection to the computer. **How to
check** shows its fingerprint, to compare with the one on the computer itself. Then press **Trust and
connect** and type your password. If the computer shows another key than your list has for it, the app
stops there.

## Take one off the list

On the phone, press the three dots next to the computer.

- **Hide** takes a computer away on this device only. It is back when you connect to it by hand.
- **Forget everywhere** takes it off the list on all your devices. It comes back when one of them
  connects to it again.
- When you remove a connection, the computer goes back to **Your other computers**. The hub
  will not add it again on this device. Press **Connect** to add it back.

None of these takes away access. To do that, open **Connections** in a desktop app that is connected to
the computer, open the row of the device under **Phones** or **Phones and other devices**, and press
**Remove** next to the computer.

## When there is no Connect

A line says what is missing:

- **It has no SSH server running:** the line shows what to run on that computer.
- **It has no address that another device can reach:** connect it to your network, or to
  [Tailscale](connect-a-computer.md#from-outside-your-home).
- **A Windows computer that lets no other device in:** open Whaleshark there and
  [add a phone](connect-your-phone.md#a-windows-computer). While one is let in, other devices can use
  the same way.

If it says that **the computers this device is connected to have an older Whaleshark**, update the
server on one of them.

## When another computer answers

Each computer has host keys, which prove that it is the right one. This device trusts a computer's keys
after you compared the number on both devices, or when it knew them already. A change on the list does not change what
this device trusts.

If a computer shows another key, the app says so and does not connect. If you set the computer up anew,
connect one of your devices to it by hand. The others then ask with a number again.

## What is on the list, and what is not

The list has the name and icon of each computer, its user name, its addresses and its public host
keys. It has no password and no private key.

To ask for access, the desktop app makes a key of its own. The private half stays in the app's data
folder. The app does not change your `~/.ssh` folder, and connections that you made by hand go on
using your own keys. The phone app uses the key it always has, which you see in **Settings**, then
**Phone key**.

To keep a device apart, switch off **Same settings on all my devices** in **Settings**, then
**General**. It then neither shows the list nor adds to it.
