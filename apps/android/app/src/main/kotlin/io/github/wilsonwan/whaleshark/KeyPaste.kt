package io.github.wilsonwan.whaleshark

import android.text.Editable
import android.text.TextWatcher
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

/** [text] took the place of [start] to [end] in [into]. */
internal class Paste(val start: Int, val end: Int, val text: String, val into: String)

internal fun TextFieldValue.replacesSelectionOf(before: TextFieldValue): Boolean {
    val start = before.selection.min
    val end = before.selection.max
    val kept = before.text.length - end
    val insertedEnd = text.length - kept
    return insertedEnd >= start &&
        selection == TextRange(insertedEnd) &&
        text.regionMatches(0, before.text, 0, start) &&
        text.regionMatches(insertedEnd, before.text, end, kept)
}

internal fun pasteBetween(before: TextFieldValue, after: TextFieldValue): Paste? {
    val start = before.selection.min
    if (after.selection.start <= start || !after.replacesSelectionOf(before)) return null
    return Paste(
        start,
        before.selection.max,
        after.text.substring(start, after.selection.start),
        before.text,
    )
}

@Composable internal fun secretColour() = LocalWhalesharkColors.current[ColorTokens.lookGreen]

internal fun secretReference(name: String, folder: Boolean = false) =
    "🔒" + (if (folder) "$" else "") + name

private val lockPattern = Regex("🔒([$]?[A-Za-z_][A-Za-z0-9_]*)")
private val lockFont = FontFamily(Font(R.font.secret_lock))

internal fun String.needsLockSpace(end: Int, next: Char?) =
    next != null &&
        (next in 'a'..'z' || next in 'A'..'Z' || next in '0'..'9' || next == '_') &&
        lockPattern.findAll(this).any { it.range.last + 1 == end }

internal fun String.temporaryNames() =
    lockPattern.findAll(this).map { it.groupValues[1] }.filterNot { it.startsWith('$') }.toSet()

internal fun String.lockStart(name: String) =
    lockPattern.findAll(this).firstOrNull { it.groupValues[1] == name }?.range?.first

/** Marks each named secret in [lock], the colour of an open lock on a light ground. */
internal fun AnnotatedString.secretMarks(lock: Color): AnnotatedString {
    if (!contains("🔒")) return this
    return buildAnnotatedString {
        append(this@secretMarks)
        for (match in lockPattern.findAll(this@secretMarks)) {
            addStyle(
                SpanStyle(color = lock, background = lock.copy(alpha = 0.15f)),
                match.range.first,
                match.range.last + 1,
            )
            addStyle(
                SpanStyle(fontFamily = lockFont, color = lock),
                match.range.first,
                match.range.first + "🔒".length,
            )
        }
    }
}

internal class PastedKey(
    val project: String?,
    val index: Int,
    name: String,
    value: String,
    folder: Boolean,
    val mask: String? = null,
) {
    var name by mutableStateOf(name)
    var value by mutableStateOf(value)
    var folder by mutableStateOf(folder)
    var removed by mutableStateOf(false)
    var literal by mutableStateOf(false)
    var replace by mutableStateOf(false)
    var saved by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
    val valid
        get() =
            validEnvName(name) &&
                validSecret(value) &&
                validSecretValue(value) &&
                !name.contains(value)
}

internal class KeyReview(
    val paste: Paste,
    val items: List<PastedKey>,
    val editing: MessageSecret? = null,
) {
    var chosen by mutableStateOf(items.singleOrNull())
    var saving by mutableStateOf(false)
    val active
        get() = items.filterNot { it.removed }

    fun earlier(item: PastedKey) = active.takeWhile { it !== item }.find { it.name == item.name }

    fun count(temporary: List<MessageSecret>) =
        temporary.count { old -> old !== editing && active.none { it.name == old.name } } +
            active.count { !it.folder }

    fun render(): String {
        val keys = items.associateBy { it.index }
        val lines = paste.text.lines()
        if (items.size == 1 && lines.count { it.isNotBlank() } <= 1 && items.single().literal)
            return paste.text
        return lines
            .mapIndexedNotNull { index, line ->
                val item = keys[index]
                when {
                    item == null || item.literal -> line
                    item.removed -> null
                    else -> secretReference(item.name, item.folder)
                }
            }
            .joinToString("\n")
    }
}

internal fun reviewKeys(paste: Paste, project: String?, folder: Boolean): KeyReview? {
    val items =
        paste.text.lines().mapIndexedNotNull { index, original ->
            val line = original.trim()
            val supplied = line.substringBefore('=', "").trim()
            if (supplied.any { it.isWhitespace() }) return@mapIndexedNotNull null
            val match = matchKey(line.substringAfter('=')) ?: return@mapIndexedNotNull null
            PastedKey(
                project,
                index,
                supplied.takeIf(::validEnvName) ?: match.shape.name,
                match.key,
                folder,
                match.masked,
            )
        }
    return if (items.isEmpty()) null else KeyReview(paste, items)
}

@Composable
internal fun SecretChips(input: MessageInput) {
    val batch = input.review
    if (batch == null && input.temporary.isEmpty()) return
    Row(
        Modifier.horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (batch == null) {
            for (secret in input.temporary) Action(
                "edit-secret-" + secret.name,
                enabled = true,
                look = Look.OUTLINED,
                modifier = Modifier,
                onClick = { input.addSecret(secret) },
            ) {
                Text(AnnotatedString(secretReference(secret.name)).secretMarks(secretColour()))
            }
        } else {
            for (item in batch.active) {
                val duplicate = input.conflict(item)
                Surface(
                    color =
                        if (duplicate) MaterialTheme.colorScheme.errorContainer
                        else MaterialTheme.colorScheme.surface,
                    shape = MaterialTheme.shapes.small,
                ) {
                    Action(
                        item.name + (if (duplicate) " · Duplicate name" else ""),
                        "review-key-" + item.index,
                        enabled = !batch.saving,
                    ) {
                        batch.chosen = item
                    }
                }
            }
        }
    }
    if (batch != null) {
        if (batch.count(input.temporary) > 8)
            Text("Choose up to eight temporary secrets per message.")
        Row {
            Action(
                "Protect all (" + batch.active.size + ")",
                "protect-all",
                enabled = input.canStore(batch),
            ) {
                input.storeKey(batch.active.first())
            }
            Action("Cancel", "cancel-review", enabled = !batch.saving) { input.dismissReview() }
        }
    }
}

@Composable
internal fun KeyPasteDialog(input: MessageInput) {
    val batch = input.review ?: return
    val shown = batch.chosen ?: return
    fun dismiss() {
        if (batch.saving) return
        if (batch.items.size == 1) input.dismissReview() else batch.chosen = null
    }
    Sheet(
        if (shown.mask == null) "Add secret" else "That looks like a key",
        ::dismiss,
        secure = true,
    ) {
        key(shown) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                SecretEditor(input, batch, shown, ::dismiss)
            }
        }
    }
}

@Composable
private fun SecretEditor(
    input: MessageInput,
    batch: KeyReview,
    shown: PastedKey,
    dismiss: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val field = remember { SecretField(context).apply { text.append(shown.value) } }
    val editable = !batch.saving && !shown.saved
    val color = MaterialTheme.colorScheme.onSurface.toArgb()
    DisposableEffect(field, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) field.display(false)
        }
        lifecycle.addObserver(observer)
        val watcher =
            object : TextWatcher {
                override fun beforeTextChanged(
                    s: CharSequence?,
                    start: Int,
                    count: Int,
                    after: Int,
                ) = Unit

                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) =
                    Unit

                override fun afterTextChanged(s: Editable?) {
                    shown.value = s?.toString().orEmpty()
                    shown.error = null
                }
            }
        field.addTextChangedListener(watcher)
        onDispose {
            lifecycle.removeObserver(observer)
            field.removeTextChangedListener(watcher)
            field.discard()
        }
    }
    AndroidView(
        factory = { field },
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("secret-value"),
        update = {
            it.contentDescription = "Secret value"
            it.hint = "Secret value"
            it.setTextColor(color)
            it.isEnabled = editable
        },
    )
    LaunchedEffect(field) { field.requestFocus() }
    if (shown.mask != null && shown.value.length >= 4)
        Text(
            matchKey(shown.value)?.masked ?: ("••••••••" + shown.value.takeLast(4)),
            Modifier.testTag("pasted-key"),
        )
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action(if (field.visible) "Hide" else "Show", "show-secret", enabled = editable) {
            field.display(!field.visible)
        }
        Action("Paste", "paste-secret", enabled = editable) {
            field.onTextContextMenuItem(android.R.id.paste)
        }
    }
    if (!field.valid || !validSecretValue(shown.value))
        Text(
            field.feedback
                ?: "Use one line of at least four characters and at most 8,192 UTF-8 bytes."
        )
    val invalidName = !validEnvName(shown.name)
    OutlinedTextField(
        shown.name,
        {
            shown.name = it
            shown.replace = false
            shown.error = null
        },
        Modifier.fillMaxWidth().testTag("key-name"),
        enabled = editable,
        label = { Text("Variable name") },
        singleLine = true,
        isError = invalidName,
    )
    if (invalidName)
        Text("Use 1–128 ASCII letters, digits or underscores. Start with a letter or underscore.")
    else if (shown.value.isNotEmpty() && shown.name.contains(shown.value))
        Text("Keep the value out of the name.")
    if (input.conflict(shown)) {
        Surface(
            color = MaterialTheme.colorScheme.errorContainer,
            contentColor = MaterialTheme.colorScheme.onErrorContainer,
        ) {
            Text(
                "Duplicate name. Keep the earlier value, replace it or rename this secret.",
                Modifier.padding(6.dp),
            )
        }
        Row {
            Action("Keep earlier", "keep-earlier", enabled = editable) { input.removeKey(shown) }
            Action("Replace", "replace-key", enabled = editable) {
                val earlier = batch.earlier(shown)
                if (earlier != null) earlier.removed = true else shown.replace = true
            }
        }
    }
    Action(
        "24 hours",
        "temporary-key",
        enabled = editable && input.supportsSecrets,
        look = if (shown.folder) Look.OUTLINED else Look.FILLED,
    ) {
        shown.folder = false
    }
    Text(
        if (input.sideChat) "Temporary secrets are available only in the main conversation."
        else if (input.supportsSecrets)
            "This agent can read a private file on this computer for 24 hours after sending. Send in an idle connected session."
        else "Connect to an updated server for temporary delivery."
    )
    Action(
        "Keep for this folder",
        "folder-key",
        enabled = editable && shown.project != null,
        look = if (shown.folder) Look.FILLED else Look.OUTLINED,
    ) {
        shown.folder = true
    }
    Text(
        if (shown.project == null) "Select a folder to keep a secret."
        else
            "Stored privately on this computer. Subsequent agent runs throughout this folder can use the variable until you remove or replace it."
    )
    shown.error?.let {
        Text(it, Modifier.testTag("key-error"), color = MaterialTheme.colorScheme.error)
    }
    val multiple = batch.items.size > 1
    Action(
        if (batch.saving) "Saving…"
        else if (multiple) "Done" else if (shown.folder) "Store as variable" else "Insert secret",
        "store-key",
        enabled =
            !batch.saving &&
                field.valid &&
                shown.valid &&
                !input.conflict(shown) &&
                (multiple || input.canStore(batch)),
        look = Look.FILLED,
    ) {
        if (multiple) batch.chosen = null else input.storeKey(shown)
    }
    Row {
        Action("Cancel", "cancel-key", enabled = !batch.saving, onClick = dismiss)
        if (batch.editing != null || shown.mask != null)
            Action("Remove", "remove-key", enabled = !batch.saving) { input.removeKey(shown) }
    }
    if (shown.mask != null) {
        var warned by remember { mutableStateOf(false) }
        if (warned) {
            Text("The original value can remain in the draft and conversation.")
            Action(
                "Paste literal value",
                "confirm-literal",
                enabled = editable,
                look = Look.DANGER,
            ) {
                input.removeKey(shown, true)
            }
        } else Action("Paste as is", "paste-key", enabled = editable) { warned = true }
    }
}
