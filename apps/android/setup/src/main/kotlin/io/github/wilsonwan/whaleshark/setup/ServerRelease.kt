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
)

internal class Script(private val before: String, private val after: String) {
    fun input(run: String): ByteArray {
        require(runId.matches(run))
        return (before + run + after).encodeToByteArray()
    }

    private companion object {
        val runId = Regex("[0-9a-f]{12}")
    }
}
