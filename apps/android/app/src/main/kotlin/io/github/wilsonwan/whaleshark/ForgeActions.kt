package io.github.wilsonwan.whaleshark

import android.app.KeyguardManager
import android.content.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.input.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun Announcement(text: String) {
    Text(
        revealHidden(text.forgePlain()),
        Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("forge-announcement"),
        inlineContent = marks,
    )
}

internal fun ForgeDestination.label() = "${repository.owner}/${repository.name} · $login"

@Composable
internal fun WatchForeground(
    owner: Any?,
    active: () -> Boolean,
    bindGuard: ((() -> Boolean)?) -> Unit,
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val context = LocalContext.current
    val guard = context.getSystemService(KeyguardManager::class.java)
    val current by rememberUpdatedState(active)
    DisposableEffect(owner, lifecycle, context) {
        fun bind() {
            if (lifecycle.currentState == Lifecycle.State.RESUMED)
                bindGuard {
                    current() &&
                        lifecycle.currentStateFlow.value == Lifecycle.State.RESUMED &&
                        !guard.isDeviceLocked &&
                        !guard.isKeyguardLocked
                }
            else bindGuard(null)
        }
        val observer = LifecycleEventObserver { _, _ -> bind() }
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent) {
                    if (intent.action == Intent.ACTION_SCREEN_OFF) bind()
                }
            }
        context.registerReceiver(
            receiver,
            IntentFilter(Intent.ACTION_SCREEN_OFF),
            Context.RECEIVER_NOT_EXPORTED,
        )
        lifecycle.addObserver(observer)
        bind()
        onDispose {
            context.unregisterReceiver(receiver)
            lifecycle.removeObserver(observer)
            bindGuard(null)
        }
    }
}

@Composable
internal fun ForgeActions(store: ForgeStore, view: Browser, active: () -> Boolean) {
    WatchForeground(store, active, store::foreground)
    val pending by store.work.pending.collectAsState()
    val cooling by store.work.cooldown.collectAsState()
    val place = store.place(view)
    val busy = place != null && pending.any { it.conflicts(place) }
    val enabled = store.ready(view) && !busy
    if (view.leaving)
        AlertDialog(
            onDismissRequest = { store.answerLeave(false) },
            title = { Text("Discard pending review and leave?") },
            text = { Text("Leaving will discard the review and its pending comments.") },
            confirmButton = {
                Action("Discard and leave", "discard-leave", enabled = !busy, look = Look.DANGER) {
                    store.answerLeave(true)
                }
            },
            dismissButton = { Action("Stay", "stay") { store.answerLeave(false) } },
        )
    val modal = view.form != null || view.question != null || view.full
    if (view.form == null && view.item == null && place != null) {
        val controls = view.controls()
        if (controls.isNotEmpty())
            Row(
                Modifier.horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                for (control in controls) ForgeControlButton(store, view, control, enabled, modal)
            }
    }
    @Composable
    fun Status() {
        if (busy) Announcement("Sending…")
        if (view.form?.action == ForgeOperation.MERGE && Part.DETAIL in view.busy)
            Announcement("Checking merge status…")
        val failure =
            if (view.form != null) view.errors[if (view.item == null) Part.LIST else Part.DETAIL]
            else null
        if (failure != null)
            Announcement(
                listOfNotNull(failure.code, failure.message.shortenPulls()).joinToString(" · ")
            )
        if (place != null && place.machine in cooling)
            Announcement("Rate limited. Wait before trying again.")
        view.notice?.let {
            Box(Modifier.heightIn(max = 120.dp).verticalScroll(rememberScrollState())) {
                Announcement(it.shortenPulls())
            }
            if (view.tooOld && place != null)
                UpdateHere({ machine -> machine.sessions?.link === place.machine })
        }
        if (
            failure != null ||
                view.stale ||
                view.form != null && view.login == null ||
                view.notice != null && view.errors.isNotEmpty()
        )
            Action(
                "Load again",
                "write-refresh",
                enabled = !busy && Part.ACCOUNT !in view.busy,
                onClick = {
                    if (view.form?.action == ForgeOperation.MERGE && failure != null)
                        store.retry(Part.DETAIL)
                    else store.refresh()
                },
            )
    }
    if (view.form == null)
        Column(Modifier.padding(horizontal = pageEdge)) {
            view.anchor?.let {
                Box(Modifier.heightIn(max = 96.dp).verticalScroll(rememberScrollState())) {
                    Announcement(it.label())
                }
            }
            Status()
        }
    if (view.full) {
        val forms by store.work.drafts.collectAsState()
        AlertDialog(
            onDismissRequest = { store.cancelForm() },
            title = { Text("All 32 draft slots are in use") },
            text = {
                LazyColumn {
                    itemsIndexed(forms.values.filter { it.lines.isEmpty() }) { i, form ->
                        Revealed(
                            "${form.place.destination.project} · ${form.place.destination.label()} · ${form.action.label} ${form.place.item.orEmpty()}"
                                .forgePlain()
                        )
                        Action("Discard draft", "discard-$i", enabled = form.place !in pending) {
                            store.work.discard(form)
                            store.cancelForm()
                        }
                    }
                }
            },
            confirmButton = { Action("Cancel", "write-back") { store.cancelForm() } },
        )
    }
    view.form?.let { form ->
        key(form.key) {
            val problem = form.problem(view)
            val submitFocus = remember { FocusRequester() }
            var confirming by remember { mutableStateOf(false) }
            if (view.question != null) SideEffect { confirming = true }
            else if (confirming)
                LaunchedEffect(view.visit) {
                    confirming = false
                    if (enabled && store.state.value.form === form && !busy)
                        submitFocus.requestFocus()
                }
            val submit =
                when (form.action) {
                    ForgeOperation.MERGE ->
                        if (view.selection.retryMerge) "Try again" else form.action.label
                    ForgeOperation.EDIT -> "Save"
                    ForgeOperation.REVERT -> "Create pull request"
                    ForgeOperation.CREATE -> "Create issue"
                    ForgeOperation.LABELS,
                    ForgeOperation.ASSIGNEES,
                    ForgeOperation.MILESTONE -> "Apply"
                    else -> form.action.label
                }
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                Column(Modifier.fillMaxWidth().fillMaxHeight().padding(16.dp)) {
                    Header(form.action.label)
                    Status()
                    if (form.action == ForgeOperation.MERGE) {
                        if (problem != null) Announcement(problem)
                        else if (view.selection.retryMerge)
                            Announcement("The forge is still checking whether this can merge")
                    }
                    Column(
                        Modifier.weight(1f)
                            .verticalScroll(rememberScrollState())
                            .testTag("write-fields")
                    ) {
                        Revealed(
                            "${form.place.destination.label()} ${form.place.item?.let{"#$it"}.orEmpty()}"
                                .forgePlain()
                        )
                        Editor(store, view, form, enabled)
                        if (form.action == ForgeOperation.LINE) {
                            val drafts by store.work.drafts.collectAsState()
                            val started = drafts[FormKey(form.place, ForgeOperation.REVIEW)] != null
                            Action(
                                if (started) "Add to review" else "Start a review",
                                "pend-line",
                                enabled = enabled && problem == null,
                            ) {
                                store.pend(form)
                            }
                        }
                        if (form.action != ForgeOperation.MERGE && problem != null)
                            Announcement(problem)
                        Action(
                            "Discard draft",
                            "write-discard",
                            enabled = !busy,
                            look = Look.DANGER,
                        ) {
                            store.cancelForm(true)
                        }
                    }
                    if (form.action == ForgeOperation.ASK) Spacer(Modifier.height(12.dp))
                    Row {
                        Action(
                            "Cancel",
                            "write-dismiss",
                            enabled = form.action != ForgeOperation.REVERT || !busy,
                        ) {
                            store.cancelForm()
                        }
                        Box(Modifier.focusRequester(submitFocus)) {
                            Action(
                                submit,
                                "write-submit",
                                enabled =
                                    view.question == null &&
                                        enabled &&
                                        problem == null &&
                                        (form.place.tab == ForgeTab.PULLS ||
                                            view.offers(form.action)),
                            ) {
                                store.submit(form, view)
                            }
                        }
                    }
                }
            }
        }
    }
    view.question?.let { request ->
        val form = request.form
        val run = view.selection.run?.summary
        val question =
            when (form.action) {
                ForgeOperation.MERGE ->
                    buildString {
                        val pull = checkNotNull(view.selection.pull)
                        appendLine("Merge PR #${form.number}?")
                        appendLine("Base · ${pull.summary.base}")
                        appendLine("Method · ${form.method}")
                        appendLine("Head · ${form.commit}")
                        pull.commits.find { it.id == form.commit }?.let { appendLine(it.headline) }
                        if (form.method != "rebase") {
                            if (form.title.isNotEmpty())
                                appendLine("Title · ${form.title.forgeTrim()}")
                            if (form.body.isNotEmpty()) appendLine("Message · ${form.body}")
                        }
                    }
                ForgeOperation.CLOSE ->
                    if (form.place.tab == ForgeTab.PULLS)
                        "Close PR #${form.number}? It will be closed without merging."
                    else
                        buildString {
                            appendLine("Close issue #${form.number}?")
                            appendLine("Reason · ${form.reason}")
                            if (form.reason == "duplicate")
                                appendLine("Duplicate of #${form.related}")
                            if (form.body.isNotEmpty())
                                appendLine("The comment posts first.\n${form.body}")
                        }
                ForgeOperation.APPROVE_RUN ->
                    buildString {
                        val approval = checkNotNull(view.selection.run?.approval)
                        appendLine("@${approval.login} · ${approval.fork} · PR #${approval.number}")
                        appendLine("Head · ${form.commit}")
                        if (approval.files.isEmpty()) appendLine("No changes in .github.")
                        else {
                            appendLine("Changes in .github")
                            approval.files.forEach { appendLine(it) }
                        }
                        append(
                            "This run uses your repository’s minutes and may do what its workflows allow."
                        )
                    }
                ForgeOperation.REMOVE ->
                    "Remove #${form.related} from the sub-issues of #${form.number}? This removes the link and leaves #${form.related}'s state unchanged."
                else ->
                    "Cancel run #${run?.number}?\n${run?.workflow} · Attempt ${run?.attempt}\nCancellation requests a stop."
            }
        AlertDialog(
            onDismissRequest = store::dismissQuestion,
            title = { Text(form.action.label) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()).testTag("write-question")) {
                    Revealed(question.forgePlain())
                    Revealed(form.place.destination.label().forgePlain())
                }
            },
            confirmButton = {
                Action(form.action.label, "confirm", enabled = enabled, look = Look.FILLED) {
                    store.confirm(request)
                }
            },
            dismissButton = { Action("Cancel", "cancel", onClick = store::dismissQuestion) },
        )
    }
}

private class FormInput(val store: ForgeStore, val form: ForgeForm, val visit: Long) {
    private val key
        get() = form.key

    fun latest() = store.state.value.takeIf { it.visit == visit }?.form?.takeIf { it.key == key }

    fun readOnly(tag: String) =
        store.state.value.form?.sent == true ||
            tag.startsWith("pending-") && store.work.pending.value.any { it.conflicts(key.place) }

    fun apply(change: ForgeForm.() -> ForgeForm) {
        val form = latest() ?: return
        store.update(form, form.change())
    }
}

internal fun forgeTextError(text: String, limit: Int, lines: Boolean = false): String? =
    when {
        text.codePointCount(0, text.length) > limit -> "The edit exceeds $limit characters."
        '\u0000' in text -> "Remove NUL characters."
        !lines && text.any { it in "\r\n\u0085\u2028\u2029" } -> "Use one line."
        else -> null
    }

@Composable
private fun WriteField(
    input: FormInput,
    label: String,
    tag: String,
    read: ForgeForm.() -> String,
    limit: Int,
    lines: Boolean = false,
    enabled: Boolean = true,
    change: ForgeForm.(String) -> ForgeForm,
) {
    val value = input.form.read()
    val state = remember { TextFieldState(value) }
    LaunchedEffect(value) {
        val latest = input.latest()?.read() ?: return@LaunchedEffect
        if (state.text.toString() != latest) state.setTextAndPlaceCursorAtEnd(latest)
    }
    OutlinedTextField(
        state,
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("write-$tag").semantics {
            contentDescription = label
        },
        enabled = enabled,
        readOnly = input.readOnly(tag),
        inputTransformation = {
            val text = asCharSequence().toString()
            val error = forgeTextError(text, limit, lines)
            if (error != null) revertAllChanges()
            input.apply {
                if (error == null) change(text).copy(refusals = refusals - tag)
                else copy(refusals = refusals + (tag to error))
            }
        },
        outputTransformation = {
            for (i in length - 1 downTo 0) {
                val c = charAt(i)
                if (c in hiddenCharacters) replace(i, i + 1, hiddenMark(c))
            }
        },
        label = { Text(label) },
        lineLimits =
            if (lines) TextFieldLineLimits.MultiLine(maxHeightInLines = 10)
            else TextFieldLineLimits.SingleLine,
    )

    val left = limit - value.codePointCount(0, value.length)
    if (left <= 1000 && (tag in setOf("title", "body") || tag.startsWith("pending-")))
        Text(
            if (left >= 0) "$left characters remaining"
            else "The existing title is too long. Leave it unchanged or enter a shorter title."
        )
}

@Composable
private fun Editor(store: ForgeStore, view: Browser, form: ForgeForm, enabled: Boolean) {
    val input = FormInput(store, form, view.visit)
    fun edit(next: ForgeForm) = store.update(form, next)
    val action = form.action
    val pull = view.selection.pull?.takeIf { form.place.tab == ForgeTab.PULLS }
    val head = pull?.summary?.headCommit
    val merge = action == ForgeOperation.MERGE
    val comment =
        action in
            setOf(
                ForgeOperation.COMMENT,
                ForgeOperation.CLOSE,
                ForgeOperation.LINE,
                ForgeOperation.REVIEW,
                ForgeOperation.REPLY,
            )
    val issue = view.detail
    val latest = issue?.let(::Original) ?: pull?.let(::Original)
    if (
        action == ForgeOperation.EDIT &&
            latest != null &&
            (form.original != latest || form.conflict)
    ) {
        Revealed("Current title · ${latest.title}".forgePlain())
        Revealed("Current body · ${issue?.body ?: pull?.body}".forgePlain())
        if (latest.cut) Text("The current body is incomplete.")
        Action(
            "Apply edits to this version",
            "write-compare",
            enabled = enabled && !(latest.cut && form.body != form.original?.body.orEmpty()),
        ) {
            edit(form.compare(latest))
        }
    }
    form.key.thread?.let { Revealed("Thread · $it") }
    form.commit?.let { Revealed("Head · $it") }
    form.anchor?.let { Announcement(it.label()) }
    if (pull != null && form.commit != null) {
        val moved = form.commit != head
        if (moved) {
            Revealed("Current head · $head")
            if (action == ForgeOperation.REVIEW || action == ForgeOperation.LINE)
                Text("Open the new diff and choose new lines before sending.")
            if (action != ForgeOperation.LINE)
                Action(
                    "Use this head",
                    "use-head",
                    enabled =
                        enabled && (action != ForgeOperation.REVIEW || view.inspected == head),
                ) {
                    edit(form.copy(commit = head, method = ""))
                }
        }
        if (
            action == ForgeOperation.LINE &&
                view.anchor != null &&
                (view.anchor != form.anchor || moved)
        ) {
            Revealed(checkNotNull(view.anchor).label().forgePlain())
            Action("Use selected line", "use-line", enabled = enabled) {
                edit(form.copy(anchor = view.anchor, commit = head))
            }
        }
        if (merge || action == ForgeOperation.ENABLE) {
            if (!merge) Text("GitHub may merge this PR when its rules allow.")
            for (method in pull.mergeMethods.distinct()) Action(
                (if (form.method == method) "✓ " else "") +
                    method.replaceFirstChar(Char::uppercase),
                "method-$method",
                enabled = !moved,
            ) {
                edit(form.copy(method = method))
            }
            if (!merge || form.method == "rebase") return
        }
        if (action == ForgeOperation.REVIEW) {
            val events =
                if (pull.viewer.canReview) listOf("approve", "request-changes", "comment")
                else listOf("comment")
            for (event in events) Action(
                (if (form.event == event) "✓ " else "") +
                    event.replace('-', ' ').replaceFirstChar(Char::uppercase),
                "event-$event",
            ) {
                edit(form.copy(event = event))
            }
            Text("Pending comments · ${form.lines.size} of 50")
            for ((i, pending) in form.lines.withIndex()) key(
                i,
                pending.commit,
                pending.line.anchor,
            ) {
                Revealed(pending.line.anchor.label().forgePlain())
                Revealed(pending.commit)
                val tag = "pending-$i"
                var preview by remember { mutableStateOf(false) }
                Action(if (preview) "Write" else "Preview", "preview-$i") { preview = !preview }
                if (preview)
                    Markdown(
                        MarkdownSource(
                            tag,
                            listOf("draft" to form.revision),
                            pending.line.body,
                            false,
                            true,
                        ),
                        remember { MarkdownCache() },
                    ) {}
                else
                    WriteField(
                        input,
                        "Pending comment ${i+1}",
                        tag,
                        { lines.getOrNull(i)?.line?.body.orEmpty() },
                        ProtocolLimits.MAX_FORGE_COMMENT_LENGTH,
                        true,
                    ) { text ->
                        copy(
                            lines =
                                lines.mapIndexed { j, v ->
                                    if (i == j) v.copy(line = v.line.copy(body = text)) else v
                                }
                        )
                    }
                if (view.anchor != null && !moved) {
                    Revealed(checkNotNull(view.anchor).label().forgePlain())
                    Action("Use selected line", "anchor-$i", enabled = enabled) {
                        edit(
                            form.copy(
                                lines =
                                    form.lines.mapIndexed { j, v ->
                                        if (i == j)
                                            PendingLine(
                                                pull.summary.headCommit,
                                                v.line.copy(anchor = checkNotNull(view.anchor)),
                                            )
                                        else v
                                    }
                            )
                        )
                    }
                }
                Action("Discard comment ${i+1}", "discard-line-$i", enabled = enabled) {
                    edit(
                        form.copy(
                            lines = form.lines.filterIndexed { j, _ -> i != j },
                            refusals =
                                buildMap {
                                    for ((field, error) in form.refusals) {
                                        val index = field.removePrefix("pending-").toIntOrNull()
                                        when {
                                            index == null || index < i -> put(field, error)
                                            index > i -> put("pending-${index-1}", error)
                                        }
                                    }
                                },
                        )
                    )
                }
            }
        }
    }
    val revert = action == ForgeOperation.REVERT
    if (action == ForgeOperation.CREATE || action == ForgeOperation.EDIT || merge || revert)
        WriteField(
            input,
            if (merge) "Merge title (optional)" else "Title",
            "title",
            { title },
            256,
            enabled = !revert || enabled,
        ) {
            copy(title = it)
        }
    if (action == ForgeOperation.ASK && pull != null) {
        ForgeStatus(store, view, Part.CHOICES, enabled)
        val query = form.searches["reviewer"].orEmpty()
        WriteField(
            input,
            "Find people or teams",
            "reviewer",
            { searches["reviewer"].orEmpty() },
            150,
        ) {
            copy(searches = searches + ("reviewer" to it))
        }
        val owner = form.place.destination.repository.owner
        val names =
            view.choices?.assignable?.items.orEmpty().map { it.login } +
                view.choices?.teams?.items.orEmpty().map { "$owner/${it.slug}" }
        Spacer(Modifier.height(8.dp))
        for (name in form.reviewers) {
            ReviewerRow(name) {
                IconAction(LineIcons.x, "Remove $name", "remove-$name", enabled = enabled) {
                    edit(form.copy(reviewers = form.reviewers - name))
                }
            }
        }
        val matches = names.filter { name ->
            name.contains(query.trim(), true) &&
                pull.available(name) &&
                form.reviewers.none { it.equals(name, true) }
        }
        if (form.reviewers.isNotEmpty()) Spacer(Modifier.height(8.dp))
        LazyColumn(Modifier.heightIn(max = 240.dp)) {
            items(matches, key = { it }) { name ->
                ReviewerRow(
                    name,
                    Modifier.testTag("choose-$name").clickable(
                        enabled = enabled && form.reviewers.size < 20,
                        role = Role.Button,
                    ) {
                        edit(form.copy(reviewers = form.reviewers + name, searches = emptyMap()))
                    },
                )
            }
        }
        if (view.choices?.next != null)
            Action(
                "Load more",
                "more-reviewers",
                enabled = enabled && Part.CHOICES !in view.busy,
            ) {
                store.choices(more = true)
            }
    }
    if (action == ForgeOperation.CLOSE) {
        Text("The optional comment posts first.")
        for (reason in listOf("completed", "not-planned", "duplicate")) Action(
            (if (form.reason == reason) "✓ " else "") +
                reason.replace('-', ' ').replaceFirstChar(Char::uppercase),
            "write-$reason",
        ) {
            edit(form.copy(reason = reason))
        }
    }
    if (action == ForgeOperation.EDIT && form.original?.cut == true)
        Text("Only part of the body was read. You can edit the title.")
    else if (
        action == ForgeOperation.CREATE ||
            action == ForgeOperation.EDIT ||
            merge ||
            revert ||
            pull != null && comment ||
            comment && (issue?.viewer?.canComment == true || form.body.isNotEmpty())
    ) {
        var preview by remember { mutableStateOf(false) }
        Row {
            Action("Write", "write-text") { preview = false }
            Action("Preview", "write-preview") { preview = true }
        }
        if (preview)
            Markdown(
                MarkdownSource(
                    "forge-preview",
                    listOf("draft" to form.revision),
                    form.body,
                    false,
                    true,
                ),
                remember { MarkdownCache() },
            ) {}
        else
            WriteField(
                input,
                when {
                    revert -> "Description"
                    merge -> "Merge message (optional)"
                    action == ForgeOperation.REVIEW -> "Review body"
                    action == ForgeOperation.REPLY -> "Reply"
                    comment -> "Comment"
                    else -> "Body"
                },
                "body",
                { body },
                if (comment) ProtocolLimits.MAX_FORGE_COMMENT_LENGTH else 65536,
                true,
                enabled = !revert || enabled,
            ) {
                copy(body = it)
            }
        if (revert)
            Action((if (form.asDraft) "✓ " else "") + "Draft", "write-draft", enabled = enabled) {
                edit(form.copy(asDraft = !form.asDraft))
            }
        if (comment) Text("Whaleshark adds a line saying this was sent from Whaleshark.")
    }
    if (
        action in
            setOf(
                ForgeOperation.CREATE,
                ForgeOperation.LABELS,
                ForgeOperation.ASSIGNEES,
                ForgeOperation.MILESTONE,
            )
    ) {
        ForgeStatus(store, view, Part.CHOICES, enabled)
        if (action != ForgeOperation.CREATE)
            Text("Apply replaces the entire field. Clear removes all values.")
        if (form.needsReplacement(issue))
            Text("Only part of the current set was read. Choose all values to keep or clear it.")
        for (field in
            listOf(ForgeOperation.LABELS, ForgeOperation.ASSIGNEES, ForgeOperation.MILESTONE)) if (
            action == field || action == ForgeOperation.CREATE
        )
            key(field) { Choices(input, form, field, view.choices, ::edit) }
    }
    if (
        action == ForgeOperation.CREATE ||
            action == ForgeOperation.ADD ||
            action == ForgeOperation.CLOSE && form.reason == "duplicate"
    ) {
        val label =
            when (action) {
                ForgeOperation.CREATE -> "Sub-issue of"
                ForgeOperation.ADD -> "Child issue"
                else -> "Duplicate of"
            }
        WriteField(input, label, "number", { related }, 10) { copy(related = it) }
        WriteField(input, "Search issues", "search", { searches["issue"].orEmpty() }, 256) {
            copy(searches = searches + ("issue" to it))
        }
        Action("Search issues", "find-issue", enabled = enabled) { store.related(form) }
        ForgeStatus(store, view, Part.RELATED, enabled)
        view.related?.let { page ->
            for (row in page.items) ForgeButton("#${row.key} ${row.title}", "choose-${row.key}") {
                edit(form.copy(related = row.key))
            }
            if (page.incomplete) Text("More issues may be available. Enter an issue number.")
        }
    }
}

@Composable
private fun Choices(
    input: FormInput,
    form: ForgeForm,
    field: ForgeOperation,
    choices: ForgeChoices?,
    edit: (ForgeForm) -> Unit,
) {
    val people = field == ForgeOperation.ASSIGNEES
    val milestone = field == ForgeOperation.MILESTONE
    val query = form.searches[field.name].orEmpty()
    val selected = if (people) form.assignees else form.labels
    val max =
        when {
            milestone -> 255
            people -> 39
            else -> 100
        }
    fun set(values: List<String>) {
        val next =
            form.copy(
                complete = true,
                replacementChosen = true,
                searches = form.searches - field.name,
            )
        edit(if (people) next.copy(assignees = values) else next.copy(labels = values))
    }
    WriteField(
        input,
        "Find ${field.label.lowercase()}",
        "find-$field",
        { searches[field.name].orEmpty() },
        max,
    ) {
        copy(searches = searches + (field.name to it))
    }
    if (milestone) {
        WriteField(input, "Milestone number", "milestone", { this.milestone }, 10) {
            copy(milestone = it)
        }
        LazyRow {
            items(
                choices?.milestones?.items.orEmpty().filter {
                    it.title.lowercase().contains(query.lowercase())
                }
            ) { m ->
                ForgeButton("#${m.number} ${m.title}", "milestone-${m.number}") {
                    edit(form.copy(milestone = m.number.toString()))
                }
            }
        }
    } else {
        val items =
            if (people) choices?.assignable?.items.orEmpty().map { it.login }
            else choices?.labels?.items.orEmpty().map { it.name }
        fun valid(value: String) = validNames(selected + value, people)
        LazyRow {
            itemsIndexed(selected) { i, name ->
                ForgeButton("Remove $name", "remove-$field-$i") { set(selected - name) }
            }
        }
        LazyRow {
            itemsIndexed(items.filter { it.lowercase().contains(query.lowercase()) }) { i, name ->
                ForgeButton(name, "choose-$field-$i", valid(name)) { set(selected + name) }
            }
        }
        Action(
            if (people) "Add exact login" else "Add exact label",
            "exact-$field",
            enabled = valid(query),
        ) {
            set(selected + query)
        }
        if (query.isNotEmpty() && !valid(query))
            Text(
                if (people) "Use at most 10 distinct logins without controls."
                else "Use at most 50 distinct non-blank labels."
            )
        val login = form.place.destination.login
        if (people)
            Action("Assign yourself", "write-self", enabled = valid(login)) {
                set(selected + login)
            }
    }
    if (
        when {
            people -> choices?.assignable?.more
            milestone -> choices?.milestones?.more
            else -> choices?.labels?.more
        } == true
    )
        Text(
            "More ${if(milestone)"milestones" else field.label.lowercase()} available. Enter an exact value."
        )
    Action("Clear ${field.label.lowercase()}", "clear-$field") {
        if (milestone) edit(form.copy(milestone = "")) else set(emptyList())
    }
}

internal fun Anchor.label() =
    "$path · $side · " + (startLine?.let { "lines $it–$line" } ?: "line $line")

/** An operation a person can start on the open item, or on one of its sub-issues. */
internal class ForgeControl(
    val action: ForgeOperation,
    val child: Int? = null,
    val problem: String? = null,
    val label: String = if (child == null) action.label else "Remove #$child",
) {
    val tag: String
        get() = if (child == null) "write-$action" else "write-remove-$child"
}

internal fun Browser.controls(): List<ForgeControl> = buildList {
    if (anchor != null) add(ForgeControl(ForgeOperation.LINE))
    for (action in ForgeOperation.entries.filter(::offers)) {
        if (action in setOf(ForgeOperation.ASK, ForgeOperation.AGAIN, ForgeOperation.WITHDRAW))
            continue
        if (action == ForgeOperation.REMOVE)
            for (child in detail?.subIssueItems.orEmpty()) add(ForgeControl(action, child.number))
        else if (action == ForgeOperation.MERGE) {
            val pull = checkNotNull(selection.pull)
            val below = pull.waitingFor()
            val label =
                if (below == null) action.label
                else "Merge into ${forgeLine(pull.summary.base).text} · Base PR #$below"
            add(ForgeControl(action, problem = pull.mergeProblem(), label = label))
        } else add(ForgeControl(action))
    }
}

/**
 * The one or two operations that sit in the bar under an item: a quiet one first, then the one that
 * fits the state best.
 */
internal fun Browser.mainControls(controls: List<ForgeControl>): List<ForgeControl> {
    fun find(action: ForgeOperation) = controls.find { it.action == action && it.child == null }
    val pull = selection.pull
    return when {
        selection.runId != null || tab == ForgeTab.RUNS ->
            listOfNotNull(
                find(ForgeOperation.ALL).takeIf { find(ForgeOperation.FAILED) != null },
                find(ForgeOperation.FAILED)
                    ?: find(ForgeOperation.APPROVE_RUN)
                    ?: find(ForgeOperation.CANCEL)
                    ?: find(ForgeOperation.ALL),
            )
        tab == ForgeTab.PULLS -> {
            val summary = pull?.summary
            val asked = login != null && pull?.requestedReviewers?.any { it.login == login } == true
            val main =
                when {
                    asked -> find(ForgeOperation.REVIEW)
                    summary?.state == "open" && pull.mergeProblem() == null ->
                        find(ForgeOperation.MERGE)
                    summary?.state == "draft" && summary.author?.login == login ->
                        find(ForgeOperation.READY)
                    else -> null
                }
            listOfNotNull(find(ForgeOperation.COMMENT), main)
        }
        else -> listOfNotNull(find(ForgeOperation.COMMENT))
    }
}

/** What a button in the bar says, shorter than the menu. */
internal val ForgeControl.barLabel
    get() =
        when (action) {
            ForgeOperation.READY -> "Mark ready"
            ForgeOperation.FAILED -> "Rerun failed"
            ForgeOperation.ALL -> "Rerun all"
            else -> label
        }

internal val ForgeOperation.icon
    get() =
        when (this) {
            ForgeOperation.CREATE,
            ForgeOperation.ADD -> LineIcons.plus
            ForgeOperation.EDIT -> LineIcons.pencil
            ForgeOperation.COMMENT,
            ForgeOperation.LINE,
            ForgeOperation.REPLY -> LineIcons.messagesSquare
            ForgeOperation.CLOSE -> LineIcons.circleX
            ForgeOperation.REOPEN -> LineIcons.circleDot
            ForgeOperation.LABELS -> LineIcons.pin
            ForgeOperation.ASSIGNEES -> LineIcons.circleCheck
            ForgeOperation.MILESTONE -> LineIcons.calendarClock
            ForgeOperation.REMOVE -> LineIcons.x
            ForgeOperation.ALL,
            ForgeOperation.FAILED -> LineIcons.refreshCw
            ForgeOperation.APPROVE_RUN -> LineIcons.check
            ForgeOperation.CANCEL -> LineIcons.square
            ForgeOperation.WITHDRAW -> LineIcons.x
            ForgeOperation.AGAIN,
            ForgeOperation.ASK,
            ForgeOperation.REVIEW -> LineIcons.circleCheck
            ForgeOperation.RESOLVE,
            ForgeOperation.READY -> LineIcons.check
            ForgeOperation.UNRESOLVE -> LineIcons.circleDot
            ForgeOperation.DRAFT -> LineIcons.file
            ForgeOperation.REVERT,
            ForgeOperation.UPDATE -> LineIcons.gitBranch
            ForgeOperation.MERGE -> LineIcons.gitMerge
            ForgeOperation.ENABLE -> LineIcons.zap
            ForgeOperation.DISABLE -> LineIcons.x
        }

/** Whether operations on [view] can start now: it is ready and nothing is being sent there. */
@Composable
internal fun forgeReady(store: ForgeStore, view: Browser): Boolean {
    val pending by store.work.pending.collectAsState()
    val place = store.place(view)
    return store.ready(view) && (place == null || pending.none { it.conflicts(place) })
}

@Composable
private fun ForgeControlButton(
    store: ForgeStore,
    view: Browser,
    control: ForgeControl,
    enabled: Boolean,
    modal: Boolean,
    modifier: Modifier = Modifier,
    look: Look = Look.OUTLINED,
) {
    var returning by remember(store, view.version, control.tag) { mutableStateOf(false) }
    val focus = remember(control.tag) { FocusRequester() }
    if (!modal && returning)
        LaunchedEffect(control.tag) {
            withFrameNanos {}
            if (enabled && store.state.value.visit == view.visit) focus.requestFocus()
            returning = false
        }
    Box(modifier.focusRequester(focus).focusProperties { canFocus = enabled }) {
        Action(
            control.barLabel,
            control.tag,
            Modifier.fillMaxWidth().heightIn(min = 48.dp),
            enabled = enabled && control.problem == null,
            look = look,
        ) {
            store.begin(control.action, view, control.child)
            if (control.action.question || control.action.draft) returning = true
        }
    }
}

/** The bar under an open item: Start session when [start] is given, then the main operations. */
@Composable
internal fun ForgeBar(
    store: ForgeStore,
    view: Browser,
    main: List<ForgeControl>,
    start: (() -> Unit)?,
    startEnabled: Boolean,
) {
    if (main.isEmpty() && start == null) return
    val enabled = forgeReady(store, view)
    val modal = view.form != null || view.question != null || view.full
    HorizontalDivider()
    val comment = main.find { it.action == ForgeOperation.COMMENT && it.child == null }
    val activity =
        view.selection.pull != null &&
            view.selection.runId == null &&
            view.selection.section == PullTab.Activity
    if (activity && comment != null && start == null) {
        CommentField(
            enabled && !modal,
            Modifier.fillMaxWidth()
                .padding(start = 16.dp, top = 10.dp, end = 16.dp, bottom = 6.dp)
                .testTag(comment.tag),
        ) {
            store.begin(comment.action, view, comment.child)
        }
        return
    }
    main
        .firstNotNullOfOrNull { it.problem }
        ?.let {
            Text(
                revealHidden(it.forgePlain()),
                Modifier.padding(horizontal = 16.dp),
                inlineContent = marks,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, top = 10.dp, end = 16.dp, bottom = 6.dp),
        Arrangement.spacedBy(10.dp),
        Alignment.CenterVertically,
    ) {
        main.forEachIndexed { i, control ->
            ForgeControlButton(
                store,
                view,
                control,
                enabled,
                modal,
                Modifier.weight(1f),
                if (i > 0 && i == main.lastIndex && start == null) Look.FILLED else Look.TONAL,
            )
        }
        if (start != null)
            Action(
                "Start session",
                "forge-start",
                Modifier.weight(1f).heightIn(min = 48.dp),
                enabled = startEnabled,
                look = Look.FILLED,
                onClick = start,
            )
    }
}

@Composable
internal fun ReviewerRow(
    name: String,
    modifier: Modifier = Modifier,
    action: @Composable () -> Unit = {},
) {
    Row(
        modifier.fillMaxWidth().heightIn(min = touchTarget),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Disc(true, fillColor(), 24.dp) {
            Text(
                name.take(1).uppercase(),
                Modifier.clearAndSetSemantics {},
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelSmall,
            )
        }
        Text(name.forgePlain(), Modifier.weight(1f))
        action()
    }
}
