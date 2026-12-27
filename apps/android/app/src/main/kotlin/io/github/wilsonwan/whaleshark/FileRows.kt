package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private const val FIELD_LABEL = "Name, or words in a file"

/** The one field that finds files by their name and by the words in them. */
@Composable
internal fun FileField(files: SessionFiles) {
    val keyboard = LocalSoftwareKeyboardController.current
    TextField(
        files.query,
        { files.change(it) },
        Modifier.fillMaxWidth().testTag("file-query").semantics {
            contentDescription = FIELD_LABEL
        },
        singleLine = true,
        placeholder = { Text(FIELD_LABEL, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { Icon(LineIcons.search, contentDescription = null, Modifier.size(20.dp)) },
        trailingIcon =
            if (!files.searching) null
            else
                ({
                    Row {
                        SearchOptions(files)
                        IconAction(LineIcons.x, "Clear", "file-clear") { files.change("") }
                    }
                }),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions =
            KeyboardActions(
                onSearch = {
                    files.submit()
                    keyboard?.hide()
                }
            ),
        shape = CircleShape,
        colors =
            TextFieldDefaults.colors(
                focusedContainerColor = fillColor(),
                unfocusedContainerColor = fillColor(),
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
    )
}

@Composable
private fun SearchOptions(files: SessionFiles) {
    var open by remember { mutableStateOf(false) }
    @Composable
    fun Option(label: String, tag: String, on: Boolean, change: () -> Unit) =
        MenuItem(label, LineIcons.check.takeIf { on }, tag, detail = if (on) "On" else "Off") {
            open = false
            change()
        }
    Box {
        IconAction(
            LineIcons.funnel,
            "Search options",
            "file-options",
            tint =
                if (files.regex || files.matchCase) MaterialTheme.colorScheme.primary
                else LocalContentColor.current,
        ) {
            open = true
        }
        RoundMenu(open, { open = false }) {
            Option("Match case", "file-case", files.matchCase) {
                files.change(files.query, case = !files.matchCase)
            }
            Option("Regular expression", "file-regex", files.regex) {
                files.change(files.query, pattern = !files.regex)
            }
        }
    }
}

/** Where the listed folder is. Each folder on the way opens with a tap. */
@Composable
private fun PathLine(files: SessionFiles) {
    val path = files.path
    val folders = remember(path) { path.split('/').filter { it.isNotEmpty() } }
    val scroll = rememberLazyListState()
    LaunchedEffect(path) { scroll.scrollToItem(folders.size) }
    LazyRow(
        Modifier.testTag("file-path"),
        scroll,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items(folders.size + 1) { index ->
            val last = index == folders.size
            if (index > 0) Caption("/")
            Text(
                if (index == 0) fileLabel("Working folder") else fileLabel(folders[index - 1]),
                Modifier.clip(RoundedCornerShape(8.dp))
                    .then(
                        if (last) Modifier.semantics { heading() }
                        else
                            Modifier.clickable {
                                files.browse(folders.take(index).joinToString("/"))
                            }
                    )
                    .testTag(if (index == 0) "file-root" else "file-part-${index - 1}")
                    .sizeIn(minHeight = touchTarget, maxWidth = 220.dp)
                    .wrapContentHeight()
                    .padding(horizontal = 8.dp),
                color = if (last) LocalContentColor.current else mutedColor(),
                fontWeight = if (last) FontWeight.SemiBold else null,
                inlineContent = marks,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
internal fun FileBrowser(files: SessionFiles, state: LazyListState, changes: SessionChanges?) {
    val listing = files.listing
    val changed = changes?.marks.orEmpty()
    val keys =
        remember(listing) {
            val counts = mutableMapOf<String, Int>()
            listing?.entries.orEmpty().map { entry ->
                val occurrence = counts.getOrDefault(entry.name, 0)
                counts[entry.name] = occurrence + 1
                if (occurrence == 0) entry.name else "${entry.name}\u0000$occurrence"
            }
        }
    PathLine(files)
    PullToRefreshBox(files.loading, files::refresh, Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.fillMaxSize().testTag("file-entries").semantics {
                customActions =
                    listOf(
                        CustomAccessibilityAction("Refresh") {
                            files.refresh()
                            true
                        }
                    )
            },
            state,
        ) {
            if (listing != null) {
                item {
                    Column(Modifier.padding(horizontal = 8.dp)) {
                        listing.notes().forEach { Caption(it) }
                        if (listing.entries.isEmpty()) Caption("This folder is empty.")
                    }
                }
                val folder = listing.path.let { if (it.isEmpty()) "" else "$it/" }
                itemsIndexed(listing.entries, key = { index, _ -> keys[index] }) { index, entry ->
                    Entry(entry, index, changed[folder + entry.name]) { files.enter(entry) }
                }
            }
        }
    }
}

private fun FileEntry.description() =
    when (kind) {
        EntryKind.FOLDER -> "Folder"
        EntryKind.FILE -> fileSize(checkNotNull(size))
        EntryKind.OTHER -> "Special file"
        EntryKind.LINK ->
            when (link?.to) {
                LinkKind.FILE -> "Link to file"
                LinkKind.FOLDER ->
                    if (link?.target == null) "Folder link unavailable" else "Link to folder"
                LinkKind.BROKEN -> "Broken link"
                LinkKind.OUTSIDE -> "Link outside the working folder"
                else -> "Link to other"
            }
    } + (link?.target?.let { " → " + it.ifEmpty { "Working folder" } } ?: "")

private fun iconOf(name: String) = if (isPictureName(name)) LineIcons.image else LineIcons.file

@Composable private fun mutedColor() = MaterialTheme.colorScheme.onSurfaceVariant

@Composable
private fun MarkText(mark: FileMark) =
    Text(
        mark.label,
        color = LocalWhalesharkColors.current[ColorTokens.statusWorking],
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun FileRow(
    icon: ImageVector,
    name: String,
    under: String?,
    tag: String,
    description: String,
    color: Color = LocalContentColor.current,
    open: (() -> Unit)?,
    end: @Composable () -> Unit,
) =
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .then(if (open == null) Modifier else Modifier.clickable(onClick = open))
            .heightIn(min = 56.dp)
            .testTag(tag)
            .semantics(mergeDescendants = true) { contentDescription = description }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, Modifier.size(22.dp), tint = mutedColor())
        Column(Modifier.weight(1f)) {
            Text(
                fileLabel(name),
                inlineContent = marks,
                color = color,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!under.isNullOrEmpty())
                Text(
                    fileLabel(under),
                    inlineContent = marks,
                    color = mutedColor(),
                    maxLines = 1,
                    overflow = TextOverflow.StartEllipsis,
                    style = MaterialTheme.typography.bodySmall,
                )
        }
        end()
    }

@Composable
private fun Entry(entry: FileEntry, index: Int, mark: FileMark?, open: () -> Unit) {
    val opens =
        entry.kind == EntryKind.FOLDER ||
            entry.kind == EntryKind.FILE ||
            entry.link?.to == LinkKind.FILE ||
            (entry.link?.to == LinkKind.FOLDER && entry.link?.target != null)
    val plain = entry.kind == EntryKind.FOLDER || entry.kind == EntryKind.FILE
    val ignored = entry.ignored == true
    val detail = entry.description()
    FileRow(
        if (entry.kind == EntryKind.FOLDER || entry.link?.to == LinkKind.FOLDER) LineIcons.folder
        else iconOf(entry.name),
        entry.name,
        detail.takeUnless { plain },
        "entry-$index",
        listOfNotNull(entry.name, mark?.label ?: detail, "ignored".takeIf { ignored })
            .joinToString { fileLabel(it).text },
        if (ignored || !opens) LocalWhalesharkColors.current[ColorTokens.textMuted]
        else LocalContentColor.current,
        open.takeIf { opens },
    ) {
        if (mark != null) MarkText(mark)
        else if (entry.kind == EntryKind.FILE)
            Text(detail, color = mutedColor(), style = MaterialTheme.typography.bodyMedium)
    }
}

/** The files whose name matches, then the lines that do. */
@Composable
internal fun FileResults(files: SessionFiles, state: LazyListState, changes: SessionChanges?) {
    val changed = changes?.marks.orEmpty()
    val found = files.found
    val search = files.search
    var everyName by remember(files.query) { mutableStateOf(false) }
    LaunchedEffect(files.query, files.regex, files.matchCase) {
        if (files.book == null && files.search == null) state.scrollToItem(0)
    }
    LazyColumn(Modifier.fillMaxSize().testTag("file-results"), state) {
        val paths = found?.paths.orEmpty()
        itemsIndexed(if (everyName) paths else paths.take(NAMES_AT_FIRST)) { index, path ->
            val name = path.substringAfterLast('/')
            val folder = path.substringBeforeLast('/', "")
            val mark = changed[path]
            FileRow(
                iconOf(name),
                name,
                folder,
                "found-$index",
                listOfNotNull(name, folder.ifEmpty { null }, mark?.label).joinToString {
                    fileLabel(it).text
                },
                open = { files.open(path) },
            ) {
                mark?.let { MarkText(it) }
            }
        }
        if (!everyName && paths.size > NAMES_AT_FIRST)
            item { QuietAction("Show more files", "found-more") { everyName = true } }
        item {
            Column(Modifier.padding(horizontal = 8.dp, vertical = 8.dp)) {
                if (found?.complete == false) Caption("Not every file was searched.")
                val summary = search?.summary().orEmpty()
                summary.forEach { Caption(it) }
                if (!files.loading && files.failure == null) {
                    if (files.namesFailed) {
                        MessageLine("Could not search file names.")
                        Action("Try again", "names-retry") { files.retry() }
                    } else if (paths.isEmpty() && summary.isEmpty()) {
                        if (search == null) Caption("Press Search to look inside files")
                        else if (found?.complete != false) Caption("No results")
                    }
                }
            }
        }
        search?.files?.forEachIndexed { index, file ->
            item { MatchHeading(file, changed[file.path]) }
            itemsIndexed(file.lines) { n, line ->
                Match(line, "match-$index-$n") { files.open(file.path, line.line) }
            }
            if (file.more > 0)
                item { Caption("${file.more} more matching lines", Modifier.padding(8.dp)) }
        }
    }
}

@Composable
private fun MatchHeading(file: SearchFile, mark: FileMark?) =
    Row(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .padding(top = 16.dp, bottom = 4.dp)
            .semantics(mergeDescendants = true) { heading() },
        Arrangement.spacedBy(8.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            fileLabel(file.path),
            Modifier.weight(1f),
            fontWeight = FontWeight.SemiBold,
            inlineContent = marks,
            maxLines = 1,
            overflow = TextOverflow.StartEllipsis,
            style = MaterialTheme.typography.bodyMedium,
        )
        mark?.let { MarkText(it) }
    }

@Composable
private fun Match(line: SearchLine, tag: String, open: () -> Unit) {
    val style =
        SpanStyle(
            background = MaterialTheme.colorScheme.tertiaryContainer,
            color = MaterialTheme.colorScheme.onTertiaryContainer,
        )
    Row(
        Modifier.fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = open)
            .heightIn(min = touchTarget)
            .testTag(tag)
            .padding(horizontal = 8.dp, vertical = 12.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.Top,
    ) {
        val code = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
        Text("${line.line}", color = mutedColor(), style = code)
        Text(remember(line, style) { snippet(line, style) }, inlineContent = marks, style = code)
    }
}

private const val NAMES_AT_FIRST = 5
