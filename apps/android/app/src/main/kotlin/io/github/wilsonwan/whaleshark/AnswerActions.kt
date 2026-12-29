package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import io.github.wilsonwan.whaleshark.theme.LineIcons

/**
 * The keys of the last answer of each turn. While the last turn is still [running], it has none.
 */
internal fun List<ConversationRow>.closingAnswers(running: Boolean): Set<String> {
    val keys = HashSet<String>()
    var answer: String? = null
    for (row in this) {
        if (row.isAnswer) answer = row.key
        else if (row.part == RowPart.ITEM && row.item.content.beginsTurn) {
            answer?.let(keys::add)
            answer = null
        }
    }
    if (!running) answer?.let(keys::add)
    return keys
}

/** False when Android does not take the text, such as one that is too long for it. */
internal fun Context.shareText(text: String) =
    try {
        val send =
            Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        startActivity(Intent.createChooser(send, null))
        true
    } catch (_: RuntimeException) {
        false
    }

/** What a screen reader offers on every part of an answer, also where no row stands under it. */
internal fun Modifier.answerActions(
    context: Context,
    text: String,
    speech: Speech?,
    quote: (() -> Unit)?,
) = semantics {
    customActions = buildList {
        add(CustomAccessibilityAction("Copy") { context.copyText(text) })
        if (speech != null)
            add(
                CustomAccessibilityAction(speech.label) {
                    speech.toggle()
                    true
                }
            )
        if (quote != null)
            add(
                CustomAccessibilityAction(QUOTE_PART) {
                    quote()
                    true
                }
            )
    }
}

@Composable
internal fun AnswerActions(text: String, speech: Speech?, quote: (() -> Unit)?) {
    val context = LocalContext.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.offset(x = -(touchTarget - iconSize) / 2)) {
        IconAction(LineIcons.copy, "Copy", "copy-answer", tint = muted) { context.copyText(text) }
        if (speech != null)
            IconAction(
                if (speech.on) LineIcons.square else LineIcons.volume2,
                speech.label,
                "read-aloud",
                tint = muted,
                onClick = speech.toggle,
            )
        IconAction(LineIcons.share2, "Share", "share-answer", tint = muted) {
            if (!context.shareText(text))
                Toast.makeText(context, "This answer is too long to share.", Toast.LENGTH_SHORT)
                    .show()
        }
        if (quote != null)
            IconAction(LineIcons.quote, QUOTE_PART, "quote-part", tint = muted, onClick = quote)
    }
}
