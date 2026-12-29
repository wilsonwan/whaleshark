package io.github.wilsonwan.whaleshark.protocol

import java.util.concurrent.TimeUnit.DAYS
import kotlin.text.RegexOption.IGNORE_CASE
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers that tell which projects are the same on several computers. */
const val SHARED_PROJECTS = "shared-projects"

const val FOLDER_PINS = "folder-pins"
const val FOLDER_ORDER = "folder-order"

private const val FOLDER = "folder:"

/** The key of a project without an address, by the name of its [folder]. */
fun folderKey(folder: String) = FOLDER + folder

private val projectLists =
    setOf(
        "projectNames",
        "projectWorktrees",
        "projectsApart",
        "projectAgents",
        "projectIcons",
        "projectGitText",
        "projectTitleText",
    )
private val removalKeptMs = DAYS.toMillis(180)
private val unusedKeptMs = DAYS.toMillis(30)

/** What brings a project to a computer that does not have it. */
sealed interface BringWay {
    data class Address(val url: String) : BringWay

    data class Folder(val name: String) : BringWay
}

/** The way for the project with [sharedKey] and [address], or null when nothing can bring it. */
fun bringWay(sharedKey: String?, address: String?): BringWay? =
    when {
        address != null && addressKey(address) != null -> BringWay.Address(address)
        sharedKey?.startsWith(FOLDER) == true ->
            folderName(sharedKey.removePrefix(FOLDER))?.let(BringWay::Folder)
        else -> null
    }

private val withScheme =
    Regex("(?:https|ssh)://(?:[^/?#]*@)?(\\[[^]]+]|[^/?#:@]+)(?::\\d+)?/([^?#]*).*", IGNORE_CASE)
private val withoutScheme = Regex("(?:[^@/:]+@)?(\\[[^]]+]|[^@/:]+):(?!//|:)(.+)")
private val neverInAddress = Regex("[\\p{Cc}\\p{Cs}\\s\\\\]")
private val windowsDrive = Regex("[a-z]:.*", IGNORE_CASE)

/**
 * What a server calls the repository at [address], however it is reached. Null for an address that
 * a server would not take from another computer.
 */
fun addressKey(address: String): String? {
    if (neverInAddress.containsMatchIn(address) || windowsDrive.matches(address)) return null
    val match = withScheme.matchEntire(address) ?: withoutScheme.matchEntire(address) ?: return null
    val named = match.groupValues[1].lowercase()
    val host = if (named == "ssh.github.com") "github.com" else named
    val path = match.groupValues[2].trim('/').removeSuffix(".git")
    if (path.isEmpty()) return null
    return "$host/${if (host == "github.com") path.lowercase() else path}"
}

/** A project that is there already, or the clone that brings it. */
sealed interface Brought {
    data class There(val project: String) : Brought

    data class Cloning(val clone: String) : Brought
}

internal fun readBrought(result: Fields): Brought =
    result
        .optional("project") { value, path ->
            readText(value, path, ProtocolLimits.MAX_ENTITY_ID_LENGTH)
        }
        ?.let(Brought::There) ?: Brought.Cloning(result.runId("clone"))

fun bringProject(way: BringWay) =
    SessionCall(
        SessionMethods.bringProject,
        buildJsonObject {
            when (way) {
                is BringWay.Address -> put("address", way.url)
                is BringWay.Folder -> put("folder", way.name)
            }
        },
    )

/**
 * Keeps a project without an address apart from others with that folder name, or joins it again.
 */
fun setProjectApart(project: String, apart: Boolean) =
    SessionCall(
        SessionMethods.setProjectApart,
        buildJsonObject {
            put("project", entityId(project))
            put("apart", apart)
        },
    )

private fun projectKeyOf(setting: String): String? =
    ServerSettingName.of(setting)
        ?.takeIf { it.setting in projectLists }
        ?.part
        ?.takeIf { it.isNotEmpty() }

/** Whether every device had the time to hear that this setting of a project was removed. */
fun isOldProjectRemoval(name: String, setting: KeptSetting, now: Long): Boolean {
    val stamp = setting.stamp ?: return false
    return setting.value == JsonNull && stamp.at + removalKeptMs < now && projectKeyOf(name) != null
}

/**
 * Whether [name] is a shared setting of a project that no computer has. [keys] are those of the
 * projects of every known computer: with one missing, nobody can tell. One that changed within the
 * last 30 days stays, for a project that comes back.
 */
fun isUnusedProjectSetting(
    name: String,
    setting: KeptSetting,
    keys: Set<String>,
    now: Long,
): Boolean {
    val key = projectKeyOf(name) ?: return false
    val stamp = setting.stamp ?: return false
    return setting.value != JsonNull && key !in keys && stamp.at + unusedKeptMs < now
}
