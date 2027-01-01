package io.github.wilsonwan.whaleshark

import android.content.Context
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal class ShareFiles(context: Context, private val scope: CoroutineScope) {
    val io = Dispatchers.IO.limitedParallelism(1)
    private val folder by lazy { context.noBackupFilesDir.resolve("shares") }
    private val unassigned = mutableSetOf<File>()

    fun read(): List<Shared> {
        val files = mutableMapOf<String, MutableList<PickedFile>>()
        val shares = mutableMapOf<String, Shared>()
        for (record in folder.listFiles().orEmpty().sortedBy { it.name }) {
            if (record.extension != "json") {
                if (!record.metadata.exists()) record.delete()
                continue
            }
            try {
                val data = JSONObject(record.readText())
                if (!data.isNull("name")) {
                    val file = folder.resolve(record.nameWithoutExtension)
                    require(file.isFile && file.length() == data.getLong("size"))
                    val id = file.name.substringBeforeLast('-')
                    files.getOrPut(id) { mutableListOf() }.add(pick(file, data))
                } else {
                    val id = record.nameWithoutExtension
                    val errors = data.getJSONArray("problems")
                    shares[id] =
                        Shared(
                            data.getString("text"),
                            files.getOrPut(id) { mutableListOf() },
                            List(errors.length()) { errors.getString(it) },
                            record = record,
                        )
                }
            } catch (_: Exception) {
                record.delete()
                shares[record.name] =
                    Shared("", emptyList(), listOf("Could not read a saved share."))
            }
        }
        for ((id, group) in files) {
            if (id !in shares) shares[id] = Shared("", group, emptyList())
        }
        return shares.values.toList()
    }

    fun save(shared: Shared): Shared {
        val problems = shared.problems.toMutableList()
        val files = mutableListOf<PickedFile>()
        var savedRecord: File? = null
        folder.mkdirs()
        val id = "${System.currentTimeMillis()}-${UUID.randomUUID()}"
        for ((index, file) in shared.files.withIndex()) {
            val reason =
                when {
                    unassigned.size >= ProtocolLimits.MAX_MESSAGE_ATTACHMENTS ->
                        "Only 100 attachments fit in a message."
                    file.image && file.size > ProtocolLimits.MAX_FILE_BYTES ->
                        "Images are limited to 50 MiB before resizing."
                    file.size > ProtocolLimits.MAX_FILE_BYTES -> "Files are limited to 50 MiB."
                    unassigned.sumOf { it.length() } + file.size >
                        ProtocolLimits.MAX_MESSAGE_ATTACHMENT_BYTES ->
                        "Attachments are limited to 100 MiB altogether."
                    else -> null
                }
            if (reason != null) {
                problems.add(reason)
                continue
            }
            val copy = folder.resolve("$id-$index")
            try {
                file.copyTo(copy)
                val data =
                    JSONObject()
                        .put("name", hideKeys(file.name))
                        .put("size", file.size)
                        .put("image", file.image)
                copy.metadata.writeAtOnce(data.toString())
                files.add(pick(copy, data, file.name))
            } catch (_: Exception) {
                copy.delete()
                problems.add("Could not save the attachment. Attach it again.")
            }
        }
        if (shared.text.isNotEmpty() || problems.isNotEmpty()) {
            val masked = hideKeys(shared.text)
            val saved = if (masked == shared.text) problems else problems + HIDDEN_IN_DRAFT
            val record = folder.resolve("$id.json")
            try {
                record.writeAtOnce(
                    JSONObject()
                        .put("text", masked)
                        .put("problems", JSONArray(saved.map(::hideKeys)))
                        .toString()
                )
                savedRecord = record
            } catch (_: Exception) {
                problems.add("The share will be lost if the app closes.")
            }
        }
        return Shared(shared.text, files, problems, record = savedRecord)
    }

    private fun PickedFile.copyTo(copy: File) {
        open().use { input ->
            copy.outputStream().use { output ->
                val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                var left = size
                while (left > 0) {
                    val count = input.read(buffer, 0, minOf(left, buffer.size.toLong()).toInt())
                    require(count > 0)
                    output.write(buffer, 0, count)
                    left -= count
                }
                require(input.read() == -1)
            }
        }
    }

    private val File.metadata
        get() = folder.resolve("$name.json")

    private fun pick(
        file: File,
        data: JSONObject,
        name: String = data.getString("name"),
    ): PickedFile {
        val image = data.getBoolean("image")
        if (data.isNull("machine")) unassigned.add(file)
        return PickedFile(
            name,
            file.length(),
            image,
            shared = true,
            restoredFor = data.optString("machine").ifEmpty { null },
            waitOn = { machine ->
                scope.launch(io) {
                    unassigned.remove(file)
                    if (data.optString("machine") == machine && file.metadata.exists())
                        return@launch
                    try {
                        file.metadata.writeAtOnce(data.put("machine", machine).toString())
                    } catch (_: java.io.IOException) {
                        file.metadata.delete()
                    }
                }
            },
            finishShare = { discard ->
                scope.launch(io) {
                    unassigned.remove(file)
                    file.metadata.delete()
                    if (discard) file.delete()
                }
            },
        ) {
            file.inputStream()
        }
    }
}
