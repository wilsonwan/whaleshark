package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.io.IOException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

private const val MAX_WAYS_BYTES = 128 * 1024

/** What a connection learned about the ways to its computer. */
data class Learned(
    /** The id of the server that told [addresses]. */
    val server: String? = null,
    val addresses: List<Address> = emptyList(),
    /** The address that led there last. */
    val last: Address? = null,
)

/**
 * The addresses that servers told, by connection, in one file in [folder] that apps before this one
 * do not read. What cannot be read counts as nothing learned. Every call blocks on that file.
 */
class LearnedWays(private val folder: File) {
    private val lock = Any()
    private val file = folder.resolve("learned-ways.json")

    fun of(connectionId: String): Learned =
        synchronized(lock) { load()[connectionId] }
            ?.let { saved ->
                try {
                    read(saved.jsonObject)
                } catch (_: IllegalArgumentException) {
                    null
                } catch (_: NoSuchElementException) {
                    null
                }
            } ?: Learned()

    fun keep(connectionId: String, learned: Learned) {
        synchronized(lock) { save(load() + (connectionId to write(learned))) }
    }

    fun forget(connectionId: String) {
        synchronized(lock) {
            val all = load()
            if (connectionId in all) save(all - connectionId)
        }
    }

    private fun load(): Map<String, JsonElement> =
        try {
            if (!file.isFile) emptyMap()
            else
                readUnlessLarger(file, MAX_WAYS_BYTES)
                    ?.let { Json.parseToJsonElement(it.decodeToString()).jsonObject }
                    .orEmpty()
        } catch (_: IOException) {
            emptyMap()
        } catch (_: IllegalArgumentException) {
            emptyMap()
        }

    private fun save(all: Map<String, JsonElement>) {
        val bytes = JsonObject(all).toString().toByteArray()
        if (bytes.size > MAX_WAYS_BYTES) throw IOException("The learned addresses are too many")
        writePrivateFile(file, bytes)
    }

    private fun write(learned: Learned) = buildJsonObject {
        learned.server?.let { put("server", it) }
        put("addresses", JsonArray(learned.addresses.map { it.json() }))
        learned.last?.let { put("last", it.json()) }
    }

    private fun read(saved: JsonObject) =
        Learned(
            saved["server"]?.jsonPrimitive?.content,
            saved.getValue("addresses").jsonArray.take(MAX_LEARNED).map(::address),
            saved["last"]?.let(::address),
        )

    private fun Address.json() = buildJsonObject {
        put("host", JsonPrimitive(host))
        put("port", JsonPrimitive(port))
    }

    private fun address(json: JsonElement) =
        json.jsonObject.let {
            Address(
                it.getValue("host").jsonPrimitive.content,
                it.getValue("port").jsonPrimitive.content.toInt(),
            )
        }
}
