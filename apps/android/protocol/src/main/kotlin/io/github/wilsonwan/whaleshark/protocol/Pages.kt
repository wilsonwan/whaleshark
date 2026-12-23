package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonElement

data class PageRecord(
    val id: String,
    val title: String,
    val size: Int,
    val removed: Boolean,
    val createdAt: Long,
    val updatedAt: Long,
    /** Null from a server that keeps only the newest version. */
    val version: Long? = null,
    val versions: Int? = null,
)

data class PageRead(val page: PageRecord, val html: String)

internal val pageId = Regex("[A-Za-z0-9-]{1,64}")
private val invalidTitle = Regex("""[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]""")

private fun readPageVersion(value: JsonElement, path: String): Long {
    val version = readCount(value, path)
    if (version == 0L) invalid(path, "expected a page version from 1")
    return version
}

internal fun readPageItem(f: Fields, key: String): ItemContent.Page {
    val id = f.string(key)
    if (!pageId.matches(id)) invalid(f.at(key), "invalid page id")
    val title = f.text("title", Limits.MAX_PAGE_TITLE_LENGTH)
    if (invalidTitle.containsMatchIn(title)) invalid(f.at("title"), "invalid page title")
    val size = f.count("size")
    if (size > Limits.MAX_PAGE_HTML_BYTES) invalid(f.at("size"), "page too large")
    return ItemContent.Page(
        id,
        title,
        size.toInt(),
        f.boolean("removed"),
        f.optional("version", ::readPageVersion),
        f.optional("versions") { value, path ->
            val versions = readPageVersion(value, path)
            if (versions > Limits.MAX_PAGE_VERSIONS) invalid(path, "too many page versions")
            versions.toInt()
        },
    )
}

internal fun readPageRecord(f: Fields): PageRecord {
    val item = readPageItem(f, "id")
    return PageRecord(
        item.page,
        item.title,
        item.size,
        item.removed,
        f.count("createdAt"),
        f.count("updatedAt"),
        item.version,
        item.versions,
    )
}

internal fun readPageResult(f: Fields): PageRead {
    val page = readPageRecord(f.fields("page"))
    val html = f.string("html")
    var bytes = 0
    var index = 0
    while (index < html.length) {
        val point = html.codePointAt(index)
        if (
            point in 0xd800..0xdfff ||
                Character.isISOControl(point) &&
                    point != '\t'.code &&
                    point != '\n'.code &&
                    point != '\r'.code
        )
            invalid(f.at("html"), "invalid page text")
        bytes +=
            when {
                point <= 0x7f -> 1
                point <= 0x7ff -> 2
                point <= 0xffff -> 3
                else -> 4
            }
        if (bytes > Limits.MAX_PAGE_HTML_BYTES) invalid(f.at("html"), "page too large")
        index += Character.charCount(point)
    }
    return PageRead(page, html)
}
