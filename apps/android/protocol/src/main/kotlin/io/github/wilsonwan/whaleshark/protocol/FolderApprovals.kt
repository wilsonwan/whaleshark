package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val FOLDER_APPROVALS = "folder-approvals"

data class FolderChoice(val choice: ApprovalChoice, val project: String, val path: String)

internal fun readFolderChoice(f: Fields): FolderChoice {
    if (f.string("id") != "allow-folder" || !f.boolean("allows") || f.string("reach") != "always")
        invalid(f.path, "expected a folder approval")
    return FolderChoice(
        ApprovalChoice(
            "allow-folder",
            f.text("label", Limits.MAX_CHOICE_LABEL_LENGTH),
            true,
            ChoiceReach.ALWAYS,
            f.text("words", Limits.MAX_CHOICE_LABEL_LENGTH),
        ),
        f.text("project", Limits.MAX_ENTITY_ID_LENGTH),
        f.text("path", Limits.MAX_PATH_LENGTH),
    )
}

sealed interface FolderRule {
    data class Command(val command: String, val ordinaryArguments: Boolean) : FolderRule

    data class Tool(val server: String, val tool: String, val input: String) : FolderRule
}

data class FolderApproval(
    val id: String,
    val project: String,
    val path: String,
    val agent: String,
    val createdAt: Long,
    val rule: FolderRule,
)

private fun readFolderRule(f: Fields): FolderRule =
    when (f.string("kind")) {
        "command" ->
            FolderRule.Command(
                f.text("command", Limits.MAX_CHOICE_LABEL_LENGTH),
                f.boolean("ordinaryArguments"),
            )
        "tool" ->
            FolderRule.Tool(
                f.text("server", Limits.MAX_CHOICE_LABEL_LENGTH),
                f.text("tool", Limits.MAX_CHOICE_LABEL_LENGTH),
                f.text("input", 65_536),
            )
        else -> invalid(f.at("kind"), "unknown folder rule")
    }

internal val listApprovals =
    SessionMethod("folderApprovals.list") { result ->
        result.list("approvals") {
            FolderApproval(
                it.text("id", Limits.MAX_ENTITY_ID_LENGTH),
                it.text("project", Limits.MAX_ENTITY_ID_LENGTH),
                it.text("path", Limits.MAX_PATH_LENGTH),
                it.matching("agent", agentId, Limits.MAX_AGENT_ID_LENGTH),
                it.count("createdAt"),
                readFolderRule(it.fields("rule")),
            )
        }
    }

internal val revokeApprovals = SessionMethod("folderApprovals.revoke") { Unit }

fun listFolderApprovals(project: String? = null) =
    SessionCall(
        listApprovals,
        buildJsonObject { project?.let { put("project", entityId(it)) } },
    )

fun revokeFolderApprovals(ids: List<String>) =
    SessionCall(
        revokeApprovals,
        buildJsonObject { put("ids", JsonArray(ids.map { JsonPrimitive(entityId(it)) })) },
    )
