package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.*

enum class EntryKind {
    FOLDER,
    FILE,
    LINK,
    OTHER,
}

enum class LinkKind {
    FOLDER,
    FILE,
    OTHER,
    OUTSIDE,
    BROKEN,
}

enum class Ignored {
    MARKED,
    NONE,
    UNKNOWN,
}

enum class ContentKind {
    TEXT,
    BINARY,
    NOT_UTF8,
    UNCHANGED,
}

enum class Cut {
    NONE,
    START,
    END,
    BOTH,
}

data class FileLink(val to: LinkKind, val target: String?)

data class FileEntry(
    val name: String,
    val kind: EntryKind,
    val ignored: Boolean? = null,
    val size: Long? = null,
    val link: FileLink? = null,
)

data class FileListing(
    val path: String,
    val entries: List<FileEntry>,
    val truncated: Boolean,
    val total: Long,
    val complete: Boolean,
    val unlisted: Long,
    val ignored: Ignored,
)

data class FileContent(val kind: ContentKind, val text: String? = null)

data class FilePage(
    val version: String,
    val size: Long,
    val start: Long,
    val next: Long?,
    val content: FileContent,
)

data class SearchLine(
    val line: Long,
    val text: String,
    val cut: Cut,
    val column: Int,
    val length: Int?,
)

data class SearchFile(val path: String, val lines: List<SearchLine>, val more: Long)

data class FileSearch(val files: List<SearchFile>, val complete: Boolean, val skipped: Long)

fun validFilePath(path: String) =
    path.codePointCount(0, path.length) in 1..Limits.MAX_PATH_LENGTH &&
        '\u0000' !in path &&
        path.split('/').none { it.isEmpty() || it == "." || it == ".." || it.lowercase() == ".git" }

private fun String.checked(at: String, root: Boolean = false): String {
    if (!(root && isEmpty()) && !validFilePath(this)) invalid(at, "invalid working folder path")
    return this
}

internal fun JsonObjectBuilder.fileTarget(target: FileTarget) {
    putJsonObject("target") {
        when (target) {
            is FileTarget.Session -> put("session", entityId(target.id))
            is FileTarget.Project -> put("project", entityId(target.id))
        }
    }
}

private fun JsonObjectBuilder.folder(path: String) {
    if (path.isNotEmpty()) {
        require(validFilePath(path))
        put("path", path)
    }
}

fun listFiles(target: FileTarget, path: String = "") =
    SessionCall(
        SessionMethods.listFiles,
        buildJsonObject {
            fileTarget(target)
            folder(path)
        },
    )

fun validLinkedFile(path: String): Boolean {
    if (
        path.codePointCount(0, path.length) !in 1..Limits.MAX_PATH_LENGTH ||
            path.any { it.isISOControl() }
    )
        return false
    val rest =
        when {
            path.startsWith('/') && '\\' !in path -> path.drop(1)
            Regex("^[a-zA-Z]:[/\\\\]").containsMatchIn(path) -> path.drop(3).replace('\\', '/')
            else -> return false
        }
    return validFilePath(rest)
}

fun readLinkedFile(
    session: String,
    item: String,
    path: String,
    offset: Long? = null,
    known: String? = null,
) =
    SessionCall(
        SessionMethods.readLinkedFile,
        buildJsonObject {
            put("session", entityId(session))
            put("item", itemId(item))
            require(validLinkedFile(path))
            put("path", path)
            pagePosition(offset, known)
        },
    )

fun readFile(target: FileTarget, path: String, offset: Long? = null, known: String? = null) =
    SessionCall(
        SessionMethods.readFile,
        buildJsonObject {
            fileTarget(target)
            require(validFilePath(path))
            put("path", path)
            pagePosition(offset, known)
        },
    )

private fun JsonObjectBuilder.pagePosition(offset: Long?, known: String?) {
    if (offset != null) {
        require(offset in 0..MAX_SAFE_INTEGER)
        put("offset", offset)
    }
    if (known != null) {
        require(known.codePointCount(0, known.length) in 1..Limits.MAX_FILE_VERSION_LENGTH)
        put("known", known)
    }
}

fun searchFiles(
    target: FileTarget,
    query: String,
    path: String = "",
    regex: Boolean? = null,
    caseSensitive: Boolean? = null,
) =
    SessionCall(
        SessionMethods.searchFiles,
        buildJsonObject {
            fileTarget(target)
            folder(path)
            require(
                query.codePointCount(0, query.length) in 1..Limits.MAX_SEARCH_QUERY_LENGTH &&
                    query.none { it in "\u0000\r\n" }
            )
            put("query", query)
            if (regex != null) put("regex", regex)
            if (caseSensitive != null) put("caseSensitive", caseSensitive)
        },
    )

private fun <T> Fields.boundedList(
    key: String,
    max: Int,
    bytes: Int,
    read: (Fields) -> T,
): List<T> {
    var remaining = bytes - 2
    return list(key, max = max) { item ->
        remaining -= item.json.compactBytes().size
        if (remaining < 0) invalid(at(key), "encoded array too large")
        remaining--
        read(item)
    }
}

private fun readLink(f: Fields): FileLink {
    val to = f.enum<LinkKind>("to")
    val target = f.orNull("target") { value, path -> readString(value, path).checked(path, true) }
    if (target != null && (to == LinkKind.OUTSIDE || to == LinkKind.BROKEN))
        invalid(f.at("target"), "unexpected link target")
    return FileLink(to, target)
}

internal fun readFileListing(f: Fields): FileListing {
    val ignored = f.enum<Ignored>("ignored")
    val entries =
        f.boundedList("entries", Limits.MAX_FILES_LISTED, Limits.MAX_FILES_LISTED_BYTES) { row ->
            val name = row.string("name").checked(row.at("name"))
            if ('/' in name) invalid(row.at("name"), "expected one entry name")
            val kind = row.enum<EntryKind>("kind")
            val mark =
                row.optional("ignored") { _, path ->
                    if (!row.boolean("ignored") || ignored != Ignored.MARKED)
                        invalid(path, "unexpected mark")
                    true
                }
            FileEntry(
                name,
                kind,
                mark,
                if (kind == EntryKind.FILE) row.count("size") else null,
                if (kind == EntryKind.LINK) readLink(row.fields("link")) else null,
            )
        }
    val total = f.count("total")
    val unlisted = f.count("unlisted")
    if (total > Limits.MAX_FILES_ENTRIES_READ || entries.size + unlisted > total)
        invalid(f.at("total"), "invalid entry count")
    return FileListing(
        f.string("path").checked(f.at("path"), true),
        entries,
        f.boolean("truncated"),
        total,
        f.boolean("complete"),
        unlisted,
        ignored,
    )
}

internal fun readFilePage(f: Fields): FilePage {
    val c = f.fields("content")
    val kind =
        when (c.string("kind")) {
            "not-utf8" -> ContentKind.NOT_UTF8
            "text" -> ContentKind.TEXT
            "binary" -> ContentKind.BINARY
            "unchanged" -> ContentKind.UNCHANGED
            else -> invalid(c.at("kind"), "unknown content")
        }
    val text = if (kind == ContentKind.TEXT) c.string("text") else null
    if (
        text != null &&
            (text.length > Limits.MAX_FILE_PAGE_BYTES ||
                text.encodeToByteArray().size > Limits.MAX_FILE_PAGE_BYTES)
    )
        invalid(c.at("text"), "page too large")
    val start = f.count("start")
    val next = f.orNull("next", ::readCount)
    if (
        next != null &&
            (next - start !in 1..Limits.MAX_FILE_PAGE_BYTES.toLong() ||
                kind == ContentKind.UNCHANGED)
    )
        invalid(f.at("next"), "invalid next offset")
    return FilePage(
        f.text("version", Limits.MAX_FILE_VERSION_LENGTH),
        f.count("size"),
        start,
        next,
        FileContent(kind, text),
    )
}

private fun readSearchLine(f: Fields): SearchLine {
    val line = f.count("line")
    val text = f.string("text")
    val column = f.count("column")
    val length = f.orNull("length", ::readCount)
    if (
        line == 0L ||
            text.codePointCount(0, text.length) > Limits.MAX_SEARCH_LINE_LENGTH ||
            column + (length ?: 0) > text.length
    )
        invalid(f.path, "invalid matching line")
    return SearchLine(line, text, f.enum("cut"), column.toInt(), length?.toInt())
}

internal fun readFileSearch(f: Fields): FileSearch {
    var left = Limits.MAX_SEARCH_LINES
    val files =
        f.boundedList("files", Limits.MAX_SEARCH_FILES, Limits.MAX_SEARCH_BYTES) { row ->
            val lines =
                row.list(
                    "lines",
                    1,
                    minOf(left, Limits.MAX_SEARCH_LINES_PER_FILE),
                    ::readSearchLine,
                )
            left -= lines.size
            SearchFile(row.string("path").checked(row.at("path")), lines, row.count("more"))
        }
    return FileSearch(files, f.boolean("complete"), f.count("skipped"))
}
