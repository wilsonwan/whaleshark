# The same settings everywhere

When you change how Whaleshark looks or works on one device, your other devices follow. You do not
need an account for it. Each of your computers with a server keeps a copy of your settings, and
the desktop app and the phone app bring the copies together whenever they are connected. A phone alone
is enough: connect it to two computers, and both have the same settings.

Someone who only ever used one computer sees no difference.

## What is the same everywhere

- The colours, the font and the code font.
- The colours of added and removed lines, and
  [how changed files start](working-in-a-session.md#see-what-changed).
- What the sidebar shows, including which folders you pin and in which order.
- What the app asks before it does it.
- What the [snooze menu](working-in-a-session.md#keep-order) offers.
- Whether [Return sends a message or starts a new line](working-in-a-session.md#ask) on a
  physical keyboard.
- Which computer, service and model you use for dictation, voice conversations and **Read aloud**.
- Your starred models, your saved prompts, and your personal word list for dictation.
- The agent and model for new sessions, and which models each agent shows.
- The [name and colour](agents.md#name-and-colour) you give an agent.
- The names of your [folders](get-started.md#one-folder-on-several-computers), and whether their
  sessions start in a worktree.
- How branches are named, and when worktrees are cleaned up.
- Your [instructions for session titles](working-in-a-session.md#choose-how-sessions-are-named).
  You can choose a default for one computer. A folder’s own instructions apply wherever you
  use that folder.
- The list of [your computers](your-computers-everywhere.md).
- Which computer is [the hub](hub.md). Each device asks you before it uses one that you chose elsewhere.
- Your own prices and the model names you count together, the suggested next message, and what happens when a limit stops an agent.
- Whether servers [update by themselves](connect-your-phone.md#updates-of-the-server).

If you change the same setting on two devices, the later change counts. You can change settings
without a connection. They go out the next time the app connects.
Lists are joined: a word you add on one device and a word you add on another are both there.

If your phone loses its connection while you add or edit a word, the word and its “Heard as”
entries stay open. You can save or delete the word once the same computer reconnects.

If a dictation word changes while you have it open, the server asks you to reopen it before
you save or delete it. Copy any edits you want to keep before you close it.

The first time you dictate after another device changed where your speech goes, the line over the
message box says where it goes now.

## Choose colours

On your phone, open **Settings → Appearance**. On the web or desktop, open **Settings → General → Look**.
Pick a light theme and a dark theme. **System** switches between them with your device. The two
choices are shared separately, even if you make them offline.

On your phone, swipe across the previews to see more themes, including ones you made on a computer.
If you delete a theme on your computer, the phone uses **Original** in its place.

Choose **Wallpaper** under **Light theme**, **Dark theme** or both to use this phone’s colours.
For example, you can use **Wallpaper** by day and **Midnight** by night. Only this phone follows
the wallpaper. Your shared themes still update, and the phone uses them if Android can’t supply
wallpaper colours. Choose any other card in that row to share that choice again.

Under **Message size** on the same **Appearance** page, try a size and read the sample conversation
below it. The sample works offline and includes the text size you set on your phone. **Code size**
and **Code font** have their own sample.

On a computer, open **Settings → General → Look** or press **Ctrl+Alt+A**. Choose
**Make your own** to start from a built-in theme. For a custom theme, choose **Edit** or
**Copy**. **Import theme** opens the same editor. You can move it by its header, resize it
from the top left or collapse it while you work. Closing Settings leaves the editor open.

- Choose **Simple** to set the background and accent. Changing the background here also
  sets the surface, text and border. **Advanced** lets you filter the colours by name.
- Click a swatch to adjust hue, saturation and brightness, or enter a six-digit hex colour.
  The window previews the last valid value and tells you when it adjusts a colour for readability.
- Choose **Inspect**, then point at the app. Click the open session in the sidebar to find
  **Sidebar selection**. This changes the highlight without changing the sidebar itself.
  Choose **Use automatic selection colour** to follow the background again.
- Click a colour’s name to outline the places that use it. Click again or press **Escape**
  to clear the outlines. **Escape** also closes the picker or stops inspection.

Only this window previews your changes. **Save theme** selects the theme for its scheme
and shares it, including the sidebar highlight, with your other devices. Changing a saved
theme’s scheme creates a copy so the other scheme keeps its choice. **System**, **Light**
and **Dark** stay as you set them. **Ctrl+Alt+Shift+A** cycles through Dark, System and
Light. You can change both shortcuts under **Appearance** in the keyboard shortcut settings.

If you close, cancel or replace a changed draft, choose **Save changes**, **Discard** or
**Keep editing**. If another window changes or deletes the original, **Save theme** keeps
your draft open. Save again to keep a separate copy. To remove a saved theme from the
choices, select it and choose **Delete**, then **Delete theme**.

**Export** saves a theme as a JSON file. **Import theme** opens one to review and save. You can
also open a VS Code colour theme file with solid editor background and text colours. Only matching
colours are used, including the 16 named terminal colours. Older apps still follow the light or dark setting.

The terminal adjusts text to keep it readable on its background. On a computer this can also
change colours a program sets by RGB value or by number from 16 to 255.

## What stays on each device

- Whether the phone uses **Wallpaper** for its light theme, its dark theme or both.
- Whether the phone [opens a session at your last message](working-in-a-session.md#read-a-long-answer).
- Sizes: the zoom, the text sizes and the width of each part of the window.
- How fast panels move. Set it on the web or desktop in **Settings → General → Look → Panel movement**,
  from none to 400 ms. If your system asks for less movement, panels never move, whatever you choose.
- The code font of the phone, which has fonts of its own, and whether it shows **Usage**.
- The microphones and their order, the dictation shortcut and the voices that belong to the device.
- **Settings → Dictation → Enable dictation** starts on for each device. Turning it off cancels
  the current dictation, keeps your typing and corrections, and hides the recording controls.
  The shortcut and the phone widget's speech action stop working here. Your other devices keep
  their own choice. Turn it back on to use the same setup, including your word lists and choice
  of whether to send recordings. **Read aloud** and voice conversations work either way.
- [Keyboard shortcuts](working-in-a-session.md#keep-order) on the desktop.
- How **Ctrl+Q** quits the desktop app.
- Notifications.
- Whether **Changes** ignores whitespace.
- Which computers a folder is still to be added to.
- Which computers it is connected to, and which of the others it hides.
- What the [list of sessions is limited to](working-in-a-session.md#keep-order).

If the desktop or web app can’t save your settings on this device, it warns you and keeps trying.
Leave the window open until the warning disappears. If storage is full, free up some space.

Passwords, keys and tokens are never copied from one computer to another.

Settings that belong to a computer itself stay with that computer: its name, its worktree folder, and
everything that decides what an agent may do there.

## Copy a power setting once

In **Settings → Sessions**, choose **All connections** or, on the phone, **All computers**.
Under **Power**, open **Keep awake while an agent works**. The row shows **On**, **Off** or
**Values differ**. You can see the names under each value and why any computers are unavailable.
Looking or closing the list changes nothing. You can do this without a hub.

When the values differ, pick **Use this on all connected computers** under the value you want.
Only connected computers that support the setting and need a change get it. An offline computer
keeps its own setting when it reconnects. If a computer refuses, the others keep their changes.
If a save is unconfirmed, check that computer’s value before trying again.

This is a one-time copy. Choose one computer to change its switch later. With a hub, you can
also [compare settings for shared work](hub.md#compare-shared-work-settings).

## A setting for one computer only

At the top of a page in **Settings**, choose one connection instead of **All connections**, or on
the phone one computer instead of **All computers**. What you change then is for that computer only,
and the setting says **Only on this computer**. Changes for all computers leave it alone. **Use the
shared value** makes it the same as on the others again.

On an agent's page and in the Usage price editor, **Keep for this computer only** does the same.
Check the selected computer before saving. Each price and each **Count as** rule travels separately,
so editing one model preserves changes to another. A rule applies within an agent. A choice for that
agent wins over **Any agent**. Older servers still accept prices. Update them to combine names.

When an agent changes one of these settings, it does so for its own computer only.

## The first time

If a device had settings of its own, and some of them changed when it met the others, a short notice says
so. **Undo** brings back what you had on this device and switches sharing off there.

The same goes for a computer whose settings were different. The later change counts, and where that is
not known, the computer you connected to first. **Undo** lets that computer keep what it had.

## Switch it off

Open **Settings**, then **General**, or **Connections** on the phone, and switch off **Same settings
on all my devices**. This device keeps the settings it has. It sends no more changes and takes none.

## See if it works

**Settings**, then **Connections**, shows a line at a computer when you need to do something:

- **The server there is too old:** press **Update** there.
- **The clocks are more than a day apart:** set the right date and time on both computers.

The details of a computer there, or its own page on the phone, say when its settings were last the same
as here.

A setting can name a computer that this device does not know. It then says **Not connected here**. Add
the connection, or choose another computer.
