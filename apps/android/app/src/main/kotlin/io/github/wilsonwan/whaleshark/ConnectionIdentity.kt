package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.knownIcon
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/**
 * What a server last said about itself. The icon is null when this version knows none of them. The
 * server id is null for a server that has none, and for a copy of one that another connection
 * reaches.
 */
internal data class Identity(
    val name: String,
    val icon: MachineIcon? = null,
    val server: String? = null,
)

internal val DirectorySnapshot.machine
    get() = entities.values.firstNotNullOfOrNull { it.data as? EntityData.Machine }

/** Null for an older server, which has no display name. */
internal val EntityData.Machine.identity
    get() = if (hostName == null) null else Identity(name.oneLine(), knownIcon)

/** Names that several connections have are followed by the address. */
internal fun shownNames(
    entries: List<MachineEntry>,
    seen: Map<String, Identity>,
): Map<String, String> {
    val names = entries.associate { entry ->
        entry.id to (seen[entry.id]?.name?.takeIf { it.isNotBlank() } ?: entry.name)
    }
    val counts = names.values.groupingBy { it.lowercase() }.eachCount()
    return entries.associate { entry ->
        val name = names.getValue(entry.id)
        entry.id to
            if (counts.getValue(name.lowercase()) == 1) name
            else "$name (${entry.user}@${entry.addresses.first()})"
    }
}

/**
 * Keeps what each server last said, for while its connection is off. A file that cannot be read
 * counts as empty: each server says it again.
 */
internal class SeenIdentities(private val folder: () -> File) {
    private fun file() = folder().resolve("identities.json")

    fun read(): Map<String, Identity> =
        try {
            Json.parseToJsonElement(file().readText()).jsonObject.mapValues { (_, value) ->
                Identity(
                    value.jsonObject.text("name")!!,
                    MachineIcon.known(value.jsonObject.text("icon")),
                    value.jsonObject.text("server"),
                )
            }
        } catch (_: Exception) {
            emptyMap()
        }

    private fun JsonObject.text(key: String) = get(key)?.jsonPrimitive?.contentOrNull

    fun write(identities: Map<String, Identity>) {
        val json = buildJsonObject {
            for ((id, identity) in identities) putJsonObject(id) {
                put("name", identity.name)
                if (identity.icon != null) put("icon", identity.icon.wire)
                if (identity.server != null) put("server", identity.server)
            }
        }
        val file = file()
        val temporary = Files.createTempFile(file.parentFile!!.toPath(), "identities", ".tmp")
        try {
            Files.write(temporary, json.toString().toByteArray())
            Files.move(temporary, file.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } finally {
            Files.deleteIfExists(temporary)
        }
    }
}
