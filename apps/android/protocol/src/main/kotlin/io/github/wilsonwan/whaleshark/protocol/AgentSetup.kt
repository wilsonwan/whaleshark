package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.net.IDN
import java.net.URI
import kotlinx.serialization.json.*

data class AgentSetup(val install: InstallOffer?, val signIn: SignInOffer?)

data class InstallOffer(val command: String?, val docs: String)

data class SignInOffer(val command: String, val docs: String?, val provider: Boolean)

enum class SetupAction(val wire: String) {
    INSTALL("install"),
    SIGN_IN("signIn"),
}

enum class SetupState {
    RUNNING,
    SUCCEEDED,
    FAILED,
    STOPPED,
    TIMED_OUT,
    UNKNOWN,
}

data class SetupRun(
    val id: String,
    val agent: String,
    val action: SetupAction,
    val state: SetupState,
    val started: Long,
    val ended: Long?,
    val exitCode: Long?,
    val check: AgentState?,
    val text: String? = null,
) {
    val running
        get() = state == SetupState.RUNNING
}

data class SetupOutputEvent(
    val run: String,
    val text: String,
    val link: String?,
    val replace: Boolean,
)

private val uuid =
    Regex(
        "(?i)(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)"
    )
private val providerName = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}")

fun validProvider(value: String) = providerName.matches(value)

fun validSetupInput(value: String) =
    value.codePointCount(0, value.length) in 1..4096 &&
        value.none { it in "\r\n\u0085\u2028\u2029" }

fun validSetupCommand(value: String) =
    value.codePointCount(0, value.length) in 1..500 &&
        value.none { it.isISOControl() || it in "\u2028\u2029" }

fun validSetupAddress(value: String, limit: Int = Limits.MAX_SETUP_LINK_LENGTH): Boolean {
    if (
        value.codePointCount(0, value.length) !in 1..limit ||
            !value.startsWith("https://", true) ||
            value.any { it.isWhitespace() || it.isISOControl() || it in "\\\"'<>\ufeff" }
    )
        return false
    return try {
        val uri = URI(value)
        val authority = uri.rawAuthority ?: return false
        val host = authority.substringAfterLast('@').substringBefore(':')
        val parsed =
            if (uri.host != null) uri
            else URI("https://" + authority.replaceFirst(host, IDN.toASCII(host)))
        parsed.host != null && parsed.port in -1..65535
    } catch (_: IllegalArgumentException) {
        false
    } catch (_: java.net.URISyntaxException) {
        false
    }
}

private fun command(v: JsonElement, path: String) =
    readString(v, path).also {
        if (!validSetupCommand(it)) invalid(path, "invalid setup command")
    }

private fun docs(v: JsonElement, path: String) =
    readString(v, path).also {
        if (!validSetupAddress(it, 300)) invalid(path, "invalid documentation address")
    }

internal fun readAgentSetup(value: JsonElement, path: String): AgentSetup {
    val f = Fields(readObject(value, path), path)
    return AgentSetup(
        f.orNull("install") { v, p ->
            val offer = Fields(readObject(v, p), p)
            InstallOffer(
                offer.orNull("command", ::command),
                docs(offer.required("docs"), offer.at("docs")),
            )
        },
        f.orNull("signIn") { v, p ->
            val offer = Fields(readObject(v, p), p)
            SignInOffer(
                command(offer.required("command"), offer.at("command")),
                offer.orNull("docs", ::docs),
                offer.boolean("provider"),
            )
        },
    )
}

private fun Fields.runId(key: String) =
    text(key, 36).also { if (!uuid.matches(it)) invalid(at(key), "invalid run id") }

private fun Fields.output(max: Int) =
    string("text").also {
        if (it.length > max || it.encodeToByteArray().size > max)
            invalid(at("text"), "too much output")
    }

internal fun readSetupRun(f: Fields, listed: Boolean = false): SetupRun {
    val agent = f.text("agent", Limits.MAX_AGENT_ID_LENGTH)
    if (!agentId.matches(agent)) invalid(f.at("agent"), "invalid agent id")
    val action = f.string("action")
    val state = f.string("state")
    val run =
        SetupRun(
            f.runId("id"),
            agent,
            SetupAction.entries.find { it.wire == action }
                ?: invalid(f.at("action"), "invalid action"),
            SetupState.entries.find { it.name.lowercase().replace('_', '-') == state }
                ?: SetupState.UNKNOWN,
            f.count("started"),
            f.orNull("ended", ::readCount),
            f.orNull("exitCode", ::readInteger),
            f.orNull("check") { v, p ->
                val check = readString(v, p)
                AgentState.entries.find { it.wire == check } ?: AgentState.UNKNOWN
            },
            if (listed && "text" in f.json) f.output(Limits.MAX_SETUP_TEXT_BYTES) else null,
        )
    if (
        run.running && (run.check != null || run.ended != null || run.exitCode != null) ||
            !run.running && (run.ended == null || run.check == null) ||
            run.text != null && (!run.running || run.action != SetupAction.INSTALL)
    )
        invalid(f.path, "inconsistent setup")
    return run
}

internal fun readSetupRuns(f: Fields): List<SetupRun> {
    val runs =
        f.list("runs", max = Limits.MAX_ACTIVE_SETUPS + Limits.MAX_ENDED_SETUPS) {
            readSetupRun(it, true)
        }
    val active = runs.filter { it.running }
    if (
        active.size > Limits.MAX_ACTIVE_SETUPS ||
            runs.size - active.size > Limits.MAX_ENDED_SETUPS ||
            active.count { it.action == SetupAction.INSTALL } > 1
    )
        invalid(f.at("runs"), "too many setups")
    return runs
}

fun readSetupChange(data: JsonObject) = readSetupRun(Fields(data, "data").fields("run"))

fun readSetupOutput(data: JsonObject): SetupOutputEvent {
    val f = Fields(data, "data")
    val replace = "replace" in data
    if (replace && !f.boolean("replace")) invalid(f.at("replace"), "expected true")
    return SetupOutputEvent(
        f.runId("run"),
        f.output(Limits.MAX_SETUP_OUTPUT_BYTES),
        f.optional("link") { v, p ->
            readString(v, p).also { if (!validSetupAddress(it)) invalid(p, "invalid setup link") }
        },
        replace,
    )
}

fun setupRuns() = SessionCall(SessionMethods.setupRuns, buildJsonObject {})

fun setupStart(agent: String, action: SetupAction, provider: String?) =
    SessionCall(
        SessionMethods.setupStart,
        buildJsonObject {
            require(agent.length in 1..Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            put("agent", agent)
            put("action", action.wire)
            if (provider != null) {
                require(action == SetupAction.SIGN_IN && validProvider(provider))
                put("provider", provider)
            }
        },
    )

fun setupInput(run: String, text: String) =
    SessionCall(
        SessionMethods.setupInput,
        buildJsonObject {
            require(uuid.matches(run) && validSetupInput(text))
            put("run", run)
            put("text", text)
        },
    )

fun setupStop(run: String) =
    SessionCall(
        SessionMethods.setupStop,
        buildJsonObject {
            require(uuid.matches(run))
            put("run", run)
        },
    )
