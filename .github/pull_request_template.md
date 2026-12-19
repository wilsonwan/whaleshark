## ELI5

<!-- Two or three sentences anyone could follow. No jargon, no file names. -->

## What and why

<!-- The request and its reason, then the change as a user would describe it. `Closes #123` if there is an issue. -->

## Visual proof

<!-- Needed whenever the change can be seen. A screenshot when it stands still, a recording when it moves or takes several steps. Cover each app the change shows up in. Use made-up data only: no real names, paths, hosts or keys. Attach the files to the pull request; they do not belong in the repository. Write `N/A` and the reason if nothing visible changed. -->

| Before | After |
| ------ | ----- |
|        |       |

<!-- For something new with no "before", delete the table and show the result. -->

## Merge risk

**Blast radius:** <!-- Small, Medium or Large -->

<!-- If this goes wrong, who notices and what do they see? Say which part you trust least and how far the damage could reach: one screen, one platform, stored data, or every connected client. Say what it takes to undo. Never describe a security weakness here; report it to the owner instead. -->

## Decisions

<!-- Each detail the spec left open, what you chose and why. New dependencies and the reason for each. `None` if there were none. -->

## Verified

<!-- The commands and manual checks you ran, with the result of each. List what you had no way to check. -->

## Left undone

<!-- Anything unfinished, and unrelated problems you noticed and left alone. `None` if nothing. -->

## Checklist

- [ ] One change, complete by itself
- [ ] New behaviour has a test
- [ ] `pnpm check` passes; `pnpm build` and `pnpm smoke` pass, or the change is Markdown only
- [ ] Visual proof attached, or `N/A` with a reason
- [ ] Every commit shows as Verified
