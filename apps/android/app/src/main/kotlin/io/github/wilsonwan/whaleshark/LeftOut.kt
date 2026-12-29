package io.github.wilsonwan.whaleshark

private const val BLANK = " \t\n\u000C\r"
private val addresses = setOf("src", "srcset", "poster")
private val plainInside = setOf("style", "textarea", "title", "xmp")

/**
 * Whether an HTML page has a script, or a style sheet, a picture or the like at another address.
 * The desktop app decides it in the same way: `left-out-cases.json` holds both to it.
 *
 * It uses no [Regex], because on Android each search from a new place copies the whole text.
 */
internal fun hasPartsLeftOut(html: String): Boolean {
    var at = html.indexOf('<')
    while (at >= 0) {
        if (html.startsWith("<!--", at)) {
            val close = html.indexOf("-->", at + 2)
            if (close < 0) return false
            at = close + 3
        } else if (html.getOrNull(at + 1).let { it in 'a'..'z' || it in 'A'..'Z' }) {
            val tag = OpeningTag(html, at + 1)
            if (tag.name == "script" || tag.needsAnotherAddress()) return true
            at = tag.at
            if (tag.name in plainInside) {
                at = html.indexOf("</${tag.name}", at, ignoreCase = true)
                if (at < 0) return false
                at++
            }
        } else at++
        at = html.indexOf('<', at)
    }
    return false
}

private class OpeningTag(private val html: String, start: Int) {
    var at = endBefore("$BLANK/>", start)
        private set

    val name = html.substring(start, at).lowercase()

    /** Goes on to the end of the tag, or to the first attribute for which this is so. */
    fun needsAnotherAddress(): Boolean {
        while (true) {
            val start = skip("$BLANK/", at)
            if (start == html.length || html[start] == '>') return false
            at = endBefore("$BLANK/>=", start + 1)
            val attribute = html.substring(start, at).lowercase()
            val value = value()
            if (attribute in addresses) {
                val address = value.trimStart { it in BLANK }
                if (address.isNotEmpty() && !address.startsWith("data:", ignoreCase = true))
                    return true
            }
            if (
                name == "link" &&
                    attribute == "rel" &&
                    value.split(*BLANK.toCharArray()).any { it.equals("stylesheet", true) }
            )
                return true
        }
    }

    private fun value(): String {
        val equals = skip(BLANK, at)
        if (html.getOrNull(equals) != '=') return ""
        val start = skip(BLANK, equals + 1)
        val quote = html.getOrNull(start)
        val close = if (quote == '"' || quote == '\'') html.indexOf(quote, start + 1) else -1
        if (close >= 0) {
            at = close + 1
            return html.substring(start + 1, close)
        }
        at = endBefore("$BLANK>", start)
        return html.substring(start, at)
    }

    private fun skip(chars: String, from: Int): Int {
        var end = from
        while (end < html.length && html[end] in chars) end++
        return end
    }

    private fun endBefore(chars: String, from: Int): Int {
        var end = from
        while (end < html.length && html[end] !in chars) end++
        return end
    }
}
