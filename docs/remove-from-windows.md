# Remove Whaleshark from Windows

1. Open **Settings** of Windows, then **Apps**, then **Installed apps**.
2. Find **Whaleshark**, press **…**, then **Uninstall**. If it says that Whaleshark is running, press
   **OK**.

Whaleshark then no longer starts when you sign in, and phones can no longer connect.

## What stays

Whaleshark never deletes your work without you. These stay, and are there again if you install it
later:

- **Linux**, with your projects, your sessions, the server and the agents with their sign-ins.
- **The app's own settings**, a few megabytes in `%APPDATA%\whaleshark`.
- **The rules in the firewall of Windows**, if you added a phone. They let nothing in without
  Whaleshark. You can
  [delete them yourself](connect-your-phone.md#what-this-changes-and-how-to-undo-it).

## Delete Linux too

**This deletes every project, session and file in that Linux, and cannot be undone.** Push your work
to GitHub or copy it to a Windows folder first. In File Explorer, the files are under **Linux**.

Do this only if Whaleshark set Linux up for you. If you had Linux before, your own things are in it.

1. Press Start, type `Terminal` and open it.
2. Run `wsl --list` to see the names of your Linux systems. The one that Whaleshark adds is
   `Ubuntu-24.04`.
3. Run `wsl --unregister Ubuntu-24.04`.

The part of Windows that runs Linux stays. If you do not need it, uninstall **Windows Subsystem for
Linux** in **Installed apps**.

## Delete the settings too

Press Start, type `%APPDATA%` and press Enter. Delete the folder `whaleshark`.
