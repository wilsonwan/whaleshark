package io.github.wilsonwan.whaleshark

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextObfuscationMode
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaPage
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

internal fun isPdfName(name: String) = name.endsWith(".pdf", ignoreCase = true)

@Composable
internal fun MachineSessions.offersPdf() =
    MEDIA in (link.state.collectAsState().value as? Connected)?.features.orEmpty()

private const val UPLOAD = "pdf-upload/"

internal fun isPdfUpload(route: String?) = route?.startsWith(UPLOAD) == true

internal data class PdfUpload(val id: String, val name: String, val size: Long) {
    val route
        get() =
            UPLOAD + JsonArray(listOf(JsonPrimitive(id), JsonPrimitive(name), JsonPrimitive(size)))

    companion object {
        fun of(route: String): PdfUpload {
            val (id, name, size) = Json.parseToJsonElement(route.removePrefix(UPLOAD)).jsonArray
            return PdfUpload(
                id.jsonPrimitive.content,
                name.jsonPrimitive.content,
                size.jsonPrimitive.long,
            )
        }
    }
}

internal enum class PdfProblem(val message: String) {
    READ("Could not read the PDF."),
    CHANGED("This file changed."),
    UPDATE("Update Android System WebView to read this PDF."),
    BROKEN("This PDF is damaged or uses an unsupported format."),
}

internal class PdfReading(
    private val read: suspend (Long, Int, String?) -> SessionResult<MediaPage>
) {
    var problem by mutableStateOf<PdfProblem?>(null)
    var parts by mutableStateOf<MediaParts?>(null)
        private set

    var passwordRetry by mutableStateOf<Boolean?>(null)
        private set

    var page by mutableIntStateOf(1)
        private set

    var total by mutableIntStateOf(0)
        private set

    var ready by mutableStateOf(false)
        private set

    var post: ((String) -> Unit)? = null

    private suspend fun part(at: Long, length: Int, version: String?, size: Long?): MediaPage? {
        currentCoroutineContext().ensureActive()
        val result = read(at, length, version)
        currentCoroutineContext().ensureActive()
        val failure =
            when (result) {
                is SessionResult.Failure ->
                    if (result.code == "changed") PdfProblem.CHANGED else PdfProblem.READ
                is SessionResult.Success -> {
                    val value = result.value
                    when {
                        version != null && version != value.version ||
                            size != null && size != value.size -> PdfProblem.CHANGED
                        value.data.size.toLong() != minOf(length.toLong(), value.size - at) ->
                            PdfProblem.READ
                        else -> return value
                    }
                }
            }
        problem = failure
        return null
    }

    suspend fun start(version: String?) {
        val first = part(0, 65536, version, null) ?: return
        parts = MediaParts(first) { at, length -> part(at, length, first.version, first.size) }
    }

    fun unlock(value: String) {
        if (passwordRetry == null) return
        passwordRetry = null
        post?.invoke("unlock:$value")
    }

    fun go(number: Int) {
        if (number in 1..total) post?.invoke("go:$number")
    }

    suspend fun receive(message: String) {
        if (problem != null) return
        val first = parts?.start ?: return
        val fields = message.split(':')
        when (fields.first()) {
            "start" -> post?.invoke("start:${first.size}:${encoded(first.data)}")
            "range" -> {
                val at = fields.getOrNull(1)?.toLongOrNull() ?: return
                val length = fields.getOrNull(2)?.toIntOrNull() ?: return
                if (length !in 1..MEDIA_PAGE_BYTES || at < 0 || at > first.size - length) return
                val next = part(at, length, first.version, first.size) ?: return
                post?.invoke("range:$at:${encoded(next.data)}")
            }
            "password" -> passwordRetry = false
            "wrong" -> passwordRetry = true
            "broken" -> problem = PdfProblem.BROKEN
            "ready" -> ready = true
            "pages" -> total = fields.getOrNull(1)?.toIntOrNull()?.takeIf { it > 0 } ?: return
            "visible" -> {
                val from = fields.getOrNull(1)?.toIntOrNull() ?: return
                val to = fields.getOrNull(2)?.toIntOrNull() ?: return
                if (from !in 1..total || to !in from..total) return
                page = fields.getOrNull(3)?.toIntOrNull()?.takeIf { it in from..to } ?: from
                post?.invoke("draw:${maxOf(1, from - 1)}:${minOf(total, to + 1)}:$page")
            }
        }
    }

    private suspend fun encoded(data: ByteArray) =
        withContext(Dispatchers.Default) { Base64.getEncoder().encodeToString(data) }
}

@Composable
internal fun PdfFile(
    machine: MachineSessions,
    source: MediaSource,
    name: String,
    size: Long,
    version: String? = null,
    reload: (() -> Unit)? = null,
) {
    val connection = machine.link.state.collectAsState().value as? Connected ?: return
    if (MEDIA !in connection.features) return
    var attempt by remember { mutableIntStateOf(0) }
    key(machine, connection, source, version, attempt) {
        val reading = remember {
            PdfReading { at, length, known ->
                machine.actions.media(connection, source, at, length, known)
            }
        }
        LaunchedEffect(reading) { reading.start(version) }
        PdfToolbar(reading, name, size)
        val problem = reading.problem
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            if (problem != null) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    MessageLine(problem.message)
                    val changed = problem == PdfProblem.CHANGED
                    Action(if (changed) "Reload" else "Try again", "pdf-retry") {
                        if (changed && reload != null) reload() else attempt++
                    }
                }
            } else {
                if (reading.parts != null) machine.pdfSurface(reading)
                val retry = reading.passwordRetry
                if (retry != null) PdfPassword(retry, reading::unlock)
                else if (!reading.ready) Caption("Loading…", Modifier.testTag("pdf-loading"))
            }
        }
    }
}

@Composable
private fun PdfToolbar(reading: PdfReading, name: String, size: Long) {
    val resolver = LocalContext.current.applicationContext.contentResolver
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val save =
        rememberLauncherForActivityResult(CreateDocument("application/pdf")) { uri ->
            if (uri != null)
                scope.launch {
                    saving = true
                    try {
                        failed = !resolver.saveDocument(uri) { reading.parts }
                    } finally {
                        saving = false
                    }
                }
        }
    val page = reading.page
    val total = reading.total
    val enabled = reading.problem == null
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (total > 0) Text("$page / $total", Modifier.testTag("pdf-count"))
        Caption(fileSize(size), Modifier.weight(1f).padding(horizontal = 8.dp))
        IconAction(
            LineIcons.arrowUp,
            "Previous page",
            "pdf-previous",
            enabled = enabled && page > 1,
        ) {
            reading.go(page - 1)
        }
        IconAction(
            LineIcons.arrowDown,
            "Next page",
            "pdf-next",
            enabled = enabled && page < total,
        ) {
            reading.go(page + 1)
        }
        IconAction(
            LineIcons.download,
            "Save to the phone",
            "pdf-save",
            enabled = !saving && reading.parts != null && reading.problem != PdfProblem.CHANGED,
        ) {
            save.launch(name)
        }
    }
    if (failed) MessageLine("Could not save the file.")
}

@Composable
private fun PdfPassword(retry: Boolean, submit: (String) -> Unit) {
    val state = remember { TextFieldState() }
    val focus = remember { FocusRequester() }
    fun unlock() {
        val value = state.text.toString()
        state.clearText()
        submit(value)
    }
    LaunchedEffect(retry) { focus.requestFocus() }
    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("This PDF needs a password. It stays on this phone.")
        if (retry) Text("Incorrect password. Try again.")
        OutlinedSecureTextField(
            state,
            Modifier.focusRequester(focus).testTag("pdf-password"),
            label = { Text("Password") },
            textObfuscationMode = TextObfuscationMode.Hidden,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = KeyboardType.Password,
                    imeAction = ImeAction.Done,
                    autoCorrectEnabled = false,
                ),
            onKeyboardAction = { unlock() },
        )
        Action("Unlock", "pdf-unlock", onClick = ::unlock)
    }
}
