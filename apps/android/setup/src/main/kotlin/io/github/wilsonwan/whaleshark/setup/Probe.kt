package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.protocol.MAX_SAFE_INTEGER

data class Probe(
    val os: String,
    val arch: String,
    val libc: String,
    val systemd: Boolean,
    val linger: String,
    val fetch: String,
    val packages: String,
    val tools: List<String>,
    val free: Long,
    val current: ServerVersion?,
    val versions: List<ServerVersion>,
    val cpu: Cpu?,
    val size: Int?,
    val unsupported: String?,
    val missing: String?,
    /** Whether a Whaleshark server is set up to run there, by whatever means. */
    val service: Boolean,
    /** The update that the computer has taken over and not finished. */
    val update: RunningUpdate?,
    val result: UpdateResult?,
    val incomplete: Boolean = false,
) {
    /** Cancelling an update also holds back older versions carried by other apps. */
    internal fun mayUpdateByItself(carried: ServerVersion): Boolean {
        if (update != null && !update.mayGiveWayTo(carried)) return false
        return when (result?.outcome) {
            null,
            UpdateResult.Outcome.DONE -> true
            UpdateResult.Outcome.CANCELLED -> carried > result.version
            else -> carried.compareTo(result.version) != 0
        }
    }

    val previous = current?.let { installed ->
        versions.filter { it < installed }.sorted().lastOrNull()
    }
}

private fun RunningUpdate.mayGiveWayTo(carried: ServerVersion) =
    !byPerson && state == RunningUpdate.State.WAIT && version < carried

private val required =
    setOf(
        "os",
        "arch",
        "libc",
        "systemd",
        "linger",
        "fetch",
        "packages",
        "tools",
        "free",
        "current",
        "service",
        "update",
        "result",
    )
/** What a later version may write here in a way this one does not know. */
private val ofUpdates = setOf("update", "result")
private val tools = listOf("sha256sum", "tar", "gzip")
private val installCommands =
    mapOf(
        "apt" to "sudo apt install",
        "dnf" to "sudo dnf install",
        "zypper" to "sudo zypper install",
        "pacman" to "sudo pacman -S",
    )

private fun missingTools(
    name: String,
    fetch: String,
    found: List<String>,
    manager: String,
): String? {
    val absent = tools - found.toSet()
    val needed = buildList {
        if (fetch == "none") add("curl or wget")
        addAll(absent)
    }
    if (needed.isEmpty()) return null
    val packages = buildList {
        if (fetch == "none") addAll(listOf("curl", "ca-certificates"))
        addAll(absent.map { if (it == "sha256sum") "coreutils" else it })
    }
    val command = installCommands[manager]
    return "$name needs ${needed.joinToString()}. " +
        if (command == null) "Install that on it, then check again."
        else
            "Run this in a terminal on it, then check again: $command ${packages.joinToString(" ")}"
}

private val glibc = Regex("""glibc ([0-9]+)\.([0-9]+)(?:\.[0-9]+)?""")

private fun supportedLibc(libc: String): Boolean {
    val (major, minor) = glibc.matchEntire(libc)?.destructured ?: return false
    val first = major.toDouble()
    return first > 2 || (first == 2.0 && minor.toDouble() >= 28)
}

internal fun parseProbe(text: String, name: String, release: ServerRelease?): Probe? {
    if (!text.endsWith('\n')) return null
    val fields = mutableMapOf<String, String>()
    val versions = mutableListOf<ServerVersion>()
    for (line in text.dropLast(1).splitToSequence('\n')) {
        val at = line.indexOf('=')
        if (at < 1) return null
        val key = line.substring(0, at)
        val value = line.substring(at + 1)
        if (key == "versions") {
            if (versions.size == 8) return null
            versions.add(ServerVersion.parse(value) ?: return null)
        } else {
            if (
                (key !in required && key != "incomplete") ||
                    key in fields ||
                    (key !in ofUpdates &&
                        (value.encodeToByteArray().size > 256 ||
                            value.any { it.isISOControl() || it == '\ufffd' } ||
                            (value.isEmpty() && key != "tools")))
            )
                return null
            fields[key] = value
        }
    }
    val incomplete = fields.remove("incomplete")
    if (fields.keys != required || incomplete != null && incomplete != "yes") return null
    val os = fields.getValue("os")
    val arch = fields.getValue("arch")
    val libc = fields.getValue("libc")
    val manager = fields.getValue("systemd")
    val linger = fields.getValue("linger")
    val service = fields.getValue("service")
    val fetch = fields.getValue("fetch")
    val packages = fields.getValue("packages")
    val found = fields.getValue("tools").split(" ").filter(String::isNotEmpty)
    val free =
        fields.getValue("free").takeIf { value -> value.all { it in '0'..'9' } }?.toLongOrNull()
            ?: return null
    val link = fields.getValue("current")
    val current = if (link == "none") null else ServerVersion.parse(link) ?: return null
    if (
        incomplete != null && current == null ||
            manager !in listOf("yes", "no") ||
            service !in listOf("yes", "no") ||
            linger !in listOf("yes", "no", "unknown") ||
            fetch !in listOf("curl", "wget", "none") ||
            (packages != "none" && packages !in installCommands) ||
            found.size > 3 ||
            found.any { it !in tools } ||
            free > MAX_SAFE_INTEGER
    )
        return null
    val cpu =
        when (arch) {
            "x86_64" -> Cpu.X64
            "aarch64",
            "arm64" -> Cpu.ARM64
            else -> null
        }
    val unsupported =
        when {
            os != "Linux" -> "$name runs $os. The server runs on Linux."
            cpu == null -> "$name runs on $arch; the server runs on x64 and arm64."
            !supportedLibc(libc) -> "$name has $libc. The server needs glibc 2.28 or newer."
            manager != "yes" ->
                "$name has no systemd user service manager. The server needs one to keep running."
            else -> null
        }
    return Probe(
        os,
        arch,
        libc,
        manager == "yes",
        linger,
        fetch,
        packages,
        found,
        free,
        current,
        versions,
        cpu,
        cpu?.let { release?.get(it)?.size },
        unsupported?.let(::display),
        missingTools(name, fetch, found, packages)?.let(::display),
        service == "yes",
        RunningUpdate.parse(fields.getValue("update")),
        UpdateResult.parse(fields.getValue("result")),
        incomplete != null,
    )
}
