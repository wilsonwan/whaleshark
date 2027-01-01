package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

const val WINDOWS_SHELL = "windows-shell"

enum class WindowsShell(val wire: String) {
    AUTO("auto"),
    PWSH("pwsh"),
    POWERSHELL("powershell"),
    GIT_BASH("git-bash"),
}

enum class InstalledShell(val choice: WindowsShell) {
    PWSH(WindowsShell.PWSH),
    POWERSHELL(WindowsShell.POWERSHELL),
    GIT_BASH(WindowsShell.GIT_BASH),
}

data class WindowsShells(
    val pwsh: String?,
    val powershell: String?,
    val gitBash: String?,
    val effective: InstalledShell?,
)

fun checkWindowsShells() = SessionCall(SessionMethods.checkWindowsShells, JsonObject(emptyMap()))

internal fun readWindowsShell(value: JsonElement, path: String): WindowsShell {
    val word = readString(value, path)
    return WindowsShell.entries.find { it.wire == word } ?: invalid(path, "unknown shell")
}

private val drive = Regex("""^(?:\\\\\?\\)?[a-zA-Z]:[\\/]""")

internal fun readWindowsShells(value: JsonElement, path: String): WindowsShells {
    val fields = Fields(readObject(value, path), path)
    fun executable(key: String): String? {
        val entry = fields.required(key)
        if (entry == JsonNull) return null
        val file = readText(entry, fields.at(key), ProtocolLimits.MAX_PATH_LENGTH)
        if (!drive.containsMatchIn(file) || '\u0000' in file)
            invalid(fields.at(key), "expected a local drive path")
        return file
    }
    val effective = fields.required("effective")
    return WindowsShells(
        executable("pwsh"),
        executable("powershell"),
        executable("git-bash"),
        if (effective == JsonNull) null
        else {
            val choice = readWindowsShell(effective, fields.at("effective"))
            InstalledShell.entries.find { it.choice == choice }
                ?: invalid(fields.at("effective"), "expected an installed shell")
        },
    )
}
