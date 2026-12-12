# Whaleshark

Work in progress.

## Linux app

On x64 Linux with glibc and FUSE, download the `whaleshark-linux-x64` artefact from a
successful GitHub Actions run. Unzip it, move the AppImage where you want to keep it,
run `chmod +x Whaleshark-*-x86_64.AppImage` in that folder and open the file.
Whaleshark needs user namespaces for its sandbox.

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

## Windows app

On Windows 11 x64, use a trusted `Whaleshark-Setup-<version>-x64.exe`. The installer
is unsigned. Windows may warn you or block it. The `whaleshark-windows-x64` CI
artefact has no owner signature. For published builds, follow the owner-signed
[release checks planned in #237](https://github.com/wilsonwan/whaleshark/issues/237)
when available.

Run the installer as your normal user. It installs into your Programs folder
(usually `%LOCALAPPDATA%\Programs\Whaleshark`) and adds a Start menu entry and
an uninstaller. It creates no desktop shortcut. Notifications may be unavailable
without the installed Start menu shortcut. Opening the app again focuses its window.

Windows runs only the client. On **Connect to a machine**, add a Linux machine
using Windows' OpenSSH Client (8.4 or later). Save to connect. Use **Settings →
Connections** to manage machines. A build that carries a server release can install
or update the server over SSH. CI builds connect to existing servers. Projects,
terminals and agents run on the remote machine.

Close Whaleshark before reinstalling. Reinstalling the same version keeps your
connections. Use `/S --force-run` for silent installation and launch. Avoid unattended
replacement because installation can remove old files before the new ones are ready.
Uninstall from **Settings → Apps → Installed apps**. To erase saved connections and
preferences afterwards, delete `%APPDATA%\whaleshark`. A separate `--data-dir=<path>`
identifies another instance with its own profile under `%APPDATA%\whaleshark-instances\<id>`.

## Requirements

Use the Node.js LTS version in `.node-version` and the pnpm version in the root
`packageManager` field. Run `pnpm install` from the repository root. Electron
requires its desktop system libraries. On Linux without a display, install Xvfb
(including `xvfb-run`) and xauth.

On Linux the desktop app connects to the server on this computer, at `~/.whaleshark/server.sock`, or
in the folder given by `--data-dir=<path>`. To work on the desktop app, run `pnpm dev:server`
first, and then `pnpm dev:desktop` in another terminal. In a plain browser, `pnpm dev` shows
sample data and is not connected to a server.

Repository scripts run directly on the pinned Node version. CI runs
`node scripts/changes.ts` before installing dependencies. The desktop commands
run `node scripts/dev-desktop.ts` and `node apps/desktop/smoke.ts`. The server runs from
its TypeScript source on the same Node, with no build step.

On a machine with a systemd user manager, `node scripts/check-user-service.ts` checks the
real user service: install, status, restart after a crash, stop, start and uninstall. It
refuses to run when the service is already installed, and is not part of `pnpm check` or CI.

## Commands

| Command                 | Purpose                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`              | Open the web app in a browser with live reload.                                                                                                                                                                                                    |
| `pnpm dev:desktop`      | Open Electron against the web dev server, connected to this checkout's development server. Run `pnpm dev:server` first: the app never starts a server, and says when none is running.                                                              |
| `pnpm dev:server`       | Run this checkout's development server in the foreground, with its own data folder in `~/.whaleshark-dev/`. Ctrl+C stops it.                                                                                                                       |
| `pnpm build`            | Build the web app and the Electron main and preload bundles.                                                                                                                                                                                       |
| `pnpm check`            | Check formatting, lint, types and tests for the apps and repository scripts.                                                                                                                                                                       |
| `pnpm smoke`            | Start a server on a temporary data folder, launch the built desktop app against it, verify the shell, its bundled fonts, light and dark, the connection and adding a project, and quit. Run after building and before opening an app pull request. |
| `pnpm server <command>` | Run a server command: `run [--data-dir <path>]` runs the server in the foreground, `install` and `uninstall` add and remove the user service, and `status [--data-dir <path>]` reports the service and the socket.                                 |
| `pnpm fmt`              | Format the workspace.                                                                                                                                                                                                                              |

## Tokens and cost

The server records usage reported by agents for turns run in Whaleshark, including
archived sessions. History covers up to 400 days. Above 500,000 rows the server
keeps the newest 450,000.

`usage.report` separates the cost reported by an agent from estimates. When the
agent gives no cost, the server applies the current [price table](apps/server/src/usage/prices.json)
to past token counts. Models with no matching price are unpriced. Estimates use
standard rates and may differ from a bill, especially for long contexts, cache
lifetimes and discounts.

Set `priceOverrides` through `settings.update` to replace prices. Each entry gives
an agent id (or `null` for any agent), a model id and four rates in US dollars per
million tokens, as in the table. Model ids match without regard to case. An
agent-specific price takes precedence. An empty list restores the shipped prices.
Changing prices recalculates estimates and leaves reported costs alone.

The optional real-agent check `pnpm exec node scripts/check-claude-code.ts --usage`
spends Claude Code usage. It sends two short prompts with a server restart between
them and compares the stored rows with the SDK results. It runs only by hand.
