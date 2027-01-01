package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.saved.Setting
import io.github.wilsonwan.whaleshark.saved.Settings

internal enum class FileView(val raw: Setting<Boolean>) {
    Markdown(Settings.rawMarkdown),
    Html(Settings.rawHtml),
    Csv(Settings.rawCsv),
    Tsv(Settings.rawTsv),
    Svg(Settings.rawSvg),
}

internal fun FileBook.view(): FileView? {
    if (kind != ContentKind.TEXT || size == 0L) return null
    return when (path.substringAfterLast('.', "").lowercase()) {
        "md",
        "markdown" -> FileView.Markdown.takeIf { fitsInMemory }
        "html",
        "htm" -> FileView.Html.takeIf { fitsInMemory }
        "csv" -> FileView.Csv
        "tsv" -> FileView.Tsv
        "svg" -> FileView.Svg.takeIf { size <= 1024 * 1024 }
        else -> null
    }
}

@Composable
internal fun FileBook.isRaw(view: FileView) = raw ?: LocalSharers.current.settings[view.raw]

@Composable
internal fun fileViewChoice(book: FileBook, view: FileView): Boolean {
    val settings = LocalSharers.current.settings
    val raw = book.isRaw(view)
    Segments(
        listOf(Segment("Shown", "file-shown"), Segment("Raw", "file-raw")),
        if (raw) 1 else 0,
        Modifier.padding(bottom = 8.dp),
        stacks = true,
    ) {
        book.raw = it == 1
        settings[view.raw] = it == 1
    }
    return raw
}

internal const val COPY_CELLS = "Copy table as tab-separated cells"

internal fun tabSeparated(rows: List<List<CharSequence>>) =
    rows.joinToString("\n") { row ->
        row.joinToString("\t") { cell ->
            if (cell.any { it in "\t\r\n\"" }) "\"" + cell.toString().replace("\"", "\"\"") + "\""
            else cell
        }
    }

internal class FileTable(
    val rows: List<List<String>>,
    val more: Boolean,
    val moreRows: Boolean = false,
)

internal fun readTable(text: CharSequence, separator: Char): FileTable {
    val rows = mutableListOf<List<String>>()
    var more = false
    var at = if (text.startsWith('\uFEFF')) 1 else 0
    while (at < text.length) {
        if (rows.size == 2000) return FileTable(rows, true, moreRows = true)
        val row = mutableListOf<String>()
        rows.add(row)
        while (true) {
            val quoted = text.getOrNull(at) == '"'
            if (quoted) at++
            val start = at
            if (quoted) {
                while (at < text.length) {
                    if (text[at] == '"') {
                        if (text.getOrNull(at + 1) != '"') break
                        at++
                    }
                    at++
                }
            }
            val end = at
            if (quoted && at < text.length) at++
            val suffix = at
            while (
                at < text.length && text[at] != separator && text[at] != '\r' && text[at] != '\n'
            ) at++
            if (row.size < 100) {
                val tail = text.substring(suffix, at)
                row.add(
                    if (quoted) text.substring(start, end).replace("\"\"", "\"") + tail else tail
                )
            } else more = true
            if (text.getOrNull(at) != separator) break
            at++
        }
        if (text.getOrNull(at) == '\r') at++
        if (text.getOrNull(at) == '\n') at++
    }
    return FileTable(rows, more)
}

@Composable
internal fun ShownText(files: FileReading, book: FileBook, view: FileView) {
    val table =
        remember(book.revision) {
            if (view == FileView.Markdown) null
            else readTable(book.contents, if (view == FileView.Csv) ',' else '\t')
        }
    if (book.next != null && table?.moreRows != true) {
        LaunchedEffect(book.revision, files.loading) { files.nextPage() }
        return
    }
    if (table == null) {
        val source =
            remember(book.revision) {
                MarkdownSource(
                    book.path,
                    emptyList(),
                    book.contents.toString().removePrefix("\uFEFF"),
                    false,
                )
            }
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Selectable { Markdown(source, remember { MarkdownCache() }) {} }
        }
        return
    }
    val incomplete = table.more || book.clipped
    val context = LocalContext.current
    var feedback by remember(table) { mutableStateOf<String?>(null) }
    Action(
        if (incomplete) "Copy displayed rows and columns as tab-separated cells" else COPY_CELLS,
        "copy-file-cells",
    ) {
        feedback =
            if (context.copyText(tabSeparated(table.rows))) "Table copied"
            else "Could not copy table"
    }
    feedback?.let {
        Caption(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        LaunchedEffect(it) {
            kotlinx.coroutines.delay(2000)
            feedback = null
        }
    }
    if (incomplete) Caption("More rows or columns are not shown.", Modifier.padding(8.dp))
    SelectionContainer {
        LazyColumn(Modifier.testTag("file-table").horizontalScroll(rememberScrollState())) {
            if (table.rows.isNotEmpty()) stickyHeader { TableLine(table.rows.first(), true) }
            items((table.rows.size - 1).coerceAtLeast(0)) { TableLine(table.rows[it + 1], false) }
        }
    }
}

@Composable
private fun TableLine(row: List<String>, header: Boolean) {
    Row(if (header) Modifier.background(MaterialTheme.colorScheme.surface) else Modifier) {
        for (cell in row) {
            Text(
                cell,
                Modifier.width(144.dp).padding(horizontal = 8.dp, vertical = 4.dp),
                fontWeight = if (header) FontWeight.Medium else FontWeight.Normal,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}
