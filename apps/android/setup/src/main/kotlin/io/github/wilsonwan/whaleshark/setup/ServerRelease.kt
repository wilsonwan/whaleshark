package io.github.wilsonwan.whaleshark.setup

enum class Cpu {
    X64,
    ARM64,
}

class ServerRelease
internal constructor(val version: String, val x64: ReleaseFile, val arm64: ReleaseFile) {
    operator fun get(cpu: Cpu): ReleaseFile =
        when (cpu) {
            Cpu.X64 -> x64
            Cpu.ARM64 -> arm64
        }
}

class ReleaseFile
internal constructor(
    val name: String,
    val size: Int,
    val sha256: String,
    val url: String,
    internal val stage: Script,
    internal val install: Script,
    internal val installIfStopped: Script,
    internal val handOver: HandOverScript,
)

/** The text around each place of the run id, [before] and [after] what a hand-over chooses. */
internal class HandOverScript(private val before: List<String>, private val after: List<String>) {
    fun input(run: String, byPerson: Boolean, now: Boolean, replaces: String?): ByteArray {
        require(runId.matches(run) && (replaces == null || runId.matches(replaces)))
        val by = if (byPerson) "person" else "itself"
        val choices =
            "by='$by'\nnow='${if (now) "yes" else "no"}'\nreplaces='${replaces ?: "none"}'\n"
        return (before.joinToString(run) + choices + after.joinToString(run)).encodeToByteArray()
    }
}

private val runId = Regex("[0-9a-f]{12}")

internal class Script(private val before: String, private val after: String) {
    fun input(run: String): ByteArray {
        require(runId.matches(run))
        return (before + run + after).encodeToByteArray()
    }
}
