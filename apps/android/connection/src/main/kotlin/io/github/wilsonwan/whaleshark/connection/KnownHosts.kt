package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Base64
import java.util.Locale
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

const val MAX_KNOWN_HOSTS_BYTES = 256 * 1024

private const val MAX_ADDRESS_KEY_LENGTH = 512
private const val MAX_REMEMBERED = 64

/** No id of a connection holds a slash. */
private const val REMEMBERED = "computer/"

/**
 * The host keys the app trusts, by connection id and address, in one file in [folder]. A file over
 * [MAX_KNOWN_HOSTS_BYTES], or that cannot be read as this store wrote it, is renamed to `.bad`
 * (replacing an earlier one) and the store starts empty. Every call blocks on that file.
 */
class KnownHosts(private val folder: File) {
    private val lock = Any()
    private val file = folder.resolve(FILE)

    fun find(connectionId: String, address: Address): HostKey? =
        synchronized(lock) { load()[connectionId]?.get(key(address)) }

    internal fun <T> withPin(target: VerifiedTarget, decide: (HostKey?) -> T): T =
        synchronized(lock) { decide(find(target.id, target.pinnedAt)) }

    /** Replaces the key known for [address]. */
    fun trust(connectionId: String, address: Address, key: HostKey) {
        synchronized(lock) { store(load(), connectionId, address, key) }
    }

    /** Stores [key] only when none is known for [address], and returns the one known afterwards. */
    fun trustIfUnknown(connectionId: String, address: Address, key: HostKey): HostKey =
        synchronized(lock) {
            val hosts = load()
            hosts[connectionId]?.get(key(address))
                ?: key.also { store(hosts, connectionId, address, it) }
        }

    private fun store(
        hosts: MutableMap<String, MutableMap<String, HostKey>>,
        connectionId: String,
        address: Address,
        key: HostKey,
    ) {
        require(connectionId.length in 1..MAX_ID_LENGTH) {
            "An id is 1 to $MAX_ID_LENGTH characters"
        }
        hosts.getOrPut(connectionId) { linkedMapOf() }[key(address)] = key
        save(hosts)
    }

    fun forget(connectionId: String, address: Address) {
        synchronized(lock) {
            val hosts = load()
            val addresses = hosts[connectionId] ?: return
            addresses.remove(key(address))
            if (addresses.isEmpty()) hosts.remove(connectionId)
            save(hosts)
        }
    }

    /**
     * Keeps [keys] for the [computer] itself, for after its connection is gone. The store holds the
     * last [MAX_REMEMBERED] computers.
     */
    fun remember(computer: String, keys: Map<Address, HostKey>) {
        if (keys.isEmpty()) return
        synchronized(lock) {
            val hosts = load()
            val id = REMEMBERED + computer
            hosts.remove(id)
            hosts[id] = keys.mapKeysTo(linkedMapOf()) { (address, _) -> key(address) }
            val computers = hosts.keys.filter { it.startsWith(REMEMBERED) }
            hosts -= computers.dropLast(MAX_REMEMBERED).toSet()
            save(hosts)
        }
    }

    /** The keys that this phone knew for [computer] by a connection of its own. */
    fun remembered(computer: String): Set<HostKey> =
        synchronized(lock) { load()[REMEMBERED + computer]?.values?.toSet().orEmpty() }

    private fun key(address: Address) = address.toString().lowercase(Locale.ROOT)

    private fun load(): MutableMap<String, MutableMap<String, HostKey>> {
        if (!file.exists()) return linkedMapOf()
        val bytes = if (file.isFile) readUnlessLarger(file, MAX_KNOWN_HOSTS_BYTES) else null
        val parsed = bytes?.let {
            try {
                parse(it)
            } catch (_: IllegalArgumentException) {
                null
            } catch (_: NoSuchElementException) {
                null
            }
        }
        if (parsed != null) return parsed
        Files.move(
            file.toPath(),
            folder.resolve("$FILE.bad").toPath(),
            StandardCopyOption.REPLACE_EXISTING,
        )
        return linkedMapOf()
    }

    private fun save(hosts: Map<String, Map<String, HostKey>>) {
        val text = encode(hosts).toByteArray(Charsets.UTF_8)
        if (text.size > MAX_KNOWN_HOSTS_BYTES) {
            throw IOException("The known host keys no longer fit their file")
        }
        writePrivateFile(file, text)
    }

    private fun encode(hosts: Map<String, Map<String, HostKey>>) =
        JsonObject(
                mapOf(
                    "version" to JsonPrimitive(VERSION),
                    "connections" to
                        JsonObject(
                            hosts.mapValues { (_, addresses) ->
                                JsonObject(
                                    addresses.mapValues { (_, key) ->
                                        JsonObject(
                                            mapOf(
                                                "type" to JsonPrimitive(key.type),
                                                "key" to
                                                    JsonPrimitive(
                                                        Base64.getEncoder().encodeToString(key.blob)
                                                    ),
                                            )
                                        )
                                    }
                                )
                            }
                        ),
                )
            )
            .toString()

    private fun parse(bytes: ByteArray): MutableMap<String, MutableMap<String, HostKey>> {
        val text =
            try {
                Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
            } catch (e: CharacterCodingException) {
                throw SerializationException("The file is not UTF-8", e)
            }
        val root = Json.parseToJsonElement(text).jsonObject
        if (root.getValue("version") != JsonPrimitive(VERSION)) {
            throw SerializationException("Unknown version")
        }
        val hosts = linkedMapOf<String, MutableMap<String, HostKey>>()
        for ((id, addresses) in root.getValue("connections").jsonObject) {
            if (id.length !in 1..MAX_ID_LENGTH) throw SerializationException("Bad id")
            val keys = linkedMapOf<String, HostKey>()
            for ((address, entry) in addresses.jsonObject) {
                if (address.isEmpty() || address.length > MAX_ADDRESS_KEY_LENGTH) {
                    throw SerializationException("Bad address")
                }
                keys[address] = readKey(entry.jsonObject)
            }
            hosts[id] = keys
        }
        return hosts
    }

    private fun readKey(entry: JsonObject): HostKey {
        val type = entry.getValue("type").jsonPrimitive
        val key = entry.getValue("key").jsonPrimitive
        if (!type.isString || !key.isString) throw SerializationException("Not strings")
        return HostKey(type.content, Base64.getDecoder().decode(key.content))
    }

    private companion object {
        const val FILE = "known-hosts.json"
        const val VERSION = 1
    }
}
