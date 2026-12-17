package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import io.github.wilsonwan.whaleshark.protocol.KeyMatch
import io.github.wilsonwan.whaleshark.protocol.validEnvName

/** [text] took the place of [start] to [end] in [into]. */
internal class Paste(val start: Int, val end: Int, val text: String, val into: String)

/**
 * The text that [after] put in place of the selection of [before], when that is the whole change
 * and the caret ends behind it, as it does after a paste.
 */
internal fun pasteBetween(before: TextFieldValue, after: TextFieldValue): Paste? {
    val start = before.selection.min
    val end = before.selection.max
    val kept = before.text.length - end
    val pastedEnd = after.text.length - kept
    if (pastedEnd <= start || after.selection != TextRange(pastedEnd)) return null
    if (
        !after.text.regionMatches(0, before.text, 0, start) ||
            !after.text.regionMatches(pastedEnd, before.text, end, kept)
    )
        return null
    return Paste(start, end, after.text.substring(start, pastedEnd), before.text)
}

internal class PastedKey(val match: KeyMatch, val project: String, val paste: Paste) {
    var name by mutableStateOf(match.shape.name)
    var error by mutableStateOf<String?>(null)
    var saving by mutableStateOf(false)

    val validName
        get() = validEnvName(name)

    override fun toString() = "PastedKey(${match.masked})"
}

@Composable
internal fun KeyPasteDialog(input: MessageInput) {
    val shown = input.pastedKey ?: return
    val name = shown.name
    val valid = shown.validName
    val reference = if (valid) "\$$name" else "a reference to it"
    AlertDialog(
        onDismissRequest = { input.dismissKey(shown) },
        properties = DialogProperties(dismissOnClickOutside = !shown.saving),
        title = { Text("That looks like a key") },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    "It's saved encrypted as a secret variable of this project instead of going into the chat. The message gets $reference, and agents here can use it from their next run."
                )
                Text(
                    shown.match.masked,
                    Modifier.testTag("pasted-key"),
                    fontFamily = FontFamily.Monospace,
                )
                OutlinedTextField(
                    name,
                    {
                        shown.name = it
                        shown.error = null
                    },
                    Modifier.fillMaxWidth().testTag("key-name"),
                    enabled = !shown.saving,
                    label = { Text("Variable name") },
                    singleLine = true,
                    isError = !valid,
                    supportingText =
                        when {
                            !valid -> {
                                {
                                    Text(
                                        "Use letters, digits and underscores, and start with a letter or an underscore."
                                    )
                                }
                            }
                            name in input.projectVariables(shown.project) -> {
                                { Text("$name is already set; its saved value will be replaced.") }
                            }
                            else -> null
                        },
                )
                shown.error?.let {
                    Text(
                        it,
                        Modifier.testTag("key-error"),
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        },
        confirmButton = {
            Action(
                if (shown.saving) "Storing…" else "Store as variable",
                "store-key",
                enabled = valid && !shown.saving,
                look = Look.FILLED,
            ) {
                input.storeKey(shown)
            }
        },
        dismissButton = {
            Action("Paste as is", "paste-key", enabled = !shown.saving) {
                input.pasteAsIs(shown)
            }
        },
    )
}
