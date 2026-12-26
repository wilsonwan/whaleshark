package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext

internal data class PhoneStorage(
    val previews: Long,
    val attachments: Long,
    val other: Long,
    val removable: Long,
) {
    val total
        get() = previews + attachments + other
}

internal class StoredCopies(
    private val context: Context,
    private val lists: KeptLists,
    private val machines: List<String>,
    private val videos: Map<File, Mutex>,
) {
    fun measure(clear: Boolean = false): PhoneStorage {
        val previews = machines.map(lists::file).toSet()
        val pictures =
            listOf(
                    context.cacheDir.resolve("captures"),
                    context.cacheDir.resolve("proof-videos"),
                    context.filesDir.resolve("clipboard"),
                )
                .map { it.toPath() }
        var sessions = 0L
        var media = 0L
        var other = 0L
        var removable = 0L
        context.dataDir
            .walkTopDown()
            .onEnter { !Files.isSymbolicLink(it.toPath()) }
            .onFail { _, error -> throw error }
            .filter { Files.isRegularFile(it.toPath(), LinkOption.NOFOLLOW_LINKS) }
            .forEach { file ->
                val preview = file in previews
                val video = videos[file]
                if (clear && preview) synchronized(lists) { Files.deleteIfExists(file.toPath()) }
                if (clear && video != null && video.tryLock()) {
                    try {
                        Files.deleteIfExists(file.toPath())
                    } finally {
                        video.unlock()
                    }
                }
                val size = file.length()
                if (preview || video != null && !video.isLocked) removable += size
                when {
                    preview -> sessions += size
                    pictures.any { file.toPath().startsWith(it) } -> media += size
                    else -> other += size
                }
            }
        return PhoneStorage(sessions, media, other, removable)
    }
}

@Composable
internal fun StoragePage(shell: Shell, machines: List<Machine>, back: (() -> Unit)?) {
    val app = LocalContext.current.applicationContext as WhalesharkApp
    val ids = machines.map { it.entry.id }
    key(ids) {
        StorageView(back) { clear ->
            val copies = StoredCopies(app, shell.lists, ids, app.proofVideos.copies())
            withContext(Dispatchers.IO) { copies.measure(clear) }
        }
    }
}

@Composable
internal fun StorageView(back: (() -> Unit)?, read: suspend (Boolean) -> PhoneStorage) {
    val scope = rememberCoroutineScope()
    var usage by remember { mutableStateOf<PhoneStorage?>(null) }
    var problem by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    var details by remember { mutableStateOf(false) }
    suspend fun measure(clear: Boolean) {
        usage = null
        problem = false
        try {
            usage = read(clear)
        } catch (_: IOException) {
            problem = true
        }
    }
    LaunchedEffect(Unit) { measure(false) }
    Page("Storage", back, Modifier.testTag("storage")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            val space = usage
            val inset = Modifier.padding(horizontal = 20.dp, vertical = 8.dp)
            if (problem) {
                Caption("Couldn’t check all files.", inset)
                Action("Try again", "storage-retry", inset) { scope.launch { measure(false) } }
            } else if (space == null) Caption("Checking storage…", inset)
            else {
                InfoRow("On this phone", fileSize(space.total), "storage-total")
                InfoRow("Offline session previews", fileSize(space.previews), "storage-previews")
                InfoRow("Attachments and pictures", fileSize(space.attachments), "storage-media")
                InfoRow("Voices and speech models", "0 B", "storage-speech")
                InfoRow("Other app data", fileSize(space.other), "storage-other")
                Group("Can be fetched again")
                if (space.removable == 0L) Caption("Nothing to remove.", inset)
                else
                    Action("Remove ${fileSize(space.removable)}", "storage-remove", inset) {
                        asking = true
                    }
                Caption("Kept on this phone · ${fileSize(space.total - space.removable)}", inset)
                Action("How this works", "storage-help", inset) { details = !details }
                if (details)
                    Caption(
                        "The phone saves session titles and previews. Full conversations and speech models stay on your computers. Android manages phone voices.\n\nOnly previews and downloaded videos can be removed. Drafts, unsent messages, pictures, connections, keys and settings stay here.",
                        inset,
                    )
                if (asking)
                    Confirm(
                        "Remove saved previews and downloaded videos? You’ll need a connection to get them back.",
                        "Remove",
                        { asking = false },
                    ) {
                        asking = false
                        scope.launch { measure(true) }
                    }
            }
        }
    }
}
