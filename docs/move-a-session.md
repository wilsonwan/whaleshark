# Move a session to another computer

To keep a session on the same computer and make it a thread, [move it into a project](projects.md#move-a-session-into-a-project).

You started on your laptop and want to go on at your desk. You can take the conversation and your
code with you, even the changes you have not committed.

1. Connect the app to both computers. In **Hub**, then [**Computers on the
   hub**](hub.md#let-your-computers-work-for-each-other), let the laptop use other computers and let the
   one at your desk take work. The hub puts them in touch. It cannot read the conversation or the code.
   If you only have one computer, **Move to another computer…** opens a shortcut to computer
   settings. **Link them** takes you to the link controls. You decide which computers can work
   together.
2. For a manual move, let the turn and any subagents finish. Answer any open question. In the session menu choose
   **Move to another computer…** and choose the computer.
3. If the project is missing, check the repository address and destination, then choose **Clone
   and move**. An existing copy or a clone already running can be used. You can also choose an
   existing folder and have the computers compare Git histories. With no usable address or an
   older server, add the folder on the other computer first. Choose a path if there are several.
   If your agent is not ready there, choose one that is. On your phone, if the list fails to load,
   press **Try again**.
4. Check what goes along and which model and thinking level the other computer will use.
   Choose **Move** if the folder is already there. Keep the app open during preparation.
   Once packing starts you can close the app. To change your mind, choose **Stop** before the other
   computer has the session.

You can move up to two sessions at once on a computer. A subagent, a session that belongs to a
coordinator, one another computer asked for, or one a guest can write to cannot move.

## Ask the agent to continue elsewhere

Ask the agent to continue on another computer. A card in the conversation shows its reason and
any suggested computer. Choose **Review** on either device to pick the destination, folder, agent
and whether to take code. Closing the review leaves the proposal open. **Decline** keeps the
session here.

You can confirm while the agent is answering. The app waits for the answer to finish, then checks
the session and destination again. Use **Cancel** while waiting or cloning. Sending another message
here also cancels the proposal until packing starts. Typing alone changes nothing. Stopping the
answer cancels the proposal. Cancelling a move leaves any cloned folder in place.

After a disconnection, reconnect and choose **Resume** or **Try again**. Check any changed
settings. When the session arrives, the agent gets the handover with the completed answer and
continues once. Waiting messages stay on hold. If the agent cannot start, send a message in the
new session. Automatic continuation requires both computers to be up to date. A manual move
waits for your next message.

## What goes along

The conversation includes the steps, pictures, attachments, saved pages and proofs, finished
subagents, queued messages, saved quick replies, title and links to issues and pull requests.
If the other computer can’t keep quick replies, update it before moving the session.

The agent, model and thinking level stay the same where possible. If Fast mode or Ultracode will
turn off, you’ll see a warning before you move. This includes finished child sessions. Older
computers may be unable to check these settings. Permissions can go down. You can raise them there.

Sent line comments, terminal excerpts and page notes stay with the messages. The summary may
shorten long excerpts. Draft text, quotes, terminal selections, waiting line comments and unsent
page notes follow on the device where you wrote them. They merge with any draft there without
sending it. Ready files are copied within the usual upload limits, including 50 MiB for the whole
message. If a file is unavailable or too large, follow **Moved from** to the original draft.
With an older computer, files and separate notes stay behind.

On the desktop, pasted text follows too. If you tried to send a message
while offline and the session moved, look for the unsent text in the new session’s draft.
The notice stays there until you edit the message or dismiss it.

On your phone, draft text and quotes follow you. If you were editing a sent or queued message,
your changes go into the new draft above what you had already written. The message stays as it
was.

In a Git project you get a new worktree. It has your commits, staged and unstaged changes and new
files. The branch keeps its name if it is free. Nothing is pushed. Files Git ignores, such as
`.env`, stay behind. If you leave out the code, you start at the latest commit on the remote’s
default branch. If the other computer can’t get that commit, the move stops.
Outside Git you start in the project folder already there.

## What stays

The old session is archived. Its folder, worktree and branch stay as they were. A line in each
conversation opens the other one. **Go back** stops at the move.

Terminals, previews, running work, side chats, guest links and automations that continue the session
stay with the old one. A finished child’s independent branch stays there too. If it has a
separate worktree, move without code. Folderless scratch workspaces cannot move.

## If the move stops

If the model or thinking level you confirmed is no longer available, the move stops.
Choose **Try again** and check the new selection.

The conversation and code arrive together. If the move fails, the session is still here. Check the
connection and free space, then choose **Try again**. If the move is over 1 GB or there is too
little room, you can leave out the code.

If the first computer cannot tell whether the session arrived, bring both computers back online.
It checks again by itself. **Use it here again** lets you go on sooner, but you might then have
two copies. Changes in one will not reach the other.
