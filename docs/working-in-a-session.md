# Working in a session

A session is one conversation with an agent in a folder. It runs on the computer with the server.
You can close the app or turn off your phone, and the agent goes on.

On the web and desktop, if someone changes the name while you edit it, the current name appears
beside your draft when you try to save. Press **Enter** again to use your draft or **Escape** to
keep the current name.

When the work moves on, choose **Suggest a new name** beside **Rename** in the session menu.
The usual writer names the session from the latest messages in one small request, and **Undo**
puts the old name back.

To use a session in a script, choose **Copy session ID** in its menu. You can also right-click
its row on the desktop or press and hold the row on your phone. This copies just the ID, even if
the session is archived or the computer is offline. Keep track of which computer it belongs to.

## Compare models on one task

In **New session**, choose a connected computer and a Git folder with at least one commit.
Open the model picker and choose **Compare models**. If the computer does not offer this
option, update its server. Check two to four models, including models from different agents.
The current model starts checked when known. Favourites and search show the same checks.
On desktop, use the arrow keys and press Space or Enter to toggle a row. Choose **Done**.

Check the permission level and base branch. The computer fetches the base once if requested
and starts each model on its own branch in a new worktree at the same commit. Send a text
task without attachments. **Send and start another** also works on desktop. The box is
ready for another task with the same choices. **Use one model** restores the workspace choice.

Open each result by model to read its answer and inspect its changes. In the session list,
look for the same **Compare** code beside the original agent and model. These labels stay
with the sessions even if their titles change or you switch models.

If the connection drops, reconnect and choose **Check results**. If a session started but
its message failed, choose **Recover message** for that model and review the draft before
sending it. If a session could not start, restore the saved task into an empty box and
choose only the models that still need it. Use one model if only one failed.

## Choose how sessions are named

Open **Settings** → **Sessions** → **Titles and branch names**. In **Title instructions**,
try “Use short German titles without a full stop.” Press Enter for another line. On a computer,
click outside the field to save. On your phone, tap **Save**. Each field holds up to 2,000
UTF-8 bytes. If a change fails, you can correct the text and try again.

For a different style in one folder, open **Settings** → **Folders** and select the folder’s
name. Fill in **Title instructions**. On desktop, you can also edit this field on the folder
page or choose **Folder settings** from its menu to open the same field in Settings.
The folder’s instructions replace the computer’s. Clear the folder field to follow the
computer again. Clear both fields to go back to the usual titles.

The writer uses your instructions for the first message of a new session and when you choose
**Suggest a new name**. Saving instructions leaves existing titles alone, including names you
chose yourself. If the session’s agent can only name sessions on its own, choose a title writer
under **Written by**. Until then, the first words of your message stay as the title.

On desktop, **Git writing model** and **Clean-up model** follow **Written by** until you choose
another agent or a model on the saved connection. The Git choice covers commits, pull requests
and generated branch names. You can also choose it in **Git writing**. Use **Test** to send a
short sample and see which model responds. **Follow Written by** restores the link to the default.
Removing the connection or changing its kind or address resets choices that used it.

## Continue from the command line

On **New session**, choose the computer where you started the conversation. On your phone, tap
**Continue from the command line** below the message box. On the web and desktop, you can also
use the command palette. Search by title, tool or folder, or show only conversations in the
selected folder.

When you reopen the list, it shows the last results while it checks for changes. If the connection
drops, the list refreshes when you reconnect and keeps your place. A note below the list names
any tool that is signed out or whose conversations could not be read.

Choose a conversation to open it in its original folder. Whaleshark adds the folder if needed.
Whaleshark warns you if the conversation looks open in a terminal. If it cannot tell, it warns
you about conversations used in the last two minutes. Close the conversation in the terminal
first so both windows do not write to it. If another program blocks your message, close the
conversation there and press **Try again**.

When the conversation opens, you can type straight into the message box.

Messages show their original times when known. If a picture could not be brought over, you’ll
see “Image” in its place.

Whaleshark keeps the last model and thinking level when the tool reports them and still offers
them. If the model is gone, a message tells you that the default will be used. If the tool cannot
restore the choice when you send your first message, Whaleshark tells you and sends it with the
tool’s current settings. Permissions follow
your settings for new sessions in that folder. If the tool only offers more access, the
conversation stays closed.

For a long conversation, a line tells you where earlier messages were left out. Your next message
continues the original conversation. To open it again, look in **Sessions**.

## Ask

Press **New session**, choose a folder, write what you want, and press **Send**. Say what the result
should be and what must stay as it is.

For a question on its own, choose **No folder** at the end of the list. To keep the work in
a folder of your own, choose **Make it a folder** in the session menu and give it a name and a place.
OpenCode continues the same conversation there. Pi keeps each conversation in its original folder.

- On the desktop, Return sends the message and Shift+Return always starts a new line. To start a
  new line with Return, choose **Settings** → **Sessions** → **Return key** → **Starts a new line**
  and press Ctrl+Return (Cmd+Return on a Mac) to send.
- On Android, **Settings → Sessions → Return key** applies to a physical keyboard, including
  Enter on the number pad. Choose **Send message** (the default) or **Insert new line**.
  Shift+Return starts a new line. Ctrl+Return or Meta+Return sends, using the same choice as
  the button while the agent works. Return on the screen keyboard always starts a new line.
- On the web and desktop, press Ctrl+Shift+Enter, or choose **Send and start another** from the menu
  beside Send, to start the session and write the next message at once. The folder, agent and other
  choices stay for it. A row under the box says what became of each message. One that could not
  start waits there, also after you close the app, until you choose **Put back** or **Remove**.
- A message you did not send stays in the box, also after you close the app.
  On your phone, open **Sessions** and tap a session marked **Draft** to keep writing.
  If you were starting a new session, tap the first line of your message under **Unsent**
  at the top of the list. Each computer can have one such draft. The computer and folder
  filters apply here too. Search shows **Draft** on matching sessions, skips draft text
  and hides **Unsent** until you close search.
  The draft keeps its folder choice when you reconnect. If the folder was removed or
  **No folder** is no longer available, choose a folder before sending.
- On the web and desktop, press Up in an empty message box to bring back your last message with its
  files. Press Up again for the ones before it and Down for the newer ones. Change it and send it as
  a new message. The conversation stays as it is.
- Press **+**, then **Keep for later** to put the message and its files aside on this device.
  In **Kept messages**, press one to bring it back and keep what is in the box in its place, or
  remove one to make room when you have 20 in this session.
- When the computer is not connected, "Waiting for connection" stands above the box. You can still
  write and send. The message waits on your device and goes out once by itself when the computer is
  back, also after you close the app. Until then you can change or remove it. If you archive the
  session on another device, waiting messages and their files return to the box in order.
  On the web and desktop, they go before your unfinished draft. Files can be attached
  only while the computer is connected. On the phone, a message goes out in the background only while
  the app stays connected there. Otherwise it goes out when you open the app again.
- Start a word with `@` to find files and folders where the session works. In a project chat,
  you can also name a [thread](projects.md#threads-in-the-chat), including a title with spaces.
  Type a few letters to see matching conversations, other project folders on this computer,
  models and paths. Check the full path when two folders have the same name. Naming a folder
  leaves the agent’s permissions unchanged.
- Pick a session to add its title and the ID the agent can use to read it. **Attach** means
  a text copy of the conversation will go with your message. This is how you share a side
  chat or a session on a connected computer that isn’t linked to this one. The file includes
  questions and answers, leaving out thinking, tool records and attachment contents. Dismiss
  the list to cancel while the file is being prepared.
- To ask your agent to delegate, type a model name after `@`. Add a colon and part of the
  agent’s name to narrow the list, as in `@swift:helper`. Picking a model puts its name and
  both IDs in your message. Your own agent, model and thinking level stay the same.
- Type `#` for recent pull requests in this repository, with linked ones first. Try `#42`
  for a number, including a closed or merged request, or `#sidebar` to search by text.
  Pick a row to insert a link or the repository and number.
- In a new or existing session, tap or click a reference, or use Up and Down and press Enter
  or Tab. Escape or Android Back closes the list. You can edit the result before sending.
  Older servers can still find files, sessions, models, project folders and pull requests.
- On Android, available actions come first under `/`. Use `/model` for the model chooser,
  `/side` for a side chat, `/fork` for a new session from the latest answer you can copy, and
  `/compact` to see the compaction control. Only the command word leaves your draft.
- Type `/` at the start of a word to list skills, your saved prompts and the agent's commands.
  Keep typing to narrow the list. Some agents list their commands only after the first answer.
  When you pick a command, it goes first. Any quotes follow it, above the rest of your message.
- To use a skill by name, pick it from the `/` list or open **+ → Skills**. This puts `/name `
  in the message. Until Codex reports its enabled skills, the list shows installed skills.
  If a skill you invoke is unavailable, the message stops with an error. If you used **Send now**,
  the message stays in the queue until you decide what to do with it.
- To change the instructions for one message, type `:` at the start of a word and pick a skill,
  or choose **Insert as text** beside it in **+ → Skills**. Its instructions replace the word
  at the caret. Edit them and send when ready. The installed skill stays the same.
  This works only for skills the connected computer can read from a local file. With an older
  server, `:` is ordinary text and you can still use skills by name.
- Tap or click a skill, or use Up and Down to highlight one and Enter to choose it. Tab also
  works on the web and desktop. Escape closes the list. Enter never sends while the list or
  instructions are loading. If the instructions cannot be inserted, retry or dismiss the message.
- In **Settings → Sessions → Messages**, turn off **Show skills in slash suggestions** to keep
  saved prompts, agent commands and available app actions in the `/` list on this device. Skills stay available
  through **+ → Skills** and `:`.
- Press **+**, then **Attach files or images** to add a picture or a file.
  A message can have up to 100 attachments and 100 MiB in total. A file, including a video,
  can be up to 50 MiB. A picture can be up to 10 MiB and a recording up to 5 MiB. Older
  connections allow 10 attachments, 50 MiB together, 20 MiB per file and 5 MiB per picture.
  Some agents take less. The app can shrink a still picture of up to 50 MiB to fit. It leaves
  the original alone and keeps animations intact.
- On Android, open an existing session and use **+ → Camera**, **Photos** or **Files** even
  while disconnected. You can choose several photos or drag pictures from the adjacent window
  in split screen. Wait for **Saved on this phone**, then send with or without words. The message
  waits for the computer. You can edit it, remove it or undo removal. The app keeps private
  copies and uploads up to two files at a time. Reopen the app after closing it to resume delivery.
  A failed file stays in the box so you can retry it or remove it.
- On the web and desktop, four files upload at a time.
  If you reopen the app after an upload failed or stopped, remove the failed attachment before
  sending. To include the file, attach it again.
  You can also drop files anywhere on the conversation: on its messages, in the empty space or on the
  message box. A frame shows that they will be attached. In a project, the chat and the thread beside
  it each take their own. If a file cannot be attached, the reason is under the message box.
  On the desktop, drop files on a session in the sidebar to open it with the files in the message box.
- Press **+**, then **A folder on the computer** to name a folder outside the folder of the session.
  Only its path goes into the message, and the agent reads the folder where it is. Nothing is copied
  or added to Whaleshark. On the desktop, when the agent works on this computer, you can drop
  one folder by itself anywhere in the conversation. Drop it on a message, in empty space or on
  the message box to put its path into the draft. In a project, the chat and the thread beside
  it each take their own drops. The **New session** message box also takes a folder. If the agent
  works on another computer, use **+** to name a folder there. Outside the conversation, drop a
  folder on the sidebar to open **Add folder** with the path filled in. This works when you can
  add folders on this computer.
- A paste of more than 5,000 characters or more than 80 lines becomes a file called **Pasted text**
  if the agent takes files and there is room. Open it to read it or choose **Put in the message**,
  or paste straight into the box with Ctrl+Shift+V (Cmd+Shift+V on Mac).
- Press **+**, then **Saved prompts** to keep a text that you use often. It begins with what stands in
  the box. Press a prompt to put it into the box, where you can still change it. Under a message of
  your own, **Save as prompt** does the same. On the phone, press and hold the message for it. Your
  prompts are the same on all your devices.
- Press **Dictate** or Ctrl+Shift+D in the box you want to write in. You can speak in a new
  session, a conversation, a side chat, a written answer, a proof note or a comment on a changed
  line or a quote. On the desktop you can also dictate a note on a page you mark in the browser.
  The first time, you may be asked to download a speech model.
- On Android, you can dictate in an existing session while its computer is off. Open
  **Settings → Dictation and voice → Dictation**. Under **Dictate with**, choose **This phone**.
  Check that the phone is ready and allow microphone access. If offline speech is unavailable
  for the phone’s language, you can choose a computer model or cloud service here when connected.
- Tap the microphone to start and tap again to finish, or hold it while you speak and release
  to finish. Check and edit the words in the box. They stay in the draft until you press **Send**.
  While you see **Waiting for connection**, you can edit a waiting message or remove it and use
  **Undo**. Even if you reopen the app, the message goes to the same session when its computer
  reconnects.
- Bars above the box move with your voice. You can still type, paste, undo or move the cursor.
  The next words go at the cursor and replace any text you still have selected. The preview
  stays separate until the words are ready. If you correct a word, clean-up keeps your correction.
- **Clean-up by model** in **Settings → Dictation** starts off. Turn it on to follow spoken
  corrections across pauses. Say “Order four blue folders, no, I mean six blue folders” to get
  “Order six blue folders.” This works with an empty word list. On desktop, open **Advanced**
  to change the writer, save instructions or set a **Correction phrase** like “try again”.
  **Use built-in instructions** and **Clear phrase** restore the defaults. Changes apply to the
  next recording on the selected computer.
- Press the red square to stop and check the text. You can keep typing while the last words
  arrive. **Send** waits for them and sends the whole message once. **Add** and **Save** also
  wait when you press them in a comment. If nothing was heard or dictation fails, the box
  explains what happened and nothing is sent.
- Once all the words appear, **Skip** beside the spinner keeps them with your word-list changes.
  It completes a **Send**, **Add** or **Save** you already requested. Otherwise the text stays
  in the box. Clean-up takes up to 20 seconds. If the writer fails, the text stays as transcribed.
  Recordings over 4,000 characters and words you edit stay as they are.
- Press **Cancel dictation** or Escape to stop and take back this recording, even after pressing
  **Send**. Text you typed and corrections you made stay. Text replaced only by dictation comes
  back. In a comment, this first Escape leaves the comment open.
- To hide recording controls and disable the shortcut here, turn off **Enable dictation** in
  **Settings → Dictation** (**Settings → Dictation and voice → Dictation** on Android).
  This cancels any dictation in progress on this device. Turn it on again to use your previous
  choices. **Voice conversation** and **Read aloud** still work.
- In **Settings → Dictation**, choose the computer that recognises your speech. When you use
  the computer of the session, its own settings apply. Changes from the desktop or phone
  appear on both and take effect on the next recording.
- For a local model, leave **Spoken language** on **Automatic** or choose a language by name.
  A model that only knows English shows English. To keep French speech in French, choose
  a model that offers **French** and leave **Translate speech into English** off.
  To try a local translation, select **Whisper Small**, choose **French** and turn on
  **Translate speech into English** in **Advanced**. Check the result before sending:
  it can mishear a name or an unusual word.
- **Filter silence** shortens pauses and trims quiet edges. Turn it off to keep them.
  **Remove hesitation words** drops “um” and “uh” from English text. If the recogniser
  gives no language, Whaleshark looks for English words in the same sentence. Short or
  ambiguous phrases may keep their hesitations. Choose **English** for more consistent
  removal when speaking English. Both switches start on, work with cloud transcription
  too, and leave raw audio attachments alone.
- **Show words while speaking** starts on for models with live text. Turn it off to see just
  finished pieces. **Run the model on** starts on **Auto**. You can choose **GPU** or **CPU**.
- **Free model memory after** starts at 15 idle minutes. Choose immediately, 2, 5, 10 or
  15 minutes, 1 hour or never. **Unload now** frees memory when the model is idle.
  The next recording loads it from disk without another download.
- In your dictation word list, include punctuation in **Heard as** if the speech model writes it.
  For example, save `CPP` with `C++` under **Heard as** to turn `Use C++.` into `Use CPP.`
- On the desktop you can open another page while you speak. A bar at the top shows that Whaleshark
  listens and which session it writes to. Press **Go back** to see the text, or **Stop** when you are
  done. The text waits in its box until you send it.
- If a recording fails to upload, reconnect or make room in the message, then press **Try again**
  beside the recording. If the desktop app asks whether to close with an unsaved recording, press
  **Cancel** to keep it. This also stops a restart, including one for an update.
- If the model cannot hear a recording, press **Turn into text**. The words replace the recording
  when conversion finishes. If it stops partway through, you can try again without repeating words.
- Press **Voice conversation**, at the end of an empty message box, to talk and hear the answers. In a
  new session, the first thing you say starts it. In **Settings**, then **Read aloud**, choose what
  reads: a model on a computer, a cloud service, or this device's voice.
- If a question fails to load, Whaleshark tries again. If it still cannot load the question,
  you hear “Answer on screen.”
- If the connection drops while you send a spoken message, the conversation ends. When you
  reconnect, Whaleshark checks or retries the message. If the server refuses it, your words
  go back in the message box.

## Move a session to another folder

If you started in the wrong folder, wait for the agent to finish or stop it. Open the
session menu on the row or in the conversation and choose **Move to folder…**. On a
phone, press and hold a row for its menu. Search by name or path, then click or tap
another folder on the same computer. **Current** marks where you are.

On desktop, when sessions are grouped by folder, you can also drag one session onto
a folder heading. Dropping it opens the same picker with that folder highlighted.
Use the arrow keys to change the choice, Enter to move or Escape to cancel.

The next message runs in the new folder. The conversation, its history and your draft
stay together. All files stay behind, including the old worktree, its branch and any
uncommitted changes. You can’t detach a worktree that another session shares.

Choose **No folder** for a new, empty private folder. Moving from there to an existing
folder leaves your private files behind. To take those files into a new named folder,
choose **Make it a folder** instead.

## Give the agent a secret

In a new or existing conversation, choose **+** → **Add secret** or pick `/secret` from the
suggestions. Enter the value on one line and give it a name such as `BUILD_TOKEN`. The box shows
a green lock and the name. Write on either side of it or remove the reference before sending.

- **24 hours** is the default. Send up to eight temporary secrets with a message while connected
  and the agent is idle. The agent gets private files on the computer running the session.
  Access ends a day after the message is accepted, even across a server restart. The lock
  remains in the conversation. Before sending, the values are held in memory only. If you
  close the app, add them again. Temporary secrets cannot go in a queue, a scheduled message,
  a replacement or a message that steers a running agent. If the agent could not start,
  **Send again** cannot supply temporary values. Use **Add secret** in a new message instead.
- **Keep for this folder** saves a private variable immediately. The message shows a lock and
  `$BUILD_TOKEN`. Subsequent agent runs throughout that folder can use the variable. Removing
  the reference from the message leaves the saved variable in place. On Android, open the folder
  on the chosen computer and tap **Saved secrets** to remove or restore it. Remove a current
  variable before restoring an older value with the same name. Older servers support only
  the folder choice.

When you paste keys, put each on its own line, alone or after a name and an equals sign.
Review each recognised key above the box. For a duplicate name, keep the earlier value,
replace it or rename the new one. Choose **Protect all** to insert the references among
the other lines. If saving fails, correct the entry and try again before sending.

**Paste as is** asks for confirmation because the literal value can stay in the draft and
conversation. **Ctrl+Shift+V** or **Cmd+Shift+V** pastes plain text directly.

## Choose how much work to see

On your phone, open **Settings → Appearance → What to show**. On the desktop or web, open
**Settings → General → Conversations → What to show**. Each app remembers its own choice.
You can change it offline. The conversation you have open and earlier messages use it right away.

- **Minimal** keeps your messages, final answers and failed steps in view. You can still answer
  questions and approve work. On the phone, one line shows how long the agent has been working
  and its latest update.
- **Balanced** shows progress updates and groups related steps. This is the default.
- **Full** shows progress updates, tool calls and reasoning in order. Press a step to inspect
  its details or output.

Turn on **Fold earlier reports** beside **What to show** to keep the newest answer in view
when subagents or watched pull requests send several updates in a row. In **Balanced** and
**Minimal**, choose **2 earlier reports** (or the count shown) to read the earlier messages,
work and replies. Only short replies of up to 200 characters fold. Your own messages and their
answers stay in place. This setting starts off on each device. **Full** always shows the original
sequence.

In **Minimal**, press **Show steps** beside an answer to see the work for that turn, including
successful calls and reasoning. If the agent stops without answering, look for **Show steps** at
the end of the turn.

When the server records that your correction joined a running turn, the steps before and after
it open together. Older servers, earlier imports and some other sources lack that information.
**Minimal** then starts a new turn at each of your messages to keep the previous answer visible.
You may see an extra update and two **Show steps** controls around a correction.

On the phone you can also tap the activity line while the agent works. Close the sheet on the phone
or press **Hide steps** on the desktop to return to the shorter view.

## Find words in the conversation

Choose **Find in conversation** beside **Your messages** in the session menu.
On the desktop and web you can also press Ctrl+F or ⌘F, including while writing
a message. In a split view, click in the conversation you want first. Open Find
again to select the words you already typed. This needs a server that offers Find.

Type up to 200 characters. Spaces and punctuation count and letter case does
not matter. Find starts with the oldest match, even in an earlier day. The
counter shows your place among all the matches. For example, 2/5 means the
second of five. Press Enter or the down arrow to go forward, Shift+Enter or
the up arrow to go back. Both wrap around. The orange highlight is the current
match. Other matches are yellow. If loading stops, choose **Retry**.

Find includes sent messages, replies, code, questions and recorded answers,
reasoning and stored tool details. It can show matches in folded work without
changing your reading settings. A visual counts once for its current title or
stored page text. Find outlines its card and leaves content created while the
page runs out of the search. The current plan comes last.

Find stays in this conversation. It skips drafts, secret requests, attachment
contents, removed visuals and old versions. It does not open links or follow
subagents. Clear the field to remove matches. Close Find with **Close Find**,
Escape or Back on the phone. Your draft stays where you left it.

## Read a long answer

- The name of a file in an answer is a link when the file is in the folder. A name that several
  files share stays plain unless the answer also gives the path of one of them.
  If a link has an empty or unsupported destination, a file name in its caption can still
  open a file in the session folder.
  On the desktop and web, click the link or press **Enter** or **Space** to read the file in a dialog
  over the conversation. If the link names a line, the dialog highlights it. Press **Escape** or
  **Close** to return to the link, keeping your place in **Changes** or **Files**.
  Inside an HTML page the usual scrolling keys work, but **Escape** does not. Press **Tab** until you
  reach **Close file**, or click **Close**.
  Choose **Open in Files** to keep reading at the linked line in the side pane. Folder links open
  there directly. To open files there by default, go to **Settings → General → Conversations**
  and change **Open file links in** from **Dialog** to **Side pane**. This choice stays on this device.
- On desktop and web, click a GitHub commit link in an answer or press **Enter** to see its
  files and diffs under **Changes → Commits**. Choose the commit heading to return to the list.
  Commits available in the session’s checkout work offline without a GitHub sign-in. If the
  commit is missing or the server is too old, the link opens in the browser.
- A GitHub pull request link for the same repository opens in **Forge**, including on Android.
  Use **Back** to return to the conversation. Android asks before opening commit links and
  links to other repositories in the browser.
- To use the browser every time on desktop or web, go to **Settings → General → Conversations**
  and change **Open commit and pull request links in** to **Browser**. This takes effect right
  away on this device. For one link, use **Ctrl+click** or **Cmd+click**.
- A finished answer can also link to one file elsewhere on the session’s computer. The agent
  must give its full path in the text, in inline code or as a link destination. A path that
  appears only in a link’s caption does not count. The app reads the file only when you open
  the link. On Android, **Back** returns to the conversation.
  Older servers leave these names as text.
- **Read only · Outside the session folder** shows the full path. You can select it, copy text
  and read large files in parts. A line such as `:12` or `#L12` opens highlighted in **Raw**.
  For supported formats, switch between **Shown** and **Raw**. HTML pages up to 4 MiB open
  without scripts or linked resources, including pictures beside the page. Binary files such as
  PDFs have no preview here.
- This link cannot open a folder, search nearby files, edit the file or launch an editor.
  Network paths, symbolic links, Git’s private folder and server data are off limits.
- If the desktop app cannot open a web or email link, choose **Copy address** to paste it into
  another app.
- **Your message** takes you back to what you asked, when it has scrolled away.
  **Jump to latest** takes you to the end, and so does sending a message. If you’re reading older
  messages, new replies stay unread until you reach the end.
- On Android, turn on **Settings → Sessions → Open at my last message** to start with the
  last message you sent at the top and the answer below it. This takes effect the next time
  you open a session on this phone. A search result, a link or a saved reading position takes
  you straight there. If the phone can’t find your message, it shows the latest reply.
- Choose **Your messages** in the open session’s menu to find something you wrote. The newest
  20 come first, even if you’re reading an earlier part of the conversation. Choose **Show earlier
  messages** for another 20. Pick a message to go to it. On your phone, **Back** closes the list
  and keeps your place.
- In answers and Markdown files, `\(x^2\)` and `$x^2$` appear in a line. Put `\[x^2\]` or
  `$$x^2$$` on a line of its own for a centred formula. Select and copy a formula to get the
  original TeX, including its delimiters. You can include the words around it.
- Android draws common formulas locally, including powers, subscripts, fractions and square roots.
  An unfinished or unsupported formula stays as text. Swipe sideways on a wide formula or table
  to see the rest. Table columns fit their contents and longer text wraps. Code in a recognised
  language uses the colours of your theme. **Copy code** keeps the indentation.
- Under the last part of an answer you find **Copy**. On the desktop, point at that part to see it.
- On the desktop or web, **Copy table** at the bottom right copies a table for pasting into a
  spreadsheet or document. Text boxes get Markdown. Open **Copy table as** beside it to choose
  **Markdown**, **CSV**, **HTML** source, **Plain columns** for a fixed-width font or **Picture**
  for a PNG of the whole table, including columns out of sight.
- On Android, hold a word in a table and choose **Copy table** for Markdown or
  **Copy table as tab-separated cells** for a spreadsheet.

## Restart the agent

After installing a skill, choose **Restart agent** in the open session’s menu. On the desktop
you can also press **Ctrl+K** and search for **Restart agent**. Wait for confirmation, then send
your next message. The agent reads its settings again and continues the same conversation.
Your draft and queued messages stay in place.

You need a connection to the computer that runs the session. Answer open requests and wait for
the agent, its subagents on any computer, background work and moves to finish. If the session
or its project is archived, bring it back first. If the agent cannot resume the conversation,
the server leaves it open and you can keep talking to it. Older servers leave this choice out.

Choose **Start the agent anew** in the session menu to start fresh
with the next message, including one in the queue. Earlier messages stay above a line, and the
agent gets a summary only if you choose **Give it a summary**.

## Ask about a part of an answer

Select some words of an answer. On the phone, hold a word and pull the handles, also across
paragraphs. Above the words you find **Copy** and **Ask about this**. The second puts the words into the
message box as a small label. Add more if you want, write your question and send. The agent gets the
words as a quote above your question. Press the cross on a label to leave it out.

You can say something about each quote, for example "Why?" on one passage and "Make this shorter" on
another. On the desktop, a field opens at the words you selected. Write there and press Enter, or
leave it empty. The pencil on a label opens the field again. On the phone, tap a label and write
under **Comment**. Send whenever you like, also with an empty message box: one message goes out, with each
comment under its own quote.

On the phone you can also quote without selecting words. Under an answer, tap **Quote a part**, choose
a paragraph, an entry of a list, a block of code or a table, and tap **Add to message**.

Press a quote in your sent message to go back to the answer. Whaleshark loads earlier messages if
it needs to and marks the answer for a moment. This works in a side chat too.

You can also ask about words in the plan, a Markdown file once it has loaded in Files, a proof note
or a page the agent made. The quote tells the agent where the words came from, including the line
numbers for a file.

## Change what you asked

Every message of yours has a menu. On the desktop, point at the message and press **More**. On the
phone, hold the message. An entry that the agent cannot do is not there.

- **Edit and send again** puts the words and files back into the message box. Nothing changes until you
  send. Then the new message takes the place of the old one, and what came after it leaves the
  conversation. The files in the folder stay as they are.
- **Go back to here** takes the message and all after it out of the conversation. It brings the files in
  the folder back as they were then and puts your words and attachments back in the message box.
  If you switch to another agent that accepts those files, you can send them again. If files would
  change that the agent did not change itself, you see their names first.
- **New session from here** makes a copy that knows the conversation up to the answer. It works in the
  same folder. Running subagents keep working in the original session. The copy shows them as stopped.

If the agent is working, the first two stop it. After you went back, press **Undo** at the end of the
conversation to get everything back, also on another device. Undo is there until you send a new message or
switch agents. If the session is archived, unarchive it first.

Files come back only in a Git repository, for the newest 50 messages and for 30 days. Whaleshark never
touches your commits and branches, files that Git ignores, and files that look like keys. It keeps the
files inside the repository, so `git push --mirror` would send them along; a normal push does not.

Claude Code, Codex, OpenCode and Pi can do this. Other agents do not show it.

## Ask something on the side

A side chat lets you ask about a session while its agent goes on. It knows the conversation so far, and
the session never sees what you ask there. On the desktop, choose **Side chat** in the menu of the
session, or press Ctrl+Shift+S. You can also select some words and press **Ask in side chat**. On the
phone, pull the conversation up past its end and let go, or choose **Side chat** in the menu. For some
words, hold them and press **Side chat**.

- It can read the files and changes in the folder of the session, and change nothing. It leaves files
  that look like keys alone.
- If the connection drops as you send, the app checks whether the question arrived when it reconnects.
  If it did not arrive, it goes back in the box ahead of anything you typed since.
- **New side chat** starts a separate conversation. On the desktop, use **+** in the tools pane.
  Each chat has its own tab. Press **A** in that menu or Ctrl+Shift+S to return to your last chat.
  Selecting words in the main session starts a new draft. Selecting words in a side chat keeps you there.
- The session summary shows the newest three side chats and whether each is answering, finished,
  stopped, interrupted or failed. Choose a title to reopen it, or the remaining count to see them all.
  On the phone, tap **Side chats** above the message box or use the sheet menu to switch chats.
  Back returns to the list when you opened a chat there.
- Closing a tab or the sheet keeps every conversation you started. Chats appear on your other devices
  after the first question. Each device keeps its own drafts and last chat.
- To put a conversation away, choose **Archive side chat** and confirm its name. Use **Undo** or open
  the archived side chats and choose **Restore**. Your other chats stay where they are.
- It uses the model of the session, and its cost counts in **Usage**. In a long conversation, the first
  answer of Codex and Pi costs more. The side chat says so before you ask.
- Claude Code, Codex, OpenCode and Pi can do this. Other agents do not show it.

## Quick replies

When you choose **Send now** on the desktop, the agent gets your message right away. While it
works, a copy of the conversation can give a short **Quick reply** under your message. The copy
cannot use tools. Its answer stays out of the agent’s conversation and counts in **Usage**.

In **Settings → Agents**, choose an agent and turn **Quick replies while it works** on or off.
It starts on for Claude Code and OpenCode. It starts off for Codex and Pi because each copy reads
the whole conversation again, which can cost much more. With quick replies off, a line under a
waiting message shows what the agent is doing.

## Listen to an answer

On the phone, press **Read aloud** below an answer, beside **Copy** and **Share**. The first time,
**Settings**, then **Read aloud** opens, where you choose a voice.

- A bar at the top goes back, pauses, goes on to the next paragraph, changes the speed and stops.
- It goes on when you open another page, leave the app or lock the phone. The lock screen has the same
  buttons, and never shows what is read.
- It pauses for a call and for the sound of another app.
- It stays paused while you dictate. When you finish, press **Go on reading** to continue.
- A phone update waits for the reading to finish. If it is paused, resume it or press **Stop reading**.
- Code is left out, unless you turn off **Skip code blocks** in the settings.

## Work with Pi extensions

Pi can show short progress messages just above the message box. A question in that space
takes priority. The latest progress returns when the question closes. These messages last
only while Pi is running.

For a confirmation, read the message and choose **Yes** or **No**. For a list, choose an
option. On the desktop, focus the question and press **Alt+1** through **Alt+9** to select
by position. For a text field, type your answer or choose **Send empty answer**. **Dismiss**
cancels the question. In an editor you can change the supplied text, including line breaks.
Answer on either device and the question closes on both.

On the desktop, open **Effort** to turn on **Fast mode** when Pi offers it. On the phone,
open the model picker and look beside the thinking setting.
Faster answers may cost more. Normal speed is the default. Changing effort keeps your
speed choice. Switching to a model without Fast mode turns it off.

## Answer the agent

Sometimes a session needs you. It waits until you answer. On the desktop the request is a card in the
conversation. Press its title to fold it. When you scroll away from it, a button above the message box
takes you back.

On the web and desktop, you can finish answering on the same device after you reopen the app.
It keeps completed uploads with each answer. If a file expires, remove it and attach it again.
It also keeps what you wrote in **What to do instead** for a single request. Instructions for a group
of files, approval settings and file ticks start over. If the questions change or the request ends
elsewhere, look for your writing and files in the message box.
Secrets are never saved.

After your answer you see how many other sessions need you, for example **2 more need you · Next**,
above the message box. Press it to open the next one, also when that is on another computer.
What you can see on the page already is not counted, such as a card in the chat of a project.
It goes away when you write or leave the session.

- **Approval:** the agent wants to run a command or change a file. The title says in one sentence what
  will happen, for example "Push the branch fix-sign-in to GitHub?". The whole command is below it.
  When the title is "Run this command?", Whaleshark is not sure what the command does, so read it.
  Then press **Allow** or **Deny**. The line above the buttons sets how far your yes
  reaches, if the agent offers more than this one time. If you write or say what to do instead, the
  button becomes **Send**: the agent does not do it, and gets your words. Files
  that the agent wants to read, or edit, at the same time are one approval with a tick for each.
  Remove the tick of a file to refuse it. Each command keeps an approval of its own.
  While background work waits for approval, other commands can keep running. Their timers keep counting.
- **Question:** choose an answer or write your own, then press **Send answer**, or **Send answers** when
  there are several. In a project, one press on a choice is the answer.
  If you need to pick a certain number of choices, the question says how many.
  You can send once you have the right number. A written answer counts as one choice.
  If the agent takes attachments, you can add a picture or file to each written
  answer. Paste it, drop it or use the paperclip, or tap **+** on the phone to pick a file or take a photo.
  On the web and desktop, you can answer different questions in two windows on the same device.
  After you reopen the app, both answers are there. If you answer on another device, your unsent writing and
  files go into the message box when you reconnect.
  **Dismiss** lets the agent go on without one.
- **Secret:** the agent needs a password or key. Press **Provide** or **Decline**.

### Remember an approval for a folder

**How far this reaches** starts with the shortest choice on every card. To let the same agent
repeat a command in future sessions, choose **In this folder, including future sessions**.
Check the full command, rule and folder path, then press **Allow in this folder**.
Changing the choice alone does nothing. Whaleshark saves the rule after the turn finishes
successfully. A session approval lasts only in that session.

For example, `npm test` covers exactly that command. Adding an argument asks again.
`ls *` covers one `ls` command with ordinary arguments, such as `ls -la` or `ls src`.
A pipeline such as `ls | sort` still needs an answer. Some external tools also let you
approve the exact inputs shown for the same account. Another folder, checkout, agent or
computer needs its own approval.

On your phone or desktop, open **Settings → Sessions → Folder approvals** on the computer
that runs the session. You can also open **Folder approvals** in a folder’s settings to start
with that folder selected. Check the path if two folders have the same name.
Press **Revoke** to make the agent ask next time, even in a running session.
To take back several approvals, filter the list, press **Revoke all shown** and check the
count and folder before confirming. Work already allowed continues.

## When the agent fails

The end of the conversation says why the agent stopped. **Details** has the words of the error itself.

- **Try again** carries on where the agent stopped. To use another model, choose it in the message box
  first.
- **Go on then** appears when a usage limit stopped the agent and Whaleshark knows when the limit
  ends. The session goes on by itself a minute later. You can press **Undo** or write a message
  any time before it starts.

## Steer, queue and stop

You can write while the agent works. **Stop** is available only while connected. On the phone it
stays beside Send while you write, and pressing it keeps your words.
Here is what Send does by default.

| What you want                      | Desktop      | Phone                                      |
| ---------------------------------- | ------------ | ------------------------------------------ |
| Correct it now                     | **Send now** | **Send now**                               |
| Send a message when it is finished | Alt+Enter    | Hold **Send now**, then **Send when done** |
| Stop it                            | **Stop**     | **Stop**                                   |

After **Stop**, leave the message box empty and press the play button **Resume** to send
“Continue where you stopped.” in the same session. Waiting messages keep their order. To give
different instructions, write them in the box. Clear the box to bring **Resume** back.

If a restart interrupted the agent, look for **Interrupted** and the explanation in the
conversation. If the agent has already started again, there’s nothing to press. Otherwise,
**Resume** is available once you’re connected. A paused project has its own controls.

In **Settings → Sessions → Messages while the agent works**, choose **Wait for the end** or
**Tell it at once** for Send and its keyboard shortcut. For the other choice, press Alt+Enter or
hold Send on the phone. The same setting applies to line comments and proof reviews. On the web
and desktop, it also applies to spoken messages.

A message you send right after another one is treated the same way, as the agent has begun with the
first one.

Choose **Send and go to next** from the menu beside Send (hold Send on the phone). When Return
sends, you can also press Ctrl+Shift+Enter. This opens the first request in list order across
connected computers, or the first unread answer if no request waits. You stay here if nothing
waits, the send fails or the message waits for a connection. On **New session**, the same key sends
the message and lets you begin the next one.

If someone changes a waiting message while you edit it, **Save** keeps your work open.
Compare the updated message above your edit. Choose **Replace** on the web or desktop, or
tap **Save** again on the phone, to put your version in the queue.

Some agents cannot be corrected while they work. The button then says **Send when done**.

If Pi reaches the model's output limit, you can still read the partial reply. Queued messages
wait until a turn finishes successfully.

Messages that wait are rows above the message box. If a row says **Delivery uncertain**, the
correction may already have arrived. It stays there until you choose **Send now** to try again
or remove it.

- Press a row to change its text. It keeps its place.
- **Send now** gives it to the agent at once. It is missing while an agent works that cannot be corrected.
  On the desktop, a line above the rows then tells you so, and **Stop and send** stops the agent and
  sends that message at once. What the agent has done so far stays.
- The cross removes it. The row then says **Removed** and offers **Undo** for a few seconds.
  If you remove a message while offline, later messages in that session wait until you press
  **Undo** or the offer ends.
- To change the order, drag the handle of a row on the desktop, or hold a row on the phone and move it.

You cannot change or send a report or a question of a subagent, or of a session that the agent started,
that waits there. You can only move or remove it.

## See where a session stands

On the desktop and in a browser, **Session summary** at the top shows or hides the card beside the
conversation. In a small window it opens the same card over the page. Press a line to open what it
names, such as the files, changes or linked pull requests.

Right-click the card or go to **Settings → General → Look → Session summary** to choose the details
you want. You can add the to-do list, usage limits, context usage and computer readings. Checked items
appear when the session has something to show. If you hide everything, press **Choose contents**.
Right-click a computer name or folder path to copy it.

Drag a handle on the left to move a row within its section or move the whole section. With the
keyboard, **Tab** to a handle, press **Space** to pick it up, use **Up** or **Down** to move it and
press **Space** again to drop it. **Escape** cancels. Your layout applies to all sessions on this
device. **Restore defaults** in either menu restores both the original order and the checked items.

The to-do list changes only when an update succeeds. Switching agents clears the list.

## Follow a subagent's work

On the desktop, open **Subagents** from **Tools pane** or press **S** in the tools chooser. On the
phone, choose **Subagents** in the session menu. You can also press a subagent in the conversation.
Requests that need you come first in the list, followed by running work. Expand **Finished** for
earlier answers. **Look further back** searches older parts of the conversation.

When the agent runs a subagent internally, its entry is read-only. Open **Assignment** for what it
was asked and **Steps** for the latest 64 tool calls in the order they started. The answer follows
the steps. The entry says when earlier steps were omitted or the report was cut short. Some agents
and older sessions provide only a short description, progress or a report.

A subagent with its own session appears once in the list and summary. Open its session to read the
conversation and send a message, even on another connected computer. The parent keeps an entry for
each turn. On a phone with an older server, **Open its session** appears only when one session
matches. If several match, choose one from the list.

When the agent waits for subagents or they carry on after its reply, a line above the message box
shows who is still working. Press the count or **Details** for the list. **Stop** on that line asks
each of those subagents that can be stopped to finish now. To stop just one, use **Stop** beside it
in the list. If a stop fails, the entry stays visible. Stopping the whole session is a separate
action. Changes already made stay in place.

Use **Hide from list** in a finished entry's menu, or press and hold the entry on the phone. Confirm
to remove it from the list and summary on this device. The conversation, answers, sessions and files
stay where they are. Choose **Show hidden** and **Restore** to bring an entry back. A subagent that
starts running again comes back automatically.

If a Codex subagent keeps working after the reply, it appears in the background list. A server
update waits for it to finish unless you choose **Update now**.

## When an agent starts a session for you

You can ask an agent to start a session, for example in another project. That session is yours: it stands
in your list, and you can read it, write in it, move it and archive it like any other.

When the work ends, its result comes back to the session that started it, and the agent there goes on
with it. If that agent is busy, the result waits above the message box. The message names the session,
and pressing the name opens it. The agent also hears when the work failed or was stopped, and may answer
an ordinary question. You can answer it too, and the first answer counts. Permissions, secrets and
questions meant only for you always wait for you.

What you write in the started session stays between you and that session. Only the work that the other
agent asked for is reported back.

If the starting session has more permissions than the one it started, or is archived, it shows a notice
and its agent does not go on by itself.

## See what changed

On the desktop, open **Tools pane → Changes**. On the phone, open **Changes** in the session
menu. Tap a file name to fold it. A changed picture in **Not committed** shows before and after.

**Last turn** follows the newest answer. **Choose turn** lists turns by number and local time,
newest first. Pick one to keep reviewing it while the agent works. On the phone you can also tap
the changes below an answer. While a turn is running or its files are being saved, the comparison
updates on its own.

Each file shows the difference from the start to the end of that turn. This includes work done
by commands and work already committed. Earlier edits and files changed back to their original
contents stay out. A pull, merge or rebase can bring in other people's work. Where possible the
comparison leaves that out and shows further local edits. A notice says when the two could not
be separated. **Uncertain origin** means someone else may have changed the file during the turn,
including another session working in the same folder.

The server keeps comparisons for the most recent 50 turns for up to 30 days. It skips ignored
files, likely secrets, submodules and new files over 50 MiB. A comparison shows up to 500 files.
When the comparison is unavailable, reported edits may still be available. Those edits can miss
changes made by commands. Older servers only have the reported edits.

**Not committed** shows the current working files. On desktop, **This session** lists edits the
agent reported, and **Against base branch** compares your branch with its base.

If the folder is outside a Git repository, press **Start Git here** in **Changes** or in the folder’s
settings. Your files appear as new, and you can use a worktree once you make the first commit.

For a long list of changed files, press **Show more** to read the next files. **Not committed**
refreshes the pages you opened when you return to the window. If the refresh fails, the list may
be out of date. Press **Try again** to update it.

Choose **Commits** to see the commits since the base branch, 50 at a time, with new commits
appearing at the top as the agent works. Pick one to see what it changed, compared with its first
parent for a merge.

On the desktop, press **Ctrl+F** (**Cmd+F** on Mac) in **Changes** to find words in all the listed
diffs, even in folded files. Choose **Match case** to use capitals as typed, press **Return** or
**Shift+Return** to go forwards or back, and **Escape** to close.

In a changed line, the words that changed stand out, and a sign says whether the line was added (**+**)
or removed (**−**). If red and green are hard to tell apart, choose **Blue and orange** for **Added and
removed lines** in **Settings → General → Changes**, or in **Settings → Appearance** on the phone.

The same place has **How files start**. With **Automatic**, files start open, and the phone folds those
above 1,000 lines. Choose **Open** or **Folded** to start all of them that way. Files you marked as seen
stay folded, and a file that you open or fold yourself stays as you left it.

On the desktop, press **Ignore whitespace** in **Not committed**, **Against base branch** or a commit to
leave out changes to spaces and line ends. Files where nothing else changed are hidden, and a line says
how many. **Show them** brings them back. Comments you wrote on a hidden file still wait and are still
sent.

When you have read a file, mark it as **Seen**: it
folds, and it opens again by itself when it changes. These marks stay on the device you set them on.
Tabs in the same browser and windows in the same desktop app share these marks.
If a diff fails to load, the mark disappears and **Try again** stays visible even when the file is
folded. The mark returns if the diff is unchanged.

You can comment on code in **Changes** or in **Files**, even if the agent has never changed that
file. In Files, wait for the text to finish loading. Choose **Raw** if you see a preview.

- On the desktop, click a line number, then Shift-click another number to select both lines and
  everything between them. You can also focus a number and press Enter or Space. Hold Shift to
  extend. In Changes, the first click opens the editor and extending keeps what you wrote.
- On the phone, tap a line to comment, or hold the first line, scroll if needed and tap the last.
  In Files, use the line numbers so you can still select and copy words.

Either end can come first. In Changes, stay on one side of a single block in the same file and
staged or unstaged section. Press Escape or go Back to clear a selection.

Choose **Quote** to put the code and its location in the message box. Choose **Comment** to write
or dictate a note and press **Add**. In Changes the note waits below its last line. Open the
comments list in either view to review, edit or remove a note. **Undo** brings it back for eight
seconds. If the lines change, the note keeps the original code.

**Send comments** sends all waiting comments together, including their paths, line numbers and
code. You can send them without typing anything else. **Add to message** puts them above the
message box so you can review them, remove them or write more before sending. On the phone you
can also find **Add to message** in the Changes menu.

On the desktop and in the browser, comments name files from the session folder. Files outside that
folder use their full path.

Waiting comments stay on this device when you close the app. On the desktop and in the browser,
unfinished comments and edits reopen one at a time. Finish or cancel one to see the next.
Keys are hidden in saved text.
If the connection drops while you send, you can retry even after reopening the app on that device.
With a server that supports retries, unchanged comments arrive only once.
The desktop remembers whether long lines wrap.

## Find a file, or words in one

Open **Files** in the tools pane, or on the phone in the menu of the session. It shows the whole
folder, and a changed or new file says so. Type in the field at the top: files with that name come
first, then the lines that hold those words. The choices **Match case** and **Regular expression**
appear once you type, and count for the words only. On the phone they are behind the button in the
field. To look inside files for a single character on the phone, press **Search** on the keyboard.

While **Files** is open, search results update when a turn ends. On the web and desktop, they
also update when you return to the window. Choose **Files: Refresh** there to update them at any time.

If you see **Not every file was searched**, some file names may be missing from the results.
If Files cannot search file names, press **Try again** to search the names again. Matching lines
stay on screen.

For Markdown, HTML, CSV, TSV and SVG, choose **Shown** or **Raw** at the top of the file. Files
remembers your choice for each kind, opens a line in **Raw** and shows up to 2,000 rows and 100
columns in a table, with the first row kept in sight.

In a **Shown** CSV or TSV file on the desktop or web, drag through cells in reading order and
press **Ctrl+C** or **Cmd+C**. Pasting into a spreadsheet keeps the columns aligned. Include the
header in your selection to copy it too. Inside one cell you can copy just a few words.
On Android, **Copy table as tab-separated cells** includes the header and rows out of sight.
If the preview is incomplete, the button says it copies only the displayed rows and columns.

An HTML file is shown as a page of up to 4 MiB. The page runs no script and loads nothing, so
pictures and styles from other files are missing, and a line above it says so. Its links lead only to
places on the same page. When the file changes, the page is drawn again by itself.

**Copy contents** copies the whole file, next to **Copy path**.

A large file shows its beginning and says how large it is. **Load all** loads the rest, which you can
stop and go on with later. On mobile data the phone says so first, with the amount. On the web and
desktop, Ctrl+End (Cmd+Down on a Mac) goes to the last line.

## Read a PDF

Choose a PDF in **Files**, follow a file name or link in an answer, or open a PDF on a message you
sent earlier. An attachment opens the copy you sent, even if the session folder has a file with the
same name. On desktop and web, choose **Open in Files** in a linked file’s dialog to move it to
the side pane. Close the dialog or go Back on the phone to return to the message.

Scroll through the pages or use the arrows beside the page count. On the phone, pinch to zoom.
On desktop and web, use **Zoom in** or **Zoom out** and press the percentage to fit the width again.

On desktop and web, click in the PDF and press Ctrl+F (Cmd+F on a Mac). Type a few words to
search all pages, even ones you haven’t seen yet. Enter goes to the next match and Shift+Enter
goes to the previous one. Both wrap around. Escape closes the search. A scanned picture of text
needs a text layer for search to find words.

If the PDF needs a password, enter it and choose **Unlock**. The password stays on this device
and you’ll need it again when you reopen the file. **Save** gives you the original PDF, still
protected if it needed a password. You can save even if the file won’t open. If it changed while
you were reading, choose **Reload** to open the new copy.

## Save, copy or open a file elsewhere

On desktop and web, right-click a file link, a sent attachment, a picture or a player, or focus
it and press Shift+F10. You can also use **File actions** beside the controls and at the top of
a file in **Files**. Escape closes the menu.

- **Save as…** saves the whole original file, even if the preview is missing or shows only the
  beginning. It also works on files and recordings in earlier messages. In a browser the download
  follows your browser settings.
- On desktop, **Copy file** lets you paste the file into a folder or attach it to an email.
  **Copy contents** copies text and **Copy picture** copies pixels. Use **Copy file** to keep
  the original format and animation. On Linux, **Copy file** needs Python 3 and GTK 3 with
  X11 or XWayland.
- **Copy path** starts at the session folder. **Copy full path** includes the folder on the
  computer holding the file, including a worktree when the session uses one. A sent attachment
  has **Copy filename**. For a picture or recording on the web, **Copy web address** copies
  its link without downloading it.
- For a local file the desktop can reach, **Show in folder** reveals the original. **Open in
  editor** asks you to choose an editor application. Changes you save there affect the session’s
  file. A picture from the session folder also has **Open in Files**.

For a file on another computer, check the computer name before starting. **Stop** cancels
the transfer. Editing a saved or pasted copy changes only that copy.

## Commit, push and open a pull request

If the folder has no remote, press **Put on GitHub** and choose an owner and a name. The repository is private unless you choose **Public**, which lets everyone read all the files and their history.

On the desktop, open **Git** in the tools pane. The message is written for you when you open it. Change
it if you like: what you typed stays. The button with the wand writes it again, and **Undo** brings your
own text back.

On either device, changing which files go into the commit updates the suggested message. If you
edited the message, your text stays. If the staged files change on another device, review the files
again before you commit or publish. Nothing is pushed when this check stops a commit.

**Push** sends commits to the branch with the same name on your push remote. If you pull from
another branch or push to a fork, you can still be ahead of the branch you pull from after a push.
If someone else pushed to your branch, bring their commits into your branch before opening a PR.

To have these texts written your way, open **Settings**, then **Commits and PRs**, on either device.
Choose **Conventional Commits**, or choose **Your rules** and write them, such as "Start every title with
the ticket number". The page of a folder has the same choice for that folder alone, and what you choose
there comes first. You can still change each text before it is used.

On either device, press **Stop** during a push, pull or fetch, even during the push after a commit.
Git shows what the remote took or where the pull left the folder, without undoing anything.

1. Press **Commit and push**. All changes go in, or only the staged files when you staged some.
2. The button becomes **Open a PR**. The title and the description are written for you too.
3. The pull request then stands there with its checks.

An agent can ask to push your current branch before opening or reusing a pull request.
Its `pull_request_create` tool does this only with `push: true`. It sends the last commit and
leaves staged and unstaged changes alone.

Git can run a repository script called `pre-push` on the computer hosting your session.
In **Ask for everything**, **Accept edits** and **Auto**, you decide each time the tool would run one,
even in a trusted folder. Check the branch, remote name and script paths on desktop or phone.
**Allow** applies to this push only. **Do not push** declines it. Answer on either device
and the question closes on both. **Stop** cancels a pending question. In **Full access**,
Git runs the script without asking.

Git can also run a command from its settings before a push. The card can only show script paths.
If such a command is active, the tool stops before pushing in the three modes that require approval.
In **Full access**, Git runs configured commands too.

If the branch, commit, destination or script changes while you decide, the agent must try again.
A script can stop the push. If the push succeeds but the pull request fails, the branch stays
on the remote and the agent is told what happened.

If the repository has a pull request template, the suggested description fills it in. Turn this off with
**Use the repository's template** in the same settings.

**Leave out agent credit**, also there, takes lines that credit an agent out of the message when
Whaleshark merges or squashes a pull request. People who are named in the message stay. The commits
themselves do not change, so a rebase keeps them as they are, and so does everything already in a branch.

The arrow beside the button has the other ways: only commit, commit on a new branch, do all of it in one
go, or choose files. **Commit on a new branch** makes a branch named after the first line of the message and commits
there. The branch you were on stays as it was, and nothing is pushed. If the session works on the main
branch, the button says so, and **Start a branch** moves the changes to a new branch first.

On either device, a grey entry in these menus says why it cannot be used.

While **Conflicts** lists any files, **Stage all** and **Unstage all** are unavailable.
Resolve each conflict and stage that file with its **+** button.

If another device switches branches or makes a commit while this view is open, your commit stops.
Refresh and check the branch and files before trying again.

Press the branch name in **Git**, or in **Changes** on the phone, to filter and switch branches.
If Git would overwrite your work, the list shows which files are in the way.

A new file that most likely holds a secret, such as `.env` or a private key, is left out of a commit of all
files, and is not read for the text. The page says so. Press **Include** to take it in, or stage it by hand.

### From the phone

1. In the menu of the session, choose **Changes**. The text of the commit is written for you. Change
   it if you like. The wand writes it again.
2. Press **Commit and push**. On the main branch the button says so, and **Start a branch** moves the
   changes to a new branch first.
3. The button then offers **Open a PR**. After that the PR stands there with its checks.

The arrow beside the button lets you commit, use **Commit on a new branch**, which does not push, do it all
in one go, or **Choose files**. If you staged
changes, only those files are checked. Changing another file’s checkbox keeps the staged version. To use the
version on disk, uncheck the file and check it again, or choose **Commit all files**.
After you choose, newly changed files stay unchecked and say **New since you chose**.

If you keep part of a file staged and choose other files, write the commit message yourself.
The PR suggestion leaves out uncommitted changes in this case.

A file left out because it likely holds a secret stands below the button, with **Include**.

**Fetch**, **Pull** and **Push** are in the menu of that page too. If files are in conflict, **Ask the
agent** puts a request into the message box.

### Keep the default branch up to date

If you work in separate worktrees, the server can keep your main folder ready for your return.
Open **Settings → Commits and PRs → Default branch** and turn on **Keep the default branch up to date**.
The switch is off by default on each computer. On the folder page, choose **On**, **Off** or **Use computer setting**.
Only the last choice follows later changes to that computer’s switch.

About every 30 seconds, even with both apps closed, the server checks the remote for the branch
your trusted main folder follows. It can advance the default branch without making a merge commit.
It leaves other branches and linked worktrees alone. You can keep working in a separate worktree.

Look under the folder choice to see how far behind you are and what stopped the update. Even one
untracked file or an agent working in a subfolder puts it on hold. Once the folder is clean and
idle, the server tries again. If Git cannot sign in, check your access to the remote on that computer.

## Play sound and video

Press **Play** in **Files**, on an attachment or under a file the agent names. You can move along
the line while the file loads, even from another computer, or save it if your device cannot play it.

## Look at pictures

A session shows the pictures you sent and the pictures from your folder that the agent puts in an
answer. PNG, JPEG, GIF and WebP pictures of up to 10 MB are shown. A picture from the web stays a
link, because loading it would tell the website that you read the message.

On the desktop, press a picture to see it over the whole window. There you can zoom, go to the next
one of the same message with the arrow keys, and save it.

**Files** shows picture files too. The phone also shows them in the changes, where a GIF does not move.
Press a picture on the phone to open it. Pinch or press twice to zoom, and swipe for the next one of
the same message. You can share it or save it to the phone.

Press **Copy picture** to paste the picture into another app. On the phone, open it first.

## Look at what the agent built

When an agent has built something that you can see, its reply can show a card with its recommendation.
The card holds a video, a picture, a picture before the change and one after it, or a prototype to try.
You can also ask for one. The desktop app and the phone app both show the cards.

1. Press the card. What the agent built opens over the whole window.
2. Press the place that should be different, and type or say what you want there. Each note has a number,
   on the picture and in the list. Press it to change it, or remove it. A prototype works as you try it.
   Choose **Mark it** to mark a place on it. When you edit an earlier note on the phone, you see the screen
   you marked. Close the note to return to the live prototype. Prototypes do not open in a plain browser.
   A video stops where you press it, and each note remembers its moment.
3. Press **Send my notes**. The agent gets them as one message, with a picture of each marked place when
   it can take pictures. After reconnecting, Whaleshark waits to check this. If the check fails, your
   notes stay open. Press **Send my notes** to try again. If nothing should change, press **Take it**.

Your unsent notes and the pictures you marked stay on this device when you close the app.
Open the card again to finish your review.

If the connection drops while you send, try again in the same review. With a server that supports
retries, the agent gets your reply once. Changing your notes sends a new message.

A video shows the screen of an Android device or a page in **Browser** while the agent uses it,
for at most 3 minutes. What the agent says about it is below the picture.
The button at the end of the line of time reads it aloud with your voice for **Read aloud**,
and the video waits for a sentence that takes longer.

Notes that you have not sent stay while the window is open. The pictures and videos stay on the computer of the
session and are deleted with it. When all of them take more than 2 GiB, the oldest are removed first.

### Try a page with the agent

With a desktop app connected, the agent can open a local HTTP or HTTPS page on the session’s
computer, such as `http://localhost:3000`. In modes that ask first, you see the address before it opens.
If the page needs forwarding, Browser opens a port on your desktop. Programs running under
other accounts on that computer can also use the port while it is open.
Choose **Show in Browser** in the conversation to see **Agent page**. It has its own cookies
and storage. The agent can read, use and film it. To give it access to **Your page**, use
**Share with agent**.

Try asking “Open the local shop, add a mug to the cart and show me the result.” The agent can
take a picture of the visible part of **Agent page** at its current size and colour. Browser covers
private fields and leaves out the app’s controls and overlays. The picture goes to the agent.
If your permissions require approval, you can decline the picture separately. Open the proof
card on desktop or phone to see it full size, even after the page closes.

**Agent browser access** is on by default. In Settings, choose the session’s computer and look
beside the local server settings. You can also choose a different value in a folder’s settings.
That choice applies to its worktrees on this computer. **Use computer setting** restores the
default. Changes apply when the agent next starts. Turning access off also prevents the agent
from using a page you share or starting a browser recording. You can change this on your phone
without connecting a desktop. Taking pictures needs a connected, up-to-date desktop app.

Press **Stop** to keep the page for yourself. A later preview opens in a separate tab.
Close a page to clear its storage. Each time you stop access or close an agent page, the agent
must wait for your next message before opening another, even if you reconnect. Pages stay open between replies
and close when you archive the session. The phone shows the notices
when the agent opens a page and when its access ends.

On the computer, open **Page size and colour** in the browser bar to try a phone, a tablet or your
own size, turn the page on its side or see it in light or dark. The page shrinks to fit, and the agent
sees the size and colours you chose until you close the tab.

In **Browser** on the desktop, choose **Point at something** on your page or the agent’s page.
Use **Pick** to select several things without pressing the buttons or following links. Drag with
**Box** to select what fits inside, or to mark an empty gap. Use **Draw** to sketch on the page.
**Erase** removes one mark at a time. **Undo** brings it back.

Write one note for all the marks. Drag the handle to move the note out of the way. **Style** shows
the selected elements’ values. **Mixed** means they differ. Try a font size of 40 to see both
buttons with larger lettering. If an edit moves a button out of view, its outline disappears but
the note keeps the change. Reset a row to restore each element’s own value. The preview ends when
you leave the page, cancel or attach the picture. Your project files stay as they were.

Press Enter to **Add to message**, Shift+Enter for a new line or Escape to cancel. During dictation,
Escape stops dictation first. If you switch tools or lose the connection, you can finish the note
on the saved picture. If the agent’s page closes, choose **Picture note** in **Browser**.

The picture shows the visible page with your marks and proposed styles. Open its chip to check the
picture, title, note and counts before sending. The agent also gets the page address without its query
or fragment, the places you marked and the original and proposed style values. Remove the chip to
remove its note too. Adding a picture leaves the rest of your draft in place and waits for **Send**.

The agent can film a page you opened only while you share it for use.
Everything on the page is in the film, and nothing else of the app or of your screen. While it films, the
browser says **Recording** in red. Press **Stop** beside it to end the film. The agent then does not film
the browser again before your next message. The film also ends when you stop the agent’s access
or change the page size, including when you turn it on its side. If a server restarts and the
agent reopens the page on a different port or switches between IPv4 and IPv6, the film ends
and the agent keeps what it recorded.

## Follow a folder’s repository defaults

Place a UTF-8 file named `whaleshark.json` in the folder you add to Whaleshark. For a
project with a lockfile and a development server on port 5173, try this example.

```json
{
  "icon": "public/logo.png",
  "worktreeByDefault": true,
  "commands": [
    { "name": "Prepare", "line": "npm ci", "setup": true, "waitForSetup": true },
    { "name": "Develop", "line": "npm run dev", "page": "http://localhost:5173/" }
  ]
}
```

All fields are optional. Whaleshark reads the original folder’s file for every worktree
and never writes it. Each computer follows its own copy, including changes after a pull.
Use a relative picture path from the folder’s icon choices, or `""` for its letter.
Open the source beside **Icon** or **Work in** to see which value applies. Personal choices,
including **The folder**, come first. Reset a choice to follow the file. Without a file
value, the icon is automatic and sessions start in the folder.

On desktop or phone, open the folder and choose **Review repository commands**. Read each
line and page address before choosing **Allow**. This enables that definition for this
folder on the named computer. It runs nothing immediately. **Not now** keeps the offer
available. Even a trusted folder needs approval. **Setup** runs automatically in future
worktrees. With `waitForSetup` the agent waits for it to finish successfully. Both switches
start off. Without approval the session proceeds without setup.

A changed command stops being available until you approve it again. Compare the new line,
page and switches with the previous approval. Names match exactly. A rename is a new offer.
**Revoke** prevents future launches and leaves open terminals and their history alone.
Personal commands keep their names and the setup role. Up to 20 commands can run from the
folder’s list, with one setup command. Resolve a conflict by changing the personal list or
the file, then check the review again.

Use a regular file of at most 128 KiB. Give each command a distinct name of up to 32
characters and one line of up to 1,024 characters. A page needs a full local address of
up to 2,048 characters. Only setup can ask the agent to wait. Unknown fields are ignored.
If the file is invalid, folder settings show the field or JSON line to fix. Until you fix
it or move the file aside, its defaults and commands are suspended. Personal settings
and existing sessions stay available.

## Run a command again

In the folder’s settings, choose **Commands** and save up to 20 names and command lines.
If someone changes or removes a command while you edit it, close the editor and check the list before trying again.
Choose one in the terminal menu or the desktop command palette to run it in the session’s
folder, or to see its terminal if it is still running.
After a command finishes, you can return to its terminal to see the output and exit code
until you close it or the server restarts.
The palette hides these commands while the terminal list loads or a terminal starts.

On desktop, choose **Shortcut** between **Name** and **Command**, press a combination such as
`Ctrl+Shift+U`, then choose **Save**. While recording, Escape cancels and Backspace clears the key.
If another command uses it, you can cancel, move the key or share it where offered.
**Settings → Keyboard shortcuts → Folder commands** shows which command goes first and lets you
set up to four shortcuts. The folder editor changes the first one.

The shortcut stays on this device. Folders on the same computer share it when the command names
match exactly. Each session runs its own folder’s command line, in its worktree if it has one.
Press the shortcut again to focus the running terminal. Clearing a shortcut leaves the command
and its terminal in place. Removing the last command with that name frees its keys.
Choose **Undo** in the folder to restore it.

If a command starts a server with a web page, write its address in **Page**: a port such as `5173`,
or an address on the session’s computer such as `localhost:5173/admin`. Leave it empty for no page.

- **On the desktop**, starting the command opens **Browser** beside the conversation. It loads the page
  as soon as the server answers. Until then it says what it waits for. If another port of the
  session answers, you can open that one instead. If the command ends first, you see its exit
  code, **Run again** and **Show terminal**. Starting the command again uses the same tab.
- **On the phone**, a line above the running terminal says whether the page is ready.
  **Open page** shows it in the session’s **Browser**, and **Back** returns to the terminal. The phone
  cannot show pages with `https`, but it keeps such an address when you edit something else.

Whaleshark waits for a server it can find in the session. For a page it cannot find, such as one
in a container, press **Open anyway** once the server is up.

## Find a running page or terminal

Open the activity list above the message box on the desktop or phone. Choose a terminal by name
to return to it. **Ready** means the shell is open, **Running** shows a command at work and
**Ended** means the terminal has finished. On Linux the list follows the program in front of the
shell. The phone also shows this below the terminal title. On the desktop a small terminal symbol
on the session row lights up while a command runs.

**Servers** shows addresses such as `localhost:4321`. The same choices appear in an empty
**Browser**. Press the address to open the page. The list refreshes while it is open, even after
the agent finishes its reply. The line below each address names the terminal or the agent and
the program when known. **In the session folder** means a program works there but Whaleshark
cannot tell who started it. You can open its page.

On the desktop, choosing a terminal or page from a project chat or thread opens it in that
session. **Back** returns to the project.

To stop a server, point at its row or use Tab to reach the red square on the desktop. On the
phone, tap **Stop** beside the address. One press asks the program to quit. Its other pages may
disappear too. The terminal stays open with its output. If the program stays running, you can
try again. Only a server that Whaleshark can identify and you can control has this button.
If a program replaced the shell with `exec`, you can open its page, but stopping it would end
the terminal, so there is no Stop button. An agent command has its own Stop button.

In the computer’s settings, **Find local servers** looks for programs serving pages on that
computer. Turn it off to clear the list and stop looking. Programs and open pages keep running,
and you can still type an address. **Allow port forwarding** controls opening a page through the
connection. Turn forwarding off and you can still find and stop servers.

Finding and stopping servers requires a Linux host. On native macOS and Windows, enter the
address yourself. An older server can still list ports and offer its usual agent command controls.

## Open a link in the terminal

In a new Linux session terminal you start, a command can ask Whaleshark to open a page, even on a
computer without a screen. This works for saved commands too. For example, run
`xdg-open 'http://localhost:4321/sign-in?from=terminal#continue'` while looking at that terminal.
The session’s **Browser** opens the local page through the session connection. A request for another
website shows the address first. Choose **Open in browser** to open it yourself.

If you already set `BROWSER`, the terminal keeps your browser and the computer’s usual `xdg-open`.
Otherwise, Whaleshark supplies both for this terminal. Files and other kinds of links still go to
the computer’s usual opener. The supplied opener prints the web address even when nobody is watching.
You can copy it if forwarding is off, the page is unavailable or your app is older. Returning to the
terminal does not reopen old requests. A program that only prints a link never opens it for you.

On the desktop, hold **Ctrl** (**Command** on a Mac) and click a web address to open it,
or a file name to go to the line shown in **Files**. On the desktop and phone, pages on the session’s
computer, such as `http://localhost:3000`, open in the session’s **Browser** and other pages open in
your own browser.

On the phone, **Back** goes through earlier pages in the session’s **Browser**, then returns
to the terminal you opened the link from.

On the same Linux computer, **Browser** tries IPv4 when you open `localhost` or enter a port number.
If the connection is refused, it tries IPv6. To choose one, use `127.0.0.1` or `[::1]`.

## Ask about lines of a terminal

On the desktop, select lines in the terminal and press **Ask about this**. They wait in the message
box, so write what you want to know and send it.

If a session has no terminal, press **Start a terminal** in the bottom pane.

## Use the terminal on the phone

1. In the menu of the session, choose **Terminal**. It shows the same terminals as the desktop, with
   what they printed before. The first time, a new one starts in the folder of the session.
2. Tap the terminal to open the keyboard. The row above it has the keys that a phone lacks. **Stop**
   ends what runs, as Ctrl+C does. **All keys** shows the others. **ctrl** and **alt** hold for the
   next key.
3. Press and hold to select and copy. **Paste** is in the menu, and asks first when the text has more
   than one line. You can tap **Back** while the paste finishes.

To ask about what a terminal printed, choose **Ask about lines** in its menu, then tap the first and
the last line. For one line, tap it twice. The lines wait in the message box. If the menu does not have
it, update Whaleshark on the computer.

The menu also opens another terminal, makes the text larger or smaller, and closes the terminal. If
the connection is lost, the terminal goes on when it is back. When the phone reconnects or the
terminal changes width, typing pauses until the screen is ready.

## Browse beside a conversation

On the desktop, open **Browser** in the session. In **Your page**, type a web address,
search words or a port and press Enter. For example, `example.com/guide` opens over HTTPS.
A port or a loopback address such as `localhost:3000` opens a development page on the
session’s computer. Public websites open from your desktop, even in a remote session.

Use Ctrl+L to select the address and Escape to cancel an edit. The current address stays
visible as you type. Use **Back** and **Forward** to move between pages, **Reload** to retry
a visit, or **Open in system browser** to open the current website outside the app.

In **Settings → Browser**, choose where to search. For **Custom**, enter a full HTTP or HTTPS
address such as `https://example.com/search?q=%s`. Use `%s` once for the search words.
You can also use a local search server on the session’s computer. While the address is
missing or invalid, Browser uses DuckDuckGo. **Reset** selects DuckDuckGo again.

Close the page to see **Recent pages** above the servers and ports. Select an entry to open
it again. Each session keeps up to ten different addresses while the desktop window is open.
You can close and reopen the Browser tab without losing the list.

## Find words on a page

On the desktop, click the page in **Browser** or its address bar and press Ctrl+F (Command+F on a Mac
keyboard). Type the words, press Return for the next match or Shift+Return for the one before, and
press Escape to go back to the page.

## See a page on the phone

When the agent builds a web page, you can look at it on the phone while its program runs on the
computer.

1. In the menu of the session, choose **Browser**. Press a listed address, or type one such as
   `localhost:5173`.
2. The buttons below the page go back, go forward, load it again and show it as wide as on a desktop.
3. If something is wrong, press the camera. A picture of the page goes into the message box, and you
   write what to change.
4. To point out several places, choose **Mark page** instead. Tap for numbered points and drag for
   rectangles, even on a page shown at desktop width. Use **Erase** and **Undo** to correct a mark.
   Write one note and press **Add to message**. **Back** returns to the page. Choose **Picture note**
   to continue an unfinished note on its saved picture. **Mark page** always takes a fresh picture.
   In a short window, look in the Browser menu for the camera and **Mark page**.

Only what comes from that one port loads. Fonts and scripts from the internet, other ports, pages with
https, downloads and choosing a file do not work here. What the page stored on the phone is deleted
when you close it. If the phone asks for it, update **Android System WebView** in the Play Store.

The page comes through the connection that the app already has. If the connection drops while the
page is loading, the phone tries again when it reconnects. **Allow port forwarding** in the settings
of the computer turns this off.

## A Linux desktop for a session

A Linux computer can give a session its own screen in memory. It works without a monitor and without
anyone signed in at the computer. The screen starts at 1920 × 1080 and takes the session's name.
Watching and taking over need an app that supports Linux desktops.

If programs are missing, the server lists them and, on systems it recognises, gives you one command
to run on that computer. It never installs them or asks for your password. On Ubuntu or Debian, run
`sudo apt install tigervnc-standalone-server openbox dbus-daemon ffmpeg`. Ask for the device list
again after installation.

You see the desktop as video of up to 1080p and 30 pictures a second, and it stays sharp enough to
read small text. In a small space the video is smaller too, which saves data. The server makes the
video with `ffmpeg`. Without that program, or with an older app, you see separate pictures instead,
which move less smoothly and use more data.

A desktop starts with no program open. While that is so, the picture says **Nothing is open on this
desktop**. Ask the agent to open a program, and the message goes away by itself. It comes back when
the last window closes. An older server shows only the black screen.

A session gets one desktop. Up to three can run on the computer if it has enough free memory.
Press **Take over** to control it. If another window has control, you can still watch. Press
**Give back** in that window, then try again on your phone.
If someone is holding a key, a mouse button or a finger down in another window, try again
after they let go.

The agent waits until you press **Give back** or the desktop stream ends. It must look again
before it can click, drag, scroll, type or press keys. After you reconnect,
you may need to take over again. On older servers, the agent can also continue
after 30 seconds without input.

After **Take over**, press **Paste text on desktop** or use Ctrl+V (Cmd+V on Mac) with the
desktop keyboard focused. On the phone, paste from your keyboard.
Tabs and line breaks travel with the text. The program you paste into decides how to handle them.
If the desktop cannot paste, you see a message.

Closing the view lets programs keep running. After 30 minutes without anyone watching or using
the desktop, it closes. Stopping it, archiving or deleting the session, or stopping the server
also closes it and ends its programs. Save your work first. Files you saved stay on the computer.

The screen is separate, but programs have the same access to your files as the agent.
See [What stays private](what-stays-private.md).

## Use an Android emulator or phone

You can see and use the Android emulators of the session's computer, and the phones that are connected
to it, beside the conversation, also when that computer is somewhere else.

On the desktop:

1. Open the tools pane and choose **Device**. If one emulator runs, you see its screen at once.
   Otherwise choose one from the list, or press **Start** beside one that is off. It shows when it is
   ready.
2. Click and drag on the screen as you would with a finger, and turn the wheel to scroll. After a
   click your keyboard types on the device, until you click somewhere else. Escape goes back.
3. Above the screen are **Back**, **Home** and **Turn the device**. Press the last again to turn it
   back. The camera adds a picture of the screen to your message.
4. Press the name above the screen to see the list again. If the device you chose disconnects,
   the list comes back. Its screen returns when it reconnects unless you choose another device.
5. Choose **Open in a window of its own** to put the device beside other programs. It stays there
   when you go to another session. **Back beside the conversation** brings it back.

In the phone app, the list and what you can do with it are the same. The phone that you hold is not in
its list.

1. Open the menu of the session and choose **Device**, or press the small phone next to what the agent
   does. It shows the device that the agent of the session uses. If none is in use and several run,
   you choose one from the list. If none runs, press **Start** beside one, and it shows when it is
   ready.
2. On an unfolded phone, the conversation stays beside it. When the device is held sideways, it fills
   the whole screen of a phone. Press the screen to see the way back.
3. Press **Take control** to use the device with your fingers. A blue line around it shows that you
   control it. Under it are **Back on the device**, **Home on the device**, **Turn the device** and the
   keyboard of the phone.
4. Press **Give back** when you are done, or go back once. An agent then goes on.

If the device turns or the video stops, the controls pause while you see **Waiting for the picture**.
You can tap and type again when the new picture appears. Anything you tried during the pause is skipped.

The list has the emulators that Android Studio or its tools made on that computer, and those that you
made here. Whaleshark never changes or removes one of Android Studio. Emulators start without a window on that computer. One runs at a time, as each needs
4 to 5 GB of memory. **Emulators at once** below the list allows two or three. One for which there is
no room waits until another one stops, and the list says for which.

An emulator that you started, here or in another program, runs until you stop it. One that an agent
started stops when nobody has used or watched it for 30 minutes, or when another one needs its place.
Those that were started here also stop with the server. The list says so when an emulator stopped by
itself, and it stays off until you or an agent start it again.

Press **New emulator** for one of a size, a version of Android and an amount of memory that you
choose. The list has the versions whose system images are on that computer. The
button beside such an emulator opens its settings, where you can also delete it. Another version of
Android begins empty: the apps and data on it are deleted.

Saving changes to a running emulator restarts it. If the settings are saved but the emulator
cannot start, the settings show why. Press **Start again** to retry without saving again.

Emulators need a computer with macOS, or with Linux and an Intel or AMD processor. If Linux keeps them
locked, the list shows the command that unlocks them.

### Install the Android tools

A computer needs Google's tools for Android, which come with Android Studio. If it has none, Whaleshark
installs them for you:

1. Open the tools pane and choose **Device**, or in the phone app choose **Devices** in the menu of the
   session. It says how much there is to download and how much space it takes on the disk.
2. Press **Read Google's terms** if you want to read them first.
3. Press **Accept and install**. The rest goes on by itself, also when you close the app. A first
   emulator is then in the list, and you press **Start** beside it.

A download that was interrupted goes on where it stopped. When the computer already has a part of the
tools, only what is missing is offered, under **New emulator** in the list. A computer that cannot run
emulators gets only the small program that reaches phones.

For an emulator with another version of Android, press **New emulator** and open the list beside
**Android**, which in the phone app is a page of its own. It also shows the versions that Google has and
how much each is to download. Choose one and press **Accept and install**. The emulator is in the list
once the download is done. To make another emulator with the same version, wait for the installation
to finish. You can then choose that version without downloading it again.

When an agent needs a device and the tools are missing, it asks you in the conversation. The size and
Google's terms stand there too. Only you can accept them, also in a session where the agent may do
everything. The agent waits until the tools are installed, and then goes on. With **Not now** it goes on
without a device.

Everything goes into the folder `~/.whaleshark/android` on that computer. Whaleshark never changes an
Android Studio that is there, and uses its tools first. To remove the tools again, delete the emulators
that you made here, and then that folder.

### Try a build

Ask the agent for a build that you can try. When it has built the app, its reply shows a card with the
name of the app. An agent can also offer a build by itself when something is ready for you. Nothing
opens until you choose it.

1. Press **Open here**. Whaleshark installs the app on an emulator and opens it beside the
   conversation. It takes the emulator that runs, or starts one.
2. The arrow beside the button lists the devices that can open it, also your own phone when it is
   connected. Choose one of them.
3. While the app is open, **Show** brings you back to it.

In the phone app, **Install on this phone** brings the app to the phone itself. Android asks before it
installs it, and the first time also whether Whaleshark may install apps. Google may offer to scan an
app that it has not seen before. After **Open here** on a narrow screen, press **Show** to see the app.

A build of the Whaleshark app itself can take the place of the app that you are using. Whaleshark closes
for a moment while the phone installs it. If it does not come back by itself, open it again. The card then
says that the build is installed.

The card keeps the app as it was when the agent offered it. When the agent offers a newer build of the
same app, use the newer card.

### Your own phone

Press **Connect a phone** in the list. In the phone app, this is for another phone than the one that you
hold. There are two ways:

- **With a cable.** Plug the phone into the session's computer. It asks **Allow USB debugging?**. Say
  yes, and it is in the list. On Linux the list may say that the USB rules for Android are missing. On
  Ubuntu, `sudo apt-get install android-sdk-platform-tools-common` adds them. Other systems have them
  in a package of their own. Plug the phone in again afterwards.
- **Over Wi-Fi.** On the phone, open **Wireless debugging** in the developer options, choose **Pair
  device with pairing code**, and type the code into Whaleshark. If the computer does not find the
  phone, for example because it is in another network, the app asks for the address that the phone
  shows. A phone in the same network connects by itself from then on, while its wireless debugging is
  on.

A phone that `adb` already reaches is there too. A phone opens only when you choose it.

Whaleshark leaves your phone as it was:

- Looking at it does not turn its screen on. Click the screen for that, or touch it. A locked phone stays locked
  until you unlock it, there or here.
- **Turn the device** ends when nobody uses the phone from here any more. It then turns as before.
- Letters that the keyboard of the phone does not have go through its clipboard, which gets back the
  text that was in it. A picture in the clipboard is lost.

While an agent works on your phone, the screen stays on, and other apps that help with reading the
screen, such as TalkBack, pause for the seconds in which the agent reads it.

On a slow connection, on mobile data, or when the computer is very busy, the picture becomes smaller so
that it stays in time. Nothing is sent while nobody looks.

Agents can use a device too. Ask one to try your app: it starts an emulator, installs and opens the app, taps and types,
reads the screen and the log, and looks at pictures of it. In the modes **Ask for everything** and
**Accept edits** it asks you before each action. One agent at a time uses a device, and another one waits.
An agent uses your own phone only when it names it, so say so when you want that.

The line under the device says what the agent does there. You always come first: when you touch the
device, the agent waits. Once everyone has lifted their fingers, press **Give back** to let it
go on. It also goes on by itself 30 seconds
after your last touch. It still sees the screen meanwhile.

## Worktrees

A worktree is a second copy of your folder, with its own branch in Git. Use one when two agents work
at the same time, or when the folder itself must stay as it is.

- In a new session, choose **In a new worktree** below the message box before you send.
- In a session that already runs, choose **Move to worktree…**. OpenCode moves the conversation
  when you next send a message. For Pi or a program you added that cannot resume a conversation,
  Whaleshark leaves the session and changes in place.
- When you are done, choose **Remove worktree…**. Whaleshark warns you if work would be lost.

After automatic cleanup, **Clean up worktrees**, or removal with Git, send a message in the same
conversation to restore the worktree. Opening the conversation leaves the folder alone. Sending
also works in an archived session. **Remove worktree…** is final for that session.

Whaleshark uses the original folder and the latest commit on the local branch. If the branch
is gone, it recreates it at the last known commit when that commit is still on the computer.
A line in the conversation tells you which happened. Uncommitted changes cannot be recovered.
The usual ignored files are copied again and the currently approved setup command runs again.
If the path is occupied, the branch is in use elsewhere or the commit is unavailable, your
message stays available to try again.

When you delete a session that has a worktree, Whaleshark says what happens to it and offers to
remove it too if no work would be lost. A worktree with changes always stays. To remove one with
changes, choose **Remove worktree…** in the session's menu on the desktop before you delete the
session.

A worktree does not hold files that Git ignores, such as installed packages. In **Settings**, then
**Folders**, you can name ignored files to copy.

Under **Settings → Worktrees → New worktrees**, turn on **Prepare worktrees while typing** to
let the chosen computer check out a local copy as you write your first message. This is off by
default. It uses disk space before Send. The computer clears unused copies after five minutes
and leaves any copy with unexpected changes alone. Changing the folder, computer or base
releases the old copy.

**Fetch first** still happens when you send. If the branch has moved or no copy is ready to use,
the session can still start normally. If a file needs an external Git filter or the repository
has a post-checkout hook, Git checks out the files when you send. This lets the hook run on
the new branch before the computer copies ignored files and runs any approved setup command.
Your choice about waiting for setup still applies.

### Run a command in each new worktree

In the folder’s settings on the desktop or phone, open **Commands**. Add or edit a command,
read the whole line and turn on **Run when creating a worktree**. Choose when the agent
should start and select **Save**. The command
now has a **Setup** mark. Only one command per folder can have it. If you choose another,
the editor names the command it will replace before you save.

For example, you can run `npm install` to install packages. The command runs on the computer
that holds the folder, after the files you chose have been copied. If your folder is part of a
larger repository, the command runs in that same part of the new worktree. It runs once, even
when a schedule starts the session. An agent that creates a worktree needs full access for
setup to run. A saved page stays closed.

On desktop and Android, choose how the agent starts for this folder.

- Leave **Wait for setup before starting the agent** off to let the agent work alongside the
  command. A failure or cancellation leaves the agent running.
- Turn it on if the agent needs setup to finish first. Your first message and its attachments
  appear right away. The agent waits until setup succeeds, and later messages stay behind the
  first one. If setup is skipped, the card explains why and the agent can start.

Below your first message, **Preparing worktree** shows the steps, their times and the latest
four lines of output. A dash marks a skipped step. Choose
**Details** for the branch, base, working folder and exact command, or **Open terminal** for
more output. You can keep writing or close the app. When setup succeeds and the agent has
started, the card goes away. The terminal stays in the session until its place is needed: when
a computer or session has no room for another terminal, the oldest finished setup terminal that
nobody has open is closed. The card then says that the setup output is no longer kept.
Cleaning up worktrees can offer one whose setup has finished, but not while a program that setup
started still runs there.

Choose **Cancel** on desktop or **Cancel setup** on Android to stop the setup terminal and
the processes it manages. A service that detached itself may still be running. Check for it
before retrying so you don’t start a second copy.

After failure or cancellation, the worktree, branch and first message stay in place. On either
device, open **Details** for up to 16 lines of finished output. If the terminal was lost, check
what finished before trying again. Choose **Edit commands** to correct the line. Changing it
turns off automatic setup and cleanup. Read the whole line, approve it again, choose whether future worktrees
should wait and save.

**Retry** runs the currently approved command in the same worktree. The original waiting choice
still applies here. When setup succeeds, a waiting agent gets the first message once. An agent
that already started keeps going. Stopping the turn prevents setup from starting that turn later.

To stop automatic setup for future worktrees, edit the marked command, turn off
**Run when creating a worktree** and save. You can still run the command yourself from the terminal menu.

### Run a command when archiving a worktree session

To stop development containers, for example, save the command you use to stop them in
**Settings → Folders → Commands** on the desktop or phone. Check the full command, turn on
**Run in the worktree when archiving** and save. The **Cleanup** mark shows which command
will run. Choosing another moves the mark when you save and keeps both commands. Setup and
cleanup can use the same command or different ones. Editing the line requires fresh approval.

Use **Archive** as usual. Once the last active session sharing the worktree is archived,
Whaleshark waits for the other commands, jobs and terminals to stop. It runs cleanup in the
session’s part of the worktree, never in the main folder. Automatic archive counts too. An
agent needs full access to trigger cleanup. The computer runs one cleanup command at a time.
You can leave the conversation while it runs. The saved page stays closed.

**Undo**, **Unarchive** or sending a new message cancels a waiting command or stops a running
one and its tracked children. This cannot reverse changes it already made. If you try to remove
the worktree while cleanup is queued or running, Whaleshark refuses the request. Try again
after cleanup finishes. Archiving alone keeps the worktree and branch.

A successful command finishes quietly. If it fails, the session stays archived. The notification
points you to the conversation in **Archived**, where a notice gives the reason and the last
lines of output when available. Whaleshark does not retry automatically.

### Free space while keeping local work

On desktop, open **Settings → Worktrees → Clean up now**. A merged or idle worktree with
local changes can appear under **Kept**. Wait for work and setup to finish, answer outstanding
questions and close terminals first. A worktree used in the last hour stays untouched.

Check the listed folders and estimated size. **Clean packages and caches** starts unchecked.
Choosing it clears any selections for whole worktree removal. Confirm the cleanup to keep your
branch, worktree and local edits. Make a fresh plan for another action or if the checkout changes.

Only directories Git ignores directly qualify. They must be named `node_modules` or carry a
valid `CACHEDIR.TAG`. Directories with tracked files, local environment files or configured
copies stay in place. The server saves symbolic links without following them. Hard-linked
files count toward the saving only once, and only if every link is being removed.

The server verifies a private compressed copy before removing anything. It must save at least
50 MB per worktree after counting that copy. The result shows the space actually recovered.
If you lose the connection, check the conversation and make a new plan before trying again.

On desktop or phone, expand **Cleaned packages and caches** in the conversation for the paths,
space recovered and location of the recovery copy on the computer. To restore files, extract
the `.tar.gz` into an empty folder and copy the parts you need back to the same relative paths
in the worktree. Check for newer files first.

For a fresh installation, choose **Run setup again** on the latest cleanup. Unarchive the
session first if needed. Approve a command under **Run when creating a worktree** in the
folder’s commands, or reinstall and rebuild manually. You can inspect the output, cancel a run
and retry after failure or cancellation. This runs only the approved command in the session
folder. If the original setup failed or was cancelled, **Retry** also handles the latest
cleanup. Opening the conversation and sending messages never trigger reinstallation.

## Keep order

On the desktop, Ctrl+K opens search by default. You can find a session, a project and its threads,
a folder or a command. Archived projects are found too. To search in one project only, choose
**Search in a project…** there.
You can also find a session by its folder,
part of its branch name or the title or number of a linked pull request or issue. An exact branch
name or number, like `142` or `#142`, comes first.

Hold Ctrl to see a number on the first nine sessions of the list, and press Ctrl and a number to
open one. In the desktop app, Ctrl+Tab goes to the next session and Ctrl+Shift+Tab to the previous
one. A browser keeps these two keys for its own tabs, so there you can choose others in **Settings**,
then **Keyboard shortcuts**. Press Ctrl+E for the session you visited last, or keep Ctrl down to
choose from a list with E and open one by letting go. Ctrl and a number also work on your phone when
a keyboard is connected to it.

In the desktop app, Ctrl+Shift+T brings back the tab you closed last in the side pane, and pressed
again the one before it. Right-click a tab, or press Shift+F10 on it, to close the others, those to
the right or all of them. F6 goes from the sidebar to the conversation, the message box and the side
pane, and Shift+F6 goes the other way. A browser keeps these keys for itself, so there you can choose
others in **Settings**, then **Keyboard shortcuts**.

On your phone, tap a computer below the search box to search only that computer. Tap **All**
to search every computer again.

To limit the list of sessions, for example to the folder you work in this week, press **Sort and
filter** above it on the desktop and choose under **Show only**. On your phone, tap **Filters** at
the top of **Sessions**, then a computer or a folder. The limit stays after you close the app, until
you end it, and is for this device only. A line above the list, or on the phone a chip, says what it
is limited to. To show everything again, press **Show all** there, or tap each chip.

In conversations, `"connection lost" timeout` finds messages with those two words together in that
order and `timeout` anywhere in the message. Open a result to go straight to the message. Scroll up
or down to read what came before or after it. If a match takes you to a question that ended without
an answer, click the highlighted line to read the question.

If the connection drops while an older result loads, the conversation goes to the match when you
reconnect. If messages fail to load, choose **Try again**. Leaving the conversation cancels
the jump.

To change a shortcut on this computer, open **Settings**, then **Keyboard shortcuts**. Every command
is there, also those without a key. Search for one by its name or by its keys, such as `ctrl+k`.
Choose a shortcut and press the keys you want. **Esc** cancels, **Backspace** removes the shortcut,
and **Reset** or **Reset all** brings back the usual keys. With **Add shortcut**, or **Add another
shortcut** in the menu of a row, a command gets a second key, and up to four. If another command has
the key, you can move it or choose **Use for both**. Both rows then say who shares the key, and which
command runs when both can.

Each shortcut has a **When** control under the command name. **Always** means the shortcut
works wherever that command normally can. While recording a new shortcut you can choose
**When** before pressing the keys. For example, give **Terminal** and **Side panel** the same
**Ctrl+Alt+Y**, with `inTerminal` for the first and `inComposer` for the second. The key then
works in the terminal and the message box and stays free elsewhere.

Choose **Add condition** and search by name or description. **Not** reverses a condition.
**All** requires every condition and **Any** needs just one. Use **Add group** to nest them.
You can also type the rule. For example, `!inTerminal && (sidePanelOpen || inComposer)`
works outside the terminal when the side panel is visible or the message box has focus.
Parentheses group conditions, then `!` applies before `&&`, and `&&` before `||`.

Close the editor to keep a valid rule. **Esc** cancels, an invalid rule leaves the old one
in place, and **Clear rule** restores **Always**. Rules stay on this device. Where rules
overlap, the most recently assigned shortcut that can run wins, with defaults last.
You can still use a command directly from a menu or the command palette.

A short **Ctrl+Q** does not quit the desktop app, in case you meant another key. Hold it until the app
says **Let go to quit**, or press it twice quickly. To quit only with two presses, or with one, open
**Settings**, then **General**, and change **Quit with Ctrl+Q**.

The menu of a session has **Pin**, **Snooze** and **Archive**. If you unpin a session, choose
**Undo** to put it back in its old place. On the desktop you can also press **Ctrl+Z** or
**Command+Z** in the list while Undo is showing. Archive keeps the session.

A new pin goes to the top. To choose a place on the desktop, drag a session onto the upper
or lower half of a pinned row. The line shows where it will go. Dragging an ordinary session
there pins it too. For the first pin, drag onto **Drop here to pin**. Press **Escape** to cancel.
You can also focus a pinned row and press **Alt+Up** or **Alt+Down**, or choose **Move up**
or **Move down** in its menu.

On Android, open a session’s menu and choose **Arrange sessions**. Drag the handle to a
place in **Pinned**, or tap the row and choose **Pin**, **Unpin**, **Move up** or **Move down**.
TalkBack offers the same actions. Swipe away from the handle to scroll. Dropping saves the
order, and **Close** or Back returns to Home.

The order follows you when you share settings. A new message leaves pins in place. A pin
hidden by a filter or a snooze keeps its position. Older servers keep the usual pin controls
and show the newest pins first.

**Snooze** hides a session until a time. Each choice shows the clock time it means. For any other
time, choose **Choose a time…** and enter a date and time, or a length such as 40 minutes. It can be
up to 365 days ahead. Choose **Until I wake it** to snooze without a timer. Choose **Wake now** to
bring the session back earlier, or write to it.

When the time comes, the session stands at the top of the list, below your pinned sessions, with the
word **Back**. The word stays on all your devices until you open the session or choose
**Mark as read**. You get no notification for it.

To change the choices in the menu, open **Settings** on the desktop, then **Sessions**, and look for
**Snooze choices**. Your phone shows the same choices.

If a session starts another on a different computer, you can snooze or archive
one without hiding the other on Android.

On Android, a shortcut you pinned to your home screen still opens the archived session.
To delete it for good, open **Archived** and choose **Delete** in its menu. Files in the folder stay.
If the session has a worktree, the question shows its branch and folder. **Also remove the worktree**
is there if nothing in it is changed and no other session uses it. A branch with commits that are
nowhere else stays.

### Archive sessions automatically

In **Settings → Sessions → Archive**, choose a computer. Its rules run even when both apps are
closed. Each rule starts off.

- **Archive inactive sessions** waits for 7 days unless you choose another number from 1 to 365.
  Each day is 24 hours. Starting a session, writing and finishing work count as activity. Reading
  and checking pull requests do not. The wait starts over when a snooze ends on its own or you
  choose **Wake now**. Turn on **Keep sessions with pull requests** to skip linked sessions for
  this rule only.
- After all linked pull requests merge and work stops, you can archive at once, after a day or
  after a week.
- **Archive when a pull request closes without merging** waits for at least one such close, for
  all other linked pull requests to close or merge and for work to stop.

When you turn on inactivity archiving or edit its days or exception, the computer counts how many
sessions would move now. Check the count and choose **Apply** or **Cancel**. If the count fails,
choose **Retry**. Increasing the days or switching off a rule leaves earlier sessions in **Archived**.

A session and its unarchived subagents count as one. Activity in any of them resets the wait.
A pin, a snooze, work in progress, a question or an unsent message keeps the group visible.
Project sessions are left alone. To keep a session visible indefinitely, open its menu and choose
**Automatic archive → Never archive automatically**. A shield marks the choice. You can still
archive by hand. Choose **Use computer settings** to follow the rules again.

Open an archived conversation and choose **Unarchive**, or just write and send a message to bring
it back. Bringing it back starts a fresh wait for inactivity. The same completed pull requests
won’t immediately archive it again. A session you write in again after bringing it back stays
out of the pull request rules.

### Tidy the session list offline on Android

After a computer has connected with support for checked changes, you can pin, unpin, snooze,
wake or archive one session while disconnected. Swipe a row, hold it down or use the menu in
the session. A list saved by an older phone stays read-only until the computer connects again.
You need the computer online to archive a family of sessions or browse Archived. A running
session cannot be archived. A waiting message takes priority over an archive.

The phone saves the change before moving the row. **Undo** takes it back while it is waiting.
Above the list, **Review** shows what is waiting for that computer, even after you close and
reopen the app. Cancel any change there before the phone starts sending it. Snoozes use the
wake time you chose, up to 365 days ahead. If that time passes offline, the snooze ends on the
phone. **Until I wake it** is available when the computer supports it.

With the app running again, the phone checks the latest list as each computer reconnects.
It leaves a newer change alone and explains any skipped action. A replacement computer or a
new pairing does not inherit the waiting changes. Choosing the opposite action cancels a
change when that brings the row back to its original state. Archiving replaces earlier waiting
changes for that session. Undoing the archive restores them.

### Act on several sessions at once

On the desktop, point to the first row and hold down **Archive**, **Unarchive** in Archived or
**Wake now** in Snoozed. Drag up or down in the same list. The action appears on each row it will
affect. Drag back to shorten the range, then release to apply it. Escape cancels the drag. A click
acts on one row. The conversation you have open stays open.

To pick rows that are apart, Ctrl-click each one. Shift-click to select the range from the last
row you picked. With the keyboard,
press Ctrl+Space or Ctrl+Enter to add or remove the focused row, Shift+Up or Shift+Down to extend
the range, and Ctrl+A to select the current list. Use Command in place of Ctrl on a Mac. Choose
an action in the selection bar or open **More** for the full menu. Escape clears the selection.

On Android, press and hold a row on Home and choose **Select**, or tap **Select sessions** at
the top. Tap anywhere on a row to check or uncheck it. This keeps unread sessions unread and
turns off swipes. **Select all** includes rows off screen, but leaves out closed groups, filtered
rows and pages you haven't loaded. Use **Archive** or **Snooze** at the bottom. **More** has
**Pin**, **Unpin**, **Mark as unread** and, when they apply, **Wake now** and **Unarchive**.
You can also select rows in Archived sessions. Back closes a menu or picker first. Back from the
list or **Close** clears your selection.

When an action applies to only some of the rows, its number tells you how many. Pick one snooze
time for all of them. **Until I wake it** appears when every computer involved supports it.
Cancelling the picker or the archive question keeps your selection. Once you act, the list counts
successes and skips separately and names any sessions that failed, with the reason. On the desktop,
**Mark as read** leaves replies that arrived after you pressed it unread.

Choose **Undo** within eight seconds to reverse the successful changes together, even across
computers. Android allows longer if your accessibility settings ask for it. On the desktop you
can also press Ctrl+Z or Command+Z with the focus in the list. Read and unread marks have no Undo.

Archiving a parent takes its unarchived subagents with it. Undo brings the group back with its
pins and any snoozes that haven't expired. It leaves separately archived subagents alone. It cannot bring
back pull request watches. Undo after **Unarchive** includes subagents that came back with their
parent, even from other archive pages. It can skip a parent if it cannot tell whether archiving
it would also put away a subagent you restored separately.

Undo after **Wake now** restores each previous snooze that still
applies, including one without a timer. Older servers may place a restored pin at the top. If a
computer disconnects, a snooze changes or a new subagent would be archived, Undo can skip that
session and tell you what it couldn't restore.
