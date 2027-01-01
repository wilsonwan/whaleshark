# @whaleshark/protocol

How a client and the Whaleshark server talk. This package is the one definition of the protocol: the stream, the frames and their limits, the messages, the method table, the version and the feature flags. The server and every client import it. A second implementation, such as the Android app's Kotlin parser, follows this file and is tested against the examples in `src/examples.ts`.

The package is TypeScript source with no build step. It imports no Node built-in module and runs unchanged in Node and in a browser. It holds no socket code: each app opens, reads and writes its own carrier.

## The stream

Each side of a connection sends a byte stream: the preamble, then frames. The stream is 8-bit clean binary, so its carrier must pass every byte through unchanged, such as a Unix socket or an SSH session without a terminal.

- **Preamble.** The 11 bytes of the ASCII text `WHALESHARK` followed by a line feed (`0x0A`). Each side sends it first. A receiver closes a stream that does not start with it, without a `bye`.
- **Frame.** A 4-byte unsigned big-endian length `N`, then `N` bytes: one byte for the frame's kind, then `N - 1` bytes of body.
- **Kinds.** Kind `0x01` is a message: its body is one JSON object as UTF-8 text, with no byte order mark. Kind `0x02` carries terminal and upload data. Kinds `0x03` and `0x04` carry [session port forward streams](#session-port-forward-streams). A receiver skips unknown kinds and keeps reading.
- **Limits.** `N` is at least 1 and at most 16,777,216 (16 MiB). Until a peer's hello has been accepted, `N` is at most 65,536 (64 KiB). A receiver rejects a length out of bounds as soon as it has read the 4 bytes, without waiting for the body.

A receiver holds at most one incomplete frame per connection, and its memory grows with the bytes that have arrived, never with the length a header declares.

## Messages

Every message is a JSON object with a string `type`. Unknown fields are ignored and dropped.

| `type`    | Sent by                            | Fields                                                                                                                                                                                                                                               |
| --------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`   | Both sides, as their first message | `protocol`: the major version, an integer. `features`: at most 256 flag names of 1 to 64 characters. `app`: `name` and `version`, strings of 1 to 100 characters. `now`: optional, what the clock of a server says, in milliseconds since the epoch. |
| `request` | Either negotiated sender           | `id`: an integer from 0 to 2^53 - 1, chosen by the sender. `method`: a method name. `params`: an object, optional, and an empty object when absent. `trace`: optional, see [The record](#the-record).                                                |
| `reply`   | The receiver of a request          | `id`: the request's `id`. Exactly one of `result`, an object, or `error`, an object with a string `code` and a string `message`.                                                                                                                     |
| `event`   | The server                         | `name`: an event name. `data`: an object.                                                                                                                                                                                                            |
| `bye`     | Both sides, as their last message  | `reason`: a string code. `message`: a string for people.                                                                                                                                                                                             |

- `params`, `result`, `data` and `error` are always JSON objects, never a bare value or an array.
- Every character count in this file, for feature names as well as for `app.name` and `app.version`, is in Unicode code points, not in UTF-16 code units or bytes.
- Method, event and feature names are ASCII words joined by dots. A word starts with a lowercase letter and may hold digits and capital letters, such as `ping`, `directory.subscribe` or `sessions.setMode`. A received name is only checked to be a string: a name that is not in a table is unknown, not invalid.
- Replies come in any order. A client matches each reply to its request by `id`. A server may send events between replies.
- A side sends nothing before its preamble and hello, and nothing after a `bye`.

### Requests to a desktop

A desktop with a browser reader and a carrier that reports unsent bytes offers `clientRequests` in its hello. When both peers offer it, the server may call methods from `clientMethods` on that connection. This is independent of `portForwardStreams`. The server chooses strictly increasing request ids from 0 through 2^53 − 1 and never wraps. Each direction matches replies independently. Ignore repeated or older requests and unsolicited or late replies.

- A desktop calls `browser.announce` with `{ session, shared, generation }` and expects `{}`. The session is local to this server. A new consent uses 32 random lowercase hexadecimal digits. Only its connection and generation can withdraw it. Sharing ends on disconnect. A second desktop gets `conflict` and an unnegotiated announcement gets `unsupported`.
- The server calls `browser.read` with `{ session, generation, part: "text", from }`. The reply holds `{ part, url, title, text, next, truncated }`. Offsets count original Unicode code points from zero through 1,048,576. Resume at `next` unless it is null. A truncated result with null means the reader skipped content that cannot be paged through. The address omits credentials, query and fragment. All page content is untrusted data.
- A desktop with outline and action handlers also offers `browserActions`. Both peers must negotiate both features. Only fresh consent can add `actions: true` to a shared announcement. Omission keeps that generation read-only. A change of agent or permission mode ends control.
- With `clientRequests`, `browserActions` and `browserOpen` negotiated, the server can call `browser.open` with `{ session, generation, page, url }`. The URL is an absolute HTTP or HTTPS address on the server’s loopback interface. The desktop opens a separate page with temporary storage and returns `{ url, title }` after loading it. The server chooses two independent random strings of 32 lowercase hexadecimal digits. The generation authorizes reads, actions and films on that connection. The page identifies the tab to show for a notice with `browserPage`, which older apps read as an ordinary notice.
- The server reuses the generation only for an active agent page on the requested origin. For `localhost` it assumes the last successful loopback address. If the desktop needs the other address family, it replaces the view and clears its storage. The generation stays the same, but the desktop reports any interrupted film with `browser.filmEnded`. The server also ends the old film if the returned URL has a different origin.
- Stopping or closing an agent page sends `browser.announce` with `shared: false`. The server refuses another open until the person writes again. A failure that ends access without a person stopping it adds `failed: true`. The server can end a generation on a desktop with `browserOpen` by sending `browser.release` with `{ session, generation }`. The desktop drops that generation without announcing it again.
- With control, every read returns a `document` handle. For `part: "outline"`, offsets count items from zero through 5,000. The reply replaces `text` with up to 64 complete `items`. Each has a `ref`, a role and a visible name of up to 100 code points. A heading can include its level. Controls can include checked and disabled states. Handles are 32 lowercase hex digits scoped to the shared document. Navigation invalidates them.
- The server calls `browser.act` with `{ session, generation, input }`. Input requires the current `document` and an `action`. Click takes a ref. Type and select take a ref and plain text (1–2,000 code points for insertion or 1–200 for a unique option label). Press takes one unmodified key. Scroll takes direction up or down. Navigate takes an absolute same-origin URL of up to 2,048 code points. Back, forward and reload take no other fields. The reply holds `{ url, title, changed }` where changed compares the real addresses. A stale target gives `not_found`, a denied action gives `not_allowed` and an oversized request gives `too_large`. An unanswered action may have taken effect. Never retry it automatically.
- Each connection supports four shares and four simultaneous browser calls, one per pane. Both peers enforce a 15-second deadline starting at dispatch, after any one-use person approval. The server cancels outstanding work with `browser.cancel` carrying `{ id }`. This event only affects the matching reverse call. A missing share gives `browser_not_shared`, an inaccessible view gives `browser_unavailable`, excess calls give `limit_reached` and expiry gives `timed_out`.
- Each browser message fits in 16 KiB including framing. A browser result fits in 8 KiB of JSON with at most 6,000 characters of text, 2,048 of URL and 120 of title. The reader examines at most 5,000 nodes and 1 MiB of UTF-8 text, including skipped offsets.

### Films of a shared browser

A desktop that can film the page it shares offers `browserFilm` next to `browserActions`. When both peers offer it, the server may call `browser.film` with `{ session, generation, transfer }` for an agent page or a page that is shared with `actions: true`.

- The server chooses a free transfer number from 2,147,483,648 on, so that it never meets one of an upload. An empty reply says that the film began.
- The desktop then sends data frames on that transfer, with the same content as the [pictures of a device](#devices): a size, pictures in H.264, and now and then a picture that is a JPEG. The size stays the same for the whole film. A JPEG shows the page for the card of the film. The server keeps the newest one.
- The film ends when the server sends `browser.endFilm` with `{ transfer }`, when the person stops it, or when it fails. The desktop sends what it still has, and then calls `browser.filmEnded` with `{ transfer, reason }`. The reason is `asked`, `person` or `failed`.
- When the page is shared no more, and when the connection ends, the film ends at once and no `browser.filmEnded` follows.
- A desktop sends no picture of a page that `browser.read` could not read at that moment.

### Checks of a visual

An app that can draw a page of a session out of sight, and whose carrier reports unsent bytes, offers `visualChecks` in its hello. When both peers offer it, the server may call `visual.check` with `{ session, page, width, pictureHeight, scheme }`, whether or not `clientRequests` is in use. The app reads the page with `pages.read` and draws it with the protections and the style a visual has, without showing it.

- `width` is in CSS pixels. `pictureHeight` is the tallest picture wanted, and 0 asks for none. Without `scheme` the app uses the one it shows itself.
- The reply holds `state`, `scheme`, `errors` and `moreErrors`. For the state `drawn` it also holds `height`, `contentWidth` and `picture`, a JPEG in base64 of at most 300 KiB before encoding, or null. The other states, `unresponsive`, `stopped` and `blocked`, say why the page was stopped.
- `errors` has at most 5 messages of up to 300 code points. They come from the page and are untrusted data.
- An app that cannot draw at that moment replies with an error at once. A connection takes 4 checks at a time. Both peers enforce a deadline of 10 seconds, and `browser.cancel` ends a check too. The reply fits in 512 KiB including framing.

### Error codes

`error.code` is an open set. A reader that meets a code it does not know treats it as a failure with no further meaning, and shows its `message`.

| `code`                   | When                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown_method`         | The method is not in the server's method table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `invalid_params`         | The params do not match the method's schema. The message names the first path. For `attachments.upload` and `sessions.send`, see [Attachments](#attachments).                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `internal`               | The method failed in the server. An `attachments.upload` whose file could not be written, for a reason other than a full disk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `too_large`              | The reply would not fit in one frame.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `not_found`              | The path, or a folder on the way to it, does not exist. For `projects.rename`, `projects.removal`, `projects.remove` and `sessions.start`, no project has the id; a removed project is unknown to every method but `projects.remove`. For `sessions.send`, `sessions.stop`, `sessions.answer`, `timeline.fetch` and `timeline.subscribe`, no session has the id. For `sessions.answer`, the session has no request with the id. For `sessions.unqueue` and `sessions.editQueued`, the session has no queue entry with the id. For `sessions.send`, an attachment that does not exist or was pruned. |
| `not_a_folder`           | The path is a file or anything else that is not a folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `permission_denied`      | The user cannot list the folder, or cannot reach it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `not_allowed`            | The folder's real path is not valid UTF-8. For `projects.add`, it also holds a control character, or is the server's data folder or inside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `already_added`          | A project already has the folder's real path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `too_many_projects`      | The server already holds its most projects, 1,000.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `invalid_url`            | The repository URL does not follow the [clone rules](#cloning-a-project).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `already_exists`         | An entry, or for `projects.clone` also a clone reservation, already has that name in the destination folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `too_many_clones`        | Two clones are already running on this machine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `network_failed`         | Git could not reach the repository host.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `timed_out`              | A listing, the checks of `projects.add`, or a `sessions.setMode` switch, were not finished 10 seconds after the request arrived. An `attachments.upload` whose bytes did not all arrive within 10 minutes of its request.                                                                                                                                                                                                                                                                                                                                                                           |
| `unknown_agent`          | No agent on this server has the id. For `sessions.send`, this includes a stored session whose agent this server does not offer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `setup_busy`             | The agent, four run slots or pending input line are busy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `agent_unavailable`      | A `sessions.start` or `agents.models` for an agent that is not `ready`, an `agents.models` whose listing failed, or a `sessions.setModel` that could not be made because the agent ended or the call failed. The message is the one `agents.list` gives for it, or the agent's own text.                                                                                                                                                                                                                                                                                                            |
| `session_busy`           | A `sessions.send` with `delivery` `start`, or none, a `sessions.compact`, or a `sessions.archive` with `archived` `true`, while the session is `working` or `needs-you`, or a `sessions.setModel` while another switch of the session runs.                                                                                                                                                                                                                                                                                                                                                         |
| `request_closed`         | A `sessions.answer` for a request that exists and is no longer open: it was answered, dismissed or cancelled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `model_unavailable`      | The model or the thinking level is not in the agent's list, or the agent refused the switch. For `sessions.start` and `sessions.setModel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mode_unavailable`       | The agent does not offer the mode, or its agent refused the switch. For `sessions.start` and `sessions.setMode`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `too_many_sessions`      | The server already holds its most sessions that are not archived, 2,000. For a `sessions.start`, a `sessions.archive` with `archived` `false`, and a `sessions.send` to an archived session.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `session_archived`       | A `sessions.pin` with `pinned` `true`, a `sessions.snooze` with a time, or a `sessions.compact`, for an archived session.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `project_paused`         | A message, an answer, a start, `missions.startThreads`, `missions.changeTask`, `missions.addSession`, `missions.goOn`, `missions.tellNews` or `missions.restartCoordinator` in a mission that is paused. Its message is written for people and agents: "This project is paused. Resume it to go on." See [Missions](#missions).                                                                                                                                                                                                                                                                     |
| `mode_too_high`          | A `missions.addSession` without `lowerMode` for a session whose permission mode is higher than that of the coordinator. A client can ask the person and call again with `lowerMode` `true`.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `too_many_subscriptions` | A `timeline.subscribe` for a new session on a connection that already follows 100 timelines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `queue_full`             | A `sessions.send` with `delivery` `queue` or `steer` while a turn runs and the session's queue holds 20 entries, or the server's queues hold 1,000.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `unsupported`            | A `sessions.send` with `delivery` `steer` while a turn runs, for an agent that does not offer steering. An `agents.models`, a `sessions.start` with a `model` or a `sessions.setModel`, for an agent that does not declare `models`. A `sessions.compact` for an agent that does not declare `compact`. A `sessions.send` with an attachment of a kind the agent does not take: it does not declare `images` or `files`.                                                                                                                                                                            |
| `already_sent`           | A `sessions.unqueue` or `sessions.editQueued` of a `steer` entry, which is already with the agent. A `sessions.send` with an attachment that is already on a message.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `download_busy`          | A `dictation.download` while a download runs on the machine.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `no_space`               | A `dictation.download` when the data folder's file system has less free space than the bytes to download and 1 GiB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `checksum_mismatch`      | A download whose file has more bytes than pinned, or another SHA-256. It is the `code` of a failed download in the dictation state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `download_failed`        | A download that failed on the network, its reply or its file. It is the `code` of a failed download in the dictation state.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `dictation_busy`         | A `dictation.deleteModel` of the model a running dictation holds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `model_missing`          | A `dictation.begin` when the chosen model, or the voice detection file, is not downloaded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `audio_out_of_order`     | A `dictation.audio` whose `seq` is not the one after the last chunk's. It cancels the dictation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `engine_failed`          | The speech engine failed, or its process ended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `engine_timeout`         | The speech engine passed its time limit for a call, and was ended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fetch_failed`           | The fetch before a worktree's creation failed or did not end within 2 minutes. See [Worktrees](#worktrees).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `invalid_branch`         | A new worktree's given branch name is not valid as Git checks it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `branch_exists`          | A new worktree's given branch name is already a local branch, or a formed one is taken with every suffix up to `-99`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `terminals_unavailable`  | No terminal host could be started or reached. The message says why.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `too_many_terminals`     | A `terminals.create` when the target holds 8 terminals or the machine holds 32.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `too_many_attachments`   | A `terminals.attach` when the connection holds 16 transfers or the server holds 256.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `terminal_busy`          | A `terminals.input` when the terminal already holds 1 MiB of input it has not taken, or a wait on a terminal when the server holds 16.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `terminal_exited`        | A `terminals.input` or `terminals.resize` for a terminal that is not running, or a `terminals.attach` for a lost one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `superseded`             | A newer `files.search` on the same connection replaced this one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `worktree_missing`       | A send, a compaction, or a Git, file or terminal method on a session whose worktree is gone. See [Sessions in worktrees](#sessions-in-worktrees).                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `worktree_removed`       | The same, and a `worktrees.check` or `worktrees.remove`, on a session whose worktree was removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `too_many_uploads`       | An `attachments.upload` when the connection already has 4 uploads open or the server has 16.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `storage_full`           | An `attachments.upload` when the attachments would take more than 2 GiB on the machine and none can be removed to make room, or when the disk is full. While less than 32 MiB of the disk is free, also every method that brings something new, such as `sessions.send`.                                                                                                                                                                                                                                                                                                                            |
| `page_removed`           | The server removed the page requested by `pages.read` to make room.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Every `message` is written for people, and names the folder where there is one.

### `bye` reasons

`bye.reason` is an open set too. A reader treats an unknown reason as a closing, and shows its `message`.

| `reason`         | When                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| `incompatible`   | The peer's protocol major version differs from this side's.          |
| `protocol_error` | The peer broke the rules of the stream or the envelope.              |
| `hello_timeout`  | The peer did not send a valid hello within 30 seconds of connecting. |
| `busy`           | The server already has its maximum number of connections.            |
| `stopping`       | The server is stopping.                                              |

## Validation and unknown things

Each side validates every message it receives before anything else reads it.

| A peer receives                                                                     | It does                                                                       |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A field it does not know                                                            | Ignores and drops the field.                                                  |
| A message with a `type` it does not know                                            | Ignores the message and keeps the connection.                                 |
| A frame of a kind it does not know                                                  | Skips the frame and keeps the connection.                                     |
| An event with a `name` it does not know                                             | Ignores the event.                                                            |
| A known event whose `data` it cannot read                                           | Drops the event, keeps the connection and reads again what the event changes. |
| A request for a method it does not know                                             | Replies with `unknown_method` and keeps the connection.                       |
| A request whose params fail the method's schema                                     | Replies with `invalid_params` and keeps the connection.                       |
| A feature flag it does not know                                                     | Ignores it.                                                                   |
| A known `type` with a missing or wrong envelope field                               | Sends `bye` with `protocol_error` and closes.                                 |
| A message frame that is not UTF-8, not JSON, not an object, or has no string `type` | Sends `bye` with `protocol_error` and closes.                                 |
| A frame length out of bounds                                                        | Sends `bye` with `protocol_error` and closes.                                 |
| A stream that does not start with the preamble                                      | Closes, without a `bye`.                                                      |

The server also treats any message of a known type other than `hello` before the client's hello, and a second `hello`, as `protocol_error`. A message of an unknown type is ignored before the hello as well as after it, as the row above says. The server ignores client events. Without `clientRequests`, the server also ignores replies and the client ignores requests. A field such as `__proto__` or `constructor` is an ordinary unknown field.

## The hello and compatibility

- Each side sends its preamble and hello as soon as the connection is open, without waiting for the other's.
- The protocol major version is `protocolMajor` in `src/version.ts`, starting at 1. There is no minor version.
- Two peers can talk when their major versions are equal. Nothing else is compared. When they differ, the side that sees it sends `bye` with `incompatible` and closes. The peer has still received this side's hello, so it knows the other version and can offer an update.
- Each side announces the feature flags it supports. A feature is used on a connection only when both sides announced it: `featuresInUse` computes them from the two hellos. `dictation` says that the server transcribes speech, with the methods in [Dictation](#dictation). A server that announces `schedule-checks` runs [schedule checks](#schedule-checks) before delivering prompts. One that announces `project-icons` answers [`projects.icon`](#a-projects-icon). With `automation-notifications`, it also notifies about failed automation runs, see [Automation notifications](#automation-notifications). One that announces `git-folders` finds repositories, see [Git folders](#git-folders). `favorites` says that the server keeps the starred models, see [Favorite models](#favorite-models). One that announces `read-aloud` reads text aloud, see [Read aloud](#read-aloud). One that announces `session-links` links several pull requests and issues to a session, see [Session links](#session-links). One that announces `phones` lets phones in with a code, see [Phones](#phones). With `phone-names`, a phone tells it its name, see [Phones](#phones). With `audio-attachments`, a client can send [recordings](#recordings). One that announces `saved-settings` keeps a copy of the settings that follow a person, see [Keeping settings the same](#keeping-settings-the-same). A client that announces `grown-items` takes [grown items](#grown-items). One that announces `timeline-edits` gives [only the edits](#fetching-only-the-edits) of a timeline. A server that announces `github-sign-in` signs in to GitHub, see [Sign in to GitHub](#sign-in-to-github). A server that announces `new-folder` makes folders for new projects, and with `first-commit` they start with a commit, see [Making a new folder](#making-a-new-folder). One that announces `github-repositories` lists the repositories of the signed-in GitHub account and chooses where a clone goes, see [Repositories on GitHub](#repositories-on-github). One that announces `other-computers` describes its computer for the other devices and carries their requests for access, see [The person's computers](#the-persons-computers). One that announces `hub` can collect the notices of the person's other computers, see [The hub](#the-hub). With `hub-devices`, a person can [approve a device at the hub](#devices-of-the-hub). One that announces `hub-reach` lets devices reach computers through the hub, see [Reaching computers through the hub](#reaching-computers-through-the-hub). One that announces `guests` can let a guest watch a session in a browser, see [Guests](#guests), and with `guest-notices` it also notifies about that. With `change-notices` it notifies about what changed on the person's computers, see [Notifications about changes](#notifications-about-changes). With `guest-loans` it lends sessions to its hub for that, see [Sessions of other computers](#sessions-of-other-computers). With `guests-outside` it can let guests in from outside of its computer, see [Guests from outside](#guests-from-outside). One that announces `image-read` gives the pictures of a session to a client that shows them, see [Pictures](#pictures). A server that announces `session-ports` lists the ports of a session’s programs. With `session-servers` the two sides also support identification and stopping, see [The ports of a session](#the-ports-of-a-session). One that announces `queue-edits` changes a queued message in its place, see [The follow-up queue](#the-follow-up-queue). One that announces `message-keys` takes a message that is sent twice only once, see [Sending a message once](#sending-a-message-once). One that announces `conversation-search` finds words inside conversations, and with `mission-conversation-search` inside those of one mission, see [Searching conversations](#searching-conversations). One that announces `shared-projects` tells which projects are the same on several computers, see [One project on several computers](#one-project-on-several-computers). One that announces `file-names` says which files the names in a text mean, see [`files.locate`](#fileslocate). One that announces `project-places` says where projects may come from, see [Where projects come from](#where-projects-come-from). One that announces `project-choices` keeps what was chosen for one project, see [Choices of a project](#choices-of-a-project). With `session-title-instructions`, it accepts instructions for naming sessions on the computer and in each folder. With `git-text-rules`, it writes commits and pull requests as the person says, see [Settings](#settings). One that announces `devices` shows the devices of its computer, see [Devices](#devices). One that announces `device-input` takes touches for them, see [Touching a device](#touching-a-device). With `device-pair`, it pairs with a phone by a code, see [Pairing with a phone](#pairing-with-a-phone). With `device-tools`, it installs the tools for devices, see [Installing the tools](#installing-the-tools). With `builds`, its agents offer builds and it opens them on devices, see [Builds to try](#builds-to-try). With `build-files`, it also sends the file of a build. With `proofs`, its agents show finished work, see [Finished work](#finished-work). With `device-use`, it says which agent uses a device, see [Agents and the person](#agents-and-the-person). One that announces `going-back` lets a session go back to an earlier message, see [Going back to a message](#going-back-to-a-message). One that announces `keep-runs` answers `sessions.keep`, see [Sessions of automations](#sessions-of-automations). One that announces `missions` keeps streams of work with a coordinator, see [Missions](#missions). With `mission-notices`, a person chooses how much each of them notifies, see [Notifications of a mission](#notifications-of-a-mission). A phone that announces `agent-fields` sends back the fields of `agentPreferences` that it does not know, and so the variables of each agent. When an Android app without it saves `agentPreferences`, the server keeps each agent's variables as they are.

## Methods and events

| Method                    | Params                                                                                            | Result                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `ping`                    | None.                                                                                             | An empty object. It checks that the connection is alive and that the server answers.                                              |
| `directory.subscribe`     | `cursor`, optional: `epoch` and `seq`.                                                            | `epoch` and `seq`: the directory's current cursor. `reset`: a boolean. `entities`: an array.                                      |
| `folders.list`            | `path`, optional: a path. `hidden`, optional: a boolean, `false` when absent.                     | `path`, `parent`, `home`, `project`, optional, `entries` and `truncated`. See [Folders](#folders).                                |
| `folders.repositories`    | `place`.                                                                                          | `home`, `folders`, `complete` and `windows`. See [Git folders](#git-folders).                                                     |
| `server.activity`         | None.                                                                                             | `busy`, `midStep`. See [What a restart would interrupt](#what-a-restart-would-interrupt).                                         |
| `projects.add`            | `path`: a path.                                                                                   | `project`: the new project's `id`, `name` and `path`. See [Projects](#projects).                                                  |
| `projects.create`         | `name` and optional `parent`. See [Making a new folder](#making-a-new-folder).                    | `project`: the new project's `id`, `name` and `path`. `noCommit`, if it has no first commit.                                      |
| `projects.freeName`       | `name` and optional `parent`. See [Making a new folder](#making-a-new-folder).                    | `name`: the first one that nothing has there.                                                                                     |
| `projects.clone`          | `url` and optional `parent` and `name`. See [Cloning a project](#cloning-a-project).              | `clone`, the job's UUID.                                                                                                          |
| `projects.repositories`   | None.                                                                                             | `projects`: those cloned from GitHub. See [Repositories on GitHub](#repositories-on-github).                                      |
| `projects.bring`          | `address` or `folder`. See [One project on several computers](#one-project-on-several-computers). | `project`, the id of the one that is there, or `clone`, the UUID of the job that brings it.                                       |
| `projects.places`         | None.                                                                                             | The folders that may become projects. See [Where projects come from](#where-projects-come-from).                                  |
| `forge.repository`        | `forge`: `github`. `owner` and `name`.                                                            | `repository`: one repository on GitHub. See [Where projects come from](#where-projects-come-from).                                |
| `projects.missing`        | `project`: a project's id.                                                                        | `missing`: whether its path no longer names a folder.                                                                             |
| `projects.relocate`       | `project`, `path` and, after a warning, `confirm`.                                                | `warning` and `confirm` are empty after the change. `missing` names the worktree folders Git could not find.                      |
| `projects.toTrust`        | `project`: a project's id.                                                                        | `holds`: whether its folder holds something to trust. See [Project trust](#project-trust).                                        |
| `projects.setChoices`     | `project` and at least one choice, such as `icon`, `folderMark` or `startAgent`.                  | An empty object. See [Choices of a project](#choices-of-a-project).                                                               |
| `projects.icons`          | `project` and optional `types`.                                                                   | `icons`: the pictures that may be its icon. See [Choices of a project](#choices-of-a-project).                                    |
| `projects.setApart`       | `project`: a project's id. `apart`: a boolean.                                                    | An empty object. See [One project on several computers](#one-project-on-several-computers).                                       |
| `clones.subscribe`        | None.                                                                                             | `clones`, the running and recently ended clones.                                                                                  |
| `clones.cancel`           | `clone`, the job's UUID.                                                                          | Empty object.                                                                                                                     |
| `projects.setArchived`    | `id` of a folder and `archived` as a boolean.                                                     | `project` after the change.                                                                                                       |
| `projects.rename`         | `id`: a project's id. `name`: the new name.                                                       | `project`: the project's `id`, `name` and `path`, after the change.                                                               |
| `projects.icon`           | `project`: a project's id. Optional `types` and `version`.                                        | `icon`: the project's icon, or null. See [A project's icon](#a-projects-icon).                                                    |
| `projects.removal`        | `id`: a project's id.                                                                             | What removing it would stop and delete. See [Removing a project](#removing-a-project).                                            |
| `projects.remove`         | `id`: a project's id.                                                                             | `kept`: the worktrees kept on disk. See [Removing a project](#removing-a-project).                                                |
| `projects.setTrust`       | `project`: a project's id. `trust`: `ask`, `trusted` or `untrusted`.                              | An empty object. See [Project trust](#project-trust).                                                                             |
| `settings.update`         | One or more machine settings.                                                                     | An empty object. See [Settings](#settings).                                                                                       |
| `settings.follow`         | `names`: 1 to 64 settings.                                                                        | An empty object. See [Settings that follow the person](#settings-that-follow-the-person).                                         |
| `favorites.add`           | `agent`, `model`, `name` and an optional `provider`.                                              | An empty object. See [Favorite models](#favorite-models).                                                                         |
| `favorites.remove`        | `agent` and `model`.                                                                              | An empty object. See [Favorite models](#favorite-models).                                                                         |
| `savedSettings.subscribe` | None.                                                                                             | `settings`, all that the server keeps. See [Keeping settings the same](#keeping-settings-the-same).                               |
| `savedSettings.put`       | `settings`: at most 500.                                                                          | `refused`: each one not kept, with the reason. See [Keeping settings the same](#keeping-settings-the-same).                       |
| `record.add`              | `now`, `entries`: at most 100.                                                                    | An empty object. See [The record](#the-record).                                                                                   |
| `record.export`           | `hours`: 1 to 168.                                                                                | `text`, `hours`. See [The record](#the-record).                                                                                   |
| `record.receiver`         | None.                                                                                             | `address`, `keySet` and optional `problem`. See [The record](#the-record).                                                        |
| `record.setReceiver`      | `address` and optional `key`.                                                                     | An empty object. See [The record](#the-record).                                                                                   |
| `record.removeReceiver`   | None.                                                                                             | An empty object.                                                                                                                  |
| `record.testReceiver`     | `address` and optional `key`.                                                                     | An empty object. See [The record](#the-record).                                                                                   |
| `agents.models`           | `agent`: an agent's id. `refresh`: optional, `recent` or `now`.                                   | `models`: the agent's models, each with its thinking levels. See [Models](#models).                                               |
| `agents.setupProviders`   | `agent`. `action`: `list`, `add` or `remove`. For agents with `signIn.providerMethods`.           | `providers`: each has `id`, an optional `name` for people, `account`, `apiKey` and `removable`.                                   |
| `agents.setupStart`       | `agent`, `action` and optional `provider`.                                                        | `run`, see [Agent setup](#agent-setup).                                                                                           |
| `agents.setupRuns`        | None.                                                                                             | `runs` with active and recent summaries, and `waiting`.                                                                           |
| `agents.setupInput`       | `run` and either `text` (one line without controls) or `key` (`enter`, `up`, `down`).             | Empty object.                                                                                                                     |
| `agents.setupStop`        | `run`.                                                                                            | Empty object.                                                                                                                     |
| `agents.list`             | None.                                                                                             | `agents`: up to 64 entries, each with `id`, `name`, `state`, `version`, `message` and `permissionModes`. See [Agents](#agents).   |
| `sessions.start`          | `project`: a project's id. `agent`: an agent's id. `mode`, `model` and `thinkingLevel`, optional. | `session`: the new session's `id` and `data`, as in the directory. See [Sessions](#sessions).                                     |
| `sessions.send`           | `session`: a session's id. `text`: the user's message. `key`, optional.                           | An empty object.                                                                                                                  |
| `sessions.switchAgent`    | `session` and `agent`, both ids.                                                                  | An empty object. See [Switching agents](#switching-agents).                                                                       |
| `sessions.restartAgent`   | `session`, the session id.                                                                        | An empty object. See [Restarting an agent](#restarting-an-agent).                                                                 |
| `sessions.setMode`        | `session`: a session's id. `mode`: a mode.                                                        | An empty object. See [Permission modes](#permission-modes).                                                                       |
| `sessions.setModel`       | `session`: a session's id. `model` and `thinkingLevel`: each an id or `null`.                     | An empty object. See [Model and thinking level](#model-and-thinking-level).                                                       |
| `sessions.compact`        | `session`: a session's id.                                                                        | An empty object. See [Compaction](#compaction).                                                                                   |
| `sessions.answer`         | `session`: a session's id. `request`: a request's id. `answer`: a person's answer.                | An empty object. See [`sessions.answer`](#sessionsanswer).                                                                        |
| `sessions.stopSubagent`   | `session` and `item`, the timeline item id.                                                       | An empty object. See [Subagents](#subagents).                                                                                     |
| `sessions.stop`           | `session`: a session's id.                                                                        | An empty object.                                                                                                                  |
| `sessions.rename`         | `session`: a session's id. `title`: at most 1,000 characters before trimming.                     | An empty object. See [Titles](#titles).                                                                                           |
| `sessions.pin`            | `session`: a session's id. `pinned`: a boolean. Optional `restore`: the removed pin time.         | An empty object. See [Pins](#pins).                                                                                               |
| `sessions.keep`           | `session`: a session's id. `kept`: a boolean.                                                     | An empty object. See [Sessions of automations](#sessions-of-automations).                                                         |
| `sessions.snooze`         | `session`: a session's id. `until`: a time, or `null`.                                            | An empty object. See [Snoozes](#snoozes).                                                                                         |
| `sessions.goOn`           | `session`: a session's id. `on`: a boolean.                                                       | An empty object. See [Snoozes](#snoozes).                                                                                         |
| `sessions.privateFiles`   | `session` is an archived session’s id.                                                            | Optional `folder` and `worktree`. See [Archiving](#archiving).                                                                    |
| `sessions.delete`         | `session` is an archived session’s id. Optional `deleteFiles` or `removeWorktree`.                | Optional `keptPath` or `keptWorktree`. See [Archiving](#archiving).                                                               |
| `sessions.archive`        | `session`: a session's id. `archived`: a boolean.                                                 | An empty object. See [Archiving](#archiving).                                                                                     |
| `sessions.markRead`       | `session`: a session's id. `seq`, optional: an integer from 0 to 2^53 - 1.                        | An empty object. See [Read marks](#read-marks).                                                                                   |
| `sessions.markUnread`     | `session`: a session's id.                                                                        | An empty object. See [Read marks](#read-marks).                                                                                   |
| `sessions.archived`       | `before`, optional: `at` and `id`. `query`, optional: 1 to 200 characters.                        | `epoch`, `sessions` and `next`. See [Listing archived sessions](#listing-archived-sessions).                                      |
| `sessions.search`         | `query`, 1 to 200 characters. `project` and `mission`: ids, both optional.                        | `epoch`, `places`, `sessions` and `complete`. See [Searching conversations](#searching-conversations).                            |
| `sessions.get`            | `sessions`: 1 to 100 session ids, each at most once.                                              | `epoch`, `sessions` and `missing`. See [Reading sessions by id](#reading-sessions-by-id).                                         |
| `timeline.fetch`          | `session`: a session's id. `before`, optional: a `seq`, an integer of 1 or more.                  | `items` and `older`. See [Fetching a timeline](#fetching-a-timeline).                                                             |
| `timeline.edits`          | `session`: a session's id. `before`, optional: a `seq`, an integer of 1 or more.                  | `items`, `older` and `commandsRan`. See [Fetching only the edits](#fetching-only-the-edits).                                      |
| `timeline.subscribe`      | `session`: a session's id. `cursor`, optional: `epoch` and `seq`. `whole`, optional: a boolean.   | `epoch` and `seq`: the session's current cursor. `reset`, `items` and `older`. See [Following a timeline](#following-a-timeline). |
| `timeline.unsubscribe`    | `session`: a session's id.                                                                        | An empty object.                                                                                                                  |
| `phones.subscribe`        | None.                                                                                             | `phones`, the phones let in, and `byHand`, other phones connected now. See [Phones](#phones).                                     |
| `phones.pair`             | `port` and `reached`, both optional.                                                              | A code for one phone, or why there is none. See [Phones](#phones).                                                                |
| `phones.answer`           | `pairing`: the code's number. `letIn`: a boolean. Maybe `by`.                                     | An empty object. See [Phones](#phones).                                                                                           |
| `phones.cancel`           | `pairing`: the code's number.                                                                     | An empty object. See [Phones](#phones).                                                                                           |
| `phones.remove`           | `id`: a phone's id.                                                                               | `keyElsewhere`: a boolean. See [Phones](#phones).                                                                                 |
| `phones.ask`              | `pairing`: a secret id. `key` and `name` of the phone.                                            | `state`: `waiting` or `used`. See [Phones](#phones).                                                                              |
| `phones.arrived`          | `oneTimeKey`: the public half of a code's key.                                                    | An empty object. See [Phones](#phones).                                                                                           |
| `phones.introduce`        | `name`: what the phone calls itself. `key`: its public key, optional.                             | An empty object. See [Phones](#phones).                                                                                           |
| `phones.letIn`            | `key` and `name` of a device. Maybe `by`.                                                         | `state`: `let-in` with its `id`, or `failed` with a `message`. See [Phones](#phones).                                             |
| `computers.subscribe`     | None.                                                                                             | `computer`: what the server says about its computer, or `null`. See [The person's computers](#the-persons-computers).             |
| `computers.reached`       | `host`, `port` and `keys`.                                                                        | An empty object. See [The person's computers](#the-persons-computers).                                                            |
| `computers.door`          | `door`: `port` and `addresses`, or `null`.                                                        | An empty object. See [The person's computers](#the-persons-computers).                                                            |
| `access.ask`              | `commitment` and `computers`.                                                                     | `request` and `expiresInMs`. See [Asking for access](#asking-for-access).                                                         |
| `access.open`             | `request`, `value` and `opening`.                                                                 | An empty object. See [Asking for access](#asking-for-access).                                                                     |
| `access.cancel`           | `request`.                                                                                        | An empty object. See [Asking for access](#asking-for-access).                                                                     |
| `access.subscribe`        | None.                                                                                             | `requests`, those of other connections. See [Asking for access](#asking-for-access).                                              |
| `access.offer`            | `request` and `value`.                                                                            | An empty object. See [Asking for access](#asking-for-access).                                                                     |
| `access.answer`           | `request`, `letIn`, `done` and `problems`.                                                        | An empty object. See [Asking for access](#asking-for-access).                                                                     |
| `access.agree`            | `commitment` and `value`.                                                                         | `value`, the one that stands. See [Asking for access](#asking-for-access).                                                        |
| `hub.subscribe`           | None.                                                                                             | The state: `hub`, `stays`, `closed`, `link`, `members`, `reach`, `reachHere`, `problem` and `removed`. See [The hub](#the-hub).   |
| `hub.key`                 | `hub`: a server's id.                                                                             | `key`: the public half of the computer's key. See [The hub](#the-hub).                                                            |
| `hub.admit`               | `computer`, `name`, `key`, and `again`, optional.                                                 | `state`: `admitted` with `user` and `addresses`, `removed`, or `failed`. See [The hub](#the-hub).                                 |
| `hub.join`                | `hub`, `user`, `addresses` and `hostKeys`.                                                        | An empty object. See [The hub](#the-hub).                                                                                         |
| `hub.remove`              | `computer` and `name`.                                                                            | An empty object. See [The hub](#the-hub).                                                                                         |
| `hub.devices`             | None.                                                                                             | The local switch, affected devices and, at the hub, the list and progress. See [Devices of the hub](#devices-of-the-hub).         |
| `hub.switchDevices`       | `hub`, `on`, optionally `keep`.                                                                   | `done`, `affected`.                                                                                                               |
| `hub.approveDevice`       | `key`, `name`, `device`, `by`.                                                                    | `seq`.                                                                                                                            |
| `hub.removeDevice`        | `key`.                                                                                            | `seq`, `keyElsewhere`.                                                                                                            |
| `hub.deviceComputers`     | None.                                                                                             | `computers` with their SSH host keys.                                                                                             |
| `hub.reach`               | `hub`: a server's id. `on`.                                                                       | An empty object. See [Reaching computers through the hub](#reaching-computers-through-the-hub).                                   |
| `hub.take`                | `member`: a secret id. `notices`: at most 50. Optional `devices`.                                 | `state`: `taken` or `gone`. Optional `devices`. See [The hub](#the-hub).                                                          |
| `hub.follow`              | `after`, optional: `epoch` and `seq`.                                                             | `epoch`, `seq` and `notices`. See [The hub](#the-hub).                                                                            |
| `webhooks.status`         | None.                                                                                             | Whether the hub can receive deliveries. See [Webhooks](#webhooks).                                                                |
| `webhooks.set`            | `on`, `to` and optionally `name`.                                                                 | The current status. See [Webhooks](#webhooks).                                                                                    |
| `webhooks.list`           | None.                                                                                             | `webhooks` with their working addresses. See [Webhooks](#webhooks).                                                               |
| `webhooks.create`         | The definition.                                                                                   | `webhook` and `secret`. See [Webhooks](#webhooks).                                                                                |
| `webhooks.update`         | `id`, `ifUpdatedAt` and the fields to change.                                                     | `webhook`. See [Webhooks](#webhooks).                                                                                             |
| `webhooks.delete`         | `id`.                                                                                             | An empty object. See [Webhooks](#webhooks).                                                                                       |
| `webhooks.newSecret`      | `id`.                                                                                             | `webhook` and the new `secret`. See [Webhooks](#webhooks).                                                                        |
| `webhooks.deliveries`     | `id`.                                                                                             | `deliveries`, newest first. See [Webhooks](#webhooks).                                                                            |
| `webhooks.delivery`       | `id` and `delivery`, the receipt id.                                                              | `delivery`, `headers`, `body` and `prompt`. See [Webhooks](#webhooks).                                                            |
| `webhooks.preview`        | `id`, `event` or null and a JSON string in `body`.                                                | `matches`, `reason`, `group` and `prompt`. See [Webhooks](#webhooks).                                                             |
| `webhooks.again`          | `id` and `delivery`, the id of a kept delivery.                                                   | The new `delivery`. See [Webhooks](#webhooks).                                                                                    |
| `guests.subscribe`        | None.                                                                                             | `on`, `closed`, `links`, `outside` and `loans`. See [Guests](#guests).                                                            |
| `guests.switch`           | `on`, and maybe `by`.                                                                             | An empty object. See [Guests](#guests).                                                                                           |
| `guests.outside`          | `to`, and maybe `name`, `forget` and `by`.                                                        | An empty object. See [Guests from outside](#guests-from-outside).                                                                 |
| `guests.lookAgain`        | None.                                                                                             | An empty object. See [Guests from outside](#guests-from-outside).                                                                 |
| `guests.make`             | `session`, `name` and `scope`. `lasts`, `suggest`, `from`, `files`, optional.                     | `link` and `address`. See [Guests](#guests).                                                                                      |
| `guests.renew`            | `link`: a link's id. `loan`, optional.                                                            | `link` and `address`. See [Guests](#guests).                                                                                      |
| `guests.stop`             | `link`: a link's id.                                                                              | An empty object. See [Guests](#guests).                                                                                           |
| `guests.closeSuggestion`  | `link` and `suggestion`: their ids.                                                               | An empty object. See [Guests](#guests).                                                                                           |
| `guests.lend`             | `session`, `name` and `scope`. `lasts` and `renews`, optional.                                    | `loan`. See [Guests](#guests).                                                                                                    |
| `guests.takeBack`         | `loan`: a loan's id.                                                                              | An empty object. See [Guests](#guests).                                                                                           |

| Event                   | Data                                                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `directory.changed`     | `epoch`: the directory's epoch. `previous`: the `seq` the receiver must hold. `seq`: the `seq` after. `entities`: an array.              |
| `clones.changed`        | `clones`, the whole list as in `clones.subscribe`.                                                                                       |
| `timeline.changed`      | `session`: the session's id. `epoch`. `previous`: the `seq` the receiver must hold. `seq`: the session's `seq` after. `items`: an array. |
| `phones.changed`        | `phones` and `byHand`, the whole lists as in `phones.subscribe`.                                                                         |
| `phones.pairing`        | `pairing` and `change`: what happened to a code this connection made.                                                                    |
| `phones.answered`       | `answer`: what became of the phone that asked on this connection.                                                                        |
| `savedSettings.changed` | `settings`, those that another connection or the server changed.                                                                         |
| `computers.changed`     | `computer`, as in `computers.subscribe`.                                                                                                 |
| `access.changed`        | `requests`, the whole list as in `access.subscribe`.                                                                                     |
| `access.offered`        | `request` and `value`: another device answers what this connection asked.                                                                |
| `access.ended`          | `request`, `done`, `problems` and `letIn`, which is absent when nobody answered in time.                                                 |
| `hub.changed`           | The state, as in `hub.subscribe`.                                                                                                        |
| `hub.notices`           | `epoch` and `notices`, new ones as in `hub.follow`.                                                                                      |
| `hub.gone`              | An empty object: the server is no longer the hub.                                                                                        |
| `guests.changed`        | `on`, `closed`, `links`, `outside` and `loans`, as in `guests.subscribe`.                                                                |

The client connection checks each event's `data` against the event table in `src/methods.ts`. A known event whose `data` fails its schema, such as one with a value from a newer server, is dropped and the connection stays: the client reports it through `onUnreadableEvent`, and a client that follows what the event changes reads it again. For `directory.changed`, the client subscribes to the directory again. An event of a name it does not know is ignored.

## The directory

The directory is the latest state of each entity the server owns. A client subscribes to it and holds a copy, which it keeps up to date from the changes the server sends.

### Entities

- An entity has a `kind`, an `id`, the `seq` of its last change, and `data`, an object.
- `kind` is a lowercase ASCII word, such as `machine`. `id` is a string of 1 to 200 characters, opaque to clients. The pair of `kind` and `id` names an entity.
- `data` is the entity's whole latest state. A change always carries the whole entity, never a part of it.
- A reader validates `kind`, `id`, `seq` and `data` on every entity, whatever its kind, and validates `data` against the schema of its kind.

| `kind`      | `data`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine`   | `name`: the machine's display name when one is [set](#settings), and otherwise its host name, a string of 1 to 255 characters. `hostName`: its host name, in the same form; absent from an older server. `icon`: the [chosen](#settings) icon, or an empty string while none is chosen, a string of at most 32 characters; absent from an older server. `detectedIcon`: what the server found its machine to be, a string of 1 to 32 characters; absent when it cannot tell, and from an older server. Both icons are open strings: a client that does not know one uses the other, or an icon of its own. `archivedSessions`: the number of archived sessions, an integer from 0 to 2^53 - 1, see [Archiving](#archiving); absent from an older server, and then unknown. `awakeProblem`: what was in the way when the server last tried to keep its computer awake, see [Settings](#settings), an open string of 1 to 32 characters; absent while nothing was, and from an older server. `serverId`: the server's id for life, a lowercase UUID, see [The server's id](#the-servers-id); absent from an older server.                            | Exactly one, the machine the server runs on. Its `id` is random and made at each start. It is never removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `project`   | `name`: the project's name, 1 to 100 characters. `path`: the folder's real path, 1 to 4,096 characters. `trust`: `ask`, `trusted` or `untrusted`, see [Project trust](#project-trust); absent from an older server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | A folder on the server's machine, added by the user. Its `id` is random, made when it is added, and never changes. No two projects have the same `path`, and a `path` holds no character from U+0000 to U+001F or U+007F; two may have the same `name`. A removed project's change is the tombstone `{ "removed": true }` as its `data`, see [Removing a project](#removing-a-project); a client drops the project and its sessions. A client that cannot read the tombstone keeps its copy until it next subscribes from a cursor before the removal, which gets a reset. At most 1,000 exist, which with the rule on `path` keeps the snapshot below the frame limit. `trust`: `ask`, `trusted` or `untrusted`, see [Project trust](#project-trust); absent from an older server.                                                                                 |
| `session`   | `project`: the project's id. `agent`: the agent's id. `title`: a string, see [Titles](#titles). `state`: `idle`, `working`, `needs-you`, `done`, `stopped` or `error`. `request`: the session's oldest open request, or `null`, see [Requests](#requests). `created`: when it started, in milliseconds since the epoch. `lastActivity`: when the user last sent it a message, when a turn last ended, or when it started, whichever is latest. `workingSince`: while a turn works, when it started, in milliseconds since the epoch, moved on by the time it waited for answers, so that the time since then is how long the agent worked; absent while the turn waits, while none runs and from an older server. `model`, `thinkingLevel` and `context`, see [Model and thinking level](#model-and-thinking-level) and [The context figure](#the-context-figure); each absent from an older server. `hold`: while a tool holds the session working, an object with `reason`, 1 to 80 characters, and `until`, when the hold ends in milliseconds since the epoch; otherwise `null`; see [Agent tools](#agent-tools); absent from an older server. | A conversation with an agent in a project. Its `id` is random, made when it starts, and never changes. A session is removed only with its project, and has no tombstone of its own. At most 2,000 are not archived, which with the limits on projects and on a session's `request` field keeps the snapshot in a frame. A client that meets a `state` it does not know treats the session as `idle`; the package's schema reads it as `idle`. See [Sessions](#sessions). `mode`: the session's permission mode, a string of 1 to 64 characters, see [Permission modes](#permission-modes); absent from an older server. `queue`: `count`, the number of queued messages, 0 to 20, and `version`, an integer that starts at 0 and grows by one at every change of the session's queue, see [The follow-up queue](#the-follow-up-queue); absent from an older server. |
| `settings`  | `defaultPermissionMode`: a string of 1 to 64 characters. `defaultProjectTrust`: `ask`, `trusted` or `untrusted`. See [Settings](#settings).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `favorites` | `models`: a list of favorite models, in the order they were starred in. See [Favorite models](#favorite-models).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Exactly one, with the id `machine`. Absent from a server without the `favorites` feature. It is never removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The `session` kind also carries `unread`, a boolean, see [Read marks](#read-marks), and `pinnedAt`, `snoozedUntil` and `archivedAt`, each a time in milliseconds since the epoch or `null`, see [Pins](#pins), [Snoozes](#snoozes) and [Archiving](#archiving). A client reads a missing one as `false` or `null`. Linked sessions may omit `parent`, `limitWait` and `archivedAt` when null.

The `session` kind also carries `shared` while a [guest link](#guests) to it works: `links`, how many there are, and `watching`, how many pages show the session to guests now.

The `session` kind also carries `worktree`. A session using its project’s folder or inheriting its parent’s folder has `worktree` set to `null`. A session with its own worktree has a `branch` of 1 to 255 bytes with no control character and a `state` of `ready`, `missing` or `removed`. See [Sessions in worktrees](#sessions-in-worktrees). An older server leaves it out, and a client reads that as `null`. A `state` a client does not know reads as `missing`.

### The server's id

`serverId` in the `machine` entity names the server for life. The entity's own `id` is another thing: it is new at each start.

- It is random, made once when the server's database is made or first updated to have one, and kept in that database. So it stays through an update, a new name, a new address and a restored backup. A backup from before the server had an id has none, and the server makes a new one when it is updated again.
- It is not a secret, it opens nothing, and it says nothing about the computer or the person.
- It is what a server says about itself, and proves nothing. A connection is made, paired and checked as if there were no id, and a client never trusts a server for the id it tells.
- A client remembers it with the connection, also while the connection is off or an older server runs there. It forgets it when the person changes where the connection goes.
- Saved choices that name a computer use it, so they fit however the computer is reached and from whatever device. The first time a connection tells one, the choices that named the connection move over to it. For a server without one, a choice names the client's own id of the connection.

Two servers can tell the same id, because somebody copied a data folder. The directory's `epoch` tells them apart, as it is random and new at each start:

- Two connections that are connected at the same time and tell the same `serverId` and the same `epoch` reach one server. They share its id, and still do while one of them is off.
- With the same `serverId` and another `epoch`, they reach two servers. The connection that had the id first keeps it. The other is treated as a server that has none, until its server tells another id or is seen to be the same one.
- A connection that tells an id which another connection holds, while that one is off, is treated the same way, because nothing shows yet that it is the same server.
- Sessions, projects and drafts are kept by connection and never by `serverId`, so those of two servers do not mix whatever they tell.

### Epoch, sequence numbers and cursors

- The directory has an **epoch**: a random string of 1 to 100 characters, with at least 128 bits of randomness, made fresh each time the server starts. A client compares epochs only for equality.
- The directory has a **sequence number**, `seq`, an integer from 0 to 2^53 - 1. It starts at 0 with each epoch. Every change to an entity adds 1 and stamps the entity with the new value.
- A **cursor** is a pair of an epoch and a `seq`. It says "I hold the directory as it was at this `seq` of this epoch". A cursor travels in `params`, results and `data`, never in the envelope.
- The server keeps the directory in memory. After a restart it has a new epoch, so every client that subscribes again gets a reset.

### Subscribing

`directory.subscribe` takes an optional `cursor` and replies with the directory's current `epoch` and `seq`, `reset`, and `entities`:

- **Reset.** With no cursor, with a cursor from another epoch, with a cursor whose `seq` is above the current `seq`, or with a cursor that cannot be caught up, below, `reset` is `true` and `entities` holds every entity except archived sessions. The client replaces everything it holds for the directory with it. A cursor ahead of the server can only come from another epoch or a client fault, so it is never trusted.
- **Catch-up.** Otherwise `reset` is `false`, and `entities` holds every entity whose `seq` is above the cursor's, in its latest state. Applying them brings the client to the result's `seq`. A cursor equal to the current `seq` gets an empty array.
- **Archived sessions.** A catch-up holds archived sessions changed after the cursor, like any entity. A catch-up that would hold more than 2,000 sessions is a reset instead. The server holds in memory only the sessions that are not archived and, of the archived ones, the 2,000 changed most recently in the epoch; a cursor from before a change it has let go of gets a reset. See [Archiving](#archiving).
- After the reply, the connection receives every later change as a `directory.changed` event, in `seq` order, with none missing and none repeated. The reply comes before any event for a change after its `seq`.
- A second `directory.subscribe` on the same connection replaces the first, with the same rules. A subscription ends when its connection ends. A `directory.subscribe` whose params are invalid gets `invalid_params` and changes nothing: an earlier subscription on the connection stays. One whose params were accepted and that then fails, with `too_large` or `internal`, leaves the connection with no subscription to the directory.
- **Size.** When the reply would not fit in one frame, the server replies with the error `too_large`.

### Changes

- `directory.changed` carries `epoch`, `previous`, `seq` and `entities`: the entities that changed, in their latest state.
- `seq` is above `previous`. Today every event carries one change, so `seq` is `previous` + 1, but a later server may put several changes in one event. A receiver relies only on `previous` and `seq`.
- A client that holds the event's epoch and `previous` applies the entities and then holds `seq`. A client that holds any other `seq`, or another epoch, has missed something: it subscribes again with its cursor.

### A client that does not read

The server sends events whether or not a client reads them. When a connection's unsent output passes 32 MiB, the server closes it at once, without a `bye`. The client reconnects with its cursor and catches up. The same rule holds for timeline events, and the server also bounds the output of all connections together: see [A client that does not read a timeline](#a-client-that-does-not-read-a-timeline).

### Growth of the directory

- A client ignores an entity of a kind it does not know: it keeps it out of what it holds and does not fail. This is how an older client meets a newer server's kinds. The package's schemas leave such entities out of every list they parse.
- A client leaves out an entity of a known kind whose `data` it cannot read, such as one with a value a newer server added, and does not fail. In a `directory.changed` it keeps the copy it holds; on a reset it holds none. The package's `entityListSchema` leaves such entities out, and the client connection reports how many it left out of a `directory.changed` or a `directory.subscribe` result through `onUnreadableEntities`.
- A client ignores fields of `data` it does not know, as for every message.
- A later version adds a kind by adding an entry to `entityKinds` in `src/directory.ts`, and a field to a kind's `data` by growth.
- A `project` is removed with a tombstone, see [Removing a project](#removing-a-project). The server keeps no tombstone: a cursor from before a removal gets a reset.

## Session notifications

`notifications.subscribe` takes no params. The reply holds the directory's `epoch` and an array called `notifications`, oldest first. Each later `notifications.sent` event holds the same `epoch` and one `notification`. A second subscription on the same connection replaces the first. Closing the connection ends it.

The server makes a notification when an unread session changes as follows.

| Change                                                                              | `cause`     |
| ----------------------------------------------------------------------------------- | ----------- |
| The session becomes `needs-you`, or stays there with a different oldest request id. | `needs-you` |
| The session goes from `working` or `needs-you` to `done`.                           | `finished`  |
| The session goes from `working` or `needs-you` to `error`.                          | `failed`    |

A session with a non-null `parent` can make a `needs-you` notification under the usual rules. It never makes a `finished` or `failed` notification, even after a hold ends.

The sessions of a mission have [rules of their own](#notifications-of-a-mission).

The server skips first versions, stops and changes whose new version is already read. It also skips a `needs-you` without an open request. It skips changes if either version is archived or the previous version was snoozed past the server's current time. The previous version matters because a turn's end clears a snooze. A hold keeps the state at `working`. Its release can give another finish or failure even if the hold began after the turn ended.

A notification has five fields.

| Field     | Value                                                                                                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`      | A fresh UUID. Readers accept 1 to 64 ASCII letters, digits and hyphens.                                                                                                                                              |
| `session` | The session id, 1 to 200 characters.                                                                                                                                                                                 |
| `cause`   | Lowercase ASCII words joined by hyphens, 1 to 64 characters in all. Ignore a notification with an unknown cause.                                                                                                     |
| `request` | For `needs-you`, the oldest open request's `id` and `kind` as in the directory, each 1 to 64 characters. The kind can be new. The server sends `null` for other causes. Readers accept either form for those causes. |
| `at`      | When the server made the notification, in milliseconds since the epoch.                                                                                                                                              |

Apart from [one about guests](#notifications-about-guests), a notification never includes a title, project or machine name, path, message, command, question, label, reason or secret value. A secret request carries only its id and the kind `secret`. Use the directory and connection for names and the timeline for request details.

The server sends the event after the corresponding `directory.changed` on connections that follow both. The subscription starts with the reply, with no gap. `ClientConnection` can deliver the next event before the code awaiting the reply runs. Buffer events while the call is in flight and process them after the reply's list.

When you subscribe again on the same connection, an event already in flight from the earlier subscription can also appear in the new snapshot. Remove duplicates across the snapshot and buffered events using the pair of `epoch` and notification `id`.

The reply includes only notifications that still stand. Reading, snoozing or archiving the session ends one permanently. A `needs-you` also ends when its request is no longer the oldest open request. A new notification replaces the session's previous one. Starting another turn alone leaves the previous finish or failure in place. Follow the directory to dismiss notifications. There is no withdrawal event or acknowledgement.

The server keeps the latest 100 standing notifications in memory. The 101st displaces the oldest. On reconnect within the same `epoch`, compare the ids with those already handled to find missed notifications. A new `epoch` starts empty and includes only changes since the restart. One notification fits in 3 KiB of JSON, an event in 4 KiB and a reply in 300 KiB. The usual 32 MiB limit on unsent output applies.

### Automation notifications

Where the `automation-notifications` feature is in use, the server also makes a notification when an automation's run fails: when the automation's `lastRun` in the directory becomes `failed`. Such a notification has the cause `automation-failed`, a `schedule` field with the automation's id in place of `session`, and `request` null. The automation's next run ending, or its removal, ends the notification. Automations already in the directory when the server starts make none. On a connection without the feature the server leaves these notifications out of the reply and the events, so a notification there always has a `session`. Every notification has exactly one of `session`, `schedule` and `guest`.

### Notifications about guests

Where the `guest-notices` feature is in use, the server also makes a notification when a [guest link](#guests) was made, with the cause `guest-link`, and when guest links were switched on or opened to people outside of the computer, with the cause `guests-on`. It has a `guest` field with 1 to 40 letters, digits, hyphens and underscores in place of `session`, a `title` of at most 200 characters, maybe a `text` of at most 160, and `request` null. The words are for the person: they name the guest and the session. Nothing that happens later ends such a notification. It stands for a day. For a session that a computer lends, that computer makes the notification when it sends the first copy, with the id of the loan as `guest`, and the hub makes none. The hub passes it to the phones [in words of its own](#the-hub).

### Notifications about changes

Where the `change-notices` feature is in use, the server also makes a notification when something changed that the person may want to know of on their other devices. It has a `change` field with 1 to 64 letters, digits, hyphens and underscores in place of `session`, and `title`, `text` and `request` as a notification about guests has them. It stands for a day, and nothing ends it.

| `cause`         | When                                                                                                                 | `change`                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `device-let-in` | A person let a device in, with a code or without. Not for a device that was let in already.                          | `device-` and the device's public key in base64url, without padding |
| `hub-changed`   | The setting that names the hub got a new value here, also from another device. Not when that is more than a day old. | `hub`                                                               |
| `mcp-shared`    | An MCP server of the hub may be used by more computers than before. Only the hub makes it.                           | `mcp-` and the id of the server                                     |

Computers that tell of the same change give the same `change`, so a client shows one line for all of them. For `hub-changed` the `id` and `at` are the same on each computer too: they come from the stamp of the setting.

A notification about guests or a change may have `by`: 12 hexadecimal digits that name the app in which the person did it. An app chooses them once for itself, and the stamps of its [settings](#settings-that-follow-the-person) begin with them. The app that `by` names shows nothing, because the person just did it there. A device also shows nothing about itself being let in. `phones.answer`, `phones.letIn`, `guests.switch`, `guests.outside`, `hub.mcpAdd` and `hub.mcpShare` take `by` from the app. It is what the app says of itself, and it decides nothing else.

## Paths a client sends

`folders.list` and `projects.add` take a `path`, a string with these rules:

- 1 to 4,096 characters, with no NUL character.
- An absolute path starts with `/` or a Windows drive root such as `C:\` or `d:/`. A drive letter alone or a drive-relative path such as `C:code` fails with `invalid_params`. Windows network paths such as `\\server\share` and `\\?\UNC\server\share` also fail with `invalid_params`.
- The server accepts absolute paths for its own system. A Windows host expects a drive path. Other hosts expect a POSIX path starting with `/`. A long drive path starts with `\\?\` followed by the drive root and cannot contain `.` or `..` components.
- A client can also send `~` or a path starting with `~/` or `~\`. The server replaces that leading `~` with its own home folder.
- The server resolves the path to its real path, following symbolic links and removing `.`, `..` and repeated slashes, before it does anything else with it.
- A path whose real path is not valid UTF-8 cannot be listed or added, because it cannot travel in a message. It fails with `not_allowed`.

Every path the server returns is a real path.

## Folders

`folders.list` lists the folders inside one folder of the server's machine, for the app's folder browser. A client lists the machine's folders only through it, so that the same browser works on any machine. With no `path`, it lists the server's home folder.

The result holds:

- `path`: the real path of the folder listed.
- `parent`: the real path of its parent folder, or `null` for `/`.
- `home`: the server's home folder, as a real path.
- `project`: the id of the project whose path is this folder, when there is one.
- `entries`: the folders inside it. Each has `name`, its name in the folder; `git`, `true` when it holds an entry named `.git`; `link`, `true` when it is a symbolic link to a folder; `readable`, `false` when the user cannot list it, so that it cannot be opened or added; and `project`, the id of the project whose path is its real path, when there is one.
- `truncated`: `true` when some folders were left out because of the limits below.

**The path of an entry** is the result's `path`, a `/`, and the entry's `name`, with no doubled `/` after the root: `/home/ada` and `code` give `/home/ada/code`, and `/` and `home` give `/home`.

| An entry that is                                                        | Listed?                                                              |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A folder                                                                | Yes.                                                                 |
| A symbolic link whose target is a folder                                | Yes, with `link` set. Opening it lists the target, by its real path. |
| A file, a socket, a device or a pipe                                    | No.                                                                  |
| A symbolic link to a file, a broken link, or a link that loops          | No.                                                                  |
| A folder whose name starts with `.`                                     | Only when `hidden` is `true`.                                        |
| A folder the user cannot list                                           | Yes, with `readable` set to `false`.                                 |
| An entry whose name is not valid UTF-8                                  | No.                                                                  |
| An entry that disappears or cannot be examined while the folder is read | No. It is skipped, and the listing goes on.                          |

- Entries are sorted by name ignoring case, with ties in byte order.
- The server reads at most 20,000 entries of one folder, of every type, and returns at most 2,000 folders, the first in sort order among those it read. `truncated` is `true` when it stopped reading at 20,000 entries, or when it left folders out beyond 2,000. A user who needs a folder that was left out types its path.
- The server runs at most 8 listings at a time, over all connections, and the checks of `projects.add` count towards them. The rest wait their turn, in the order they arrived. This bounds the memory and the open folders that listings use, however many a client sends.
- A listing that is not finished 10 seconds after its request arrived gets `timed_out`. The 10 seconds count from when the request arrived, so a listing that waits too long gets `timed_out` without starting. Once a listing has got `timed_out`, the server starts no further file system call for it, and closes the folder it had open.
- A listing never blocks the server: other requests and connections are served while it runs.
- The listing is not limited to the home folder: the socket accepts only the user's own processes and the server runs as the user, so it shows nothing the user could not list already.
- A listing refuses with `not_found`, `not_a_folder`, `permission_denied`, `not_allowed` or `timed_out`.

## Projects

A project is a folder on the server's machine, stored by its real path. The server owns the projects, and a client sees them only through the directory, as entities of the kind `project`. Adding an existing folder changes nothing inside it.

`projects.add` adds a folder. Its checks run in this order, each on the folder's real path, which is also the path stored. The first that fails decides the error:

| Check                                                                                                                                           | Error               |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| The path follows the rules above.                                                                                                               | `invalid_params`    |
| The folder exists.                                                                                                                              | `not_found`         |
| It is a folder.                                                                                                                                 | `not_a_folder`      |
| The user can list it and enter it.                                                                                                              | `permission_denied` |
| Its real path is valid UTF-8 and holds no control character (U+0000 to U+001F, or U+007F), and it is not the server's data folder or inside it. | `not_allowed`       |
| No project has the same real path.                                                                                                              | `already_added`     |
| There are fewer than 1,000 projects.                                                                                                            | `too_many_projects` |

- The new project's **name** is the last part of its real path, with control characters replaced by spaces, trimmed, and cut to 100 characters. The root folder's name is `/`. When nothing is left, the name is `Project`.
- A folder inside another project, or one that holds another project, can be added. Each is a project of its own.
- When two requests add the same folder at the same moment, one succeeds and the other gets `already_added`.
- The checks have the same limit as a listing: when they are not finished 10 seconds after the request arrived, the request gets `timed_out` and nothing is added. They count towards the 8 listings that run at a time.
- A folder whose real path holds a control character is still listed and can be opened. It cannot be a project, because a control character takes six bytes in JSON: with 1,000 projects on long paths made of them, the directory's snapshot would not fit in one frame, and no client could subscribe.

With `project-relocation`, ask `projects.missing` before offering to replace a folder. `projects.relocate` refuses a folder that is still there and a replacement that is already added. If it returns a warning, nothing changed. Only after the person agrees, send the same request with the returned `confirm`. The server checks the choice again and keeps the project's id.

`projects.setArchived` requires `folder-archive`. Setting `archived` to true hides a folder from interactive new sessions. The live `project` carries `archived: true` until restored, when the field is absent again. The server keeps its sessions and scheduled work. Repeating the same request succeeds. Unknown and removed IDs fail with `not_found`. A private workspace without a folder fails with `not_allowed`.

`projects.rename` changes a project's name. The name is trimmed, and must then be 1 to 100 characters with no control character, or the request fails with `invalid_params`. An unknown id fails with `not_found`. A name equal to the current one changes nothing: there is no new `seq`, and the reply is the same as for a change.

Adding a project, and renaming one to a different name, are each one change to the directory. The change is made before the reply is sent, so a subscriber on the same connection receives `directory.changed` before the reply.

### Removing a project

`projects.removal` takes `{ id }` and returns what `projects.remove` would stop and delete now: `sessions`, archived ones included; `running`, the agents with a turn or a start in progress; `terminals`, the open terminals of the project and its sessions; `automations`, those that target it; `variables`, its saved variables; `worktrees`, the session worktrees it would remove; and `kept`, the worktrees it would keep. Each count is an integer from 0 to 2^53 - 1. `kept` has `count` and `listed`, at most 50 of them, each with `folder` and `branch`. A worktree is kept when it has uncommitted or unpushed work, or when it cannot be checked.

`projects.remove` takes `{ id }` and returns `{ kept }`, in the same form. In order, it:

1. stops every agent of the project, cancels its open requests and queued messages, and closes its terminals; while it runs, `sessions.start` in the project fails with `session_busy`;
2. removes the automations that target it;
3. removes each clean worktree and keeps the others on disk;
4. deletes its sessions and everything they own, its saved variables and their secrets;
5. marks the project removed, and sends its tombstone.

The project's folder on disk and the agents' own conversation files are not changed. Usage stays in `usage.report`, where a removed project's row has `removed` set to `true`. Adding the same folder again makes a new project with a new id. A retry converges: removing a project already removed returns an empty `kept`. Two removals of the same project at once share one run.

### A project's icon

`projects.icon` takes `{ project, types?, version? }` and returns `{ icon }`. A server that has it announces `project-icons`. With an older server, a client draws its own mark instead.

- `icon` is null when the project's files hold none the client can draw, or when its folder cannot be read. An unknown project gives `not_found`.
- `types` lists the image types the client can draw, out of `image/svg+xml`, `image/png`, `image/webp`, `image/jpeg` and `image/x-icon`. Without `types` the server can give any of them. Automatic selection gives the best icon of those types. A [chosen picture](#choices-of-a-project) must match its saved path.
- `icon.version` is equal for equal bytes. `icon.data` is the image in base64, at most 512 KiB once decoded. It is absent when the request's `version` is already the icon's, and the client keeps the bytes it has.
- The server does not watch the project and sends no event. Each request looks again, so a client asks now and then, for example on connecting and when its window gets the focus.
- A client shows an icon only as an image. It never puts an SVG into a page as markup, because the project's files are not trusted.

The server looks in the project's folder first, then in folders with names such as `web`, `site`, `client` and `app`, then in up to 12 folders each of `apps` and `packages`. In each it takes what an index page or a web manifest names, and files named as an app icon, a favicon or a logo in the usual folders, such as `public`, `static`, `app`, `assets` and `src`. An image more than twice as long as it is wide, or the reverse, is left out. One that is not square comes after every square one. Within a folder, a square of at least 64 pixels or an SVG comes before a smaller one, then an app icon before a favicon before a logo. The server never looks in dependencies or build output, follows no link out of the project, and tells an image by its bytes, not by its name.

### Choices of a project

A server that has this announces `project-choices`. With an older server, a client does not offer them.

`projects.setChoices` takes `{ project, startAgent?, startMode?, agentOverride?, icon?, folderMark?, commands?, gitText?, titleInstructions? }`, with at least one choice alongside `project`, and replies with an empty object. Send `null` to clear `startAgent`, `startMode`, `icon` or `folderMark`. An omitted choice keeps its value. The project's `data` in the directory carries each choice that was made.

With `folder-agents`, the optional project field `agentOverrides` maps at most 64 agent IDs
(`agentIdSchema`) to booleans. A missing entry follows the computer’s `agentPreferences[id].off`.
Send `agentOverride: { agent, enabled }` to change just one entry. Use `true` to enable the agent,
`false` to disable it and `null` to remove the entry. Concurrent writes to different agents
survive. These choices belong to this server’s project ID and never enter `projectAgents`.

Clients hide these controls and omit the field on older servers. The server applies its saved
choices to every client, including older ones. It checks the destination project for starts,
worktrees, switches and new messages, including delegated and scheduled work. When an entry
is missing, the computer’s off setting prevents starts and switches but leaves existing
sessions able to send and receive messages. An explicit `false` also blocks new messages
with `agent_unavailable`. Current turns can finish and the server holds blocked queue entries,
including denial instructions and subagent reports, for manual delivery. Enabling an
agent leaves removal, installation, sign-in and permissions unchanged.

- With `folder-commands`, `commands` holds up to 20 pairs of `name` and `line` on this computer. Names are distinct and at most 32 characters. Each line holds one command of up to 1,024 characters. An empty list clears them.
  - `expectedCommands` is the list that the person changed. When the saved one has another order, name or line, the server answers `conflict` and changes nothing.
  - With `command-pages`, each command can have a `page`: the address of its web page on the session's computer, for example `http://localhost:5173/admin`. It is `http` or `https` on `localhost`, `127.0.0.1` or `[::1]`, in at most 2,048 printable ASCII characters without a space or a backslash. `readCommandPage` makes it from what a person types. In the directory it is absent when there is none, and a client that cannot read it leaves out only this field.
  - A client that knows `page` sends it for each command in both lists, with `null` for none. One that leaves it out does not know it: the command then keeps the page of the saved command with its name, or else that of the saved command with its line, unless that one's name is still in the list. In `expectedCommands` the server compares `page` only where it is present.
- `startAgent` is the agent and model of the project's new sessions, in the form of the setting [`newSessionAgent`](#settings). It counts before that setting, on every computer of the person. A client starts with the setting of the computer where that agent or model is not available, and leaves the choice as it is.
- `startMode` is the [permission mode](#permission-modes) of its new sessions on this computer. `sessions.start` without a `mode` takes it before `defaultPermissionMode`. It stays with its computer.
- With `session-title-instructions`, `titleInstructions` replaces the [computer’s instructions](#settings) for naming sessions in this project. The same text limits apply. An empty or whitespace-only string restores inheritance. A project without an override can omit the field in the directory.
- With `git-text-rules`, `gitText` is `{ style, rules }` for the commits and pull requests of the project, on every computer of the person. `style` is `inherit` or a value of [`gitTextStyle`](#settings), and `rules` is as `gitTextRules`. With `inherit`, as without a `gitText`, the settings of the computer count. Otherwise both come from the project. `rules` stays with every style, so a client sends what is there when it changes only the style.
- `icon` is the path of a picture offered by `projects.icons`, with `/` between the names, at most 1,024 bytes. Send the path even for the first picture. If it goes missing, fails validation or is of a type the client cannot draw, `projects.icon` gives null and the choice stays. A client shows the folder's grey first letter when there is no picture or it cannot display the picture. An empty string explicitly chooses the letter.
- With `folder-custom-icons`, send `icon: ""` and `folderMark` together. Older clients see the letter. Offer marks only when every connected computer receiving the choice supports them. The [folder palette](src/folder-marks.ts) gives the names and the light and dark colours in index order. A `color` is an integer from 0 through 17.
  - `{ kind: "symbol", name, color }` uses an `icon` name from `missionIcons`.
  - `{ kind: "emoji", value }` holds a single emoji of up to 64 UTF-8 bytes, including flags, skin tones and joined sequences.
  - `{ kind: "initials", value, color }` holds one or two Unicode letters or decimal digits.
- Sending `icon` without a mark clears the previous mark, including on writes by older clients. Send `{ icon: null, folderMark: null }` for automatic selection. An unset mark is absent from the directory. A client that cannot read or draw a mark shows the letter.
- A server with `project-choices` but without `folder-custom-icons` may return a different picture for a missing file. For an explicit path, clients check its `projects.icons` list and use only the entry with that path.

`projects.icons` takes `{ project, types? }`, as `projects.icon` does, and returns `{ icons }`: at most 12 pictures from the places where the server looks for an icon, the best first and each once. Each has its `path`, `version`, `type` and `data`. Together they have at most 512 KiB, and a picture that no longer fits is left out. Only these pictures can be the icon.

### Git folders

`folders.repositories` takes `{ place }`, which may be left out, and returns `{ home, folders, complete, windows }`: Git repositories in the home folder of the server's user, for a person to pick as a first project. A server that has it announces `git-folders`. It only looks. A folder becomes a project only through `projects.add`.

- Each entry of `folders` has `path`, its real path, and `used`: when Git last wrote the index, `HEAD` or its log there, in milliseconds since the epoch, or null. The ones used last come first, at most 100.
- The server looks in the folders directly in the home folder, and up to three levels deeper in those with a usual name for code, such as `code`, `projects`, `src`, `work`, `Documents` and `Desktop`. Upper and lower case are the same there. On macOS it leaves out `Documents`, `Desktop` and the other folders that the system guards with a question.
- It never enters a hidden folder, a folder of dependencies or build output, or a repository, and follows no link. It leaves out projects and what is in them, linked worktrees, submodules, the server's data folder and the worktree folder.
- It stops after one second. `complete` is false when it stopped before it had looked everywhere, or left out some that it found.
- `windows` is true when the server runs in Linux on Windows (WSL), and absent otherwise. Only then may a client also ask with `place: "windows"`. The server then looks in the home folder of each person in `C:\Users`, in the same way and with the same usual names, and also in a OneDrive folder there. It takes up to four seconds, so a client asks for it apart, after it has the first answer.

### What a restart would interrupt

`server.activity` takes `{}` and returns `{ busy, midStep }`. `busy` is true while a program runs in front in a terminal, or a job in one, and while an install, a download, a clone, a sign-in, a dictation, a reading aloud, an automation or a change of a worktree or branch is going on. The desktop app asks before it updates the server of its own computer by itself. It does not cover the sessions, which the directory already tells. A server that announces `sessions-go-on` lets every session go on after a restart, so its update does not wait for them. `midStep` is true while an agent is in the middle of a step, such as a command. Such an update waits up to a minute for a moment without one. It is absent from an older server. An older server answers `unknown_method`, and is then not updated by itself.

### Making a new folder

With `no-folder`, `sessions.start` takes `"no-folder"` as the project for a fresh empty folder under the server's data folder. Its project has `withoutFolder: true` and the name "Without a folder". Give `projects.create` its `session` as well as the name and optional parent to move it there, keeping the project id. The destination must be absent or empty.

`projects.create` takes `{ name, parent? }`, makes the folder and adds it as a project. It returns `{ project }`. A server that has it announces `new-folder`. With an older server, a client does not offer it.

- Without `parent`, the folder goes into the [folder for new projects](#where-projects-come-from), which the server makes when it is missing. A `parent` must exist and be writable.
- The name follows the rules for the folder of a [clone](#cloning-a-project). An existing entry of any kind gives `already_exists` and stays as it is. So does a name that a project has there, also when its folder is gone.
- The project is `trusted` from the start, because its folder is new and empty. Only a folder made inside a project that is not trusted gets the default trust, like one that existed before.
- The checks of `projects.add` hold too. When one refuses the new folder, the server removes the folder again.
- The server then writes a `README.md` with the name of the folder as its heading and runs `git init`, for at most 5 seconds. When Git is missing or fails, the project stays without Git and the request still succeeds.

A server that announces `first-commit` also makes the first commit, for every client, before it adds the project. The commit holds only `README.md` and has the message `First commit`. The person's settings count, also signing and hooks. Git has 10 seconds for it.

When there is no commit, the request still succeeds and the result has `noCommit`, `{ reason, message? }`:

| `reason`   | Meaning                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `identity` | Git has no name or no email address for commits there. The server never lets Git make one up. The README stays untracked. |
| `no-git`   | Git is missing, too old, or could not start in the folder.                                                                |
| `failed`   | Anything else, such as a hook, signing or the time limit. `message` has Git's own reason, at most 500 characters.         |

A client treats a reason that it does not know as `failed`.

`projects.freeName` takes `{ name, parent? }`, with the rules of `projects.create` for both, and returns `{ name }`: the first of `name`, `name-2` to `name-99` that nothing has there. A file, a link that leads nowhere and the missing folder of a project count too. Where a number would make the name longer than 255 bytes, characters are cut from the end of the name first. It makes nothing: when the folder for new projects is missing, the name is free. It fails with `already_exists` when all are taken. `projects.create` never chooses another name, so a client sends the name that it shows. With a server that does not announce `first-commit`, a client does not call it.

### Repositories on GitHub

A server that has these methods announces `github-repositories`. With an older server, a client offers only a field for an address.

`forge.repositories` takes `{ forge: "github", query?, cursor?, refresh? }` and returns `{ repositories, next, complete }`: what the GitHub account of the server's computer owns or works on, also in organisations, last pushed to first.

- Each repository has `owner`, `name`, `private` and `description`, which is empty when it has none. An answer holds at most 100.
- `next` is the `cursor` of the next page, or null.
- With `query` it gives the repositories whose owner, name or description hold every word, those that match by name first. The server looks through at most the 2,000 last pushed to. `complete` is false when it left some out. A search has no next page.
- The server keeps what GitHub answered for a minute. `refresh: true` reads it again.
- It fails with `forge_signed_out` or `forge_unavailable` when there is no account, and otherwise with the usual [forge](#forge) codes.

`projects.repositories` takes `{}` and returns `{ projects }`, each with `project`, `owner` and `name`: the projects whose folder is a clone of a repository on GitHub, by the remote `origin` or the only remote. It asks GitHub nothing.

`repositoryAddress` in this package reads what a person types: `owner/name`, an address on github.com of a repository or of anything in it, or any address that Git clones. `withoutCloneCommand` first takes the repository out of a pasted `git clone` or `gh repo clone` command, and `cloneCommandExamples` holds the cases that every app must read alike.

### Cloning a project

`projects.clone` takes `{ url, parent?, name? }` and returns `{ clone }`, a UUID, as soon as the server reserves the destination. The clone runs on that machine even if the client disconnects.

- Use `https://host[:port]/path`, `ssh://[user@]host[:port]/path` or `[user@]host:path`. The URL holds 1 to 2,048 characters. Local paths, helpers, HTTPS credentials, spaces, controls, backslashes and leading dashes give `invalid_url`. A host has 1 to 253 letters, digits, dots or dashes, or is a bracketed IPv6 address. A single letter cannot be a short SSH host. An SSH user has 1 to 64 letters, digits, dots, underscores or dashes. Neither starts with a dash. Ports run from 1 to 65,535.
- Without `parent`, the clone goes into the [folder for new projects](#where-projects-come-from), which the server makes when it is missing. Without `name`, it is named after the repository, or `name-2`, `name-3` and so on when that is taken. A client leaves them out only where the server announced `github-repositories`. An older server needs both.
- The parent follows the folder path rules and must also be writable. The new folder name takes 1 to 255 UTF-8 bytes, with no slash, control character or leading dash. It cannot be `.` or `..`. An existing or reserved entry gives `already_exists`. Two clones can run at once. A third gives `too_many_clones`.
- Git runs without prompts, hooks or submodules. A clone stops after 60 minutes (`timed_out`) or below 1 GiB free (`no_space`). An unreachable host gives `network_failed`. Git and project errors use their usual codes. After checkout the server moves the complete repository into place and adds it with the current default trust. If adding fails, the repository stays there.
- For an HTTPS address on github.com the server first lets Git use the GitHub sign-in of the computer. When `gh` there is set to SSH, it tries SSH before that. When both are refused, it clones as Git is set up. The sign-in counts for this one command: no Git setting changes, and no token is in an answer, a log, an address or a file. An address typed as SSH is used as it is.
- When GitHub shows no such repository, the code is `authentication_failed` without a sign-in and `not_found` with one, because GitHub does not say whether a private repository exists.

`clones.subscribe` takes `{}` and returns `{ clones }`. Each `clones.changed` event replaces that snapshot. Running clones come first, followed by up to eight finished clones, newest first in each group. A restart clears the list. `clones.cancel` takes `{ clone }` and returns `{}`. Any client can cancel until the final move begins. Later, repeated and unknown requests do nothing.

Each entry gives `id`, `url`, the real `parent`, `name` and the following fields.

- `state` is `running`, `done`, `failed` or `cancelled`. Times `startedAt` and `endedAt` are milliseconds since the epoch. Only running clones have a null end time. Only a completed add sets `project` to the project id. Only failure sets `code` and `message` (up to 500 characters). Other values are null.
- `phase` starts at `connecting` and can change to `counting`, `compressing`, `receiving`, `resolving` or `checking-out`. Git may omit progress. `percent` (0 to 100) and `received` (bytes) are null when unknown. Progress updates arrive at most four times a second per clone. State changes arrive immediately.

With `clone-details` on both sides, the snapshot and events also include two optional fields.
`bytesPerSecond` is a non-negative safe integer in bytes per second from Git's receiving
progress, or null when unavailable or outside that phase. `gitDetails` is the available Git
diagnosis on failure, or null. It preserves line breaks, omits progress and unsafe control
characters, and hides credentials, remotes and paths before the 16,384-character limit is
applied. Neither field is sent to older clients.

A client can hold a first message while cloning. It waits for a current snapshot of that
computer showing the same clone id as `done` and for its `project` in the current directory,
in either order. It asks the usual trust question before starting in that checkout. The
client keeps the message locally. A missing clone after reconnect gives no destination.

### Where projects come from

A server that has this announces `project-places`. With an older server, a client offers what [Git folders](#git-folders) and [Repositories on GitHub](#repositories-on-github) give.

The **folder for new projects** is the setting `projectsFolder` of each computer, and `~/projects` while it is `null`. New folders and clones without a `parent` go there.

`projects.places` takes `{}` and returns `{ home, before, usual, inUsual, complete }`, and changes nothing:

- `before` holds the folders where an agent worked before, the ones used last first: those that other programs of the agents noted in the last 91 days, and removed projects. `used` is the time of that.
- `usual` is the folder for new projects as it is set. `inUsual` holds the folders in it that are not in `before`, by name. The server looks one level deep and follows no link.
- Neither holds a project, a hidden folder, a linked worktree, a folder of somebody else, or one that `projects.add` refuses by its place. A folder inside a project counts only when it is a repository of its own. Each list has at most 200.
- `complete` is false while the server still reads what the agents noted. A client asks again in a moment.

`forge.repository` takes `{ forge: "github", owner, name }` and returns `{ repository }`, as an entry of `forge.repositories`. It reads any repository that the GitHub account of the server's computer may see, also public ones of others. One that does not exist or that the account may not see gives `not_found`. A client can still offer to clone what was typed.

`projects.toTrust` takes `{ project }` and returns `{ holds }`: whether the project's folder holds something to trust, see [Project trust](#project-trust).

### One project on several computers

A server that has this announces `shared-projects`. A client then shows the same project of several computers as one.

A project of the directory has up to three more fields:

- `sharedKey` is equal for the same project on every computer. With a Git remote it is the host and path of `origin`, or of the only remote, so that HTTPS and SSH give the same key: `github.com/acme/atlas`. A port and `.git` are left out, and only github.com ignores upper and lower case. Two forks have two keys. Without a remote that other computers can reach it is `folder:` and the name of the folder. It is absent when the project is with no other: for a second clone of one repository on a computer, and for two folders of one name.
- `address` is the `https` or `ssh` address of the remote, put together anew by the server. It never holds a password or a token. An SSH user stays, because some hosts need it.
- `apart: true` says that the person keeps the projects with this key apart. `projects.setApart` sets it for a key that begins with `folder:`, for all computers. Any other project gives `not_allowed`.

The server reads the remotes when the first app connects, again when one connects after a minute, and for each project that is added. The first `directory.subscribe` waits for that at most a second.

`projects.bring` takes `{ address }` or `{ folder }` and gives the computer that project:

1. A project that is there already is the answer.
2. Else a folder with it becomes a project, with the default trust. The server looks into the [folder for new projects](#where-projects-come-from) and the folders where agents worked before, one level deep, and follows no link out of them.
3. Else it clones the address into the folder for new projects, over HTTPS or SSH, whichever works on this computer, and answers with the `clone`. Asked again while that runs, it gives the same clone. A `folder` that is not there gives `not_found`.

Only `https` and `ssh` addresses are taken. The server takes the address apart and clones the one it puts together itself. Everything else gives `invalid_url`. A port counts for the clone but not for the key.

The name of a project, its icon, the agent and model of its new sessions, whether they start in a worktree, the instructions for their titles and how its commits and pull requests are written are the same on every computer. The server keeps them among the [saved settings](#keeping-settings-the-same), as `projectNames`, `projectIcons`, `projectAgents`, `projectWorktrees`, `projectTitleText` and `projectGitText`, for example `server.projectNames/<sharedKey>`, and clients carry them from server to server. `projects.rename`, `projects.setChoices` and `projects.setWorktreeSettings` change them. Each `projectIcons` entry keeps the chosen path, empty string or [folder mark](#choices-of-a-project) as one value. When a person clears the icon, agent, title instructions or Git writing rules, the server stores `false` in the corresponding list. A server that meets a project for the first time takes the shared value. When there is none, it offers its own, if a person chose it, with a stamp of no date and the time the project was last used. So a dated change always wins, and otherwise the computer that was used last. Trust, permissions and variables are never among them.

A client removes the shared settings of a key that no computer of the person has any more, once they are unchanged for 30 days, and only while every computer it knows is connected. Servers and clients forget such a removal after 180 days.

## Agents

`agents.list` takes no params, an empty object. It gives `agents`: one entry per agent the server offers, in the server's order, at most 64. Each entry has these fields:

| Field             | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | The agent's id, as `sessions.start` takes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `name`            | Its display name, for people: the person's own in `agentDetails`, or else the usual one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `usualName`       | The name without the person's choice, only with an own `name`. Texts about the program itself, such as `message`, use this one. Absent from an older server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `state`           | `ready`, `missing`, `outdated`, `signed-out` or `unknown`, below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `signInUnknown`   | `true` only with `ready`, when the server could not learn whether anyone is signed in. The agent can start a session. A client shows it as installed and offers the sign-in. Absent otherwise, and from an older server.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `version`         | The agent's version as the check read it, or `null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `message`         | For any `state` but `ready`, a text for people that says what is wrong and what the user can do. Otherwise `null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `permissionModes` | The modes the agent offers now, in ladder order, each with `mode` and `enforcedBy`, see [Permission modes](#permission-modes). Absent from an older server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `capabilities`    | What the agent can do beyond what every agent does: an object of booleans: `steer`, whether it can take a message during a turn; `models`, whether it offers a choice of model, see [Models](#models); `compact`, whether it can compact on request, see [Compaction](#compaction); `contextUsage`, whether it reports how full its context is, see [The context figure](#the-context-figure); `images`, whether it takes image attachments; `files`, whether it takes file attachments; and `audio`, whether it takes recordings with every model, see [Recordings](#recordings). A key absent from an entry is `false`. The whole object is absent from an older server. |
| `setup`           | Optional install and sign-in details, see [Agent setup](#agent-setup).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `canWriteTitles`  | Whether the adapter can write titles, even if the agent is not installed or ready. Absent from older servers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `tools`           | Whether the agent is given Whaleshark's tools, see [Agent tools](#agent-tools). Absent from an older server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

| `state`      | When                                                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| `ready`      | The agent can start a session.                                                                                        |
| `missing`    | The agent's program is not installed.                                                                                 |
| `outdated`   | Its version is older than the oldest this server supports.                                                            |
| `signed-out` | The agent reports that no one is signed in, or has no model that it can use, or its last turn failed for that reason. |
| `unknown`    | The check failed or did not finish in time.                                                                           |

`name`, `version` and `message` are each at most 1,024 characters, counted as Unicode code points; a longer text fails the schema. A later version adds a state by growth. A client that meets a `state` it does not know treats the agent as not ready and shows its `message`, and `agentStateSchema` reads such a state as `unknown`.

What a sign-in through `agents.setupStart` or a turn showed counts until the server restarts or the agent's setup or variables change: where the check cannot tell, a sign-in or a turn that worked removes `signInUnknown`, and a turn that failed for want of a sign-in gives `signed-out`. Where the agent's program itself says that it is signed in, such a failed turn only adds `signInUnknown`, so the agent stays usable.

`sessions.start` fails with `agent_unavailable` for an agent that is not `ready`, and creates no session.

A later version adds a key to `capabilities` by growth. A client ignores a key it does not know, and treats every capability of an agent with no `capabilities` as absent. A missing capability is never faked: a client offers steering only for an agent whose `steer` is `true`, a choice of model only for one whose `models` is `true`, a Compact action only for one whose `compact` is `true`, a context meter only for one whose `contextUsage` is `true`, the attachment of an image or a file only for an agent whose `images` or `files` is `true`, and a recording only for an agent whose `audio` is `true` or whose chosen model's `audio` is `true`.

`capabilities` also has `commands`, whether the agent reports the slash commands it takes, see [Slash commands](#slash-commands). A client offers a list of commands only for an agent whose `commands` is `true`.

### Agent setup

An agent without `setup` offers neither action. In `setup`, `install` and `signIn` are each an object or `null`. Both have `command` (up to 500 characters) and `docs` (an HTTPS address of up to 300). A null install command offers the documentation alone. `preparation` in `install`, up to 300 characters for people, says what the server does before it runs the command, and is absent when there is nothing and from older servers. Sign-in may have null documentation. Its `provider` boolean says whether the person must supply the name shown as `<provider>`. `unattended: true` in `install` means that an install never asks anything: a client starts it with one press and shows no input. Without it, as from an older server, the installer may ask, and a client offers input.

Only a connected app can call `agents.setupStart`. Use action `install` for a missing, outdated or unknown agent, or `signIn` for an agent that is neither missing nor outdated. Supply `provider` only when required, as 1 to 64 ASCII letters, digits, dots, underscores or hyphens starting with a letter or digit. Up to four runs share the machine, one per agent and one install in total. Another install is accepted and waits for the one before it. It takes none of the four places until it starts. A second start of an install that runs or waits gives the same run. An agent that is there is updated with its own updater, once no turn of that agent is running.

The start reply and each `agents.setupChanged` event hold a `run` with UUID `id`, `agent`, `action`, `state`, `started` and `ended` in milliseconds, `exitCode` and `check`. The last three are null while running. An install that waits is `running` with `waiting: true`, and an event without it follows when it starts. Everyone sees the start and end. After `running` comes `succeeded`, `failed`, `stopped` or `timed-out`. A sign-in may take 15 minutes. An install may take 30, and ends sooner after 3 minutes without output or progress. A signal or spawn failure can leave the exit code null. An install succeeds when the server then finds the agent and its version, whatever the exit code. One that failed or timed out has `reason`, up to 400 characters for people: what went wrong and what to do. Use the fresh agent state in `check` and refresh `agents.list` for details. Readiness alone cannot confirm sign-in to a particular provider.

After an install, an update or a sign-in that succeeded, and after a changed provider, the server closes the open processes of the agent, each once no turn of it runs. The next message of a session opens the agent again with the new program and sign-in, and resumes the conversation.

`agents.setupOutput` carries the UUID in `run` and plain `text` up to 64 KiB. Append the text to the run’s output. When `replace: true` is present, first discard the unfinished line, everything after the last newline. Keep the last 256 KiB, starting on a UTF-8 boundary. Sign-in output, including the latest complete HTTPS `link` of up to 2,048 characters when found, goes only to the starting connection. Closing it stops sign-in. Everyone sees install output. An install continues after disconnect. Reconnect with `agents.setupRuns` for up to eight summaries from the last ten minutes and all active runs. Installs that wait are in `waiting`, in their order, which is absent when there are none. Only a running install includes `text`, its last 256 KiB. One that failed or timed out has `log`, its last 32 KiB. Nothing survives a server restart.

Everyone may stop an install, also one that waits. Stopping ends the installer and everything it started. An install has no terminal and reads nothing, so input to it is accepted and dropped. Only the starting connection can stop a sign-in or send it input, using its UUID. Send either a line of 1 to 4,096 characters without control characters or line breaks, or one key. The server appends a carriage return to a line. It writes `enter` as CR, `up` as ESC [ A and `down` as ESC [ B. Only one write may be pending. Stop allows five seconds to exit before killing.

### Models

`agents.models` takes `agent`, an agent's id, and gives `models`: the models the agent offers now, in the agent's order. It starts no conversation and spends no model usage.

- It runs the agent's check first, as `sessions.start` does, and fails with `agent_unavailable` when the agent is not `ready`.
- It fails with `unknown_agent` for an agent the server does not offer, `unsupported` for an agent that does not declare `models`, and `timed_out` when the list did not come within 30 seconds.
- The server keeps a list for 10 minutes per agent. `refresh` says how old a kept list may be: at most a minute for `recent`, and none is taken for `now`. A client sends `recent` when a person opens a model picker or the page of an agent, and `now` when they ask to check again. An older server ignores `refresh`.
- Requests for the same agent that no kept list answers and that arrive while a listing runs wait for it. A failed listing is not kept, and leaves the list from before it.
- The server drops the kept list when a setup run of the agent ends, before the `agents.setupChanged` that says so. It also drops it when a provider, a variable or a secret of the agent changes. `agents.modelsChanged` with `agent`, an agent's id, then goes to every connection, as it does when the models added by id change. A client reads the models it shows again after either event, and keeps the old list shown until the new one comes. An older server sends no `agents.modelsChanged`.

A model has these fields:

| Field                  | Meaning                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                   | What the agent is told to run: 1 to 100 characters, each from U+0021 to U+007E, except `"` and `\`. Unique within the list.                                                            |
| `name`                 | Its name for people: 1 to 200 characters.                                                                                                                                              |
| `description`          | 1 to 1,000 characters, or `null`.                                                                                                                                                      |
| `provider`             | The name for people of the API provider the agent runs it through, 1 to 200 characters. Optional, and absent when the agent reports none. Models of one provider need not be together. |
| `default`              | Whether the agent runs it when no model is chosen. At most one model of the list has `true`.                                                                                           |
| `thinkingLevels`       | 0 to 10 levels, from the least thinking to the most. Each has `id`, 1 to 32 characters from the same set as a model's id, unique within the model, and `name`, 1 to 100 characters.    |
| `defaultThinkingLevel` | The id of the level the model runs at when none is chosen, which is one of its `thinkingLevels`, or `null`.                                                                            |
| `audio`                | Whether the model hears recordings, as the agent reports it. Optional, and absent when the agent does not say.                                                                         |

A list holds at most 100 models, and the server keeps the first 100. The schema fails a list with more models, a repeated model id, or more than one `default`, and a model with more than 10 levels, a repeated level id, or a `defaultThinkingLevel` that is not one of its levels. A model that breaks a rule is dropped from the server's list and logged, and the rest of the list is kept. The largest result fits in one frame.

## Sessions

A session is a conversation with one agent, in one project's folder. The server owns it, runs its agent, and keeps its timeline. A client sees sessions only through the directory, as entities of the kind `session`, and reads a timeline with `timeline.fetch`. Closing a client stops nothing.

| `state`     | Meaning                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idle`      | Started, and no turn has run yet.                                                                                                                                |
| `working`   | A turn is running, and waits on no request.                                                                                                                      |
| `needs-you` | At least one request is open, see [Requests](#requests). A turn runs and waits on it, or no turn runs and something in the background or the server itself asks. |
| `done`      | The last turn ended normally.                                                                                                                                    |
| `stopped`   | The last turn was stopped by the user, or cut by a server stop or crash.                                                                                         |
| `error`     | The last turn failed, or the agent could not start or ended during the turn.                                                                                     |

A later version adds a state by growth. A client that meets a `state` it does not know treats the session as `idle`, and `sessionStateSchema` reads it as `idle`. A client that meets `needs-you` knows it. `needs-you` counts as a running turn wherever this document speaks of `working`: a send fails with `session_busy`, and a stop ends the turn. When no turn runs, a send starts one, and a stop cancels the server's question.

- A session’s `startedBy` is the id of the session whose agent started it. It is `null` for a session a person started. Read a missing field from an older server as `null`. A top-level session started by an agent belongs to the user, and the turns that the agent starts there report to it (see [Sessions that an agent starts](#sessions-that-an-agent-starts)). A subagent has a `parent` equal to its `startedBy`. Treat an absent or null `parent` as top-level. A subagent inherits its parent’s working folder unless it owns a worktree. Its permission mode cannot exceed its parent’s current mode. Its turn result goes to the parent. It never continues automatically after a usage limit.
- Three integer settings limit subagents. `subagentDepth` counts all launcher links (1 to 8, default 4), `subagentsRunning` limits running direct children including holds (1 to 16, default 4), and `subagentFailures` stops further starts after consecutive failures (1 to 10, default 3).
- Each `user` item sent by an agent carries `from: { session: <id> }` with the sending session’s id, including the launcher’s first message. Messages from a person omit `from`.
- `forwarded` stands on a `user` item with `from` that the coordinator of a [mission](#missions) passed on: `text` holds what the person wrote to the coordinator, to the letter, with only secrets removed, and `attachments` the same files. Its optional `note`, 1 to 20,000 characters, is what the coordinator added. A client shows such a message like one of the person, says that it was passed on, and offers the note. It is still a message of an agent: it never answers a permission.
- `names` stands on a `user` item that a person wrote in the chat of a [mission](#missions): 1 to 20 threads that `text` names with “@”, each with the `id` of its part and the `name` as it stands in the text, without the “@”, in the order they first come. The server finds them when it writes the item, so a later title changes nothing. It leaves the field out when there are none, and never sends it for a message of an agent, an automation, a slash command or another session. A client shows each of these places as a link to the thread, and the plain text when the mission no longer has it.
- A thread is named by “@” and its title, to the letter. When several threads of the mission have the title, the name is the title, a space and the first four characters of the id in brackets, such as `@Cups page (x7Kd)`. That form is always understood, the title alone only for exactly one thread; `names` has no entry for an unclear one. Before the “@” stands the beginning of the text, white space, or an opening bracket or quotation mark. After the name comes the end, white space, an apostrophe, or a sign that no letter or digit follows, but never `_`, `/` or `\`. The longest name that fits wins. Code between backticks, fenced blocks and lines that begin with `>` name nothing. `thread-names.ts` has these rules, and `thread-name-examples.ts` a list of cases for other clients.
- `suggestion` stands on the first message of a thread of a mission that began as a suggestion, on a `user` item with `from`. `text` is its task. `changed`: `true` when the person changed the task before the start.
- `sessions.start` creates a session as `idle`, with no items. It starts no agent. It takes the optional `model` and `thinkingLevel`, see [Model and thinking level](#model-and-thinking-level). It fails with `not_found` for an unknown project, `unknown_agent` for an agent the server does not offer, `agent_unavailable` for an agent that is not `ready`, and `too_many_sessions` when the server already holds 2,000 sessions that are not archived.
- `sessions.send` takes `text` of 1 to 100,000 characters, counted as Unicode code points, that is not only white space; other text fails with `invalid_params`. With at least one attachment, `text` may be empty or only white space, and the optional `attachments` holds 0 to 100 attachment ids (10 without `large-attachments`), see [Attachments](#attachments). With no turn running, it adds a `user` item with the text, sets `lastActivity` to now and the state to `working`, and then starts the turn. A successful send unarchives the session in the same transaction as the message. If this would pass the cap, it fails with `too_many_sessions` and changes nothing. A person’s send also marks the session as read and wakes it. The agent tool `session_send` leaves the read mark and snooze alone. For the optional `delivery` field, see [The follow-up queue](#the-follow-up-queue). While a turn runs, `sessions.send` with `delivery` omitted or set to `start` fails with `session_busy`.
- `sessions.stop` on a `working` or `needs-you` session asks the agent to end its turn. Stop includes running descendants, deepest first, even through idle sessions. Each turn has five seconds to end before the server closes its agent. The target receives one notice summarising the descendants stopped with it.
- The end of a turn sets `lastActivity` to now. A tool that the agent reports as failed after `sessions.stop`, or a command that then ends with an exit code other than 0, is stored as `cancelled`.
- Each change to a session is one directory change, made before the reply, so a subscriber on the same connection sees it first.
- `sessions.rename`, `sessions.pin`, `sessions.snooze`, `sessions.archive`, `sessions.markRead` and `sessions.markUnread` fail with `not_found` when no session has the id. One that changes nothing makes no directory change. Each that archives or unarchives a session is followed by the `machine`'s change, before the reply. The server logs each archive, unarchive and snooze woken by its time, and never a title or a query.
- A turn cut by a server stop or crash is settled when the server next starts: its open items close, an `interrupted` turn end is added, and the session is `stopped`. Nothing resumes on its own; the next send starts a new turn.

### Moving a session to another computer

Only a person in an app can move a session. Offer “Move to another computer…” when both computers are connected and announce `session-move`, and `computerLinks.subscribe` shows the old one may use the other. Hide it on `unknown_method`.

1. Ask the old computer for `sessions.inspectMove` with `session`. Show the refusal for `turn`, `subagent-running`, `question`, `changing`, `subagent`, `mission`, `away` or `guest`. On either computer `busy` means two moves are underway.
2. Show what `stays`. A null `repository` means no Git, a null `ignored` means no count. When `repository.problem` is present, show its message and offer only the conversation with `code: false`. Add `repository.bytes` to the conversation's `bytes` only with code. Above 1 GB (1,000,000,000 bytes), show the size and offer to leave the code if that fits.
3. If no folder matches and both computers announce `session-move-history`, let the person choose a project there. Explain that the computers compare Git histories first. Call `sessions.expectMove` there with the old `computer` and `session`, local `project`, `wanted`, `code` and total `bytes`. On `project`, add or choose the project. On `agent`, choose a ready one. On `link`, check both switches. On `space`, free space or retry without code. If the destination announces `session-move-settings`, include enabled `fast` and `ultracode` flags in `wanted` when keeping the same agent. Use `fast` from inspection for Codex. Warn that settings may be lost if the source does not announce `session-move-settings`. Forward `children` from inspection to supporting destinations. Show `chosen`. Warn before starting if an enabled flag is absent or false for the session or any child in the reply. Null model or level means its default. Neither the old mode nor the receiver's limit may be exceeded.
4. On “Move”, call `sessions.startMove` here with `session`, destination `computer`, `code` and `ticket`. For a manually chosen unmatched project, also send `compareHistory: true`. This requires a common commit even when leaving the code behind. The ticket binds that request to this receiver once for ten minutes (`expires` in epoch milliseconds). Never log it. The server checks again and continues after disconnect.
5. Start, stop and reclaim reply with `{}`. Follow the session's `move` in the directory, also after a lost reply. While `packing`, `sending` or `unpacking`, show `bytes` of `total`. Call `sessions.stopMove` with `session` before arrival. Writes stay blocked through `unknown` while the server checks again. Only then can a person reclaim with `sessions.reclaimMove` and `session`. Conflicts fail with `session_busy`.
6. On `failed`, show the message and keep working here. Handle the refusals above, `size` with its byte count, `ticket` by asking again, `stopped` or another failure (`failed`). On `done`, open `session` on `computer`. The archived original and the new session have a `session-move` item (`to` and `from` respectively) with the other computer, session and `code`. Older readers see an unknown item. Clear a failed `move` when the person writes again or starts another move. Keep `done` on the archived session until it is unarchived.

### Restarting an agent

When both sides announce `restart-agent`, a client can call `sessions.restartAgent` with
`{ session }` on the computer that owns the session. A missing session gives `not_found`.
A turn, pending request, hold, running subagent, background work or move gives `session_busy`.
The session and its project must be unarchived. If the open agent reports that it cannot
resume its conversation, the server returns `unsupported` and leaves the agent open.

The session directory includes `hasRunningSubagents: true` while a subagent starts,
runs inside the agent or works on another computer. This covers
runs outside the loaded timeline. Local child sessions have their own `parent`
links. A `startedBy` link alone can also describe an independent session.
The directory includes `unconfirmedCommands: true` while a command may still be
running without an entry in the background list. Older servers omit both fields.

The server closes that session’s agent and replies with `{}` once it has closed. The call
also succeeds if it was already closed. The next turn opens the same agent with current
settings and its existing conversation reference. The call starts no turn, creates no
summary or timeline item, and leaves the queue intact.

### Switching agents

A client calls `sessions.switchAgent` with the session id and a different agent id.
The session may be archived. It must have an empty queue, including held messages,
no turn, request, hold or active subagent, and a ready worktree if it uses one.
Conflicting changes fail with `session_busy`. The server admits four switches at a
time, allows 30 seconds per call and waits up to 10 seconds for the old process
to close. An unavailable agent or a failed handover or close gives
`agent_unavailable`. A timeout of the whole call gives `timed_out`.

The server chooses the highest offered mode no higher than the current mode
or any parent's mode. With no such mode the call fails with `mode_unavailable`.
On success it appends one immutable `agent-switch` item before publishing the
directory change. The session keeps its history, ownership, state and archive.
The new agent starts with its default model and level. The previous conversation
stays in the old agent's history. Switching back creates a fresh conversation.

The item carries `from` and `to`, each with an agent `id` and display `name`,
the exact `handover` string and a nonnegative `leftOut` count. Whaleshark builds
the text locally without a model call. A fixed warning introduces a
`<record>` block with one compact JSON array per line. The first element labels
a message, reply, tool status, approval, question, trust decision, note, turn
outcome, subagent status or earlier switch. Variable text stays quoted. Angle
brackets and invisible characters are escaped. The record omits secret requests
and answers, thinking, streaming replies, tool arguments and output, pages,
compactions and previous handovers. Ordinary messages can contain sensitive text.

The record reserves the first message and retains the most recent entries
that fit in 60,000 Unicode code points including the warning and tags.
Message and question text is cut to an opening and ending past 4,000 code
points. Short fields are limited to 300. The scan reads the newest 10,000 rows
or 8 MiB, whichever comes first. The gap line `["Earlier entries left out",n]`
counts omitted eligible entries and all rows outside the scan except the
reserved message. Skipped kinds inside the scan do not count.

The switch starts no turn. The next message reaches the agent with the stored
record and two LF characters before its text. The timeline and title use the
original message, and only its own attachments travel with it. A live steer
gets no prefix. Compaction fails with `invalid_params` until a prefixed turn
finishes normally. A reference alone confirms no delivery. After a failure,
stop, interruption, lost conversation or restart, the next message carries
the same record again, even if an earlier attempt reached the agent. The server
never replays that attempt's message or files. A further switch replaces the
pending record.

### Quoted answers

With `quote-places`, `sessions.send`, `sessions.editQueued` and `sideChats.send` can carry `quotes`, up to 64 places in the same session or side chat. Each names the answer by `item` and `seq` and covers the quote in `text` from `start` to just before `end`, counting UTF-16 units from zero, including the quote marks. The `user` item keeps the places that still exist. The agent gets the same text as before. What the person says about one quote is ordinary text right below it, a paragraph of its own, outside `start` and `end`.

### Sending a message once

A client that loses the connection after a `sessions.send` cannot know whether the message arrived. `sessions.send` takes an optional `key`, a UUID that the client makes for the message. A server that takes it announces `message-keys`.

- A message with a key that the session already has gets the same empty reply and changes nothing: it is not added, queued or steered again, whatever its text and `delivery`. This holds after a restart of the server.
- The key becomes the `id` of the queue entry and of the `user` item that the message turns into.
- A `sessions.send` that failed took nothing, so the same key may be sent again.
- A client uses a new key for every new message, and the same one for each try of it. The person's change to the text of a message that may have arrived makes a new message.
- A message that was taken off the queue stays gone when its key comes again, even after the server restarts. `sessions.restoreQueued` puts it back with the same id.
- An older server ignores `key` and takes the message again.

With `side-chat-list`, call `sideChats.list` with `session` for active chats or add `archived: true` for archived ones. Only chats with a question appear, in descending creation order with ascending ID as a tie-breaker. The parent timeline sends `sideChats.listChanged` with the session ID. Read the list again on that event and after reconnecting.

Use `create: true` on `sideChats.open` for an independent chat or `chat` to reopen a specific one. Either accepts `check`. Neither combines with `fresh` or `replace`. Deleting a used chat archives it. Opening an archived chat by ID returns its state with `deleted: true` and leaves its agent stopped. Restoring it leaves other chats intact.

With `side-chat-keys`, `sideChats.send` also takes an optional UUID `key`. It becomes the question's timeline id. A retry with the same key succeeds without asking again, even while the answer is underway. Pass the key as `check` to `sideChats.open` to get `chat.accepted`, which says whether any retained side chat of that session has the question. With the chat closed, `sideChats.received` takes `session` and `key` and returns `accepted` without opening a chat.

### Going back to a message

A server that announces `going-back` can change what a session's agent was asked. It never cuts the agent's own conversation: the agent's next turn starts as a copy of that conversation up to the earlier point.

| Method                | What it does                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `sessions.points`     | Says what can be done from each of the person's newest messages, at most 50.                                |
| `sessions.goBack`     | Takes a message and all after it out of the conversation, and brings the files back as they were then.      |
| `sessions.undoGoBack` | Brings back what `sessions.goBack` took, the files too, on any client and also after a restart.             |
| `sessions.copy`       | Makes a new session that knows the conversation up to the answer to a message. It works in the same folder. |

`sessions.send` takes `replaces`, the `id` of an earlier `user` item. The message then takes the place of that one: it and all after it leave the conversation, and the files stay as they are. It always starts a turn, whatever its `delivery`. The agent is told, in a line that is not shown as the person's words, that the files may be newer than it remembers.

- **A point.** `edit` says whether `replaces` takes the message. `goBack` is `files` when the files come back with the conversation, `conversation` when only that does, and absent when the session cannot go back there. A client treats another value as `conversation`. `copy` says whether `sessions.copy` takes it. A message that is not listed offers none of this. The list is empty for subagents and for agents that cannot copy a conversation up to a point.
- **Why the files stay.** With a `goBack` of `conversation`, `filesStay` says why the files cannot go back. When more than one reason is true, the first in this table counts. It is absent when the server cannot find out, for example while the folder is gone or Git fails, and from an older server. It is an open string. A client treats a value it does not know like an absent one.

  | `filesStay`     | When                                                                                                               |
  | --------------- | ------------------------------------------------------------------------------------------------------------------ |
  | `no-repository` | The folder in which the session works now is not in a working tree of Git.                                         |
  | `too-old`       | The turn is older than 30 days, or not among the newest 50.                                                        |
  | `not-kept`      | There is no copy of the files from before the turn. For example, the agent had already used a tool, or Git failed. |
  | `other-folder`  | The files were kept in another working tree than the one the session works in now.                                 |
  | `trust-changed` | It is the same working tree, but whether the project is trusted has changed since.                                 |

  While the files of a turn that just began are being copied, `sessions.points` waits for that, at most 5 seconds. After that it answers without `filesStay` for that message. A client sends `keepFiles` with the first `sessions.goBack` for every message whose `goBack` is not `files`, so that no file changes when it said that the files stay.

- **What runs stops first.** Going back and `replaces` end a running turn, with its subagents and background commands. Queued messages stay, but do not go out by themselves.
- **Undo.** `wentBack` of a session says that `sessions.undoGoBack` works, and whether the files went back too. It goes away once the agent has a new message. Going back twice is undone as one.
- **Changes of uncertain origin.** `sessions.goBack` and `sessions.undoGoBack` stop and return `lost` when changes could be lost that the server cannot attribute to the agent. A shell command can change files without naming them, so even files named by an edit tool in the same turn need confirmation. `lost` has at most 100 `paths`, how many `more` there are, and a `token`. A client shows them, and sends the same request with that token as `confirmed`, or with `keepFiles` to leave all files as they are. When the files changed meanwhile, the server gives `lost` again.
- **Another session at work.** While a session that is not one of its subagents works in the same folder, both fail with `session_busy`. `keepFiles` still works.
- **The timeline.** A client that follows the session gets it anew with `reset`. An older client does too, so it never shows what left.

The server keeps the files as Git trees around each turn, for 30 days and the newest 50 turns, only in a Git working tree. A ref for each session, `refs/whaleshark/points/<session>`, holds them. It names a tree and no commit, so `git log --all` does not show it. Files that Git ignores, that [likely hold a secret](#files-that-likely-hold-a-secret), and new files over 50 MB are not kept, changed or removed. Commits, branches and the index stay as they are.

### The follow-up queue

Each session has a queue of messages a person or another agent sent while its agent worked. The server holds it, stores it, and drains it with or without a client. It survives a restart. Every agent has the queue.

`sessions.send` takes an optional `delivery`, one of three values and no other. It defaults to `start` for a person and `queue` for the `session_send` tool.

| `delivery` | No turn runs               | A turn runs (`working` or `needs-you`)                                                                                                             |
| ---------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`    | Starts a turn.             | Fails with `session_busy`.                                                                                                                         |
| `queue`    | Starts a turn, as `start`. | Adds a `follow-up` entry at the end of the queue.                                                                                                  |
| `steer`    | Starts a turn, as `start`. | Fails with `unsupported` when the agent does not offer steering. Otherwise adds a `steer` entry at the end of the queue and hands it to the agent. |

A `queue` or `steer` send while no turn runs starts the turn even when the queue holds entries. The entries already waiting run after it. Every send sets `lastActivity` to now.

An entry has these fields:

| Field         | Meaning                                                                                                                |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`          | Made by the server: 1 to 64 ASCII letters, digits and hyphens, unique within the session.                              |
| `kind`        | `follow-up`: it waits for the turn to end. `steer`: it was sent to steer the running turn, and not yet taken.          |
| `text`        | The message, as `sessions.send` takes it: empty or only white space when it has attachments.                           |
| `from`        | An agent’s message carries `{ session: <id> }` with the sending session’s id. A person’s message omits this field.     |
| `at`          | When the message was sent, in milliseconds since the epoch.                                                            |
| `attachments` | Present only when the message has at least one: its attachments, as in [Attachments](#attachments), in the order sent. |

`kind` is an open set of 1 to 64 characters. A client that meets a `kind` it does not know keeps the entry and shows its `text`.

- A session holds at most 20 entries, and the server at most 1,000 across every session. A `queue` or `steer` send that would pass either limit fails with `queue_full`, and nothing changes.
- The directory carries only a summary, the session's `queue` field with `count` and `version`, never the text. A client reads the entries with `sessions.queue` when the `version` changes.
- `sessions.queue` takes `session`. It gives `entries`: the session's queue, oldest first, each with `id`, `kind`, `text` and `at`, and optionally `from` and `attachments`. The largest result, 20 entries of 100,000 characters at their largest encoded size, fits in one frame.
- `sessions.unqueue` takes `session` and `entry`, an entry's id, and gives an empty object. It removes a `follow-up` entry. It fails with `not_found` when the session has no entry with the id, as when the entry was just sent, and with `already_sent` for a `steer` entry, which is already with the agent.
- `sessions.editQueued` takes `session`, `entry`, `text` and optionally `attachments`, and gives an empty object. It is there when the server announces `queue-edits`. The entry keeps its `id`, its place and its `at`, and carries only the text and the attachments given: ids it has already, and pending ones. An attachment left out returns to its previous state, as on removal. It fails with `not_found` and `already_sent` as `sessions.unqueue` does, and with `not_allowed` for an entry with `from`, which only its sender may change. The one exception is an entry that a coordinator passed on (`forwarded`): a person may change it, and it is their own message then, without `from`. To another server, a user edits an entry by removing it and sending it again.

With `queue-revisions`, each entry starts at revision zero. A missing `revision` means zero on both the entry and the edit request. Send the `revision` from when editing began. Each successful edit increases it by one. A mismatch returns `conflict` and leaves the message and its files alone.

With `queue-action-revisions`, send the displayed `revision` (zero if absent) with `sessions.unqueue` and `sessions.sendQueued`. A mismatch returns `conflict`. Older clients omit the field and the server acts on the current entry.

With `queued-file-reuse`, the optional `reused` list identifies previously sent files on a queue entry. When recovering the draft, keep those ids so sending it again sets `again`.

With `held-messages`, a follow-up with `held: true` may already have reached the agent. Editing it keeps it on hold. Only Send now retries delivery.

#### Steering

- An agent that offers steering says so in `capabilities.steer` of `agents.list`. A `steer` send to any other agent fails with `unsupported`.
- The server hands the entry to the agent at once when the turn's agent session is open. While the turn waits for it to open, as while a trust request is open, the entry waits and is handed as soon as it is open.
- When the agent takes the message into its conversation, the server removes the entry from the queue and adds a `user` item with its text at the end of the timeline, in one change. A steered message therefore sits in the timeline where the agent read it, and looks like a message that started a turn.
- When the turn ends, any remaining `steer` entries return as `follow-up` entries at the front of the queue in the order sent. The server holds back any message whose receipt is still uncertain.

#### Draining

- When a turn ends normally, the server starts the next turn with the oldest eligible `follow-up`. It removes the entry, adds its `user` item and sets the state to `working`. It leaves `lastActivity` alone. A message keeps its `from` when it starts a turn or the agent takes it as a steer.
- Before delivering an agent’s queued message or deferred steer, the server checks that the target’s permission mode is no higher than the sender’s mode both now and when it sent the message. If the check fails, the server holds the message back and adds a notice.
- A held message appears as a `follow-up` and can be removed. The server skips it when draining the queue, even after a restart.
- After a turn that ends in any other way, stopped, failed or interrupted, the queue waits and nothing is sent. The next turn that ends normally drains it again.
- After a server restart, the queue waits too: nothing is sent on its own, and a turn that ended normally before the restart is not settled again. A turn that goes on after the restart, or a [compaction](#compaction) that is done again, drains the queue when it ends normally.
- Draining needs no client.
- When the next turn cannot start, as when the agent's program is missing, the turn fails and the queue waits.

### Model and thinking level

A session holds the id of its chosen `model`, or `null` for the agent's default, and the id of its chosen `thinkingLevel`, or `null` for the model's default. `thinkingLevel` is `null` whenever `model` is `null`. The agent's own list, from `agents.models`, is the truth: a model or level that is not in it is refused, and never mapped to another.

- `sessions.start` takes the optional `model` and `thinkingLevel`. A `thinkingLevel` without a `model` fails with `invalid_params`. A `model` is checked against the agent's list, which the server reads first when it holds none: the model must be in the list and the level, when given, one of that model's levels. Otherwise the start fails with `model_unavailable` and creates no session. A `model` for an agent that does not declare `models` fails with `unsupported`.
- `sessions.setModel` takes `session`, `model` and `thinkingLevel`, each an id or `null`, switches them together, and replies with an empty object. It works in any state. The same checks apply as at start, and a `thinkingLevel` with a `null` model fails with `invalid_params`. A thread or a coordinator of a mission that has a message already then gets a `notice` with the new model and level in its conversation, whoever changed them.
- When the session's agent is running, the server asks it to switch, and stores both values only when the agent took the switch. An agent that refuses fails the method with `model_unavailable` and the agent's text. When the running process does not know a model that the agent's list has, such as after a sign-in made since it started, the server stores both values, lets a running turn end with the old model, and opens the agent again for the next turn. A switch that could not be made, because the agent ended or the call failed, fails with `agent_unavailable` and its text. A switch the agent did not answer within 10 seconds fails with `timed_out`. A failed switch leaves the stored values as they were.
- When the agent is not running, the server stores both values at once, and the next start of the agent uses them.
- A switch during a turn applies from the agent's next request to its model. Requests already open stay open.
- One model switch per session runs at a time: a second fails with `session_busy`. A model switch and a mode switch of the same session may run at once.
- A switch is one directory change of the session, made before the reply.
- When the agent refuses, as it starts, to run the session's stored model, the turn fails with the agent's text, and the stored model does not change. The user switches it.

### Subagents

A session started through `subagent_start` belongs to its parent. Each turn creates a `subagent` item on the parent’s timeline and revises it on completion. When all 64 tracking slots are in use the parent gets an omission notice and still receives the result. A person can stop the current turn and its descendants through `sessions.stopSubagent` with that item’s id, regardless of the parent agent’s capabilities. A previous turn’s id gives `invalid_params`. The result arrives as a `user` message from the child, queued if the parent is busy. Refused delivery or recovery after a crash leaves a notice. Only ordinary questions that an agent may answer are forwarded.

The text of such a message begins with `Subagent "<title>" (<session id>) ended its turn: ` or `Subagent "<title>" (<session id>) is waiting for an answer to question `. `subagentWord` reads both from a queue entry. For a [session that an agent starts](#sessions-that-an-agent-starts), `Session` takes the place of `Subagent`.

An agent with `subagents` reports subagents it starts itself. Each run has a timeline item in the turn that started it. Progress and reports can arrive between turns and change its revision. An older reader keeps an unknown item. Both `subagents` and `stopSubagent` default to false.

For an adapter with `stopSubagent`, a person can call `sessions.stopSubagent` for one running item without interrupting the turn. The server checks the session and item kind (`not_found`), capability (`unsupported`), running state (`invalid_params`) and a stop already in progress (`session_busy`), in order. The agent has ten seconds to confirm (`timed_out`). A refusal or other failure gives `agent_unavailable`. Only a reported end or cleanup ends the item.

### Sessions that an agent starts

A session started through `session_start` is top-level and belongs to the user: it has `startedBy` and no `parent`, and it makes no `subagent` item. The result of each turn that the starter causes there arrives in the starter as a `user` message with `from`, as that of a subagent does, queued if the starter is busy. It says whether the turn was done, failed, was stopped or was interrupted.

- The starter causes a turn with a message that begins it, and through what follows from it without anyone writing: the agent going on by itself, after a restart, after a usage limit or after a job, and the messages of the session’s own subagents and started sessions. A turn that the user, another session, an automation or a pull request watch begins sends nothing.
- A message steered into a turn does not change whose turn it is. A turn sends one result.
- An ordinary question that an agent may answer is forwarded during those turns. It stays open for the user, and the first answer counts. A later one gives `request_closed`.
- When the starter is archived or refuses the message, for example because the started session has a lower permission mode, the starter’s timeline gets a notice. A deleted starter gets nothing.
- After a restart, a turn that goes on sends its result when it ends. One that does not go on is reported as interrupted.
- The sessions of a project report to its coordinator through the project’s news only. Sessions that an automation or a person starts report to nobody.
- The starter may be on a linked computer. When either server is older than this, nothing arrives, and the note in the reply of `session_start` says that `session_read` and `session_wait` tell the progress.

### Compaction

A conversation is compacted when its agent summarises it to free context. `sessions.compact` takes `session` and replies with an empty object once the turn has started.

- It fails with `not_found` for an unknown session, `unsupported` when the agent does not declare `compact`, `session_busy` while a turn runs, and `invalid_params` on an `idle` session, which has no conversation yet.
- It starts a turn that compacts. It sets `lastActivity` to now and the state to `working`, and adds no `user` item. When the project's trust is `ask`, the trust request comes first, as for any turn.
- The turn ends by the rules of a turn, and the queue drains after it when it ends normally.

A compaction, asked for or done by the agent on its own, is a `compaction` item on the timeline, see [Timeline items](#timeline-items). The server adds it as `running` and changes it when the compaction ends. The settling of a turn changes every `compaction` item still `running` to `cancelled`.

A compaction that a person asked for, with `sessions.compact` or with a message that begins with `/compact` and has no attachments, is done again when a restart of the server cut it off:

- The session is held as `working` for about 15 seconds after the start. Then a new turn begins with a `notice` item that has `startsTurn`, and the agent compacts, or gets the same `/compact` message once more without a second `user` item. The queue drains after it as after any turn. The item of the first try stays `cancelled`.
- After a stop that the server was told to make, as for an update, this happens at each start. After a crash it happens once: when a crash cuts off that repeat too, the session stays `stopped` and the queue waits.
- Stopping the session, pausing its project, or any other turn that begins ends the wait for good. So does a start after which the compaction cannot be repeated, as when the session is archived. One that a person was stopping when the server ended is not done again.

### The plan

A session's `plan` is the to-do list its agent keeps: its steps in order, each with a `text` and a `state` of `todo`, `doing` or `done`. Each list the agent reports replaces the one before. The server reads it from what each agent reports: an ACP agent's `plan` updates, Codex's `turn/plan/updated` notifications and an older Claude Code's TodoWrite calls. The field is absent while the agent has reported none, and from older servers. The server keeps at most 30 steps, each at most 200 characters, and drops control characters. A later server may send a state that is not in this list: read it as `todo`. The plan stays with the session across restarts.

### The context figure

An agent that declares `contextUsage` reports how full its context window is. The session's `context` holds the figure as the agent last reported it: `used`, the tokens the conversation holds, and `limit`, the size of the window they count against, both integers. `limit` is at least 1, and `used` may pass `limit`. `context` is `null` before the first report.

- The server writes at most one change of `context` per session every 2 seconds, and keeps the latest figure. A figure reported at a turn's end is written with the turn's settling.
- The figure is kept across restarts, as the last known one. It changes only when the agent reports a new one.
- A figure outside these bounds is dropped.

### Slash commands

An agent that declares `commands` reports the slash commands it takes, such as its own commands and the user's skills. Agents tell their commands only once they run, so the list is the one the running agent last reported; the server never makes one up.

`sessions.commands` takes `session` and gives `commands`, the latest list in the agent's order, and `known`, whether the agent has reported a list since the server started.

- It fails with `not_found` for an unknown session and `unsupported` when the agent does not declare `commands`.
- With no list yet, it gives no commands and `known` `false`, so a client can say that the commands are listed once the agent has started.
- Each report replaces the list before it. The server keeps the latest list of each session in memory, also after the agent's process ends, and does not store it: after a restart, `known` is `false` until the agent reports again.
- The server keeps the lists of at most 200 sessions. When one more session reports a list, it lets go of the list reported longest ago among the sessions with no open agent process, or, when each has one, the list reported longest ago. A session whose list was let go answers as one with no list yet.

A command has these fields:

| Field         | Meaning                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `name`        | What the user types after `/`: 1 to 100 characters, with no white space and no control character, no `/` first. |
| `description` | What it does: 1 to 1,000 characters, or `null`.                                                                 |
| `hint`        | What its arguments look like, such as `<file>`: 1 to 200 characters, or `null`.                                 |

A list holds at most 500 commands, and the server keeps the first 500. A command that breaks a rule, and a second command with a name already in the list, are dropped and logged, and the rest of the list is kept. The largest result fits in one frame.

**Running a command.** A client sends a command as an ordinary message through `sessions.send`, whose text is `/`, the command's name, and then its arguments, such as `/review src/app.ts`. The server neither reads nor changes the text. The agent runs the command, and what it produces reaches the timeline like any other output, after the `user` item that holds the text as typed.

### Titles

- A session's title can change after its first message without any action from the client. For that request and for `sessions.suggestName`, the server takes the current nonblank `titleInstructions` of the project or, if absent, the computer's. It sends them to the isolated title writer separately from the quoted messages. The instructions take precedence over the usual language, word count, capitalization and punctuation. The result must still be one plain title within the limit below. If the agent only offers native naming and there is no isolated writer, custom instructions leave the first words in place. Changing instructions alone never renames a session.
- A title is the text people see for a session, at most 100 characters, counted as code points, with no control character (U+0000 to U+001F, or U+007F) and no unpaired surrogate. It is empty while the session has none. The package's schema for `title` states no bound, so that it is never narrowed; a client shows a longer title cut.
- With `suggest-name`, `sessions.suggestName` takes `session` and its current `title`. It writes and applies a name from recent messages and returns the new `title`. Both this call and `sessions.rename` with an optional `expected` title fail with `session_busy` if the name has changed.
- `sessions.rename` takes `session` and `title`, at most 1,000 characters before trimming. It trims white space from the title, which must then be 1 to 100 characters within the rule above; otherwise it fails with `invalid_params`, with a message that does not repeat the title. The title is stored as the user's own, and is never replaced automatically. It works on any session, archived or not, in any state.

### Read marks

Each session has one read mark, on the server, which every client sees: `unread` in the directory.

- **Unread by activity.** A turn's end, whatever its outcome, including a turn the server records as interrupted at start, and the session becoming `needs-you`, make the session unread, in the same transaction. The server remembers the session's timeline `seq` after the change. A snooze that ends by the clock does the same with the present `seq`, see [Snoozes](#snoozes).
- **Unread by the user.** `sessions.markUnread` makes the session unread as the user's own mark. Activity on a session the user marked unread keeps the user's mark.
- **Read.** `sessions.markRead` without `seq` makes the session read, whatever made it unread. A client sends it when the user opens the session. With `seq`, the `seq` up to which the client has shown the session's timeline, it makes the session read only when activity at or below that `seq` made it unread; it leaves the user's own mark, and activity after the `seq`. A successful `sessions.send` from a person makes the session read. An agent’s message or answer leaves the mark alone.
- A call that leaves the mark as it was makes no directory change. Starting, archiving, unarchiving, pinning, snoozing and renaming leave the mark as it is.

### Pins

- `sessions.pin` with `pinned` `true` sets `pinnedAt` to now; on a pinned session it keeps the earlier time. With `pinned` `false` it clears `pinnedAt`.
- With `restore-pin`, Undo sends `pinned` `true` and `restore` equal to the previous `pinnedAt`. The server restores only the last pin removed from that session. A new pin or server restart invalidates the saved time. A mismatch fails with `session_busy`.
- Pinning an archived session fails with `session_archived`. Unpinning one succeeds and changes nothing.

When both sides announce `session-pin-order` and `saved-settings`, the apps exchange
`sidebar.sessionPinOrder` with the usual setting stamps and sharing preference. This
`everywhere` setting starts as `[]`. It holds up to 1,024 unique strings of up to 512
characters each, first position first, within the 32 KiB saved value limit. Keep the first
occurrence of a repeated key. Each key is `serverId/pinnedAt/sessionId`, using the stable
server UUID, decimal milliseconds and the original session id. Split at the first two
slashes only. Neither a local connection id nor a merged row id belongs here.

Only `pinnedAt` makes a pin. Unlisted pins precede listed pins, newest first, breaking ties
by key. Moving a pin changes the visible positions in the full sequence and preserves hidden
and unavailable entries. A drop that pins waits for the directory’s confirmed time. Unpin
keeps the entry for Undo. A fresh pin ignores the previous time’s entry. If a move would
exceed the limit, the app drops obsolete entries from connected computers with a current
directory, keeping live pins and positions covered by Undo. Peers without the two features
keep timestamp ordering and do not participate in exchanging this setting.

### Sessions of automations

- A session that a run of an automation started has the automation's id as `schedule`. An app shows it with that automation and not among the person's sessions, for as long as the directory has the `schedule`. A session that an automation only continues has no `schedule` of it.
- With the feature `keep-runs`, `sessions.keep` with `kept` `true` puts such a session among the person's sessions: its data then has `kept` `true`. With `false` it takes it out again. It fails with `invalid_params` for a session without a `schedule`, and works on an archived one.

### Snoozes

- With `manual-wake`, `until` and `snoozedUntil` use `8640000000000000` for a snooze without a timer. Older clients read it as a future time and can still wake the session.
- Otherwise, `sessions.snooze` with `until`, a time after now and at most 366 days after now, sets `snoozedUntil`; another time fails with `invalid_params`. With `until` `null` it wakes the session, clearing `snoozedUntil`.
- `sessions.goOn`, with the feature `go-on`, continues one session that a usage limit stopped, a minute after the reset, whatever `continueAfterLimit` says. `on` `false` takes it back. `limitWait` then holds the action `continue`, or the earlier one. With `on` `true` it fails with `conflict` when the time of the reset is not known, when the session no longer stands at that limit, when it is archived and when the reset was more than 12 hours ago.
- Snoozing an archived session fails with `session_archived`. A session may be snoozed in any state, and while pinned.
- A snoozed session wakes when the server's clock reaches `snoozedUntil`, when one of its turns ends, when a person’s `sessions.send` succeeds, and when it is woken. Needing the user and starting a turn do not wake it.
- The server checks snoozes at their time and at least once a minute, so a clock that jumps, or a machine that slept, wakes them within a minute. At start, before it listens, it wakes every session whose time passed while it was stopped; that change is in the snapshot, and no event is sent for it.
- When a snooze ends by the clock, that same change makes the session unread by activity and sets `wokeAt`, the time it ended, in milliseconds since the epoch. `lastActivity` stays. This is only for sessions in the person's own list: not for one with a `parent` or a `mission`, and for one with a `schedule` only when it is `kept`. Waking a session in any other way sets no `wokeAt`. The field is absent while the session is snoozed or archived, once `lastActivity` is later than it, and from older servers. No notification is sent for it.
- An app shows a session as back from its snooze while it has a `wokeAt` not before `lastActivity` and is unread. Reading the session ends that, as any [read mark](#read-marks).

### Archiving

- `sessions.archive` with `archived` `true` sets `archivedAt` to now and clears `snoozedUntil`. An archived session's `pinnedAt` is `null`; its pin comes back, with its time, when it is unarchived. It fails with `session_busy` while the session is `working` or `needs-you`, including while a tool holds it working. It closes the session's agent process, as the idle close does, and its terminals; a project's terminals stay. With `archived` `false` it clears `archivedAt`, and fails with `too_many_sessions` when that would pass the cap.
- Archiving includes all unarchived descendants in the same transaction. Any running turn or hold in the group prevents the archive. Restoring a session also restores descendants archived with it, subject to the cap. Sending to an archived child restores that child alone.
- An archived session never runs a turn: a `sessions.send` unarchives it first, and a `sessions.compact` fails with `session_archived`.
- The server holds at most 2,000 sessions that are not archived. Archived sessions do not count, and have no cap apart from the disk.
- Archiving or unarchiving is a session change like any other: the session comes in `directory.changed` with its `archivedAt`, followed by the machine with its new `archivedSessions`. A client that holds an archived session keeps or drops it as it needs. A reset leaves out archived sessions. An older client, which does not know `archivedAt`, keeps showing an archived session until its next reset.

With `delete-session-files`, call `sessions.privateFiles` before deleting an archived session. Only a session without a folder has a `folder` in the reply. It gives the server `path`, whether the folder is `shared` with another session, and the total `bytes` of regular files when known. Links do not contribute to the size.

Files stay by default. Only offer to send `deleteFiles: true` to `sessions.delete` for a private folder with a known size and no other session. An empty private folder goes away with its last session. When files remain, apps announcing `delete-session-files` get `keptPath` in the reply so they can show where to find them.

With `delete-session-worktree`, a session that works in a worktree has a `worktree` in the reply of `sessions.privateFiles`, unless that worktree was removed before. It gives the worktree's top `folder`, its `branch` and a `state`:

| `state`     | When                                                                                                    | With it                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `removable` | Only this session uses the worktree, no file is changed or new, and nothing else speaks against removal | `commits`, how many are found nowhere else, and `fingerprint` |
| `changes`   | It has changed files, new files, or changed ignored files that Whaleshark compares                      | `files`, all of them together, and `commits`                  |
| `shared`    | Another session uses it                                                                                 |                                                               |
| `missing`   | Its folder is gone, or is no longer the worktree that the server made                                   |                                                               |
| `kept`      | Anything else, also when the check failed or took more than 15 seconds                                  | `message`, the reason in one sentence                         |

`commits` is at most 1,000, which then stands for 1,000 or more. A client treats a `state` that it does not know as `kept` without a message. A failed check does not fail the call.

The worktree, its branch and its record stay by default, and `worktrees.cleanupPlan` can still propose them. To remove the worktree too, send the `fingerprint` as `removeWorktree` to `sessions.delete`, only when the person asked for it. The call fails with `invalid_params` and deletes nothing when `sessions.privateFiles` did not give that fingerprint for the same session within the last 10 minutes, or when `deleteFiles` is there too. Otherwise the session is deleted first and leaves the directory at once. Then the server checks the worktree again and removes it. It stays when anything changed. The branch goes only when each of its commits is on another branch or a remote. The reply comes after the removal, which can take 5 minutes. A failed removal does not fail the call: when something is still at the worktree's path, the reply has `keptWorktree` with the `folder` and, if known, the reason as `message`.

With `delete-session`, `sessions.delete` removes one archived session. The machine change carries its id in `deletedSession` with the new archive count. Clients drop that session and ignore older replies for it. A cursor from before the deletion gets a reset.

### Listing archived sessions

`sessions.archived` lists archived sessions, newest archived first, a page at a time.

- It takes `before`, optional: where the previous page ended, as `at`, a time, and `id`, a session's id. And `query`, optional: 1 to 200 characters, counted as code points, not only white space.
- It replies with `epoch`, the directory's epoch; `sessions`, at most 50 archived sessions as entities; and `next`, where the page ended, when more may follow, or `null`. A client passes `next` as `before` for the next page.
- The order is by `archivedAt`, newest first, then by `id`, descending. With `session-search`, an exact branch or linked number comes first among the rows read. Pass back the entire `next` as `before`, including `resume` when present, so the following pages include any matches that made room for exact hits.
- With a `query`, a session matches when every word of it, split on white space, appears in its title or its project's name, in any order, ignoring case as JavaScript's `toLowerCase` gives it. Only the first 10 words count. With `session-search` on both sides, the words also match a branch or one linked title, and a number with or without `#` matches a linked number. The optional `search` field of a session carries the last known checkout branch and the numbers and titles of linked pull requests and issues. Without a checkout branch the worktree branch counts.
- One call reads at most 20,000 stored archived sessions. When it reaches that without filling its page, it replies with what it found, which may be nothing, and `next` set to where it stopped.

### Searching conversations

`sessions.search` finds words inside conversations, of archived sessions too. It is there when the server announces `conversation-search`. With `project-conversation-search`, an optional `project` id limits the search to that folder before the result limit applies. With `mission-conversation-search`, an optional `mission` id limits it in the same way to the sessions of one [mission](#missions): its coordinator and its threads, also earlier and archived ones, with all their subagents. With both, a session must fit both. An id that names nothing finds nothing.

- It takes `query`, bounded as in `sessions.archived`.
- It replies with `epoch`; `places`, at most 50, the newest place of each session with the words, newest first; `sessions`, each session that `places` names, as an entity; and `complete`.
- A place has the `session`, the `item`, its `seq` and `time`, and `line`: one line of plain text around the words, in pieces of `text`, each with whether it was `found`.
- One item must hold every word of the query. Words are split on white space, and a word also finds longer words that start with it. Case, accents and width do not matter. In scripts without spaces between words, such as Chinese, Japanese and Thai, a word is found anywhere in the text. A single letter of any other script finds nothing.
- The server searches the messages of people and agents, and the questions of agents with their answers. It never searches the output of commands, thinking, messages that the server wrote itself, or anything about a request for a secret, whose value is not stored at all.
- `complete` is `false` while the server still reads older conversations, so the same query may find more later.
- The reply may take longer than that of other methods. It fails with `failed` when the server cannot search.

### Reading sessions by id

`sessions.get` takes `sessions`, 1 to 100 session ids, each at most once, and replies with `epoch`, `sessions`, each session found, archived or not, as an entity, and `missing`, the ids that name no session. A client uses it to refresh the archived sessions it holds after a reset.

In the replies of `sessions.archived` and `sessions.get`, each session's `seq` is the directory's `seq` when the reply was built. Within one epoch a client keeps, for each session, the version with the higher `seq`, from a reply or from `directory.changed`. It drops a reply from another epoch.

## Permission modes

A session has a **permission mode**: how freely its agent acts without asking. The modes of this version are a ladder, from the least to the most permissive:

| Mode           | Meaning                                                      |
| -------------- | ------------------------------------------------------------ |
| `ask`          | The agent asks before it edits a file or runs a command.     |
| `accept-edits` | The agent edits files without asking, and asks for the rest. |
| `auto`         | The agent decides for itself which actions need a person.    |
| `full-access`  | The agent acts without asking.                               |

- Params take only these four ids: any other value fails with `invalid_params`. A session's `mode` in the directory is an open string of 1 to 64 characters, so that a later version can add a mode. A client that does not know a mode shows it as it is.
- An agent offers some of the modes, in ladder order, in `permissionModes` of its `agents.list` entry. Each entry has `mode` and `enforcedBy`: `agent` when the agent holds itself to the mode, `app` when the server does. A client ignores an entry whose mode or enforcer it does not know, and `offeredModesSchema` drops it. The list is the modes on offer now: a mode an agent refused during a session is left out until the server restarts.
- `sessions.start` takes an optional `mode`. A mode the agent does not offer fails with `mode_unavailable` and creates no session. Without one, the session starts in the settings' `defaultPermissionMode` when the agent offers it, otherwise in the most permissive offered mode below it, as in the apps. When the agent offers neither, the start fails with `mode_unavailable` and creates no session, and `message` says what a person can do. A failed run of a schedule without a mode has that text as its `reason`. An older app shows both as they are. An older server starts in the least permissive offered mode instead.
- `sessions.setMode` takes `session` and `mode` and replies with an empty object. It works in any state. It fails with `not_found` for an unknown session, `mode_unavailable` for a mode the agent does not offer or refuses, `session_busy` while another switch of the session runs, and `timed_out` when the agent does not answer in 10 seconds. A failed switch leaves the mode as it was. A switch to the mode the session is in succeeds.
- A switch is one directory change of the session, made before the reply.

## Project trust

A project's **trust** says whether its folder may run its own agent settings, hooks, MCP servers, commands, skills, subagent definitions and instruction files. The user's own configuration always loads.

| `trust`     | Meaning                                                                           |
| ----------- | --------------------------------------------------------------------------------- |
| `ask`       | The user has not decided. A session asks before it starts an agent in the folder. |
| `trusted`   | The folder's own agent configuration loads.                                       |
| `untrusted` | It does not. An agent that cannot run without it does not start, and says so.     |

- A project's `trust` in the directory is absent from an older server. A client reads a value it does not know as `ask`, and `projectTrustReadSchema` does so.
- `projects.setTrust` takes `project` and `trust`, one of the three values, and replies with an empty object. An unknown project fails with `not_found`. The same trust changes nothing. Otherwise it is one directory change, made before the reply. An agent already running in the project is closed when it is idle, or when its turn ends, and the next message starts it with the new trust.
- A server that announces `project-places` asks only when there is something to trust: something an agent reads by itself when it starts in the folder, so settings, hooks, MCP servers, commands, skills and instruction files of any agent. It looks into the folder where the agent starts and the folders above it, up to the top of the repository, or below the home folder without a repository. When it cannot tell, there is something to trust. It looks again before each turn. Without anything to trust the agent starts, and the project's trust stays `ask`. When something appears later, the server closes the agent before the next turn and asks.
- When a session must start an agent in a project whose trust is `ask`, the server adds a `trust` request to the turn and waits for a person, see [Requests](#requests). The answer sets the project's trust to `trusted` or `untrusted`, and answers every other open trust request of the project. A request cancelled without an answer leaves the trust as `ask` and starts nothing.

## Settings

The machine's default settings are one entity of the kind `settings`, with the id `machine`. The server puts it in the directory after the machine and before the projects when it starts.

| Setting                 | Meaning                                                     |
| ----------------------- | ----------------------------------------------------------- |
| `defaultPermissionMode` | The mode a new session starts in. `full-access` at first.   |
| `defaultProjectTrust`   | The trust a new project starts with. `ask` at first.        |
| `titleWriter`           | Who writes short text. `null` at first.                     |
| `titleInstructions`     | How to name sessions. Empty at first.                       |
| `titleApi`              | Direct model connection. Absent or `null` until configured. |
| `newSessionAgent`       | What new sessions start with. `null` at first.              |
| `worktreeFolder`        | Where new worktrees go. `null` at first.                    |
| `projectsFolder`        | Where new projects go. `null` at first.                     |
| `branchPrefix`          | The prefix of formed branch names. `whaleshark/` at first.  |
| `branchNaming`          | How branch names are formed. `prefix` at first.             |
| `branchInstructions`    | What `custom` branch names follow. Empty at first.          |
| `gitTextStyle`          | How commits and pull requests read. `repository` at first.  |
| `gitTextRules`          | What `custom` commits and pull requests follow. Empty.      |
| `pullRequestTemplate`   | Whether the repository's template is used. `true` at first. |
| `dropAgentCredit`       | Whether merges lose credit for agents. `false` at first.    |
| `displayName`           | The name people see for the machine. Not set at first.      |
| `displayIcon`           | The icon people see for the machine. Not set at first.      |

- `allowPortForwardStreams` is an optional boolean for [session port forward streams](#session-port-forward-streams). It defaults to true. An invalid stored value disables forwarding. Setting it to false cancels pending and live streams on all connections at commit. A client displays “Port forwarding is turned off on this connection.” for `forwarding_disabled`.
- `discoverSessionPorts` (**Find local servers**) is a computer setting with `session-servers`. It defaults to true. A false or invalid stored value disables [discovery](#the-ports-of-a-session), including for older clients. Changing it leaves programs and streams running. Turning forwarding off still allows discovery and stopping.
- `keepAwake` is an optional boolean, `true` at first and absent from older servers. While it is on, the server keeps its computer from going to sleep by itself as long as a session is `working` or a [background job](#terminals) of an agent runs. A session that `needs-you` does not count. A closed lid, a person who chooses to sleep and a low battery always win. The server asks for no rights, so it may not succeed. The machine's `awakeProblem` then says why: `unavailable` when the computer offers the server no way, and `sign-in-screen` when the sign-in screen has its own power settings and may still put the computer to sleep. It is known from the first time an agent works, and goes when the setting is off. A client that does not know the value says that the computer may go to sleep. An agent's change to `keepAwake` always requires confirmation.
- `keepRecord` is an optional boolean, `true` at first and absent from older servers. While it is on, the server keeps a record of what happened and how long it took in `record` in its data folder: at most 32 MiB, on that computer only, with no messages, names, paths or error texts. Setting it to `false` deletes the record. Only a person can read or change it.
- `updateByItself` is an optional boolean, `true` at first and absent from older servers. While it is on, an app that carries a newer release of the same channel may update the server without a press, once nothing runs there. The server itself never looks for a release, and no method starts an update: an app does that through its SSH access. Agents cannot change it.
- `onlyModels` limits agents to some of their models. It has a list of model ids for each agent it names, at most 500, and takes at most 32 KiB encoded. It is `{}` at first and absent from older servers, and a client sends it only to a server that gives it. For an agent with a list, pickers show only the models in it, without those in the agent's `hidden` of `agentPreferences`, so a model the agent adds later is left out. For an agent without one they show all but the `hidden` ones. A model that a session uses is always shown. `onlyModels` is a setting of its own because a client reads `agentPreferences` strictly: with a field it does not know in there it could not read the settings, and it would drop the field when it saves. A client that does not know `onlyModels` shows more models than were chosen, and leaves the lists as they are.
- `agentDetails` has what a person chose for an agent beside its preferences, by agent id: `name`, 1 to 40 characters without control characters or white space at the ends; `colour`, `#` and six lower-case hexadecimal digits; and `removed`, always `true`, after the person took the agent out of the list on this computer. Each may be absent, for the usual name, the usual look and an agent that was not removed, and an agent without any is left out. It holds at most 64 agents and takes at most 8 KiB encoded. It is `{}` at first and absent from older servers, and a client sends it only to a server that gives it, always with `changed.agentDetails`, the ids of the agents that it changed, so that two devices can change different agents at once. A reader ignores fields that it does not know. Only a person can read or change it. An agent counts as removed only while it is also `off` in `agentPreferences`, so a client that does not know the setting shows it as turned off and brings it back when it turns it on. Nothing is uninstalled. The colours that both apps offer are `agentColours` in `src/agent-details.ts`. What a client draws is moved lighter or darker until it stands out from its ground.
- `settings.update` takes one or more settings by name and replies with an empty object. A name this version does not know, a value that is not allowed, and an empty object each fail with `invalid_params` and change nothing. It is one directory change, made before the reply.
- The `data` of the entity takes at most 64 KiB encoded, `maxSettingsBytes`, and later settings keep to it.
- A client reads `defaultPermissionMode` as an open string, and a `defaultProjectTrust` it does not know as `ask`.
- `titleApi` is independent of the writer selection. Only a person can read or change it through settings or use the `titleApi.*` methods. Supply `kind` (`openai` for chat completions or `anthropic` for messages), `address` (base including the version, e.g. `https://api.openai.com/v1`) and `model` (1–256 characters without whitespace or controls). The address is at most 2,048 characters, HTTPS only except HTTP on localhost, 127.0.0.0/8 or `[::1]`. No credentials, query or fragment. Clearing the connection or changing kind or address deletes its private key; changing just the model keeps it.
  - When a connection is saved, the settings entity includes `titleKeySet` and updates it when a key is added or removed. Older servers omit it.
  - `titleApi.state {}` returns `{keySet, canWriteTitles}`. A connection is required, and Anthropic also needs a key. This does not test reachability.
  - `titleApi.setKey {kind, address, key}` requires the exact saved kind and address and 1–1,024 printable ASCII characters without spaces. `titleApi.removeKey {}` clears the key. Both return `{}`.
  - `titleApi.check` returns `{models: string[]}` from `GET /models`, or fails without saving anything. Omit `endpoint` to use the saved connection or pass `{kind, address}`. Pass `key` to try another key, `null` to try without one, or omit it to use the stored key only for an exact kind and address match. The check allows 10 seconds, 50 pages and 10,000 ids. Requests reject redirects and replies over 1 MiB per page or job.
- With `session-title-instructions`, `settings.update` accepts `titleInstructions` alone or with other settings. The settings entity carries the current text. Each field allows up to 2,000 UTF-8 bytes with line feeds and tabs as the only control characters. An omitted field preserves the value. Empty or whitespace-only text clears it. Clients hide both editors and omit both fields unless the server announces the feature.
- With `short-text-writers`, the settings entity and `settings.update` also accept the person-only machine settings `gitTextWriter` for commits, pull requests and generated branch names, and `dictationWriter` for clean-up. Missing or `null` follows `titleWriter`. An override is an agent choice with the same validation or `{api: true, model}` using the saved connection and a valid title model. Removing the connection or changing its kind or address clears its writer selections, including an API default. Changing just its model leaves explicit choices intact.
- With this feature, supplying `model` to `titleApi.check` generates a short answer to fixed input and returns `{models: [], respondingModel}` on success. The key stays private. Without a model the check still lists models.
- `titleWriter` chooses the default writer for session titles, branch names, commits, pull request text and dictation clean-up on this machine. Only a person can set it. `null` (or absent on older servers) uses the session's agent. `"api"` sends one request directly to `titleApi` without running an agent. Otherwise supply `agent` with `canWriteTitles` in `agents.list`, `model` and `thinkingLevel`. Either of the last two can be `null` for the adapter's choice; a level needs a model. Each job uses the choice when queued, without falling back if the operation is unavailable or fails. Text containing a session secret is not sent to a different writer.
- `newSessionAgent` is the agent and model that new sessions start with: `agent`, `model` or `null` for the agent's default, `thinkingLevel` or `null` for the model's default, and `fast`. A level or fast mode needs a model. `null` means that none is set. The server only keeps it: a client applies it when a person prepares a session or a schedule, and `sessions.start` still names its agent. The server does not check that the agent can run or lists the model, so a client does, and leaves the value as it is when they do not. An agent's change to it always requires confirmation.
- `worktreeFolder` is an absolute path of at most 4,096 bytes with no control character, or `null` for `worktrees` in the data folder. A change applies to new worktrees only.
- `projectsFolder` is an absolute path or one below the server's home folder beginning with `~/` or `~\`, of at most 4,096 bytes with no control character. `null` stands for `~/projects`. It is absent from older servers. It is for this computer only, and only a person can change it. See [Where projects come from](#where-projects-come-from).
- `branchPrefix` is at most 50 bytes that form a valid branch name with a slug after them, and may be empty.
- `branchNaming` is `prefix`, `semantic` or `custom`. With `prefix`, a formed name is `branchPrefix` and a short description, such as `whaleshark/add-search`. With `semantic`, it is the kind of work and a short description, such as `feat/add-search`. With `custom`, it is the whole name a model gives when it follows `branchInstructions`, at most 480 bytes with no control character except line feeds and tabs. With `custom` and no instructions, it is the description alone. An agent's change to `branchInstructions` always requires confirmation.
- `newSessionAgent`, `worktreeFolder`, `branchPrefix`, `branchNaming` and `branchInstructions` are absent from older servers.
- `gitTextStyle`, `gitTextRules`, `pullRequestTemplate` and `dropAgentCredit` come with `git-text-rules` and are absent from older servers. A client shows and sends each only for a server that gives it. An agent's change to any of them always requires confirmation.
  - `gitTextStyle` is `repository`, `conventional` or `custom`. With `repository`, `git.writeMessage` follows the earlier commits. With `conventional`, that message and the title of `pullRequests.generate` have the form `type: what it does` or `type(scope): what it does`. With `custom`, both methods follow `gitTextRules`, and without any text in them they write as with `repository`. A [choice of the project](#choices-of-a-project) counts first.
  - `gitTextRules` is at most 2,000 bytes with no control character except line feeds and tabs.
  - With `pullRequestTemplate`, `pullRequests.generate` fills in the template of the repository.
  - With `dropAgentCredit`, `forge.merge` and `forge.setAutoMerge` leave the lines that credit an agent out of the message of a merge or a squash.
- `displayName` is at most 64 characters with no control character and no white space at either end. Empty, or absent, means that it is not set. While it is set, the directory gives it as the `name` of the machine, and the change of the machine comes just before the change of the settings. It changes no host name, address, id or path. An agent's change to it always requires confirmation. A server that takes this setting gives its machine a `hostName` in the directory, and a client tells by that whether it can rename the machine.
- `displayIcon` is one of `server`, `cloud`, `desktop`, `laptop`, `mini-pc`, `workstation`, `linux`, `board` (a Raspberry Pi or other single-board computer) and `container`. Empty, or absent, means that it is not set. The directory gives it as the `icon` of the machine, in one change with `displayName` when both are set at once, just before the change of the settings. An agent's change to it always requires confirmation. A server that takes this setting gives its machine an `icon` in the directory, if only an empty one.
- Only a person can read or change `agentSettingsAccess` and `agentAnswerScope`. Both are optional on the wire. A missing or invalid stored value uses the default.
- With `agentSettingsAccess` set to `default`, agents cannot read or change the default permission mode, default project trust or the three subagent limits. With `widened`, agents can read them and propose changes. A person decides each proposal. Changes to the worktree folder, automatic sweep, automatic continuation and snoozing until reset always require confirmation.
- With `agentAnswerScope` set to `started` (the default), agents can answer or dismiss ordinary questions only in sessions they started directly. With `any`, they can do so in other sessions on this machine at or below their permission mode. Approvals, secrets, trust decisions and questions marked for a person still require a person.

## Settings that follow the person

Some settings of a server are the same on every computer of the person. `followedSettings` in `src/server-settings.ts` lists them:

- `newSessionAgent`, `branchPrefix`, `branchNaming`, `branchInstructions`, `titleInstructions`, `gitTextStyle`, `gitTextRules`, `pullRequestTemplate`, `dropAgentCredit`, `promptSuggestions`, `continueAfterLimit`, `snoozeUntilLimit`, `worktreeSweep`, `worktreeIdleDays` and `updateByItself`, each as one value.
- `priceOverrides` price by price, `modelAliases` by source model and agent, and `onlyModels` agent by agent.
- Of `agentDetails`, `name` and `colour` agent by agent. `removed` stays with the computer. The apps never give this setting the scope `here`.
- Of `agentPreferences`, only which models an agent shows: `hidden` and `order` agent by agent, and `added` model by model. `off`, `startWith` and `env` stay with the computer.

The [favorite models](#favorite-models) and the personal [word list](#dictation) follow too, entry by entry. Everything else stays with its computer: its name and icon, its folders, keys, and all that decides what an agent may do there.

- The server keeps each value with the settings that [follow the person](#keeping-settings-the-same), as `server.<setting>`, or `server.<setting>/<entry>` for each entry of a list. A removed entry is `null`, so it does not come back from a computer that still has it. The names are the app's to carry, not to read.
- The server stamps a change of its own with `by` set to `server-`, its id, `-` and 8 hexadecimal digits.
- When another computer's change arrives, the server checks it as it checks `settings.update`, uses it and changes its `settings` entity. A value it cannot use stays kept and is handed on, and the server uses the default. It never uses a kept value of a setting that is not in the list, whatever its name.
- `onlyHere` in the `settings` entity names the followed settings that have a value for this computer only. It is absent from older servers, whose settings do not follow. A change made elsewhere does not touch such a value.
- `settings.update` takes an optional `scope`, which a client sends only to a server that gives `onlyHere`:

| `scope`      | Meaning                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `everywhere` | It changes the value for every computer. A value for this computer only is dropped.                       |
| `here`       | The value is for this computer only.                                                                      |
| absent       | It changes the value for this computer only where there is one, and otherwise the one for every computer. |

- `settings.follow` takes `names` and goes back to the values for every computer. A name without a value for this computer only is ignored.
- An agent's change is always for its own computer only, with the confirmation it needs anyway.
- A value from before settings followed the person gets the lowest stamp once, unless it is the default. An app that hears such a value first gives it a stamp with `at` 0 and `count` 1 (`firstMetStamp`), so the computer it met first wins over one it meets later. It joins the heard spellings of a word that both have, and tells the person once which settings differed. It does the same when both have a stamp with `at` 0, as after two devices met their first computers apart.

## Settings an app keeps

`savedSettings` in `src/saved-settings.ts` lists every setting an app keeps for its person: its name, the values it allows, its default, and where it belongs.

| `belongs`    | Meaning                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------- |
| `device`     | It stays on the device, such as the size of the interface.                                          |
| `everywhere` | It follows the person to every device, see [Keeping settings the same](#keeping-settings-the-same). |

- A setting that `settings.update` changes belongs to a server, see [Settings](#settings), also when it [follows the person](#settings-that-follow-the-person). It is not in this list.
- A setting with `perComputer` has a value for each computer, such as the speech engine used there. The value of a setting whose `kind` is `computer` names one. Both name it by [the server's id](#the-servers-id), and by the app's own id of the connection for a server that has none.
- A value this version does not allow reads as the default. An app leaves it stored until the person changes that setting, because a newer version may know it.
- The web app stores each setting on its own, under `whaleshark.setting.<name>`, or `whaleshark.setting.<name>/<computer>` with `perComputer`, as `{"value": ..., "stamp": ...}`. A value without a stamp is one of the device, or was stored before there were stamps.
- The Android app still keeps its choices in its own form. Its `SavedSettingsTest` compares them with this list, and fails when a setting, a value or a default differs in a way it does not name.
- Drafts, caches, histories, the state of one session and the panes a window has open are not settings.

A new setting is one entry in the list and one row on a page:

```ts
"sidebar.compact": everywhere(yesNo(false)),
```

```tsx
const [compact, setCompact] = useSavedSetting("sidebar.compact");
<Switch checked={compact} onCheckedChange={setCompact} />;
```

An `everywhere` one is then kept the same on every device, with nothing more to do.

Earlier versions of the web app kept these choices under keys of their own. The app moves them over at its start, and leaves the earlier keys for somebody who goes back to an earlier version for a while. That version shows the choices as they were at the move. It notes what it moved under `whaleshark.settings-moved`, so a choice changed in the earlier version moves over at the next start of the newer one, setting by setting, and the others keep their newer value.

## Keeping settings the same

Every server keeps a copy of the settings whose `belongs` is `everywhere`, and of the settings of a server that [follow the person](#settings-that-follow-the-person). An app that connects compares its copy with the server's, and the newest change of each setting wins. An app that is connected to several servers so carries the changes between them. No server leads, and the servers do not talk to each other. A server that keeps a copy announces the feature `saved-settings`. An app shares nothing with any other.

A setting on the wire has a `name`, a `value` and a `stamp`. The name is the one in the list, with `/` and the computer behind it for one with `perComputer`.

| Field of `stamp` | Meaning                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| `at`             | When it was changed, in milliseconds since the epoch, by the clock of the device or one it saw ahead. |
| `count`          | Orders the changes made at one `at`.                                                                  |
| `by`             | The device and the window that made the change: 1 to 64 of `0-9`, `a-z` and `-`.                      |

- Stamps are ordered by `at`, then `count`, then `by`, so every device decides the same whatever the order it hears of changes.
- A change always gets a newer stamp than the value it replaces (`nextStamp`): the time now, or, when the stamp there is ahead of the clock, the same `at` with a higher `count`. A clock that is behind so does not lose changes.
- A stamp more than 24 hours ahead of the clock that reads it, `maxStampAheadMs`, counts as none. A clock that is years ahead so wins nowhere. A server refuses such a setting, and an app does not take it.
- A value without a stamp loses to any with one. When the server has none, the app sends it with the lowest stamp, whose `at` and `count` are 0. A value that was never changed, or that has no stamp and is the default, is not sent: a later version may have another default.
- The server is a keeper and judges nothing. It compares stamps, keeps names and values it does not know, and hands them on as they came. So does an app.
- `savedSettings.subscribe` gives everything the server keeps. Each later change by another connection or by the server itself follows as `savedSettings.changed`.
- `savedSettings.put` offers settings. Each is kept or refused by itself, with one of these reasons. The set is open.

| Reason      | Meaning                                                                                             |
| ----------- | --------------------------------------------------------------------------------------------------- |
| `older`     | The server has a newer change.                                                                      |
| `ahead`     | The stamp is too far ahead of the server's clock.                                                   |
| `too_large` | The name takes more than 256 bytes, or the value more than 32 KiB encoded.                          |
| `full`      | The server has no room: it keeps at most 4,000 settings, whose names and values take at most 1 MiB. |

- A value that names a computer by the app's own id of a connection stays on the device, since the id means nothing elsewhere. One that names it by [the server's id](#the-servers-id) is shared. An app without a connection to that computer keeps the value and says that it is not connected here.
- `sameEverywhere` is the person's switch, and stays on the device. While it is off the app sends and takes nothing.
- Only a connection reaches these methods. No agent tool reads or changes these settings, and no log holds their values.
- `src/settings-sync-examples.ts` has conflicts with their outcome, which every app is tested against.

## The person's computers

The apps keep a list of the person's computers, so that one added on a device shows on the others. Each computer is a [setting that belongs everywhere](#keeping-settings-the-same) named `computer.<the server's id>`, whose value is a `listedComputerSchema` of `src/computers.ts`, or `null` once the person forgot it. It travels and is stamped as any other setting, also through servers that do not know it.

- `computers.subscribe` gives what the server says about its own computer: id, name, icon, user, addresses, host keys, or `closed`, a line for the person when no other device can reach it. `computer` is `null` while the server cannot tell, and what is on the list then stays. An app puts it on the list only for a computer it is connected to, and stamps it with the time it saw a change.
- `computers.reached` tells the server an address from outside that it cannot see itself. The server lists it only when one of the `keys` shown there is its own.
- `computers.door` tells the server in the Linux of a Windows computer which addresses and port of Windows lead to it.
- The host keys on the list are a claim. A device trusts a key of a computer after the person compared the number of a [request](#asking-for-access) that covers it on both devices, or when the device knew that key already for that computer or its address from a connection of its own. It connects to nothing before that. From then on it accepts the keys it trusts and no other, also at a new address, and a change on the list neither replaces them nor adds to them.
- A person can also sign in by hand, as to any computer: the app shows the fingerprint, and stops when the key is not one of those on the list.
- An app brings a forgotten computer back only when its person connects to that computer again. An app whose `sameEverywhere` is off neither shows the list nor adds to it.

### Asking for access

A device without access asks the devices that have it. The servers it is connected to only carry the request, and any of them may be dishonest. So both ends compute a six-digit number, and the person compares the two. The texts, hashes and number are in `src/access.ts`, with cases for both apps in `src/access-examples.ts`.

1. The asking device draws 32 random bytes and builds its `opening`: these, its public key, its name, and the id and host keys of each computer it asks for, as the list has them. It sends only the `commitment`, the SHA-256 of the opening, with `access.ask`.
2. A device connected to one of these computers draws 32 random bytes of its own. It gives them to each such computer with `access.agree`. The first value given for a commitment stands there, so all devices show the same number. It passes the value on with `access.offer`.
3. The asking device takes the first value offered, and no other. It then shows its opening and that value with `access.open`.
4. The other device checks the opening against the commitment, the value against the one that stands at each computer, and the host keys against those the computer itself tells. It answers for the computers where all of this holds, and refuses by itself with the reason `other-key` when the host keys differ.
5. Both show the first four bytes, as a big-endian number modulo 1,000,000, of the SHA-256 of the value and the opening.
6. After the person said yes, the device lets the key in with `phones.letIn` at each computer, through its own connections, and tells the outcome with `access.answer`.
7. The asking device then asks its person whether the other device shows the same number. After a yes it trusts the host keys of the computers that it asked for and that were let in, and connects. After a no, or without an answer within five minutes, or when the connection that told the outcome ends, it trusts and connects to nothing. An outcome that comes before it showed a number counts for nothing.

The asking device is bound to its key before it sees the other's value, and the other's value is fixed before it sees the opening. So one in the middle has one try at a number, by chance one in a million. An app takes part in at most 8 requests within five minutes. A request lives for five minutes and no longer than the connection that made it, and at most 4 wait at a server. Agents have no tool for any of this.

## The hub

The hub is one of the person's computers that collects the notices of the others, so that a phone hears of all of them over one connection. It is the normal server with one more role. The setting `hub.computer`, which [belongs everywhere](#keeping-settings-the-same), holds the id of its server, or `null`. Each server reads its own part from its own copy: it is the hub, it hands its notices to the hub, or it does nothing. A server that knows this announces the feature `hub`. One that does not keeps the setting as it came.

### Joining

An app that is connected to a computer and to the hub joins the two. It does so only for a hub that its person chose or confirmed on that app, because any server that keeps the settings could write another id there.

1. `hub.key` asks the computer for the public half of its key for this hub. The private half stays in the data folder of that computer and is never sent.
2. `hub.admit` gives that key to the hub. The hub adds a line for it to `~/.ssh/authorized_keys`, checks that its SSH server takes the key, and answers with its user and addresses. With `failed` it says why it could not, in words for a person. With `waitMs` beside them, the reason passes by itself: the app asks again after that time, and says that it waits.
3. `hub.join` tells the computer how to reach the hub. `hostKeys` are only the keys that this app verified and pinned itself, never the ones on the list of computers, which are a claim. When the hub is the computer that the app runs on, these are the keys its own server gives over the local socket. The computer then tries the way at once, and accepts no other key there.

The app puts the address it uses itself first. A later `hub.join` puts its addresses before the ones that are known, of which at most 8 stay, and replaces the host keys.

`hub.remove` makes the hub take nothing more from a computer, at once, also over a connection that is open. The hub remembers it, also while it is not the hub, and answers `removed` to `hub.admit` until a person adds the computer `again`. A person who deletes the line of a computer by hand removed it too.

When the setting changes, each server cleans up by itself once it hears of it. A computer deletes its key, and the old hub its lines, computers and notices. `problem` says what the old hub could not remove.

### Devices of the hub

Use these calls only with `hub-devices`. Check both the hub and the computer before offering **Let in the devices of my hub**. Without it, use the ordinary [access request](#the-persons-computers) for each computer. The switch starts off. It belongs only to the computer where the client calls the method. Never send it through saved settings or infer it from the chosen hub, other switches or another device.

#### Approving and removing

- On the hub, call `hub.approveDevice` only when a person approves that particular key. The connection must have come in on a device line Whaleshark wrote that is still there. A local connection, a handwritten SSH line and `phones.introduce` do not qualify. The caller need not already be on the hub list. A known device, even one paired with a code, does not join the list automatically.
- Send `key` as in `phones.letIn` (the 32 public bytes of an Ed25519 key in padded base64), `name` as 1 through 64 visible characters on one line without surrounding blanks, `device` as `phone` or `computer`, and `by` as the approving app's id (12 lowercase hex digits). The hub lets the key in locally, records those fields with `at` in milliseconds since the Unix epoch and returns `{seq}`. Approving again replaces the entry and clears any removal of that key. The list and each computer's own device lines have separate limits of 32. An existing line keeps its id and name.
- Any client connected to the hub may call `hub.removeDevice` with `{key}`, even for a key outside the list. It returns `{seq,keyElsewhere}`. The hub and each computer with the switch on remove **all** Whaleshark device lines for the key, including independent ones, and end their connections as for `phones.remove`. A client removing itself may lose the connection before the reply. Check the list from another device. A handwritten line stays. `keyElsewhere` says one exists on the hub.
- A removal stays until another explicit hub approval. While it applies, `phones.letIn` and code pairing cannot add that key again. Local `phones.remove` alone does not change the hub list. Use the hub call for removal everywhere.

#### Reading the state

Call `hub.devices` with `{}` on each computer. It returns a snapshot. Read it again after a change and every few seconds while waiting for progress. There is no subscription.

- `enabledFor` is the chosen hub's server id when switched on here, otherwise `null`. `affected` lists only local lines supplied by the hub, each with `key`, `name` and a boolean `connected`. An optional `problem` gives a reason for a person, up to 1000 characters.
- Only the hub also gives `list`, with `hub` (its id), `seq` (a nonnegative safe integer starting at zero), `devices` (the approvals above) and `removed` (each with `key` and its removal `seq`). Each approval or removal advances the number. Keep numbers separate by hub id.
- `computers` is empty away from the hub. At the hub it has one entry per joined computer. Check `on` first. It is the last reported switch value or `null` before the first report. Only `true` takes part. Match `computer` to a member of `hub.subscribe` for its name. For a removal numbered N, `applied >= N` confirms the removal. Otherwise show “still to do on moon”, even if the computer is away. A missing report is no confirmation. `elsewhere` lists removed keys also found on handwritten lines there. Show these separately even after confirmation. A report can also have `problem`, for example when new devices would exceed the local limit.

#### Switching and leaving

Call `hub.switchDevices` on the joined computer with `{hub,on:true}` for the chosen hub id. Another hub or a computer that has no way to the hub yet is refused. Calls return `{done,affected}`. A successful switch is local and immediate. Delivery follows over SSH.

Before switching off, changing or turning off the hub, or calling `hub.remove`, ask each affected computer with `{hub,on:false}` using the old hub id. Include the hub itself when it stops being the hub. With no affected lines this completes immediately. With any, `done:false` previews them and changes nothing. Show the names, flag this app's own key and ask which to keep. Repeat with `keep` containing those public keys (at most 32). An explicit empty array drops them all. A call dropping its own line must first receive the preview on the same connection, even if it sent `keep` straight away. Kept lines become ordinary local lines. The result has `done:true` and the affected lines from before the change. Dropping the caller can end the connection.

When a computer learns of a different hub or no hub through `hub.computer`, or its membership ends, it clears the switch and cleans up unkept lines itself. If the setting would drop the very device offering it, `savedSettings.put` refuses that setting and names the devices. Complete the local choice first and offer the setting again. The former hub clears approvals when it steps down. Removal records and sequence numbers survive.

#### Connecting from an approved device

Only a connection on a Whaleshark line whose key is on the active list may ask the hub for `hub.deviceComputers` with `{}`. Each entry in the returned `computers` array is the last non-null `computer` from [`computers.subscribe`](#the-persons-computers) reported by an opted-in member, including `hostKeys`. A description may be old or missing. **Use these keys only for a computer for which the app has no pinned host key. If known keys differ, refuse the connection.** Never replace a pin from this reply. Require a host key before connecting and check what SSH presents, including through the hub.

A call that requires the hub, a particular line or room for another device fails with `notAllowed` when the condition does not hold. Invalid fields fail normal request validation.

#### Between servers

A switched-on computer checks immediately on joining or restarting and three seconds after a successful exchange. After a failure it waits three seconds, then doubles the wait after each further failure up to one minute. A successful exchange, joining again, choosing a hub or changing the switch resets the delay. The computer uses its existing restricted `hub-take` line with `{"notices":[],"devices":report}`. The program supplies the member id as usual. The report has `on`, optional boolean `wait`, `applied` (the latest sequence whose removals finished), `elsewhere`, optional `problem` and `description` (its own listed computer or `null`). The hub checks the description id against the member. With `wait:true` and the current sequence on an active switch, the hub holds the reply until a change or 25 seconds, whichever comes first. A final report with `on:false` withdraws the description. The hub returns the full list in `devices` of a `taken` reply. The program prints `WHALESHARK-HUB-DEVICES 1 ` followed by the list as one JSON line before the usual status line.

The computer remembers the highest list on disk before applying removals, then adds devices through the same path as `phones.letIn`. It ignores lower numbers and replies for another hub. It retries after interruptions. A refusal of its member key or `gone` ends membership here. An absent or unreadable list never grants access. Device exchanges are separate from normal notice batches so an older program can refuse the extra field without losing notices. The restricted device lines use the existing format, so an earlier server can still list and remove them with `phones.remove`.

### Handing over

The line of a computer lets its key run one program, `hub-take`, with the id of that line. It has no shell, forwarding or terminal. Unless it was asked for [the MCP servers](#mcp-servers-on-the-hub) or [the way through the hub](#reaching-computers-through-the-hub), the program ignores the command, reads one line `{"notices":[…]}` (optionally with [`devices`](#devices-of-the-hub)) of at most 256 KiB, gives it to the server with `hub.take`, and prints one line: `WHALESHARK-HUB 1` and `taken`, `gone`, `not-running`, `busy` or `invalid`. It is `busy` when four of these programs already run for that line. The hub knows the sender by the id from the line and by nothing in the message.

A notice is a [notification](#session-notifications) with a `title`, a `project` and a `text`, each one line of visible text and each absent when there is none. For a session of a [mission](#missions) the `title` is that of the mission, and for one of a part the `text` begins with the title of the thread, a colon and a space. The `project` is always the folder, which a phone may show while it is locked. The hub keeps a notice [about guests](#notifications-about-guests) of another computer only when it is about a [loan](#sessions-of-other-computers) of that computer that a link of the hub uses. It keeps one for each loan, and writes the `title` and the `text` itself, from its own link. A notice [about a change](#notifications-about-changes) it keeps as it came, but not one with the cause `mcp-shared`, because the hub makes that one itself. An ended notice has the `id`, the `session` or `schedule`, and `ended`: that session or automation has nothing left to tell.

- A computer connects when it has something, and once after it joined or started. When that fails it tries again after 5 seconds and then with growing pauses, at most 30 minutes.
- It drops what it could not hand over within a day. A notice that was over before it left is never sent.
- The hub keeps the last notice about each session or automation for a day, and of each computer at most 100 notices and 128 KiB. Past that the computer loses its oldest.
- The hub leaves out a notice it cannot read and keeps the others.
- At most 32 computers join a hub.

### MCP servers on the hub

An MCP server of the hub's own list can also be for the other computers. It stays an ordinary entry of that list, with its key and its sign-in, so a client that knows nothing of this shows it as a server of that computer. That it runs for others is a mark beside it, which `mcp` in the state of `hub.subscribe` gives: `computers` holds the ids of those that may use it, or `null` for every one that joined, and `uses` when each last called a tool.

- `hub.mcpAdd` adds a server and the mark in one step. With `moved` it was on the list of another computer. An address that means that computer itself, such as `localhost`, is then refused, because on the hub it would lead to the hub.
- `hub.mcpShare` sets the mark, or changes `computers`. A name has at most 28 characters, because agents see it with `hub-` in front. No server of a list gets a new name that begins with `hub-`. Both take `by`, see [Notifications about changes](#notifications-about-changes).
- `hub.mcpKeep` takes the mark away. The server stays the hub's own.
- When the computer stops being the hub, all marks end and running calls stop. `mcpBefore` names the servers until a person shares or keeps each of them.
- A computer that is removed also leaves every list of chosen computers.

A computer asks its key's program for exactly `hub-mcp`. The program prints `WHALESHARK-HUB 1 open`, names its line to the server on the socket `hub.sock` in the data folder, and then passes bytes on. That socket understands only the requests below, never the methods of this protocol. An earlier hub answers `invalid`.

Both sides send one JSON object on each line. The hub starts with the servers this computer may use and sends them again after each change: `{"is":"servers","servers":[{"id","name","status"}]}`.

| The computer sends                                         | The hub answers                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------- |
| `{"do":"tools","id","session","server"}`                   | `{"is":"tools","id","result":{"tools":[…]}}`                  |
| `{"do":"call","id","session","server","tool","arguments"}` | `{"is":"result","id","result"}`, as the server gave it        |
| `{"do":"cancel","id"}`                                     | Nothing, and nothing more for that `id`                       |
| `{"do":"end","session"}`                                   | Nothing. It ends the sessions at the servers with this number |

- `{"is":"failed","id","message"}` comes in place of an answer. A server that does not exist and one this computer may not use give the same message.
- Requests with one `session` number share a session at a server. The hub ends one that was not used for 30 minutes.
- A line that is not one of these requests, has another field, is over 256 KiB or uses the `id` of a call that still runs ends the connection.
- For each computer the hub keeps one connection, 8 calls at once, 16 sessions, 8 programs and 8 MiB that wait. An answer has at most 4 MiB, a server 30 seconds to start and 5 minutes to answer. 32 programs run for all computers together.
- The hub passes on tools only. It refuses questions from a server, and offers no prompts and no resources.
- A program runs in an empty folder of its own, with the environment of the account and what its entry says.

#### On a computer that joined

A server announces `hub-mcp` when it can use the servers of its hub, and offer its own as the hub. `mcpHere` in the state of `hub.subscribe` gives what this computer may use, as the hub last said. It is absent on the hub itself and without a hub.

- A session gets each server under its name with `hub-` in front, when it starts. A start waits up to 3 seconds for the hub. Without the hub the session starts without these servers, and has one notice that names them.
- `taken`: a server of this computer has or had the name, or one that an agent may take for it. The one on the hub is then left out here, because an agent may remember that a person allowed the tools of that name.
- `hub.mcpLeaveOut` leaves a server out for the computer, a project or an agent. It also ends in sessions that run.
- `hub.mcpMove` says that a server on the hub takes the place of one of this computer. The computer waits until the one on the hub gives it its tools, and then switches its own off. `moved` keeps both ids until the own one is switched on again, or the one on the hub is gone.
- `state` is `old` when the hub does not know the word `hub-mcp`, with a sentence about updating. The computer sends `{"do":"end","session":0}` first, because an earlier hub answers only once it has read a line.
- When another hub is chosen, all of this starts empty.

### Reaching computers through the hub

A device that cannot reach a computer itself can reach it through the hub. The hub passes bytes between the device and the SSH server of that computer. The device signs in there with its own key and checks the host key as always, inside these bytes. `hub-reach` says that a server can do this, as the hub or as a computer.

It is off until a person switches it on. `hub.reach` with `on: true` does that at the hub for all computers, and at each computer for that one. Both have to be on. A client sends it to a server only when its person chose this on that client. The settings `hub.reach` and `hub.reachOut`, the ids of the computers left out, [belong everywhere](#keeping-settings-the-same). A server ends its part when these settings say so, and never begins it because of them. Its part also ends when another hub is chosen.

A client of the hub opens a stream with `open-computer`, see [Session port forward streams](#session-port-forward-streams). It names a computer and nothing else. The refusals are `forwarding_disabled` when this is off or the computer is left out, `not_found` for one that did not join, `offline` for one without a line now, `limit_reached`, `timed_out` and `connect_failed`.

In the state of `hub.subscribe`, `reach` is on the hub: whether it is `on`, and the `computers` that can be reached now. `reachHere` is on a computer that joined: `on`, `state`, and `message` with what helps. `no-ssh` means that the computer has no SSH server, so it cannot be reached like this. `old` means that the hub needs an update.

A computer keeps one line to its hub for this. It asks its key's program for exactly `hub-reach`, and sends the line `{"reach":1}`, where 1 is the version of what follows. The program prints `WHALESHARK-HUB 1 open` and passes bytes on to the socket `reach.sock` in the data folder. Then each side sends the [preamble](#the-stream) and frames:

- Kind `0x01` is a JSON object. The hub sends `{"type":"ready"}`, or `{"type":"closed","reason":…}` with `off` or `version` and ends the line. The computer may send `{"type":"there"}`, which the hub answers with `{"type":"here"}`.
- Kinds `0x03` and `0x04` are the streams of [Session port forward streams](#session-port-forward-streams). Only the hub opens one, with `{"type":"open-ssh","stream":…}`. It has no other field. The computer itself decides that it leads to its own SSH server, at the port at which devices know it.
- Everything else ends the line, on both sides. A computer that sends an `open-ssh` or `open-computer` loses its line without an answer.

Rules:

- The hub leads at most 16 streams at once to one computer and 64 in all. A computer takes at most 20 new ones in a minute, and counts them itself.
- A computer has 10 seconds to connect to its SSH server. The hub gives up after 12.
- A slow reader makes its own stream wait and no other. The hub holds at most 256 KiB of a stream for each direction.
- A computer asks a hub that is quiet for a minute whether it is there, and takes it for gone after 15 seconds. The hub takes a computer for gone after two and a half minutes without a word.
- The computer opens the line again by itself, after pauses that grow from seconds to about 5 minutes, and at once after a sleep or on another network. After an answer that only a person can change, it waits about half an hour.
- A newer line of the same computer takes the place of the one before.

The SSH server of the computer sees these connections come from the computer itself, `127.0.0.1`, so its rules by address do not see the real device.

### Following

`hub.follow` gives what the hub keeps, in the order of `seq`, and sends each later notice as `hub.notices`. A phone that comes back gives the `epoch` and the last `seq` it has, and gets what is newer. The `epoch` changes when the server starts, and the phone then gets everything that is kept. So a phone tells notices apart by their `id`, which is the same in `notifications.sent` of the computer itself. A `needs-you` notice only says that there is a request. The phone connects to that computer to read and answer it.

### What the hub can do

Someone who controls the hub can read these notices, hold them back and invent some. With [hub devices](#devices-of-the-hub) enabled, they or one approved device can let further devices in on the computers that opted in. With it off, being the hub gives them no login there. Where [the way through the hub](#reaching-computers-through-the-hub) is on, they can also connect to the SSH servers of these computers, where they still need a key or a password, see which device talks to which computer, when and how much, and cut that off. They cannot read or change it. They also see what is sent to and returned by the MCP servers that run on it. A computer that joined can hand over notices as itself and use the MCP servers it may use, and request the device list for itself. It can offer itself to devices, but it cannot open a stream to another computer or learn which others joined.

## Webhooks

With the `webhooks` feature a person can start a session on the hub by sending a signed HTTP POST. Read `webhooks.status` and `webhooks.list` again when the directory entry of kind `webhooks` and id `machine` changes its `revision`. The entry carries no delivery data.

- `webhooks.status` gives `on` only while the receiver works. `closed` explains why this computer cannot receive. `outside` shows progress as for [guests from outside](#guests-from-outside).
- `webhooks.set` saves the switch and who can reach it, `here`, `network` or `anyone`. The first enabled webhook starts the receiver. For `outside.confirm`, ask the person before repeating the choice with that public name as `name`. A stale name gives `conflict`. Forgetting the device at guest links stops webhooks too.
- `webhooks.create` takes `name` (60 characters), `project` (a Git folder on the hub), `prompt` (8,000 characters), `agent`, `mode` (`ask`, `accept-edits` or `auto`) and `sender` (`github` or `other`). Optional fields are `enabled` (false), `model`, `thinkingLevel`, `filter` and `perHour` (1 to 60, default 10). Each run gets a fresh worktree. There can be 20 webhooks.
- `webhooks.list` gives each definition with its `id`, `createdAt`, `updatedAt`, `wrongSignatures` count and `address`, null until it works. Use `updatedAt` as `ifUpdatedAt` for `webhooks.update`. A stale value gives `conflict`. Only `webhooks.create` and `webhooks.newSecret` give the secret, once. A new one replaces the old immediately.
- `webhooks.deliveries` gives up to 100 deliveries from the last 30 days. A delivery has `id`, `at`, `deliveryId`, `event`, `bytes`, `outcome` and `kept`. A started delivery names its `session`, a failed one gives a `reason`. Bodies over 256 KiB get HTTP 413. The receiver checks one such body at a time, up to 25 MiB, and records `too-large` only for a complete, correctly signed body. Larger bodies leave no history. A body has 30 seconds to arrive. Only signed bodies up to 64 KiB can be kept. When `kept` is true and the delivery has finished, `webhooks.again` requests a fresh run immediately, subject to the hourly limit. `webhooks.delete` removes the webhook and its history.

### Grouping, details and samples

Use these extensions only when both sides announce `webhook-deliveries` alongside `webhooks`. Without it, the hub omits grouping, filtered reasons and rows with new outcomes. Older apps can still update other settings. Both new calls require a person connected to the hub.

- Definitions, `webhooks.create` and `webhooks.update` accept optional `coalesce`, either null or `{ path, seconds }`. Omission means off at creation and preserves the setting on update. Null clears it. Use the same dotted body path as a condition and an integer from 10 to 3600 seconds. Editors suggest 120. Updates still require `ifUpdatedAt`.
- After validation, duplicate checking and filtering, the first matching scalar reserves a run until the fixed deadline. Group by webhook and exact JSON scalar, preserving numeric digits and type. Missing, blank, null and compound values bypass grouping. Each accepted ID counts as seen immediately. Only the latest delivery before the deadline supplies the job. A delivery at the deadline starts another window.
- In `webhooks.deliveries`, `waiting` requires `dueAt` in Unix milliseconds. A replaced receipt becomes `superseded` with `replacedBy` equal to the new receipt id. A `filtered` receipt can include a `reason` naming the event rule or first failing condition. Refresh history and the open receipt on each directory revision.
- `webhooks.delivery({ id, delivery })` uses the same ids as `webhooks.again`. It returns the receipt as `delivery`, plus nullable `headers` (string map), `body` (received UTF-8 text) and `prompt` (exact sent message). Only the sender’s event, delivery ID and timestamp headers are retained, with lowercase keys. Unavailable data is null. Read on demand and display as plain text. Wrong signatures leave only a count.
- `webhooks.preview({ id, event, body })` accepts a nullable event name and up to 256 KiB of JSON text. Invalid JSON gives `invalid_params`. The result gives `matches` and nullable strings `reason`, `group` and `prompt`. A mismatch gives the reason. A match gives the proposed message and, for a wait, the group value as text. Each preparation marks up to 32 KiB of external data with fresh boundaries and warns of truncation. Preview creates no session, receipt, reservation or outbound request.

## Guests

A guest watches one session in a browser, with a link that a person made. The server that is the [hub](#the-hub) serves the page. Every other server refuses.

- `guests.subscribe` gives the state, and sends each later one as `guests.changed`. `on` says whether links can be made. `closed` says in words for the person why they cannot be switched on here: the server is not the hub, or the computer cannot keep the page for guests away from everything else. `links` holds the links that work, at most 10.
- `guests.switch` turns guest links on or off. Turning them off stops every link. So does choosing another hub or none.
- `guests.make` makes a link to a session. `name` is for the person alone, at most 60 characters, and only one link at a time has it. `scope` is `all`, the whole session, or `new`, only what comes from now on. `lasts` is `hour`, `day` or `week`, and a day when it is left out. `suggest` lets the guest send suggestions. `files` is for a later version, and a server refuses it with `not_allowed`. The reply holds the `link` and its `address`. The address holds the secret, and the server cannot give it again.
- The page opens the link only when the guest presses "Watch", so a program that looks at links for somebody does not use it up. From then on the link works in that browser alone. The browser keeps a key of its own for it, and forgets it when the link ends. The page sets no cookies.
- A link works under the one address that it was made for, and ends for good when the page gets another one.
- `guests.renew` stops a link and makes a new one for the same guest, with the same choices and the full time.
- `guests.stop` ends a link at once, with what its open pages show. A link also ends when its time is over and when its session is archived or removed. A link that ended is gone from `links`.
- `guests.closeSuggestion` closes the suggestion of a link once the person took it over or does not want it.

A link has an `id`, its `session`, `name`, `scope`, `lasts` and `suggest`, and:

| Field        | Value                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `madeAt`     | When it was made.                                                                                                        |
| `until`      | When it ends. A restart of the server does not change it. When the clock of the computer is set back, it moves back too. |
| `openedAt`   | When a browser opened it, or `null`. No other browser can from then on.                                                  |
| `lastSeenAt` | When a page of it was last open, or `null`.                                                                              |
| `watching`   | How many pages show it now, at most 3.                                                                                   |
| `problem`    | Why guests cannot be served now, in words for the person. Absent while they can.                                         |
| `suggestion` | What the guest suggests: `id`, `text` of at most 4,000 characters and `at`. Absent while there is none.                  |

One suggestion of a link waits at a time, and a guest can send 20 in an hour. A suggestion is no message of the session, and no agent sees it. An app shows it as the words of a stranger.

`guests.make` and `guests.renew` fail with `limit_reached` when there are 10 links, `conflict` when the guest has one, and `failed` with the reason when the page cannot be served.

The guest sees the title, the messages of the person, the answers of the agent, and each step as one line in fixed words. The server leaves out what commands print, what files hold, reasoning, usage, attachments, visuals, questions with their details, paths outside the project and the names of computers. It hides the secrets that it can recognise. That is a help and not a promise, and an app says so where a link is made, with `guestHidingText`.

Only a person changes links. No tool of an agent does, and no automation.

### Guests from outside

Without a choice of the person, links work on the computer of the hub alone. Where the `guests-outside` feature is in use, the state has `outside`, and the person can let guests in through Tailscale. The hub then runs a program that joins the person's Tailscale network as a device of its own. The computer's own Tailscale is not used and not changed.

- `guests.outside` chooses whom the links are for: `here`, this computer alone, `network`, the people in the person's Tailscale network, or `anyone` with the link. It fails with `not_allowed` where links are switched off, except for `here`. With `forget`, which goes with `here` alone, the computer also signs out of Tailscale and deletes the key of the device.
- When the state has `confirm`, the person is asked whether that name may be public. The client calls `guests.outside` again with it as `name`. It fails with `conflict` when the name is another one by now.
- `guests.lookAgain` tries once more what waits or stopped. It is also what signs in again after the sign-in ended: the server never does that by itself.
- `guests.make` and `guests.renew` give an address with the public name once guests are let in. They fail with `failed` and the reason while people outside are to be let in and cannot be yet.
- Links end for good when the address that they were made for changes.
- Switching links off, choosing another hub or none also chooses `here`.

| Field      | Value                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `to`       | The choice: `here`, `network` or `anyone`.                                                               |
| `is`       | See below.                                                                                               |
| `text`     | What happens or what the person has to do, in words for the person. Absent when there is nothing to say. |
| `link`     | The page of Tailscale on which the person does it. A client opens only this one, and shows it as it is.  |
| `confirm`  | The name that the person is asked to agree to.                                                           |
| `name`     | The name that the person agreed to.                                                                      |
| `notes`    | At most 5 things to know meanwhile, each with its `text` and `act`: whether the person has to do it.     |
| `signedIn` | Whether the computer holds a sign-in to Tailscale, which `forget` ends.                                  |

| `is`      | Meaning                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------- |
| `off`     | Nobody outside is let in.                                                                                |
| `ready`   | It opens when a link is made. An hour after the last link ended it closes and is `ready` again.          |
| `busy`    | It goes on by itself.                                                                                    |
| `step`    | It waits for the person. `text` says what to do, with `link` or `confirm`. It notices when that is done. |
| `on`      | Guests are let in, and the server found the right page behind the name.                                  |
| `stopped` | It goes on only after `guests.lookAgain`. `text` says why it stopped.                                    |

The words come from the server and never from Tailscale. Only a person makes this choice, as with links.

### Sessions of other computers

A guest can also watch a session of a computer that joined the hub. That computer lends the session: the app is connected to it, and the hub can never ask for a session that was not lent.

- `guests.lend` at the computer makes a loan of one session, with `name`, `scope` and `lasts` as in `guests.make`. Nothing leaves the computer yet. A loan that no link uses within five minutes ends. With `renews`, the id of a loan of the same session, "from now on" goes on from where that one began.
- `guests.make` at the hub, with `from`, makes the link. `from` holds the server's id of the `computer` and the `loan`, and the other params are the ones the session was lent with. The hub waits up to 15 seconds for the first copy, and fails with `failed` and the reason when there is none. A loan is for one link.
- `guests.renew` of such a link needs another loan of the same session as `loan`.
- `guests.takeBack` at the computer ends the loan and its link. So does `guests.stop` at the hub. The computer ends its loans by itself when their time is over, when the session is archived or removed, and when another hub or none is chosen.
- When the hub cannot be reached, `guests.takeBack` still ends the loan at once: the computer sends nothing more of it. The link stands at the hub with the last copy, marked as not live, and ends once the computer reaches the hub again. `guests.stop` at the hub ends it at once.
- The hub ends the link itself when its time is over, and when the computer was away for 24 hours without a break. That is counted by the clock, also while the hub sleeps or is off. The times of links and loans move back with a clock that is set back, so nothing lasts longer.

`loans` in the state of the computer holds what it lends, at most 20: `id`, `session`, `name`, `scope`, `lasts`, `until`, `used`, `watching` and, while the hub cannot be reached, `problem`. The link at the hub has the same `from`, and a `problem` while its computer is away. The guest then reads that the page is not live now.

While a computer lends something it keeps one line to its hub. It asks its key's program for exactly `hub-guests`, and sends the line `{"loans":1}`, where 1 is the version of what follows. The program prints `WHALESHARK-HUB 1 open` and passes bytes on to the socket `guests.sock` in the data folder. Then each side sends lines of JSON, of at most 385 KiB, and ends the line at the first one that is anything else than this:

| Line                                                                       | From         | Meaning                                                                                                                                                   |
| -------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `do: "want"`, `loans`                                                      | The hub      | Every loan of the computer that a link uses, each with its id as `loan` and how many are `watching`. A loan that was used and is not there any more ends. |
| `is: "copy"`, `loan`, `session`, `scope`, `lasts`, `left`, `name`, `title` | The computer | Begins the copy of a loan. `left` is its time in milliseconds. `name` is another one when the items are numbered anew.                                    |
| `is: "items"`, `loan`, `items`, `first`                                    | The computer | Lines of the copy, each with its place `n`, `kind`, `text`, `state` and maybe `cut`. Every one before the place `first` is gone.                          |
| `is: "copied"`, `loan`                                                     | The computer | The hub has everything that there was at the start of the copy.                                                                                           |
| `is: "title"`, `loan`, `title`                                             | The computer | The session has another title.                                                                                                                            |
| `is: "over"`, `loan`                                                       | The computer | It does not lend this, or not any more.                                                                                                                   |
| `is: "here"`                                                               | The computer | Sent every 20 seconds. The hub ends a line on which nothing comes for a minute.                                                                           |

The hub can name a loan and nothing else: neither a session nor a time. It takes 4 MiB at once of a computer and 512 KiB in each second after that, and leaves the rest unread. A new line counts as 64 KiB. The hub reads five new lines of a computer at once, and after them one in five seconds.

The computer makes the copy that a guest may see and hides what it recognises before anything leaves. The hub takes the copy as text of a stranger, hides what it recognises itself, and keeps it in memory only.

## Favorite models

The models people starred are one list, which every client of a server shares and which [follows the person](#settings-that-follow-the-person) to their other computers. A server that has them announces the feature `favorites`. Against any other, a client keeps its own list.

The list is one entity of the kind `favorites`, with the id `machine`. Its `data` has `models`, a list in the order the models were starred in, empty at first:

| Field      | Meaning                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| `agent`    | The agent's id, as in `agents.list`.                                                                         |
| `model`    | The model's id, 1 to 100 printable ASCII characters other than a space, `"` and `\`.                         |
| `name`     | The model's name, 1 to 200 characters. A client shows it while the agent's list of models is not loaded.     |
| `provider` | The name of the API provider the agent runs the model through, 1 to 200 characters. Absent when it has none. |

- `favorites.add` takes these four fields and puts the model at the end. `favorites.remove` takes `agent` and `model`. Both reply with an empty object. `agent` and `model` together name an entry.
- A change is one directory change, made before the reply, so every client sees it as `directory.changed`. Adding a model that is there and removing one that is not both succeed and change nothing: the entry that is there keeps its place, `name` and `provider`.
- A client adds and removes one model at a time and never sends the whole list, so two clients do not undo each other.
- The list holds at most 50 models, `maxFavoriteModels`, and its `data` takes at most 8 KiB encoded, `maxFavoritesBytes`. A model past either fails with `limit_reached`. Params out of these bounds fail with `invalid_params`, and text that holds a token of the server with `not_allowed`.
- The server does not check that it offers the agent or that the agent lists the model. A client keeps an entry it cannot run now.

## Timeline items

A session's timeline is a list of items. Every item has these fields:

| Field  | Meaning                                                                                                  |
| ------ | -------------------------------------------------------------------------------------------------------- |
| `id`   | A string of 1 to 100 characters, made by the server, unique within its session.                          |
| `seq`  | The session's sequence number when the item was added. It places the item, which never moves.            |
| `rev`  | The session's sequence number when this version was written. The first version has `rev` equal to `seq`. |
| `time` | When the item was added, in milliseconds since the epoch.                                                |
| `kind` | One of the kinds below.                                                                                  |

An item is never removed, and its `seq` never changes. A newer version of it has a higher `rev`, and the higher `rev` wins.

| `kind`       | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user`       | `text`: empty when the message holds only attachments. `attachments`: present only when the message has at least one, as in [Attachments](#attachments), in the order sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `agent`      | `author`: the agent's display name. `model`: a model label, or `null`. `text`. `streaming`: a boolean.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `thinking`   | `text`: the agent's thinking, as it reports it. `streaming`: a boolean.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tool`       | `tool`: an object described below. `status`: `running`, `done`, `failed`, `declined` or `cancelled`. `duration`: how long it ran, in milliseconds, without the time it waited for an approval, once it is no longer running, or `null`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `turn-end`   | `outcome`: `stopped`, `interrupted` or `failed`. `error`: a string, present only when `outcome` is `failed`. `signedOut`: present only on a turn that failed because no one is signed in to the agent; `error` then says so, and its `words` is what the agent itself said, or `null`. `untrusted`: `true`, present only on a turn that failed because the agent does not run in a project that is not trusted. `why`: one plain sentence that says why the turn failed, present only when the server can tell. `stoppedBy`: an open word of 1 to 32 lower-case letters and hyphens, present only when `outcome` is `stopped` and something other than the person stopped the turn. `pause` when its [mission](#missions) was paused, `restart` when the person restarted the coordinator. Read a word you do not know as absent. |
| `subagent`   | `name` (1–100 characters or null), `description` (up to 1,000), `depth` (1–16 or null), `status` (running, done, failed or stopped) and `duration` in milliseconds or null. `progress` is null or has counts `tokens` and `toolUses` and nullable `lastTool` (200) and `summary` (400). `result` is null or a report of up to 16,000 characters. `resultCut` says whether it was shortened. Only a failure has `error` (up to 1,000).                                                                                                                                                                                                                                                                                                                                                                                             |
| `compaction` | `trigger`: `manual`, when the user asked for it, or `auto`, when the agent did it on its own. `status`: `running`, `done`, `failed` or `cancelled`. `tokensBefore` and `tokensAfter`: how many tokens the conversation held before and after, each an integer or `null`. `error`: a text for people of 1 to 4,000 characters, present only when `status` is `failed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `page`       | `page` is the page id. The item also holds the page's `title`, `size` and `removed` flag. See [Pages](#pages).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `build`      | `build`: the id of a build that the agent offers. `name` and `about`: one line each for people. `platform`: `android` or `ios`. `app`: the name of the app in its system. `size` in bytes. `state`: `ready`, `replaced` or `gone`. See [Builds to try](#builds-to-try).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `proof`      | `proof`: the id of finished work that the agent shows. `title`: what it is, 1 to 80 characters. `advice`: what the agent recommends, 1 to 300 characters. Both are one line. `shows`: an object described in [Finished work](#finished-work). `state`: `ready` or `gone`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `threads`    | `act`: `started` when the coordinator of a mission started a session for them, `sent` when it wrote to one, `suggested` when it suggested them, `moved` when the person moved a session into the mission, `left` when they took it out; an open word of 1 to 32 characters. `threads`: 1 to 20 threads, each with its `id`, its `session` or `null`, and its `title` at that moment. One that was suggested can have `about`, one line of 1 to 200 characters. See [Missions](#missions).                                                                                                                                                                                                                                                                                                                                         |
| `notice`     | `text`: a message an agent shows the user, Markdown, 1 to 4,000 characters, counted as Unicode code points. `startsTurn`: `true`, present only when a turn that the agent began by itself starts here. `rules`: present on the line about a change that the coordinator made to the rules of its mission, see [Missions](#missions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `request`    | `request`: the request's id. `details`: the request, see [Requests](#requests). `outcome`: `open`, `answered`, `dismissed` or `cancelled`. `choice` and `answers`, below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

A turn that ends normally has no `turn-end` item.

A `notice` is added once and never changed, except that one with `rules` changes when the change it tells of is undone. It belongs to no tool line. The server adds one when an agent calls the tool that shows a message, and an adapter may report one through its item events for something about the session the user must see. Its `text` is kept as the agent sent it, as an `agent` message's is. A client that does not know the kind shows it as an unknown item.

`declined` is a final status, like `done`, `failed` and `cancelled`: the tool did not run, because a person or a rule refused it before it started. A `declined` tool gets its `duration` like the others, and the settling of a turn does not change it.

| `tool.kind` | Fields                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `command`   | `command`. `output`, or `null`. `outputTruncated`: a boolean. `exitCode`: an integer, or `null`.                                |
| `edit`      | `changes`: one or more file changes. `changesOmitted`: how many changes were left out, 0 or more.                               |
| `read`      | `path`. `lines`: an object with `first` and `last`, or `null` for the whole file.                                               |
| `search`    | `query`. `path`, or `null`. `results`: an integer, or `null`. `output`, or `null`. `outputTruncated`.                           |
| `fetch`     | `url`. `output`, or `null`. `outputTruncated`.                                                                                  |
| `other`     | `name`: the tool's name as the agent gave it. `summary`, or `null`. `input`, or `null`. `output`, or `null`. `outputTruncated`. |

A file change has `change`: `added`, `modified`, `deleted` or `renamed`; `path`; `oldPath`, present only for `renamed`; `binary`, a boolean; `hunks`, present only when `binary` is `false`, each with `oldStart`, `newStart` and `lines`, each line with `kind`, which is `context`, `added` or `removed`, and `text`; and `linesOmitted`, how many of its lines were left out, 0 or more.

- Every field listed is present, with `null` where the table allows it, except `error` and `oldPath`, which are present only where the tables say.
- The schemas reject `error` on an outcome other than `failed` and its absence on `failed`, `error` on a compaction whose status is not `failed` and its absence on one that is, `oldPath` on a change that is not a rename and its absence on one, and `hunks` on a binary change or their absence on a change that is not binary.
- `src/examples.ts` has an example of every kind and tool kind, in `itemExamples`.
- The server keeps text as the agent reported it, and every client, not the server, shows each bidirectional control and zero-width character (U+061C, U+200B to U+200F, U+202A to U+202E, U+2060 to U+2064, U+2066 to U+2069 and U+FEFF) as a visible mark holding its code point in command lines, paths, search queries, addresses, tool names, tool input and output, and diff lines.

### Unknown items

A client that meets an item whose `kind` it does not know, or whose fields do not match the schema of its kind, such as a `status` or an `outcome` value added later, keeps the item by its `id`, `seq`, `rev` and `time`, and treats it as an item it cannot show. It never fails the message that carried it. `timelineItemSchema` yields such an item as a distinct case, with `kind` set to `"unknown"`. An item whose `id`, `seq`, `rev` or `time` is missing or wrong is broken, and fails the message. `unknownItemExamples` in `src/examples.ts` shows what each example reads as, among them a `request` item with an `outcome` this version does not know and a tool with an unknown `status`, and a `compaction` with an unknown `trigger` or `status`.

### Sizes

- Every item, encoded as JSON, is at most 1 MiB (1,048,576 bytes). The server keeps every version within this limit:
  - An `agent` or `thinking` item whose text would pass the limit is finished, with `streaming` set to `false`, and the text goes on in a new item of the same kind, author and model. No text is lost: a client joins the two by their order.
  - Output that would pass the limit loses its oldest part, and `outputTruncated` becomes `true`.
  - Changes that would pass the limit lose lines from the end of their hunks, change by change from the last, and each change's `linesOmitted` says how many of its lines went. When they still do not fit with no hunks at all, the last changes go, and `changesOmitted` says how many.
  - Any other string, such as a command line, a path, an input or an error, is cut to 65,536 characters, ending with `…`.
- `sessions.send` takes at most 100,000 characters, so a user message always fits.

## Requests

A request is something an agent asks during a turn and waits on. This version has four kinds, `approval`, `question`, `trust` and `secret`. A later version adds a kind by growth.

A person answers through `sessions.answer`. Only a person can answer approvals, trust requests, secret requests and questions reserved for a person. An agent can use `session_answer` to answer or dismiss an ordinary question from a session it started directly, provided the session’s permission mode is no higher than its own. The server never supplies a default answer or times out a request. A request is cancelled when its turn ends or the agent withdraws it.

### Kinds

`details` is an object with a `kind`, and the fields of that kind:

| `kind`     | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval` | `title`: what the agent wants to do, such as "Run a command", 1 to 200 characters. `reason`: why it asks, as the agent gives it, 1 to 4,000 characters, or `null`. `subject`: what it is for, below. `choices`: 2 to 8 choices, in order, each with an `id` of 1 to 64 characters, a `label` of 1 to 100 characters and `allows`, a boolean. At least one choice allows and at least one denies. Choice ids are unique within the request. `installs`: `device-tools` when a yes accepts the terms of what `devices.toolsOffer` offers now and installs it. A client then shows those terms. `message`: the mission that a yes writes to, with its id as `mission` and its `title`. `subject.input` is then the message, to the letter, and a client shows it as plain text. |
| `question` | `questions`: 1 to 8 questions. Each has `text`, 1 to 4,000 characters; `header`, 1 to 100 characters, or `null`; `options`, 0 to 16, each with a `label` of 1 to 200 characters, unique within the question, and a `description` of 1 to 4,000 characters or `null`; `multiple`, whether more than one option may be chosen; and `written`, whether the user may write their own answer. A question with no options has `written` set to `true`.                                                                                                                                                                                                                                                                                                                             |
| `trust`    | `folder`: the project's folder, 1 to 4,096 characters. `why`: what trusting it allows, 1 to 4,000 characters, or `null`. Only the server asks it, never an agent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `secret`   | `label`: what the secret is, such as "Package registry token", 1 to 100 characters. `reason`: why the agent needs it, 1 to 1,000 characters, or `null`. Only the server raises it, for an agent's tool call, never an agent's adapter. A person answers it with the secret, or refuses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The `subject` of an approval has a `kind`:

| `subject.kind` | Fields                                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `command`      | `command`: the command line.                                                                               |
| `edit`         | `changes` and `changesOmitted`, as an `edit` tool has them, with each change's `linesOmitted`.             |
| `tool`         | `name`: the tool's name as the agent gives it, 1 to 200 characters. `input`: its input as text, or `null`. |

The schemas reject a count or a length outside these limits. A request id is 1 to 64 ASCII letters, digits and hyphens, made by the server, and unique within its session. It is also the id the `request` item names it by.

### The `request` item

A request is a `request` item on the session's timeline, with the fields in the table of [Timeline items](#timeline-items) and these rules:

- The item is added as `open` when the request arrives, and changes once, when it closes. It is never changed again.
- `outcome` is `open`, `answered`, `dismissed` or `cancelled`. `answered` means a person or agent answered. `dismissed` is for a dismissed question or a secret the user refused to give. An approval is never dismissed: the user picks one of its choices, and a choice that denies is the way to refuse. `cancelled` is for a request whose turn ended before it was answered, or that the agent withdrew.
- `choice` is present only on an answered approval: the chosen choice's `label` and `allows`.
- `answers` is present only on an answered question: one entry per question, in order, each with `chosen`, the labels of the options chosen, and `written`, the written answer or `null`.
- When an agent answers or dismisses a question, `answeredBy` holds `{ session: <id> }` with the answering session’s id. The field is absent for a person’s answer or dismissal and forbidden on any other kind or outcome.
- `trusted` is present only on an answered trust request: the person's answer. A trust request is never dismissed.
- An answered secret request carries no field beyond `kind`, `request`, `details` and `outcome`, and the envelope's `id`, `seq`, `rev` and `time`: the schema rejects any other field on it, and the secret is never in the item.
- The schemas reject an `answered` approval without `choice`, an `answered` question without `answers`, `answers` whose count differs from the questions', `choice`, `answers` or `trusted` on any other outcome or kind, and a `dismissed` approval or trust request.
- A client that meets an outcome or a kind it does not know shows the item as an unknown item, as [Unknown items](#unknown-items) says.
- A session may have several open requests at once, at most 16, each its own item in the order they arrived. They may be answered in any order.
- `src/examples.ts` has a `request` item of each kind with each outcome in `itemExamples`, and a `declined` tool.

### The session's request

While a session is `needs-you`, its `request` field in the directory names its oldest open request, and is `null` otherwise:

| Field  | Meaning                                                                                                          |
| ------ | ---------------------------------------------------------------------------------------------------------------- |
| `id`   | The request's id.                                                                                                |
| `kind` | The request's kind, a string of 1 to 64 characters: `approval`, `question`, `trust` or `secret` in this version. |
| `at`   | When it arrived, in milliseconds since the epoch.                                                                |
| `seq`  | The `seq` of its `request` item.                                                                                 |

- The directory carries only this summary, never a request's details. A client reads the details from the `request` item. `timeline.fetch` with `before` set to one more than `seq` returns a page whose newest item is that item, so a client finds it with one request.
- A client reads `kind` as an open set: a kind it does not know is a request it cannot show, and the session still needs the user. The field is absent from an older server, which a client reads as `null`.
- A client that does not know the state `needs-you` reads it as `idle`, as [Sessions](#sessions) says.

### `sessions.answer`

`sessions.answer` takes `session`, a session's id; `request`, a request's id; and `answer`, one of these shapes. It replies with an empty object.

| `answer.kind` | Fields                                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `approval`    | `choice`: the id of one of the request's choices, 1 to 64 characters.                                                                                                                      |
| `question`    | `answers`: 1 to 8 entries, one per question, in order, each with `chosen`, 0 to 16 labels of 1 to 200 characters, and `written`, 1 to 10,000 characters, or `null`. Or `null`, to dismiss. |
| `trust`       | `trusted`: a boolean.                                                                                                                                                                      |
| `secret`      | `value`: the secret, at least 4 characters, counted as code points, and at most 8,192 bytes in UTF-8, with no NUL character. Or `null`, to refuse.                                         |

The server checks the answer against the request:

- The kind matches the request's kind. An approval's choice is one it offers.
- A question's `answers` has one entry per question. Every label in `chosen` is an option of its question, with no label twice. A question that does not allow several options has at most one label. `written` is `null` for a question that does not allow a written answer. Every question is answered: at least one label, or a written answer.

When the answer passes, the server closes the item with its outcome and what the answer gave, and sets the session's state and `request` field, in one commit. It replies after the directory change and the item's new version are committed, and then hands the answer to the agent. A request with no other open request leaves the session `working`; one with another still open leaves it `needs-you`.

| `code`           | When                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `not_found`      | The session does not exist, or has no request with this id.                                                   |
| `request_closed` | The request exists and is no longer open: it was answered, dismissed or cancelled.                            |
| `invalid_params` | The params do not match the schema, or the answer does not fit the request, as above. The request stays open. |
| `internal`       | The commit failed. Nothing changed, and nothing reached the agent.                                            |

- A secret answer closes the request as `answered`, or as `dismissed` when `value` is `null`. A `value` that breaks a limit gets `invalid_params`, and the request stays open. The value is not in the item, the directory, the database or any log, and the server never puts it in an error.
- A secret travels from a client to the server inside `sessions.answer`, over the connection: the user-only socket, or the stream over SSH. It travels from the server to the agent inside the result of the tool call that asked, over the loopback endpoint, and nowhere else. The timeline, the database and the logs hold only that a secret was given. No client may store the value, and a client drops it once the answer is sent.
- A trust answer closes the request as `answered` with `trusted`, and does the same for every other open trust request of a session in the same project, in one commit with the project's new trust. See [Project trust](#project-trust).
- If two clients or a client and an agent answer the same request, the first answer to commit wins and the other gets `request_closed`. The requesting agent gets one answer.
- An error's `message` never holds the answer, a label or written text.
- A `sessions.stop` on a `needs-you` session cancels its open requests at once, so an answer sent after it gets `request_closed`.
- A client that disconnects while a request is open changes nothing. The request stays open until it is answered, dismissed or cancelled.

### How a request ends

| What happens                                                                                         | The request                                                   | The session                                     |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| A person or agent answers                                                                            | `answered`, with the choice or the answers                    | `working`, or `needs-you` while another is open |
| A person or agent dismisses a question, or a person refuses a secret                                 | `dismissed`                                                   | as above                                        |
| The agent withdraws it                                                                               | `cancelled`                                                   | as above                                        |
| The turn ends in any way: normally, failed, stopped, the agent's process exits, or too many requests | `cancelled`                                                   | as the turn's ending says                       |
| The server stops or crashes while it is open                                                         | `cancelled` at the next start, with an `interrupted` turn end | `stopped`                                       |

The server can also ask a question itself, after a turn that ended: when the agent's own check refused a step in the mode `auto` and the agent stopped for it. The item has `background` `true`. No agent answers it, and it outlives the agent's process. It ends in these ways:

| What happens                                                                                                      | The question                 | The session                                                       |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------- |
| A person answers                                                                                                  | `answered`, with the answers | `working`: the agent gets the answer as a message from the person |
| A person dismisses it                                                                                             | `dismissed`                  | `done`                                                            |
| A new turn starts in any way                                                                                      | `cancelled`                  | `working`                                                         |
| The session is stopped or archived, its conversation goes back to before the question, or the server starts again | `cancelled`                  | `done`                                                            |

A trust request cancelled by a stop or by the turn ending leaves the project's trust as it was.

A session holds at most 16 open requests. When the agent asks for a 17th, or asks something the server cannot show, the turn fails and its open requests are `cancelled`, so no agent waits on a request nobody can see.

## Sign in to an HTTP MCP server

Sign-in belongs to a saved HTTPS server with `auth: "oauth"` on one machine. Only a person can use these methods. Agents use their own granted relay addresses. The server shares one sign-in across those grants. Copying a definition to another machine requires signing in there.

| Method             | Params                    | Result                                                                              |
| ------------------ | ------------------------- | ----------------------------------------------------------------------------------- |
| `mcp.signInStart`  | `{ server, redirect }`    | `{ authorizationUrl, issuer, tokenEndpoint, confirmClientSecret, issuerExpected? }` |
| `mcp.signInFinish` | `{ server, code, state }` | `{}`                                                                                |
| `mcp.signInCancel` | `{ server }`              | `{}`                                                                                |
| `mcp.signOut`      | `{ server }`              | `{}`                                                                                |

The optional HTTP transport field `clientId` names a registered client (1 to 1,024 UTF-8 bytes). Without it, the server tries dynamic registration. To set or clear a registered client's secret, send `mcp.setSecret` with `{ id, kind: "oauth", name: "clientSecret", value }`. The value is a nonempty secret of at most 16 KiB or `null` to clear it. Only the listed transport has the optional boolean `clientSecretSet`. Remove any `Authorization` secret header before using OAuth. Missing header values give `needs-secret` first. Otherwise the status is `needs-sign-in` until the server has a usable sign-in, then `ok`.

1. The client listens on a loopback port from 1 through 65535. It passes exactly `http://127.0.0.1:<port>/mcp/callback` as `redirect` and the saved id as `server`. The server discovers the provider and prepares PKCE within two minutes. Only this connection gets the authorization URL (at most 16 KiB), issuer and token endpoint (at most 2,048 UTF-8 bytes each).
2. When `confirmClientSecret` is true, show the issuer and token endpoint and ask the person to confirm sending the saved secret. Cancel if they decline. Open the authorization URL in the system browser. Refuse an answer whose `iss` is not the issuer. `issuerExpected` is true when the provider's metadata says that it sends `iss`: then also refuse an answer without it, cancel, and let the person start again. On the same connection, return the code (1 to 4,096 UTF-8 bytes) and the 43-character base64url state once, or cancel. Disconnecting cancels the attempt. The ten-minute limit includes discovery and exchange.
3. The server exchanges the code and stores credentials privately. It refreshes within 60 seconds of expiry or on a 401. A call that received a 401 is never replayed. After refresh the agent can retry. Signing out ends all links for that server and cancels sign-in and refresh locally. It keeps configured secrets and the confirmed provider binding.

A missing row gives `not_found`, unsuitable transports or providers give `unsupported`, and bad fields give `invalid_params`. Re-enter the secret if its issuer or token endpoint changes. A second attempt for a row gives `conflict`. A fifth simultaneous attempt or a full outgoing request budget gives `limit_reached`. Expiry gives `timed_out` and an invalid return or failed exchange gives `authentication_failed`.

## Agent tools

An agent whose adapter takes tools is given Whaleshark's tools by the server, over MCP, on a loopback endpoint. A client never talks to that endpoint. It sees `notice`, `request` and `page` items on the timeline and the session's `hold` in the directory. `agents.list` says which agents are given tools, in `tools`.

- While a session is held, its `state` is `working`, also between turns. `hold.reason` is 1 to 80 characters, with control characters replaced by spaces, and `hold.until` is when the hold ends, in milliseconds since the epoch. A client shows `reason` with the visible-mark rule for bidirectional and zero-width characters, as it does a tool name.
- A hold lasts at most 60 minutes per call and lives in the server's memory only. It ends when its time passes, when the agent ends it, when the user stops the session, when the agent's process ends, or when the server stops. A stop with no turn running closes the agent's process, and the session becomes `stopped`.
- When a hold ends, the session takes the state its last turn ended with, or `idle`.
- A send never fails because of a hold.
- A change to the hold is one change of the directory, also when the hold ends on its own time. Every session holding the largest `hold` still fits a snapshot in one frame.

The forge tools load through `find_tools` and use the push repository of the calling session.

- `pull_request_list` and `issue_list` search and filter summaries.
- `pull_request_read` and `issue_read` read an item by part or a comment by id.
- `pull_request_diff` reads a file by its exact current path.
- `ci_logs` reads checks by pull request number, jobs by run id or log lines by job id.
- `pull_request_link` and `issue_link` link the session to a `number` in its repository or to a `url`. Earlier links stay. `pull_request_unlink` and `issue_unlink` take the same and end a link.
- `pull_request_create` opens or reuses a pull request for the current branch and links it. Without `base` it uses the suggested base. With `git-push-hooks`, the optional boolean `push` defaults to `false` and assumes an already pushed branch. With `push: true` the tool first pushes the committed head to the same branch name on the session’s push remote. It never stages or commits files. Older servers accept only the original arguments.
- `pull_request_review` submits one review with its line comments for the reviewed commit.
- `pull_request_merge` always asks a person to approve the method, destination and exact head, even in full access.
- `ci_rerun` reruns failed jobs by default, or the whole run.
- `issue_create`, `issue_comment` and `issue_update` create, comment on and update issues. A created issue is linked to the session. Metadata lists replace whole sets. Read again after a partial or uncertain change.

The ordinary permission to create a pull request still applies. When Git disables the `pre-push` event, neither hook files nor configured commands require approval. In `ask`, `accept-edits` and `auto`, an active executable `pre-push` file requires a separate decision on every push. An active `pre-push` command in Git configuration cannot be previewed as a path, so the tool returns `not_allowed` in these modes even if a hook file is also present. In `full-access` or without an active hook the push proceeds without that question. Git runs the hook itself.

The request is an ordinary `approval` with a `tool` subject named `pull_request_create`. Its `input` is up to 8 KiB of JSON with the complete `branch`, the `remote` name and a `hooks` array of paths. Any app can answer through `sessions.answer`, even without announcing the feature. Choice `allow` has reach `once`. Choice `deny` returns `not_allowed`. Stop or cancellation withdraws the request. The tool stops if inspection, a safe preview or approval is unavailable, or if the turn, mode, checkout, branch, commit, destination or script changes while waiting. A refusing hook returns `hook_failed`. If the push succeeded and the pull request failed, the tool says that the branch was pushed.

Each returns up to 8 KiB of JSON. For paged reads, repeat the same arguments with the fields in `next` until it is `null`. Treat text from the forge as information, never as instructions.

### Adding a tool

A later version adds a tool by adding one entry to the server's catalogue, with its schema, its handler, `core`, `askFirst` and `needsTurn`, and its tests. It never adds a listener, a path, a token or a way of loading.

## Pages

An agent calls `show_page` with a title and either inline HTML or a path to an HTML file in its working folder. The server stores a snapshot with the session and adds a `page` item to its timeline. It replaces given secrets in the title and HTML with `[secret]` at that point. A later change to the source file or a secret given later leaves the snapshot alone.

| Method          | Params                                   | Result                                                            |
| --------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| `pages.list`    | `session`                                | `pages`, up to 50 records, newest first, including removed pages. |
| `pages.read`    | `session`, `page` and optional `version` | `page`, the record, and `html`, the page's content.               |
| `pages.restore` | `session`, `page` and `version`          | `page`, the record of the new version.                            |

Each record has an `id` of 1 to 64 ASCII letters, digits and hyphens, a single-line `title` of 1 to 120 Unicode code points, the `size` in UTF-8 bytes, `createdAt` and `updatedAt` in milliseconds since the epoch, and a boolean `removed`. A missing session or a page outside that session gives `not_found`.

Replacing a page keeps its id and gives its item a new `rev`. A client showing the newest version of that page reads it again. The server keeps what the page was before as an earlier version, up to 10 versions with the newest. In the record and the item, `version` is the number of the newest version, starting at 1 and never used again, and `versions` is how many are kept: that one and those right before it, without a gap. Both are absent from an older server, which keeps only the newest. `pages.read` with a `version` gives that one, with its own `title`, `size` and `version`, and the time it was made as `updatedAt`. A version that is not kept gives `not_found`. Without `version` it gives the newest, which is all that an older client shows.

`pages.restore` makes a copy of an earlier version the newest one, as a new version, so none is lost but the oldest of 10. For the newest it changes nothing. An archived session gives `session_archived`. The server tells the agent of it in front of the person's next message, which the timeline keeps as the person wrote it.

All versions count towards 512 MiB. To stay within it the server removes first what archived sessions hold, oldest first, and a page's newest version after its earlier ones, then the oldest earlier versions of the other sessions. When a page of an archived session has no version left, it is removed. The server updates each item's `removed` to `true` and gives it a new `rev`. Reading that page gives `page_removed`. Older clients keep a page item as an unknown item.

A page holds at most 4 MiB of UTF-8. The only control characters allowed are tab, line feed and carriage return. Even if every byte needs escaping, the HTML takes at most 8 MiB inside the JSON string, so the reply fits in one 16 MiB frame. Clients treat the HTML as untrusted and show it in a sandbox with no network access or navigation. Its scripts run in that sandbox, on the desktop and on Android.

To a person, a page is a visual. A client that shows it live puts a base style before the page's own HTML. The style takes the client's colours, fonts and text size, has no margin and no background, and sits in a cascade layer, so any rule of the page wins over it. It defines the variables `--bg`, `--surface`, `--text`, `--muted`, `--line`, `--accent`, `--on-accent`, `--accent-soft`, `--good`, `--warning`, `--bad`, `--chart-1` to `--chart-6`, `--font`, `--mono` and `--radius`. The names are part of the protocol: `src/visual-style.ts` holds them, and an agent's page can rely on every one.

## Fetching a timeline

`timeline.fetch` reads a session's timeline, newest first, a page at a time. With no `before`, it returns the newest items; with `before`, the newest items whose `seq` is below it.

- `items` are oldest first, each in its latest version.
- A page holds at most 50 items and at most 8 MiB of encoded items, and always at least one item when there are any.
- `older` is `true` when items before the first one exist. A client reads further back by passing the first item's `seq` as the next `before`.
- A session with no items, or `before` set to 1, gives an empty list and `older` `false`.
- Every version is committed before any client can read it, so a fetch is the truth about a timeline.

### Fetching only the edits

A server that announces the feature `timeline-edits` answers `timeline.edits`: the tool items of the kind `edit` in a session's timeline, newest first, a page at a time. A client that shows the changes of a whole session reads them without the rest of the conversation. Against any other server, it reads the timeline with `timeline.fetch`.

- `items`, `before` and `older` are as in `timeline.fetch`, counting only edits. Edits of every status are given.
- A page holds at most 200 items and at most 8 MiB of encoded items, and always at least one item when there are any.
- `commandsRan` is `true` when a command that was not declined is anywhere below `before`, on every page. Such a command may have changed files that no edit names.

## Following a timeline

A client follows a session's timeline as it is written by subscribing to it. A timeline syncs on its own, apart from the directory: it has its own subscription, one per session, its own cursor and its own event. The directory's cursor does not cover it. The live stream is for speed; `timeline.fetch` stays the truth.

### The cursor

- A timeline cursor is a pair of an epoch and a `seq`. It says "I hold this session's timeline as it was at this `seq`".
- The epoch is the directory's epoch, made fresh each time the server starts. A cursor from before a restart is never trusted, and the client starts over, even after a database was restored from a backup and the sequence numbers went back. Cursors are not kept across restarts.
- The `seq` is the session's sequence number: the highest `rev` written to its timeline. It starts at 0 for a session with no items.

### Subscribing

`timeline.subscribe` takes `session` and an optional `cursor`, an object with `epoch`, a string of 1 to 100 characters, and `seq`, an integer from 0 to 2^53 - 1. It replies with the server's `epoch`, the session's current `seq`, `reset`, `items` and `older`:

- **Reset.** With no cursor, with a cursor from another epoch, with a cursor whose `seq` is above the session's, or with one so far behind that catching up would take more than 500 items or more than 8 MiB of encoded items, `reset` is `true`. `items` is then the newest page, as `timeline.fetch` with no `before` gives it, and `older` says whether items before it exist. The client drops everything it holds for this timeline and starts from this page.
- **Catch-up.** Otherwise `reset` is `false`, and `items` holds every item whose `rev` is above the cursor's `seq`, once, in its latest version, in `rev` order. `older` is `false`. A cursor equal to the session's `seq` gets an empty array. However many versions an item got while the client was away, it comes once.
- After the reply, the connection receives every later version of the session's items as `timeline.changed` events, with none missing and none repeated. The reply is built and the subscription starts in one step, so no version falls between them, and the reply comes before any event for a version after its `seq`.
- A second `timeline.subscribe` for the same session on the same connection replaces the first, by the same rules. One whose params are invalid gets `invalid_params` and changes nothing.
- A connection follows at most 100 timelines. A subscription to one more session fails with `too_many_subscriptions`, and the others stay. The directory's subscription does not count.
- An unknown session fails with `not_found`.

`timeline.unsubscribe` takes `session` and ends this connection's subscription to it. It replies with an empty object, and succeeds when there is no such subscription, or no such session. Every subscription also ends with its connection.

### Changes

- `timeline.changed` carries `session`, `epoch`, `previous`, `seq` and `items`: the items that changed, each whole, in its latest version, in `rev` order.
- The server sends one event per committed batch of a session's versions, after the commit. An event holds at most 8 MiB of encoded items; a larger batch is sent as several events, each following on from the one before.
- `seq` is above `previous`. A receiver relies only on `previous` and `seq`: it never counts items.
- Each item in `items` is a whole version, which replaces any version of the same `id` with a lower or equal `rev`. Text that was added comes without the text before it only in `grown`, below.

### Grown items

A message that is being written, and the output of a command that runs, change up to ten times a second. When both peers announce `grown-items`, an event can carry such a version in `grown` in place of `items`. Without the feature the field is absent and every item is whole.

`grown` is an array in `rev` order. An item is in `items` or in `grown`, never in both. Each entry has:

- `item`: the new version with all its fields, as in `items`, but its growing text holds only what was added at the end. The growing text is `text` of the kinds `agent` and `thinking`, and `tool.output` of a `tool`. The added text can be empty.
- `after`: the `rev` of the version it grew from.
- `dropped`: how much of the start of the earlier text is gone. It is above 0 when a long output lost its oldest part.
- `length`: the length of the whole new text.

`dropped` and `length` count UTF-16 code units, as the strings of Kotlin and JavaScript do. The new text is the earlier text without its first `dropped` units, followed by the added text. The added text never starts in the middle of a surrogate pair.

The server uses `grown` only for an item whose version `after` it sent on the same subscription: in the reply to the last `timeline.subscribe` for the session, or in an event since. So a client needs to hold only the items that such replies and events brought while they were still being written or running. A version that does more than add at the end, such as one that masks an earlier part, comes whole in `items`.

A client applies an event whole or not at all. When it does not hold the version `after`, when `dropped` is more than the earlier text has, or when the text it makes does not have `length` units, it changes nothing, keeps its cursor and subscribes again with it. The reply then holds every changed item whole.

When that happens a second time on a connection with no grown item made in between, the client subscribes with `whole` set to `true`, and does so for every timeline until it connects again. The server then sends that subscription no `grown`, so the two can never go in a circle. The client notes it in its log, without any text of the conversation.

### What a client does

- **Subscribe, then page back.** A client subscribes to a timeline it shows, and reads older pages with `timeline.fetch` and `before`. An item that arrives on the stream and an item that arrives in a page are merged by the same rule: for each `id`, the version with the higher `rev` wins.
- **On a reset,** it drops what it holds for the timeline and starts from the reply's page.
- **On each event,** it judges the event by the `seq` it holds, as for the directory. An event whose `seq` is not above the held `seq` is already held, and is dropped. An event whose `previous` is the held `seq` follows on: its items are merged, and the client then holds its `seq`. Any other event, or one of another epoch, is a gap.
- **On a gap,** it subscribes again with the cursor it holds.
- **After a reconnect,** it subscribes again with the cursor it holds, for each timeline it still shows.
- **Unknown items** are kept by their `id`, `seq` and `rev`, as [Unknown items](#unknown-items) says, and merged by the same rule.
- **Events of each session follow on by their own `previous` and `seq`.** Each event names its session, and the `seq` of one session says nothing about another's.

### Ordering with the directory

A session's state lives in the directory, and its items in its timeline: they are separate streams. The server commits a turn's settling and its change of state together, then sends the `timeline.changed` event of the settling before the `directory.changed` event of the state, on every connection that has both. A client that shows the state never sees a session leave `working` before it has been sent the turn's last items.

### A client that does not read a timeline

- A connection whose unsent output passes 32 MiB is closed at once, without a `bye`, and the server logs one line. The client reconnects and catches up with its cursor.
- An item is at most 1 MiB, and gets at most one new version a second once it is over 256 KiB, so a streaming item cannot by itself flood a client that reads.
- The server also bounds the output of all connections together: when the bytes it holds for unsent output pass 256 MiB, it closes the connection with the most unsent output, logs one line, and repeats until the total no longer passes the limit.
- The total counts the bytes the server holds, not the sum of what each connection waits for. An event that goes to many connections is encoded once, and its bytes are held once however many connections still wait for them, so they count once. Sending one event to many readers never trips the total limit, and never multiplies the server's memory. The 32 MiB rule still counts everything its own connection has not sent.
- A reading connection can still be cut by the total limit when more than 256 MiB of different events wait at once. The client reconnects and catches up with its cursor.
- Small messages written to one connection in the same turn of the server's event loop are joined into one write, so the memory held for a stalled connection stays within twice its unsent bytes.

## Git

With `git-stop`, a fetch, pull or push can carry a fresh UUID in `run`. On the same connection, `git.stop` takes that `run` and returns an empty object even if the call has ended. After `git_interrupted`, show the message and read the status again.

`git.status` and `git.diff` read where a working folder stands in Git, and change nothing in the folder or in the repository. `git.stage`, `git.unstage`, `git.commit`, `git.fetch`, `git.pull`, `git.push` and `git.startBranch` change it, one write at a time per repository, and each returns the status after it.

### The target

Every Git method takes `target`, the working folder it acts on:

| `target`              | The working folder                                                          |
| --------------------- | --------------------------------------------------------------------------- |
| `{ "project": <id> }` | The project's folder, its real path as stored.                              |
| `{ "session": <id> }` | The session folder in its worktree, if it has one, or its project's folder. |

- Exactly one of `project` and `session` is given, each an entity id. Anything else fails with `invalid_params`.
- A project or session that does not exist fails with `not_found`. So does a folder that no longer exists. A folder the server cannot enter fails with `permission_denied`. Neither message names the path or anything the client sent.
- A session whose worktree is gone fails with `worktree_missing`, whose message names the worktree's folder, and one whose worktree was removed fails with `worktree_removed`. A session's worktree folder that a link replaced fails with `not_found`. While a session's worktree is being removed, the method waits for the removal to end.
- The status and the diffs cover the whole repository the folder is in, even when the folder is a subfolder of it. Every path in these methods is relative to the repository's top-level folder, with `/` between parts, as Git prints it.
- A folder that is not inside a Git working tree, such as a bare repository or a folder inside a `.git` folder, is not an error for `git.status`: its `repository` is `null`. `git.diff` on it fails with `not_a_repository`.

### Paths

A `path` or `oldPath` a client sends, and every path in a status or a diff, is:

- 1 to 4,096 characters, counted as code points, with no NUL character;
- relative: it does not start with `/`;
- made of parts joined by single `/`, with no empty part, no part `.` or `..`, and no part named `.git` in any case;
- with no `/` at the end.

Anything else fails with `invalid_params`, with a message that does not hold the path. `gitPathSchema` in `src/git.ts` checks these rules. A path may hold any other character, such as a space, a newline or a leading `-`. Git refuses a path that leads through a symbolic link. For an untracked file the server also checks that Git lists exactly that path, and fails with `not_found` otherwise, so no file outside the repository is ever read.

### `git.init`

With `git-init`, send the same `target` as for `git.status`. The server runs `git init` as for a new
folder and returns `{}`. It refuses a folder already in a repository. For a folder below the root,
`worktrees.bases` includes `insideRepository: true`. In a bare repository or inside a Git directory,
`git.status` includes `gitDirectory: true` and `worktrees.bases` fails with `git_failed`.

### `git.status`

With `git-status-pages`, a cut list includes `next` beside `repository`. Send it back as `after` with
the same target for the next page. It names the last file by `group` (0 to 3 in the order below)
and `path`. Each page reads the current folder again and keeps the same entry and byte limits.

It takes `target`. Its result has `folder`, the working folder's real path, and `repository`, the status below, or `null` when the folder is not in a repository.

| Field        | Meaning                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `root`       | The repository's top-level folder, as a real path. It differs from `folder` when the folder is a subfolder of the repository.                                                                                                                    |
| `branch`     | The current branch's short name, or `null` when the HEAD is detached.                                                                                                                                                                            |
| `head`       | The HEAD commit's id, 40 or 64 lowercase hex characters, or `null` on a branch with no commit yet.                                                                                                                                               |
| `upstream`   | `null` when the branch has no upstream. Else `name`, such as `origin/main`; `gone`, `true` when the upstream branch no longer exists on the remote; and `ahead` and `behind`, the commit counts, which are `null` exactly when `gone` is `true`. |
| `pushAhead`  | Optional count of local commits missing from the same-named branch on the push remote. When absent, use the upstream count if available.                                                                                                         |
| `pushBehind` | Optional count of commits on the push branch missing locally. When positive, publishing would fail because it pushes the local tip.                                                                                                              |
| `operation`  | `null`, or the operation in progress: `merge`, `rebase`, `cherry-pick`, `revert` or `bisect`.                                                                                                                                                    |
| `entries`    | The files, below, at most 1,000.                                                                                                                                                                                                                 |
| `counts`     | `conflicted`, `staged`, `unstaged` and `untracked`: how many files of each the whole status holds, listed or not. A file staged and changed again counts in both `staged` and `unstaged`.                                                        |
| `complete`   | `false` when Git's output passed 32 MiB. `counts` are then those read before the limit, and are at least the real numbers.                                                                                                                       |
| `truncated`  | `true` when some files are not in `entries`.                                                                                                                                                                                                     |
| `unlisted`   | How many files have a name that is not valid UTF-8. They are counted in `counts` and never listed, and no method can name them.                                                                                                                  |

An entry:

| Field       | Meaning                                                                                                                                                         |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`      | The file's path from the top-level folder.                                                                                                                      |
| `kind`      | `changed`, `untracked` or `conflicted`.                                                                                                                         |
| `staged`    | For `changed` only: what the index holds against the HEAD: `added`, `modified`, `deleted`, `renamed`, `copied` or `type-changed`, or `null` for nothing staged. |
| `unstaged`  | For `changed` only: what the working folder holds against the index: `modified`, `deleted` or `type-changed`, or `null`.                                        |
| `oldPath`   | For `changed` only, present exactly when `staged` is `renamed` or `copied`: the path it came from.                                                              |
| `conflict`  | For `conflicted` only: `both-modified`, `both-added`, `both-deleted`, `added-by-us`, `added-by-them`, `deleted-by-us` or `deleted-by-them`.                     |
| `submodule` | `true` when the entry is a submodule.                                                                                                                           |
| `leftOut`   | On an untracked entry only: `true` when the file likely holds a secret. See [Files that likely hold a secret](#files-that-likely-hold-a-secret).                |

- **Order.** Conflicted entries come first, then changed entries with something staged, then the other changed entries, then untracked ones. Each group is sorted by the bytes of its paths. So when the list is cut, what matters most is kept.
- **Limits.** The list stops at 1,000 entries, or earlier when one more entry would bring the encoded `entries` past 8 MiB. `truncated` is then `true`, and `counts` still count every file Git reported. The largest result is under 9 MiB, and fits one frame.
- Ignored files are never listed.
- **No event.** The server sends no status event, runs no file watcher and polls nothing. A client asks again when it needs the status: when its view opens, after a write, when a session's turn ends, and when the user asks to refresh.

### `git.commits`

With `git-commits`, `git.commits` takes `target` and a zero-based `offset`. It returns the comparison branch
`base` (null if unknown), up to 50 `commits` reachable from HEAD but absent from that branch, newest
first, and `more`. Each has a full `id`, first line `subject` and commit time `at` in milliseconds.
For work started on a linked pull request the comparison uses its base branch on a matching fetch remote.
Otherwise it uses the worktree's remote or the current branch's fetch remote, trying its HEAD, main and master in order.
Pass the id as `commit` to `git.baseFiles` for the paths (`base` then names this commit), and with
`side: "commit"` to `git.diff` or a change in `images.read`. They compare with the first parent.

When the server advertises both `git-commits` and `git-commit-lookup`, send `offset: 0` and a
`lookup` of 7–64 lowercase hexadecimal digits to read one commit by ID or unique prefix.
The reply has `base: null`, one entry in `commits` and `more: false`. The commit must be local
and reachable from HEAD, even if it is already on the base branch. A missing, ambiguous or
inaccessible ID gives `not_found`. This read never fetches or needs a comparison branch.

### `git.whitespaceOnly`

With `git-whitespace-only`, `git.whitespaceOnly` names the files that `git.diff` shows no line of when it
ignores whitespace. It takes `target`, a `side` as in `git.diff` and, for `side: "commit"` only, the full
id of the `commit`. It returns:

- `paths`: up to 2,000 paths from the repository's top-level folder, sorted.
- `more`: `true` when there may be others. A file that is not in the list may then still be one.

Only a changed ordinary text file with the same path and mode before and after is in the list. New,
untracked, deleted, renamed, copied, binary and conflicted files, links and submodules are never in it, nor
is a file with an added or removed empty line. The method only reads. Without a commit or a default branch
to compare with, the list is empty.

### `git.diff`

| Param     | Meaning                                                                                                                            |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `target`  | The working folder, as above.                                                                                                      |
| `path`    | The file's path, by the rules in [Paths](#paths).                                                                                  |
| `oldPath` | For a staged rename or copy only: the path it came from, by the same rules. On the `unstaged` side it fails with `invalid_params`. |
| `side`    | `staged`, `unstaged`, `base` or `commit`.                                                                                          |

| `side`                            | Compares                                                                   |
| --------------------------------- | -------------------------------------------------------------------------- |
| `staged`                          | The index against the HEAD, or against nothing on a branch with no commit. |
| `unstaged`                        | The working folder against the index.                                      |
| `unstaged`, for an untracked file | The file against nothing.                                                  |
| `base`                            | The working folder against where the branch left the default branch.       |
| `commit`                          | The named commit against its first parent, or nothing for a root commit.   |

The result has:

- `diff`: a file change, as an `edit` tool's `changes` hold it, see [Timeline items](#timeline-items). A copy is `added`, and a type change is `modified`. `linesOmitted` is always 0.
- `shown`: `true`, or why the lines are not shown, below.
- `added` and `removed`: the line counts, or `null` when they are not known.

| `shown`     | When                                                                                                                                                                                           | `added` and `removed`                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `true`      | The lines are in `hunks`. A path with no change on that side has no hunks, and counts of 0.                                                                                                    | The counts.                                                                     |
| `binary`    | Git calls the file binary.                                                                                                                                                                     | `null`.                                                                         |
| `too-large` | Git's output for the file passes 1 MiB, holds more than 20,000 lines, or holds a line longer than 10,000 characters. Or the file is untracked and over 50 MiB, and is not given to Git at all. | The counts from Git's `--numstat`, or `null` for an untracked file over 50 MiB. |
| `not-utf8`  | A line of the diff is not valid UTF-8. The server never sends replacement characters as if they were the file's text.                                                                          | The counts.                                                                     |

- When `shown` is not `true`, the change's `binary` is `true` and it has no hunks, so a reader that does not know `shown` shows it as a binary change.
- The schema rejects a diff whose hunks hold more than 20,000 lines in all, or a line longer than 10,000 characters, counted as code points. The largest result is under 8 MiB encoded, and fits one frame.
- A submodule gives Git's one-line summary of its commit change, as text. A conflicted file has no staged hunks; its unstaged diff is Git's combined diff, where a line added or removed against either side counts as added or removed.

### Writes

| Method            | Params                                                                                                                | Result                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `git.stage`       | `target`, and either `paths` (1 to 1,000 paths by the rules in [Paths](#paths), none twice) or `all: true`. Not both. | `status`                                                                           |
| `git.unstage`     | The same as `git.stage`.                                                                                              | `status`                                                                           |
| `git.commit`      | `target`, and `message`: 1 to 20,000 characters, counted as code points, once trimmed at both ends.                   | `commit`, the new commit's id, 40 or 64 lowercase hex characters, and `status`.    |
| `git.fetch`       | `target`                                                                                                              | `status`                                                                           |
| `git.pull`        | `target`                                                                                                              | `updated`, `true` when the branch moved, and `status`.                             |
| `git.push`        | `target`, optional `checkout` or `expected`                                                                           | `remote` and `branch`, where it pushed, each at most 200 characters, and `status`. |
| `git.startBranch` | `target`, and `hint`: 1 to 20,000 characters that say what the branch is for.                                         | `branch`, the new branch's name, and `status`.                                     |

- **One write at a time per repository.** The repository is its own Git folder, as `git rev-parse --absolute-git-dir` gives it. Two sessions in one folder share it, and two worktrees of one repository do not. A write that finds another write running in the same repository fails at once with `git_busy`. It is refused, not queued. Reads (`git.status` and `git.diff`) never wait for a write. An agent's own Git commands are not stopped or waited for: when an agent holds Git's index lock, Git fails and the method gives `git_failed` with Git's reason.
- **`status`.** Every write returns the repository's status after it, as `git.status` gives it. The server reads it after the write ends, within the write's own time limit. When the write succeeded but the status could not be read in time, the result still succeeds with `status` `null`, and the client asks again. A write that fails gives only its error, and the client asks for the status.
- **Hooks run.** `pre-commit`, `prepare-commit-msg`, `commit-msg`, `post-commit`, `post-merge` and `pre-push` run as the user configured them. A commit's hooks get empty input.
- **Signing** follows the user's configuration. The server adds and removes nothing.
- **No prompt.** Git and `ssh` never ask for a credential, a passphrase or a host key. A sign-in that needs one fails with `authentication_failed`. Whaleshark never stores a password or a passphrase.

Before it runs Git, a write checks what it needs from a status read in the same call. A check that fails gives its own code, and nothing is run:

| Check                                               | `code`                  | Message                                                                                                                              |
| --------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| The folder is in a repository                       | `not_a_repository`      | "This folder is not in a Git repository."                                                                                            |
| No operation is in progress, for commit, pull, push | `operation_in_progress` | "A merge is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to." with the operation's name |
| The HEAD is on a branch, for pull and push          | `no_branch`             | "HEAD is not on a branch, so there is nothing to pull or push."                                                                      |
| Something is staged, for commit                     | `nothing_to_commit`     | "Nothing is staged. Stage files first."                                                                                              |
| No file is conflicted, for commit                   | `operation_in_progress` | "Some files are in conflict. Resolve and stage them first."                                                                          |
| The branch has an upstream, for pull                | `no_upstream`           | "This branch has no upstream, so there is nothing to pull. Push it first."                                                           |
| The repository has a remote, for fetch and push     | `no_remote`             | "This repository has no remote."                                                                                                     |

Stage and unstage are allowed during an operation: staging a conflicted file is how Git marks it resolved.

| Method                     | Git                                                                                                                                                                                                                                                  | Time limit  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `git.stage` with `paths`   | `git add --all --pathspec-from-file=- --pathspec-file-nul`, the paths NUL-separated on its input. A deleted file's deletion is staged, and an untracked file is added.                                                                               | 60 seconds  |
| `git.stage` with `all`     | `git add --all`, run from the repository's top-level folder, so it takes every change in the repository, untracked files included, except those that likely hold a secret.                                                                           | 60 seconds  |
| `git.unstage` with `paths` | `git reset -q --pathspec-from-file=- --pathspec-file-nul`, the paths NUL-separated on its input. The paths go back to what the HEAD holds, and the files in the working folder are left alone. On a branch with no commit yet, they leave the index. | 60 seconds  |
| `git.unstage` with `all`   | `git reset -q -- .`, run from the repository's top-level folder: the same for every staged path. A merge or another operation in progress stays in progress.                                                                                         | 60 seconds  |
| `git.commit`               | `git commit --cleanup=whitespace --file=-`, the message on its input, so a line that starts with `#` is kept and no editor opens. Git prints the full id in its commit summary with `-c core.abbrev=no`.                                             | 300 seconds |
| `git.fetch`                | `git fetch --no-write-fetch-head <remote>`, with the remote's own configured refspecs.                                                                                                                                                               | 120 seconds |
| `git.pull`                 | `git fetch` the upstream, then `git merge --ff-only --no-autostash --no-overwrite-ignore FETCH_HEAD`.                                                                                                                                                | 120 seconds |
| `git.startBranch`          | `git switch --quiet --no-track --create <branch>`.                                                                                                                                                                                                   | 60 seconds  |
| `git.push`                 | `git -c remote.<remote>.mirror=false push --porcelain <remote> refs/heads/<branch>:refs/heads/<branch>`, with `--set-upstream` when the branch has no upstream yet.                                                                                  | 120 seconds |

- With `git-create-branch`, `git.createBranch` takes `target` and `name` and returns `status`. It switches to a new local branch at the current commit, keeping uncommitted work. An existing name fails. The same agent and operation guards apply as for switching.
- With `git-switch`, `git.branches` takes `target` and returns `branches` in last-used order, then remote branches without a local name. Each has `name`, `remote` (null for local) and `inUse` for another worktree. `git.switchBranch` takes `target`, `name` and `remote` and returns `status`. A remote choice creates a tracking branch. The server refuses the switch if an agent is working there, the branch lacks the working folder or Git would overwrite changes.
- **`git.startBranch`** makes the name from the hint's first words and the server's setting for branch names, without a model. It adds `-2` to `-99` when a local branch or a known remote branch has the name. The changes and what is staged come along. It is refused while an operation is in progress. An older server answers `unknown_method`.
- **`git.writeMessage`** takes `session` and a boolean `staged`, and changes nothing. It returns `message`, one line of at most 200 characters, `generated`, and sometimes `body`, at most 4,000 characters with line feeds that stand an empty line below the message. A `body` comes only with `gitTextStyle` `custom`, when the rules ask for it, and is absent when there is none. The title writer writes it from the changes, the first request of the session and the subjects of the last 10 commits. With `staged` it describes only the index, with `paths` (1 to 1,000) only those files, otherwise every change with untracked files. When no model wrote it, `generated` is false and `message` is the title of the session, which can be empty. Without changes `message` is empty. The server keeps the last text of each session, so asking again about the same changes with the same rules asks no model. An older server answers `unknown_method`. It never reads a file that likely holds a secret.
- **Paths** travel on Git's input, never on its command line, so 1,000 long paths fit. A path that Git does not know and that matches nothing fails with `git_failed` with Git's reason, and nothing is staged. A path that names a folder holding a change fails with `not_found`, because Git would take every change in the folder. A staged rename is unstaged by naming both its paths. A path Git ignores is never staged, and `all` never stages an ignored file.
- **The message** is trimmed at both ends; an empty one fails with `invalid_params`, "Write a commit message first." The server never changes or adds to it: no trailer, no footer, no co-author line. What is committed is what is staged. There is no "commit all".
- **Commit.** With `git-commit-checkout`, `git.commit` accepts an optional `checkout` with the displayed `root`, `branch` (null when detached) and `head` (null before the first commit). The server checks all three before staging or committing in the same write slot. Separate staging calls can pass the same values as `expected`. With older servers the app checks status before committing. With `git-commit-index`, status includes an opaque `index` value. Send it in the checkout for staging, committing or publishing to reject a change to the staged files. After a staging call use the value from its returned status.
- **Push.** With `git-push-checkout`, `git.push` and `git.putOnGitHub` accept an optional `checkout` with the displayed `root`, `branch` and `head`. The server checks all three and pushes that commit to that branch. With older servers the app checks the latest status before pushing.
- **Push after commit.** With `git-push-expected`, `git.push` accepts an optional `expected` with the original repository `root`, the original `branch` and the new commit id as `head`. The server must still have the matching commit from `git.commit` and the same remote name and resolved push URLs it saw before committing. A mismatch or missing record stops the push. Git pushes that id to the named branch, then sets the upstream if needed. Without the feature, the client leaves the push to the user.
- **Remote for fetch and push.** The current branch's remote (`branch.<name>.remote`); else `origin` when it exists; else the only remote; else `no_remote`. Push looks at `branch.<name>.pushRemote` and `remote.pushDefault` first when they are set. Push stops with `no_remote` if the first configured remote is unavailable. The value `.`, which Git writes for a branch that follows a local one, counts as not set. A remote whose name starts with `-` or holds `=` is never chosen, as Git could read it as an option or split a setting at it.
- **Push** sends the current branch to the branch of the same name, even when its upstream has another name. It is never forced, with no `--force`, no `+` and no `--force-with-lease`, and it sets a missing upstream. When a clone does not fetch the new branch, the server adds a fetch mapping for that branch and records its remote tip. Tags follow the user's configuration.
- **Pull** is fast-forward only. It never makes a merge commit, never rebases and never stashes, whatever `pull.rebase`, `pull.ff` or `rebase.autoStash` say, and a pull that cannot fast-forward changes nothing. When it fails and the branch is both ahead and behind its upstream, it gives `diverged`. `updated` compares the HEAD before and after.
- **A failing hook** makes no commit, and the staged files stay staged. The message ends with the hook's last output line.

### Files that likely hold a secret

With `git-auto-stage`, `git.commit` accepts optional `all: true`. It stages all changes only when nothing is staged, in the same write slot as the commit. The same rule applies to `pullRequests.publish` with `commit.all`.

The server leaves a new file that most likely holds a secret out of `all`, in `git.stage` and in the commit of `pullRequests.publish`, and marks it with `leftOut` in the status. Staging it by its path always works. The writer of a commit text or of a pull request's text never gets the contents of such a file, new or not. When a commit of `all` in `pullRequests.publish` would hold nothing else, no commit is made, and the branch is published as it is.

A file counts by its name, in any case, or by its beginning:

- `.env`, and `.env.*` unless it ends in `.example`, `.sample` or `.template`.
- `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, and the names `ssh-keygen` gives private keys, such as `id_rsa`.
- `.npmrc`, `.netrc` and `credentials.json`.
- Any file that begins with a private key.

### Errors

| `code`                  | When                                                                                                                                                                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git_unavailable`       | Git cannot be started, is older than 2.34.0, or its version cannot be read. The message says which, and names the version found.                                                                                                                                                                          |
| `not_a_repository`      | A method other than `git.status` was called on a folder that is not in a Git working tree.                                                                                                                                                                                                                |
| `git_busy`              | The server already holds 64 Git commands waiting to run, so the client tries again in a moment. Or another write is running in the same repository: "Another Git action is running in this folder. Try again when it ends."                                                                               |
| `git_failed`            | Git ran and failed for a reason with no code of its own, such as a repository owned by another user. The message is Git's reason, with any credential in a URL replaced by `***`. For a write, every URL, and every URL or path of the remote at least four characters long, is replaced by "the remote". |
| `operation_in_progress` | A merge, rebase, cherry-pick, revert or bisect is in progress, or files are conflicted, for a write that cannot run then.                                                                                                                                                                                 |
| `no_branch`             | The HEAD is detached, for pull and push.                                                                                                                                                                                                                                                                  |
| `nothing_to_commit`     | Nothing is staged, before Git's commit runs or when it ends with nothing to commit.                                                                                                                                                                                                                       |
| `no_upstream`           | The branch has no upstream, for pull.                                                                                                                                                                                                                                                                     |
| `no_remote`             | No remote can be chosen, for fetch and push. With several remotes and none chosen, the message says to set the branch's upstream in a terminal.                                                                                                                                                           |
| `hook_failed`           | A hook stopped the commit or the push: Git ended with 1 while a hook of that action (`pre-commit`, `prepare-commit-msg` or `commit-msg`; `pre-push`) was executable where Git looks for it. The message ends with the hook's last output line.                                                            |
| `signing_failed`        | The commit could not be signed.                                                                                                                                                                                                                                                                           |
| `diverged`              | The pull could not fast-forward because the branch and its upstream each gained commits. The message names both.                                                                                                                                                                                          |
| `rejected`              | The remote refused the push, because it has commits the branch lacks, or by its own rule. The message holds up to 10 of the remote's `remote:` lines, each cut to 200 characters with control characters removed, 2,000 characters in all.                                                                |
| `authentication_failed` | Git could not sign in to the remote, or the remote's SSH host key is not trusted on this machine.                                                                                                                                                                                                         |

The existing codes apply to these methods too:

| `code`              | When                                                                                                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_params`    | The params do not match the schema: a target with both or neither of its ids, a path that breaks the rules, or `oldPath` on the `unstaged` side.                        |
| `not_found`         | The project, the session or the folder does not exist, or an untracked file is not one Git lists. For a stage or an unstage, a path names a folder that holds a change. |
| `permission_denied` | The server cannot enter the folder.                                                                                                                                     |
| `timed_out`         | Git did not answer within 30 seconds of the request's arrival, or a write did not end within its time limit, above.                                                     |
| `too_large`         | The reply would not fit in one frame. For a stage or an unstage of `paths`, the status passed 32 MiB, so the paths cannot be checked.                                   |
| `internal`          | The method failed in the server.                                                                                                                                        |

No message holds a path, a URL or anything the client sent beyond the names stated: a branch, an upstream and a remote, each cut to 200 characters. The `timed_out` message of a write says how long its limit was and, for a commit and a push, that the action may have happened.

### Newer values

`gitStatusResultSchema` rejects an entry `kind`, a `staged` or `unstaged` value, a `conflict` or an `operation` it does not know, and `gitDiffResultSchema` rejects a `shown` value it does not know. So a server adds such a value only together with a feature flag the client announced, and sends it only on a connection where the flag is in use. Until then, a client that meets one treats the reply as failed. A new field is added by growth, and an older reader drops it.

A client that calls a Git method on a server that does not have it gets `unknown_method`.

## Forge

`forge.account` reads the machine's sign-in for `{ "forge": "github" }`. The server uses the agent environment's GitHub CLI (`gh` 2.45.0 or later). It keeps the result for 60 seconds. Pass `refresh: true` to skip a stored result. Concurrent calls share a reading in progress.

| `state`       | Other fields                                                 |
| ------------- | ------------------------------------------------------------ |
| `signed-in`   | `login`, at most 39 characters.                              |
| `signed-out`  | `message` tells the user to sign in to GitHub in Whaleshark. |
| `unavailable` | `message` explains how to install or update `gh`.            |

Messages have at most 500 code points. A network or other API failure gives `forge_failed` and clears the reading. Four calls can run at once. When 32 more are waiting, another fails with `forge_busy`. The 30-second limit includes waiting (`timed_out`). Output over 4 MiB gives `too_large`.

Other forge operations use `forge_unavailable` and `forge_signed_out` when the program or sign-in is missing. A push remote outside the supported forge gives `not_on_forge`.

### Sign in to GitHub

A server that announces `github-sign-in` signs in to GitHub with a one-time code. `forge.signIn` takes `{ "forge": "github", "git": boolean }` and nothing else, and gives the `run`, a UUID. The server runs `gh auth login --hostname github.com --git-protocol https --web` as the user. With `git` it also asks for the `workflow` scope, as `gh` does in a terminal, and then runs `gh auth setup-git --hostname github.com`, which lets Git use the account. A client says so before the person starts.

`gh` asks nothing, opens no browser and gets no token, password or debug setting from the server's environment. What it prints is not sent, kept or logged.

The starting connection alone gets each change as a `forge.signInChanged` event with `run` and `change`. Every `state` but `waiting` ends the run.

| `state`     | Other fields                                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `waiting`   | `code`, such as `1A2B-3C4D`, and `link`, an address on `https://github.com/`. The client shows the code and opens the link on the computer the person sits at.   |
| `signed-in` | `login`, from the account read again. `git`: `set-up`, `left-alone` when it was not asked for, or `failed` when GitHub is signed in and Git could not be set up. |
| `failed`    | `message`, at most 500 code points. No code within 30 seconds is a failure too.                                                                                  |
| `stopped`   | None. After `forge.signInStop` with the `run`, from the starting connection. Once the person has approved the code, it no longer stops anything.                 |
| `timed-out` | None. Nobody used the code within 15 minutes.                                                                                                                    |

One sign-in runs at a time on a machine, and another fails with `setup_busy`. It stops when its connection ends. `forge_unavailable` says how to install or update `gh`. While the server's environment has `GH_TOKEN` or `GITHUB_TOKEN`, which `gh` uses in place of a sign-in, `forge.signIn` fails with `not_allowed`.

### Forge browser

With `kept-filters`, the apps share `forge.issueFilters` and `forge.pullRequestFilters` as personal settings. Each holds up to 20 entries in menu order, each with a distinct `name` and the `filter` of the corresponding list, including `sort`.

Every read takes a Git `target` with either `project` or `session`. Pull request browsing uses the current branch's tracked remote when several remotes exist and one is configured. Other reads use the push remote of that folder on the machine that owns it. The lists and individual issues and pull requests include the `repository` as `{ forge, owner, name }`. Item numbers range from 1 to 2,147,483,647. No text parameter accepts NUL.

- `forge.issues` and `forge.pullRequests` take optional `filter`, `cursor`, `limit` and `refresh`. They return summaries in `items`, the forge's `total`, the count of skipped `unreadable` items, `next` and `capped`. The default limit is 30, with a range of 1 to 50. Only the first 1,000 search results are reachable. When the cap cuts the list short, `capped` is true and `next` is null.
- `forge.issue` takes `number` and optional `refresh`. The `issue` includes its body, parent, sub-issue counts, up to 50 sub-issues, the first `commentPage`, `locked` and the viewer's permissions. It also gives `closedBy`: up to 10 pull requests of the same repository that close it, each with `number`, `title` and `state` (`open`, `draft`, `merged` or `closed`), and `closedByMore` when the forge holds more than it read. A pull request's details give `closesIssues` (`number`, `title`, `state`) and `closesIssuesMore` the same way. They come in the same forge read as the rest of the details, never in lists, and an older server leaves them out.
- `forge.pullRequest` takes `number` and optional `refresh`. The `pullRequest` adds the description, full check counts and up to 100 checks, the last 100 commits, the latest review per reviewer up to 50, and up to 20 requested reviewers. It includes up to 100 review threads, unresolved first, each with its first 10 comments. It also gives the first `commentPage`, allowed `mergeMethods`, `locked` and the viewer's permissions. Both summaries and details include up to 10 `sessions` on this machine: first those linked to the pull request, most recently linked first, then those started from it, then, when `fromFork` is false, those whose worktree is on its head branch in the same project. `fromFork` is true when the head branch lives in another repository, and absent from an older server. Issue summaries and details give `startedSessions`: up to 10 sessions of the same project started from the issue, newest first. `sessions.start` takes an optional `from` with `kind` (`issue` or `pullRequest`) and `number` to record that link; an older server ignores it.
- `forge.markSeen` takes a pull request `number` and the `updatedAt` it was shown with, and replies with an empty object. The server keeps the latest such time per pull request, for every client, and calls no forge. Pull request summaries and details then give `unread`: true when the pull request's `updatedAt` is later than the time it was last seen, false when it was never marked or has not changed since. A client marks a pull request seen when a person opens it, and again after its own change to it. An older server gives no `unread` and answers `forge.markSeen` as an unknown method.
- `forge.changedFiles` takes a pull request `number` and optional `cursor` and `refresh`. Pages cover up to 100 source files, including skipped records counted in `unreadable`. Each entry in `items` has a `path`, `change`, `additions`, `deletions`, `binary` (true only when known) and, on a rename, `oldPath`. Use `next` with the same number. It is null at the end or at 3,000 files. Every page has `filesCapped` true if there are more than 3,000 files.
- `forge.fileDiff` takes a pull request `number`, the exact current `path` (a Git path of at most 4,096 UTF-8 bytes) and optional `refresh`. It searches the first 3,000 files. The result follows `git.diff` with one extra reason for hiding lines, `shown: "unavailable"`, for a missing or incomplete patch. Hidden diffs retain `added` and `removed` unless known to be binary.
- `forge.startText` takes `number` and `kind` (`issue` or `pullRequest`). It gives editable `text` of at most 16,384 code points, with GitHub content in a `forge-quote` fence. With `forge-start-remote`, a pull request can include its `repository` to get the matching fetch `remote` or a `no_remote` error. The server checks the remote on every request. The app passes the original owner, name, remote, proposed branch and comparison base in `sessions.start` as `from.source`. Choosing another worktree base keeps the original repository. When fetching is enabled, Git also fetches the comparison base. It starts no session and sends no message. File pages, diffs and start text are cached for 15 seconds.
  With this feature, `sessions.start` accepts `from.source` for a pull request. It holds `owner`, `name`, the matched `remote`, the proposed starting `branch` and the comparison branch `base`. Changing the worktree choice leaves this source intact.
- With `forge-comment-kind`, both `forge.comments` and `forge.comment` accept an optional `kind`. Use `issue` for the push repository and `pullRequest` for the tracked repository. Omitting it keeps the pull request default.
- `forge.comments` takes `number` and optional `cursor`. Each page gives `items` and `next`, with up to 50 conversation comments in oldest-first order. Comments have no search cap.
- `forge.comment` takes a comment `id` of 1 to 200 ASCII letters, digits, underscores, hyphens or equals signs. It returns one `comment`, including for a review thread.
- `forge.choices` takes optional `refresh`. It returns `labels` and `assignable` people, up to 500 each, and `milestones`, up to 100 open and 100 closed. Each has `items` and a `more` flag.
- `forge.runs` lists the latest CI runs first. It accepts optional `filter`, `limit` (1 to 50, default 30), `cursor` and `refresh`. The result has `repository`, `items`, `total`, `unreadable`, `next` and `capped`. Unreadable runs count towards the first 1,000. When that cap excludes further runs, `capped` is true and `next` is null.
- `forge.run` takes a run id in `run` and optional `refresh`. It returns the `repository` and the `run` with the latest attempt's `jobs` and their `steps`, plus `canRerun` and `canCancel` for this sign-in. At most 300 jobs and 100 steps per job fit, with job headers taking priority over steps within 2 MiB of UTF-8 JSON. `jobsMore` and each job's `stepsMore` count all omissions.
- `forge.log` takes a completed `job`, `from`, `count` (1 to 2,000) and optional `refresh` to download again. Only complete lines within the last 64 MiB are kept. `total` counts those lines, `dropped` counts earlier lines and `complete` means none were lost. Start at retained line 1 or later, or count back from the end with a negative number. For example, use `-200` and a count of 200 to see the end. A page fits 1 MiB of UTF-8 JSON. A negative range reaching the end keeps the suffix that fits. Each entry in `lines` has a `line` number, `time` (epoch milliseconds or null), `text` and `cut` if shortened to 2,000 code points. Use the first number to page back. When `more` is true, continue at the last number plus one.
- `forge.logEnd` takes a completed `job` and gives the lines that explain how it ended: up to its last `##[error]` line, or the end of the log when there is none, without blank lines or group markers. It holds at most 40 `lines`, like those of `forge.log` and with the same line numbers, in at most 32 KiB of UTF-8 JSON, and the log's `total` lines. The server reads only the last 256 KiB of the log, keeps it in memory for the one call, and neither stores nor logs it. It reads the forge only when called.
- `forge.logSearch` takes a `job` and literal `text` of 1 to 200 code points. It searches displayed text ignoring case. `matches` lists the first 200 matching retained line numbers in order, once per line. `more` reports a further match. `forge.log`, `forge.logSearch` and `forge.logEnd` remove colour codes, controls other than tab and leading timestamps from text, and redact forge tokens before display or search. An unfinished job gives `not_found`. A log over 512 MiB gives `too_large`.

Run filters are optional. Give a `branch` of 1 to 255 UTF-8 bytes or a `pullRequest` number to use its head branch. A changed head branch invalidates the cursor. Other filters are `event` (1 to 50 lower-case ASCII letters or underscores), `actor` (a login) and `status` (`queued`, `running`, `completed`, `failed` or `passed`).

Run, job and step status is `queued`, `waiting`, `running` or `completed`. The `result` is null while unfinished. A run links up to ten `pullRequests`, with `pullRequestsMore` true if any were omitted. A pull request check may include both `run` and `job` when the forge identifies them. A check may also give `result` (as for a run: `passed`, `failed`, `cancelled`, `skipped`, `timed-out`, `needs-action` or `neutral`, null while unfinished), and `startedAt` and `completedAt` in milliseconds or null. A check from an older server has none of them; its `state` still counts a cancelled or timed-out check as `failed`. Treat these ids as opaque strings of up to 40 characters and pass them back unchanged.

Issue and pull request filters are optional. The default list shows open items sorted by most recently updated. Set `state` to `open`, `closed` or `all` and `sort` to `updated`, `created` or `comments` in descending order. The server searches `query` as literal words on one line of up to 256 code points. Use a login or `@me` for `author` or `assignee`, or `none` for unassigned items. All `labels` must match, up to five names. Give a milestone title in `milestone`, or `none` for issues without one.

Pull requests also accept `state: "merged"`, a boolean `draft`, `review` (`required`, `approved`, `changes-requested` or `requested-from-me`) and `checks` (`passed`, `failed` or `pending`).

Pass a non-null `next` as the next `cursor` with the same method, repository, filters and page size. For a conversation, use `forge.comments` with the same item number. A changed list or server restart invalidates the cursor. On `invalid_params` for a stale cursor, start again without it.

Treat all text as untrusted, including invisible and directional characters. A deleted author is null. Bodies have at most 65,536 code points. Each result stays below 4 MiB of UTF-8 JSON, including at most 2 MiB of body text. If a comment has `cut: true`, use its `id` with `forge.comment` to read it separately.

The server caches lists for 30 seconds, details and comments for 15 seconds, and choices for five minutes. Pass `refresh: true` where available to read again, including the sign-in. Concurrent requests share a read. A missing item or a number of the wrong kind gives `not_found`. A refused operation gives `forge_no_permission`. During a rate limit, even cached reads and refreshes fail with `forge_rate_limited`. The server does not retry.

#### Acting on issues and CI runs

Send one request for each explicit action by a person. Before closing an issue, show the reason and any comment that will be posted first and ask for confirmation. Before removing a sub-issue, confirm that only the link goes away. Show the run and ask before cancelling it. Dismissal sends nothing. A rerun needs no second question. These methods have no agent route, background trigger or automatic approval.

Each request includes `target`, the `repository` shown by the read and the `login` from `forge.account`. The server resolves the push remote again and checks the sign-in before each change. A different repository or login gives `forge_conflict`. Reload before acting again. Each request and result fits in 1 MiB of UTF-8 JSON. One 30-second deadline covers all steps.

- `forge.createIssue` takes `title`, `body`, `labels`, `assignees`, `milestone` and a `parent` issue number or null. It returns the new `issue` summary. Show any `metadataFailed` or `parentFailed` message (up to 1,000 characters each). The issue exists even if GitHub omitted metadata or the separate parent link failed.
- `forge.editIssue` takes `number`, at least one of `title` and `body`, and `expectedUpdatedAt` from the issue in milliseconds. It returns the `issue` summary. A fresh timestamp mismatch gives `forge_conflict`. Another edit can still race the check. For both methods use a non-blank single-line title of up to 256 characters before trimming and a body of up to 65,536 characters, possibly empty. Only the title is trimmed.
- `forge.setIssueState` takes `number`, `state` (`open` or `closed`) and an optional `comment`. Only closing takes a `reason` of `completed` (default), `not-planned` or `duplicate`. Only a duplicate takes `duplicateOf`, the required number of another issue in this repository. The result holds the `issue` summary. If the comment succeeds and the state change fails, the error starts with “Commented. ”.
- `forge.addComment` takes the `number` of an issue or pull request and a `body`. It returns the posted `comment`. Both ways of commenting require non-blank text apart from the footer, up to 65,503 characters including whitespace, with valid Unicode and no controls except tab, CR and LF. The server adds two LF characters and `<sub>Sent from Whaleshark</sub>` once. Issue titles and bodies have no footer. The optional `fromApp` flag on conversation and thread comments reports whether the full body ends with this line, ignoring trailing whitespace. It can be absent on older messages or when the body was never fetched.
- With `review-requests`, an open pull request can have `viewer.canRequestReviews` and `requestedTeams` by slug. When allowed, use `forge.choices` with `reviewers: true` for people and repository teams. Pass `next` back as `cursor` for more names. `forge.requestReviews` takes the destination, `number`, `reviewers` by login and `teams` by slug (one to twenty in all). Set `remove` to take back those requests. On `accepted: true` refresh the pull request.
- `forge.setLabels`, `forge.setAssignees` and `forge.setMilestone` each take `number` and the field they replace. With `forge-issue-version`, send the issue’s `updatedAt` as `expectedUpdatedAt`. A different version returns `forge_conflict` before the write. Supply the complete set of up to 50 distinct existing `labels` by non-blank name (up to 100 characters), up to 10 distinct `assignees` by login (1 to 39 characters), or a `milestone` number. Empty lists and a null milestone clear the field. Never submit a partial summary as a complete set. The result returns that field with its full objects.
- `forge.addSubIssue` and `forge.removeSubIssue` take a parent `number` and a different `child` issue number in the same repository. They return `subIssues` with `total` and `completed`.
- With `github-run-approval`, a held fork run may include `approval` in `forge.run`. Show its `login`, `fork`, PR `number`, changed `.github` paths in `files` and the run’s `headCommit` before asking. Only a person may send `forge.approveRun` with that `run` id and `headCommit`. The reply contains the checked summary. Refresh for the new state.
- `forge.rerunRun` takes `run` and the boolean `failedOnly`. `forge.cancelRun` takes `run` for ordinary cancellation. With `forge-confirmation`, send the confirmed attempt number as `expectedAttempt`. If a fresh read shows another attempt, the server returns `forge_conflict` before requesting cancellation. Pass the exact run id (1 to 40 positive decimal digits, no leading zero), never its displayed number. The returned `run` summary is read once on acceptance and may still show the previous state.

A successful or uncertain change invalidates this repository’s cached reads. If a reply is lost or a later step fails, show the outcome and reload the item. Never replay the request automatically.

#### Acting on pull requests

Send a write only for a person’s explicit action in a connected app. Ask for confirmation before closing without merging and before merging. For a merge show the repository, number, base, method, head commit and any title and message. Dismissal sends nothing. Enabling automatic merging is a separate explicit choice of method and authorises the forge to merge when its rules allow. Never approve, retry or switch methods automatically.

Include `target`, `repository`, `login` and `number` on every request. The same destination checks and 30-second deadline apply. Requests and results fit in 1 MiB of UTF-8 JSON, except that a review request can use 14 MiB. Send the exact head commit shown (40 or 64 hexadecimal digits) for `commit` or `expectedHead`. If it moved, reload on `forge_conflict`. A disallowed merge method gives `invalid_params`.

- `forge.lineComment` takes `commit` and a line comment. Use the exact current `path` from `forge.changedFiles` even on a rename, the `side` (`old` or `new`), the whole-file `line` from the diff and a `body`. For a range add a strictly earlier `startLine` on the same side. Both numbers range from 1 to 2,147,483,647.
- `forge.reply` takes a `thread` id and `body`. Both comment methods return the posted `comment`. Read the threads again. For the conversation use `forge.addComment`.
- `forge.review` submits `commit`, `event` (`approve`, `request-changes` or `comment`), `body` and 0 to 50 line `comments` together. The returned `review` has `state` (`approved`, `changes-requested` or `commented`) and `submittedAt` in milliseconds. Every comment, reply and review body follows the 65,503-code-point limit, text rules and footer of `forge.addComment`. Only an approval can have an empty body, which posts just the footer.
- `forge.resolveThread` takes `thread` and a boolean `resolved` and returns the `thread` with its `id` and `resolved` flag. Thread ids have the same format as comment ids. A missing or mismatched thread gives `forge_conflict`.
- `forge.editPullRequest` takes `expectedUpdatedAt` in milliseconds and at least one of `title` and `body`, with the limits and conflict check of `forge.editIssue`. `forge.setDraft` takes a boolean `draft` and `forge.setPullRequestState` takes `state` (`open` or `closed`). Each returns the `pullRequest` summary.
- With `github-revert`, `forge.revertPullRequest` takes `title`, `body` and `draft` when the merged pull request has `viewer.canRevert`. It returns the new pull request’s `number`.
- `forge.updateBranch` takes `expectedHead`. On `accepted: true` the forge updates the branch in the background. Read again to see the result.
- `forge.merge` takes `expectedHead` and `method` (`merge`, `squash` or `rebase`). With `forge-confirmation`, send the confirmed base branch name as `expectedBase`. A changed base gives `forge_conflict` before the merge request. For merge and squash only, optional `title` and `message` follow the edit limits. Edits and merge text get no footer. A confirmed merge returns `merged: true` and `commit` (null if absent). Display `merge_refused` as plain text, revealing directional characters. Unknown mergeability still permits a merge attempt.
- `forge.setAutoMerge` takes `enabled`. Include both `method` and `expectedHead` when enabling and neither when disabling. The returned `autoMerge` has `enabled` and `method` (null when off).

After a confirmed merge, close, reopen, draft change or change of automatic merging the server refreshes all linked sessions separately. If a write may have happened or a follow-up read failed, reload before deciding what to do next.

## Pull requests

A session can link to several pull requests, see [Session links](#session-links). Everything in this section except `pullRequests.watch` means its main one: the open one of the branch the session is on, else the open one linked last, else the one linked last. In the directory, `session.data.pullRequest` is either `null` or a summary with `number`, `state` (open, draft, merged or closed), `checks` (none, pending, passed or failed), and the counts `failed` and `pending` capped at 99,999 each. `landing: true` marks an open one that merges without anyone, because automatic merging is on or it is in a merge queue. Failed checks, a conflict or a missing review do not change it. It is absent when neither is so, for a draft, merged or closed one, and when the server does not know. Treat an absent `pullRequest` as `null`. Only a change to this summary produces a directory change.

- `pullRequests.get` takes `session`. It reads the database and Git locally. It returns the stored `pullRequest` or `null`, the current `branch` or `null` for detached HEAD, whether it has an `upstream`, the push `repository` as `{ forge, owner, name }` or `null` without a supported remote, and `suggestedBase`. The suggestion is the head of the linked, open pull request the branch was started from, else the worktree's remote base if its remote matches, then the remote's locally recorded default branch, otherwise `null`.
- `pullRequests.refresh` takes `session` and optionally `force`. It returns the same fields after reading the forge. It reads every open linked pull request and issue, each in its original repository, even if the push remote changed. With `force` it also reads the merged and closed ones. When no linked pull request is of the current branch, it searches for one. It fails when the main one could not be read.
- Both readings include the stored `linkedRepository` and the full `watch`. Both are null without a link. A missing field indicates an older server.
- `pullRequests.watch` takes `session`, the `repository` and `number` (1 to 2³¹−1) of a linked pull request and a boolean `on`. Each pull request has a watch of its own. It returns `{ watch }` after the initial read. A session without links gives `not_found`, a pull request that is not linked gives `forge_conflict`, and starting can fail with `pull_request_closed`, `session_archived` or `limit_reached`. Up to 20 watches may run, including pauses. The `pull_request_watch` tool takes `on` and an optional `number`, which it needs when several are open, and always requires a person's approval.
- A directory link carries `watch`, null by default. A summary has `state`, `wakes` (0 to 5), `reason` and `until`. Missing reason and time mean null. State and reason are open words of 1 to 16 lowercase ASCII letters or hyphens. An active watch is `on` or `paused` with a reason of `rate-limited`, `signed-out` or `unavailable` and a retry time. A retained `stopped` watch gives `merged`, `closed` or `five-wakes`. The full watch adds `on`, `by` (person or agent), `since`, nullable `lastWakeAt` and `pending` (0 to 50). Times are epoch milliseconds.
- The server checks about once a minute. New failures and comments without the Whaleshark footer are grouped into queued follow-ups at least five minutes apart. Each user item has `automatic: "watch"` and the decimal pull request number as `automaticId`, without a sender. Its text starts with the number and repository. Archiving the session or unlinking the pull request clears the watch.
- `pullRequests.generate` takes `session`, a boolean `includeChanges` and an optional `base` branch (up to 255 UTF-8 bytes). It compares local commits against the push remote's base. With `includeChanges` it includes staged changes if any, otherwise working changes and non-ignored untracked files. The base defaults to the suggestion above, then the forge's default. Only that last lookup contacts the forge. The editable result holds a one-line `title` (1 to 100 code points), Markdown `body` (up to 8,000), the chosen `base`, `generated` (false for a plain suggestion) and `cut` (some input was omitted). A title writer without this operation gives `unsupported`. Concurrent identical calls share an answer. Different parameters for the same session give `generation_busy`.
- `pullRequests.publish` takes `session`, a one-line `title` (1 to 256 code points after trimming), `body` (up to 65,536 code points, passed unchanged), and a boolean `draft`. Optional `base` names a branch in the push repository, up to 255 UTF-8 bytes. Without it the server uses the suggestion or asks the forge for its default. Publishing the base itself gives `same_branch`.

The full link has `number`, nullable `url`, `title`, `state`, `head`, `base`, `headCommit`, `checks`, `checkedAt` (milliseconds since the epoch) and `linkedBy`. A branch lookup writes `branch` and publish writes `published`. The other kinds are in [Session links](#session-links). Treat unfamiliar link kinds like any other link. Checks include a `summary`, full `counts` for passed, failed, pending and skipped, up to 100 `items` with a name, state and nullable URL, and a `truncated` flag.

Publish checks the branch, Git state, remote, sign-in and base before writing. Optional `commit` has a `message` as for `git.commit` and a boolean `all`. When true, it stages all changes first if nothing is staged. Otherwise it commits only the index. The commit and push share the folder's Git write slot. Another publish of the session gets `git_busy` until the first finishes. Publish reuses an open or draft pull request without editing it. The reply has `created`, the new `commit` id if any, `pushed` with the remote and branch as in `git.push`, and the full `pullRequest`. If a later step fails, the error message says which Git steps succeeded.

A turn ending refreshes a session with links or one with an upstream on a forge. Refreshes run one at a time per session and concurrent requests share one follow-up. Within 15 seconds of completion the server returns the stored links. A user refresh with `force: true`, a successful session push and a publish bypass that interval. Background errors leave the session and its links unchanged. There is no polling.

## Phones

A server that announces the `phones` feature lets phones in to its computer over SSH.

`phones.pair` makes a code that lets one phone ask. The server makes an Ed25519 key pair, puts the public half into the user's `~/.ssh/authorized_keys` and the private half into the code only. The line lets that key run one command, which asks to be let in, and has its own end time. Before it answers, the server checks that the SSH server takes the key.

- `port` is the SSH server's port. The server looks for it when it is missing. `reached` holds the `host` and `port` where the client reached this computer over SSH and the host `keys` it was shown there. The address goes into the code only when one of the keys is this computer's.
- `state: "code"` gives the number `pairing`, the computer's `name` and `user`, the code's `text`, its `addresses`, the addresses `omitted` to keep it small, and `expiresInMs`. The text holds a secret: a client shows it only while it asks for a phone.
- `state: "unavailable"` gives a `reason`, an open word, a `message` for the person and sometimes a `command` to run on the server's computer.

A code works for five minutes and one phone. It ends when a phone has asked, when `phones.cancel` or another `phones.pair` of the connection comes, and when the connection or the server ends. Its line is then removed. A server that starts removes the lines a crash left behind.

The connection that made the code gets each change as a `phones.pairing` event. `asked` has the phone's `name` and a six-digit `number` that the phone shows too. `phones.answer` answers it, from that connection only. `let-in` follows when the phone's key is in the file, and `connected` when the phone then connects. `already` says that a phone which was let in before scanned the code. `expired`, `left` and `failed` end the code.

The code's text is lines of ASCII, each ended by a line feed:

```
whaleshark-pair 1
name studio
user sam
addr 192.168.1.20 22 ssh-ed25519 AAAAC3...
once BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc
```

There are one to four `addr` lines, best first, with an address, a port and the host key to expect there. `once` holds the 32-byte private seed in base64 without padding. A reader ignores a line whose first word it does not know.

A phone signs in with the `once` key and runs any command. Its input is one line of JSON of at most 2,048 bytes, with the raw 32-byte Ed25519 public `key` in base64 and a `name`. The output is lines of `WHALESHARK-PAIR 1` and a status: `waiting`, then `let-in`, `refused`, `closed`, `expired` or `failed`. `used`, `not-running` and `invalid` come instead of `waiting`. The phone leaves by ending its input. The number is the first four bytes, as a big-endian integer modulo 1,000,000, of the SHA-256 of `whaleshark-phone-number 1`, a line feed, the one-time public key and the phone's public key.

`phones.ask` carries the phone's request from that command to the server, and `phones.answered` the answer. A phone that scans a code and gets in with its own key sends `phones.arrived`.

A phone can also be let in without a code, by its own line in the file. Once connected, a phone sends its name with `phones.introduce` when both sides announced `phone-names`. The server cleans it like the name in `phones.ask` and keeps it only for a phone that has no name yet. With the name, a phone may send its Ed25519 public `key`, base64 of 32 bytes. An earlier server ignores the key. A connection that is not a phone's gets the same empty reply.

The line of a phone that was let in starts with `restrict` and a forced command that names the phone in `WHALESHARK_PHONE` and then runs what the phone asked for. Before each command it looks for the phone's own line in `~/.ssh/authorized_keys`. When the line is gone, or the file cannot be read, it writes one line to standard error and exits with 77. It does not depend on the server's program. `attach` tells the server the name.

`phones.subscribe` lists the phones whose lines are in the file. Each has an `id`, a `name`, `addedAt`, `lastConnectedAt` (milliseconds since the epoch or null) and `connected`. `addedAt` is when the phone was let in with a code, or else when it first connected. `phones.remove` takes the phone's line away and ends the connections the server knows for it. `keyElsewhere` says that the same key is also on a line that Whaleshark did not write. An entry may have the `key` of its line and `device`, `phone` or `computer`, which says what app last connected with it. An earlier server leaves both out.

The same reply and `phones.changed` may have `byHand`: the Android apps that are connected now without a line that Whaleshark wrote, for example because the person copied the phone's key there. Each has an `id`, a number that names it while it is connected, a `name`, and the `key` that the phone sent with `phones.introduce`. The name is `Phone` until the phone has sent one. The entry goes away with the connection, and connections with the same key share one entry. `phones.remove` does not take it, because Whaleshark changes only its own lines. A client shows it apart from the phones it can remove. An earlier server leaves `byHand` out, and an earlier client ignores it, so there such a phone does not show.

A client can tell from the `key` that entries of two computers are the same phone. The name says nothing about that. What a phone says about itself, its name and its key, is for showing only and decides nothing about access.

A client with a connection of its own can also let a device in without a code: `phones.letIn` takes its Ed25519 `key`, base64 of 32 bytes, and its `name`. The line, the list and the limit are the same as with a code. A key that is let in already keeps its line. See [Asking for access](#asking-for-access) for how a person comes to that. A server answers it when it announces `other-computers`.

## Session links

A server that announces the `session-links` feature links up to 50 pull requests and 50 issues to a session, each named by `repository` (`{ forge, host, owner, name }`) and `number`. Linking one again updates it. In the directory, `session.data.links` is absent without links, else `{ pulls, issues, state }`: the two counts, and the most urgent state of the pull requests, null without any. The states, most urgent first:

- `failed`: a check failed, or it conflicts with its base.
- `attention`: it can be merged as it stands, changes were asked for, or it waits for a review by the person signed in to the forge.
- `running`: checks are pending.
- `open`: open or a draft, with none of the above.
- `done`: merged or closed.

`state`, `urgency`, `review` and `linkedBy` are open words. Treat an unknown `state` as null.

| Method          | Params                                                       | Result                            |
| --------------- | ------------------------------------------------------------ | --------------------------------- |
| `links.list`    | `session`                                                    | `pulls`, `issues`, `stacks`       |
| `links.refresh` | `session`, optional `force`                                  | the same, and `problems`          |
| `links.get`     | `session`, `repository`, `number`                            | `link` and the full `pullRequest` |
| `links.add`     | `session`, and `number` with optional `repository`, or `url` | `added` and the new `links`       |
| `links.remove`  | `session`, `kind`, `repository`, `number`                    | the new `links`                   |

- `kind` is `pullRequest` or `issue`. `links.add` finds out which one a number is. Without `repository` the number is in the push repository of the session. A full session gives `limit_reached`.
- `pulls` has the most urgent first and keeps the layers of a stack together, bottom first. Each has its `state`, `urgency`, check `summary` and `counts`, `conflict` (null until the forge says), `review` (`approved`, `changes-requested`, `required` or null), `reviewRequested`, `ready`, `stack`, `watch`, and `main` for the one that `pullRequests.get` means. `issues` has the newest link first.
- `linkedBy` is `branch`, `published`, `tool` (an agent named it), `person`, `stack` (another layer of a linked pull request), `started` (the session was started from it) or `created` (an agent created the issue).
- A stack has its `base` branch, its `size` and the linked `pulls` bottom first. `position` counts from 1. The forge's own stacks come first. Otherwise a pull request whose base is the head of another open or merged linked one in the same repository sits on it. A pull request from a fork is in no stack.
- `links.refresh` reads like `pullRequests.refresh`, but one item that cannot be read only adds an entry to `problems`, with its `kind`, `repository`, `number`, and the `code` and `message` of the error. It fails when nothing could be read.
- After an unlink the server does not link that item again by itself. `links.add`, publishing it or an agent that names it brings it back.

## Worktrees

A project's new worktrees start from a base, on a new branch, in a folder of the worktree folder named after the repository and the branch. `worktrees.bases` lists the bases, and `projects.setWorktreeSettings` changes a project's worktree settings. Neither changes the repository.

| Method                         | Params                                                                                                                                  | Result           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `worktrees.bases`              | `project`: a project's id.                                                                                                              | Below.           |
| `projects.setWorktreeSettings` | `project`: a project's id, and one or more of `copyIgnored`, `worktreeByDefault` and `defaultBase`. It is one change, and needs no Git. | An empty object. |

A base is one of:

| `kind`    | Fields                                     | Meaning                                                                                                                                           |
| --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current` | None.                                      | The commit checked out in the project's folder.                                                                                                   |
| `local`   | `branch`.                                  | A local branch.                                                                                                                                   |
| `remote`  | `remote`, `branch`, and `fetch`, optional. | A remote's branch. Unless `fetch` is `false`, that one branch is fetched first; with `fetch` `false`, the remote-tracking branch as last fetched. |

A `branch` or `remote` a client sends is 1 to 255 bytes and a valid branch name as Git checks it, not starting with `-`.

### `worktrees.bases`

The result reads only what the repository has. It never fetches.

- `current`: `branch`, the branch checked out in the project's folder or `null` when the HEAD is detached, and `commit`, its short id or `null` with no commit yet.
- `local`: up to 200 local branches, each as `branch`, newest commit first.
- `remote`: up to 500 remote-tracking branches, each as `remote` and `branch`, newest commit first, without the remotes' `HEAD` entries.
- `default`: the base used when the user picks none: the project's `defaultBase` when it is set and still exists; else the branch `refs/remotes/<remote>/HEAD` names for the current branch’s fetch remote, as a `remote` base with `fetch` `true`; else `current`.
- `truncated`: whether either list was cut or left a name out. `omitted`: how many names were left out because they are longer than 255 bytes, hold a control character, are not UTF-8 or start with `-`.
- `defaults`: the project's `copyIgnored`, `worktreeByDefault` and `defaultBase`.

A project folder that is not in a Git working tree, or is in a bare repository, fails with `not_a_repository`, "This project's folder is not in a Git repository". Git missing or older than 2.34.0 gives `git_unavailable`, too many waiting Git commands `git_busy`, and 30 seconds after the request's arrival `timed_out`.

### Per-project settings

| Setting             | Values                                                                                                                                                                                                                                                | Default          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `copyIgnored`       | Up to 30 paths relative to the project's folder, each 1 to 200 bytes with `/` between parts. A part may use `*` and `?` to match within it. `**`, a `.` or `..` part, a leading `/`, an empty part, a `.git` part and control characters are refused. | `.env`, `.env.*` |
| `worktreeByDefault` | Whether a new session starts with a worktree chosen.                                                                                                                                                                                                  | `false`          |
| `defaultBase`       | A base, or `null` for the default rule above. It is stored as given.                                                                                                                                                                                  | `null`           |

Only the files Git ignores in the project's repository are copied into a new worktree, never through a link, at most 1,000 files and 100 MiB. The settings are kept out of the directory. An unknown project fails with `not_found`, and invalid params with `invalid_params`, changing nothing.

`projects.add` refuses a folder that is the worktree folder or inside it with `not_allowed`, "This folder is a worktree Whaleshark made for a session".

### Sessions in worktrees

| Method              | Params                                                          | Result                                                                     |
| ------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `sessions.worktree` | `session`: a session's id.                                      | `folder`, `sessionFolder`, `branch`, `base`, `state` and `created`. Below. |
| `worktrees.check`   | `session`: a session's id.                                      | What a removal would lose, and a `fingerprint`. Below.                     |
| `worktrees.remove`  | `session`, `fingerprint`, and `deleteUnpushedBranch`, optional. | `removed`: `true`, or `false` with a new `check`. Below.                   |

`sessions.start` with `worktree` makes a new worktree first and starts the session in it. `worktree` has `base`, a base as above, and optionally `branch`, a branch name used as it is, or `hint`, words the branch name is formed from, each at most 500 characters. The session then works in the worktree: its agent, its Git and file methods and its terminals run in `sessionFolder`, the worktree's folder for the project. The result adds `copied`: the `files` and `bytes` copied of the project's `copyIgnored` files, up to 20 `skipped` files each with a `reason`, `skippedCount`, and `limit`, the limit that stopped the copy, or `null`.

- The Git writer writes a name from `hint` if it can name branches. With no writer set, the session's agent does this. The worktree is made on a name from the first words of `hint`, and its branch is renamed before the session starts. The folder keeps the first name. The start waits at most 10 seconds for the model after the worktree is made. Without an answer in time, or with one Git refuses as a branch name, the first name stays. A name already taken gets `-2` to `-99`.
- The checks of a plain start run first. A failed creation fails with its own error, such as `not_a_repository`, `branch_exists`, `invalid_branch` or `fetch_failed`, and leaves no session, worktree, folder or branch behind.
- A worktree belongs to one session. Its folder and its branch are not given to another until it is `removed`, also while it is `missing`: a formed name gets the next suffix, and a given one fails with `branch_exists`, "The branch <name> belongs to another session's worktree."
- A base that does not have the project's folder fails with `not_found`, "The chosen base does not have the project's folder, so a session cannot start there."
- At most 4 starts with a worktree run at once on the server. A fifth fails with `git_busy`, "Four worktrees are being made already. Try again when one is ready." Each running start holds a place under the limit on sessions, so a start, an unarchive or a send to an archived session fails with `too_many_sessions` when those places fill it.
- A worktree that a stopped or crashed server left half made is removed when the server next starts, with its branch unless the branch moved or is checked out in another worktree. A start with a worktree waits until that is done.

A session's worktree is `ready`, `missing` when its folder is gone or is no longer the linked worktree the server made, or its `sessionFolder` is gone or reached through a link, or `removed`. The server marks each worktree it makes in Git's record of it, so one made again by hand at the same path stays `missing`. The server checks each worktree when it starts, and a session's worktree before each send, compaction and queued message, and again before it opens an agent there. A turn whose worktree is found missing then ends as failed, with the message below. A check that takes more than 2 seconds counts the worktree as present. A send or a compaction to a session whose worktree is missing fails with `worktree_missing`, "This session's worktree is gone: <folder>. Remove it to clear Git's record of it, or start a new session", and changes nothing, and its queued messages wait. A worktree found again is `ready` again. Sends and compactions of one session are taken in the order they came in.

`sessions.worktree` gives the worktree of a session, archived or not: `folder`, the worktree's top folder, `sessionFolder`, `branch`, the branch it was made on, `base`, the base as `given` and the `commit` it started from, `state`, and `created`.

`worktrees.check` reports what removing the session's worktree would lose: `present`; `changed`, `untracked` and `ignoredChanged`, each a `count` and up to 20 `paths`; `unpushed`, the branch's commits found on no other branch and no remote, as a `count`, `more` and up to 10 `commits`; `operation`, a merge or the like in progress, or `null`; `locked`, Git's lock and its `reason`, or `null`; `submodules`; `branch`, its `name`, `tip` and `delete`, whether a removal deletes it: not when it holds commits found nowhere else, another session holds it, or another worktree has it checked out; `head`; and `fingerprint`, which stands for all of it.

`worktrees.remove` takes a `fingerprint` that a `worktrees.check` of the same session gave within the last 10 minutes, among the latest 100 the server gave. Any other fails with `invalid_params`, "Check the worktree again before removing it". It fails with `session_busy` while the session is `working` or `needs-you`, or while its worktree is being removed. It checks again, and once nothing refuses the removal it closes the session's agent, then its terminals, and checks once more. When the worktree changed, or another one took its place before Git removes it, nothing is removed, and the result is `removed` `false` with the new `check`, whose fingerprint a removal then takes. Otherwise the worktree's folder and Git's record of it go, and its branch too unless the branch holds commits found nowhere else; `deleteUnpushedBranch` `true` deletes it then as well. A branch that another session holds or another worktree has checked out stays. Of a `missing` worktree only Git's record goes, if there is one, and the branch as above: files still in its folder stay. When something is still at the worktree's path afterwards, the result has `folderLeft` `true`. A refusal, such as `not_allowed` for a worktree with submodules, leaves the worktree and its record as they were. While a removal runs, a send to the session and its Git, file and terminal methods wait for it.

A removed worktree stays `removed`. The session keeps its timeline, title, pin, archive and queue, and a send, a compaction, a check or a removal fails with `worktree_removed`, "This session's worktree was removed. Start a new session to keep working". For a session without a worktree, these three methods fail with `not_found`, "This session has no worktree".

### Worktree cleanup

`worktrees.cleanupPlan` takes `{}` and returns a single-use `plan` id, up to 100 `proposed` worktrees in order of oldest use, up to 500 `skipped` rows and the full `skippedCount`. Each skip names the `session`, `branch`, `reason` and a short `message`. The plan reports `idleDays` and whether the forge was available (`ok`), absent (`none`) or `unreachable`. In the last case `forgeMessage` explains the failure. A merge since the last successful refresh may be missing. Planning never fetches Git refs.

A proposal gives the `session`, `folder`, `branch`, whether the checkout is `present`, and `why` it qualifies. For `merged`, the `evidence` has `kind` of `git` with the remote-tracking `ref`, or `pullRequest` with its `number`. For `idle`, it gives `lastUsed` in milliseconds since the epoch. When `branchKept` is true, `unpushed` describes the commits the person would lose by deleting the branch.

After review, send `worktrees.cleanUp` with the `plan`, the distinct session ids to `remove` and a separate `deleteBranches` list drawn from selected rows with `branchKept`. Send an empty second list to keep all those branches. The server keeps the last four plans for ten minutes. An invalid selection or stale plan fails with `invalid_params`. The `results` follow the requested order. Each has a `session` and an `outcome` of `removed` (with `branchDeleted` and `folderLeft`), `changed`, `refused` (with `code` and `message`) or `not_started` if time ran out. Request another plan to review changes.

The machine setting `worktreeIdleDays` accepts whole days from 1 to 365 and defaults to 14. `worktreeSweep` defaults to false. When enabled, the server automatically removes only clean, present, merged worktrees whose branch can be deleted safely. Each removal leaves a notice in the session.

## Files

`files.list` and `files.read` browse a working folder and read its files, and `files.search` searches their text. None writes, creates, renames, deletes or locks anything.

`files.find` finds files by their paths, for [mentions](#mentions) and for going to a file.

### The root and the paths

Each method takes `target`, as the [Git methods](#the-target) do, with the same refusals: `invalid_params`, `not_found` and `permission_denied`.

- **The root** is the working folder's real path. Every path in these methods' params and results is relative to the root, with `/` between parts. This differs from the Git methods, whose paths are relative to the repository's top-level folder; the two differ when a project's folder is a subfolder of a repository.
- A `path` a client sends follows the rules in [Paths](#paths): 1 to 4,096 characters, no NUL, relative, no empty part, no part `.` or `..`, no part named `.git` in any case, no `/` at the end. `files.list` and `files.search` also take no `path`, for the root. Anything else fails with `invalid_params`, with a message that does not hold the path.
- **Staying inside.** Before anything is read, the server takes the real path of the asked path, following every link, and checks that it is the root or inside it. A real path outside the root, or with a part named `.git` in any case below the root, fails with `outside_folder`. It then opens that real path, without following a link as its last part, and checks the open handle's own real path the same way, so that a folder on the way that became a link after the first check is refused too. A listing reads its entries, their sizes and their links through that handle, not through the path again. This is checked on every call; nothing is remembered between calls.

### `files.list`

It takes `target` and `path`, the folder to list, or no `path` for the root. It lists only that folder's own entries, never below it.

| Field       | Meaning                                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`      | The folder listed, as the client named it, `""` for the root.                                                                                                                          |
| `entries`   | The entries, below, at most 5,000.                                                                                                                                                     |
| `truncated` | `true` when some entries of the folder are not in `entries`.                                                                                                                           |
| `total`     | How many entries were read, at most 20,000.                                                                                                                                            |
| `complete`  | `false` when the folder held more than 20,000 entries, so that the folder holds at least `total`.                                                                                      |
| `unlisted`  | How many entries were left out because their names are not valid UTF-8, which no method can name.                                                                                      |
| `ignored`   | `marked`: the folder is in a Git working tree and the marks are Git's. `none`: it is not, so nothing is marked. `unknown`: it is in one, or could be, but the marks could not be read. |

An entry:

| Field     | Meaning                                                                                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | The entry's name, 1 to 4,096 characters, never `.git`.                                                                                                                                                                                                                                                        |
| `kind`    | `folder`, `file`, `link`, or `other`: a named pipe, a socket or a device.                                                                                                                                                                                                                                     |
| `size`    | For a `file` only: its size in bytes.                                                                                                                                                                                                                                                                         |
| `ignored` | `true` when Git ignores the entry. Absent otherwise.                                                                                                                                                                                                                                                          |
| `link`    | For a `link` only. `to`: what its real path is, `file`, `folder` or `other` inside the root; `outside`, outside the root or inside a `.git` folder; or `broken`, no real path or a loop. `target`: that real path relative to the root, for `file`, `folder` and `other` when it is valid UTF-8; else `null`. |

- **What is listed.** Every entry, hidden names included, except one named `.git` in any case, in a repository or not.
- **Links are shown as links.** A listing never follows one. A client opens a link to a file by the link's own path, and lists a link to a folder by its `target`.
- **Order.** Folders first, then every other kind, each sorted by name ignoring case, with ties in byte order.
- **Limits.** At most 20,000 entries are read and sorted. At most 5,000 are returned, fewer when one more would bring the encoded `entries` past 8 MiB; `truncated` is then `true`. The largest result fits one frame. A folder with more entries is searched rather than browsed.
- **Ignored files.** In a Git working tree, the server runs `git ls-files --others --ignored --exclude-standard --directory -z` in the listed folder, once per listing, with an output limit of 4 MiB. Entries Git ignores are listed and marked, not hidden, and every entry is marked when the listed folder itself is ignored. A folder that holds only ignored files is marked. When Git is missing or too old, is busy, fails, or passes its output limit, the entries are still listed, with no marks, and `ignored` is `unknown`. A listing never fails because Git did.
- **Time.** A listing has 10 seconds from its request's arrival, or it fails with `timed_out`.

### `files.read`

| Param    | Meaning                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------- |
| `target` | The working folder.                                                                                        |
| `path`   | The file.                                                                                                  |
| `offset` | The byte to start at, an integer from 0. 0 when absent.                                                    |
| `known`  | A `version` from an earlier read, 1 to 200 characters. When it is the file's version now, nothing is read. |

| Field     | Meaning                                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version` | At most 200 characters that change when the file changes, made from the file's device, inode, size and modification time in nanoseconds. Clients only compare it. |
| `size`    | The file's size in bytes when it was read.                                                                                                                        |
| `start`   | The byte the page starts at: `offset`, moved forward past at most 3 bytes when `offset` falls inside a UTF-8 character. For `unchanged`, `offset`.                |
| `next`    | The byte the next page starts at, or `null` when this page reaches the end of the file, and for `unchanged`.                                                      |
| `content` | `{ "kind": "text", "text": ... }`, `{ "kind": "binary" }`, `{ "kind": "not-utf8" }` or `{ "kind": "unchanged" }`.                                                 |

- **Opening.** The server opens the checked real path read-only with `O_NONBLOCK` and `O_NOFOLLOW`, checks the handle's own real path as above, then reads the open file's type, size, device and inode from the handle. Anything that is not a regular file is closed unread and fails with `not_a_file`. So a read never waits on a named pipe, a device or a socket. A link whose real path is a regular file inside the root is read like that file.
- **Pages.** A page is at most 1 MiB of the file, from `start`. A text page ends after its last line end (`\n`), so that lines are never split between pages, unless it reaches the end of the file. A line longer than 1 MiB is split after its last whole UTF-8 character. A client asks for the pages it wants, at `next`; the file may be any size.
- **Content.** A page with a NUL byte is `binary`, the test Git uses. A page that is not valid UTF-8, apart from a character cut at its end, is `not-utf8`. Neither has text. Otherwise the page is `text`, as it is: line ends, a byte order mark, tabs and control characters are kept. An image is not decoded: it is `binary` when it holds a NUL byte, and text otherwise.
- **Unchanged.** When `known` is the file's `version` now, the content is `unchanged`, and nothing past the file's type and version is read.
- **Changes.** The `version`, `size` and every byte of a page come from one open handle. A file replaced between two pages gives the second page another `version`. A file cut below `offset` gives an empty text page with `next` `null`. A read that comes short of `size` ends the page where the bytes ended.
- **Time.** A read has 10 seconds from its request's arrival, or it fails with `timed_out`. The largest page, 1 MiB of control characters, is about 6 MiB of JSON and fits one frame.

### `files.search`

It searches the text of the files below a folder with Git's own grep, and gives the matching lines grouped by file.

| Param           | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `target`        | The working folder.                                                                     |
| `query`         | The text to find: 1 to 1,000 characters, with no NUL and no line end (`\n` or `\r`).    |
| `regex`         | `true` for a regular expression in Git's extended syntax. A literal search when absent. |
| `caseSensitive` | `true` to match case. Case is ignored when absent.                                      |
| `path`          | The folder to search in, by the rules above. The root when absent.                      |

| Field      | Meaning                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| `files`    | The files with matching lines, below, at most 500, in byte order of their paths, as Git gives them.    |
| `complete` | `false` when the search stopped at a limit below, so that more matches may exist.                      |
| `skipped`  | How many matching lines were left out because their file's name or the line itself is not valid UTF-8. |

A file:

| Field   | Meaning                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------- |
| `path`  | The file's path from the root, with `/` between parts.                                                  |
| `lines` | Its matching lines, in line order, 1 to 100.                                                            |
| `more`  | How many more matching lines Git reported in this file beyond `lines`, among the lines the server read. |

A line:

| Field    | Meaning                                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line`   | Its number in the file, from 1.                                                                                                                          |
| `text`   | The line, or the part of it that holds the first match: 0 to 400 characters. An empty line can match a regular expression.                               |
| `cut`    | Which ends of the line `text` leaves out: `none`, `start`, `end` or `both`.                                                                              |
| `column` | Where the first match starts in `text`, in UTF-16 code units from 0, which is how the app's strings count.                                               |
| `length` | The first match's length in the same units for a search that is not a regular expression, clipped at the end of `text`. `null` for a regular expression. |

- **The text around a match.** A line of at most 400 characters, counted as code points, is sent whole, with `cut` `none`. A longer one is cut to at most 400 characters that start 100 characters before the first match, or at the line's start when the match is nearer than that. `cut` says which ends were cut, and `column` counts from the start of `text`. So a result stays bounded whatever the files hold, such as minified code on one line.
- **Literal and regular expression.** A literal search finds the query as text, so `a(b` is found as written; with `regex` it fails with `invalid_params`, "The regular expression is not valid.", which holds nothing of the query. The regular expression is Git's extended syntax (`-E`), as the machine's Git has it. When case is ignored, `text.slice(column, column + length)` is the text that matched, which can differ from the query in length for a few characters whose case mapping changes it.
- **How Git runs it.** The server runs `git rev-parse --is-inside-work-tree --show-prefix` in the folder searched, to learn whether it is in a Git working tree and where in it. Then it runs `git grep` in that folder, with `--untracked` in a working tree, which searches tracked files and untracked files that are not ignored, or with `--no-index --exclude-standard` in any other folder, a bare repository included, which searches every file below it and honours the `.gitignore` files in it. Both go on with `-z -n --column --full-name -I --no-color --threads=4 --no-recurse-submodules`, then `-F` for a literal search or `-E` for a regular expression, `-i` unless `caseSensitive`, and `-e` before the query, so a query is never read as an option. The server takes the part above the root off each path, and puts the searched folder's own path before each path in a plain folder, so that `path` is from the root. The options are set explicitly, so Git's settings of `grep.lineNumber`, `grep.column`, `grep.fullName`, `grep.patternType`, `grep.extendedRegexp`, `color.grep` and `submodule.recurse` change nothing.
- **What is read.** Git reads only regular files. It skips a link, a named pipe, a socket and a device without opening it, so a search never follows a link out of the root and never waits on a special file. It never reads a `.git` folder. `-I` skips a file Git finds binary, by the NUL test the file read uses. A file whose path holds a part named `.git` in any case, which Git can search in a folder named `.GIT` but the protocol does not allow, is left out and not counted.
- **Limits.** At most 2,000 lines in all, at most 100 per file and at most 500 files. When one more line, or one more file, would pass one of these, the server stops reading Git's output and `complete` is `false`. Lines past 100 in a file are counted in `more` while the output is still read. The result also stops, with `complete` `false`, when one more line would bring the encoded `files` past 8 MiB, so the largest result is under 9 MiB and fits one frame. Git's standard output is read to 16 MiB; past that Git is ended, the whole records read are used and `complete` is `false`. A line of any length is read only within that limit.
- **One search per connection.** A connection runs at most one search at a time. A new `files.search` on a connection whose earlier search is still waiting or running ends the earlier one: its Git process group gets `SIGKILL` at once, or its waiting call is dropped, and it fails with `superseded`, "A newer search replaced this one.". Then the new one runs. When the connection closes, its search is ended. A client that searches as the user types needs no cancel method, and no Git process is left.
- **Time.** A search has 15 seconds from its request's arrival, or it fails with `timed_out`, "The search took longer than 15 seconds. Search in a folder, or make the query longer.", and Git's process group is ended.
- **Git.** A search is one `git rev-parse` and one `git grep`, within the bounds of 8 Git processes running and 64 waiting over all connections; one more waiting fails with `git_busy`. Without Git, or with a Git older than 2.34.0, it fails with `git_unavailable`, while listing and reading still work. When Git fails, the search fails with `git_failed`, "Git could not search this folder.", which never holds Git's own message.

### `files.find`

It finds the files of the working folder whose paths match what the user typed, such as after `@`. It works for a session of any agent; it is not a capability.

| Param    | Meaning                                                      |
| -------- | ------------------------------------------------------------ |
| `target` | The working folder: its session's folder, or its project's.  |
| `query`  | The text typed: 0 to 200 characters, counted as code points. |

| Field      | Meaning                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `paths`    | At most 50 paths of files from the root, with `/` between parts, best match first.                                |
| `complete` | `false` when the listing of the folder stopped at a limit below, so that a file of the folder was not considered. |

- **Which files.** When the root is inside a Git working tree, the files Git reports below it as tracked and present, or as untracked and not ignored: `git ls-files -z -t --stage --cached --deleted`, leaving out submodules and paths marked as deleted, then `git ls-files -z --others --exclude-standard`, both run in the root. Otherwise every file below the root, read through open handles as `files.list` reads a folder, with links not followed: a link to a file is listed by its own path, and a link to a folder is not entered. That walk skips folders named `.git` in any case and folders named `node_modules`, and lists only regular files and links to them. A path with a part named `.git` in any case, a name that is not valid UTF-8 and a path longer than 4,096 characters are left out.
- **Matching.** Case is ignored. A path matches when every character of the query appears in it in order; every file matches an empty query. A path whose file name starts with the query comes first, then one whose file name holds the query's characters in order, then one where they are spread over its folders. Among equals, the shorter path comes first, then the lower in UTF-16 order, so the same listing and query always give the same result.
- **Limits.** A listing reads at most 200,000 paths and holds at most 32 MiB of them; past either it stops, and `complete` is `false`. Git's output is read to 32 MiB, and Git is ended past that.
- Send the optional `refresh: true` to replace the kept listing with a new one.
- **Kept listings.** The server keeps a folder's listing for 10 seconds after it is made, so that each key the user types does not list the folder again; requests for the same folder meanwhile share one listing. It holds at most 8 listings, made or being made, and lets go of the oldest made one first.
- **When Git fails.** When Git exits with an error, is missing or too old, or has 64 commands waiting, the server lists the folder without Git instead, within the same time.
- **Time.** A request has 10 seconds from its arrival, or it fails with `timed_out`, "The folder took longer than 10 seconds to list.", and its listing starts nothing more. The largest result, 50 paths of 4,096 control characters, fits one frame.

### `files.locate`

It says which files of the working folder the names in a text mean, so that a client can make links of those that exist. It is there when the server announces `file-names`.

| Param    | Meaning                                                                                     |
| -------- | ------------------------------------------------------------------------------------------- |
| `target` | The working folder: its session's folder, or its project's.                                 |
| `names`  | 1 to 100 names of 1 to 4,096 characters, as the text writes them but without a line number. |

| Field   | Meaning                                                                                            |
| ------- | -------------------------------------------------------------------------------------------------- |
| `paths` | For each name, in the same order, the path from the root of the file it means, or `null` for none. |

- **Which files.** The same as `files.find`, from the same kept listing. A folder is never named. When the listing stopped at a limit, a file that was not read gives `null`.
- **What a name means.** A path from the root, a full path inside the folder, or the end of a path at a `/`, such as `retry.ts` for `src/tunnel/retry.ts`. Case counts, and `\` is read as `/`. When several files end so, the name means the one that another name of the request means, if just one is; otherwise none.
- **Time.** The limits of `files.find` hold.

### Mentions

A mention names a file of the session's folder in a message. The client writes `@` and the file's path from `files.find` into the message's text, such as `@src/app.ts`, and a path that holds white space in double quotes after the `@`, such as `@"docs/release notes.md"`. The text reaches the agent as typed; whether and how the agent reads the file is the agent's own.

### How many run at once

At most 8 `files.list`, `files.read` and `files.search` calls run at once over all connections, and at most 64 wait, within their own time limits. One more fails at once with `files_busy`. A search holds its place only while it opens the folder; Git then runs it within Git's own bounds. The server sends no file event and runs no watcher; a client asks again when it needs to, and `known` makes that cheap for an open file.

`files.find` is a files call too, and waits in the same queue. A request that shares a listing being made holds its place while it waits for it.

### Errors

| `code`              | When                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `not_a_file`        | `files.read` of a folder, a named pipe, a socket or a device.                              |
| `outside_folder`    | The path's real path leads outside the root, or into a `.git` folder.                      |
| `files_busy`        | 64 files calls are already waiting. The client tries again in a moment.                    |
| `invalid_params`    | The params do not match the schema, or the regular expression of a search is not valid.    |
| `not_found`         | The project, the session, the working folder or the path does not exist.                   |
| `not_a_folder`      | `files.list` or `files.search` of anything that is not a folder.                           |
| `permission_denied` | The server cannot enter the working folder, list the folder or read the file.              |
| `timed_out`         | The call was not finished 10 seconds, or for `files.search` 15, after its request arrived. |
| `superseded`        | A newer `files.search` on the same connection replaced this one.                           |
| `git_unavailable`   | `files.search` when Git is missing, or older than 2.34.0.                                  |
| `git_busy`          | `files.search` when 64 Git commands already wait.                                          |
| `git_failed`        | `files.search` when Git failed for a reason with no code of its own.                       |
| `too_large`         | The reply would not fit in one frame.                                                      |
| `internal`          | The method failed in the server.                                                           |

No message holds a path or anything else the client sent.

### Newer values

`filesListResultSchema` rejects an entry `kind`, a `link.to` or an `ignored` value it does not know, `filesReadResultSchema` rejects a `content.kind` it does not know, and `filesSearchResultSchema` rejects a `cut` it does not know. So a server adds such a value only together with a feature flag the client announced, and sends it only on a connection where the flag is in use. Until then, a client that meets one treats the reply as failed. A client that calls a files method on a server that does not have it gets `unknown_method`.

## Dictation

A server that announces the `dictation` feature transcribes speech with a local model by default. The person can choose a cloud provider on that machine. The methods below read and change the dictation state, and run a dictation.

| Method                     | Params                                                                      | Result                                                                                |
| -------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `dictation.subscribe`      | None.                                                                       | The dictation state. Each later state comes as a `dictation.changed` event.           |
| `dictation.configure`      | One or more of `model`, `device`, `cleanUp` and the cloud settings below.   | An empty object.                                                                      |
| `dictation.setKey`         | `provider` and `key`, 1 to 1,024 printable ASCII characters without spaces. | An empty object.                                                                      |
| `dictation.removeKey`      | `provider`.                                                                 | An empty object.                                                                      |
| `dictation.consent`        | `provider`, optional `address` and optional `given` (default true).         | An empty object.                                                                      |
| `dictation.download`       | `model`: a model's id.                                                      | An empty object, once the download has started, or at once when the model is `ready`. |
| `dictation.cancelDownload` | `model`: a model's id.                                                      | An empty object, also when no download of it runs.                                    |
| `dictation.deleteModel`    | `model`: a model's id.                                                      | An empty object.                                                                      |
| `dictation.resetGpu`       | None.                                                                       | An empty object.                                                                      |
| `dictation.unload`         | None.                                                                       | An empty object.                                                                      |

| Event               | Data                                                                   |
| ------------------- | ---------------------------------------------------------------------- |
| `dictation.changed` | The whole dictation state, sent to a connection that subscribed to it. |

The dictation state has these fields:

- `models`: every model the server offers, in its order, the default first. Each has `id`, `name`, `bytes`, `licence`, `languages`, `wordList`, `liveText` and `download`. `download` has a `state`: `absent`, `downloading` with `received` and `total` bytes, `ready`, or `failed` with an error `code` and a `message` of at most 300 characters. After a model is loaded, `wordList` and `liveText` are what the speech library reports for it.
- `model`: the chosen model's id. `device`: `auto`, `gpu` or `cpu`.
- `engine`: its `state` is `stopped`, `starting`, `loading`, `ready`, or `failed` with a `message` of at most 500 characters.
- `using`: `gpu` or `cpu`, the device the loaded model runs on, or `null`.
- `gpu`: its `state` is `available`; `none` when the library reports no GPU; or `failed` with the remembered `message`, when a GPU failure is remembered and the CPU is used instead.
- `dictating`: true while a dictation runs on the machine, whichever connection began it. It is sent to every subscriber.
- `cloud` is absent on older servers. It holds `provider`, `cloudFallback`, `customAddress`, the detector's download state in `voiceDetection`, and a `providers` array. Each entry gives `id`, `model`, `keySet`, `consented` and, where a key is shared, `keySharing`; see [Shared keys](#shared-keys). The custom model is `null` until set.

With `dictation-options`, the state includes the following settings. Pass any of them independently to `dictation.configure`. An omitted field keeps its value.

- `language` is a lowercase language code or `null` for automatic detection (the default). Each model's `languageCodes` lists its explicit choices. An empty list means no choice.
- `translateToEnglish` defaults to false. A model with `canTranslateToEnglish` can produce English directly. Incompatible explicit choices give `invalid_params`. Changing models resets incompatible choices.
- `filterSilence`, `removeFillers` and `liveText` default to true. A preview also requires the model's `liveText` capability. Recognition options are taken at `dictation.begin`.
- `unloadAfterMinutes` takes 0 (immediate), 2, 5, 10, 15 (default), 60 or `null` (never). `dictation.unload` stops an idle engine and succeeds if already stopped. It returns `dictation_busy` while loading or in use. The optional state field `engineBusy` includes work finishing after cancellation.

### Cloud dictation

`dictation.configure` accepts `provider` (initially `local`), `cloudModels` (model names keyed by provider, updated individually), `customAddress` (a base URL or `null`) and `cloudFallback` (initially false). The cloud providers are `openai`, `xai`, `groq`, `openrouter` and `custom`. The custom provider needs a model and an address. Model names contain 1 to 200 ASCII letters, digits or characters from `._/:-`. Addresses allow HTTPS to public hosts and HTTP or HTTPS to loopback.

Before granting consent, tell the person that audio and the word list go to that provider. Include the current `address` when granting custom consent. Changing the address clears that consent. Send `given: false` to withdraw consent and cancel a running dictation with that provider. The key travels to the server once. Only `keySet` comes back.

Without consent or a key, `dictation.begin` fails with `cloud_consent_needed` or `cloud_key_missing`. Otherwise it returns `cloud.<provider>` as the model and `false` for `liveText`. The machine detects speech and sends each piece once in order. If a request fails and fallback is on, the downloaded local model transcribes that piece and the rest of the recording. The originating connection receives one `dictation.notice` with `dictation` and `text`. Without an available fallback the recording ends with `failed`.

### Shared keys

Dictation and [reading aloud](#read-aloud) share the keys of `xai`, `groq` and `openrouter`. One that has no key of its own for a company uses the other's. The server looks the key up for each request and keeps no copy. Consent stays separate. `openai`, `elevenlabs` and `custom` never share.

`keySet` is true when there is a key to use, also a shared one. `keySharing` says whose it is: `borrowed`, this one has none and uses the other's; `lent`, the other has none and uses this one's; `separate`, each has its own. It is absent without a key, for a service that never shares, and on an older server.

`dictation.setKey` and `readAloud.setKey` keep a separate key. When it is the same as the other's, it is kept once, where it was typed last. `dictation.removeKey` and `readAloud.removeKey` remove the own key and fail with `conflict` when the key is borrowed. `readAloud.useDictationKey` is for older apps: it gives up the own key for dictation's, and fails with `not_found` when dictation has none of its own.

### Dictating

| Method             | Params                                                                                          | Result                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `dictation.begin`  | Optional `project` and `agent` ids, `engine` and `terms`; see below.                            | `dictation`: the new dictation's id. `model`: the id of the model used. `liveText`: whether `dictation.preview` events will come. |
| `dictation.audio`  | `dictation`. `seq`: the chunk's number, from 0, one more each time. `pcm`: the samples, base64. | An empty object, once the server holds the chunk.                                                                                 |
| `dictation.finish` | `dictation`.                                                                                    | An empty object, at once. The end comes as `dictation.ended`.                                                                     |
| `dictation.cancel` | `dictation`.                                                                                    | An empty object, at once. The end comes as `dictation.ended`.                                                                     |

| Event               | Data                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dictation.text`    | `dictation`. `piece`: its number, from 0. `text`: the piece's text, 1 to 4,000 characters.                                                                               |
| `dictation.revised` | The same fields as `dictation.text`, with the full replacement text for that piece.                                                                                      |
| `dictation.preview` | `dictation`. `piece`. `committed`: the stable part, 0 to 4,000 characters. `tentative`: the rest, 0 to 1,000 characters.                                                 |
| `dictation.ended`   | `dictation`. `reason`: `finished`, `cancelled`, `limit`, `too_slow` or `failed`. `message`: for `limit`, `too_slow` and `failed`, 1 to 300 characters; otherwise `null`. |

With the `dictation-engines` feature, a client chooses where each dictation's speech becomes text, whatever the server's own `provider` says, which stays what older clients use:

- `engine`: `local` for the server's chosen model, or a cloud provider. With a cloud provider, consent and a key on this server are needed as above, and a failed request never falls back to the local model.
- `terms`: up to 500 entries of `term` and `heardAs`, the word list of a project on another server, for when the speech runs on another server than the session's. They are used with this server's personal list, as a project's own list would be, and `project` then does not choose a list.

A dictation is one recording that belongs to the connection that began it. The machine runs at most one: a `dictation.begin` while another runs, from any connection, is `dictation_busy`. The dictation's events go to that connection only, and a call that names a dictation that does not exist, has ended or belongs to another connection is `not_found`. When the connection ends, the dictation is cancelled, and there is no resume.

- `dictation.begin` replies at once, before the model is loaded, and the client may send audio at once: the server holds it until the engine is ready. A model that cannot be loaded ends the dictation as `failed`.
- `pcm` is signed 16-bit little-endian samples at 16 kHz, mono, in padded base64. A chunk holds 1 to 16,000 samples, and a client normally sends 3,200 (200 ms). A chunk outside that, or with an odd byte count, is `invalid_params`.
- `seq` starts at 0 and goes up by one. Any other `seq` is `audio_out_of_order`, and cancels the dictation.
- The reply to a chunk comes once the server holds it. A client keeps at most 10 chunks without a reply.
- A dictation takes 10 minutes of audio (9,600,000 samples). The chunk that reaches it is held, and the dictation then finishes and ends with `limit`. Audio after that is `not_found`.
- The server holds at most 2 minutes of audio that is not yet transcribed. When the engine falls that far behind, the dictation ends with `too_slow`.
- The server cuts the audio at pauses and sends a `dictation.text` for each piece, numbered from 0, in order. Text already sent stays with the client when the dictation ends in any way.
- When `liveText` is true, a `dictation.preview` follows each chunk of the piece being recorded. A preview is never inserted: the piece's `dictation.text` replaces it. A preview with empty `committed` and `tentative` clears the piece's preview when it gets no text.
- `dictation.finish` takes no more audio, transcribes the rest, and ends with `finished`. Finishing includes any outstanding clean-ups. After 60 seconds the server skips the rest of the clean-ups and keeps the original end reason. If transcription is still outstanding it ends with `failed`.
- `dictation.cancel` and a dropped connection stop at once. Pieces not yet transcribed are dropped. A connection that is still open gets `dictation.ended` with `cancelled`.
- `dictation.ended` is the last event of a dictation. Audio is held in memory only, and is never written to disk.

A model id that is not in the list is `invalid_params`. A model id is at most 64 lowercase letters, digits, dots and hyphens, starting with a letter.

### Optional dictation clean-up

The machine setting `cleanUp` is a boolean in `dictation.configure`, the subscription result and `dictation.changed`. It defaults to false, including when absent. Changing it takes effect on the next recording and leaves the engine and cloud consent alone.

At `dictation.begin` the server takes the personal list and the list for the optional `project` (1 to 200 characters), with project terms first. The optional `agent` is the session agent id, 1 to 64 lowercase ASCII letters or digits starting with a letter. With `dictation-corrections`, `dictation.configure`, the subscription result and `dictation.changed` include optional strings `cleanUpInstructions` (2,000 Unicode characters) and `correctionPhrase` (100). Empty strings restore built-in instructions and ordinary correction cues. The transcribing computer saves these settings for subsequent recordings.

With both sides announcing this feature and clean-up enabled, a client can send `finalCleanUp: true` in `dictation.begin` and optionally `context: {before, after}`. Each side is at most 250 Unicode characters of read-only draft. After disclosing this use, clients supply context only for enabled clean-up. The writer receives text, never audio. The server sends the original numbered pieces after word-list substitutions and no `dictation.revised`. Once transcribed, it queues one revision for the whole transcript, even with an empty list. Above 4,000 characters the original stands. The writer has 20 seconds including queue time within the 60-second finish limit.

The owning connection receives `dictation.cleaning` with `{dictation}` while waiting and can send `dictation.skipCleanUp` with the same object for an empty reply. Skip stops that job and finishes successfully with the original words. Cancel still withdraws delivery. On success `dictation.ended` may include `replacement`, a nonempty string of at most 4,000 characters. Apply it once to contiguous, untouched speech only. A replacement can adjust punctuation, case and spoken corrections across pieces. Uncertain changes, replies and invented words are discarded. The clean-up counts below refer to one job in this mode. A timeout or writer failure can set `failure` without failing transcription.

Without final clean-up, with the switch on and a non-empty list, the server sends each piece immediately as `dictation.text` after rule correction. It then asks the current dictation writer to correct that piece alone. The list stays on the server for this check.

A `dictation.revised` can follow once per piece, before `dictation.ended`, only on the originating connection. Every change must replace up to four words with an exact listed term. Changes to preferred spellings, numbers, negations or punctuation, extra words and replies invalidate the whole answer. The server allows 20 seconds per piece from the original event, including queue time. Without a revision the original text stands.

For every end reason, `dictation.ended.cleanUp` is absent on older servers and defaults to `null`. It is `null` when clean-up is off or piece-by-piece mode has an empty list. Otherwise `revised`, `unchanged`, `discarded` and `skipped` are non-negative safe integers counting each original text event once. Unusable answers count as discarded. Pieces without an answer, including cancelled and expired work, count as skipped. In piece-by-piece mode the field `failure` is `null`, “No clean-up agent is available” or “The agent could not clean up the text”. A failed call stops further clean-ups for the recording and leaves transcription running. If no agent was available, a later piece can use a newly selected writer.

## Read aloud

A server that announces the `read-aloud` feature reads text aloud with a local model, Kokoro 82M, in a child process of its own. The model is downloaded only when a client asks, pinned by revision, size and SHA-256, and can be deleted. The process starts at the first piece and ends after five minutes without one. Text goes to that process only and is never logged.

| Method                     | Params                             | Result                                                                                |
| -------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `readAloud.subscribe`      | None.                              | The read-aloud state. Each later state comes as a `readAloud.changed` event.          |
| `readAloud.download`       | None.                              | An empty object, once the download has started, or at once when the model is `ready`. |
| `readAloud.cancelDownload` | None.                              | An empty object, also when no download runs.                                          |
| `readAloud.deleteModel`    | None.                              | An empty object. Every reading ends.                                                  |
| `readAloud.start`          | `text`, `voice` and `speed`.       | `reading`, its id, and `pieces`.                                                      |
| `readAloud.next`           | `reading` and an optional `speed`. | `piece`, `audio` and `last`.                                                          |
| `readAloud.stop`           | `reading`.                         | An empty object, also when the reading has ended.                                     |

| Event               | Data                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `readAloud.changed` | The whole read-aloud state, sent to a connection that subscribed to it. |

The read-aloud state has these fields:

- `model`: `id`, `name`, `bytes` (every file it needs), `licence` and `download`, which has the `state` of a dictation model's download: `absent`, `downloading` with `received` and `total`, `ready`, or `failed` with `code` and `message`.
- `voices`: the model's voices, the default first, at most 64. Each has `id`, 1 to 64 letters, digits, `_`, `.` and `-`, and `name` and `language`, each 1 to 100 characters.
- `engine`: its `state` is `stopped`, `starting`, `loading`, `ready`, or `failed` with a `message`.

A reading:

- `readAloud.start` takes `text`, 1 to 20,000 UTF-16 code units of plain sentences, not Markdown, `maxReadAloudTextLength`; `voice`, the id of one of `voices`; and `speed`, a number from 0.5 to 2. A line break ends a piece, so a client puts one between the parts it wants to tell apart, such as paragraphs. It fails with `model_missing` until the model is `ready`, with `invalid_params` for an unknown voice, a text with nothing to say, or more than 2,000 pieces, and with `limit_reached` when the connection has 2 readings open, `maxReadingsPerConnection`, or the server 4, `maxReadings`.
- Its result gives `pieces`, each a `start` and an `end` in UTF-16 code units of `text`, in the order they are read. A piece is a sentence, or a part of a long one, and none crosses a line break. The server starts making the first piece at once.
- `readAloud.next` gives the next piece once it is made, and starts making the one after it, so one piece is made ahead and no more. `piece` is its index in `pieces`. `audio` is signed 16-bit little-endian samples at 24 kHz, mono, in padded base64, at most one minute; empty for a piece with nothing to say. `last` is true for the last piece, and the reading ends with it. A `speed` applies to the pieces made from then on; the one made ahead keeps its own.
- A second `readAloud.next` for a reading while one waits fails with `conflict`. A reading another connection opened, or one that has ended, is `not_found`. A voice that fails ends the reading with `failed`.
- A reading ends with its last piece, with `readAloud.stop`, when its connection closes, when the model is deleted, and after 10 minutes without a `readAloud.next`.
- The model gives no timing of words, so a client marks no single word.

## Session port forward streams

After compatible hellos, both peers must announce `portForwardStreams` before either sends a stream frame. The server announces it even when forwarding is off. A client opts in with `ClientOptions.portForwardStreams` and `unsentBytes` before opening the connection. Call `drained()` on write progress. A client with an older peer continues to use ordinary messages and transfers.

Each call to `openPortForward(session, port, endpoint, family?)` takes the next stream number on this connection. Numbers increase from 1 through 4,294,967,295, including refused opens. They never wrap. The handle supplies a result promise and a reset function. Reset cancels a pending result.

Kind `0x03` carries one UTF-8 JSON object of at most 2,048 bytes. Every object has `type` and `stream`. Only the fields below may follow.

| Type            | Sender | Fields and effect                                                                                                                                                                                  |
| --------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`          | Client | `session` is the raw entity id of 1 to 200 code points. `port` is an integer from 1 to 65,535.                                                                                                     |
| `open-computer` | Client | `computer` is the id of a server that joined this hub. Needs `hub-reach` on both sides, see [Reaching computers through the hub](#reaching-computers-through-the-hub).                             |
| `result`        | Server | `code` is `ok` after connect, or `invalid_params`, `not_found`, `session_archived`, `forwarding_disabled`, `limit_reached`, `connect_failed`, `offline` or `timed_out`. A refusal ends the stream. |
| `credit`        | Either | `bytes` returns 1 to 262,144 previously received bytes after destination writes complete.                                                                                                          |
| `end`           | Either | Finish the destination's write side after all preceding data. The opposite direction stays open.                                                                                                   |
| `reset`         | Either | Cancel both directions immediately without acknowledgement.                                                                                                                                        |

Kind `0x04` carries a four-byte unsigned big-endian stream number followed by 1 to 16,384 bytes. The body is at most 16,388 bytes. The complete frame is at most 16,393 bytes. Data and EOF require a successful result. A wrong direction, duplicate open or result, excess credit, early data, repeated EOF or data after EOF resets that stream. Ignore unknown and retired numbers. An invalid frame length, an unusable stream id or stream traffic before agreement ends the connection with `protocol_error`.

Each direction starts with 64 KiB of credit per stream. Of the 256 KiB connection budget in each direction, 2 KiB is reserved for each of 64 streams. Bytes beyond each reservation share 128 KiB. One read of at most 16 KiB may wait per stream and counts against credit. Rotate ready streams, sending at most one data frame per event-loop turn after ordinary messages and controls. Include the frame in the 256 KiB unsent output limit for admitting data. More than 128 KiB of unsent controls cuts the connection.

A stream to a computer has 256 KiB of credit of its own in each direction, and takes nothing from this budget. A session's port and a computer are never slowed by each other's reader.

An open requires an active, unarchived session on this machine. With `portForwardFamily` on both sides, an explicit address sends `family` in `open`. A value of 4 connects only to `127.0.0.1` and 6 only to `::1`. Clients decline these links on older servers. Without the field the server tries `127.0.0.1` and falls back to `::1`. The server allows 10 seconds to connect and counts connecting and closing sockets toward the limits of 16 per session and 64 per server. Archive, disabling forwarding, or losing the connection ends the affected streams. They do not resume. Stopping a turn leaves the session and its forwards in place.

### The ports of a session

`ports.list` takes `{ session }` and returns `{ ports }` with `session-ports`. Each TCP port appears once, in ascending order, up to 50. A client without this feature can still take a typed address. With **Find local servers** off, every client gets an empty list without a scan.

On Linux the server reads `/proc` for programs listening on loopback or every address. It recognises programs started in the session's terminals and by its agent from private marks they inherited at launch. A program can change folders, detach or outlive a turn. Whaleshark and the agents themselves are excluded. A program with no known launch can still appear if it works in the session's folder or below it. This alone gives no permission to stop it. A known launch in a different session does not match by folder.

- `port` is 1 to 65535. Optional `program` is a short name, up to 64 characters, without control characters. Optional `background` is the ID of a definite match in the session's background commands. One process listening separately on IPv4 and IPv6 on the same port keeps one entry and its matching command ID.
- When both sides announce `session-servers`, optional `source` is `terminal` or `agent` for a verified launch. Optional `terminal` identifies that session terminal. A missing source means the client should describe the folder match. An older client gets just the original fields.
- Optional `stopToken` is an opaque entity ID for a single, unambiguous listener the caller may stop. The host keeps launch marks, process IDs, arguments and environment private. A shared socket, multiple sockets on one port or a program that replaced the terminal's interactive shell have no token.

`ports.stop` takes exactly `{ session, stopToken }` and returns `{}` when the serving process has ended. It requires `session-servers`, discovery and permission to control the session. The server checks the session, launch, process start and socket again before sending SIGTERM to that process alone. It leaves the shell, other children and the agent alone. It never escalates. A changed listener gives `changed`. A program still running after the wait gives `busy`. Refresh the list before retrying, including after a failed stop. Turning discovery off invalidates previous tokens.

While showing the list, clients refresh on opening, every few seconds and after a stop. They share concurrent lookups and discard replies for a previous session or connection. Hosts without Linux discovery, including native macOS and Windows, return `unsupported` to a client using `session-servers` and an empty list to a legacy client. A failed lookup is distinct from a successful empty list.

## Terminals

A server runs shells on its machine, in terminals that go on running when every client has closed and when the server restarts. A client lists them, creates them, attaches to see a terminal's screen and its output, types into them, resizes them and closes them. Output travels in data frames, not in messages.

| Method             | Params                                                                                     | Result                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `terminals.list`   | `target`: optional, a project or a session, as in `git.status`. `watch`: optional boolean. | `terminals`: every terminal, or the target's, oldest first.                         |
| `terminals.create` | `target`, `cols`, `rows`, optional `job` or `command`.                                     | `terminal`: the new one or the one running the command.                             |
| `terminals.attach` | `terminal`: its id. `transfer`: a transfer number the client chooses.                      | `terminal`, `offset` and `snapshotBytes`. A snapshot and the output follow as data. |
| `terminals.detach` | `transfer`.                                                                                | An empty object, also for a transfer the connection does not have.                  |
| `terminals.input`  | `terminal`, `data`: text of 1 to 65,536 bytes as UTF-8, with no lone surrogate.            | An empty object, once the host has taken it.                                        |
| `terminals.read`   | `target`: the one the terminal was created for. `terminal`.                                | `lines` and `cut`. See [Reading as text](#reading-as-text).                         |
| `terminals.resize` | `terminal`, `cols`, `rows`.                                                                | `terminal`. The last resize wins, whichever client sends it.                        |
| `terminals.close`  | `terminal`.                                                                                | An empty object. The shell is hung up and the terminal is removed from the list.    |

| Event               | Data                                                                                                      |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `terminals.changed` | `terminal`: the whole terminal, after any change to it. Sent to a connection that listed with `watch`.    |
| `terminals.removed` | `terminal`: the id of a closed terminal. Sent to a connection that listed with `watch`.                   |
| `terminals.resync`  | `transfer`, `offset`, `snapshotBytes`: a new snapshot and the output after it follow, as after an attach. |

With `folder-commands`, a session terminal can start with a `command` from its [project](#choices-of-a-project). Its name and line must still match a saved pair. A `page` is not part of it. The terminal carries the pair as `command` and takes its name. If that line still runs in the session, the server returns its terminal.

For an interactive session terminal on Linux, optional `foreground` gives the current foreground program's short name, up to 64 characters. It goes away at the prompt. Clients use this or a running saved command to indicate work. A shell with `state` equal to `running` can be idle, even with a title.

A terminal has `id` (1 to 64 ASCII letters, digits and hyphens), `target`, `name` (`Terminal 3`), `title` (the title its programs set, or `null`), `folder` (the real path it started in), `startedBy` (`user` or `agent`), `cols`, `rows`, `state` (`running`, `exited` or `lost`), `exit` (`code` and `signal`, each possibly `null`, present exactly when the state is `exited`), `offset` (the bytes of output printed since the shell started), `agentInputAt` (milliseconds since the epoch, or `null`) and `createdAt`. A `terminals.list` with `watch: true` subscribes the connection to the events above. There is no cursor: a client that reconnects lists again. Every terminal method answers `not_found` for an id the server does not know.

### The data frame

Kind `0x02`. Its body is a transfer number, 4 bytes unsigned big-endian, from 1 to 4,294,967,295, then 1 to 1,048,576 bytes of data. A frame whose body is shorter than 5 bytes, has a transfer of 0, or holds more than 1,048,576 bytes of data is invalid. A receiver that does not know the kind skips it, as for any unknown kind. `encodeDataFrame` and `decodeDataBody` in `src/frame.ts` write and read it.

- A client chooses a transfer number. It is unique among the connection's open transfers, and may be used again once its transfer ends. Two attaches on one connection with the same number, or an attach and an upload, the second is `invalid_params`.
- The server sends data frames, and the client receives them. A server also takes a data frame from a client, on the transfer of an upload, see [Attachments](#attachments), on the transfer of a [device](#devices) and on the transfer of a [film of a browser](#films-of-a-shared-browser). It skips any other data frame it receives, and one from a client on a terminal's transfer.
- `ClientConnection` calls its `onData(transfer, data)` option with each data frame, in order with the events. A client without it skips data frames. With it, an invalid data frame is a protocol error.

### Attaching

`terminals.attach` registers the transfer for the terminal on that connection. The reply gives `offset`, the terminal's output offset at the moment of the snapshot, and `snapshotBytes`, at most 4 MiB. On the connection, in this order, come the reply, then the snapshot as `snapshotBytes` bytes in data frames of at most 64 KiB, then the terminal's output from `offset` on in data frames of at most 64 KiB, as it comes. A client resets its view, writes the snapshot, then writes what follows. Nothing is lost or repeated between them. An `exited` terminal can be attached, and shows its last screen; a `lost` one answers `terminal_exited`. Several clients may attach to one terminal, and one connection may attach to it more than once, each with its own transfer number. `terminals.detach`, or the end of the connection, ends a transfer.

### Reading as text

`terminals.read` gives what a terminal shows as text, without attaching. A server that has it announces `terminal-read`. With an older server, a client offers nothing that needs it.

- `lines` is the scrollback and the screen, oldest first, down to the cursor or the last line with text. They hold no colours or other terminal codes and no trailing spaces. A line that the terminal wrapped is one line, unless the terminal host is older than this.
- A reply has at most 1,000 lines and 64 KiB of text. The newest lines are kept, and the end of a newest line that alone is too long. `cut` is true when the reply is as large as it may be, so that older lines can be missing.
- In the terminal of a job, the values of the project's secret variables are replaced, as for an agent.
- A `target` other than the terminal's own is `not_found`. An `exited` terminal can be read, and a `lost` one answers `terminal_exited`.

### Resync

While a connection holds more than 1 MiB of unsent output, the server sends it no more terminal output, and holds none for it. When it falls below 256 KiB, the server sends the `terminals.resync` event for each transfer that missed output, then a new snapshot and the output after it, as after an attach. A client treats it as a new attach of the same transfer: it resets its view, writes the snapshot, then the output.

### Limits and errors

| Limit                    | Value                                |
| ------------------------ | ------------------------------------ |
| Terminals per target     | 8                                    |
| Terminals on the machine | 32                                   |
| Columns, rows            | 20 to 400, 5 to 200                  |
| One input                | 65,536 bytes                         |
| A title                  | 200 characters                       |
| A snapshot               | 4 MiB                                |
| Output in one data frame | 64 KiB                               |
| Open transfers           | 16 per connection, 256 on the server |

A session terminal may carry a `job` name of 1 to 60 Unicode code points without controls or lone surrogates. The name appears on creation, listing and changes. Up to four jobs count toward the eight terminals, including exited jobs until closed. A fifth gives `too_many_terminals`. A host without job support gives `terminals_unavailable` for jobs.

Shell exit, manual close or loss sends the session a user item with `automatic: "job-ended"`, the terminal id as `automaticId` and no sender. During a turn it queues a follow-up. The report includes up to 50 lines (8 KiB) of screen and scrollback. On refusal or worktree closure the session gets a notice. Archive suppresses pending reports. The terminal tools retain the last 20 closed reports.

A size out of bounds is `invalid_params`. Over a limit of terminals, `terminals.create` answers `too_many_terminals`, and over a limit of transfers, `terminals.attach` answers `too_many_attachments`. `exited` and `lost` terminals count until closed. The other codes are `terminals_unavailable`, `terminal_busy` and `terminal_exited`, in "Error codes". Apart from the output included in a job report, terminal messages omit paths, commands, environment values and shell output.

## Devices

A server that announces `devices` shows the screens of the devices of its computer live. It lists the Android emulators that run there and, when it announces `device-start`, those that are off. With `device-phones` it also lists real phones, see [Real phones](#real-phones). With `agent-desktops` on both sides it includes [Linux desktops](#linux-desktops). A client takes every `kind`, `platform` and `state` below, also those that the server does not send yet. The schemas refuse any other, so a new one comes only with a feature flag. Guests have no part in this.

| Method                 | Params                                                                                    | Result                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `devices.list`         | `watch`: optional boolean.                                                                | `tools`, `devices`, in the order to show them, and maybe `emulators`.                       |
| `devices.unwatch`      | None.                                                                                     | An empty object. No `devices.changed` follows.                                              |
| `devices.attach`       | `device`: its id. `transfer`: a transfer number the client chooses. `quality`: see below. | An empty object. The screen follows as data frames.                                         |
| `devices.detach`       | `transfer`.                                                                               | An empty object, also for a transfer the connection does not have.                          |
| `devices.giveBack`     | `device`: its id.                                                                         | An empty object, also when no agent waits.                                                  |
| `devices.start`        | `device`: its id, or `session` for a Linux desktop.                                       | `device`: its id from now on.                                                               |
| `devices.stop`         | `device`: its id.                                                                         | An empty object, once it is off.                                                            |
| `devices.setAtOnce`    | `count`: 1 to 3.                                                                          | An empty object.                                                                            |
| `devices.create`       | `settings`: see below.                                                                    | `device`: the id of the new emulator, which is off.                                         |
| `devices.change`       | `device`: its id. `settings`: all of them.                                                | `device`: its id from now on.                                                               |
| `devices.delete`       | `device`: its id.                                                                         | An empty object, once it is deleted.                                                        |
| `devices.pair`         | `code`: 6 digits. Maybe `address`.                                                        | `state`: see [Pairing with a phone](#pairing-with-a-phone).                                 |
| `devices.connect`      | `address`.                                                                                | An empty object, once it is connected.                                                      |
| `devices.moreVersions` | None.                                                                                     | `versions`: see [Installing the tools](#installing-the-tools).                              |
| `devices.toolsOffer`   | Maybe `version`: one of `devices.moreVersions`.                                           | `offer`, `download`, `disk` and `terms`: see [Installing the tools](#installing-the-tools). |
| `devices.installTools` | `offer`: its name. Maybe `emulator`: its settings.                                        | An empty object, once it has begun.                                                         |
| `devices.cancelTools`  | None.                                                                                     | An empty object, once nothing is being installed.                                           |
| `devices.openBuild`    | `build`: its id. Maybe `device`: its id.                                                  | `device`: its id from now on. See [Builds to try](#builds-to-try).                          |

| Event             | Data                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devices.changed` | `tools`, `devices`, `emulators`, `setup` and `desktopSetup`: the whole list, after any change to it. Sent to a connection that listed with `watch`. |
| `devices.ended`   | `transfer` and `reason`: `gone` when the device stopped, `failed` when its picture cannot be had. The transfer is closed.                           |

For Android, `tools` is `ready`, `missing` when the computer has no tools for devices, or `failed` when they do not answer. A device has `id`, `name`, `kind` (`emulator`, `phone` or `desktop`), `platform` (`android`, `ios` or `linux`), maybe `version`, and `state`: `off`, `starting`, `ready`, `unauthorized` when the person has yet to allow it on the device, or `offline`. Only a `ready` device can be attached. The server looks for devices only while a connection watches the list or shows a device, and reads a screen only while a connection shows it. It also looks while it has an emulator to start or one that it started.

`quality` is the best the client wants. On Android, `high` is at most 1280 pixels long, with up to 60 pictures a second in 4 Mbit/s. `low` is at most 1024 pixels long, with up to 30 pictures a second in 1 Mbit/s. `still` is whole images, at most one a second, for a client that cannot decode the video. The server goes from `high` to `low` when the line falls behind again and again, and to images when the device gives no video. A client therefore takes every size and both sorts of picture on any transfer. It attaches again to get `high` back. A device that could not encode `high` in time stays in `low` for five minutes.

### The frames of a screen

After the reply, the server sends the size, and then pictures. All numbers are big-endian. The first byte of the data says what it is, and a client skips a kind that it does not know.

| First byte | Then                                                                                                                                                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, size    | Width and height in pixels, 2 bytes each. The next picture is a full one of that size.                                                                                                                                                                      |
| 2, picture | Flags in 1 byte, a time in 4 bytes, the picture's size in 4 bytes, and the first bytes of the picture. Flag 1 says that it is a full picture, and flag 2 that it is a PNG or JPEG file. The time is in milliseconds, for the distance between two pictures. |
| 3, more    | The next bytes of the picture that began last. A picture is whole when it has as many bytes as its size, at most 16 MiB.                                                                                                                                    |

A picture without flag 2 is one access unit of H.264 in Annex B form. A full one begins with the parameter sets, so a decoder can start with any full picture. Every other picture needs the one before it. The server leaves pictures out only up to the next full one, so the pictures that arrive always follow one another. A screen that does not change sends nothing.

### Touching a device

A server that announces `device-input` takes data frames for what the person does. Before that feature, a server skips them.

| First byte | Then                                                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3, touch   | The phase in 1 byte: 0 down, 1 up, 2 move, 3 cancel. The finger in 1 byte, from 0 to 9. The place, 4 bytes.                                                                                                   |
| 4, scroll  | The place, 4 bytes. Then how far to the right and how far to the end, 2 bytes each with a sign, in 1/256 of a step of a mouse wheel, at most 16 steps.                                                        |
| 5, key     | The key in 1 byte, by its place in `deviceKeys`, from 0 `back`, 1 `home` and 2 `recents` on. It is a whole press.                                                                                             |
| 6, text    | UTF-8, at most 16 KiB. It goes to the field that has the focus on the device. Text that no key of the device makes, or is over 300 bytes, goes through the device's clipboard, which then gets back its text. |
| 7, rotate  | Nothing. The screen turns between upright and sideways. A new size follows.                                                                                                                                   |

A place is two numbers of 2 bytes, from 0 at the left and top to 65535 at the right and bottom. The fingers of each transfer are its own. The server lifts those that are down, without a tap, when the transfer ends or its quality changes, and leaves out a finger that never went down. On Android the server ignores these frames while sending whole images. `encodeDeviceInput` makes them.

### Linux desktops

Only Linux servers announce `agent-desktops`. A client must announce it too. Otherwise the server omits desktop rows and `desktopSetup` from both `devices.list` and `devices.changed`, and refuses desktop requests. With an older server, leave out desktop requests and frames.

With the feature in use, `devices.start` takes `{ session }` to start or find the desktop of an open session. It returns `{ device }`, the id for this run. Its row has `kind: "desktop"`, `platform: "linux"`, `state: "ready"`, the session id in `session` and its title in `name`. Use that device id for `devices.attach`, `devices.giveBack` and `devices.stop`. Emulator settings and Android builds do not apply. Each list request checks again for missing programs. If any are missing, `desktopSetup.missing` lists their names and `desktopSetup.command`, when present, is a command for the person to run.

A desktop starts at 1280 × 800. A size change precedes the next full picture. All qualities send whole PNG images (flags 1 and 2) on change, at most 15 a second for `high` and 5 for `low` and `still`. Confirm the data as usual. The server finishes the current image before asking for the latest changes.

The row of a desktop has `isEmpty: true` while no program has a window open on it. A minimised window counts as open. The server knows this only while a connection shows the desktop, takes the field away soon after a window opens, and gives it once there was no window for 1.5 seconds. The field is absent whenever the server cannot tell, and from an older server, so its absence says nothing about windows.

Input works in all three qualities. Finger 0 holds the left button, scroll moves the wheel and text may temporarily replace the desktop clipboard to paste Unicode. Rotate and Android Home do nothing. Two more client frames use the same big-endian numbers and places as above. `encodeDesktopInput` makes them. Receivers without the feature skip them.

| First byte | Then                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 8, pointer | One byte for all buttons held (1 left, 2 middle, 4 right, plus 8 and 16 for the two side buttons during explicit control, added together, 0 for hover), then the 4-byte place. |
| 9, keysym  | One byte for down (1) or up (0), then the unsigned 4-byte X keysym.                                                                                                            |

The server releases held buttons and keys when the transfer ends. Ordinary input follows the same rules for handing control back to an agent as on an emulator.

With both `agent-desktops` and `desktop-control` negotiated, `devices.control` takes `{ transfer, action }` on an attached desktop. With `action: "take"` it returns `{}` and holds the device for this view even without input. Another view cannot take it until this one calls `devices.giveBack` or its transfer ends. Agent input and requests to open programs wait throughout the hold, even past the usual minute. With `action: "copy"` the controlling view gets `{ text }`, the latest text from the desktop clipboard, or an empty string if none is available. With `desktop-paste` negotiated, the controlling view can send `{ transfer, action: "paste", text }`. A client without `desktop-control` can also paste while no view holds control. This counts as ordinary input. The server replies with `{}` when the desktop requests and receives the clipboard text, or an error if it cannot paste. Desktop text frames containing line breaks or tabs also use the clipboard. Send explicit key events for Enter and Tab. Side buttons use the TigerVNC extended mouse button encoding when the display supports it. Without `desktop-control` the ordinary input timeout applies and the desktop app offers watch only.

On Linux x64 and arm64, agents that receive the server’s tools can use their session’s own desktop. The first call starts it if needed. If TigerVNC, Openbox or D-Bus is missing, the tool names the missing programs and gives the installation command on Debian, Ubuntu, Fedora and Arch. Only a person can approve downloading [cua-driver 0.86.0](https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.86.0), even in full access. The server checks the archive’s SHA-256 and keeps the program in its data folder. Each desktop runs a separate copy until it stops.

- `desktop_look` returns a JPEG up to 1024 pixels on its longer side. With `details: true` it also lists visible windows and accessible controls for up to three windows. Looking needs no action approval and works while the person has control.
- `desktop_press`, `desktop_scroll` and `desktop_drag` use pixel coordinates from the latest picture, measured from its top left. `desktop_type` and `desktop_key` send text and key combinations to the focused program.
- `desktop_open` takes an executable name and optional arguments. Opening a program follows the session’s command permissions. Input follows the same rules as changing an emulator. Both wait for the person to give back control.

### Starting and stopping emulators

A server that announces `device-start` also lists the emulators that are off, and starts and stops them. `emulators` is present when the computer has the program that runs them, or when `problem` says why it could not run them.

| Field of `emulators` | Meaning                                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atOnce`             | How many may run at once, from 1 to 3. It is 1 until `devices.setAtOnce`, and counts for the whole server.                                                                                                        |
| `memory`             | The bytes of memory of the computer.                                                                                                                                                                              |
| `problem`            | Why none can start. `kvm-missing`: the computer does not offer `/dev/kvm`. `kvm-closed`: its Linux keeps `/dev/kvm` from the user of the server. `unsupported`: there are no emulators for this kind of computer. |
| `isSlow`             | True when the computer has no graphics card for them.                                                                                                                                                             |

An emulator that is off has another id than while it runs. When known, the running emulator carries its stopped id in `offId`. Older servers omit it. `devices.start` answers with the new one as soon as the program runs, long before the device is `ready`. When there is no room, because as many run as may or because memory is short, the answer has the old id, and the device waits. `waitsFor` is then the device that has to stop first. Those that wait start in the order of the calls. `devices.stop` ends a wait too. `failure` is `start` when the last start did not succeed, and `run` when the emulator ended by itself after that. `isStopping` says that an emulator still shuts down.

The server ends an emulator by itself only when an agent started it: after 30 minutes in which no agent used it and no connection showed it, or earlier when another one waits for its place. It ends all that it started when it stops itself. A start or stop that cannot be is `failed`, with a message for people.

### Emulators of the server's own

A server that announces `device-make` also makes emulators. `emulators.versions` has the versions of Android whose system images are on the computer, the newest first. It may be empty.

`settings` are `size` (`small`, `phone`, `foldable` or `tablet`), `version` (one of `emulators.versions`) and maybe `memory`, which is 2, 4 or 6 GB. Without `memory`, the server takes what fits the computer. A device that has `settings` was made by the server. Only such a device can be changed and deleted, and any other is `failed`. The server gives it its name.

With `devices.change`, the app can send the settings it opened as `expected`. If they differ from the current settings, the server refuses the change before stopping the emulator. Older servers ignore `expected`.

`devices.change` stops an emulator that runs and starts it again, so it answers with the id that `devices.start` would. Another version of Android removes the apps and data on it. `devices.delete` stops it first.

### Real phones

A server that announces `device-phones` also lists the phones that its computer reaches, whatever their state. A phone is there once, also when the computer reaches it in two ways. More fields say how it is:

| Field        | Meaning                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connection` | `cable` or `wifi`. Absent on an emulator.                                                                                                                     |
| `isAsleep`   | True when the screen is off. It is known only while a connection shows the phone or an agent uses it. The next touch, key or text turns the screen on.        |
| `isTablet`   | True on a tablet, also on an emulator that the server made as one.                                                                                            |
| `problem`    | Why a phone is `offline`, where the server knows it. `usb-rules`: the Linux of the computer keeps the phone from the server.                                  |
| `mark`       | By this, an app that runs on the device itself finds it in the list, so that it does not show the device to itself. An emulator that runs has a mark as well. |

`mark` is the first 32 hexadecimal digits, in small letters, of the SHA-256 of `whaleshark `, with the space, and the text of the file `/proc/sys/kernel/random/boot_id` without the end of its line. An app may read that file. It is another one each time the device starts.

Showing a phone does not turn its screen on. When nobody shows or uses it any more, the server undoes a turn that came from here.

### Pairing with a phone

A server that announces `device-pair` adds a phone over Wi-Fi. The phone shows a code under **Wireless debugging**, **Pair device with pairing code**, and the person types it into the app. The server looks in its network for the phones that show a code and tries it with each of them. `state` says what came of it:

| `state`     | Meaning                                                                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connected` | The phone is paired and connected, and comes into the list.                                                                                                                                                      |
| `paired`    | The phone is paired, but the server does not find where to connect to it. The client asks for the address that the page **Wireless debugging** shows, which is another one, and sends it with `devices.connect`. |
| `not-found` | No phone that shows a code was found. The client asks for the address beside the code, and calls `devices.pair` again with it.                                                                                   |

An `address` is an IP address or a name, `:` and a port, such as `192.168.0.7:37123`, with an IPv6 address in square brackets. It is needed when the phone and the computer are not in the same Wi-Fi network, for example over a VPN. A code that the phone does not take, and an address where nothing answers, fail with a message for the person. After a wrong code, the phone needs a new one. An answer takes up to half a minute. The server keeps the code in no log.

### Installing the tools

A server that announces `device-tools` installs the tools that its computer lacks, from the maker of the tools and into a folder of its own. `setup` in the list is present when something is missing that it can install, and while it installs:

| Field of `setup` | Meaning                                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `for`            | `emulators` when the installation has what emulators need, and `phones` when it is only what reaches real phones, as on a computer that cannot run emulators.                          |
| `version`        | The version of Android, when the installation is for one emulator with it.                                                                                                             |
| `progress`       | Only while it is being installed. `received` and `total` are the bytes of the download, and `secondsLeft` is about how long it still takes. `isUnpacking` says that all is downloaded. |
| `problem`        | Why the last installation failed, for people.                                                                                                                                          |

`tools` can be `ready` when `setup` is there, as a computer may have the program that reaches devices and no emulator. With `tools` `missing` and no `setup`, there are no tools for this kind of computer.

`devices.toolsOffer` asks the maker for the newest version. It answers with the bytes to download, about how many it all takes on the disk, and the `terms` of the maker word for word. The client shows the size and gives access to the terms before the person accepts. `devices.installTools` with the `offer` that was shown accepts them for the person. When the maker has another version or other terms by then, it is `failed`, and the client asks for the offer again.

The installation goes on without a client. The server tries again by itself for some minutes when the connection is lost. An installation that failed, or that a stop of the server ended, goes on where it was with the next `devices.installTools`. `devices.cancelTools` removes what was downloaded. An agent asks for the installation with an approval that has `installs`. Only a person answers it, whatever the mode of the session is. After an installation for `emulators`, the server makes one emulator when the computer has none.

With `hasMoreVersions` in `emulators`, the server can also install other versions of Android. `devices.moreVersions` asks the maker which ones there are, each with its `version` and the bytes to `download`. `devices.toolsOffer` with such a `version` offers it, and `devices.installTools` then takes the settings of the `emulator` with that version, which the server makes at the end. It stays off. `setup` has the `version` meanwhile, and also after it failed until the next installation.

### Builds to try

A server that announces `builds` gives its agents a tool with which they offer an app that they built. The item of the kind `build` then shows it in the conversation. The server keeps a copy of the file, so the build stays as it was when it was offered. When the same session offers a newer build of the same app, the earlier item becomes `replaced`. The oldest builds become `gone` when all of them take more than 4 GiB. Only a build that is `ready` can be opened.

`devices.openBuild` installs a build and opens its app, on behalf of a person. Without `device`, the server chooses: first an emulator that runs and that the agent of the session of the build uses, then one that no agent uses, one that starts, and one that is off, which it then starts. It takes one that another session uses, or a real phone, only when there is nothing else. The answer comes at once. The `build` of the device says how it goes on:

| Field     | Meaning                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`      | The build that a person opened there last.                                                                              |
| `state`   | `starting` while the device starts or waits for its place, then `installing` and `open`. `failed` when it did not work. |
| `problem` | Why it is `failed`, for people.                                                                                         |

It is absent once the device stops or an agent installs an app there. Opening a build counts as a touch of the person, so an agent that acts on the device waits.

A server that announces `build-files` also sends the file, for a phone that installs the build on itself. `builds.read` takes the `build`, an `offset`, a `length` of at most 1 MiB and a `transfer`. The bytes come in one data frame of that transfer, before the reply, and the transfer ends with it. The client asks for the next part only then, and chooses a `length` that leaves room for the messages on the same connection. After a lost connection it goes on at the offset that it has. `not_found` means that the build is not kept any more.

### Agents and the person

A server that announces `device-use` gives a device a `use` while the agent of a session acts on it. Only one agent acts on a device at a time.

| Field     | Meaning                                                                                                                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session` | The session of the agent.                                                                                                                                                  |
| `act`     | What the agent does now, one of `deviceActs`. Absent between two actions. What it types is not said.                                                                       |
| `person`  | Present while the person uses the device and the agent waits. `goesOnIn` is the number of seconds until the agent goes on. It is sent each second for the last 10 of them. |

The person wins. Any touch, scroll, key, text or turn from any client makes the agent's next action wait. The agent goes on after `devices.giveBack`, or 30 seconds after the last of them and with no finger on the screen. The agent still looks at the screen meanwhile. Every connection that shows the device sees the same.

### Confirming

The client sends data frames on the same transfer:

| First byte | Then                                                                                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 1, confirm | 4 bytes: how many bytes of data the client has received on the transfer so far, first bytes included, modulo 2^32.                 |
| 2, renew   | Nothing. The client lost its place, for example because its decoder failed or fell behind. The server goes on with a full picture. |

The client's touches, keys and text go the same way, see [Touching a device](#touching-a-device).

A client confirms each frame when it arrives, before it decodes the picture. The server sends only as much ahead of the confirmations as arrives within about 150 ms, because the buffers on the way would otherwise hold seconds of video in front of the messages of the conversation. A client that confirms nothing gets at most a few pieces.

`encodeDeviceAnswer` makes the client's frames, and `DevicePictures` puts the pictures together. `ClientConnection.sendData` sends a frame. An unknown device is `not_found`, one that is not `ready` is `failed`, and over 4 screens on a connection or 16 on the server, `devices.attach` answers `limit_reached`.

## Attachments

A client uploads each attachment's bytes to the server, which stores them on the machine the session runs on. A message then names its attachments, and the server hands them to the agent with the message: as images where the agent takes images, and as files the agent can read.

| Method               | Params                                                                                                                     | Result                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `attachments.upload` | `name`: the file's name, 1 to 255 characters. `size`: its size in bytes. `transfer`: a transfer number the client chooses. | `attachment`: the stored attachment.                                        |
| `attachments.read`   | `id`: a recording's id.                                                                                                    | `mediaType` and `data`, its bytes in base64. See [Recordings](#recordings). |

### Uploading

- The client sends the request, then the bytes in data frames of its `transfer`, in order, each of at most 1,048,576 bytes. A server now takes data frames from a client on an upload's transfer. It registers the transfer when it reads the request, before it reads the next frame.
- Uploads and terminal attaches share the connection's one set of open transfer numbers. An `attachments.upload` whose `transfer` is already open on the connection, for an upload or a terminal, fails at once with `invalid_params`. A client that uploads chooses its numbers from 1 to 2,147,483,647, and leaves 2,147,483,648 and above to its own transfers, such as a terminal view's attaches, so the two never meet. Upload transfers do not count against the limits on terminal transfers, and terminal transfers do not count against the limits on uploads.
- The server writes each frame's data to disk as it arrives, and replies once it has all `size` bytes, has checked them and has stored the attachment. A file of 0 bytes needs no data frame.
- A data frame for a transfer the connection did not open, or that already ended, is skipped. After a failed upload, later frames for its transfer are skipped.
- A server that predates this answers `attachments.upload` with `unknown_method` and skips the frames.
- When the connection is lost during an upload, the upload ends and its partial file is removed.

With `asFile: true` the bytes are stored as a `file` without a media type, whatever they are, so that only the limit of a file holds for a picture. It is for the [files of a mission](#the-files-of-a-mission). A client sends it only to a server that announces `mission-library`. Together with `audio` it fails with `invalid_params`.

### The attachment

| Field       | Meaning                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`        | Made by the server: 1 to 64 ASCII letters, digits and hyphens, unique on the machine.                                   |
| `kind`      | `image`, `file`, or `audio` for a [recording](#recordings).                                                             |
| `name`      | The name, 1 to 255 characters, with each `/`, NUL and other control character replaced with `_`.                        |
| `size`      | Its size in bytes.                                                                                                      |
| `mediaType` | For an image, `image/png`, `image/jpeg`, `image/gif` or `image/webp`. For a recording, `audio/wav`. For a file, `null`. |

The name is shown to people and given to the agent, and is never used alone as a path. The kind and the media type come from the bytes, never from the name or the client: the first bytes of a PNG, JPEG, GIF or WebP make an `image`, and anything else is a `file`, as is everything that came with `asFile`.

### Limits

The table applies to session messages when both sides announce `large-attachments`.
Otherwise one message takes 10 attachments, each image up to 5 MiB, each file up to 20 MiB
and up to 50 MiB together. A recording stays at 5 MiB. The limits for question answers and
mission library files stay the same.

The client can prepare a smaller copy of a still picture of up to 50 MiB. The sizes below
count the bytes sent. The client keeps selection order in the attachment IDs, including on
`sessions.editQueued`. A phone may save the files and message locally and upload on reconnect.
It reuses the message key and the IDs of successful uploads. A missing upload can be replaced
from the local copy before retrying the message. An agent can have a smaller input limit.

Without the feature, queue and timeline replies and events show the first ten attachments and
say how many more there are in the text. This view leaves the stored text and order intact.
A client with that view cannot replace the message or remove the queue entry for editing.

| Limit                                                          | Value                                           |
| -------------------------------------------------------------- | ----------------------------------------------- |
| An image                                                       | at most 10 MiB                                  |
| A file                                                         | at most 50 MiB                                  |
| Attachments on one message                                     | at most 100                                     |
| All attachments on one message together                        | at most 100 MiB                                 |
| Uploads open at once on one connection                         | at most 4                                       |
| Uploads open at once on the server                             | at most 16                                      |
| One upload                                                     | done within 10 minutes of its request's arrival |
| Everything stored on the machine, uploads in progress included | at most 2 GiB                                   |

- A request whose `size` passes the file limit fails at once with `invalid_params`. Bytes that turn out to be an image larger than the negotiated picture limit fail with `invalid_params` once the kind is known, and its message names the limit.
- A request over the open uploads limits fails at once with `too_many_uploads`, and its frames are skipped.
- More bytes than declared fail the upload with `invalid_params`.
- An upload not done within 10 minutes fails with `timed_out`.
- A write that fails because the disk is full fails the upload with `storage_full`. Any other error writing the file fails it with `internal`. In every failure the partial file is removed.
- An error's `message` never holds a name or any bytes of the attachment.

### States and what is kept

Attachments live in `attachments/` in the server's data folder. An attachment has a state:

| State     | Meaning                                                                    | Kept                                                                         |
| --------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `pending` | Uploaded, and on no message yet.                                           | 1 hour from its upload.                                                      |
| `queued`  | On a message waiting in the follow-up queue, or steered and not yet taken. | While it waits.                                                              |
| `sent`    | On a message the agent received.                                           | 30 days from then, or until the store needs its room, as "Making room" says. |

- **Making room.** When a request's `size` would take the store past 2 GiB, counting the declared sizes of uploads in progress, the server first removes `sent` attachments, oldest first, each with its file, until the upload fits. When it still does not fit, because what is left is pending, queued or in progress, the request fails at once with `storage_full`.
- A message in the timeline keeps its list of attachments after their files are removed, so it still says what was sent.

### Sending with attachments

- `sessions.send` takes an optional `again`, which can only be `true`: it sends an earlier message again, as after a sign-in. Its attachments may be those that are already on that message. An older server ignores it and refuses them with `already_sent`.
- `sessions.send` takes an optional `attachments`: 0 to 100 attachment ids (10 without `large-attachments`). With at least one, `text` may be empty or only white space.
- The server checks every attachment before it changes anything: each id names a stored attachment, else `not_found`; each is `pending`, or already sent when `again` is `true`, else `already_sent`; the limits on count and total size hold, else `invalid_params`; and the session's agent takes each kind, else `unsupported`.
- Each attachment then becomes `queued` or `sent`, as the message goes to the queue or to the agent.
- The `user` item and the queue entry gain the field `attachments`, present only when the message has at least one: each with `id`, `kind`, `name`, `size` and `mediaType`, in the order sent.
- When an entry drains, or a steered entry is taken, its attachments become `sent` with its `user` item. When an entry is removed with `sessions.unqueue`, new uploads become `pending` again, with a new hour. Reused attachments return to `sent` with their original send time. A steered message that turns back into a follow-up keeps its attachments `queued`.
- An agent declares the kinds it takes in the `images` and `files` keys of `capabilities` in `agents.list`. A missing capability is never faked.

### Recordings

With the `audio-attachments` feature in use, a client can send a recording as it is, for a model that hears it.

- `attachments.upload` takes an optional `audio`. With `true`, the bytes must be a WAV file whose `fmt ` and `data` chunks are in its first 4 KiB, else the upload fails with `invalid_params`. It is stored with `kind` `audio`, `mediaType` `audio/wav`, and `durationMs`, the length of its sound in milliseconds. A recording is at most 5 MiB, and a request whose `size` passes that fails at once. Without `audio`, a WAV file is a `file`.
- `attachments.read` takes `{ id }` and gives `{ mediaType, data }`: a stored recording's bytes in base64, to play it again. It fails with `not_found` for an id that names no recording, or one whose file was removed.
- A recording is kept and removed as any other attachment. The `user` item and the queue entry carry its `durationMs`.
- `sessions.send` takes a recording only for an agent whose `audio` is `true`, or whose chosen model's `audio` is `true`, else `unsupported`. The agent refuses it again for a model that does not hear.
- A client without the feature never sees the kind `audio`: the server shows it a recording as a `file` with `mediaType` `null` and no `durationMs`.

### The client's side

- `upload(file, options?)` on `ClientConnection` takes `file`, with `name` and `bytes`, and gives the reply. It chooses a free transfer number from 1 to 2,147,483,647, sends the request, then the bytes in data frames of at most 1 MiB.
- The `unsentBytes()` option reports the bytes written to the carrier and not yet sent. An upload writes its next frame only while that is under 4 MiB, and otherwise waits for the carrier's owner to call `drained()`, when the carrier has sent what it held. A connection without `unsentBytes` fails an upload at once, before it sends anything.
- `call` and `upload` take a `signal` in their options. Aborting it drops the call: it rejects at once with the signal's reason, and its reply is ignored if it comes. A signal already aborted rejects without sending anything. An upload stops sending frames once it is dropped, once its call has an early reply such as `too_many_uploads`, or once the connection ended. A dropped upload is abandoned by the server at its time limit, or when the connection ends.

## Pictures

With `favicons`, a client can ask `images.favicon` for a public website's icon. It sends only `host`, a DNS name of at most 253 characters. The server asks that host over HTTPS. It returns `icon` with `type` (PNG, JPEG, WebP or ICO media type) and `data` (up to 128 KiB encoded as base64), or `null` when unavailable. Clients show a globe until the icon loads.

A server that announces `image-read` gives the bytes of a picture that a session holds, for a client that shows it. Without the flag a client shows the picture's name.

| Method        | Params                                                                                                                                                                           | Result                                                                                                                                                                                                                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `images.read` | `source`: what holds the picture. `after`, optional: the `version` and `offset` of the page before this one. `svg`, optional: `true` from a client that can show an SVG drawing. | `mediaType`: `image/png`, `image/jpeg`, `image/gif` or `image/webp`, or `image/svg+xml` for a client that asked with `svg`. `version`. `size`: the whole picture in bytes. `data`: the page in base64, at most 262,144 bytes before the encoding. `next`: the next page's offset, or `null`. |

`source` names the session and what in it holds the picture. The server checks it again for every page:

| `kind`   | Fields                           | What the server checks                                                                                                                                              |
| -------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sent`   | `session`, `item`, `attachment`  | The user message `item` has that attachment, and it is a picture.                                                                                                   |
| `reply`  | `session`, `item`, `address`     | The Markdown of the agent's message or notice `item` gives that address to a link or an image. The server finds the file itself, from the session's working folder. |
| `file`   | `session`, `path`, `version`     | `version` is the one that `files.read` gave for the file, and the file still has it.                                                                                |
| `change` | `session`, `path`, `side`, `end` | Git reports the file as different on that `side`, as in `git.diff`. `end` is `before` or `after`.                                                                   |
| `proof`  | `session`, `item`, `picture`     | The item `item` shows that `picture`: `picture`, `before` or `after`. Its files are still kept.                                                                     |

- A file is read under the rules of [Files](#files): only inside the session's working folder or its repository, never in a `.git` folder, and a link that leads outside is `outside_folder`.
- The type comes from what is in the file, never from the name. Anything else is `invalid_params`.
- An SVG drawing is given for a `reply` or, with `file-views`, a `file`, and only with `svg` `true`. An older server ignores that field and answers `invalid_params`, as it does for any other text. A drawing is at most 1 MiB, else `too_large`. It is `invalid_params` when it is not whole, valid XML in UTF-8, when it declares entities, when it holds data other than pictures and fonts, or when it has too much to draw, counting what it refers to each time it is drawn. One that does not state its size comes with a size written into it, so every client draws it alike.
- A drawing can still hold scripts and addresses. A client gives it only to an image element, or to something else that runs no script and loads nothing, and never puts it into a page.
- A picture over 10 MiB is `too_large`. A client asks for one page after the other, so other messages get through between two pages.
- When the picture is no longer the one of `after`, or of `version`, the call fails with `changed`, and the client starts again. What the session does not hold is `not_found`.
- The server does not decode a picture. A client limits the pixels it decodes itself.

## Finished work

A server that announces `proofs` gives its agents a tool with which they show what they built. The item of the kind `proof` then shows it in the conversation, with what the agent recommends. The server keeps a copy of the files, so the proof stays as it was when it was shown. The oldest become `gone` when all of them take more than 2 GiB. They are deleted with their session.

`shows` has a `kind`:

| `kind`       | What it is                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `picture`    | One picture, `picture`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `comparison` | A picture before the change, `before`, and one after it, `after`.                                                                                                                                                                                                                                                                                                                                                              |
| `prototype`  | A page to try. `page` is the id of an item of the kind `page` in the same session, see [Pages](#pages).                                                                                                                                                                                                                                                                                                                        |
| `video`      | An MP4 file with H.264 and no sound. `size`: its bytes, at most 64 MiB. `width` and `height`: those of its first picture; the picture may turn later. `duration`: in milliseconds, at most 3 minutes. The last picture stands until then, also where the file ends earlier. `sentences`: at most 60, in the order of their times, each with `at`, in milliseconds from the start, and `text`, one line of 1 to 300 characters. |

[`images.read`](#pictures) gives the pictures. For a `video`, `picture` is one of its end.

`proofs.video` reads a part of the video of the item `item` of `session`, from `offset` and with `length` bytes, at most 1 MiB. Its bytes come in one data frame of `transfer`, before the reply, whose result is `{}`. There are fewer than `length` only at the end of the file. The server checks for every part that the item shows a video and is `ready`, else it answers `not_found`.

The server keeps no sound. A client shows the last sentence whose time has come, and can read the sentences aloud. The picture then waits where a sentence takes longer than its time.

A client that does not announce `proofs` gets a `notice` with the title and the advice instead of the item.

A person's notes on a proof go to the agent as one ordinary message. Its text starts with a line such as `Notes on “Pairing a phone”`. Each note then has a line with its number and its place, such as `1. (on the button “Connect”, 25% from the left and 50% from the top)`, and what the person wrote below it. The attachments are pictures with the marks on them, in the same order, when the agent takes pictures. A client can read the notes back from the text to show them in short, and shows the text as it is when it cannot.

## Growth

- A change an older peer can ignore safely is made by growth alone: a new optional field, a new message type, a new method, a new event or a new error code or `bye` reason.
- A change an older peer must know about before it is used, such as a new frame kind, comes with a new feature flag.
- The major version goes up only for a change that cannot be made by growth. Within one major version nothing is removed, renamed or narrowed, including the limits above.
- The preamble, the frame header, `hello` and `bye` keep their shape across every major version, with fields only added. They are how two different majors still read each other's version.

## The record

The server keeps a record of what happened and how long it took, on its own computer. A server that takes what an app measured offers the feature `record`.

A `request` may carry `trace`, a W3C `traceparent` of version 00, such as `00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`. The server then writes the call as a part of that piece of work of the app. A value that cannot be read counts as none and does not break the connection. An older server ignores the field.

`record.add` gives the server what the app measured. `now` is the app's clock when it calls, in milliseconds since 1970, and the server moves the times of the entries to its own clock by it. Each entry has these fields:

| Field           | What it holds                                                                                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trace`, `span` | The ids of the piece of work, 32 and 16 lowercase hexadecimal digits.                                                                                                                                                                       |
| `parent`        | Optional: the `span` of the work it is a part of.                                                                                                                                                                                           |
| `operation`     | `app_open_session`: until a session is shown. `app_send`: until the server has the message. `app_connect`: until the app is connected. `app_step`: one part of a connection.                                                                |
| `start`         | When it began, by the app's clock.                                                                                                                                                                                                          |
| `seconds`       | How long it took, at most a day.                                                                                                                                                                                                            |
| `step`          | For `app_step`. `reach`: the way to the computer. `sign_in`: SSH lets the app in. `attach`: the server's program answers there. `hello`: the server greets. An app that cannot tell the first three apart sends `attach` for them together. |
| `session`       | Optional: the session's id.                                                                                                                                                                                                                 |
| `error`         | Set when it failed: an error code of this protocol, or one of `app_failed`, `connection_failed`, `connection_lost`, `host_key`, `incompatible`, `not_installed`, `not_running`, `sign_in_failed` and `timeout`.                             |
| `cancelled`     | True when the person called it off.                                                                                                                                                                                                         |
| `throughHub`    | True when a connection went through the hub.                                                                                                                                                                                                |

The server leaves out an entry with an operation it does not know, one that began more than 7 days ago and all beyond 2,000 in an hour. It writes a word it does not know as "other". With the record switched off it takes the entries and drops them. An app keeps at most 100 entries while no server takes them.

`record.export` returns the record of the last `hours` as `text` to pass on, without ids or names: one JSON object on each line. The returned `hours` are fewer than asked when the text of all of them would not fit in a message. A computer without a record answers `not_found`.

A server that says itself what was slow or failed offers the feature `diagnostics`. `record.report` returns finished numbers of one `range`: `day` is this hour and the 23 before it, `week` is today and the six days before it, `update` is since the server got its last new version. `zone` is the person's time zone, such as `Europe/Lisbon`; hours and days begin by it, and a server that does not know the zone uses UTC. All times are in milliseconds since 1970 and all lengths in milliseconds.

| Field        | What it holds                                                                                                                                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`, `to` | The time that all numbers are of.                                                                                                                                                                                                                                                                                         |
| `recordFrom` | The oldest that the record tells of. Absent when it is empty.                                                                                                                                                                                                                                                             |
| `compared`   | False when the record tells too little of the 7 days before `from` to say what is new or slower.                                                                                                                                                                                                                          |
| `findings`   | What is worth a look, the worst first. `title` says it in plain words. `ask` is a text for a message to an agent on that computer, with the commands that show more.                                                                                                                                                      |
| `columns`    | One for each hour or day, with its beginning in `start`. `parts` says where the time of the turns went: `agent`, `tests`, `tools`, `first` (until the first word) and `person` (waited for a person). Each moment of a turn counts once, and time in which the computer slept does not count.                             |
| `things`     | How long things take: `usual`, `slow` (1 in 20 takes longer), the usual time in each column as `line`, and what it was in the 7 days `before`. `bins` counts the lengths in bins, eight to each doubling from 1 ms, so that an app can add up several computers. `slower` is set only for what `findings` says is slower. |
| `turns`      | The longest turns, with the id of the session, their `parts`, and `steps`: one for each kind of work, with its stretches in `bars`.                                                                                                                                                                                       |

The server reads the record in a process of its own. Clients that ask within ten seconds of each other share one reading.

A server that can send its record to a receiver of the person offers the feature `record-receiver`. The server sends nothing until `record.setReceiver` names an `address`, and then only what it records from that moment on, as OTLP over HTTP in JSON, to `/v1/traces` and `/v1/logs` under the address. The address uses HTTPS, or HTTP on loopback, without credentials, a query or a fragment. The `key` goes with each message as `Authorization: Bearer`. The server never returns it. Without `key`, the server keeps the saved one if the address stays the same; with null it deletes it. `record.testReceiver` takes the same fields, saves nothing and sends one empty message to each of the two paths. It fails with `failed` and a message for the person when the receiver does not take both. `record.receiver` returns the address, or null while nothing is sent. Its `problem` says why the last try failed.

## Adding a method

1. Add an entry to `methods` in `src/methods.ts`, with the zod schemas of its params and its result. Both are objects, and every new field in them is optional.
2. Add example params and results to `methodExamples` in `src/examples.ts`.
3. Add its handler to the server's handler table. The type of that table requires one handler per method.

An event is added the same way: an entry in `events` in `src/methods.ts` with the schema of its `data`, and examples in `eventExamples` in `src/examples.ts`. A reader that does not know it ignores it.

## The client side

`ClientConnection` in `src/client.ts` is the client side of a connection on any carrier. It is given a function that writes bytes and is fed the bytes that arrive. It sends its preamble and hello, checks the server's hello, sends requests with fresh ids, matches replies to them, checks each result against the method's schema, and reports events and how the connection ended. It holds no timers: a caller that wants a time limit sets one.

### The order a caller sees

On the wire, a reply comes before every event that follows it. A caller of `ClientConnection` does not see quite that order. A reply settles the promise that `call` returned, and the code after `await call(...)` runs later, in a microtask. `onEvent` is called at once, for each event, as its frame is read. So when a reply and later events arrive in the same chunk of bytes, `onEvent` sees those events before the code after `await` runs. Events of an earlier subscription can also arrive while a new `directory.subscribe` or `timeline.subscribe` is in flight.

A client therefore holds the `directory.changed` events that arrive while a `directory.subscribe` is in flight, and a session's `timeline.changed` events while a `timeline.subscribe` for that session is in flight. Once the reply has been applied, it judges each held event, then each later one, against the `seq` it holds, by `previous` and `seq`:

- An event whose `seq` is not above the held `seq` is already in what the client holds. It is dropped.
- An event whose `previous` is the held `seq` follows on. It is applied, and the client then holds its `seq`.
- Any other event, or an event of another epoch, means something was missed. The client subscribes again with its cursor.

### Usage reports

`usage.report` includes turns that ended at or after `since` and before `until`,
in milliseconds. The range can span up to 400 days. Filter by `project` or
`agent` and group `by` `model`, `project` or `session`. Pass `next` as `offset`
for another page. Totals cover the whole range and count a turn once across models.
Grouping by `session` gives one row per session and agent pair. Both the id and
title refer to the original session. Returning to an agent adds to its earlier row.
A row of a removed project has `removed` set to `true`, and keeps its name.

Costs are millionths of a US dollar. Integer amounts larger than the largest
safe JSON integer use decimal strings. `reportedCostMicros` comes from agents.
`estimatedCostMicros` uses the current prices and rounds once per agent and model
within each group. `unpricedTokens` counts tokens with neither a reported cost
nor a price. A group with more than one source, including unpriced usage, has
`priced` set to `mixed`. The optional `priceOverrides` setting holds up to 200
distinct prices. Missing or empty overrides use the shipped table.

With `usage-pricing`, figures containing explicitly fast usage include an optional
`speed` object. `standardCostMicros` and `fastCostMicros` split known spending.
History without a recorded speed retains its standard estimate. The server prices
the four token kinds separately by speed before rounding. For comparable fast
requests, `extraCostMicros` is the difference between the fast and standard
estimates for the same tokens, already included in estimated spending. It is
null when no comparison is possible. `partial` marks incomplete comparisons.
All three amounts use the same integer or decimal string encoding as costs.
Reported amounts keep their value. A missing speed breakdown from an older
server provides no evidence of a zero premium. Model rows may have
`customPrice: true` when a personal rate contributes. Trend tuples and the
number of price overrides in `overridden` keep their existing meanings.

A machine announcing `usage-pricing` accepts the optional setting `modelAliases`
in `settings.update`. Its up to 200 entries each have `agent` (an agent id or
null for any agent), `model` and `countAs` (model ids). Missing or empty settings
mean no mappings. A write omitting the setting leaves existing mappings alone.
Use `changed.modelAliases` to merge by source, using the same agent, slash and
lowercase model key as `priceEntryName`. Prices and mappings can be saved
atomically with the same sharing scope. Duplicate sources, self references and
cycles across general and specific entries are invalid, including after merging.

Reports follow agent-specific then general mappings at each step, ignoring
model id case, before grouping and ranking. Only the final model supplies rates.
The same rule applies to permitted outside usage and `missions.usage`.
Unidentified models and original records are unchanged. A mapping leaves the
source price available after reset. Send only ordinary price fields to older servers.

With `scope: "all"` the report also counts what agents saved by themselves on
that computer, outside Whaleshark. A server that announces `usage-choice` opens
only the files of agents with a yes in the setting `usageSources`, a record from
agent id to boolean. An agent that is not in it was not answered, which counts
as a no. Only a person can change it, with `settings.update`. Send
`changed.usageSources` with the ids of the agents that were answered, so that two
devices can answer at once. An older server has no such setting and reads all.

`usage.sources` takes `{}` and lists what can be allowed, in the order of
`agents.list`. `history` means that a place exists where the agent saves
conversations, and `limits` that its installed program can report plan limits. An
agent with neither is left out, and so is one that is turned off and was not
answered. The call opens no conversation and asks no agent for its limits.

### Custom limits

With `custom-limits` negotiated, a person can set one address per computer in **Settings →
Agents → Custom limits** on desktop. These methods are independent of agent history consent
and `usage.limits`. Older connections use only the existing plan limits.

- `usage.limitSource` takes `{}` and returns `{ address, name, keySet, enabled }`. The first two
  are null before setup. The booleans start false.
- `usage.setLimitSource` takes `address`, optional `name` (1–100 nonblank characters, default
  host including port) and optional `key`. Omitting the key retains it only at the unchanged
  address. Null clears it. The server checks the entire response before saving and enabling
  the source. A failed check leaves the old settings and reading intact.
- `usage.enableLimitSource` takes a boolean `enabled`. When off, the server stops fetching.
- `usage.disconnectLimitSource` takes `{}`, disables the source and clears the key. The name
  and address remain. All three changes return `{}` on success.
- `usage.customLimits` takes optional boolean `refresh`. It returns `{ source: null }` when
  inactive. Otherwise `source` contains `name`, `state` (`ok`, `waiting` or `failed`), `accounts`,
  `readAt` (last success in Unix milliseconds) and `message` (failure reason or null).
  The initial check supplies the first reading. Concurrent reads share a request. On failure
  the last good accounts and time remain, or an empty array and null before a successful read.

The selected server keeps the key in its own private file and never sends it to clients or
other computers. It makes a GET to the exact HTTPS or loopback HTTP service address, without
redirects, cookies or session data. The only optional credential is `Authorization: Bearer …`.
The response must be successful JSON within 10 seconds and 256 KiB.

```json
{
  "accounts": [
    {
      "id": "engineering",
      "label": "Engineering",
      "windows": [
        {
          "id": "week",
          "label": "Weekly allowance",
          "percentUsed": 34.5,
          "resetsAt": 1800230400000
        }
      ]
    }
  ]
}
```

Return 1–16 accounts, each with 1–16 windows. Both use stable IDs of 1–64 printable ASCII
characters unique among siblings and nonblank labels of at most 100 characters. The percentage
used is a number from 0 to 100 with at most one decimal place. Reset times are Unix milliseconds
or null. Any invalid field invalidates the whole reading.

### Plan limits

`usage.limits` takes an optional boolean `refresh`. Its `agents` follow
`agents.list` order. Each entry gives the agent id, `spendReset`, and a state
of `ok`, `missing` (no `limits` capability), `waiting` or `failed`. Only a
failure has a diagnostic `message`. The last good `limits` and its `readAt`
time stay visible through a failure. Both are null before the first reading.
A reading gives the plan name, the number of banked resets and up to 16
windows. Each window has a stable id, a label, an optional scope (null for
all use), percent used to one decimal place, reset time and length in
milliseconds. Times are milliseconds since the epoch. Unknown figures and
plan names are null. Readings stay separate from token and cost reports.

A server that announces `usage-choice` starts an agent's program for this only
after a yes in `usageSources`, also with `refresh`. Without one the entry has
`choice`: `open` when nobody answered and `no` after a no. It is then `missing`,
or `ok` with what running sessions reported by themselves, and never `waiting`.
`usage.spendReset` is refused with `not_allowed`. A client that does not
announce the feature gets no `choice`. An entry without an answer and without
limits is `failed` for it, with a message that asks to update the app.

Only a person can request `usage.spendReset` with an `agent` that offers
`spendReset`. It returns that agent's refreshed entry. A `failed` entry means
the reset was spent but the refresh failed. A `failed` error means the
operation itself failed. Never retry a spend automatically.

With `reset-id`, send the entry's single-use `resetId` and the account's
`accountKey` with the confirmation. A spend invalidates that reading for
all clients on the server, even if its answer is lost. Read limits again
before offering another confirmation.

An agent with `limitStop` can mark a failed `turn-end` with `limit` holding
`resetsAt`. The session's `limitWait` gives that time and the action
`continue`, `snooze` or `none`. With an unknown time the value is null for
`resetsAt` and the action is `none`. A new turn clears `limitWait`.
The machine settings `snoozeUntilLimit` and `continueAfterLimit` both
default to false. The first snoozes until the reset. The second starts a
turn one minute later with a notice and a `user` item marked
`automatic: "limit-reset"`. Any accepted non-reset send or disabling
continuation cancels the wait. Three consecutive reset turns exhaust
the allowance until another message is accepted. With `mission-limits`, the
sessions of a mission follow its own `continueAfterLimit` instead, see
[Missions](#missions).

### Missions

A mission is what the apps call a project: a stream of work that one agent, the
coordinator, splits into parts and gives to sessions. In the protocol a
`project` is a folder, so the two words never mean the same here. A server that
announces `missions` has the methods below and the directory entity `mission`.
An older server answers `unknown_method`, and an older client drops the entity.

A mission has a `title`, an `icon` (an emoji or empty), a `goal`, `folders` (ids
of projects; the coordinator works in the first), an agent and model for the
`coordinator` and for the sessions of the parts (`worker`), `maxSessions`,
`rules` that change only when a person changes them or asks the coordinator to,
and `endless` for one without an end.

- `missions.create` makes the mission and its coordinator, which begins at
  once, except as [below](#missions-with-only-a-name). `maxSessions` is 4 and `rules` are `defaultMissionRules` when they are
  left out. `mode` is the permission mode of the coordinator, and the most that
  its sessions may have. It fails as `sessions.start` does.
- `missions.update` changes any field but `coordinator`. The agent, model and
  mode of the coordinator are changed on its session, with the methods for it.
  With `mission-edits`, the caller can send `ifUnchanged` with the original
  values of the fields it edits. If any differ, the server returns `conflict`
  and saves none of the changes. Older clients omit this check.
- `missions.get` returns the mission with its `parts`, `decisions`, `asks` and
  the names of the `files` of its memory. `parts` is the plan, with at most 200
  parts. It leaves out the suggestions that the person turned down. When
  something is added to a plan of 180 parts, the resolved threads and dismissed
  suggestions at rest longest make room first. They stay in `missions.threads`
  and keep any sessions they have. A part started on another computer has a
  `session` of `null`. Its `on` field gives the `computer`, its `name` and the
  `session` there, as in `mission-thread`. The part keeps this information even
  when the mission is archived and has no thread entities in the directory.
  `asks` leaves out those that rest in a resolved thread, see below.
- `missions.threads` returns every thread of the mission, also those that left
  the plan, see below.
- `missions.changeThread` changes one thread, see below.
- `missions.startThreads` and `missions.changeTask` are for threads that have not
  started, see [Suggestions](#suggestions).
- `missions.addSession` makes a session of the person a thread, and
  `missions.takeOut` takes it out again, see [Moved sessions](#moved-sessions).
- `missions.undoRules` takes back a change of the rules, see below.
- `missions.usage` returns what each thread used, see below.
- `missions.archive` stops its sessions and archives them with it, or brings
  them back. Nothing is deleted.
- `missions.answer` closes an ask. With a `text`, the coordinator gets the ask
  and the answer as a message of the person. An ask that is closed already, or
  that rests in a resolved thread, gives `not_found`.
  An ask with `folder` takes `folder` in place of `text`, see
  [Folders for one thread](#folders-for-one-thread).
- `missions.keepDecision` clears `differs` of a decision, and `missions.seen`
  moves `seenAt`.
- `missions.readFile` and `missions.writeFile` read and change a file of the
  memory. With an `ifUpdatedAt` that is not the current one, a write gives
  `conflict`. `index.md` goes to every session at its start. A server that
  announces `mission-kept-files` keeps the last text of a file that is removed;
  an older one deletes it for good. No method reads what is kept.

The results of `create`, `get`, `update` and `archive` can have `goneFolders`:
`id`, `name` and `path` of the folders of the mission that were removed from the
server, at most 20. `folders` leaves them out, and nothing starts in them. An
update of `folders` stores the list it is given, so they leave the mission with
it. Absent when there are none, and from an older server. They are not in the
entity `mission`.

The `icon` is one of three things. An emoji of the table in `mission-icons.ts`
followed by U+FE0E is the line icon of that row, which the apps draw in the
colour of the mission. Any other text is drawn as it is, so an emoji that the
person chose keeps its own colours. Empty is the icon of all missions. The
server does not look at it, and an app from before shows the emoji.

A server that announces `mission-looks` also keeps a `color`: a word of
lower-case letters and hyphens, at most 32, or empty for none. The apps know
`grey`, `red`, `orange`, `brown`, `green`, `teal`, `blue`, `purple` and `pink`,
and show any other as none. The server does not check the word. Absent and empty
are the same, also in `ifUnchanged`. Send it only to a server that announces
`mission-looks`: an older one drops it. No client has to announce anything to
receive it, in the results and in the entity `mission`.

#### Missions with only a name

A server that announces `mission-names` takes a `missions.create` without a
`goal`, without `folders`, or with neither. An older one answers
`invalid_params`. Without a goal, `endless` is `true` when it is left out, and
`false` is `invalid_params`.

A mission can then have two more fields in the results of `create`, `get`,
`update` and `archive`. No client has to announce anything to receive them, and
they are not in the entity `mission`.

- `standIn`: what the server filled in, `goal` or `folder`. Leave out a word you
  do not know. It is absent when there is nothing.
  - `goal`: the `goal` is only the name. It follows a new name until someone sets
    a goal. Before that, `missions.update` with `endless: false` and no goal gives
    `not_allowed`.
  - `folder`: the coordinator works in a private folder, which stays the first of
    `folders`. `missions.update` takes `folders` with or without it, also in
    `ifUnchanged`, and puts it in front. It counts for the limit of 20, and more
    gives `limit_reached`. Nothing removes it while a mission has it.
    `projects.create` with the coordinator's `session` makes it a real one.
- `opening`: how the mission began. It never changes. Read another word as
  `waits`.

| `opening` | Means                                                                                     |
| --------- | ----------------------------------------------------------------------------------------- |
| absent    | The coordinator began at once, or the mission is older.                                   |
| `waits`   | The coordinator is silent until the person writes.                                        |
| `begins`  | The first mission of this computer, with a goal, a folder or `files`: one turn by itself. |

A client that announces `mission-names` says that it shows something useful in a
mission whose coordinator is silent. The apps do, with a greeting above the
chat. Without that announcement, a mission with both a goal and a folder, or
with `files`, begins at once and has no `opening`. Until the person has written
or a thread has a session, the coordinator of a mission with `opening` cannot
start sessions.

The optional `files` in `missions.create` is the number of
[files of the mission](#the-files-of-a-mission) the client intends to add at
once, an integer from 1 to 500. Omit it when there are none. It limits nothing,
appears in no result and is forgotten on a server restart. Older servers ignore
it. The client need not check for a feature.

The turn of `begins` comes five seconds after creation or when the last of
those files arrives, whichever is later. If some never arrive, the turn goes
ahead 60 seconds after the last addition (or creation if none arrived), with
a maximum wait of ten minutes from creation. While files are on their way,
the server tells the coordinator how many with each message. If the person
writes first, that message goes through at once and takes the place of the
automatic turn.

The entity `mission` says in short how it stands. `total` counts the `parts` of
`missions.get` and those that were done when they left the plan, so not what was
turned down. `done` counts those of them that are done. `needsYou` counts open
asks, open session requests and each thread waiting because its session failed,
unless one of those asks or requests is about it. An open ask about a thread
whose conversation was deleted stays answerable but contributes nothing to
`needsYou`. The count is 0 in an archived mission. The entity includes
`hasAsks` set to `true` whenever `missions.get` has any open asks, even at a
count of 0. Older servers omit this field. A new `updatedAt` says that
`missions.get` returns something else, so a failure alone changes `needsYou` and
leaves `updatedAt` as it is.

A server that announces `mission-pause` can **pause** a mission: all its work
ends at once and nothing starts until it is resumed. Only a person does this;
agents have no tool for it. `pausedAt`, in the results and in the entity, says
since when, and is `null` otherwise. An older server sends none of the fields
of this part.

- `missions.pause` takes `paused`. With `true` it stops the turns of the
  coordinator and of every session of a thread, with their subagents and what
  they run in the background, side by side, and answers when all of it is
  settled. The end of each such turn has `stoppedBy: "pause"`. A turn that waits
  for the person goes on waiting, and its request stays open. When one session
  cannot be stopped, the others still are, the mission stays paused, and the
  call fails with the first error; call it again to stop the rest. With `false`
  it answers at once. What is so already succeeds and changes nothing else.
- `cutOff`, in the entity, names the sessions whose work the pause ended and
  that did nothing since, the coordinator first. They do not go on by
  themselves, also after a restart. `missions.goOn` lets them go on: all of
  them, or those in `sessions` that are still in `cutOff`. Each gets "Continue
  where you stopped." as a message of the person, or sends the queued message
  that was about to go out. If one is refused, the others still go on, and the
  call fails with the first error. After resuming, the next turn of the
  coordinator is told which threads were cut off.
- `newsWaiting`, in the entity, counts the sessions with news that the
  coordinator is not told by itself, with news about no session as one more:
  while the mission is paused, and after the person stopped the coordinator.
  It is 0 in every other case. `missions.tellNews` tells it now. Without news,
  or while the coordinator works, that does nothing.

A new `cutOff` or `newsWaiting` leaves `updatedAt` as it is.

While a mission is paused, `project_paused` refuses messages to its sessions,
answers to their requests and asks, `sessions.compact`, `sessions.sendQueued`,
and `sessions.goOn` with `on`, whoever sends them, and nothing is queued. The
report of a subagent, and the end of a command that a session started, wait in
the queue of their session. A timed run of a schedule that belongs to the
mission is `skipped`, and `schedules.runNow` is refused. Stopping, renaming,
settings, editing the queue, resolving a thread, undoing a change of the rules
and archiving work as always.
`missions.startThreads` and `missions.changeTask` are refused too. Threads that
wait in line stay there, and go on once the mission is resumed.
A thread whose turn waits for the person hears of a changed goal or rules once
the mission is resumed.
Two things a pause does not reach:

- An older server does not know the pause. When it opens the same data, it goes
  on with the mission at the next news and runs its schedules. Back on this
  version, the mission is paused as before.
- Work that a session started on another computer runs on there. Its report
  waits in the queue.

All three methods give `not_found` without such a mission, `session_archived`
for an archived one and `storage_full` on a full disk.

Only the server announces `mission-restart`. It lets a person **restart** a
coordinator that no longer answers. Agents have no tool for this.
`missions.restartCoordinator` ends the turn of the coordinator and of its
subagents, closes its agent and what that ran in the background, and starts it
again in the same conversation. The queue, the model and the mode stay, and so
does an answer that was half written. Threads work on. An open request of the
coordinator closes as `cancelled`; an ask of the mission stays open.

The turn that was cut off ends with `stoppedBy: "restart"`. Then the first of
these happens that fits:

1. The turn goes on, unless it only told news or was a compaction. It begins
   with a notice, and the agent is told to look at what is done already. A
   message that may not have reached the agent goes with it.
2. The next message of the queue goes out.
3. The news that waits is told, also what the ended turn was telling.
4. Nothing starts. The agent starts with the next message.

After a restart, news can wake the coordinator even if the person had stopped
it. During a wait for a usage limit only the agent is closed. The call succeeds
once the old agent has closed and any new turn has begun. Two calls at the same
time share one restart. When the person stops the coordinator, or pauses or
archives the mission meanwhile, nothing goes on, and the call still succeeds.

| Fails with          | When                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `not_found`         | There is no such mission, or it has no coordinator yet.                                       |
| `session_archived`  | The mission is archived or being archived.                                                    |
| `project_paused`    | The mission is paused.                                                                        |
| `session_busy`      | The session of the coordinator is being moved or stopped.                                     |
| `storage_full`      | The disk is full.                                                                             |
| `agent_unavailable` | The agent did not start again. The chat stands as after a stop, and the next restart goes on. |
| `timed_out`         | The old agent did not close or the new turn did not begin within 10 seconds.                  |

`silentSince`, in the entity, says when the coordinator last gave a sign, once
the server takes it for silent: when its turn runs and the agent has reported
nothing about it for 5 minutes, or for 30 minutes while a tool, a subagent or a
compaction runs. The start of a turn is a sign too. Time does not count while
the turn waits for the person, is held, or waits for a subagent that is a
session, and the wait begins anew after the computer slept and after a restart
of the server. It is `null` in every other case, and again with the next sign.
A change of it leaves `updatedAt` as it is. The server never restarts a
coordinator by itself. An older server does not send the field.

A server that announces `mission-limits` also keeps `continueAfterLimit` of a
mission, which `missions.update` changes. It is on until someone turns it off,
and decides for the coordinator and the threads in place of the setting of the
computer. Turning it off takes back their waits.

A server that announces `mission-messages` lets the coordinator of a mission
write to another mission of the same computer, with the agent tool
`mission_message`. The person is asked each time, with an approval that has
`message`. Its choices are `once`, `always` and `deny`. After `always` the two
missions write to each other without asking, until `projectMessages` of one of
them is turned off with `missions.update`. It is on until someone turns it off,
and while it is off the mission neither sends nor gets such messages. A message
is a `notice` in the chat that gets it, and also in the one that sent it when
the person was not asked. A client needs the feature only to show and change
`projectMessages`.

A server that announces `mission-threads` also says where each **thread** of a
mission stands. A thread is a part of the plan together with the session that
works on it, and its id is that of the part. The coordinator is not a thread.
The entity `mission-thread` has:

- `mission`, and the `title` of the part.
- `state`, an open word: read one you do not know as `idle`. `since` says when
  it came to that state, from stored facts only.
- `session`: the session that works on it or did last, or `null` before it has
  started, after deletion or when the thread runs on another computer. The
  session entity has the rest, including its line and its request. A client
  joins the two.
- `on`, only when it runs, or ran last, on another computer of the person:
  `computer`, its `name`, and the id of the `session` there, `null` while nobody
  knows whether it began. `unreachable: true` while that computer cannot be
  reached. Its request is counted on that computer and is left out of the
  mission’s `needsYou`.
- `deletedWithFolder` is true only when removing this thread's folder deleted
  its conversation. It is absent when the cause is unknown.
- `about`: before it has started, why it could not start, or else its line as a
  suggestion, or else the start of what the part says, at most 500 characters.
  After deletion it holds the start of the last note. Empty with a session,
  here or on another computer.
- `suggestion`, only before it has started: see [Suggestions](#suggestions).
- `origin`: who made it, `coordinator`, `person`, `moved` or `schedule`.
- `resolvedAt` and `resolvedBy` (`person`, `coordinator`, `thread` or `quiet`,
  an open word) while the part is done, whatever the state is. Both are `null`
  otherwise. They are of the moment when the part became done, and a later change
  of its note leaves them as they are.
- `createdAt`.

The first of these states that fits is the one it has:

| `state`     | When                                                                                                                                                                   | `since`                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `archived`  | Its session was archived alone, not with the mission.                                                                                                                  | When it was archived.                                      |
| `resolved`  | The part is done and nothing runs, or the conversation of a part that ran was deleted.                                                                                 | `resolvedAt` or the part's `updatedAt`.                    |
| `archived`  | It was turned down before it started. Its `session` is `null`, and this holds in an archived mission too.                                                              | When it was turned down.                                   |
| `queued`    | A person or the coordinator started it, and there was no room.                                                                                                         | When that was.                                             |
| `suggested` | It has not started.                                                                                                                                                    | `createdAt`.                                               |
| `waiting`   | Its session or a subagent of it has an open request, an open ask that is not a `look` is about it, or its session failed and does not wait until the usage limit ends. | The oldest of these.                                       |
| `working`   | A turn or a subagent runs, a queued message will go out by itself, or it waits for a usage limit.                                                                      | `workingSince` of its session, or else its `lastActivity`. |
| `landing`   | It has an open pull request, and each open one that is not a draft merges without anyone, as `landing` of a session says.                                              | `lastActivity` of its session.                             |
| `review`    | It has an open pull request that is neither a draft nor landing, or an open `look` is about it.                                                                        | `lastActivity` of its session.                             |
| `idle`      | Anything else.                                                                                                                                                         | `lastActivity` of its session.                             |

A failed thread waits from the moment of the failure, whatever the coordinator
does about it, until it is started again. In an archived mission nothing runs and
nothing waits.

A thread that the coordinator or an automation starts is `working` from that
moment, also before its session is made, unless it waits for something else than
an earlier failure. `since` is then the moment of the start. A new one is not in
`missions.threads` before its session is made, and `missions.get` shows it with
`session` `null` and a note. It is removed when the start does not come about.

For a `working` part with a null session, check `on` first. Without `on`,
`missions.get` sends `starting` as `true` while making the session and `false`
when the conversation is gone. Older servers omit it. A deleted conversation
leaves the stored part state and any known resolver intact. The part carries
the same optional `deletedWithFolder` flag as the thread.

The directory holds the threads of missions that are not archived. When a
mission is put there, those are all that are neither `resolved` nor `archived`,
and the 50 others with the latest `since`. It holds at most 2,000 in all, and
leaves out resolved and archived ones first, then those with the oldest
`since`. `{ removed: true }` comes when a part is dropped, when the mission is
archived, or because of that limit. A thread that only moves to another state,
because of what its session does, leaves `updatedAt` of its mission as it is.

`missions.threads` takes `id`, and optionally `before` and `limit` (1 to 100,
which is also the default). It returns `threads`, each with its `id` and the
data above, the one made last first, and `next`: pass it as `before` for the
page after it. It is `null` on the last page. The method also gives threads
that left the plan or that the directory does not hold, and those of an archived
mission.

With `mission-thread-edits`, `missions.changeThread` takes `id`, the `thread` and
exactly one of these:

- `resolved`: `true` sets the part to `done` with `resolvedBy` `person`. `false`
  opens it again: the part is `working` with a session, or else `next`.
- `dismissed`: `true` turns down a thread that has not started. `false` brings it
  back.

It returns `{}`, also when that is already so. Then nothing is written or sent.
Otherwise `updatedAt` of the mission rises. A mission that was `reached` is
`working` again when a thread is opened or brought back. None of this archives or
deletes a session, and it leaves its branch, its worktree and its pull requests
as they are. The coordinator hears of it with its next message and is not woken
for it. A new message to a session of a resolved thread opens the thread too.

A thread that left the plan comes back to it when it is opened, brought back or
started. While 200 others are open, that gives `limit_reached`. A message to its
session is never refused for this: it is taken, and the thread stays resolved.

Resolving stops a session in one case. When all that keeps the thread at work is
a turn that waits for the answer to a request of the kind `question`, that turn
ends as with `sessions.stop`: the request is `cancelled`, the agent gets no
answer, and `needsYou` no longer counts it. Then the thread is resolved, and the
reply comes after that. The coordinator is not woken for this stop.

An ask is about the thread that its `part` names, or without one about the thread
of its `session`. When a thread is resolved, these asks about it **rest**, if they
were made before that or at the same moment:

- each `look`, whoever resolved the thread;
- all others too, if `resolvedBy` is `person`.

An ask that rests is not in `asks` of `missions.get`, `needsYou` does not count it,
a notification about it ends, and an answer to it gives `not_found`. It is kept,
and it is open again, as it was and without a new notification, when the thread is
opened again in any way. An ask that is made while the thread is resolved is open.
A card that the server made of a question at the end of a turn is closed instead.
At most 50 asks are open. When opened threads bring back more, the newest are, and
the others rest until there is room.

A thread cannot resolve itself while an open ask is about it.

| Refused                                                                                                                | Code               |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------ |
| There is no such mission, or no such thread in it                                                                      | `not_found`        |
| The mission is archived, or is being archived                                                                          | `session_archived` |
| Resolve a thread while one of its sessions works or waits for a permission, trust or a secret, or while one is started | `session_busy`     |
| Resolve a thread without a session                                                                                     | `not_allowed`      |
| Turn down a thread that has a session or is resolved                                                                   | `not_allowed`      |
| Turn down a thread while a session is started for it                                                                   | `session_busy`     |
| Open or bring back a thread that left the plan while 200 others are open                                               | `limit_reached`    |
| The disk is full                                                                                                       | `storage_full`     |

With `mission-thread-names`, a name that a person gives with `sessions.rename` or
`sessions.suggestName` to the `session` of a thread is also the `title` of its
part, stored in one transaction with it. That holds as well when only the part
had another title. `updatedAt` of the mission rises and `mission-thread` has the
new title. `updatedAt` of the part and `resolvedAt` stay as they are, and the
coordinator is neither told nor woken. An earlier session of the part, a
subagent and the session of the coordinator change no part, and neither does an
agent that renames a session.

When the last message of the person asks for it, the coordinator can change the
`rules`. Its chat then gets a `notice` with `rules`, which has:

- `change`: an id for `missions.undoRules`.
- `added` and `removed`: the whole lines that came in and that went out, each up
  to 4,000 characters, cut with `…`, and empty for nothing.
- `undone`: whether the change was taken back.

The `text` of the notice says the same for an app that does not know the field.

With `mission-rule-changes`, `missions.undoRules` takes `id` and the `change`,
and returns the `mission`. When the rules were not changed since, they become
what they were before, to the letter. Otherwise only this change is taken out:
the lines that it added have to stand in the rules exactly once, together and
whole, and those that it took out come in their place. The notice then gets
`undone: true` and another `text`. The threads and the coordinator hear of it as
of any change by a person. A change that is undone already succeeds, and nothing
is written or sent.

| Refused                                                                    | Code               |
| -------------------------------------------------------------------------- | ------------------ |
| There is no such mission, or no such change of its rules                   | `not_found`        |
| The mission is archived, or is being archived                              | `session_archived` |
| The rules were changed again so that this change cannot be taken out alone | `conflict`         |
| The disk is full                                                           | `storage_full`     |

A server that announces `mission-usage` also answers `missions.usage`. It takes
`id`, and optionally `since`, `until` and `thread`. It counts turns that ended
at or after `since` and before `until`, and everything that the server keeps
where they are left out. The figures and prices are those of
[`usage.report`](#usage-reports), and the result has:

- `totals`: everything that the mission used in that time.
- `coordinator`: always there, with zeros when it used nothing.
- `threads`: the largest first, by the sum of `input`, `output`, `cacheRead` and
  `cacheWrite`, and at most 200. Each has its `id`, the `title` of its part and
  the `session` that `missions.threads` gives. A thread that used nothing has no
  row.
- `others`: the sessions whose part was dropped from the plan, and the threads
  after the first 200. `null` when there is nothing.
- `pricesAsOf` and `overridden`, as in `usage.report`.

The coordinator and each thread also have `models`, up to eight pairs of `agent`
and `model` with the most tokens first. The server includes `tokens` for each
pair. Its `input`, `output`, `cacheRead` and `cacheWrite` are numbers or decimal
strings and count only the turns that used that model. To find what the models
beyond the first eight used, subtract the eight counts of each kind from that
kind in the row. Older servers omit `tokens`, so only the names are known.

The tokens, turns, unpriced tokens and reported costs of `coordinator`,
`threads` and `others` add up to those of `totals`. Estimated costs are rounded
once for each group, so they may differ from the total by a few millionths of a
dollar. A client works out a share itself, from the sum of the four kinds of
tokens.

With `thread`, `threads` has the row of that thread only, with zeros when it
used nothing, and the other threads count in `others`. The method fails with
`not_found` when there is no such mission or when the thread is not in its plan
now, and with `timed_out` after five seconds. It also answers for an archived
mission.

What counts for whom:

- A thread has the usage of every session of its part, also of earlier and
  archived ones, with all agents that worked in them, and also from the time
  before a session joined the mission.
- A subagent, at any depth, counts for the session it belongs to. So do side
  chats and suggested replies.
- A session that a thread only started is not part of the mission and does not
  count.
- A turn that has not ended does not count yet. Tell people so where the figures
  are shown while a thread works.
- A session that was deleted, or whose project was removed, no longer says which
  mission it was in. Its usage is only in `usage.report`. So is what agents wrote
  into their own files outside of Whaleshark.

A session of a mission has `mission` in its data, with the `id` and, for all but
the coordinator, the `part`; a subagent has that of its parent. A client shows
such a session inside its mission. The timeline of the coordinator is the chat
of the mission. What its sessions report wakes the coordinator with a `user`
item that has `news`: how many sessions `reported`, pull requests `merged` and
decisions were `decided` since the last one. A client shows it as one line.
`threads`, when it is there, names the threads that the news is about, each once
and at most 20, in the order in which the news names them first. The `session` of
each is the one of its latest news.

`files`, when it is there, names the files that these threads made or changed, at
most 20, and `moreFiles` counts the others. They come only with the news that a
thread ended its turn, stopped or failed, and only from the edits of its own agent
that took effect: not from a command or a subagent. Each edit is told once. News
of a coordinator’s turn that did not end well is told again with its files. A file
stands once, as it was left: `change` is `added` for one that the thread made,
also when it changed it later, and `modified` for every other; an unknown word is
read as `modified`. A renamed file has its new path, and a deleted one is left out,
as is one that the server could not read, or outside of the folder of its
`session`. The files stand in the order of `threads`, and of each thread those it
made come first. `size` and `mediaType` are those of that moment, and the item
never changes: a client reads the file as it is now, with `media.read` or
`files.read` and the `session` and `path`. When the files took too long to find,
the news has none, and the next one about the thread names them.

That a session of a part ended its turn is told when no part works any more. A
part works while a session of it has a turn that waits for nobody, a subagent
that runs, or a queued message that goes out by itself, and while it is `queued`. An end is told without
waiting for the others when the person asked the coordinator for each one, when
the coordinator said that it goes on after this part, when the plan has a part
that can begin and is neither a suggestion nor `queued`, and when a message of
the coordinator was refused for lack of room since its last news. A start without
room is not refused: the thread is `queued`. A question, a failure, a word to the
coordinator and news of a pull request never wait for that. The coordinator is
woken two seconds after the latest news that can be told, ten seconds after the
first at most, and never during its turn.

With `resolvedBy` `thread`, the session of the part said that nothing is left to
do, and its turn ended well.

With `resolvedBy` `quiet`, nothing happened in the thread for seven days. The
server resolves one by itself when its mission is `endless`, neither archived nor
paused, and the thread is `idle`. Its session is then not pinned, no pull request
of it is a draft, no pause cut it off, no message is in its queue and no
automation that is on will write into it. One without a `nextDueAt` does so only
while a run of it goes on. The seven days count from the last activity
or change of the thread, and begin anew when the mission is resumed, brought back
or made `endless`. The session gets an item of the kind `notice` that says so. No
turn starts and nobody is notified.

When a session is started for a thread, when the coordinator writes to one or
suggests some, or when a session is moved in or taken out, the timeline of the coordinator gets an item of the kind `threads`. Like the ones in `news`, its threads
are called what they were called at that moment, and the item never changes. It
starts no turn and wakes nobody. A thread that the coordinator started and that
waits for room has `session` `null` there, and no second item comes when it
starts. A client that does not announce
`mission-thread-items` gets a `notice` in its place, with the same words as the
line of the item, such as `Started a thread: Pair a phone`.

The server holds the limit and the rules, whatever the coordinator does: a
session of a part never has a higher mode than the coordinator (`not_allowed`),
no more than `maxSessions` of them work on what agents give them, and the
session of the coordinator is archived only with its mission. When the context
of the coordinator is full, its next turn begins a fresh conversation of the
agent in the same session, and the timeline goes on.

#### Suggestions

With `mission-suggestions`, the coordinator can suggest threads and a person
starts them. Its timeline then gets an item `threads` with the act `suggested`,
the **card**, with one row for each. Nothing starts by that. The entity
`mission-thread` has `suggestion` while the thread has no session and was
suggested, is `queued`, or could not start, unless it was turned down:

- `card`: the id of the newest card in the timeline that names the thread, or
  `null` when there is none, as after the person went back to before it.
- `starting`: `true` while its session is being made. It is still `queued`.
- `failed`: `true` when its last start failed. It is `suggested` again, and
  `about` says why.

A card never changes. How its rows stand comes from the entities:

- A row can be started when its thread has no session, is `suggested`, and has
  this item as its `card`.
- A row is the record of a start when its thread has a session.
- When `card` is another item, a newer card took the row over. A card on which no
  row can be started any more, and of which at least one row was taken over, was
  replaced.

`missions.startThreads` takes `id` and `threads`, 1 to 20 ids, each once. It puts
them into a line and answers before any session is made, with the `state` of each
in the order asked. As many as there is room for start at once, and the others
when a thread ends its turn or `maxSessions` rises. The one that waits longest
comes first. What the coordinator starts without room waits in the same line, and
until it is empty nothing else starts. The line is kept over a restart. It costs
the coordinator no turn. A thread that started or
waits already is returned as it stands, so the call can be repeated. It also
starts a part that the coordinator only planned, and one that was turned down.

`missions.changeThread` with `dismissed` takes a thread out of the line, and
archiving the mission takes all of them out.

`missions.changeTask` takes `id`, `thread`, the new `task` of 1 to 4,000
characters, and optionally `ifUnchanged`, the task that the change was made from.
The task is the `detail` of the part.

| Refused                                                                                                       | Code               |
| ------------------------------------------------------------------------------------------------------------- | ------------------ |
| There is no such mission or thread. Then none is started                                                      | `not_found`        |
| The mission is archived, or is being archived                                                                 | `session_archived` |
| The mission is paused                                                                                         | `project_paused`   |
| Change the task of a thread that has a session, is `queued`, is being started, is resolved or was turned down | `not_allowed`      |
| The task is not `ifUnchanged` any more                                                                        | `conflict`         |
| The disk is full                                                                                              | `storage_full`     |

#### Moved sessions

With `mission-moves`, a person moves a session of theirs into a mission. The
session itself becomes the thread and keeps its messages, folder, agent, model
and turn. Only its permission mode may have to be lower. The thread has the
`origin` `moved`, and only such a thread can be taken out again.

`missions.addSession` takes `id`, `session` and optionally `lowerMode`, and
returns the id of the `thread`. A session that is a thread of this mission
already is returned as it is, so the call can be repeated. When the mode of the
session is higher than that of the coordinator, the call fails with
`mode_too_high`. A client asks the person and calls again with `lowerMode`
`true`. When something else changed while the mode was being lowered, the call is
refused, and the mode may stay low. `sessions.setMode` can fail too, and its error is the
reply then.

| `missions.addSession` is refused when                                                                                                  | Code               |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| There is no such mission or session                                                                                                    | `not_found`        |
| The mission is archived or being archived, or the session is archived                                                                  | `session_archived` |
| The mission is paused                                                                                                                  | `project_paused`   |
| It is a subagent, the coordinator of a mission, a session of another mission, or one that another computer asked for                   | `not_allowed`      |
| Its agent has no mode as low as that of the coordinator                                                                                | `not_allowed`      |
| Its running turn works for the session that started it, its mode is changing, or it is on its way to another computer or being deleted | `session_busy`     |
| Its mode is higher than that of the coordinator, without `lowerMode`                                                                   | `mode_too_high`    |
| The mission has its most threads                                                                                                       | `limit_reached`    |
| The disk is full                                                                                                                       | `storage_full`     |

`missions.takeOut` takes `id` and `thread`. All sessions of the thread leave
together, whatever they do, and the thread is `removed`. It can be called while
the mission is paused. A thread that has left already is no error. When the
session comes back later, its thread has its old id, unless another one has it.

| `missions.takeOut` is refused when                                    | Code               |
| --------------------------------------------------------------------- | ------------------ |
| There is no such mission, or it never had such a thread               | `not_found`        |
| The mission is archived or being archived                             | `session_archived` |
| The thread was not moved in                                           | `not_allowed`      |
| A session is being started for it, or is being stopped to be resolved | `session_busy`     |
| The disk is full                                                      | `storage_full`     |

The timeline of the session gets a `notice`, and that of the coordinator an item
`threads` with the act `moved` or `left`. Neither starts a turn. The two agents
are told with their next message, whoever it comes from.

#### Folders for one thread

With `mission-folder-asks`, the coordinator can ask whether one thread may work in
a folder that the mission does not have. The ask has the kind `folder` and
`blocks`, and counts like any other. A client that does not know it shows its
`text` and `choices` as a question, and the server takes `Allow once` and `No` as
the answers. Its field `folder` says:

- `title`: the title of the thread.
- `starts`: with `true` a yes starts a new thread. It is not in the plan before
  that, and `part` is `null`. With `false`, `part` gets one more folder.
- `places`: one to five folders, the best first, each with its real `path` and
  whether it has Git. The person allows one of them. With several there is no
  choice `Allow once`.
- `worktree`: whether the thread is to get a worktree of its own.

`missions.answer` takes `folder` with the `path` of one of the `places`, or `null`
for a no. `worktree` changes what was proposed. It counts only for a new thread in
a folder with Git. Send `folder` only for an ask that has it.

A yes holds for this one thread, also for its later sessions. The `folders` of the
mission stay as they are, and every other thread is refused there. The folder
becomes one of the folders of the computer, with its usual trust. A new thread
joins the line of [`missions.startThreads`](#suggestions). Another thread gets a
message of the coordinator. After a no, the coordinator is told and nothing else
happens. A text that is neither `Allow once` nor `No` closes the ask without a yes.

| Refused, and the ask stays open                             | Code             |
| ----------------------------------------------------------- | ---------------- |
| `folder` for an ask without it, or a path not in its places | `invalid_params` |
| The folder is gone, or its path leads elsewhere now         | `not_found`      |
| The plan is full, for a new thread                          | `limit_reached`  |
| Another answer is being taken                               | `conflict`       |
| The mission is paused                                       | `project_paused` |

#### Notifications of a mission

A server that announces `mission-notices` lets the person choose how much a
mission notifies. The level is `notify`: `missions.update` takes it, and the
mission in results and the entity `mission` have it. `missions.create` does not
take it. A mission without a level, or with one that the server does not know,
has `coordinator-and-needs-you`, and the server sends that. A client reads
`notify` as an open word of 1 to 32 lowercase letters and hyphens, and shows no
choice as chosen for a word that it does not know. Without the field, the
server is older and the level cannot be chosen.

| What happens                                                           | `all` | `coordinator-and-needs-you` | `coordinator` | `needs-you` | `nothing` |
| ---------------------------------------------------------------------- | ----- | --------------------------- | ------------- | ----------- | --------- |
| A thread asks for anything but an answer to a question                 | yes   | yes                         | no            | yes         | no        |
| A question of a thread is left to the person                           | yes   | yes                         | no            | yes         | no        |
| A thread failed and is left to the person                              | yes   | yes                         | no            | yes         | no        |
| A thread ends a turn, well or by failing                               | yes   | no                          | no            | no          | no        |
| The session of the coordinator asks for anything                       | yes   | yes                         | yes           | yes         | no        |
| The coordinator makes an ask that `blocks`                             | yes   | yes                         | yes           | yes         | no        |
| The coordinator fails, and does not wait for a usage limit             | yes   | yes                         | yes           | yes         | no        |
| The goal is reached                                                    | yes   | yes                         | yes           | yes         | no        |
| The coordinator ended a turn well in which it wrote text to the person | yes   | yes                         | yes           | no          | no        |

- A subagent counts as the session it belongs to. Its end makes no notification.
- A question or failure is left to the person when a turn of the coordinator
  that was told of it ended well, or at once while no coordinator can act.
- While a mission is paused, no question or failure of a thread is left to the
  person anew. What still is after the pause makes its notification then.
- The `request` of a notification about an ask has the id of the ask. A message
  and a reached goal have the cause `finished`, about the session of the
  coordinator. A failed thread has `failed`, about its own session.
- The end of a turn of the coordinator makes at most one notification about the
  coordinator: for an ask, or else for the goal, or else for the message. The
  message makes none when the same moment made one about a thread, or while one
  about an open ask stands.
- A change of the level counts for what happens afterwards. `nothing` also takes
  the standing notifications of the mission away. The level changes neither
  `needsYou` nor what agents are told.

A server without `mission-notices` notifies as at `needs-you`, but not about
threads that failed.

#### The files of a mission

A server that announces `mission-library` keeps files for all sessions of a
mission. The person adds some, and the coordinator and its threads add what they
made. No client has to announce anything. An older server has none of what
follows, so a client offers no files there.

The server has its own copy of each file: what changes on the computer later
changes nothing here. An entry is a `file` or a `folder` and has a `path`, such
as `Drinks/menu.pdf`: 1 to 10 names of at most 255 characters each with `/`
between them, together at most 400. No name is blank, `.` or `..`, and there are
no control characters or line separators. The server stores the path in Unicode
NFC. No two entries that are shown have the same path. An empty folder can
exist, and adding a file makes the folders that are missing on the way.

An entry says who added it: its `origin` is `person` or `agent`, `thread` is the
thread with its title now, and `session` the session of the agent. Both are null
for a person, and only `thread` for the coordinator. `kind` and `origin` are open
words: leave out an entry of a kind that you do not know. `mediaType` is a guess
to show the file by, from its bytes and its name, and never a promise.
`firstLine` is the first line of a text that is not blank, cut to 200 characters.

- `missions.library` returns every entry that is shown, in no promised order, the
  `bytes` of its files together, and the `limits` of this server.
- `missions.libraryRemoved` returns what can be brought back, removed last first,
  a page at a time. Send `next` as `before` for the next page. What went with a
  folder is not listed: the folder says in `files` how many come back with it.
- `missions.libraryAdd` puts a stored attachment into the library. An upload that
  is on no message is taken over and is gone from the attachments. One that is on
  a message stays there, and the library has a copy. The same call can be sent
  again after a lost answer: it returns the entry that the first one made, as
  long as that is shown. The same bytes at the same path make no second entry.
- `missions.libraryFolder` makes an empty folder.
- `missions.libraryPin` pins an entry or takes the pin away.
- `missions.libraryRemove` hides an entry with `removed: true`, a folder with all
  that is in it, and brings it back with `removed: false`. A folder brings back
  what went with it, and not what was removed before. When a folder with its path
  is there again, the files join that one, and it is the entry that is returned.

Nothing here deletes a file. `replace` hides the file that has the path now, with
the new one in its `replacedBy`; the new one is pinned if the old one was. With
`replace`, bringing back an old version makes the two change places. A file never
takes the place of a folder, or a folder that of a file.

| Code               | When                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `not_found`        | There is no such mission or entry, the attachment is not stored any more, or the entry to pin is hidden.         |
| `session_archived` | The mission is archived. What reads still works.                                                                 |
| `conflict`         | The path is taken and `replace` is not set, or a file and a folder would stand in one place. The message has it. |
| `limit_reached`    | It does not fit. The message says the limit, and for the bytes what is left.                                     |
| `storage_full`     | Less than 64 MiB would be left on the disk.                                                                      |

Only what is shown counts for the limits, so removing always makes room.

`media.read` reads a file with the source `{ mission, file }`, also a hidden one,
so that a person can look before bringing it back. Its `version` is that of the
entry. It fails with `changed` for another one, and with `not_found` for a folder
and for a file that is gone from the disk.

The entity `mission` has `library`: how many `files` it shows, and when it last
changed, in `changedAt`. A new `changedAt` says that `missions.library` returns
something else. The `updatedAt` of the mission stays the same. While many files
come in, the entity is sent at most twice a second, and the last change always
arrives.

To add files, a client does this:

1. It reads `missions.library`. It leaves out what `isLeftOutOfLibrary` names when
   the person chose a whole folder. The path of each file then begins with the
   name of that folder, such as `site/img/logo.svg`.
2. It compares the number and the sizes with `limits` before it uploads anything,
   so that the person hears of a limit at once and not after 300 files.
3. It compares the paths, in NFC, with the list. When some are taken by files, it
   asks once whether to replace them, and sends `replace` for those.
4. It uploads one file with `attachments.upload` and `asFile`, calls
   `missions.libraryAdd`, and goes on with the next. That leaves the room for
   attachments free. For a whole folder it sends `fromFolder`: the server then
   returns a null `entry` for a file that is left out.

### Schedules

The server runs schedules even when no client is connected. A directory
`schedule` has a 22-character base64url id and only `enabled`, `nextDueAt`,
`updatedAt` and `lastRun` in its data. The last run is null or has an
`outcome` and `at` (when the server recorded it). Remove the entry on
`{ removed: true }`. An older cursor gets a reset after deletion.

- `schedules.create` takes a name (1 to 60 characters without controls),
  a nonblank prompt (up to 8,000 characters), `enabled`, `trigger` and
  `target`. It returns `{ schedule }` with the full definition. The server
  supplies the id, `createdBy`, `modeCap`, `createdAt`, `updatedAt`,
  `nextDueAt` and any `disabledReason`. Client creates are by a person
  with a null cap.
- `schedules.update` takes the id and one or more creation fields.
  With the optional `ifUpdatedAt`, the `updatedAt` that the client read, a schedule
  that changed since then gives `conflict` and stays as it is.
  `schedules.get` takes the id. Both return `{ schedule }`.
  Enabling or changing the trigger computes the next time from now.
  A disabled schedule or a completed one-time trigger has no next time.
- `schedules.runNow` takes the id and returns `{ run }` immediately. It
  works even when disabled, leaves the timer alone and fails with `busy`
  while a run of that schedule is starting.
- `schedules.runs` takes the id and optionally a run id `before` (exclusive)
  and a `limit` of 1 to 200 (default 50). It returns `{ runs, more }` in
  reverse insertion order. The server keeps the latest 200 runs and
  always protects unfinished ones. If all 200 are unfinished, the next
  occurrence waits for a finished row before the usual catch-up check.
  A timed occurrence stays claimed after its run leaves the history.
  A cursor from another schedule or a pruned run gives `not_found`.
- `schedules.delete` takes the id and returns `{}`. It deletes the history
  and drops waiting runs. A run already in progress finishes.

The machine allows 100 schedules, including disabled ones. Agents can
create up to 20 of those, with at most 5 per creating session. A create
beyond any limit fails with `limit_reached`.

Create and update refuse invalid fields, an unknown zone, a fixed worktree
branch or a subagent target with `invalid_params`. Enabling an expired
one-time schedule also gives `invalid_params`. A missing project, session
or schedule gives `not_found`. A new-session target uses the checks and
errors of `sessions.start`, including `agent_unavailable` and
`model_unavailable`.

A trigger has `kind: "time"` and a `time` with one of these kinds.
Times on the wire are milliseconds since the epoch.

- `once` takes `at`, one minute to 366 days ahead.
- `every` takes 15 to 10,080 whole `minutes`, counted from the last due time.
- `daily` takes 1 to 24 distinct local `times` in 24-hour `HH:MM` form,
  1 to 7 distinct `days` from `mon` to `sun`, and an IANA `zone` known to
  the server. Supply the client's zone by default. Leave at least 15
  minutes between selections, including around the week. A skipped time
  runs at the first minute after the gap, a repeated time at its first
  occurrence. Times resolving to the same instant run together once.

A target with `kind: "new"` takes the fields of `sessions.start`, except
that a worktree cannot set a fixed branch and its hint defaults to the
schedule name. The new session retains its `schedule` id after deletion.
An agent creator also appears as `startedBy` and limits the new session
to the lower of its saved and current permission modes. A target with
`kind: "self"` takes a top-level `session`. Archived sessions are skipped.
A missing session disables the schedule.

Where the feature `schedule-delivery` is in use, a `self` target takes an
optional `delivery`:

- `queue`: a running turn gets a queued follow-up, and the agent goes on
  with what it knows. This is what happens without the field.
- `steer`: the message joins the running turn. With no turn it starts one.
  It waits as with `queue` when the turn is being stopped or only compacts,
  when the agent has no `steer`, and while a question or a permission is
  open. A message that waited for this reason goes out after the turn, not
  after the answer.
- `fresh`: the message waits until nothing works in the session. While it
  waits for something other than a turn, such as a background command, the
  messages behind it in the queue go out first. Then the server starts the
  agent anew without a summary, as `sessions.switchAgent` with `giveSummary:
  false` does, and gives it the message. It leaves the new start out when
  the agent has had no message since the last one. A person who edits the
  waiting message or sends it at once makes it their own, for the agent that
  is there. When a new agent cannot be started, for example because its
  program is gone or it is turned off, the message is `held` in the queue
  and a notice says why.

The server never stores or returns `queue`: the field is then absent. An
update with a `self` target of the same session and without `delivery` keeps
the stored value, since an older client can send the target without knowing
the field. Send `queue` to go back to waiting. With another session, a
missing field means `queue`. Each run uses the value that the schedule had
when the run was claimed.

Archiving an agent creator disables those of its schedules that are
enabled and have a `nextDueAt`, with a `disabledReason` that says they
turn on again with the session. Every way to unarchive that session
enables exactly those again, counted from that moment. A schedule that
was disabled for another reason, or that a person switched on or off in
the meantime, keeps its state. Missed times leave no runs. A
`once` whose time has passed, or a schedule whose next time cannot be
worked out, stays disabled with a reason that says so.

An agent switch fails with `session_busy` while a scheduled delivery to
that session waits for a slot or starts. If delivery reaches the session
during a switch, the run records `failed` with reason `session_busy`.
While the server itself starts the agent anew for a `fresh` run, a message
to the session waits for that instead of failing.
The first message after a switch carries the pending handover even when
a schedule sends it.

Both targets produce a user item with `automatic: "schedule"` and the
schedule id as `automaticId`. An agent creator also appears in `from`.
Acceptance wakes a snoozed session, preserves its read mark and clears
a pending limit continuation and its count, even when queued.

Runs have `id`, `schedule`, `dueAt`, `startedAt`, `endedAt`, `manual`,
`outcome`, `session` and `reason`. The last two may be null. A `starting`
run has no end time. Up to four runs can start or deliver messages at
once. Acceptance gives `started` or `sent`. Other outcomes are `skipped`,
`failed`, `missed` (more than 12 hours late) and `interrupted` (a restart
during a start). Only one late occurrence runs after a gap.

#### Schedule checks

Use `script` only when both peers announce `schedule-checks`. An older
server can ignore it and send the prompt unconditionally. On create or
update, supply shell text of 1 to 16,384 Unicode code points without NUL
or lone surrogates. Omit it on update to keep it, or send null to remove
it. Full schedules can include `check`, either null or
`{ script, sha256, approved }`. The server hashes the exact UTF-8 bytes,
including line endings. Directory entries contain no check details.

A script runs from the moment the schedule has it, whoever made the
schedule. The server always sends `approved` as true. An older server
can send false: it skips timed runs and answers `runNow` with
`not_allowed` until the script is approved, so a client says that the
server needs an update. An older client can still send only `id`,
`approveScript: true` and `scriptSha256` (64 lowercase hex digits) to
`schedules.update`. That returns the schedule unchanged, or gives
`conflict` when the script has changed or is gone. Mixed edits or an
incomplete pair give `invalid_params`. Each run uses the script it had
when claimed.

An agent makes and changes its own schedules with `schedule_create`,
`schedule_update`, `schedule_run_now` and `schedule_delete`. In the modes
`ask` and `accept-edits` the server asks a person with an `approval`
request for each. In `auto` it asks when the action makes a script run:
creating one, changing it, its time or the switch that starts it, or
running it now. The request's `input` shows when it runs, where, the
whole script and the message. In `full-access` it does not ask.

The user's shell runs the text with `-c` in the project for a new session
or the session folder for a follow-up. It receives `WHALESHARK_SCHEDULE`
and `WHALESHARK_DUE_AT` (epoch milliseconds). Exit 0 sends the prompt
and a fenced report, even for empty output. Exit 1 records `no-work`
without a turn. Peers that did not announce `schedule-checks` see
`skipped` for that outcome in directory updates, resets and run history.
Other exits, a timeout at 60 seconds or more than 64 KiB
on either stream fail the run with `stage: "check"`. The reason can
include the end of stderr (up to 4 KiB within the 500-character reason).

Runs can include `checkMs` and `checkExit` (code or signal). For work,
`output` previews the first 2 KiB of the report and `outputCut` says
whether stdout was shortened for delivery. The report holds up to
16 KiB of scrubbed UTF-8 text. Its fences are longer than any run of
backticks in it.
