package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.protocol.isMissionId
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** Marks the words of a link to a thread, by the id of the thread. */
internal const val THREAD = "thread"

/** Marks the room for a sign in the text, which is no part of what was written. */
private const val SIGN = "thread-sign"

private const val SCHEME = "thread:"
private const val ID_LENGTH = 22

/** A place in the text for something else, and what keeps the next word beside it. */
private const val SIGN_TEXT = "\uFFFC"
private const val BESIDE = "\u2060"

private val halfLink = Regex("""]\(($SCHEME[A-Za-z0-9_-]{0,$ID_LENGTH}|[a-z]{1,6})$""")

/** The id in the address of a link to a thread, or null for any other address. */
internal fun threadIn(address: String): String? =
    address.takeIf { it.startsWith(SCHEME) }?.removePrefix(SCHEME)?.takeIf(::isMissionId)

/** The text with the end of a link to a thread that did not arrive yet, or null without one. */
internal fun String.withWholeLink(): String? {
    val address = halfLink.find(takeLast(SCHEME.length + ID_LENGTH + 2))?.groupValues?.get(1)
    if (address == null || !address.startsWith(SCHEME) && !SCHEME.startsWith(address)) return null
    val id = address.removePrefix(SCHEME).takeIf { address.startsWith(SCHEME) }.orEmpty()
    return dropLast(address.length) + SCHEME + id.padEnd(ID_LENGTH, '_') + ")"
}

/** The words as they were written, without the room for signs. */
internal fun AnnotatedString.written(): String {
    val signs = getStringAnnotations(SIGN, 0, length)
    val formulas = getStringAnnotations(FORMULA, 0, length)
    if (signs.isEmpty() && formulas.isEmpty()) return text
    return buildString {
        var at = 0
        for (part in (signs + formulas).sortedBy { it.start }) {
            append(this@written.text, at, part.start)
            if (part.tag == FORMULA) append(part.item)
            at = part.end
        }
        append(this@written.text, at, this@written.length)
    }
}

/** A thread that the project of the chat has. The [session] is null when there is none to open. */
internal data class LinkedThread(val session: String?)

/** The threads of the project that the [text] links to, by their ids. */
@Composable
internal fun rememberLinkedThreads(
    text: AnnotatedString,
    threads: ChatThreads?,
): Map<String, LinkedThread> {
    if (threads == null) return emptyMap()
    val ids =
        remember(text) {
            text.getStringAnnotations(THREAD, 0, text.length).map { it.item }.distinct()
        }
    val found = mutableMapOf<String, LinkedThread>()
    for (id in ids) key(id) {
        DisposableEffect(threads, id) {
            val hide = threads.show(id)
            onDispose(hide)
        }
        val linked by
            remember(threads, id) {
                val face = threads.face(ThreadMention(id, null, ""))
                derivedStateOf {
                    face.value.takeIf { it.state != null }?.let { LinkedThread(it.session) }
                }
            }
        linked?.let { found[id] = it }
    }
    return found
}

/** Makes room for a sign before the words of each link to one of the [threads]. */
internal fun AnnotatedString.withSigns(threads: Set<String>): AnnotatedString {
    val links = getStringAnnotations(THREAD, 0, length).filter { it.item in threads }
    if (links.isEmpty()) return this
    return buildAnnotatedString {
        var at = 0
        for (link in links.sortedBy { it.start }) {
            append(this@withSigns.subSequence(at, link.start))
            val start = length
            appendInlineContent("$SCHEME${link.item}", SIGN_TEXT)
            append(BESIDE)
            addStringAnnotation(SIGN, link.item, start, length)
            at = link.start
        }
        append(this@withSigns.subSequence(at, this@withSigns.length))
    }
}

/** What stands in the rooms of [withSigns], of a [size] that grows with the text of the phone. */
@Composable
internal fun rememberSigns(
    ids: Set<String>,
    threads: ChatThreads?,
    size: Dp = 14.dp,
): Map<String, InlineTextContent> =
    remember(ids, threads, size) {
        if (threads == null) emptyMap()
        else
            ids.associate { id ->
                "$SCHEME$id" to
                    InlineTextContent(
                        Placeholder(1.05.em, 1.em, PlaceholderVerticalAlign.TextCenter)
                    ) {
                        LinkSign(threads, id, size)
                    }
            }
    }

@Composable
private fun LinkSign(threads: ChatThreads, id: String, unscaled: Dp) {
    val face by remember(threads, id) { threads.face(ThreadMention(id, null, "")) }
    val state = face.state
    val size = with(LocalDensity.current) { unscaled * fontScale }
    Box(Modifier.fillMaxSize().clearAndSetSemantics {}, Alignment.CenterStart) {
        if (state == ThreadState.WAITING || state == ThreadState.RESOLVED)
            ThreadSign(state, still = true, size = size)
        else
            Icon(
                LineIcons.messageSquare,
                contentDescription = null,
                Modifier.size(size),
                tint = MaterialTheme.colorScheme.primary,
            )
    }
}
