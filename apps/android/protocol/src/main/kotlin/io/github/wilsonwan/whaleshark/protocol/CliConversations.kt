package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val CLI_CONVERSATIONS = "cli-conversations"

data class CliListing(
    val conversations: List<CliConversation>,
    val home: String?,
    val missing: Boolean,
)

data class CliConversation(
    val id: String,
    val agent: String,
    val name: String,
    val folder: String,
    val title: String,
    val updated: Long,
    val active: Boolean,
)

internal fun readCli(result: Fields) =
    CliListing(
        result.array("conversations").mapIndexed { index, value ->
            val path = "${result.at("conversations")}[$index]"
            val row = Fields(readObject(value, path), path)
            val folder = row.text("folder", Limits.MAX_PATH_LENGTH)
            if (!validClientPath(folder)) invalid(row.at("folder"), "invalid folder")
            CliConversation(
                row.runId("id"),
                row.text("agent", Limits.MAX_AGENT_ID_LENGTH),
                row.string("name"),
                folder,
                row.text("title", Limits.MAX_TITLE_LENGTH),
                row.count("updated"),
                row.boolean("active"),
            )
        },
        result.optional("home") { value, path -> readText(value, path, Limits.MAX_PATH_LENGTH) },
        result.boolean("missing"),
    )

fun listCli() = SessionCall(SessionMethods.cli, JsonObject(emptyMap()))

fun continueCli(id: String, confirmed: Boolean = false) =
    SessionCall(
        SessionMethods.continueCli,
        buildJsonObject {
            put("id", id)
            if (confirmed) put("confirmed", true)
        },
    )
