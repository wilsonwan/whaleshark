## Windows SSH prompts

On Windows, `pnpm --filter @whaleshark/desktop build` builds
`dist/whaleshark-askpass.exe` from `dist/askpass.cjs` with the pinned Node.
The development app uses the executable in `dist`. The Windows package must
copy it to `resources/whaleshark-askpass.exe`, outside `app.asar`, so OpenSSH
can start it directly with the question as its only argument.
