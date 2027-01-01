package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val ACP_DOWNLOADS = "acp-downloads"
const val CUSTOM_ACP = "custom-acp"
const val ACP_UPDATE_TARGET = "acp-update-target"

data class AcpAuthentication(val id: String, val name: String)

data class AcpProgram(val command: String, val args: List<String>, val variables: List<String>)

data class AcpRegistry(val key: String, val version: String, val overridden: Boolean)

data class AcpDownload(val bytes: Long?, val sha256: String?)

data class AcpDetails(
    val auth: List<AcpAuthentication>,
    val program: AcpProgram? = null,
    val registry: AcpRegistry? = null,
)

data class AcpEntry(
    val key: String,
    val version: String,
    val name: String,
    val description: String,
    val command: String,
    val args: List<String>,
    val defaults: Map<String, String>?,
    val missing: Boolean,
    val update: String?,
    val download: AcpDownload? = null,
    val docs: String? = null,
    val source: String? = null,
)

data class AcpResult(val id: String?, val entries: List<AcpEntry>?, val cached: Boolean?)

private val hidden = Regex("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}]")

private fun String.clean(max: Int) = length <= max && !hidden.containsMatchIn(this)

private fun field(value: JsonElement, path: String, max: Int = 4096, empty: Boolean = false) =
    readString(value, path).also {
        if (!it.clean(max) || !empty && it.isEmpty()) invalid(path, "invalid field")
    }

private fun Fields.registryKey() =
    field(required("key"), at("key"), 96).also {
        if (!Regex("[a-z0-9][a-z0-9._-]*").matches(it)) invalid(at("key"), "invalid key")
    }

private fun acpLink(value: JsonElement, path: String) =
    field(value, path, 2048).also {
        if (!it.startsWith("https://", ignoreCase = true) || !validSetupAddress(it, 2048))
            invalid(path, "invalid registry link")
    }

internal fun readAcp(value: JsonElement, path: String): AcpDetails {
    val fields = Fields(readObject(value, path), path)
    return AcpDetails(
        fields.list("auth", max = 16) {
            AcpAuthentication(
                field(it.required("id"), it.at("id"), 1024),
                field(it.required("name"), it.at("name"), 128),
            )
        },
        fields.optional("program") { v, at ->
            val program = Fields(readObject(v, at), at)
            AcpProgram(
                field(program.required("command"), program.at("command")),
                program.arguments(),
                program.array("variables").map {
                    val key = readString(it, program.at("variables"))
                    if (!validEnvName(key)) invalid(at, "invalid variable name")
                    key
                },
            )
        },
        fields.optional("registry") { v, at ->
            val row = Fields(readObject(v, at), at)
            AcpRegistry(
                row.registryKey(),
                field(row.required("version"), row.at("version"), 80),
                row.boolean("overridden"),
            )
        },
    )
}

private fun Fields.arguments(): List<String> {
    val args = array("args")
    if (args.size > 64) invalid(at("args"), "too many arguments")
    return args.map { field(it, at("args"), empty = true) }
}

private fun Fields.id(key: String) =
    optional(key) { v, p ->
        readText(v, p, ProtocolLimits.MAX_AGENT_ID_LENGTH).also {
            if (!agentId.matches(it)) invalid(p, "invalid agent id")
        }
    }

internal fun readAcpResult(f: Fields): AcpResult {
    val entries =
        if ("entries" !in f.json) null
        else
            f.list("entries", max = 512) { row ->
                fun text(key: String, limit: Int, empty: Boolean = false) =
                    field(row.required(key), row.at(key), limit, empty)
                AcpEntry(
                    row.registryKey(),
                    text("version", 80),
                    text("name", 128),
                    text("description", 512, true),
                    text("command", 4096),
                    row.arguments(),
                    row.optional("defaults") { v, p ->
                        readObject(v, p).mapValues { (key, value) ->
                            if (!validEnvName(key)) invalid(p, "invalid variable name")
                            field(value, p, empty = true)
                        }
                    },
                    row.boolean("missing"),
                    row.id("update"),
                    row.optional("download") { v, at ->
                        val file = Fields(readObject(v, at), at)
                        AcpDownload(
                            file.optional("bytes", ::readCount),
                            file.optional("sha256") { hash, path ->
                                readString(hash, path).also {
                                    if (!Regex("[a-fA-F0-9]{64}").matches(it))
                                        invalid(path, "invalid checksum")
                                }
                            },
                        )
                    },
                    row.optional("docs", ::acpLink),
                    row.optional("source", ::acpLink),
                )
            }
    return AcpResult(f.id("id"), entries, f.optional("cached", ::readBoolean))
}

private fun acp(action: String, params: JsonObjectBuilder.() -> Unit = {}) =
    SessionCall(
        SessionMethods.acp,
        buildJsonObject {
            put("action", action)
            params()
        },
    )

fun acpRegistry() = acp("registry")

private fun JsonObjectBuilder.program(command: String, args: List<String>) {
    put("command", command)
    put("args", JsonArray(args.map(::JsonPrimitive)))
}

fun downloadAcp(entry: AcpEntry, requestId: String) =
    acp("download") {
        require(entry.download != null && requestId.isNotEmpty() && requestId.clean(128))
        put("key", entry.key)
        put("version", entry.version)
        entry.update?.let { put("update", it) }
        put("requestId", requestId)
    }

fun cancelAcpDownload(requestId: String) =
    acp("cancelDownload") {
        require(requestId.isNotEmpty() && requestId.clean(128))
        put("requestId", requestId)
    }

fun setAcpProgram(id: String, command: String?, args: List<String> = emptyList()) =
    acp("setProgram") {
        require(agentId.matches(id) && id.length <= ProtocolLimits.MAX_AGENT_ID_LENGTH)
        put("id", id)
        if (command == null) {
            require(args.isEmpty())
            put("program", JsonNull)
        } else {
            require(validAcpProgram(command) && validAcpArguments(args))
            putJsonObject("program") { program(command, args) }
        }
    }

fun installAcp(entry: AcpEntry) =
    acp("install") {
        put("key", entry.key)
        entry.update?.let { put("update", it) }
        put("version", entry.version)
        program(entry.command, entry.args)
        entry.defaults?.let { values ->
            putJsonObject("defaults") { values.forEach { (k, v) -> put(k, v) } }
        }
    }

fun validAcpName(name: String) = name.isNotBlank() && name.clean(128)

fun validAcpProgram(command: String) =
    command.isNotBlank() &&
        command.clean(4096) &&
        ('/' !in command && '\\' !in command ||
            command.startsWith("/") ||
            Regex("""^[A-Za-z]:[\\/]""").containsMatchIn(command))

fun validAcpArguments(args: List<String>) = args.size <= 64 && args.all { it.clean(4096) }

fun validAcpCommand(name: String, command: String, args: List<String>) =
    validAcpName(name) && validAcpProgram(command) && validAcpArguments(args)

fun addAcp(name: String, command: String, args: List<String>, env: Map<String, String>) =
    acp("add") {
        require(validAcpCommand(name, command, args))
        require(
            env.size <= 32 &&
                env.all { (k, v) -> validEnvName(k) && k != "__proto__" && validSecretValue(v) }
        )
        put("name", name)
        program(command, args)
        putJsonObject("env") { env.forEach { (k, v) -> put(k, v) } }
    }

fun signInAcp(id: String, method: String) =
    acp("signIn") {
        put("id", id)
        put("method", method)
    }

fun removeAcp(id: String) = acp("remove") { put("id", id) }

const val ACP_OFFERS = "acp-offers"

data class AcpChoice(
    val value: String,
    val name: String,
    val description: String?,
    val group: String?,
)

data class AcpOption(
    val id: String,
    val name: String,
    val description: String?,
    val currentValue: String,
    val choices: List<AcpChoice>,
)

data class AcpMethod(
    val id: String,
    val name: String,
    val kind: String,
    val variables: List<String>,
)

data class AcpOffers(
    val options: List<AcpOption>,
    val commands: SessionCommands,
    val auth: List<AcpMethod>,
)

internal fun readAcpOffers(f: Fields): AcpOffers {
    fun Fields.label(key: String) = field(required(key), at(key))
    return AcpOffers(
        f.list("options") { option ->
            AcpOption(
                option.label("id"),
                option.label("name"),
                option.optional("description", ::readString),
                option.label("currentValue"),
                option.list("choices") {
                    AcpChoice(
                        it.label("value"),
                        it.label("name"),
                        it.optional("description", ::readString),
                        it.optional("group", ::readString),
                    )
                },
            )
        },
        readCommands(f),
        f.list("auth") { method ->
            val names =
                if ("variables" in method.json)
                    method.array("variables").map {
                        val name = readString(it, method.at("variables"))
                        if (!validEnvName(name)) invalid(method.at("variables"), "invalid variable")
                        name
                    }
                else emptyList()
            AcpMethod(method.label("id"), method.label("name"), method.label("kind"), names)
        },
    )
}

fun acpOffers(agent: String, target: FileTarget? = null, model: String? = null) =
    SessionCall(
        SessionMethods.acpOffers,
        buildJsonObject {
            put("agent", agent)
            if (target != null) fileTarget(target)
            if (model != null) put("model", model)
        },
    )

fun agentSecret(agent: String, name: String, value: String) =
    SessionCall(
        SessionMethods.agentSecret,
        buildJsonObject {
            require(validEnvName(name))
            put("agent", agent)
            put("name", name)
            put("value", value)
        },
    )

internal fun JsonObjectBuilder.putAcpOptions(choices: Map<String, String>) {
    if (choices.isEmpty()) return
    putJsonArray("acpOptions") {
        choices.forEach { (id, value) ->
            addJsonObject {
                put("id", id)
                put("value", value)
            }
        }
    }
}
