package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import java.net.URI

internal fun githubLink(value: String?): String? {
    if (value == null || value.codePointCount(0, value.length) > 2000 || '\\' in value) return null
    if (
        value.codePoints().anyMatch {
            Character.isISOControl(it) ||
                Character.isWhitespace(it) ||
                Character.isSpaceChar(it) ||
                Character.getType(it) == Character.FORMAT.toInt()
        }
    )
        return null
    val uri = runCatching { URI(value) }.getOrNull() ?: return null
    return value.takeIf {
        uri.scheme.equals("https", true) &&
            !uri.host.isNullOrEmpty() &&
            uri.rawUserInfo == null &&
            uri.port <= 65535
    }
}

@Composable
private fun GitHub(url: String?) {
    val link = githubLink(url) ?: return
    var show by remember(link) { mutableStateOf(false) }
    Action("Open on GitHub", "forge-url") { show = true }
    if (show) LinkDialog(link) { show = false }
}

@Composable
private fun Related(label: String, issue: ForgeRelated, store: ForgeStore, enabled: Boolean) {
    ForgeButton(
        "$label #${issue.number} ${issue.title} · ${issue.state}",
        "related-${issue.number}",
        enabled,
    ) {
        store.open(issue.number.toString())
    }
}

@Composable
internal fun ForgeDetailPane(
    store: ForgeStore,
    view: Browser,
    enabled: Boolean,
    proposal: IssueProposal,
    linked: (String) -> Unit,
) {
    val detail = view.detail
    val row = if (view.tab == ForgeTab.ISSUES) detail else view.row
    val cache =
        remember(store, view.repository, view.item, view.version, view.expanded?.id) {
            MarkdownCache()
        }
    val focus = remember { FocusRequester() }
    val position = androidx.compose.runtime.retain.retain(store, view.item) { LazyListState() }
    fun source(id: String, version: Long, text: String) =
        MarkdownSource(
            "${store.project.length}:${store.project}/${view.item}/$id",
            listOf(id to version),
            text,
            false,
            reveal = true,
        )
    PullToRefreshBox(
        Part.DETAIL in view.busy,
        { if (enabled) store.refresh() },
        Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("forge-detail"),
            state = position,
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item {
                ForgeStatus(store, view, Part.DETAIL, enabled)
                if (row != null) {
                    Text(
                        revealHidden(row.description().forgePlain()),
                        Modifier.testTag("forge-title")
                            .focusRequester(focus)
                            .focusable()
                            .semantics { heading() },
                        inlineContent = marks,
                    )
                    LaunchedEffect(row.key) {
                        if (
                            store.state.value.item == row.key && position.firstVisibleItemIndex == 0
                        )
                            focus.requestFocus()
                    }
                    if (view.staleSummary != null)
                        Text("Showing the previous summary. The refreshed list is incomplete.")
                    GitHub(row.url)
                    if (row is ForgePull)
                        row.sessions.firstOrNull()?.let { id ->
                            Action("Linked to a session", "forge-linked", enabled) { linked(id) }
                        }
                } else if (view.tab != ForgeTab.ISSUES) {
                    ForgeStatus(store, view, Part.LIST, enabled)
                    if (
                        Part.LIST !in view.busy &&
                            Part.LIST !in view.errors &&
                            view.list.page != null
                    )
                        if (view.list.page?.incomplete == true)
                            Text("This item is outside the results shown so far.")
                        else Text("This item is no longer in the list.")
                }
            }
            if (detail != null) {
                item {
                    Revealed(
                        "Created ${forgeDate(detail.createdAt)} ${detail.stateReason.orEmpty()}"
                    )
                    Action(
                        "Start session",
                        "forge-start",
                        enabled && Part.DETAIL !in view.busy && Part.START !in view.busy,
                    ) {
                        proposal.prepare()
                    }
                    ForgeStatus(store, view, Part.START, enabled)
                    proposal.warning?.let { Revealed(it) }
                    detail.parent?.let { Related("Parent", it, store, enabled) }
                    Markdown(source("body", detail.updatedAt, detail.body), cache) {}
                    if (detail.cut) Text("Description shortened")
                    for (child in detail.subIssueItems) Related("Sub-issue", child, store, enabled)
                    if (detail.subIssuesMore) Text("More sub-issues on GitHub")
                    ForgeStatus(store, view, Part.EXPAND, enabled)
                }
                items(detail.commentPage.items) { original ->
                    val expanded = view.expanded?.takeIf { it.id == original.id }
                    val note = expanded ?: original
                    Column(Modifier.fillMaxWidth().testTag("comment-${note.id}")) {
                        HorizontalDivider()
                        Revealed("${note.author?.login ?: "ghost"} · ${forgeDate(note.createdAt)}")
                        if (note.fromApp == true) Text("Sent from Whaleshark")
                        Markdown(
                            source(
                                "comment/${note.id}/${expanded!=null}",
                                note.updatedAt,
                                note.body,
                            ),
                            cache,
                        ) {}
                        if (note.cut) {
                            Text("Comment shortened")
                            if (expanded == null)
                                Action(
                                    "Show the whole comment",
                                    "expand-${note.id}",
                                    enabled && Part.EXPAND !in view.busy,
                                ) {
                                    store.expand(note.id)
                                }
                        }
                    }
                }
                item {
                    ForgeStatus(store, view, Part.COMMENTS, enabled)
                    if (view.moreComments)
                        Action(
                            "Load more",
                            "more-comments",
                            enabled && Part.COMMENTS !in view.busy,
                            store::comments,
                        )
                    else if (detail.commentPage.next != null || view.overflow)
                        Text("Showing the first 200 comments.")
                }
            }
        }
    }
    proposal.replace?.let {
        Confirm(
            "Replace the message you were writing in New session?",
            "Replace",
            proposal::cancel,
            it,
        )
    }
}
