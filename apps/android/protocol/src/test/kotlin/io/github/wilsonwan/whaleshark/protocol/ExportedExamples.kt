package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

object ExportedExamples {
    val root: JsonObject by lazy {
        val stream =
            checkNotNull(
                ExportedExamples::class.java.getResourceAsStream("/protocol-examples.json")
            ) {
                "protocol-examples.json is missing: the exportProtocolExamples task writes it"
            }
        val text = stream.use { it.readBytes().decodeToString() }
        check(text.isNotBlank()) { "protocol-examples.json is empty" }
        Json.parseToJsonElement(text).jsonObject
    }

    fun table(name: String): JsonObject {
        val table = checkNotNull(root[name]) { "The export has no $name" }.jsonObject
        check(table.isNotEmpty()) { "The export's $name is empty" }
        return table
    }
}
