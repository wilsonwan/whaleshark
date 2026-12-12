package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.protocol.jsonTextProblem
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.format.ResolverStyle
import java.util.Locale
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

data class Preview(val from: String, val to: String, val restoresBackupFrom: String?)

data class Rollback(
    val from: String,
    val to: String,
    val restoredBackup: String?,
    val keptDatabase: String?,
) {
    val message = buildList {
        add("Rolled back from $from to $to.")
        add(
            if (restoredBackup != null) "Restored the backup from $restoredBackup."
            else "No backup was restored."
        )
        if (keptDatabase != null) add("Kept the newer database as $keptDatabase.")
    }
        .joinToString(" ")
}

private val timestamp =
    DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'", Locale.ROOT)
        .withResolverStyle(ResolverStyle.STRICT)

private fun validTime(text: String): Boolean {
    if (!Regex("[0-9]{8}T[0-9]{6}Z").matches(text)) return false
    return try {
        LocalDateTime.parse(text, timestamp)
        true
    } catch (_: DateTimeParseException) {
        false
    }
}

private fun JsonObject.string(key: String) =
    (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.validNullable(key: String, valid: (String) -> Boolean) =
    get(key) == JsonNull || string(key)?.let(valid) == true

private fun Output.record(): JsonObject? {
    if (stdout.truncated) return null
    val text = stdout.text()
    if (jsonTextProblem(text) != null) return null
    val obj =
        try {
            Json.parseToJsonElement(text) as? JsonObject ?: return null
        } catch (_: SerializationException) {
            return null
        }
    val from = ServerVersion.parse(obj.string("from") ?: return null) ?: return null
    val to = ServerVersion.parse(obj.string("to") ?: return null) ?: return null
    return obj.takeIf { from > to }
}

private fun Output.rollbackFailure(code: Int, change: Rollback? = null): RunResult.Failure {
    if (code == 0)
        return RunResult.Failure(
            step,
            "Could not read the rollback result. Check the installed version.",
            code,
        )
    val reason =
        when (code) {
            1 -> "The service or rollback failed. The server may have changed."
            2 -> "Rollback needs an installed server bundle."
            3 -> "The data folder is locked."
            4 -> "There is no usable earlier server with the required database information."
            10 -> "No matching backup is kept, so the older server cannot open the database."
            else -> "Check the installed version."
        }
    val last =
        stderr
            .text()
            .trimEnd { it.isWhitespace() || it == '\ufeff' }
            .substringAfterLast('\n')
            .encodeToByteArray()
    val diagnostic = last.decodeToString(maxOf(0, last.size - 512))
    val message = "Rollback failed (exit $code). $reason $diagnostic".trimEnd()
    return RunResult.Failure(
        step,
        if (change == null) message else "$message ${change.message}",
        code,
        change = change,
    )
}

internal fun Output.preview(code: Int): RunResult<Preview> {
    if (code != 0) return rollbackFailure(code)
    val obj = record() ?: return rollbackFailure(code)
    if (!obj.validNullable("restoresBackupFrom", ::validTime)) return rollbackFailure(code)
    return RunResult.Success(
        Preview(obj.string("from")!!, obj.string("to")!!, obj.string("restoresBackupFrom"))
    )
}

private const val PREFIX = "server.db.rolled-back-"

internal fun Output.rollback(code: Int): RunResult<Rollback> {
    val obj = record() ?: return rollbackFailure(code)
    if (
        !obj.validNullable("restoredBackup", ::validTime) ||
            !obj.validNullable("keptDatabase") {
                it.startsWith(PREFIX) && validTime(it.removePrefix(PREFIX))
            }
    )
        return rollbackFailure(code)
    val change =
        Rollback(
            obj.string("from")!!,
            obj.string("to")!!,
            obj.string("restoredBackup"),
            obj.string("keptDatabase"),
        )
    return if (code == 0) RunResult.Success(change) else rollbackFailure(code, change)
}
