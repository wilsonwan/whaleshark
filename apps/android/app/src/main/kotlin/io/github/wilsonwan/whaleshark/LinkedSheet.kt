package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.CornerSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.*
import kotlinx.coroutines.delay

private const val UNDO_TIME = 6000L
private val rowIcon = 20.dp
private val rowStart = 16.dp
private val rowGap = 3.dp
private val innerCorner = CornerSize(6.dp)
private val outerCorner = CornerSize(cardCorner)

/** An open Linked sheet of [session]. It outlives folding and a visit to one of the links. */
@Stable
internal class LinkedView(val session: String) {
    val list = LazyListState()
    val field = TextFieldState()
    var entering by mutableStateOf(false)

    /** What was last sent to be linked. A refusal is about this and goes when the text changes. */
    var tried by mutableStateOf("")
}

private val LinkStatus.image: ImageVector
    get() =
        when (icon) {
            LinkIcon.PULL -> LineIcons.gitPullRequest
            LinkIcon.MERGED -> LineIcons.gitMerge
            LinkIcon.CLOSED -> LineIcons.gitPullRequestClosed
            LinkIcon.FAILED -> LineIcons.circleX
            LinkIcon.READY,
            LinkIcon.ISSUE_CLOSED -> LineIcons.circleCheck
            LinkIcon.ISSUE_OPEN -> LineIcons.circleDot
        }

@Composable
internal fun LinkTone.color(): Color {
    val colors = LocalWhalesharkColors.current
    return when (this) {
        LinkTone.QUIET -> MaterialTheme.colorScheme.onSurfaceVariant
        LinkTone.FAILED -> colors[ColorTokens.statusError]
        LinkTone.READY -> colors[ColorTokens.githubOpen]
        LinkTone.MERGED -> colors[ColorTokens.githubMerged]
        LinkTone.CLOSED -> colors[ColorTokens.githubClosed]
        LinkTone.WAITING -> colors[ColorTokens.statusApprBadgeFg]
    }
}

internal val LinkKey.tag
    get() = "link-${repository.name}-$number"

/** The name of its repository when that is not the session's [own]. */
private fun SessionLink.foreign(own: ForgeRepository?) =
    repository.name.takeIf { own != null && !repository.matches(own) }

/** The icon, title and state of a link. The icon is in the middle of its height. */
@Composable
internal fun LinkFacts(
    link: SessionLink,
    place: String?,
    modifier: Modifier = Modifier,
    problem: String? = null,
) {
    val status = link.status()
    val tone = status.tone.color()
    val colors = MaterialTheme.colorScheme
    val title = remember(link.title) { forgeLine(link.title) }
    Row(
        modifier.heightIn(min = 64.dp).padding(start = rowStart, top = 10.dp, bottom = 10.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(status.image, contentDescription = null, Modifier.size(rowIcon), tint = tone)
        Column(Modifier.weight(1f)) {
            Text(
                title,
                inlineContent = marks,
                maxLines = 4,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge,
            )
            Text(
                stateLine(link, status, place, tone),
                color = colors.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            if (problem != null)
                Text(
                    problem,
                    color = colors.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
    }
}

private fun stateLine(
    link: SessionLink,
    status: LinkStatus,
    place: String?,
    tone: Color,
): AnnotatedString = buildAnnotatedString {
    if (place != null) append("$place ")
    append("#${link.number} · ")
    if (status.tone == LinkTone.QUIET) append(status.words)
    else withStyle(SpanStyle(color = tone)) { append(status.words) }
    (link as? PullLink)?.watch?.summary.word()?.let { append(" · $it") }
}

/** What a screen reader says for a link, with where it is in its [stack]. */
internal fun SessionLink.description(
    place: String?,
    stack: PullGroup.Stack? = null,
    problem: String? = null,
): String {
    val kind = if (this is PullLink) "Pull request" else "Issue"
    return listOfNotNull(
            "$kind $number",
            place?.let { "in $it" },
            title.marked(),
            status().words,
            (this as? PullLink)?.let { it.watch?.summary.word() },
            (this as? PullLink)?.let { stack?.place(it) },
            problem,
        )
        .joinToString(", ")
}

private sealed interface Piece {
    val key: String

    data class Heading(val stack: PullGroup.Stack, override val key: String) : Piece

    data class Item(
        val link: SessionLink,
        val stack: PullGroup.Stack?,
        val first: Boolean,
        val last: Boolean,
        val apart: Boolean,
    ) : Piece {
        override val key
            get() = with(link.key) { "$kind $number $repository" }
    }
}

/** Links that are not in a stack stand together in one block, and each stack is its own. */
private fun Links.pieces(): List<Piece> {
    val blocks = mutableListOf<Pair<PullGroup.Stack?, MutableList<SessionLink>>>()
    fun single(link: SessionLink) {
        val open = blocks.lastOrNull()?.takeIf { it.first == null }
        if (open == null) blocks += null to mutableListOf(link) else open.second += link
    }
    for (group in pullGroups()) when (group) {
        is PullGroup.Single -> single(group.pull)
        is PullGroup.Stack -> blocks += group to group.pulls.toMutableList()
    }
    issues.forEach(::single)
    return blocks.flatMapIndexed { index, (stack, links) ->
        listOfNotNull(stack?.let { Piece.Heading(it, "stack ${it.id}") }) +
            links.mapIndexed { at, link ->
                Piece.Item(
                    link,
                    stack,
                    at == 0,
                    at == links.lastIndex,
                    apart = at == 0 && index > 0 && stack == null,
                )
            }
    }
}

/** The Linked sheet of [session] while it is open. [visit] shows a link on the Forge page. */
@Composable
internal fun SessionLinks(machine: Machine, session: String, visit: (LinkVisit) -> Unit) {
    val sessions = machine.sessions ?: return
    val links = sessions.links
    val view = links.sheet?.takeIf { it.session == session }
    val archived =
        (machine.directory().session(session)?.data as? EntityData.Session)?.archivedAt != null
    if (view != null) key(sessions, view) { LinkedSheet(sessions, view, archived, links::close) }
    links.browsing?.let { LinkDialog(it) { links.browsing = null } }
    DisposableEffect(links, session) { onDispose { links.cancelLookup() } }
    val lookup = links.resolving?.takeIf { it.session == session }
    if (lookup != null) {
        LaunchedEffect(links, lookup) { links.resolve(lookup) }
        androidx.compose.ui.window.Popup(alignment = Alignment.TopCenter) {
            Surface { Text("Opening PR #${lookup.number}…", Modifier.padding(12.dp)) }
        }
    }
    val chosen = links.chosen
    LaunchedEffect(chosen) {
        links.chosen = null
        if (chosen?.session == session) visit(chosen)
    }
}

/** Everything linked to a session. */
@Composable
internal fun LinkedSheet(
    machine: MachineSessions,
    view: LinkedView,
    archived: Boolean,
    dismiss: () -> Unit,
) {
    val book = rememberLinkBook(machine, view.session)
    val state = machine.link.state.collectAsState().value
    val connection = state as? Connected
    val online = connection != null
    val offline = offline(machine.name, state)
    LaunchedEffect(book, connection) { book.refresh(force = false) }
    val close = {
        book.settleNotes()
        dismiss()
    }
    Sheet("Linked", close, heading = false) {
        Row(
            Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconAction(LineIcons.x, "Close", "close-links", onClick = close)
            Text(
                "Linked",
                Modifier.weight(1f).semantics { heading() },
                textAlign = TextAlign.Center,
                style = MaterialTheme.typography.titleLarge,
            )
            IconAction(
                LineIcons.plus,
                "Link a pull request or an issue",
                "add-link",
                enabled = online || view.entering,
            ) {
                book.dismissAddFailure()
                view.entering = !view.entering
            }
        }
        if (view.entering) AddLink(book, view, online)
        val links = book.links
        book.failure
            ?.takeIf { links != null }
            ?.let {
                Notice {
                    FailureLine(it.shortenPulls(), "retry-links") { book.refresh(force = true) }
                }
            }
        AfterGitHubSignIn(machine.gitHub.succeeded) { book.refresh(force = true) }
        if (machine.gitHub.offered && links != null && book.signedOut)
            Notice {
                Box(Modifier.weight(1f)) { MessageLine(notSignedIn(machine.name)) }
                GitHubSignInButton(machine.gitHub, "links-sign-in")
            }
        offline?.takeIf { links != null }?.let { Notice { OfflineLine(it) } }
        val refresh =
            if (links != null && online) Refresh(book.refreshing) { book.refresh(force = true) }
            else null
        Box(Modifier.weight(1f, fill = false)) {
            PullArea(refresh, Modifier.fillMaxWidth()) {
                val pieces = remember(links) { links?.pieces().orEmpty() }
                if (pieces.isEmpty()) NoLinks(book, offline)
                else
                    LazyColumn(
                        Modifier.fillMaxWidth().testTag("links").refreshes(refresh),
                        view.list,
                        PaddingValues(start = 12.dp, end = 12.dp, bottom = 16.dp),
                    ) {
                        items(pieces, { it.key }, { it::class }) { piece ->
                            when (piece) {
                                is Piece.Heading -> StackHeading(piece.stack)
                                is Piece.Item ->
                                    LinkRow(
                                        piece,
                                        book,
                                        editable = online,
                                        archived,
                                        { machine.links.visit(view.session, it) },
                                    ) {
                                        machine.links.browsing = it
                                    }
                            }
                        }
                    }
            }
            book.undoable?.let { Unlinked(book, it, Modifier.align(Alignment.BottomCenter)) }
        }
        book.notice?.let {
            Notice {
                Box(Modifier.weight(1f)) { MessageLine(it.shortenPulls()) }
                IconAction(LineIcons.x, "Dismiss", "dismiss-links", onClick = book::dismissNotice)
            }
        }
    }
}

@Composable
private fun Notice(content: @Composable RowScope.() -> Unit) =
    Row(
        Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )

@Composable
private fun Unlinked(book: LinkBook, link: SessionLink, modifier: Modifier) {
    val time =
        LocalAccessibilityManager.current?.calculateRecommendedTimeoutMillis(
            UNDO_TIME,
            containsText = true,
            containsControls = true,
        ) ?: UNDO_TIME
    LaunchedEffect(link, time) {
        delay(time)
        book.dismissUndo()
    }
    FloatingLine(modifier) {
        SlimLine(
            "#${link.number} was unlinked.",
            "Undo",
            "undo-unlink",
            dismiss = book::dismissUndo,
            announced = true,
            above = 0.dp,
            onClick = book::undo,
        )
    }
}

@Composable
private fun NoLinks(book: LinkBook, offline: Offline?) {
    val failure = book.failure
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        when {
            book.links != null ->
                Quiet(LineIcons.gitPullRequest, "Nothing is linked to this session.")
            offline != null -> Quiet(LineIcons.circleAlert, offline.text)
            failure != null -> {
                Quiet(LineIcons.circleAlert, failure.shortenPulls())
                Action("Try again", "retry-links", Modifier.padding(bottom = 24.dp)) {
                    book.readAgain()
                }
            }
            else -> Quiet(LineIcons.clock, "Loading…", Modifier.testTag("loading-links"))
        }
    }
}

@Composable
private fun StackHeading(stack: PullGroup.Stack) {
    Text(
        stack.heading,
        Modifier.padding(start = 8.dp, top = 14.dp, end = 8.dp, bottom = 8.dp).semantics {
            heading()
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )
}

/** Draws the line that joins a layer to the ones above and below it, past its icon. */
@Composable
private fun Modifier.joined(above: Boolean, below: Boolean): Modifier {
    val color = MaterialTheme.colorScheme.outline
    return drawWithContent {
        drawContent()
        val start = (rowStart + rowIcon / 2).toPx()
        val x = if (layoutDirection == LayoutDirection.Rtl) size.width - start else start
        val middle = size.height / 2
        val room = (rowIcon / 2 + 5.dp).toPx()
        val width = 1.5.dp.toPx()
        if (above) drawLine(color, Offset(x, 0f), Offset(x, middle - room), width)
        if (below) drawLine(color, Offset(x, middle + room), Offset(x, size.height), width)
    }
}

@Composable
private fun LinkRow(
    item: Piece.Item,
    book: LinkBook,
    editable: Boolean,
    archived: Boolean,
    visit: (SessionLink) -> Unit,
    browse: (String) -> Unit,
) {
    val link = item.link
    val place = link.foreign(book.own)
    val problem =
        book.problem(link.key)?.let {
            "Could not be read. ${it.message}".trim().shortenPulls()
        }
    val description = link.description(place, item.stack, problem)
    val joined = item.stack != null
    val top = if (item.first) outerCorner else if (joined) CornerSize(0.dp) else innerCorner
    val bottom = if (item.last) outerCorner else if (joined) CornerSize(0.dp) else innerCorner
    Surface(
        Modifier.padding(
                top = if (item.apart) 14.dp else 0.dp,
                bottom = if (item.last || joined) 0.dp else rowGap,
            )
            .fillMaxWidth(),
        RoundedCornerShape(top, top, bottom, bottom),
        fillColor(),
        MaterialTheme.colorScheme.onSurface,
    ) {
        Row(
            Modifier.joined(joined && !item.first, joined && !item.last),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.weight(1f)
                    .clickable(role = Role.Button) { visit(link) }
                    .testTag(link.key.tag)
                    .semantics { contentDescription = description }
            ) {
                LinkFacts(link, place, Modifier.clearAndSetSemantics {}, problem)
            }
            LinkMenu(link, book, editable, archived, browse)
        }
    }
}

@Composable
private fun LinkMenu(
    link: SessionLink,
    book: LinkBook,
    editable: Boolean,
    archived: Boolean,
    browse: (String) -> Unit,
) {
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    fun choose(act: () -> Unit) {
        open = false
        act()
    }
    Box(Modifier.padding(end = 2.dp)) {
        IconAction(
            LineIcons.ellipsisVertical,
            "More for #${link.number}",
            "menu-${link.key.tag}",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            val url = githubLink(link.url)
            val free = editable && !book.busy(link.key)
            if (link is PullLink && link.watchable && !archived) {
                val on = link.watch?.on == true
                MenuItem(
                    if (on) "Stop watching" else "Watch",
                    LineIcons.bell,
                    "watch-link",
                    enabled = free,
                ) {
                    choose { book.watch(link, !on) }
                }
            }
            if (url != null) {
                MenuItem("Open in browser", LineIcons.globe, "browse-link") {
                    choose { browse(url) }
                }
                MenuItem("Copy link", LineIcons.copy, "copy-link") {
                    choose { context.copyText(url) }
                }
            }
            MenuItem("Unlink", LineIcons.x, "unlink", enabled = free) {
                choose { book.unlink(link) }
            }
        }
    }
}

@Composable
private fun AddLink(book: LinkBook, view: LinkedView, online: Boolean) {
    val colors = MaterialTheme.colorScheme
    val focus = remember { FocusRequester() }
    val field = view.field
    LaunchedEffect(Unit) { focus.requestFocus() }
    fun add() {
        if (!online || field.text.isBlank()) return
        view.tried = field.text.toString()
        book.add(view.tried) {
            field.clearText()
            view.entering = false
        }
    }
    val label = "Number or address"
    Column(Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
        Surface(Modifier.fillMaxWidth(), CircleShape, fillColor(), colors.onSurface) {
            Row(
                Modifier.padding(start = 20.dp, end = 4.dp),
                Arrangement.spacedBy(8.dp),
                Alignment.CenterVertically,
            ) {
                BasicTextField(
                    field,
                    Modifier.weight(1f)
                        .heightIn(min = 52.dp)
                        .focusRequester(focus)
                        .testTag("link-field")
                        .semantics { contentDescription = label },
                    enabled = !book.adding,
                    textStyle =
                        MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
                    keyboardOptions =
                        KeyboardOptions(
                            keyboardType = KeyboardType.Uri,
                            imeAction = ImeAction.Done,
                        ),
                    onKeyboardAction = { add() },
                    lineLimits = TextFieldLineLimits.SingleLine,
                    cursorBrush = SolidColor(colors.primary),
                    decorator = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (field.text.isEmpty())
                                Text(
                                    label,
                                    color = colors.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodyLarge,
                                )
                            inner()
                        }
                    },
                )
                Action(
                    if (book.adding) "Linking…" else "Link",
                    "save-link",
                    enabled = online && !book.adding && field.text.isNotBlank(),
                    look = Look.FILLED,
                ) {
                    add()
                }
            }
        }
        book.addFailure
            ?.takeIf { field.text.contentEquals(view.tried) }
            ?.let {
                Box(
                    Modifier.padding(start = 20.dp, top = 6.dp, end = 20.dp).testTag("link-failure")
                ) {
                    MessageLine(it.shortenPulls())
                }
            }
    }
}

/** The way from a conversation to its links: the icon and count of the list, as a button. */
internal fun linkedAction(linked: Linked, open: () -> Unit) =
    HeaderAction("links") { shape -> LinkedButton(linked, shape, open) }

@Composable
private fun LinkedButton(linked: Linked, shape: Shape, open: () -> Unit) {
    HeaderSurface(
        open,
        Modifier.height(touchTarget).widthIn(min = touchTarget),
        Modifier.testTag("session-links").semantics {
            contentDescription = "Linked: ${linked.label}"
            role = Role.Button
        },
        enabled = true,
        shape,
        fillColor(),
        MaterialTheme.colorScheme.onSurface,
    ) {
        Row(
            Modifier.padding(horizontal = if (linked.count > 1) 12.dp else 0.dp),
            Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            Alignment.CenterVertically,
        ) {
            Icon(
                linked.icon,
                contentDescription = null,
                Modifier.size(iconSize),
                tint = linked.tone.color(),
            )
            if (linked.count > 1)
                Text("${linked.count}", style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** The pull requests that the agent opened or linked in one turn. */
@Composable
internal fun LinksCard(pulls: List<PullLink>, own: ForgeRepository?, open: (PullLink) -> Unit) {
    Surface(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("links-card"),
        MaterialTheme.shapes.large,
        Color.Transparent,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(vertical = if (pulls.size > 1) 6.dp else 0.dp)) {
            for (pull in pulls) key(pull.key) {
                val place = pull.foreign(own)
                val description = pull.description(place)
                Box(
                    Modifier.fillMaxWidth()
                        .clickable(role = Role.Button) { open(pull) }
                        .testTag("card-${pull.key.tag}")
                        .semantics { contentDescription = description }
                ) {
                    LinkFacts(pull, place, Modifier.padding(end = 16.dp).clearAndSetSemantics {})
                }
            }
        }
    }
}
