package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.net.IDN
import java.net.URI
import kotlinx.serialization.json.*

data class AgentSetup(val install: InstallOffer?, val signIn: SignInOffer?)

/**
 * [unattended] is whether an install never asks anything. On an older server it may. [preparation]
 * is what is done before the command, for people. An older server does not say it.
 */
data class InstallOffer(
    val command: String?,
    val docs: String,
    val unattended: Boolean = false,
    val preparation: String? = null,
)

/**
 * [steps] is whether the server says what a sign-in needs next. [apiKeys] is whether a provider can
 * be used with an API key in place of an account.
 */
data class SignInOffer(
    val command: String,
    val docs: String?,
    val provider: Boolean,
    val steps: Boolean = false,
    val apiKeys: Boolean = false,
    val commonProviders: List<CommonProvider> = emptyList(),
    val canAdd: Boolean = false,
)

/** With [apiKey] it has no account to sign in to. */
data class CommonProvider(val id: String, val name: String, val apiKey: Boolean = false)

/** A provider an agent can use. [name] is its id where the server knows no better one. */
data class SetupProvider(
    val id: String,
    val name: String,
    val account: Boolean,
    val apiKey: Boolean,
)

enum class SetupAction(val wire: String) {
    INSTALL("install"),
    SIGN_IN("signIn"),
}

enum class SetupKey(val wire: String) {
    UP("up"),
    DOWN("down"),
    ENTER("enter"),
    LEFT("left"),
    RIGHT("right"),
    TAB("tab"),
    ESCAPE("escape"),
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
    val waiting: Boolean = false,
    val reason: String? = null,
    val log: String? = null,
) {
    val running
        get() = state == SetupState.RUNNING
}

data class SetupOutputEvent(
    val run: String,
    val text: String,
    val link: String?,
    val replace: Boolean,
    val hasLink: Boolean = link != null,
)

sealed interface SetupAsk {
    /** With [optional] an empty line is an answer too. */
    data class Line(val question: String, val secret: Boolean, val optional: Boolean) : SetupAsk

    data class Choice(val question: String, val options: List<String>) : SetupAsk

    /** The agent seems to wait for something that only its output shows. */
    data object Unknown : SetupAsk
}

/** Where a sign-in is. [ask] is null while there is nothing to answer. */
data class SetupStep(
    val step: Long,
    val code: String? = null,
    val ask: SetupAsk? = null,
    val problem: String? = null,
)

data class SetupStepEvent(val run: String, val step: SetupStep)

private val uuid =
    Regex(
        "(?i)(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)"
    )
private val providerName = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}")

fun validProvider(value: String) = providerName.matches(value)

fun validSetupInput(value: String) =
    value.codePointCount(0, value.length) in 1..4096 &&
        value.none { it.isISOControl() || it in "\u2028\u2029" }

fun validSetupCommand(value: String) =
    value.codePointCount(0, value.length) in 1..500 &&
        value.none { it.isISOControl() || it in "\u2028\u2029" }

private enum class AddressCheck {
    VALID,
    INVALID,
    UNSUPPORTED,
}

private fun checkAddress(value: String, limit: Int): AddressCheck {
    if (
        value.codePointCount(0, value.length) !in 1..limit ||
            !value.startsWith("https://", true) ||
            value.any { (it.isWhitespace() && it !in '\u001c'..'\u001f') || it in "\\\"'<>\ufeff" }
    )
        return AddressCheck.INVALID
    val authority = value.drop(8).takeWhile { it !in "/?#" }.substringAfterLast('@')
    if (authority.isEmpty()) return AddressCheck.INVALID
    if (value.any { it.isISOControl() }) return AddressCheck.UNSUPPORTED
    if (authority.startsWith('[')) {
        if ('%' in authority) return AddressCheck.INVALID
        return try {
            val parsed = URI("https://" + authority)
            if (parsed.host != null && parsed.port in -1..65535) AddressCheck.VALID
            else AddressCheck.INVALID
        } catch (_: java.net.URISyntaxException) {
            AddressCheck.INVALID
        }
    }
    val host = authority.substringBefore(':')
    val port = authority.substringAfter(':', "")
    if (
        host.isEmpty() ||
            host.any { it in "[]^|" } ||
            port.isNotEmpty() && (port.any { it !in '0'..'9' } || port.toIntOrNull() !in 0..65535)
    )
        return AddressCheck.INVALID
    // URI requires an RFC server name and escapes in the path that URL.canParse does not.
    if ('%' in host) return AddressCheck.UNSUPPORTED
    return try {
        val ascii = IDN.toASCII(host)
        if (
            ascii.isEmpty() ||
                ascii.any { it in "/:?#@\\[]^|<>" || it.isWhitespace() || it.isISOControl() }
        )
            return AddressCheck.INVALID
        val last = ascii.removeSuffix(".").substringAfterLast('.')
        if (
            last.all { it in '0'..'9' } ||
                last.startsWith("0x", true) && last.drop(2).all { it.digitToIntOrNull(16) != null }
        ) {
            val parts = ascii.removeSuffix(".").split('.')
            if (
                parts.size != 4 ||
                    parts.any {
                        it.length > 1 && it.startsWith('0') ||
                            it.any { c -> c !in '0'..'9' } ||
                            it.toIntOrNull() !in 0..255
                    }
            )
                return AddressCheck.UNSUPPORTED
        }
        AddressCheck.VALID
    } catch (_: IllegalArgumentException) {
        AddressCheck.UNSUPPORTED
    }
}

fun validSetupAddress(value: String, limit: Int = Limits.MAX_SETUP_LINK_LENGTH) =
    checkAddress(value, limit) == AddressCheck.VALID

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
                offer.flag("unattended"),
                if ("preparation" in offer.json) offer.text("preparation", 300) else null,
            )
        },
        f.orNull("signIn") { v, p ->
            val offer = Fields(readObject(v, p), p)
            SignInOffer(
                command(offer.required("command"), offer.at("command")),
                offer.orNull("docs", ::docs),
                offer.boolean("provider"),
                offer.flag("steps"),
                "providerMethods" in offer.json,
                if ("commonProviders" in offer.json)
                    offer.list("commonProviders", max = 16) {
                        CommonProvider(it.string("id"), it.text("name", 64), it.flag("apiKey"))
                    }
                else emptyList(),
                offer.optional("providerMethods") { _, _ ->
                    offer.fields("providerMethods").flag("canAdd")
                } == true,
            )
        },
    )
}

internal fun readSetupProviders(f: Fields): List<SetupProvider> =
    f.list("providers", max = 512) {
        val id = it.string("id")
        SetupProvider(
            id,
            if ("name" in it.json) it.text("name", 64) else id,
            it.boolean("account"),
            it.boolean("apiKey"),
        )
    }

private fun Fields.flag(key: String) = key in json && boolean(key)

internal fun Fields.runId(key: String) =
    text(key, 36).also { if (!uuid.matches(it)) invalid(at(key), "invalid run id") }

/** UTF-8 length as in TextEncoder, including three bytes per unpaired surrogate. */
fun CharSequence.setupBytes(start: Int = 0, end: Int = length): Int {
    var size = 0
    var index = start
    while (index < end) {
        val c = this[index++]
        size +=
            when {
                c.code < 128 -> 1
                c.code < 2048 -> 2
                c.isHighSurrogate() && index < end && this[index].isLowSurrogate() -> {
                    index++
                    4
                }
                else -> 3
            }
    }
    return size
}

private fun Fields.output(max: Int, name: String = "text") =
    string(name).also {
        if (it.length > max || it.setupBytes() > max) invalid(at(name), "too much output")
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
            f.flag("waiting"),
            f.optional("reason", ::readString),
            if (listed && "log" in f.json) f.output(Limits.MAX_SETUP_LOG_BYTES, "log") else null,
        )
    if (
        run.running && (run.check != null || run.ended != null || run.exitCode != null) ||
            !run.running && (run.ended == null || run.check == null) ||
            run.text != null && (!run.running || run.action != SetupAction.INSTALL) ||
            run.log != null && (run.running || run.action != SetupAction.INSTALL) ||
            run.waiting && (!run.running || run.action != SetupAction.INSTALL)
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
    val waiting =
        if ("waiting" in f.json) f.list("waiting", max = Limits.MAX_AGENTS) { readSetupRun(it) }
        else emptyList()
    return runs + waiting
}

fun readSetupChange(data: JsonObject) = readSetupRun(Fields(data, "data").fields("run"))

/** The agent whose sign-in, variables or added models changed, and so maybe its models. */
fun readModelsChange(data: JsonObject): String {
    val f = Fields(data, "data")
    val agent = f.text("agent", Limits.MAX_AGENT_ID_LENGTH)
    if (!agentId.matches(agent)) invalid(f.at("agent"), "invalid agent id")
    return agent
}

fun readSetupOutput(data: JsonObject): SetupOutputEvent {
    val f = Fields(data, "data")
    val replace = "replace" in data
    if (replace && !f.boolean("replace")) invalid(f.at("replace"), "expected true")
    return SetupOutputEvent(
        f.runId("run"),
        f.output(Limits.MAX_SETUP_OUTPUT_BYTES),
        f.optional("link") { v, p ->
            val address = readString(v, p)
            when (checkAddress(address, Limits.MAX_SETUP_LINK_LENGTH)) {
                AddressCheck.VALID -> address
                AddressCheck.INVALID -> invalid(p, "invalid setup link")
                AddressCheck.UNSUPPORTED -> null
            }
        },
        replace,
        "link" in data,
    )
}

private fun Fields.question(key: String) = text(key, Limits.MAX_SETUP_QUESTION_LENGTH)

private fun readAsk(f: Fields) =
    when (f.string("kind")) {
        "line" -> SetupAsk.Line(f.question("question"), f.boolean("secret"), f.flag("optional"))
        "choice" ->
            SetupAsk.Choice(
                f.question("question"),
                f.array("options")
                    .also {
                        if (it.size !in 2..Limits.MAX_SETUP_OPTIONS)
                            invalid(f.at("options"), "wrong number of options")
                    }
                    .map { readText(it, f.at("options"), Limits.MAX_SETUP_QUESTION_LENGTH) },
            )
        else -> SetupAsk.Unknown
    }

fun readSetupStep(data: JsonObject): SetupStepEvent {
    val f = Fields(data, "data")
    return SetupStepEvent(
        f.runId("run"),
        SetupStep(
            f.count("step"),
            f.optional("code") { v, p -> readText(v, p, 64) },
            f.optional("ask") { v, p -> readAsk(Fields(readObject(v, p), p)) },
            f.optional("problem") { v, p -> readText(v, p, Limits.MAX_SETUP_QUESTION_LENGTH) },
        ),
    )
}

fun setupProviders(agent: String) =
    SessionCall(
        SessionMethods.setupProviders,
        buildJsonObject {
            put("agent", agent)
            put("action", "list")
        },
    )

fun setupRuns() = SessionCall(SessionMethods.setupRuns, buildJsonObject {})

fun setupStart(
    agent: String,
    action: SetupAction,
    provider: String?,
    apiKey: Boolean = false,
    acpMethod: String? = null,
) =
    SessionCall(
        SessionMethods.setupStart,
        buildJsonObject {
            require(agent.length in 1..Limits.MAX_AGENT_ID_LENGTH && agentId.matches(agent))
            put("agent", agent)
            put("action", action.wire)
            if (acpMethod != null) {
                require(action == SetupAction.SIGN_IN && provider == null && !apiKey)
                put("acpMethod", acpMethod)
            }
            if (apiKey) {
                require(provider != null && action == SetupAction.SIGN_IN)
                put("apiKey", true)
            }
            if (provider != null) {
                require(action == SetupAction.SIGN_IN && validProvider(provider))
                put("provider", provider)
            }
        },
    )

/** [raw] is whether the text is typed without Enter after it. */
fun setupInput(run: String, text: String, raw: Boolean = false) =
    SessionCall(
        SessionMethods.setupInput,
        buildJsonObject {
            require(uuid.matches(run) && validSetupInput(text))
            put("run", run)
            put("text", text)
            if (raw) put("raw", true)
        },
    )

fun setupInput(run: String, key: SetupKey) =
    SessionCall(
        SessionMethods.setupInput,
        buildJsonObject {
            require(uuid.matches(run))
            put("run", run)
            put("key", key.wire)
        },
    )

/** Chooses the option at [choice], from 0, of the question in [step]. */
fun setupInput(run: String, choice: Int, step: Long) =
    SessionCall(
        SessionMethods.setupInput,
        buildJsonObject {
            require(uuid.matches(run) && choice in 0..<Limits.MAX_SETUP_OPTIONS && step >= 0)
            put("run", run)
            put("choice", choice)
            put("step", step)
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

val providerApiKinds =
    listOf("openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai")

data class ProviderConfig(
    val id: String,
    val baseUrl: String,
    val api: String,
    val models: List<String>,
) {
    val valid: Boolean
        get() =
            validProvider(id) &&
                validBaseUrl(baseUrl) &&
                api in providerApiKinds &&
                models.size in 1..100 &&
                models.distinct().size == models.size &&
                models.all { it.length in 1..98 && validModelId("$id/$it") }
}

private fun validBaseUrl(url: String): Boolean {
    if (url.length > 2048 || url.any { it.isWhitespace() || it.isISOControl() || it == '\\' })
        return false
    return try {
        val uri = URI(url)
        uri.scheme?.lowercase() in listOf("http", "https") &&
            !uri.host.isNullOrEmpty() &&
            uri.port in -1..65535 &&
            uri.rawUserInfo == null &&
            uri.rawQuery == null &&
            uri.rawFragment == null
    } catch (_: java.net.URISyntaxException) {
        false
    }
}

fun addProvider(agent: String, config: ProviderConfig) =
    SessionCall(
        SessionMethods.setupProviders,
        buildJsonObject {
            require(config.valid)
            put("agent", agent)
            put("action", "add")
            putJsonObject("provider") {
                put("id", config.id)
                put("baseUrl", config.baseUrl)
                put("api", config.api)
                putJsonArray("models") { config.models.forEach { add(it) } }
            }
        },
    )
