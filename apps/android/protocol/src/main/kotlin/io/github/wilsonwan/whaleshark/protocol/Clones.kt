package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val CLONE_DETAILS = "clone-details"
const val CLONES_CHANGED = "clones.changed"

sealed interface CloneState {
    /** [percent] is from 0 to 100, of the [phase]. [received] counts bytes. */
    data class Running(val phase: ClonePhase, val percent: Int?, val received: Long?) : CloneState

    data class Done(val project: String) : CloneState

    data class Failed(val code: String, val message: String) : CloneState

    data object Cancelled : CloneState
}

enum class ClonePhase(val wire: String) {
    CONNECTING("connecting"),
    COUNTING("counting"),
    COMPRESSING("compressing"),
    RECEIVING("receiving"),
    RESOLVING("resolving"),
    CHECKING_OUT("checking-out"),
}

data class Clone(
    val id: String,
    val url: String,
    val parent: String,
    val name: String,
    val state: CloneState,
    val bytesPerSecond: Long? = null,
    val gitDetails: String? = null,
)

private const val MAX_CLONES = 10
private const val MAX_URL = 2048
private const val MAX_MESSAGE = 500

private fun readClone(f: Fields): Clone {
    val state =
        when (f.one("state", "running", "done", "cancelled", "failed")) {
            "running" -> {
                val phase = f.one("phase", *ClonePhase.entries.map { it.wire }.toTypedArray())
                val percent = f.orNull("percent", ::readCount)
                if (percent != null && percent > 100) invalid(f.at("percent"), "expected a percent")
                CloneState.Running(
                    ClonePhase.entries.first { it.wire == phase },
                    percent?.toInt(),
                    f.orNull("received", ::readCount),
                )
            }
            "done" -> CloneState.Done(f.text("project", ProtocolLimits.MAX_ENTITY_ID_LENGTH))
            "cancelled" -> CloneState.Cancelled
            else -> CloneState.Failed(f.string("code"), f.text("message", MAX_MESSAGE))
        }
    return Clone(
        f.runId("id"),
        f.text("url", MAX_URL),
        f.text("parent", ProtocolLimits.MAX_PATH_LENGTH),
        f.text("name", ProtocolLimits.MAX_PATH_LENGTH),
        state,
        f.nullable("bytesPerSecond", ::readCount),
        f.nullable("gitDetails") { value, path -> readText(value, path, 16384) },
    )
}

/** Those that run first, then the last ones that ended. */
internal fun readClones(result: Fields): List<Clone> =
    result.list("clones", max = MAX_CLONES, read = ::readClone)

fun readClonesEvent(data: JsonObject) = readClones(Fields(data, "data"))

/** What a clone was asked for with. A server without [GITHUB_REPOSITORIES] needs all of it. */
data class CloneRequest(val url: String, val parent: String? = null, val name: String? = null)

fun cloneRepository(request: CloneRequest) =
    SessionCall(
        SessionMethods.cloneProject,
        buildJsonObject {
            put("url", request.url)
            request.parent?.let {
                require(validClientPath(it))
                put("parent", it)
            }
            request.name?.let { put("name", requireNotNull(folderName(it))) }
        },
    )

fun subscribeClones() = SessionCall(SessionMethods.clones, JsonObject(emptyMap()))

fun cancelClone(id: String) =
    SessionCall(SessionMethods.cancelClone, buildJsonObject { put("clone", id) })
