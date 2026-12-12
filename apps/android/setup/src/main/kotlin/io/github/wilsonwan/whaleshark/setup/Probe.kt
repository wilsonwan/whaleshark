package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.protocol.MAX_SAFE_INTEGER

data class Probe(
    val os: String,
    val arch: String,
    val libc: String,
    val systemd: Boolean,
    val linger: String,
    val fetch: String,
    val tools: List<String>,
    val free: Long,
    val current: ServerVersion?,
    val versions: List<ServerVersion>,
    val cpu: Cpu?,
    val size: Int?,
    val unsupported: String?,
    val missing: String?,
) {
    val previous = current?.let { installed ->
        versions.filter { it < installed }.sorted().lastOrNull()
    }
}

private val required =
    setOf("os", "arch", "libc", "systemd", "linger", "fetch", "tools", "free", "current")
private val tools = listOf("sha256sum", "tar", "gzip")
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
                key !in required ||
                    key in fields ||
                    value.encodeToByteArray().size > 256 ||
                    value.any { it.isISOControl() || it == '\ufffd' } ||
                    (value.isEmpty() && key != "tools")
            )
                return null
            fields[key] = value
        }
    }
    if (fields.keys != required) return null
    val os = fields.getValue("os")
    val arch = fields.getValue("arch")
    val libc = fields.getValue("libc")
    val manager = fields.getValue("systemd")
    val linger = fields.getValue("linger")
    val fetch = fields.getValue("fetch")
    val found = fields.getValue("tools").split(" ").filter(String::isNotEmpty)
    val free =
        fields.getValue("free").takeIf { value -> value.all { it in '0'..'9' } }?.toLongOrNull()
            ?: return null
    val link = fields.getValue("current")
    val current = if (link == "none") null else ServerVersion.parse(link) ?: return null
    if (
        manager !in listOf("yes", "no") ||
            linger !in listOf("yes", "no", "unknown") ||
            fetch !in listOf("curl", "wget", "none") ||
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
    val missing = buildList {
        if (fetch == "none") add("curl or wget")
        addAll(tools - found.toSet())
    }
    return Probe(
        os,
        arch,
        libc,
        manager == "yes",
        linger,
        fetch,
        found,
        free,
        current,
        versions,
        cpu,
        cpu?.let { release?.get(it)?.size },
        unsupported?.let(::display),
        if (missing.isEmpty()) null else display("$name needs ${missing.joinToString()}."),
    )
}
