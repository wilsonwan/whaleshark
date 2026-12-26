package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

internal fun LazyListScope.commitItems(pull: PullDetail, now: Long) {
    item(contentType = "heading") { PullHeading("Commits", Modifier.bleed(20.dp)) }
    if (pull.commits.size < pull.commitsTotal)
        item { ForgeQuiet("Showing ${pull.commits.size} of ${pull.commitsTotal} commits") }
    items(pull.commits, key = { "commit-${it.id}" }, contentType = { "commit" }) { c ->
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 40.dp)
                .padding(horizontal = 4.dp)
                .semantics(mergeDescendants = true) {}
                .testTag("commit-${c.id.take(8)}"),
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.circleDot, contentDescription = null, Modifier.size(16.dp), tint = muted)
            Text(
                remember(c.headline) { forgeLine(c.headline) },
                Modifier.weight(1f),
                inlineContent = marks,
                color = muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                fontSize = 14.sp,
            )
            Text(c.id.take(7), color = muted, fontFamily = FontFamily.Monospace, fontSize = 12.sp)
            Text(ago(c.committedAt, now), color = muted, fontSize = 12.sp)
        }
    }
}

internal data class FileLook(val head: String, val blob: String?, val deleted: Boolean) {
    fun matches(current: FileLook) =
        if (blob == null || current.blob == null) head == current.head
        else deleted == current.deleted && (deleted || blob == current.blob)
}

internal data class LookKey(
    val repository: ForgeRepository?,
    val number: Int?,
    val base: String?,
    val path: String,
)

private fun Browser.lookKey(file: ChangedFile): LookKey {
    val pull = selection.pull?.summary
    return LookKey(repository, pull?.number, pull?.base, file.oldPath ?: file.path)
}

private fun PullDetail.look(file: ChangedFile) =
    FileLook(summary.headCommit, file.blob, file.change == ChangeKind.DELETED)

internal fun LazyListScope.fileItems(
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    viewed: MutableMap<LookKey, FileLook>,
) {
    val files = view.selection.files
    val pull = view.selection.pull
    val shown = files?.items.orEmpty()
    if (pull != null && shown.isNotEmpty())
        item(key = "files-viewed", contentType = "progress") {
            val seen = shown.count { viewed[view.lookKey(it)]?.matches(pull.look(it)) == true }
            Column(
                Modifier.padding(horizontal = 4.dp, vertical = 6.dp).testTag("files-viewed"),
                Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    "$seen of ${shown.size} viewed",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 13.sp,
                )
                LinearProgressIndicator(
                    progress = { seen.toFloat() / shown.size },
                    Modifier.fillMaxWidth(),
                    drawStopIndicator = {},
                )
            }
        }
    itemsIndexed(shown, key = { _, f -> "file-${f.path}" }, contentType = { _, _ -> "file" }) {
        i,
        file ->
        val key = view.lookKey(file)
        val current = pull?.look(file)
        val previous = viewed[key]
        val seen = current != null && previous?.matches(current) == true
        val changed = !seen && previous?.blob != null && current?.blob != null
        FileRow(
            file,
            "file-$i",
            enabled,
            seen = seen,
            changed = changed,
            onSeen =
                current?.let { look ->
                    { if (seen) viewed.remove(key) else viewed[key] = look }
                },
        ) {
            store.openFile(file.path)
        }
        if (changed)
            ForgeButton("Only what is new", "file-$i-new", enabled = enabled) {
                store.openFile(file.path, previous.head)
            }
    }
    item {
        ForgeStatus(store, view, Part.FILES, enabled)
        if (files != null) {
            if (files.unreadable > 0) ForgeQuiet("${files.unreadable} unreadable files")
            if (files.filesCapped) ForgeQuiet("GitHub lists only the first 3,000 changed files.")
            if (files.next != null)
                Action(
                    "Load more files",
                    "more-files",
                    enabled = enabled && Part.FILES !in view.busy,
                    onClick = store::moreFiles,
                )
        }
    }
}

/** A changed file: its name and folder, its size of change, and a mark for having looked at it. */
@Composable
private fun FileRow(
    file: ChangedFile,
    tag: String,
    enabled: Boolean,
    seen: Boolean,
    changed: Boolean,
    onSeen: (() -> Unit)?,
    open: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val palette = LocalWhalesharkColors.current
    val state = file.change.forgeState()
    val name = file.path.substringAfterLast('/')
    val folder = file.path.substringBeforeLast('/', "")
    val below =
        listOfNotNull(
                folder.takeIf { it.isNotEmpty() },
                file.oldPath?.let { "from $it" },
                "new".takeIf { file.change == ChangeKind.ADDED },
                "deleted".takeIf { file.change == ChangeKind.DELETED },
                "Binary".takeIf { file.binary },
            )
            .joinToString(" · ")
    Row(
        Modifier.fillMaxWidth().heightIn(min = 56.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f)
                .clickable(
                    enabled = enabled,
                    onClickLabel = "Open file",
                    role = Role.Button,
                    onClick = open,
                )
                .testTag(tag)
                .padding(start = 4.dp, top = 8.dp, bottom = 8.dp),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                if (file.change == ChangeKind.ADDED) LineIcons.plus else LineIcons.file,
                contentDescription = state.words,
                Modifier.size(20.dp),
                tint =
                    if (file.change == ChangeKind.ADDED) state.tint() else colors.onSurfaceVariant,
            )
            Column(Modifier.weight(1f)) {
                Text(
                    fileLabel(name),
                    inlineContent = marks,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = 15.sp,
                )
                if (changed)
                    Text(
                        "Changed since you looked",
                        color = palette[ColorTokens.statusWorking],
                        fontSize = 12.sp,
                    )
                if (below.isNotEmpty())
                    Text(
                        fileLabel(below),
                        inlineContent = marks,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        fontSize = 12.sp,
                    )
            }
            if (file.additions > 0)
                Text(
                    "+${file.additions}",
                    color = palette[ColorTokens.statusDone],
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            if (file.deletions > 0)
                Text(
                    "−${file.deletions}",
                    color = palette[ColorTokens.statusError],
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
        }
        if (onSeen != null)
            Box(
                Modifier.size(48.dp)
                    .toggleable(seen, role = Role.Checkbox, onValueChange = { onSeen() })
                    .semantics { contentDescription = "Viewed" }
                    .testTag("$tag-viewed"),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    if (seen) LineIcons.circleCheck else LineIcons.circle,
                    contentDescription = null,
                    Modifier.size(20.dp),
                    tint = if (seen) colors.primary else colors.onSurfaceVariant,
                )
            }
    }
}

@Composable
internal fun DiffPane(
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    position: LazyListState,
    viewed: MutableMap<LookKey, FileLook>,
    thread: @Composable (ForgeThread) -> Unit,
) {
    val s = view.selection
    val diff = s.diff
    val pull = s.pull
    if (diff != null && diff.hidden == null && s.since == null && pull != null) {
        val file = s.files?.items?.find { it.path == diff.diff.path }
        if (file != null) {
            val key = view.lookKey(file)
            val current = pull.look(file)
            LaunchedEffect(key, current) {
                val previous = viewed[key]
                if (previous?.blob == null || current.blob == null) viewed[key] = current
            }
        }
    }
    val rows =
        remember(diff, s.pull?.threads, s.since) {
            diff
                ?.diff
                ?.rows(if (s.since == null) s.pull?.threads.orEmpty() else emptyList())
                .orEmpty()
        }
    val words = rememberChangedWords(remember(diff) { listOfNotNull(diff?.diff) })
    val inOrder = remember(words) { words.firstOrNull().orEmpty().flatten() }
    val interactive = enabled && store.canChoose(view)
    LazyColumn(
        Modifier.fillMaxSize().testTag("forge-diff"),
        state = position,
        contentPadding = PaddingValues(vertical = 12.dp),
    ) {
        item {
            Column(Modifier.padding(horizontal = pageEdge).padding(bottom = 8.dp)) {
                Text(fileLabel(s.path.orEmpty()), inlineContent = marks)
                when (diff?.fallback) {
                    "history" ->
                        ForgeQuiet(
                            "Earlier commit no longer in this pull request. Showing the whole change."
                        )
                    "unavailable" ->
                        ForgeQuiet("Cannot compare these commits. Showing the whole change.")
                }
                if (s.since != null)
                    ForgeButton("Whole change", "whole-change", enabled = enabled) {
                        s.path?.let { store.openFile(it) }
                    }
                ForgeStatus(store, view, Part.DIFF, enabled)
                ForgeStatus(store, view, Part.EXPAND, enabled)
                if (!enabled && diff != null) Text("Showing previous data")
                if (diff != null) {
                    diff.added?.let { Text("$it additions · ${diff.removed} deletions") }
                    when (diff.hidden) {
                        "binary" -> Text("Binary file")
                        "too-large" -> Text("The patch is too large.")
                        "not-utf8" -> Text("The patch is not UTF-8.")
                        "unavailable" -> Text("GitHub does not show this file's changes.")
                    }
                }
            }
        }
        itemsIndexed(rows) { index, row ->
            val sides =
                listOfNotNull(row.old?.let { "old" to it }, row.new?.let { "new" to it }).filter {
                    it.second in 1..Int.MAX_VALUE.toLong()
                }
            val start = view.anchor
            val primary = sides.find { it.first == start?.side } ?: sides.lastOrNull()
            val selectable = interactive && primary != null
            fun selectLine() {
                val (side, n) = primary ?: return
                store.choose(
                    view,
                    side,
                    n,
                    start != null && start.side == side && n > (start.startLine ?: start.line),
                )
            }
            Row(
                Modifier.fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .testTag("diff-line-$index")
                    .combinedClickable(
                        enabled = selectable,
                        onClickLabel = "Select line or range end",
                        onLongClickLabel = "Select line or range end",
                        onLongClick = ::selectLine,
                        onClick = ::selectLine,
                    )
                    .semantics {
                        if (selectable)
                            customActions = sides.flatMap { (side, n) ->
                                buildList {
                                    add(
                                        CustomAccessibilityAction("Select $side line $n") {
                                            store.choose(view, side, n)
                                            true
                                        }
                                    )
                                    if (
                                        start != null &&
                                            start.side == side &&
                                            n > (start.startLine ?: start.line)
                                    )
                                        add(
                                            CustomAccessibilityAction(
                                                "End range at $side line $n"
                                            ) {
                                                store.choose(view, side, n, true)
                                                true
                                            }
                                        )
                                }
                            }
                    }
                    .horizontalScroll(rememberScrollState())
            ) {
                DiffText(
                    row.line,
                    coordinates = "${row.old?:" "}  ${row.new?:" "}  ",
                    changed = inOrder.getOrNull(index).orEmpty(),
                    inset = pageEdge,
                )
            }
            if (
                start != null &&
                    sides.any { it.first == start.side && it.second == start.line.toLong() }
            )
                Row(
                    Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = pageEdge)
                ) {
                    for ((side, n) in sides) Action(
                        "Select $side line $n",
                        "side-$side-$index",
                        enabled = selectable,
                    ) {
                        store.choose(view, side, n)
                    }
                }
            for (t in row.threads) Box(Modifier.padding(horizontal = pageEdge, vertical = 4.dp)) {
                thread(t)
            }
        }
    }
}

internal fun LazyListScope.runItems(
    store: ForgeStore,
    view: Browser,
    run: RunDetail,
    enabled: Boolean,
) {
    val requested = view.selection.requestedJob
    item {
        val time = rememberTimeWords()
        with(run.summary) {
            ForgeFacts(
                listOfNotNull(
                    "Attempt" to "$attempt",
                    "Commit" to headCommit.take(12),
                    "Created" to time.dated(createdAt),
                    startedAt?.let { "Started" to time.dated(it) },
                    "PRs" to
                        (pullRequests
                            .joinToString { "#$it" }
                            .ifEmpty {
                                run.approval?.let { "#${it.number}" } ?: "None"
                            } + if (pullRequestsMore) ", more on GitHub" else ""),
                )
            )
        }
        if (requested != null && run.jobs.any { it.id == requested })
            ForgeButton("Open log for requested job $requested", "requested-log", enabled) {
                store.openLog(requested)
            }
        if (requested != null && run.jobs.none { it.id == requested }) {
            Revealed("Job $requested is missing from the latest attempt.")
            ForgeButton("Open log for job $requested", "missing-log", enabled) {
                store.openLog(requested)
            }
        }
        ForgeHeading("Jobs")
    }
    for (job in
        run.jobs.sortedBy { it.task.result !in setOf("failed", "timed-out", "needs-action") }) {
        item {
            val github = githubOpener(job.url)
            val time = rememberTimeWords()
            ForgeLine(
                job.task.forgeState(),
                fileLabel(job.task.name),
                job.task.timing(time)?.let { AnnotatedString(it) },
                Modifier.padding(top = 8.dp).testTag("log-${job.id}"),
                enabled = enabled,
                clickLabel = "Open log",
                onClick = { store.openLog(job.id) },
            ) {
                if (github != null)
                    IconAction(LineIcons.globe, "Open on GitHub", "job-url-${job.id}") { github() }
            }
        }
        items(job.steps) { step ->
            ForgeLine(
                step.task.forgeState(),
                fileLabel("${step.number}. ${step.task.name}"),
                step.task.timing(rememberTimeWords())?.let { AnnotatedString(it) },
                Modifier.padding(start = 32.dp),
                small = true,
            )
        }
        if (job.stepsMore > 0)
            item {
                Box(Modifier.padding(start = 60.dp)) { ForgeQuiet("${job.stepsMore} more steps") }
            }
    }
    if (run.jobsMore > 0) item { ForgeQuiet("${run.jobsMore} more jobs") }
}

@Composable
internal fun LogPane(store: ForgeStore, view: Browser, enabled: Boolean) {
    val time = rememberTimeWords()
    val log = view.selection.log ?: return
    val page = log.page
    val lines = page?.lines.orEmpty()
    val position =
        androidx.compose.runtime.retain.retain(store, log.job, view.version) { LazyListState() }
    val context = LocalContext.current
    val hits = log.hits
    val name =
        fileLabel(
            "Log for job ${log.job} " +
                view.selection.run?.jobs?.find { it.id == log.job }?.task?.name.orEmpty()
        )
    Column(Modifier.padding(horizontal = pageEdge).padding(top = 12.dp)) {
        Text(name, inlineContent = marks)
        if (!enabled && page != null) Text("Showing previous data")
        ForgeStatus(store, view, Part.LOG, enabled)
        if (page != null) {
            if (page.dropped > 0) Text("${page.dropped} earlier lines dropped")
            if (lines.isEmpty()) Text("The log is empty.")
        }
    }
    if (page == null || lines.isEmpty()) return
    val ready = enabled && Part.LOG !in view.busy
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = pageEdge)) {
        Action(
            "Load earlier",
            "log-earlier",
            enabled = ready && lines.first().line > 1,
            onClick = store::earlier,
        )
        Action(
            "Load later",
            "log-later",
            enabled = ready && lines.last().line < page.total,
            onClick = store::later,
        )
        Action("Copy lines", "log-copy") {
            val text =
                position.layoutInfo.visibleItemsInfo
                    .mapNotNull { item ->
                        lines.getOrNull(item.index)?.takeIf { it.line == item.key }?.text
                    }
                    .joinToString("\n")
            if (position.layoutInfo.visibleItemsInfo.isNotEmpty())
                context
                    .getSystemService(ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText("Log lines", text))
        }
    }
    Row(Modifier.padding(horizontal = pageEdge)) {
        OutlinedTextField(
            log.query,
            store::query,
            Modifier.weight(1f).testTag("log-query"),
            label = { Text("Search in log") },
            singleLine = true,
            enabled = enabled,
        )
        Action(
            "Search",
            "log-search",
            enabled = enabled && log.query.isNotEmpty(),
            onClick = store::find,
        )
    }
    Column(Modifier.padding(horizontal = pageEdge)) {
        ForgeStatus(store, view, Part.MATCHES, enabled)
    }
    if (hits != null) {
        Text(
            "${hits.matches.size} matches" +
                if (hits.more) " · More matches: narrow the search" else "",
            Modifier.padding(horizontal = pageEdge).semantics {
                liveRegion = LiveRegionMode.Polite
            },
        )
        LazyRow(contentPadding = PaddingValues(horizontal = pageEdge)) {
            item {
                Action("Previous", "log-previous", enabled = enabled && log.index > 0) {
                    store.jump(log.index - 1)
                }
            }
            item {
                Action("Next", "log-next", enabled = enabled && log.index + 1 < hits.matches.size) {
                    store.jump(log.index + 1)
                }
            }
            itemsIndexed(hits.matches) { i, n ->
                Action("Line $n", "hit-$i", enabled = enabled) { store.jump(i) }
            }
        }
    }
    LaunchedEffect(log.focus, log.jump, enabled) {
        val target = log.focus ?: return@LaunchedEffect
        val index = lines.indexOfFirst { it.line == target }
        if (enabled && index >= 0 && store.state.value.selection.log === log)
            position.scrollToItem(index)
    }
    LazyColumn(
        Modifier.fillMaxSize().testTag("log-lines").semantics { contentDescription = name.text },
        state = position,
        contentPadding = PaddingValues(vertical = 12.dp),
    ) {
        items(lines, key = { it.line }) { line ->
            val focus = remember { FocusRequester() }
            val text =
                remember(line, time) {
                    fileLabel(
                        "${line.line} " +
                            (line.time?.let { time.dated(it) + " " } ?: "") +
                            line.text +
                            if (line.cut) " · Shortened" else ""
                    )
                }
            Text(
                text,
                Modifier.testTag("line-${line.line}")
                    .focusRequester(focus)
                    .focusable()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = pageEdge),
                inlineContent = marks,
                softWrap = false,
                fontFamily = FontFamily.Monospace,
            )
            if (line.line == log.focus)
                LaunchedEffect(log.jump, enabled) {
                    if (enabled && store.state.value.selection.log === log) focus.requestFocus()
                }
        }
    }
}
