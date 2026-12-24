# Whaleshark for the desktop

## Linux

The app needs x64 Linux with glibc and FUSE.
If your system blocks user namespaces, the AppImage starts without Chromium’s sandbox.
Settings → About and the terminal explain why. Whaleshark still refuses an explicit
`--no-sandbox` option.

Choose **Install the server** to start a systemd user service at boot and add Whaleshark
to the applications menu. **Settings → Connections → This computer** shows both versions
and offers an update when the app carries a newer server. Wait for working sessions to finish.

To remove the app, close it and uninstall the service first.

```sh
share="${XDG_DATA_HOME:-$HOME/.local/share}"
server="$share/whaleshark/server/current"
"$server/node" --disable-sigusr1 "$server/lib/main.js" uninstall
```

Then delete `$share/whaleshark/`, the generated `$share/applications/whaleshark.desktop`,
`$share/icons/hicolor/512x512/apps/whaleshark.png` and the AppImage.
Your server data stays in `~/.whaleshark`.

### Updates

An update takes the place of the AppImage, at the same path. The first one gives a file with a
version in its name the name `Whaleshark-x86_64.AppImage`, unless another file has that name. From
then on the path stays, so a pin or a script goes on working.

The version before is kept until the new one has shown its window. If the new one does not get that
far, open Whaleshark once more to get the version before back.

## Windows

The app needs Windows 11 x64.
The installer has no Windows code signature. Windows may warn you or block it.

Run the installer as your normal user. It installs into your Programs folder
(usually `%LOCALAPPDATA%\Programs\Whaleshark`) and adds a Start menu entry and
an uninstaller. It creates no desktop shortcut. Notifications may be unavailable
without the installed Start menu shortcut. Opening the app again focuses its window.

Windows runs only the client. Add a Linux computer as a connection
using Windows' OpenSSH Client (8.4 or later). Save to connect. Use **Settings →
Connections** to manage them. A build that carries a server release installs the
server on a computer you add when it has none, and can update it over SSH. CI builds connect to existing servers. Projects,
terminals and agents run on the remote machine.

Close Whaleshark before reinstalling. Reinstalling the same version keeps your
connections. Use `/S --force-run` for silent installation and launch. Avoid unattended
replacement because installation can remove old files before the new ones are ready.
Uninstall from **Settings → Apps → Installed apps**. To erase saved connections and
preferences afterwards, delete `%APPDATA%\whaleshark`. A separate `--data-dir=<path>`
identifies another instance with its own profile under `%APPDATA%\whaleshark-instances\<id>`.

## Windows SSH prompts

On Windows, `pnpm --filter @whaleshark/desktop build` builds
`dist/whaleshark-askpass.exe` from `dist/askpass.cjs` with the pinned Node.
The development app uses the executable in `dist`. The Windows package must
copy it to `resources/whaleshark-askpass.exe`, outside `app.asar`, so OpenSSH
can start it directly with the question as its only argument.

## Check session port forwarding by hand

Run this check outside CI on Linux and Windows with a disposable SSH machine.
Use a test HTTP page that keeps a WebSocket open and shows when it closes.
Any program on the desktop computer can use the listening port, including
programs run by another account. Keep private data out of the test.

1. Connect once and open a session on the test machine. In **Browser**, choose
   **Forward a port** and enter the page's port. Check that the listener binds
   only to `127.0.0.1`. Choose **Open in browser** and check that the page and
   WebSocket work without a second login.
2. Interrupt the link. Check that the socket closes and the row says **Waiting**.
   Occupy the old local port with a disposable loopback listener. Restore the link.
   Check that the row shows a new port and no browser opens. Open the page again.
3. Choose **Close**. Check that the listener and WebSocket close immediately.
   Repeat with a new forward, switch sessions, and archive the first session
   from another client. Unarchive it and check that the forward stays gone.
4. On Linux, try a machine whose SSH master refuses forwarding. Repeat with
   the control socket missing. Check that neither case starts another login or
   sends an app stream. Restore the test machine after the check.
5. On Windows, type in a terminal during a slow download. Check that input
   reaches the terminal and no extra SSH process or prompt appears. Turn off
   **Allow port forwarding** for the machine in **Settings → Windows** of the app
   on another Windows computer. Check that the download stops and the row stays
   failed until you enable the setting and choose **Retry**. Check that
   an older server shows the update message.
