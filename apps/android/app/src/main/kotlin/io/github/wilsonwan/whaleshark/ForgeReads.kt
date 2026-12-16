package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal fun LazyListScope.commitItems(pull: PullDetail) {
    if (pull.commits.size < pull.commitsTotal)
        item { ForgeQuiet("Showing ${pull.commits.size} of ${pull.commitsTotal} commits") }
    items(pull.commits) { c ->
        ForgeLine(
            ForgeState(LineIcons.circleDot, "", null),
            revealHidden(c.headline.forgePlain()),
            revealHidden(
                "${c.id.take(8)} · ${c.author?.login ?: "ghost"} · ${forgeDate(c.committedAt)}"
                    .forgePlain()
            ),
        )
    }
}

internal fun LazyListScope.checkItems(store: ForgeStore, pull: PullDetail, enabled: Boolean) {
    item {
        with(pull.summary.checks.counts) {
            ForgeQuiet("$passed passed · $failed failed · $pending pending · $skipped skipped")
        }
        if (pull.truncated) ForgeQuiet("Showing ${pull.checks.size} checks. More on GitHub.")
    }
    itemsIndexed(pull.checks.sortedBy { it.state != "failed" }) { i, c ->
        val inApp = c.run != null && c.job != null
        val open = if (inApp) ({ store.check(c) }) else githubOpener(c.url)
        ForgeLine(
            checkState(c.state),
            fileLabel(c.name),
            null,
            Modifier.testTag(if (inApp) "check-$i" else "check-url-$i"),
            enabled = enabled || !inApp,
            clickLabel = if (inApp) "Open run and job" else "Open on GitHub",
            onClick = open,
        )
    }
}

internal fun LazyListScope.fileItems(store: ForgeStore, view: Browser, enabled: Boolean) {
    val files = view.selection.files
    itemsIndexed(files?.items.orEmpty()) { i, file ->
        val detail = buildString {
            file.oldPath?.let { append("from $it · ") }
            append("+${file.additions} −${file.deletions}")
            if (file.binary) append(" · Binary")
        }
        ForgeLine(
            file.change.forgeState(),
            fileLabel(file.path),
            fileLabel(detail),
            Modifier.testTag("file-$i"),
            enabled = enabled,
            clickLabel = "Open file",
            onClick = { store.openFile(file.path) },
        )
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

@Composable
internal fun DiffPane(
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    position: LazyListState,
    thread: @Composable (ForgeThread) -> Unit,
) {
    val s = view.selection
    val diff = s.diff
    val rows =
        remember(diff, s.pull?.threads) { diff?.diff?.rows(s.pull?.threads.orEmpty()).orEmpty() }
    val interactive = enabled && store.canChoose(view)
    LazyColumn(Modifier.fillMaxSize().testTag("forge-diff"), state = position) {
        item {
            Text(fileLabel(s.path.orEmpty()), inlineContent = marks)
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
                DiffText(row.line, coordinates = "${row.old?:" "}  ${row.new?:" "}  ")
            }
            if (
                start != null &&
                    sides.any { it.first == start.side && it.second == start.line.toLong() }
            )
                Row(Modifier.horizontalScroll(rememberScrollState())) {
                    for ((side, n) in sides) Action(
                        "Select $side line $n",
                        "side-$side-$index",
                        enabled = selectable,
                    ) {
                        store.choose(view, side, n)
                    }
                }
            for (t in row.threads) thread(t)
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
        with(run.summary) {
            ForgeFacts(
                listOfNotNull(
                    "Attempt" to "$attempt",
                    "Commit" to headCommit.take(12),
                    "Created" to forgeDate(createdAt),
                    startedAt?.let { "Started" to forgeDate(it) },
                    "Pull requests" to
                        (pullRequests.joinToString { "#$it" }.ifEmpty { "None" } +
                            if (pullRequestsMore) ", more on GitHub" else ""),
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
            ForgeLine(
                job.task.forgeState(),
                fileLabel(job.task.name),
                job.task.timing()?.let { AnnotatedString(it) },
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
                step.task.timing()?.let { AnnotatedString(it) },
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
    Text(name, inlineContent = marks)
    if (!enabled && page != null) Text("Showing previous data")
    ForgeStatus(store, view, Part.LOG, enabled)
    if (page == null) return
    if (page.dropped > 0) Text("${page.dropped} earlier lines dropped")
    if (lines.isEmpty()) {
        Text("The log is empty.")
        return
    }
    val ready = enabled && Part.LOG !in view.busy
    Row(Modifier.horizontalScroll(rememberScrollState())) {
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
    Row {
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
    ForgeStatus(store, view, Part.MATCHES, enabled)
    if (hits != null) {
        Text(
            "${hits.matches.size} matches" +
                if (hits.more) " · More matches: narrow the search" else "",
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        LazyRow {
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
    ) {
        items(lines, key = { it.line }) { line ->
            val focus = remember { FocusRequester() }
            val text =
                remember(line) {
                    fileLabel(
                        "${line.line} " +
                            (line.time?.let { forgeDate(it) + " " } ?: "") +
                            line.text +
                            if (line.cut) " · Shortened" else ""
                    )
                }
            Text(
                text,
                Modifier.testTag("line-${line.line}")
                    .focusRequester(focus)
                    .focusable()
                    .horizontalScroll(rememberScrollState()),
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
