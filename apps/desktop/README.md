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
   **Allow port forwarding from Windows** from another client. Check that the
   download stops and the row stays failed until you enable the setting and
   choose **Retry**. Check that an older server shows the update message.
