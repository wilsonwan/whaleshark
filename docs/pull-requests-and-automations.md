# Pull requests and automations

## Connect GitHub

Open **Forge** and press **Sign in**. You get a code, which you enter on GitHub. The phone app can do
this too.

This also lets Git use your GitHub account on that computer, to clone and push. You can switch that
off before you get the code.

Whaleshark uses GitHub's own tool, `gh`, on the computer with the server. If that computer has none,
Whaleshark downloads it when you sign in, and agents can use it too. A `gh` that you installed
yourself always comes first. Keep it up to date, because Whaleshark does not change it.

You can also run this in a terminal of Whaleshark:

```sh
gh auth login
```

The folder must be a Git repository that is on GitHub.

## Make a pull request

A pull request offers your changes to a repository on GitHub, so that someone can look at them first.

1. Work in a [worktree](working-in-a-session.md#worktrees), so that the changes have their own branch.
2. In the session, press **Tools pane** and open **Pull request**.
3. Press **Publish**. Whaleshark can write the title and the description. Read them.
4. Press **Publish** again. This sends your changes to GitHub.

On the phone, choose **Changes** in the menu of the session, then **Open pull request** at the bottom or
in the menu of that page. If you change **Base** while the phone is writing, it ignores the old
suggestion. Press **Write again** to compare against the new branch.

You can also ask the agent to do it.

The same place shows the checks and the reviews. Turn on **Watch pull request** to wake the agent when a check
fails or someone comments. If GitHub is unavailable at first, the watch picks up new comments and reviews
from when you turned it on. If you switch GitHub accounts, the watch skips comments and reviews already
there when it first reads the pull request with the new account.
If a failed check passes before the next wake, the watch skips that failure.
It stops after five times in a row that did not fix the problem.

## Forge

**Forge** shows the pull requests, issues and runs that your folders have on GitHub. You can read, comment,
review and merge there. **Work on this** starts a session about the one you opened.

On the phone, open **Issues** and tap **New issue**. If the form can’t open, sign in if asked,
press **Try again**, or tap **Cancel** to return to the list.

**Cancel** keeps your draft. If the phone can’t tell whether an issue change went
through, the same draft keeps a warning and can’t be sent again. Check the issues before you
press **Discard draft** and start over.

If someone changes the labels, assignees or milestone
you were editing, you can’t press **Apply** on that draft. Press **Discard draft**, open the field
again and make your change on the latest issue.

If the phone cannot check review requests, it keeps the ones it knows about and stops showing
**Ready to merge** in the list. Pull down to try again.

If your branch tracks the original repository and you push to your fork, your reviews and comments
go to the original pull request. Rerunning a failed check there also uses the original repository.

When pull requests build on each other, the page shows them in order, and you can press one to open it.
The **Merge** button says which branch your changes go into and which pull request you are waiting for.

On an open pull request of yours or one you can write to, press **Ask for a review** beside the
reviewers, choose people or teams, then press it again to notify them on GitHub. Beside a name,
press **Take back** while you wait or **Ask again** after a review.

When a check says **Waits for your yes**, open the run and choose **Let it run** if you have write access.
Check who sent it, the fork and the changes in `.github` first, as a new commit needs a new yes.

In the desktop app, **PRs**, **Issues** and **Runs** are lists. What waits for you comes first, then
what is yours, then the rest, and at the end what was merged or closed last. Each filter that is on
stands under the search. Press it to clear it.

In **Filters**, choose **Keep these filters** and give them a name to use the same search, filters and
order in any folder. You can keep 20 for issues and 20 for pull requests, and press a name to use it.

To close several pull requests at once, tick them in the list. On the desktop, rest the pointer on a
row and press the box in place of its icon, or use Ctrl+click for one row and Shift+click for all up
to there (⌘ and Shift on a Mac). On the phone, hold a row and then press the others. **Close** asks one
question that names them all, up to 50. They are closed without merging, one after the other, and you
can leave Forge meanwhile. If one can't be closed, the others still are. The list then says which one
and why, and **Try again** asks about those that are left.

What you choose opens beside the list, or in its place in a small window. In a large window the first
one is already there. It counts as read only once you open or use it.

The icon in front of a pull request is green when it is ready to merge: GitHub allows it, no check
failed or still runs, and nobody asked for changes. It is grey while it waits for something, such as
your review. Rest the pointer on a row to see its labels, people and sessions.

The page of a pull request says at the top if it can be merged, and why not. **Fix with an agent**
starts a session about the failed checks. **Activity** has the comments, reviews and commits in the
order they happened, with the place to write a comment at the end. In **Files** you open a file, press
a line number to comment on it, and tick the files you have reviewed. The ticks stay until you close the app or
the file changes. For a file marked **Changed since you looked**, choose **Only what is new** to see
what changed since you ticked it, or the whole change if the earlier commit is gone.

On the desktop, the files can also start open, so that you read them by scrolling. Choose **Open** for
**How files start** in **Settings → General → Changes**. Files you ticked stay folded.

When you choose **Start a review**, your comments wait until you send them together. A bar at the
bottom says how many wait. Press **Finish review** to send them. Pending comments stay in this
window. If your browser asks whether to leave or reload the page, cancel to keep them.

If you have write access, press **Revert** on a merged pull request. Fill in the title and description
or keep the ones shown, choose whether to make it a draft, and the new pull request opens.

What you do in Forge happens on GitHub, under your name. Others can see it.

## Automations

An automation sends a prompt to an agent at the times you choose.

The easy way is to ask an agent. Open **Automations**, press **Create with agent** and write what
should happen and when. In a mode that asks, Whaleshark shows you the times, the message and any script before the agent makes it.

To fill in the form yourself:

1. Press **New automation**, then **Blank automation** or one of the templates below it.
2. Write what the agent should do, and when: "Every weekday at 8:30, tell me what changed".
3. Look at **When**. The days and the time that you wrote are chosen there. Correct them if they are
   not what you meant. What you choose there stays, whatever you write after that. You can also choose
   **Every…** or **Once**, and press **+** for another time.
4. Choose a **Folder** and the **Permissions**. Nobody is there to answer. In a mode that asks, a run can wait for
   you. In **Full access** it does everything without asking.
5. Press **Save**. Without a name of your own, it takes one from what you wrote.

A blank automation is on when you save it. One from a template, or a copy of another one, is off until
you turn it on.

Whaleshark reads the time on your own device, in English, and only when the words can mean one thing.

Choose an automation in the list to see what it does and what came of each run. There you turn it on
or off, press **Edit**, or open **…** to duplicate or delete it. A right click in the list does the
last two as well. Those of a [project](projects.md#follow-it) also stand under **Scheduled** in its
pane, or in its overview on the phone. One that the coordinator of a project made for new work starts
a thread in that project with each run.

If another device changes an automation, you can run or duplicate it once the new details load.
If they fail to load, press **Retry** or, on the phone, **Try again**.

If another device changes the automation while you edit it, **Take the new one** discards your edits.
**Keep my changes** keeps your edits and picks up changes to other fields. If you changed the time
and the other device switched from daily to hourly, you keep your daily schedule. Press **Save**.

On the phone, open **Automate** and press **+**. The form asks for the same things. It keeps what you
typed until you save or discard it.

Under **Where**, choose whether each run gets a new session or all runs write into **One session**.
With one session, **Each run** says what the agent knows. **Goes on** keeps what it remembers from the
runs before. **Starts fresh** gives the message to a new agent, and you can still read everything from
before. A run that starts fresh waits until the session rests. When each run goes on, **While the agent
works** says when it gets the message: choose **Wait** to send it when the agent has finished, or
**Join in** to give it to the agent in the middle of its work. While the agent asks you something, the
message waits until the agent has finished. It also waits when the agent takes no messages while it
works. The phone has the same choices, and calls the last two **Waits** and **Joins in**. You see them
when the server is new enough.

With **Run a script first**, under **More**, a small script decides if there is work for the agent. It runs as your
user, without asking, from the moment the automation is on. Read a script before you use it.
What a script starts is stopped when the script ends.

**Run now** tries it at once. The sessions of the runs stand under **Runs** on the page of the
automation, and not among your own sessions. Press a run to open its session. The history keeps the last
200 runs. A session that still works or needs you stays under **Runs** even after it leaves the history.
A mark at **Automations** shows when a run works or needs you. To have one among your sessions, choose **Keep
in the list** in its menu. An automation with **One session** writes into that session, which
stays in the list. When you delete an automation, its sessions move to the list.

The computer with the server must be on. A run that is more than 12 hours late is skipped and shows
**Missed**.

A one-time automation that a restart of the server cuts off runs once more after the restart. When it
cannot run any more, it turns itself off and says why.

When you archive a session, the automations that it made turn off. Bring the session back, or write to
it, and those that were on turn on again. Times that passed in the meantime are not made up for. A
one-time automation whose time has passed stays off and says why. One that you turned off yourself
stays off.

Each run uses your account with the agent, like a session you start yourself.
