# Contributing

Pull requests from outside the project are not accepted for now. If you have an idea or a fix, open an issue.

## Issues

Bug reports and ideas are welcome. Before you open one, search the existing issues to see whether it is already there.

Do not report a security vulnerability in an issue. See [SECURITY.md](SECURITY.md).

## How changes are made

Whaleshark has one maintainer. Every change follows the same path:

1. The maintainer decides what to build.
2. An AI coding agent implements it in a pull request.
3. The maintainer reviews the pull request and merges it.

The checks on GitHub run for a pull request into `main`, and again on `main` after the merge.

## Set up a checkout

Use the Node.js LTS version in `.node-version` and the pnpm version in the root
`packageManager` field. Run `pnpm install` from the repository root. Electron
requires its desktop system libraries. On Linux without a display, install Xvfb
(including `xvfb-run`) and xauth.

On Linux the desktop app connects to the server on this computer, at `~/.whaleshark/server.sock`, or
in the folder given by `--data-dir=<path>`. To work on the desktop app, run `pnpm dev:server`
first, and then `pnpm dev:desktop` in another terminal. In a plain browser, `pnpm dev` shows
sample data and is not connected to a server. With `VITE_SAMPLE_USAGE_OPEN=1 pnpm dev`, nobody has
answered yet which agents Usage may read.

To replace the app icon, see [assets/README.md](assets/README.md).

Repository scripts run directly on the pinned Node version. CI runs
`node scripts/changes.ts` before installing dependencies. The desktop commands
run `node scripts/dev-desktop.ts` and `node apps/desktop/smoke.ts`. The server runs from
its TypeScript source on the same Node, with no build step.

On a machine with a systemd user manager, `node scripts/check-user-service.ts` checks the
real user service: install, status, restart after a crash, stop, start and uninstall. It
refuses to run when the service is already installed, and is not part of `pnpm check` or CI.
`node scripts/check-memory-kill.ts` checks that the service stays up when the kernel kills one of
its processes for memory. It uses units of its own with a small limit, next to an installed service.

`node scripts/check-script-scope.ts` checks, against the real user manager, that the script of an
automation runs in a scope of its own, that nothing it started is left, and that a script over a
small memory limit is stopped with that reason. It is not part of `pnpm check` or CI either.

## Commands

| Command                 | Purpose                                                                                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`              | Open the web app in a browser with live reload.                                                                                                                                                                    |
| `pnpm dev:desktop`      | Open Electron against the web dev server, connected to this checkout's development server. Run `pnpm dev:server` first: the app never starts a server, and says when none is running.                              |
| `pnpm dev:server`       | Run this checkout's development server in the foreground, with its own data folder in `~/.whaleshark-dev/`. Ctrl+C stops it.                                                                                       |
| `pnpm build`            | Build the web app and the Electron main and preload bundles.                                                                                                                                                       |
| `pnpm check`            | Check formatting, lint, types and tests for the apps and repository scripts.                                                                                                                                       |
| `pnpm test:deep`        | Run the second group of tests, `*.deep.test.ts`: slow ones and those about real programs. Neither `pnpm test` nor the checks on GitHub run them. Takes paths as `pnpm test` does.                                  |
| `pnpm test:deep:phone`  | Run the second group of the phone app: the classes whose names end in `DeepTest`. `./gradlew check` leaves them out.                                                                                               |
| `pnpm smoke`            | Start a server on a temporary data folder, launch the built desktop app against it, verify the shell, its bundled fonts, light and dark, the connection and adding a folder, and quit. Run after building.         |
| `pnpm server <command>` | Run a server command: `run [--data-dir <path>]` runs the server in the foreground, `install` and `uninstall` add and remove the user service, and `status [--data-dir <path>]` reports the service and the socket. |
| `pnpm fmt`              | Format the workspace.                                                                                                                                                                                              |

## Find out why something was slow or failed

Every server keeps a record of what it did, how long that took and what failed. Ask it before you
guess: `pnpm -s server record summary --since 1h` says what failed and what was slow, and
`record show <id>` says where the time of one session, turn or call went. Add `--data-dir <path>` for
a server that you started, and see `pnpm -s server record help` for the rest.

When a test that starts a server fails, or `pnpm smoke` does, the short answer stands beside the
error. The whole record is then in `dist/failed-records`, for a week. In CI it is with the run:
`gh run download <run> --pattern 'failed-records-*'` gets it, and `--data-dir` takes any folder in it.

To see whether a change made the server slower or faster, run this on a quiet computer:

```sh
node scripts/speed.ts --against origin/main
```

It plays a fixed scenario with the test agent on both versions in turns, about two minutes in all,
and says which differences are larger than chance.

To see what a large project costs, use a made-up one with 200 parts and 1,000 messages. The first
command times its server, also while 16 sessions work, and takes `--against` too. The second times the
desktop app on Linux and shows a window for a while:

```sh
node scripts/speed.ts --project
pnpm build && node scripts/speed.ts --project --app
```

## Build the apps

Run these on the system the app is for, in a checkout that is set up.

| App            | Command                                     | Result                                                               |
| -------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| Linux x64      | `pnpm package`                              | `apps/desktop/dist/package/Whaleshark-<version>-x86_64.AppImage`     |
| Windows x64    | `pnpm package`                              | `apps/desktop/dist/package/Whaleshark-Setup-<version>-x64.exe`       |
| Android        | `./gradlew assembleDebug` in `apps/android` | `apps/android/app/build/outputs/apk/debug/app-debug.apk`             |
| Way for guests | `pnpm way build`                            | `apps/guest-way/dist/whaleshark-guest-way-<version>-linux-<arch>.gz` |

The Android build needs a JDK and the Android SDK, with `ANDROID_HOME` set to the SDK's folder.

The About page of such an app says that it is your own build, with the commit, for example "0.0.1, own
build (1a2b3c4)". The version in a desktop file name is then `0.0.1+1a2b3c4`, and the desktop app does
not look for updates.

These builds are for testing, and so are GitHub Actions artefacts. The Linux app carries the server
for its own computer. None of them carries a server release, so they cannot install or update the
server on another computer. They connect to a server that is already there.

## Install the server from a checkout

On a Linux computer without a desktop app, x64 or arm64, run this in a checkout that is set up:

```sh
pnpm server install
```

It adds a user service that runs from the checkout, so keep the folder. `pnpm server status` tells
whether it runs, and `pnpm server uninstall` removes it. To keep it running after you log out, run
`sudo loginctl enable-linger <user>`.
