package io.github.wilsonwan.whaleshark

private const val BLANK = "[ \\t\\n\\f\\r]"
private val opening = Regex("<!--|<([a-z][^ \\t\\n\\f\\r/>]*)", RegexOption.IGNORE_CASE)
private val attribute =
    Regex(
        "[ \\t\\n\\f\\r/]*([^ \\t\\n\\f\\r/>][^ \\t\\n\\f\\r/>=]*)" +
            "(?:$BLANK*=$BLANK*(?:\"([^\"]*)\"|'([^']*)'|([^ \\t\\n\\f\\r>]*)))?"
    )
private val elsewhere = Regex("^$BLANK*(?!data:)[^ \\t\\n\\f\\r]", RegexOption.IGNORE_CASE)
private val styleSheet = Regex("(?:^|$BLANK)stylesheet(?:$BLANK|$)", RegexOption.IGNORE_CASE)
private val addresses = setOf("src", "srcset", "poster")
private val plainInside = setOf("style", "textarea", "title", "xmp")

/**
 * Whether an HTML page has a script, or a style sheet, a picture or the like at another address.
 * The desktop app decides it in the same way: `left-out-cases.json` holds both to it.
 */
internal fun hasPartsLeftOut(html: String): Boolean {
    var found = opening.find(html)
    while (found != null) {
        val tag = found.groups[1]?.value?.lowercase()
        var end = found.range.last + 1
        if (tag == null) {
            val close = html.indexOf("-->", found.range.first + 2)
            if (close < 0) return false
            end = close + 3
        } else {
            if (tag == "script") return true
            var part = attribute.matchAt(html, end)
            while (part != null) {
                end = part.range.last + 1
                val name = part.groupValues[1].lowercase()
                val value = part.groupValues.drop(2).firstOrNull(String::isNotEmpty).orEmpty()
                if (name in addresses && elsewhere.containsMatchIn(value)) return true
                if (tag == "link" && name == "rel" && styleSheet.containsMatchIn(value)) return true
                part = attribute.matchAt(html, end)
            }
            if (tag in plainInside) {
                val close = html.indexOf("</$tag", end, ignoreCase = true)
                if (close < 0) return false
                end = close + tag.length + 2
            }
        }
        found = opening.find(html, end)
    }
    return false
}
