# Pull requests and automations

## Connect GitHub

Whaleshark uses GitHub's own tool, `gh`, on the computer with the server. Install it from
[cli.github.com](https://cli.github.com), and run this in a terminal there:

```sh
gh auth login
```

The project must be a Git repository that is on GitHub.

## Make a pull request

A pull request offers your changes to a project on GitHub, so that someone can look at them first.

1. Work in a [worktree](working-in-a-session.md#worktrees), so that the changes have their own branch.
2. In the session, press **Tools pane** and open **Pull request**.
3. Press **Publish**. Whaleshark can write the title and the description. Read them.
4. Press **Publish** again. This sends your changes to GitHub.

You can also ask the agent to do it.

The same place shows the checks and the reviews. Turn on **Watch pull request** to wake the agent when a check
fails or someone comments. It stops after five times in a row that did not fix the problem.

## Forge

**Forge** shows the pull requests, issues and runs of your projects on GitHub. You can read, comment,
review and merge there. **Work on this** starts a session about the one you opened.

What you do in Forge happens on GitHub, under your name. Others can see it.

## Automations

An automation sends a prompt to an agent at the times you choose.

1. Open **Automations**, then press **New automation** or **Start from a template**.
2. Give it a **Name** and a **Prompt**, and choose a **Project**.
3. Choose **Once**, **Every** or **Daily**.
4. Choose a **Permission mode**. Nobody is there to answer. In a mode that asks, a run can wait for
   you. In **Full access** it does everything without asking.
5. Press **Save**. A new automation is off. Turn it on when you are ready.

**Run now** tries it at once. **Run history** shows what happened. The computer with the server must
be on. A run that is more than 12 hours late is skipped and shows **Missed**.

Each run uses your account with the agent, like a session you start yourself.
