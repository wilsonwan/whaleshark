package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.MAX_SAFE_INTEGER
import java.time.LocalTime
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

private const val MAX_NAMES = 64
private const val MAX_NAME_LENGTH = 64
private const val MAX_TEXT_LENGTH = 512
private const val MAX_LEFT_OUT = 256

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

/** A text of the person's or a computer, or null until there is one. */
private fun textOrNone(name: String) =
    Setting<String?>(
        name,
        null,
        { json ->
            when {
                json is JsonNull -> Known(null)
                json is JsonPrimitive && json.isString && json.content.length <= MAX_TEXT_LENGTH ->
                    Known(json.content)
                else -> null
            }
        },
        { it?.let(::JsonPrimitive) ?: JsonNull },
    )

private fun order(
    name: String,
    names: List<String>,
    count: Int = MAX_NAMES,
    length: Int = MAX_NAME_LENGTH,
    accepts: (String) -> Boolean = { true },
) =
    Setting(
        name,
        names,
        { json ->
            (json as? JsonArray)
                ?.takeIf { it.size <= count }
                ?.map { (it as? JsonPrimitive)?.takeIf { text -> text.isString }?.content }
                ?.takeIf { all -> all.all { it != null && it.length <= length && accepts(it) } }
                ?.let { Known((it.filterNotNull() + names).distinct()) }
        },
        { order -> JsonArray(order.map(::JsonPrimitive)) },
    )

private val dictationServices = listOf("openai", "xai", "groq", "openrouter", "custom")

/** The settings that say what model and voice to use of a cloud service that reads aloud. */
class ServiceVoice internal constructor(service: String, hasModels: Boolean = true) {
    val model = if (hasModels) textOrNone("readAloud.${service}Model") else null
    val voice = textOrNone("readAloud.${service}Voice")
}

/** The settings of the shared list that this app has a control for. */
object Settings {
    val rawMarkdown = yesNo("files.markdown", false)
    val rawHtml = yesNo("files.html", false)
    val rawCsv = yesNo("files.csv", false)
    val rawTsv = yesNo("files.tsv", false)
    val rawSvg = yesNo("files.svg", false)
    val showSkillsInSlash = yesNo("composer.showSkillsInSlash", true)
    val openAtLastMessage = yesNo("sessions.openAtLastMessage", false)
    val returnKey = word("composer.returnKey", "send", "send", "newline")
    val dictationEnabled = yesNo("dictation.enabled", true)

    val issueFilters = keptFilters("forge.issueFilters", ForgeTab.ISSUES)
    val pullRequestFilters = keptFilters("forge.pullRequestFilters", ForgeTab.PULLS)

    private fun colour(scheme: String) =
        Setting(
            "theme.$scheme",
            "Original",
            { json ->
                (json as? JsonPrimitive)
                    ?.takeIf { it.isString && it.content.length in 1..MAX_TEXT_LENGTH }
                    ?.let { Known(it.content) }
            },
            ::JsonPrimitive,
        )

    val lightTheme = colour("light")
    val darkTheme = colour("dark")
    val theme = word("theme", "system", "system", "light", "dark")

    /** The colours of added and removed lines and of their counts. */
    val changesColours = word("changes.colours", "red-green", "red-green", "blue-orange")

    /** Whether the files in Changes start open or folded. */
    val changesStart = word("changes.start", "auto", "auto", "open", "folded")
    val askArchive = yesNo("ask.archive", true)
    val waitForEnd = yesNo("sessions.waitForEnd", false)

    /** What the snooze menus offer, besides a time of one's own. */
    val snoozeTimes =
        snoozeTimes(
            "sessions.snoozeTimes",
            SnoozeTime.After(60),
            SnoozeTime.After(180),
            SnoozeTime.At(SnoozeDay.TODAY, LocalTime.of(18, 0)),
            SnoozeTime.At(SnoozeDay.TOMORROW, LocalTime.of(9, 0)),
            SnoozeTime.At(SnoozeDay.MONDAY, LocalTime.of(9, 0)),
        )
    val fetchFirst = yesNo("newSession.fetchFirst", true)

    /** Reads as every name that is stored, also one unknown here, and then the names missing. */
    val sidebarOrder = order("sidebar.order", listOf("forge", "bots", "automations"))
    val folderOrderMode = word("sidebar.folderOrderMode", "automatic", "automatic", "manual")
    val sessionPinOrder =
        order("sidebar.sessionPinOrder", emptyList(), 1024, 512) { key ->
            val parts = key.split('/', limit = 3)
            val time = parts.getOrNull(1)?.toLongOrNull()
            parts.size == 3 &&
                Hub.isComputer(parts[0]) &&
                time != null &&
                time in 0..MAX_SAFE_INTEGER &&
                time.toString() == parts[1] &&
                parts[2].isNotEmpty()
        }
    val folderOrder = order("sidebar.folderOrder", emptyList(), 1024, 512)
    val pinnedFolders = order("sidebar.pinnedFolders", emptyList(), 1024, 512)

    private fun fits(setting: Setting<List<String>>, keys: List<String>): Boolean {
        val value = setting.write(keys)
        return setting.read(value) != null && value.toString().toByteArray().size <= 32 * 1024
    }

    fun canPin(pins: List<String>) = fits(pinnedFolders, pins)

    fun canOrderSessions(keys: List<String>) = fits(sessionPinOrder, keys)

    fun canOrder(keys: List<String>) = fits(folderOrder, keys)

    val sidebarForge = yesNo("sidebar.forge", true)
    val sidebarBots = yesNo("sidebar.bots", true)
    val sidebarAutomations = yesNo("sidebar.automations", true)
    val dictationWith = wordOrNone("dictation.with", listOf("model", "cloud"))

    val dictationModelComputer = textOrNone("dictation.modelComputer")
    val dictationCloudComputer = textOrNone("dictation.cloudComputer")
    val dictationComputer = textOrNone("dictation.computer")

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

    /** Whether devices reach the computers through the hub. */
    val hubReach = yesNo("hub.reach", false)

    /** The servers of the computers that the person left out of [hubReach]. */
    val hubReachOut =
        Setting(
            "hub.reachOut",
            emptyList<String>(),
            { json ->
                (json as? JsonArray)
                    ?.takeIf { it.size <= MAX_LEFT_OUT }
                    ?.map { (it as? JsonPrimitive)?.takeIf { id -> id.isString }?.content }
                    ?.takeIf { ids -> ids.all { it != null && Hub.isComputer(it) } }
                    ?.let { Known(it.filterNotNull()) }
            },
            { ids -> JsonArray(ids.map(::JsonPrimitive)) },
        )

    val readAloudWith = wordOrNone("readAloud.with", listOf("model", "cloud", "device"))

    /** The model and voice of each cloud service that reads aloud, by the name of the service. */
    val readAloudVoices =
        mapOf(
            "xai" to ServiceVoice("xai", hasModels = false),
            "groq" to ServiceVoice("groq"),
            "openrouter" to ServiceVoice("openrouter"),
            "elevenlabs" to ServiceVoice("elevenlabs"),
            "custom" to ServiceVoice("custom"),
        )

    /** The cloud service, or null for the first one with a key. */
    val readAloudService = wordOrNone("readAloud.service", readAloudVoices.keys.toList())

    /** The id of a server, or null for the computer of the session. */
    val readAloudModelComputer = textOrNone("readAloud.modelComputer")
    val readAloudCloudComputer = textOrNone("readAloud.cloudComputer")

    /** What says it until [readAloudWith] is chosen: a computer, or `device`. */
    val readAloudFrom = textOrNone("readAloud.from")

    /** Null for the first voice of the model. */
    val readAloudModelVoice = textOrNone("readAloud.modelVoice")
    val readAloudSpeed =
        Setting(
            "readAloud.speed",
            1.0,
            { json ->
                (json as? JsonPrimitive)
                    ?.takeUnless { it.isString }
                    ?.content
                    ?.toDoubleOrNull()
                    ?.takeIf { it in 0.5..2.0 }
                    ?.let(::Known)
            },
            ::JsonPrimitive,
        )
    val readAloudSkipCode = yesNo("readAloud.skipCode", true)

    /** As an earlier version of the desktop app kept them, each for one computer. */
    val dictationCloud = yesNo("dictation.cloud", false)
    val dictationProvider = wordOrNone("dictation.provider", dictationServices)

    internal val all =
        (listOf(
                theme,
                lightTheme,
                darkTheme,
                changesColours,
                changesStart,
                askArchive,
                waitForEnd,
                returnKey,
                snoozeTimes,
                issueFilters,
                pullRequestFilters,
                fetchFirst,
                sidebarOrder,
                pinnedFolders,
                folderOrderMode,
                folderOrder,
                sessionPinOrder,
                sidebarForge,
                sidebarBots,
                sidebarAutomations,
                dictationWith,
                dictationModelComputer,
                dictationCloudComputer,
                dictationComputer,
                dictationService,
                conversationPause,
                conversationRead,
                dictationCloud,
                dictationProvider,
                readAloudWith,
                readAloudService,
                readAloudModelComputer,
                readAloudCloudComputer,
                readAloudFrom,
                readAloudModelVoice,
                readAloudSpeed,
                readAloudSkipCode,
            ) + readAloudVoices.values.flatMap { listOfNotNull(it.model, it.voice) })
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
            "panels.duration",
            "reader.mode",
            "reader.foldReports",
            "reader.expandReasoning",
            "reader.fileLinks",
            "reader.gitLinks",
            "sidebar.width",
            "tools.width",
            "changes.wrap",
            "changes.ignoreWhitespace",
            Settings.rawMarkdown.name,
            Settings.rawHtml.name,
            Settings.rawCsv.name,
            Settings.rawTsv.name,
            Settings.rawSvg.name,
            Settings.showSkillsInSlash.name,
            "session.summaryLayout",
            Settings.openAtLastMessage.name,
            "bottom.height",
            "forge.width",
            "automations.width",
            "keyboard.shortcuts",
            "browser.searchEngine",
            "browser.searchUrl",
            Settings.dictationEnabled.name,
            "dictation.shortcut",
            "dictation.microphone",
            "readAloud.deviceVoice",
            "proofs.aloud",
            "window.quitKey",
            "notify.on",
            "notify.approval",
            "notify.question",
            "notify.finished",
            "notify.failed",
            "notify.automation",
            "notify.asked",
            "notify.badge",
            "computers.hidden",
            "subagents.hidden",
            "shown.gettingStarted",
            "shown.notes",
            "gettingStarted.step",
        )

    /** They have a value for each computer, whose id stands behind a slash. */
    val perComputer = setOf(Settings.dictationCloud.name, Settings.dictationProvider.name)

    /** Their value is a computer. */
    val computer =
        setOf(
            Settings.dictationModelComputer.name,
            Settings.dictationCloudComputer.name,
            Settings.dictationComputer.name,
            Settings.readAloudModelComputer.name,
            Settings.readAloudCloudComputer.name,
            Settings.readAloudFrom.name,
            "hub.computer",
        )

    /** The others that follow the person. */
    val everywhere =
        Settings.all.keys - perComputer - computer +
            setOf(
                "font",
                "codeFont",
                "sidebar.projectOrder",
                "sidebar.grouping",
                "sidebar.sort",
                "sidebar.foldAfter",
                "sidebar.needsYouFirst",
                "session.summary",
                "forge.pullRequests",
                "forge.issues",
                "usage.figures",
                "ask.deleteAutomation",
                "ask.stopAgent",
                "ask.closeTerminal",
                "dictation.sendRecordings",
                Settings.hubReach.name,
                Settings.hubReachOut.name,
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
