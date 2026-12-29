# The Whaleshark server

## Moving a session into a worktree

`sessions.moveToWorktree` moves the folder’s staged, unstaged and untracked work
to a new branch at the current commit. Finish other turns in the same checkout
first. Ignored files stay in place and the usual copy list applies. Check the
result for submodules and any paths left behind.

An agent can call `worktree_list` or request `session_move_to_worktree` for its
own session. The move runs when the turn finishes normally, before queued
follow-ups. Check the notice for the outcome.

Whaleshark saves both trees under `refs/whaleshark/moves/` before creating the
branch and checks the new worktree before clearing the originals. On restart it
retries unfinished moves. If it cannot safely finish, keep both folders and the
private ref named in the server log for recovery.

## Tokens and cost

The server records usage reported by agents for turns run in Whaleshark, including
archived sessions. History covers up to 400 days. Above 500,000 rows the server
keeps the newest 450,000.

`usage.report` separates the cost reported by an agent from estimates. When the
agent gives no cost, the server applies the current [price table](src/usage/prices.json)
to past token counts. Models with no matching price are unpriced. Estimates use
standard rates and may differ from a bill, especially for long contexts, cache
lifetimes and discounts.

With `scope: "all"` the report adds the conversations that agents saved by
themselves outside Whaleshark. The server opens the files of an agent only while
its answer in the setting `usageSources` is yes. Without one it also never starts
the agent's program for `usage.limits`. Limits that a running session reports are
shown in any case. A no ends a reading on its way and drops what was read. An
answer is about the files of one computer, so it does not follow the person to
others. `projects.places` reads the same files to find folders with earlier work,
unless the answer is no, and nothing it reads goes into a report without a yes.

`missions.usage` gives the same figures for one project by thread. It reads only
the sessions of that project, with their subagents, and counts them once each for
the coordinator, a thread or the rest.

Set `priceOverrides` through `settings.update` to replace prices. Each entry gives
an agent id (or `null` for any agent), a model id and four rates in US dollars per
million tokens, as in the table. Model ids match without regard to case. An
agent-specific price takes precedence. An empty list restores the shipped prices.
Changing prices recalculates estimates and leaves reported costs alone.

The optional real-agent check `pnpm exec node scripts/check-claude-code.ts --usage`
spends Claude Code usage. It sends two short prompts with a server restart between
them and compares the stored rows with the SDK results. It runs only by hand.
