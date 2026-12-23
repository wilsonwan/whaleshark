package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.Hub
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

private const val MAX_NAMES = 64
private const val MAX_NAME_LENGTH = 64

/** A setting that this app has and shares with the person's other devices. */
class Setting<T>
internal constructor(
    val name: String,
    val initial: T,
    /** Null for a value this version does not know. The value stays kept as it is. */
    internal val read: (JsonElement) -> Known<T>?,
    internal val write: (T) -> JsonElement,
)

internal class Known<T>(val value: T)

private fun yesNo(name: String, initial: Boolean) =
    Setting(
        name,
        initial,
        { json ->
            when (json) {
                JsonPrimitive(true) -> Known(true)
                JsonPrimitive(false) -> Known(false)
                else -> null
            }
        },
        ::JsonPrimitive,
    )

private fun word(name: String, initial: String, vararg words: String) =
    Setting(
        name,
        initial,
        { json -> words.find { JsonPrimitive(it) == json }?.let(::Known) },
        ::JsonPrimitive,
    )

private fun wordOrNone(name: String, words: List<String>) =
    Setting<String?>(
        name,
        null,
        { json ->
            if (json is JsonNull) Known(null)
            else words.find { JsonPrimitive(it) == json }?.let { Known(it) }
        },
        { it?.let(::JsonPrimitive) ?: JsonNull },
    )

private fun order(name: String, names: List<String>) =
    Setting(
        name,
        names,
        { json ->
            (json as? JsonArray)
                ?.takeIf { it.size <= MAX_NAMES }
                ?.map { (it as? JsonPrimitive)?.takeIf { text -> text.isString }?.content }
                ?.takeIf { all -> all.all { it != null && it.length <= MAX_NAME_LENGTH } }
                ?.let { Known((it.filterNotNull() + names).distinct()) }
        },
        { order -> JsonArray(order.map(::JsonPrimitive)) },
    )

private val dictationServices = listOf("openai", "xai", "groq", "openrouter", "custom")

/** The settings of the shared list that this app has a control for. */
object Settings {
    val theme = word("theme", "system", "system", "light", "dark")
    val fetchFirst = yesNo("newSession.fetchFirst", true)

    /** Reads as every name that is stored, also one unknown here, and then the names missing. */
    val sidebarOrder = order("sidebar.order", listOf("forge", "bots", "automations"))
    val sidebarForge = yesNo("sidebar.forge", true)
    val sidebarBots = yesNo("sidebar.bots", true)
    val sidebarAutomations = yesNo("sidebar.automations", true)
    val dictationWith = wordOrNone("dictation.with", listOf("model", "cloud"))

    /** The cloud service, or null for the first one with a key. */
    val dictationService = wordOrNone("dictation.service", dictationServices)
    val conversationPause =
        Setting(
            "conversation.pause",
            900,
            { json ->
                listOf(600, 900, 1200, 1800).find { JsonPrimitive(it) == json }?.let(::Known)
            },
            ::JsonPrimitive,
        )
    val conversationRead = word("conversation.read", "full", "full", "first")

    /** The server that collects the notices of the others, or null for none. */
    val hub =
        Setting<String?>(
            "hub.computer",
            null,
            { json ->
                if (json is JsonNull) Known(null)
                else
                    (json as? JsonPrimitive)
                        ?.takeIf { it.isString && Hub.isComputer(it.content) }
                        ?.let { Known(it.content) }
            },
            { it?.let(::JsonPrimitive) ?: JsonNull },
        )

    /** As an earlier version of the desktop app kept them, each for one computer. */
    val dictationCloud = yesNo("dictation.cloud", false)
    val dictationProvider = wordOrNone("dictation.provider", dictationServices)

    internal val all =
        listOf(
                theme,
                fetchFirst,
                sidebarOrder,
                sidebarForge,
                sidebarBots,
                sidebarAutomations,
                dictationWith,
                dictationService,
                conversationPause,
                conversationRead,
                dictationCloud,
                dictationProvider,
            )
            .associateBy { it.name }
}

/** What this version knows of every setting in the shared list, also of those it has no use for. */
object SettingNames {
    /** They stay on the device that has them. */
    val device =
        setOf(
            "sameEverywhere",
            "interfaceSize",
            "messageTextSize",
            "codeTextSize",
            "sidebar.width",
            "tools.width",
            "bottom.height",
            "forge.width",
            "automations.width",
            "dictation.shortcut",
            "dictation.microphone",
            "readAloud.deviceVoice",
            "notify.on",
            "notify.approval",
            "notify.question",
            "notify.finished",
            "notify.failed",
            "notify.automation",
            "notify.asked",
            "notify.badge",
            "computers.hidden",
            "shown.gettingStarted",
            "shown.notes",
            "gettingStarted.step",
        )

    /** They have a value for each computer, whose id stands behind a slash. */
    val perComputer = setOf(Settings.dictationCloud.name, Settings.dictationProvider.name)

    /** Their value is a computer. */
    val computer =
        setOf(
            "dictation.modelComputer",
            "dictation.cloudComputer",
            "dictation.computer",
            "readAloud.modelComputer",
            "readAloud.cloudComputer",
            "readAloud.from",
            "hub.computer",
        )

    /** The others that follow the person. */
    val everywhere =
        Settings.all.keys - perComputer +
            setOf(
                "font",
                "codeFont",
                "sidebar.grouping",
                "sidebar.sort",
                "sidebar.foldAfter",
                "sidebar.needsYouFirst",
                "session.summary",
                "forge.pullRequests",
                "forge.issues",
                "usage.figures",
                "ask.archive",
                "ask.deleteAutomation",
                "ask.stopAgent",
                "ask.closeTerminal",
                "dictation.sendRecordings",
                "readAloud.with",
                "readAloud.service",
                "readAloud.xaiVoice",
                "readAloud.groqModel",
                "readAloud.groqVoice",
                "readAloud.openrouterModel",
                "readAloud.openrouterVoice",
                "readAloud.elevenlabsModel",
                "readAloud.elevenlabsVoice",
                "readAloud.customModel",
                "readAloud.customVoice",
                "readAloud.modelVoice",
                "readAloud.speed",
                "readAloud.skipCode",
            )
}

/** The id a desktop app gives a connection, which means nothing on another device. */
private val connectionId = Regex("local|[0-9a-f]{12}")

/** Whether a value is one for all devices. One of a setting unknown to this version is. */
internal fun isForEveryDevice(name: String, value: JsonElement): Boolean {
    val setting = name.substringBefore('/')
    val computer = name.substringAfter('/', "").takeIf { '/' in name }
    return when (setting) {
        in SettingNames.device -> false
        in SettingNames.perComputer -> computer != null && !connectionId.matches(computer)
        in SettingNames.computer ->
            computer == null && !(value is JsonPrimitive && connectionId.matches(value.content))
        in SettingNames.everywhere -> computer == null
        else -> true
    }
}
