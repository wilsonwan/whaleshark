package io.github.wilsonwan.whaleshark.connection

const val MAX_SERVER_TEXT_BYTES = 1024
const val MAX_MESSAGE_LENGTH = 300
const val MAX_LINK_BYTES = 512

private const val TAILSCALE_LINK_START = "https://login.tailscale.com/"

/**
 * [text] with each unpaired surrogate and each control character but the line feed replaced by `?`,
 * cut at a character boundary to [maxBytes] bytes of UTF-8.
 */
fun serverText(text: String, maxBytes: Int = MAX_SERVER_TEXT_BYTES): String {
    val shown = StringBuilder()
    var bytes = 0
    var index = 0
    while (index < text.length) {
        val codePoint = text.codePointAt(index)
        index += Character.charCount(codePoint)
        val kept =
            when {
                codePoint == '\n'.code -> codePoint
                Character.isISOControl(codePoint) -> '?'.code
                codePoint in 0xD800..0xDFFF -> '?'.code
                else -> codePoint
            }
        val size = utf8Size(kept)
        if (bytes + size > maxBytes) break
        bytes += size
        shown.appendCodePoint(kept)
    }
    return shown.toString()
}

private fun utf8Size(codePoint: Int) =
    when {
        codePoint < 0x80 -> 1
        codePoint < 0x800 -> 2
        codePoint < 0x10000 -> 3
        else -> 4
    }

/** [text] cut to [MAX_MESSAGE_LENGTH] characters without splitting a surrogate pair. */
fun cutMessage(text: String): String {
    if (text.length <= MAX_MESSAGE_LENGTH) return text
    val cut = text.substring(0, MAX_MESSAGE_LENGTH)
    return if (cut.last().isHighSurrogate()) cut.dropLast(1) else cut
}

/**
 * The first `https://login.tailscale.com/` address in [text], matched without regard to the case of
 * its ASCII letters and ending at whitespace or a control character. Null when there is none or
 * when it passes [MAX_LINK_BYTES] bytes.
 */
fun findTailscaleLink(text: String): String? {
    val lowered = buildString { text.forEach { append(if (it in 'A'..'Z') it + 32 else it) } }
    val start = lowered.indexOf(TAILSCALE_LINK_START)
    if (start < 0) return null
    var end = start
    while (end < text.length && !text[end].isWhitespace() && !text[end].isISOControl()) end++
    val link = text.substring(start, end)
    return link.takeIf { it.toByteArray(Charsets.UTF_8).size <= MAX_LINK_BYTES }
}
