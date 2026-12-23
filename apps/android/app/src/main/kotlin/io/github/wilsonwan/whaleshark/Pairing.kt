package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MAX_ADDRESSES
import io.github.wilsonwan.whaleshark.connection.MAX_HOST_BYTES
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.ONE_TIME_SEED_BYTES
import io.github.wilsonwan.whaleshark.connection.OneTimeKey
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import java.nio.ByteBuffer
import java.util.Base64

internal const val MAX_CODE_BYTES = 2048
internal const val MAX_MACHINES = 32
internal const val FULL = "You can save up to 32 connections."
internal const val NOT_PAIRING = "This is not a Whaleshark code."
private val codeUserPattern = Regex("[a-z_][a-z0-9_.-]{0,31}")
private val hostPattern = Regex("[A-Za-z0-9._:%-]{1,$MAX_HOST_BYTES}")
private val keyTypes =
    setOf(
        "ssh-ed25519",
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
        "ssh-rsa",
    )

internal fun String.fits(bytes: Int) = length <= bytes && toByteArray().size <= bytes

/** Null when [encoded] is no key of a [type] that this phone can check. */
internal fun readHostKey(type: String, encoded: String): HostKey? {
    if (type !in keyTypes) return null
    val bytes =
        try {
            Base64.getDecoder().decode(encoded)
        } catch (_: IllegalArgumentException) {
            return null
        }
    val names =
        bytes.size in (5 + type.length)..1024 &&
            ByteBuffer.wrap(bytes).int == type.length &&
            String(bytes, 4, type.length, Charsets.US_ASCII) == type
    return if (names) HostKey(type, bytes) else null
}

private val controls = Regex("[\\p{Cc}]")

internal fun String.oneLine() = replace(controls, " ")

internal fun validName(name: String) =
    name.none { it.isISOControl() } && name.trim().run { codePointCount(0, length) in 1..MAX_NAME }

internal data class Endpoint(val host: String = "", val port: String = "22") {
    constructor(address: Address) : this(address.host, address.port.toString())

    val bare = if (':' in host) host.removeSurrounding("[", "]") else host
    val validHost = !bare.startsWith('-') && hostPattern.matches(bare)
    val validPort = port.all { it in '0'..'9' } && port.toIntOrNull() in 1..65535

    fun address() = Address(bare, port.toInt())
}

internal fun Address.same(other: Address) = port == other.port && host.equals(other.host, true)

internal data class FieldError(val field: String, val message: String)

internal const val MAX_NAME = 64

/** Without a [name], the connection goes by its first host until its server says its name. */
internal data class Form(
    val name: String = "",
    val user: String = "",
    val endpoints: List<Endpoint> = listOf(Endpoint()),
) {
    constructor(
        entry: MachineEntry
    ) : this(
        if (entry.name == entry.addresses.first().host.take(MAX_NAME)) "" else entry.name,
        entry.user,
        entry.addresses.map(::Endpoint),
    )

    val valid
        get() = (name.isEmpty() || validName(name)) && error() == null

    fun error(): FieldError? {
        if (!ListedComputer.isUser(user))
            return FieldError(
                "user",
                "Start with a letter, a digit or _. Use up to 64 letters, digits, _, ., @, + or -.",
            )
        if (endpoints.size !in 1..MAX_ADDRESSES) return FieldError("host0", "Use 1 to 4 addresses.")
        for ((index, field) in endpoints.withIndex()) {
            if (!field.validHost)
                return FieldError(
                    "host$index",
                    "Use 1 to 253 host characters and do not start with -.",
                )
            if (!field.validPort) return FieldError("port$index", "Use a port from 1 to 65535.")
            if (endpoints.take(index).any { it.address().same(field.address()) })
                return FieldError("host$index", "That address is already listed.")
        }
        return null
    }

    /**
     * Takes a first address such as `user@host` or `user@host:port` apart. More than one colon
     * belongs to an IPv6 address, unless brackets are around it.
     */
    fun apart(): Form {
        val written = endpoints.firstOrNull() ?: return this
        val text = written.host.trim()
        val place = text.substringAfterLast('@')
        val colon =
            when {
                place.startsWith('[') -> place.indexOf("]:") + 1
                place.count { it == ':' } == 1 -> place.indexOf(':')
                else -> 0
            }
        val host = if (colon > 0) place.take(colon) else place
        val port = if (colon > 0) place.drop(colon + 1) else ""
        return copy(
            user = text.substringBeforeLast('@', "").ifEmpty { user },
            endpoints =
                listOf(Endpoint(host.removeSurrounding("[", "]"), port.ifEmpty { written.port })) +
                    endpoints.drop(1),
        )
    }

    fun entry(id: String): MachineEntry {
        val addresses = endpoints.map { it.address() }
        val own = name.trim().ifEmpty { addresses.first().host.take(MAX_NAME) }
        return MachineEntry(id, own, user, addresses)
    }

    fun duplicate(entries: List<MachineEntry>) = entries.find {
        it.user == user && it.addresses.first().same(endpoints.first().address())
    }
}

/** [once] is null in a code from an app that could not let a phone in. */
internal class Pairing(val form: Form, val pins: Map<Address, HostKey>, val once: OneTimeKey?)

internal fun oversizedMessage(text: String): String {
    val prefix = text.take(MAX_CODE_BYTES).toByteArray().take(MAX_CODE_BYTES)
    val line = prefix.count { it == '\n'.code.toByte() } + 1
    return "Invalid pairing code at line $line: the code exceeds 2 KiB."
}

private fun readOnce(text: String): OneTimeKey? {
    val seed =
        try {
            Base64.getDecoder().decode(text)
        } catch (_: IllegalArgumentException) {
            return null
        }
    try {
        return if (seed.size == ONE_TIME_SEED_BYTES) OneTimeKey(seed) else null
    } finally {
        seed.fill(0)
    }
}

/** Reads a code that may have lost its last line break on the way through another app. */
internal fun readCode(text: String) = parsePairing(text.trimEnd() + "\n")

internal fun parsePairing(text: String): Pairing {
    require(text.startsWith("whaleshark-pair")) { NOT_PAIRING }
    require(text.fits(MAX_CODE_BYTES)) { oversizedMessage(text) }
    val lines = text.split('\n')
    fun bad(index: Int): Nothing {
        val line = lines[index]
        val shown = if (line.trim().startsWith("once")) "" else ": ${line.take(80).oneLine()}"
        throw IllegalArgumentException("Invalid pairing code at line ${index+1}$shown")
    }
    val version = lines.first().removePrefix("whaleshark-pair ")
    if (version.matches(Regex("[1-9][0-9]*")) && version != "1")
        throw IllegalArgumentException("This code is from a newer Whaleshark. Update the app.")
    if (lines.first() != "whaleshark-pair 1") bad(0)
    var name: String? = null
    var user: String? = null
    var once: OneTimeKey? = null
    val pins = linkedMapOf<Address, HostKey>()
    for (i in 1 until lines.lastIndex) {
        val line = lines[i]
        if (line.isEmpty() || line.any { it.isISOControl() } || line.startsWith(" ")) bad(i)
        val value = line.substringAfter(' ', "")
        when (line.substringBefore(' ')) {
            "name" -> {
                if (name != null || !validName(value)) bad(i)
                name = value.trim()
            }
            "user" -> {
                if (user != null || !codeUserPattern.matches(value)) bad(i)
                user = value
            }
            "addr" -> {
                val parts = value.split(' ')
                if (parts.size != 4 || pins.size >= MAX_ADDRESSES) bad(i)
                val (host, port, type, encoded) = parts
                val endpoint = Endpoint(host, port)
                if (
                    !endpoint.validHost ||
                        !endpoint.validPort ||
                        (':' in host && host == endpoint.bare)
                )
                    bad(i)
                val address = endpoint.address()
                if (pins.keys.any { it.same(address) }) bad(i)
                pins[address] = readHostKey(type, encoded) ?: bad(i)
            }
            "once" -> {
                if (once != null) bad(i)
                once = readOnce(value) ?: bad(i)
            }
            "whaleshark-pair" -> bad(i)
        }
    }
    if (lines.last().isNotEmpty() || name == null || user == null || pins.isEmpty())
        bad(lines.lastIndex)
    return Pairing(Form(name, user, pins.keys.map(::Endpoint)), pins, once)
}
