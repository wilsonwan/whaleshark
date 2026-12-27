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
    val fromHub: List<Address> = emptyList(),
)

/**
 * The addresses that servers told, by connection, in one file in [folder] that apps before this one
 * do not read. What cannot be read counts as nothing learned. Every call blocks on that file.
 */
class LearnedWays(private val folder: File) {
    private val lock = Any()
    private val file = folder.resolve("learned-ways.json")

    fun of(connectionId: String): Learned = synchronized(lock) { read(load()[connectionId]) }

    fun hubRoutes(): Map<String, List<Address>> =
        synchronized(lock) { load().mapValues { read(it.value).fromHub } }

    fun keepHub(connectionId: String, server: String, addresses: List<Address>) {
        synchronized(lock) {
            val all = load()
            val old = read(all[connectionId])
            val before = if (old.server == server) old else Learned(server)
            save(all + (connectionId to write(before, addresses.take(MAX_LEARNED))))
        }
    }

    fun keep(connectionId: String, learned: Learned) {
        synchronized(lock) {
            val all = load()
            val old = read(all[connectionId])
            val hub = if (old.server == learned.server) old.fromHub else emptyList()
            save(all + (connectionId to write(learned, hub)))
        }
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

    private fun write(learned: Learned, hub: List<Address>) = buildJsonObject {
        learned.server?.let { put("server", it) }
        val told = learned.addresses - learned.fromHub.toSet()
        put("addresses", JsonArray(told.map { it.json() }))
        if (hub.isNotEmpty()) put("hub", JsonArray(hub.map { it.json() }))
        learned.last?.let { put("last", it.json()) }
    }

    private fun read(value: JsonElement?): Learned {
        val saved = value as? JsonObject ?: return Learned()
        return try {
            val hub = saved["hub"]?.jsonArray.orEmpty().take(MAX_LEARNED).map(::address)
            val told = saved.getValue("addresses").jsonArray.take(MAX_LEARNED).map(::address)
            Learned(
                saved["server"]?.jsonPrimitive?.content,
                (hub + told).distinct().take(MAX_LEARNED),
                saved["last"]?.let(::address),
                hub,
            )
        } catch (_: IllegalArgumentException) {
            Learned()
        } catch (_: NoSuchElementException) {
            Learned()
        }
    }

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
