package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal const val NOTES = "whats-new"
internal const val RELEASE_BY_TAG =
    "https://api.github.com/repos/wilsonwan/whaleshark/releases/tags/v"
internal const val NOTES_LIMIT = 256 * 1024
private const val NOTES_TIME = 30_000L
private const val CHUNK = 16 * 1024

internal enum class NotesFailure(val text: String, val retried: Boolean, val released: Boolean) {
    DEVELOPMENT(
        "This is your own build, not a release, so it has no release notes.",
        retried = false,
        released = false,
    ),
    OFFLINE(
        "The release notes could not be loaded: no connection to GitHub.",
        retried = true,
        released = true,
    ),
    MISSING("GitHub has no release for this version.", retried = false, released = false),
    UNREADABLE("The release notes could not be read.", retried = true, released = true),
}

internal sealed interface NotesReply {
    data class Found(val text: String) : NotesReply

    data class Failed(val why: NotesFailure) : NotesReply
}

private fun notesIn(reply: ByteArray, version: String): String {
    val release =
        try {
            Json.parseToJsonElement(reply.decodeToString(throwOnInvalidSequence = true))
        } catch (_: CharacterCodingException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    if (release !is JsonObject) throw Unreadable()
    if (release["tag_name"] != JsonPrimitive("v$version")) throw Unreadable()
    if (release["draft"] != JsonPrimitive(false)) throw Unreadable()
    // GitHub gives null for a release that was published without notes.
    val body = release["body"] ?: JsonNull
    if (body == JsonNull) return ""
    val notes = (body as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw Unreadable()
    return withoutDownloads(notes)
}

/** `scripts/release-manifest.ts` writes these around the links to the files of a release. */
private const val DOWNLOADS_START = "<!-- downloads -->"
private const val DOWNLOADS_END = "<!-- end of downloads -->"

private fun withoutDownloads(notes: String): String {
    val start = notes.indexOf(DOWNLOADS_START)
    val end = notes.indexOf(DOWNLOADS_END, maxOf(start, 0))
    if (start < 0 || end < 0) return notes
    return notes.take(start) + notes.drop(end + DOWNLOADS_END.length).trimStart()
}

private fun published(version: String) = ReleaseChannel.of(version).publishes(version)

/** Reads the published notes of [version], the running one, from the project's public releases. */
internal class ReleaseNotes(
    val version: String,
    private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    /** A build that was never released is answered without a request. */
    suspend fun read(): NotesReply {
        if (!published(version)) return NotesReply.Failed(NotesFailure.DEVELOPMENT)
        return try {
            withTimeoutOrNull(NOTES_TIME) { ask() } ?: NotesReply.Failed(NotesFailure.OFFLINE)
        } catch (_: Unreadable) {
            NotesReply.Failed(NotesFailure.UNREADABLE)
        } catch (_: IOException) {
            NotesReply.Failed(NotesFailure.OFFLINE)
        }
    }

    private suspend fun ask(): NotesReply = coroutineScope {
        val connection = open(URL(RELEASE_BY_TAG + version))
        val closer =
            launch(Dispatchers.IO, CoroutineStart.UNDISPATCHED) {
                try {
                    awaitCancellation()
                } finally {
                    connection.disconnect()
                }
            }
        try {
            withContext(Dispatchers.IO) {
                connection.prepare()
                when (connection.responseCode) {
                    200 -> NotesReply.Found(notesIn(connection.body(), version))
                    404 -> NotesReply.Failed(NotesFailure.MISSING)
                    else -> throw Unreadable()
                }
            }
        } catch (failure: IOException) {
            ensureActive()
            throw failure
        } finally {
            closer.cancel()
        }
    }

    private fun HttpURLConnection.prepare() {
        instanceFollowRedirects = false
        connectTimeout = NOTES_TIME.toInt()
        readTimeout = NOTES_TIME.toInt()
        useCaches = false
        setRequestProperty("User-Agent", "Whaleshark/$version")
        setRequestProperty("Accept", "application/vnd.github+json")
        setRequestProperty("Connection", "close")
        // Without this, Android asks for gzip, and the limit would count what it unpacks.
        setRequestProperty("Accept-Encoding", "identity")
    }

    private fun HttpURLConnection.body(): ByteArray {
        val read = ByteArrayOutputStream()
        val chunk = ByteArray(CHUNK)
        inputStream.use { input ->
            while (true) {
                val count = input.read(chunk)
                if (count < 0) return read.toByteArray()
                if (read.size() + count > NOTES_LIMIT) throw Unreadable()
                read.write(chunk, 0, count)
            }
        }
    }
}

@Composable
internal fun WhatsNewPage(back: () -> Unit) {
    val context = LocalContext.current
    val notes = (context.applicationContext as? WhalesharkApp ?: return).releaseNotes
    var attempt by remember { mutableIntStateOf(0) }
    var reply by remember { mutableStateOf<NotesReply?>(null) }
    LaunchedEffect(notes, attempt) { reply = notes.read() }
    val failure = (reply as? NotesReply.Failed)?.why
    Page("What's new in ${notes.version}", back, Modifier.testTag("whats-new")) {
        Column(
            Modifier.verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            when (val found = reply) {
                null -> NotesStatus("Loading the release notes…")
                is NotesReply.Failed -> NotesStatus(found.why.text)
                is NotesReply.Found ->
                    if (found.text.isBlank()) NotesStatus("This release has no notes.")
                    else {
                        val source =
                            remember(found) {
                                MarkdownSource("notes", emptyList(), found.text, false, true)
                            }
                        Markdown(source, remember { MarkdownCache() }) {}
                    }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (failure?.retried == true)
                    Action("Retry", "notes-retry", look = Look.FILLED) {
                        reply = null
                        attempt++
                    }
                val released = failure?.released ?: published(notes.version)
                Action(
                    if (released) "Open the release page" else "Open the releases page",
                    "notes-release",
                ) {
                    context.openPage(if (released) RELEASE_TAGS + notes.version else RELEASES)
                }
            }
        }
    }
}

@Composable
private fun NotesStatus(text: String) =
    Text(
        text,
        Modifier.testTag("notes-status").semantics { liveRegion = LiveRegionMode.Polite },
        style = MaterialTheme.typography.bodyLarge,
    )
