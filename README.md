# Whaleshark

Work in progress.

## Requirements

Use the Node.js LTS version in `.node-version` and the pnpm version in the root
`packageManager` field. Run `pnpm install` from the repository root. Electron
requires its desktop system libraries. On Linux without a display, install Xvfb
(including `xvfb-run`) and xauth.

Repository scripts run directly on the pinned Node version. CI runs
`node scripts/changes.ts` before installing dependencies. The desktop commands
run `node scripts/dev-desktop.ts` and `node apps/desktop/smoke.ts`.

## Commands

| Command            | Purpose                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`         | Open the web app in a browser with live reload.                                                                                                              |
| `pnpm dev:desktop` | Open Electron against the web dev server.                                                                                                                    |
| `pnpm build`       | Build the web app and the Electron main and preload bundles.                                                                                                 |
| `pnpm check`       | Check formatting, lint, types and tests for the apps and repository scripts.                                                                                 |
| `pnpm smoke`       | Launch the built desktop app, verify the gallery, its bundled fonts and light and dark, and quit. Run after building and before opening an app pull request. |
| `pnpm fmt`         | Format the workspace.                                                                                                                                        |
