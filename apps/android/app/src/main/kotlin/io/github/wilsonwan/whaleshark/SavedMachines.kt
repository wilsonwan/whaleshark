package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.KnownHosts
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

internal const val MAX_FILE_BYTES = 64 * 1024

internal data class Saved(val entries: List<MachineEntry>, val damaged: Boolean = false)

internal class SavedMachines(
    private val folder: () -> File,
    private val known: KnownHosts,
    private val limit: Int = MAX_FILE_BYTES,
) {
    constructor(
        folder: File,
        known: KnownHosts,
        limit: Int = MAX_FILE_BYTES,
    ) : this({ folder }, known, limit)

    private fun machinesFile() = folder().resolve("machines.json")

    fun read() = readIfPresent() ?: Saved(emptyList())

    fun readIfPresent(): Saved? {
        val file = machinesFile()
        if (!file.exists()) return null
        try {
            val bytes = file.inputStream().use { it.readNBytes(limit + 1) }
            require(bytes.size <= limit)
            val json =
                Json.parseToJsonElement(bytes.decodeToString(throwOnInvalidSequence = true))
                    .jsonArray
            require(json.size <= MAX_MACHINES)
            val entries = json.map { element ->
                val fields = element.jsonObject
                val addresses =
                    fields.getValue("addresses").jsonArray.map {
                        val pair = it.jsonObject
                        Address(
                            pair.string("host"),
                            pair.getValue("port").jsonPrimitive.content.toInt(),
                        )
                    }
                MachineEntry(
                    fields.string("id"),
                    fields.string("name"),
                    fields.string("user"),
                    addresses,
                )
            }
            validate(entries)
            require(encode(entries) == json)
            return Saved(entries)
        } catch (_: Exception) {
            Files.move(
                file.toPath(),
                file.resolveSibling("machines.json.bad").toPath(),
                StandardCopyOption.REPLACE_EXISTING,
            )
            return Saved(emptyList(), true)
        }
    }

    private fun JsonObject.string(name: String) = getValue(name).jsonPrimitive.content

    private fun validate(entries: List<MachineEntry>) {
        require(entries.size <= MAX_MACHINES) { FULL }
        for ((i, entry) in entries.withIndex()) {
            val previous = entries.take(i)
            require(previous.none { it.id == entry.id } && entry.id.none { it.isISOControl() })
            val form = Form(entry)
            require(form.valid && form.entry(entry.id) == entry)
        }
    }

    private fun encode(entries: List<MachineEntry>) =
        JsonArray(
            entries.map { entry ->
                buildJsonObject {
                    put("id", entry.id)
                    put("name", entry.name)
                    put("user", entry.user)
                    put(
                        "addresses",
                        JsonArray(
                            entry.addresses.map { address ->
                                buildJsonObject {
                                    put("host", address.host)
                                    put("port", address.port)
                                }
                            }
                        ),
                    )
                }
            }
        )

    fun write(
        entries: List<MachineEntry>,
        added: MachineEntry? = null,
        pins: Map<Address, HostKey> = emptyMap(),
    ) {
        validate(entries)
        val bytes = encode(entries).toString().toByteArray()
        if (bytes.size > limit) throw IOException("The connections file is full.")
        val file = machinesFile()
        val temporary = Files.createTempFile(file.parentFile!!.toPath(), "machines", ".tmp")
        val inserted = mutableListOf<Address>()
        try {
            Files.write(temporary, bytes)
            if (added != null) {
                for ((address, pin) in pins) {
                    val old = known.find(added.id, address)
                    if (known.trustIfUnknown(added.id, address, pin) != pin)
                        throw IOException("Host key conflict")
                    if (old == null) inserted.add(address)
                }
            }
            Files.move(temporary, file.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (e: Exception) {
            if (added != null) for (address in inserted) known.forget(added.id, address)
            throw e
        } finally {
            Files.deleteIfExists(temporary)
        }
    }
}
