package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.annotation.RequiresApi
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val shareActions = setOf(Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE)

/** What an intent of another app holds, before anything in it was opened. */
internal class Incoming(val text: String, val files: List<Uri>, val refused: Int = 0)

/** Null when there is nothing in it to share. Another app wrote every part of the intent. */
internal fun Intent.incoming(): Incoming? {
    if (action !in shareActions) return null
    return try {
        val text = getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().trim()
        val subject = getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString().orEmpty().trim()
        val files =
            if (action == Intent.ACTION_SEND)
                listOfNotNull(getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
            else
                getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                    .orEmpty()
                    .filterNotNull()
        val joined =
            listOf(subject.takeUnless { it.evenlySpaced() in text.evenlySpaced() }.orEmpty(), text)
                .filter { it.isNotEmpty() }
                .joinToString("\n")
        Incoming(joined, files.distinct()).takeIf {
            it.text.isNotEmpty() || it.files.isNotEmpty()
        }
    } catch (_: RuntimeException) {
        null
    }
}

private val spaces = Regex("\\s+")

private fun String.evenlySpaced() = replace(spaces, " ")

/** [next] below this text, unless it stands there already. */
internal fun String.withShared(next: String) =
    if (next.isEmpty() || this == next || endsWith("\n\n$next")) this
    else if (isEmpty()) next else "$this\n\n$next"

private val reordering = ('\u202a'..'\u202e') + ('\u2066'..'\u2069')
private val unseen = listOf('\u200b', '\ufeff') + ('\u2060'..'\u2064')

/** The tag characters and the supplementary variation selectors, which can carry unseen text. */
private val unseenBlocks = listOf(0xE0000..0xE007F, 0xE0100..0xE01EF)

/** The text without what a person cannot see in it and an agent would still read. */
internal fun visibleText(raw: String): String = buildString {
    val text = raw.replace("\r\n", "\n").replace('\r', '\n')
    var index = 0
    while (index < text.length) {
        val code = text.codePointAt(index)
        index += Character.charCount(code)
        val shown =
            when {
                code == '\n'.code || code == '\t'.code -> true
                Character.isISOControl(code) -> false
                !Character.isBmpCodePoint(code) -> unseenBlocks.none { code in it }
                code.toChar().isSurrogate() -> false
                else -> code.toChar() !in reordering && code.toChar() !in unseen
            }
        if (shown) appendCodePoint(code)
    }
}

/** What another app shared, read and checked, until the message box takes it. */
internal class Shared(
    val text: String,
    val files: List<PickedFile>,
    val problems: List<String>,
    /** Whether the message box starts to take dictated text. */
    val speak: Boolean = false,
    val record: File? = null,
) {
    val empty
        get() = text.isEmpty() && files.isEmpty() && problems.isEmpty()
}

internal const val HIDDEN_LEFT_OUT = "Hidden characters were left out of the shared text."
internal const val NOT_THEIRS =
    "A shared file was left out: the app that shared it may not open it."
internal const val SHARED_TOO_LONG = "The shared text does not fit in a message and was left out."

internal fun Incoming.read(context: Context): Shared {
    val problems = mutableListOf<String>()
    var shown = visibleText(text)
    if (shown != text.replace("\r\n", "\n").replace('\r', '\n')) problems.add(HIDDEN_LEFT_OUT)
    if (shown.codePointCount(0, shown.length) > ProtocolLimits.MAX_MESSAGE_LENGTH) {
        shown = ""
        problems.add(SHARED_TOO_LONG)
    }
    if (refused > 0) problems.add(NOT_THEIRS)
    val (picked, errors) = Selection(files, photo = false, shared = true).read(context)
    return Shared(shown, picked, problems + errors)
}

/** Holds what other apps shared until a message box on the Sessions tab takes it. */
internal class Sharing(private val context: Context, private val scope: CoroutineScope) {
    val pending = mutableStateListOf<Shared>()
    val waiting
        get() = pending.lastOrNull()

    private val store = ShareFiles(context, scope)

    init {
        scope.launch { pending.addAll(withContext(store.io) { store.read() }) }
    }

    fun receive(incoming: Incoming) {
        scope.launch {
            pending.add(withContext(store.io) { store.save(incoming.read(context)) })
        }
    }

    /** Opens an empty message box, as the launcher's New session shortcut asks. */
    fun startNew(speak: Boolean = false) {
        pending.add(Shared("", emptyList(), emptyList(), speak))
    }

    fun taken(shared: Shared, discard: Boolean = false) {
        if (!pending.remove(shared)) return
        if (discard) shared.files.forEach { it.finishShare(true) }
        shared.record?.let { scope.launch(store.io) { it.delete() } }
    }
}

/** Takes what other apps share and hands it to the app's own task. It shows nothing. */
class ShareActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val incoming = intent.incoming()?.readable()
        val open =
            Intent(this, MainActivity::class.java)
                .addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP
                )
        val files = incoming?.files.orEmpty()
        if (files.isNotEmpty()) {
            val clip = ClipData.newRawUri(null, files.first())
            for (uri in files.drop(1)) clip.addItem(ClipData.Item(uri))
            open.clipData = clip
            open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            startActivity(open)
        } catch (_: SecurityException) {
            open.clipData = null
            startActivity(open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        if (incoming != null) (application as WhalesharkApp).sharing.receive(incoming)
        finish()
    }

    /** Keeps the files an app named that only this app, and not that app, may read. */
    private fun Incoming.readable(): Incoming {
        val content = files.filter { it.scheme == "content" }
        val allowed =
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) content
            else content.filter(::callerCanRead)
        return Incoming(
            text,
            allowed + files.filter { it.scheme != "content" },
            content.size - allowed.size,
        )
    }

    @RequiresApi(Build.VERSION_CODES.VANILLA_ICE_CREAM)
    private fun callerCanRead(uri: Uri) =
        try {
            initialCaller.checkContentUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
                PackageManager.PERMISSION_GRANTED
        } catch (_: RuntimeException) {
            false
        }
}

internal val PickedFile.kind
    get() = if (image) AttachmentKind.IMAGE else AttachmentKind.FILE

/**
 * Shared files that wait for a connection and for an agent that takes them. They go along to
 * another connection, as they can be read again for as long as the app runs.
 */
internal class WaitingFiles(private val input: MessageInput) {
    var files by mutableStateOf(emptyList<PickedFile>())
        private set

    var problems by mutableStateOf(emptyList<String>())
        private set

    fun add(more: List<PickedFile>, errors: List<String> = emptyList()) {
        more.forEach { it.waitOn(input.machine.machineId) }
        files += more
        problems = (problems + errors).distinct()
    }

    fun clear() {
        files.forEach { it.finishShare(true) }
        files = emptyList()
        problems = emptyList()
    }

    fun clearProblems() {
        problems = emptyList()
    }

    /** Attaches what the chosen agent takes. The rest waits for another agent. */
    fun place() {
        if (files.isEmpty()) return
        val target = input.attachmentTarget() ?: return
        val chips = target.draft.chips.toMutableList()
        val limits = input.machine.lastAttachmentLimits
        val (fitting, later) =
            files.partition { file ->
                if (!target.agent.takes(file.kind)) return@partition false
                val chip = UploadChip(file)
                if (chip.rejection(chips, target.agent, limits) == null) chips.add(chip)
                else chip.rejection(emptyList(), target.agent, limits) != null
            }
        if (fitting.isEmpty()) return
        files = later
        input.attach(target, fitting, emptyList())
        val accepted = input.draft.chips.mapNotNull { it.shared }
        fitting.forEach { it.finishShare(it !in accepted) }
    }

    /** Gives up every shared file, the attached ones too, for another message box to take. */
    fun release(): List<PickedFile> {
        val attached = input.draft.chips.filter { it.shared != null }
        for (chip in attached) input.remove(input.draft, chip)
        val kept = input.draft.chips.mapNotNull { it.shared }.toSet()
        val released = attached.mapNotNull { it.shared }.filterNot { it in kept }
        val all = released + files
        files = emptyList()
        return all
    }
}

/** False while the box is busy or the shared text does not fit. */
internal fun NewSessionState.take(shared: Shared): Boolean {
    if (pending != null || dictating) return false
    val own = input.draft.text.trimEnd()
    val text = own.withShared(shared.text)
    val fits = text.codePointCount(0, text.length) <= ProtocolLimits.MAX_MESSAGE_LENGTH
    if (shared.text.isNotEmpty() && !fits) {
        val problem =
            if (shared.record == null) "The shared text won’t fit in this message."
            else "The shared text is saved. It won’t fit in this message."
        waiting.add(emptyList(), shared.problems + problem)
        return false
    }
    if (shared.text.isNotEmpty()) edit(text)
    waiting.add(shared.files, shared.problems)
    waiting.place()
    if (shared.speak) machine.dictation.wish(this)
    return true
}

/**
 * Opens the message box on the saved computer, or where a new session would start for a new share.
 * Nothing is sent: the person chooses the project and sends.
 */
@Composable
internal fun TakeShared(
    sharing: Sharing,
    starting: Machine?,
    machines: List<Machine> = listOfNotNull(starting),
    compose: (Machine) -> Unit,
) {
    for (shared in sharing.pending) key(shared) {
        if (shared.speak && !LocalPhoneSettings.current.dictationEnabled)
            LaunchedEffect(shared) { sharing.taken(shared) }
        else {
            val saved = shared.files.firstOrNull()?.restoredFor
            val id = saved ?: starting?.let { remember { it.entry.id } }
            val machine = machines.firstOrNull { it.entry.id == id }
            val form = machine?.sessions?.newSession
            if (form != null && (saved == null || machine.state() is MachineState.Connected)) {
                LaunchedEffect(form) {
                    if (shared !in sharing.pending) return@LaunchedEffect
                    if (!form.shown) form.open(machine.project.value)
                    compose(machine)
                }
                LaunchedEffect(form, form.pending, form.dictating, form.input.draft.text) {
                    if (shared in sharing.pending && form.take(shared)) sharing.taken(shared)
                }
            }
        }
    }
}

/** Says in the list that something waits, for as long as no connection can take it. */
@Composable
internal fun SharedLine(sharing: Sharing) {
    val shared = sharing.waiting?.takeUnless { it.empty } ?: return
    SlimLine(
        if (shared.files.any { it.restoredFor != null })
            "Shared files are waiting for the chosen computer."
        else "What you shared opens here once a connection works.",
        "Discard",
        "discard-shared",
        LineIcons.paperclip,
    ) {
        sharing.taken(shared, discard = true)
    }
}

/** Attaches the files that wait as soon as they can be, and says what became of the others. */
@Composable
internal fun WaitingLines(form: NewSessionState, connected: Boolean) {
    val waiting = form.waiting
    val files = waiting.files
    val target = if (files.isEmpty()) null else form.input.attachmentTarget()
    if (target != null) LaunchedEffect(files, target) { waiting.place() }
    if (files.isEmpty() && waiting.problems.isEmpty()) return
    Column {
        for (problem in waiting.problems) SlimLine(
            revealHidden(problem).text,
            "OK",
            "shared-problem",
            announced = true,
            onClick = waiting::clearProblems,
        )
        if (files.isNotEmpty())
            SlimLine(
                (if (files.size == 1) "1 shared file waits"
                else "${files.size} shared files wait") +
                    when {
                        !connected -> " for the connection."
                        files.any { target?.agent.takes(it.kind) } -> " for room in the message."
                        else -> " for an agent that takes it."
                    },
                "Remove",
                "shared-files",
                LineIcons.paperclip,
                onClick = waiting::clear,
            )
    }
}
