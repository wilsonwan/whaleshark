# Move a session to another computer

To keep a session on the same computer and make it a thread, [move it into a project](projects.md#move-a-session-into-a-project).

You started on your laptop and want to go on at your desk. You can take the conversation and your
code with you, even the changes you have not committed.

1. Connect the app to both computers. In **Hub**, then [**Computers on the
   hub**](hub.md#let-your-computers-work-for-each-other), let the laptop use other computers and let the
   one at your desk take work. The hub puts them in touch. It cannot read the conversation or the code.
2. Let the turn and any subagents finish. Answer any open question. In the session menu choose
   **Move to another computer…** and choose the computer.
3. If the project is missing, add its folder there first. If there are several copies, choose one.
   If your agent is not ready there, choose one that is. On your phone, if the list fails to load,
   press **Try again**.
4. Check what goes along and which model and thinking level the other computer will use.
   Choose **Move**. You can close the app. To change your mind, choose **Stop** before the other
   computer has the session.

You can move up to two sessions at once on a computer. A subagent, a session that belongs to a
coordinator, one another computer asked for, or one a guest can write to cannot move.

## What goes along

The conversation includes the steps, pictures, attachments, saved pages and proofs, finished
subagents, queued messages, saved quick replies, title and links to issues and pull requests.
If the other computer can’t keep quick replies, update it before moving the session.

The agent, model and thinking level stay the same where possible. If Fast mode or Ultracode will
turn off, you’ll see a warning before you move. This includes finished child sessions. Older
computers may be unable to check these settings. Permissions can go down. You can raise them there.

On the desktop, draft text, quotes and pasted text follow you. Files you attached to the draft
stay in the old draft. Attach them again on the other computer. If you tried to send a message
while offline and the session moved, look for the unsent text in the new session’s draft.
The notice stays there until you edit the message or dismiss it.

On your phone, draft text and quotes follow you. If you were editing a sent or queued message,
your changes go into the new draft above what you had already written. The message stays as it
was. Attachments stay in the old draft.

In a Git project you get a new worktree. It has your commits, staged and unstaged changes and new
files. The branch keeps its name if it is free. Nothing is pushed. Files Git ignores, such as
`.env`, stay behind. If you leave out the code, you start at the latest commit on the remote’s
default branch. If the other computer can’t get that commit, the move stops.
Outside Git you start in the project folder already there.

## What stays

The old session is archived. Its folder, worktree and branch stay as they were. A line in each
conversation opens the other one. **Go back** stops at the move.

Terminals, previews, running work, side chats, guest links and automations that continue the session
stay with the old one. The agent starts fresh. It gets a summary when you send your next message.

## If the move stops

If the model or thinking level you confirmed is no longer available, the move stops.
Choose **Try again** and check the new selection.

The conversation and code arrive together. If the move fails, the session is still here. Check the
connection and free space, then choose **Try again**. If the move is over 1 GB or there is too
little room, you can leave out the code.

If the first computer cannot tell whether the session arrived, bring both computers back online.
It checks again by itself. **Use it here again** lets you go on sooner, but you might then have
two copies. Changes in one will not reach the other.
