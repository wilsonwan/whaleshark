package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.QuickReply
import io.github.wilsonwan.whaleshark.protocol.isMissionId

private const val SCHEME = "thread:"

private val lastAddress = Regex("""]\(([^()\s]+)$""")

/** The text in which the link to a thread that it ends within has an empty address, or null. */
private fun QuickReply.withEmptyAddress(): String? {
    val address = lastAddress.find(text)?.groupValues?.get(1) ?: return null
    val isOfThread = address.startsWith(SCHEME) || !complete && SCHEME.startsWith(address)
    if (!isOfThread) return null
    val closed = text.dropLast(address.length) + "$SCHEME)"
    return closed.takeIf { threadLink.findAll(it).lastOrNull()?.range?.last == it.lastIndex }
}

/** The text of the reply. Each link to a thread is only its name, marked with a valid id. */
private fun QuickReply.words(): AnnotatedString {
    val source = withEmptyAddress() ?: text
    return buildAnnotatedString {
        append("Quick reply · ")
        var at = 0
        for (link in threadLink.findAll(source)) {
            append(source, at, link.range.first)
            val start = length
            append(link.value.withThreadTitles())
            val id = link.groupValues[2]
            if (isMissionId(id)) addStringAnnotation(THREAD, id, start, length)
            at = link.range.last + 1
        }
        append(source, at, source.length)
    }
}

/** The line of a quick reply with links to the threads of the project, and what stands in it. */
@Composable
internal fun rememberQuickReply(
    reply: QuickReply
): Pair<AnnotatedString, Map<String, InlineTextContent>> {
    val threads = LocalChatThreads.current
    val words = remember(reply) { markedText(reply.words()) }
    val linked = rememberLinkedThreads(words, threads)
    val color = MaterialTheme.colorScheme.primary
    val line =
        remember(words, linked, threads, color) {
            val signed = words.withSigns(linked.keys)
            val links =
                signed.getStringAnnotations(THREAD, 0, signed.length).mapNotNull { link ->
                    val session = linked[link.item]?.session ?: return@mapNotNull null
                    link to { _: String -> threads?.open(session) ?: Unit }
                }
            signed.withLinks(links, color)
        }
    return line to marks + rememberSigns(linked.keys, threads, 10.dp)
}
