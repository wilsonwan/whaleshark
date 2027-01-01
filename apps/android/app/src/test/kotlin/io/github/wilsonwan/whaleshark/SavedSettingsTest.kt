package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import io.github.wilsonwan.whaleshark.saved.SettingNames
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.saved.SnoozeDay
import io.github.wilsonwan.whaleshark.saved.SnoozeTime
import io.github.wilsonwan.whaleshark.theme.ChangeColours
import java.time.LocalTime
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private val sharedSettings: JsonObject by lazy {
    val source =
        checkNotNull(PhoneSettings::class.java.getResourceAsStream("/protocol-examples.json"))
            .bufferedReader()
            .use { it.readText() }
    Json.parseToJsonElement(source).jsonObject.getValue("savedSettings").jsonObject
}

private fun shared(name: String) =
    checkNotNull(sharedSettings[name]) { "The shared list has no $name" }.jsonObject

private fun sharedValues(name: String): Set<JsonElement> =
    when (val kind = shared(name).getValue("kind")) {
        JsonPrimitive("one-of") -> shared(name).getValue("values").jsonArray.toSet()
        JsonPrimitive("size") -> words(name).keys.map(::JsonPrimitive).toSet()
        JsonPrimitive("yes-no") -> setOf(JsonPrimitive(false), JsonPrimitive(true))
        else -> error("$name is of the kind $kind, which has no list of values")
    }

private fun words(name: String) = shared(name).getValue("words").jsonObject

/** The default as this phone names it: a size of the shared list has a word for it. */
private fun sharedInitial(name: String): JsonElement? {
    val initial = shared(name)["initial"]
    if (shared(name)["kind"] != JsonPrimitive("size")) return initial
    return words(name).entries.single { it.value == initial }.key.let(::JsonPrimitive)
}

/** A setting this phone and the shared list both have, in the words of the shared list. */
private class Compared(val values: Set<JsonElement>, val initial: JsonElement)

private fun <Choice> compared(choices: Map<Choice, String?>, initial: Choice) =
    Compared(choices.values.map(::JsonPrimitive).toSet(), JsonPrimitive(choices[initial]))

private fun compared(initial: Boolean) =
    Compared(setOf(JsonPrimitive(false), JsonPrimitive(true)), JsonPrimitive(initial))

private val textSizes =
    TextSize.entries.associateWith {
        when (it) {
            TextSize.SMALLER -> "small"
            TextSize.NORMAL -> "default"
            TextSize.LARGER -> "large"
            TextSize.LARGEST -> "larger"
        }
    }

private val sharedPlaces =
    Place.entries.associateWith {
        when (it) {
            Place.FORGE -> "forge"
            Place.BOTS -> "bots"
            Place.AUTOMATIONS -> "automations"
            Place.SESSIONS,
            Place.MISSIONS,
            Place.USAGE -> null
        }
    }

/** Settings of the shared list that this app keeps outside the classes of [stateNames]. */
private val keptElsewhere = setOf("notify.asked") + FileView.entries.map { it.raw.name }

/**
 * Settings whose value is a number or a text, and what reads aloud, which has a test of its own.
 */
private val freeOfValues =
    (SettingNames.everywhere + SettingNames.computer)
        .filter { it.startsWith("readAloud.") }
        .toSet() - setOf("readAloud.service", "readAloud.skipCode") +
        "readAloud.deviceVoice" +
        setOf("forge.issueFilters", "forge.pullRequestFilters", "theme.light", "theme.dark") +
        "sessions.snoozeTimes" +
        setOf("dictation.modelComputer", "dictation.cloudComputer", "dictation.computer")

/** Settings of the shared list that this app has too. */
private val here
    get() = stateNames.values.flatMap { it.values.flatten() }.toSet() + keptElsewhere

/**
 * What each state a settings class holds is called in the shared list; empty when it is not there.
 */
private val stateNames =
    mapOf(
        PhoneSettings::class.java to
            mapOf(
                "issueFilters" to setOf("forge.issueFilters"),
                "pullRequestFilters" to setOf("forge.pullRequestFilters"),
                "theme" to setOf("theme"),
                "sharedColours" to setOf("theme.light", "theme.dark", "changes.colours"),
                "lightWallpaper" to emptySet(),
                "darkWallpaper" to emptySet(),
                "changesStart" to setOf("changes.start"),
                "askArchive" to setOf("ask.archive"),
                "waitForEnd" to setOf("sessions.waitForEnd"),
                "returnKey" to setOf("composer.returnKey"),
                "openAtLastMessage" to setOf("sessions.openAtLastMessage"),
                "showSkillsInSlash" to setOf("composer.showSkillsInSlash"),
                "dictateOnPhone" to emptySet(),
                "dictationEnabled" to setOf("dictation.enabled"),
                "snoozeTimes" to setOf("sessions.snoozeTimes"),
                "fetchBeforeWorktree" to setOf("newSession.fetchFirst"),
                "fullScreenSessions" to emptySet(),
                "projectSteps" to emptySet(),
            ),
        ReadingSettings::class.java to
            mapOf(
                "mode" to setOf("reader.mode"),
                "foldReports" to setOf("reader.foldReports"),
                "messages" to setOf("messageTextSize"),
                "code" to setOf("codeTextSize"),
                "font" to emptySet(),
                "pinnedFolders" to setOf("sidebar.pinnedFolders"),
                "folderOrderMode" to setOf("sidebar.folderOrderMode"),
                "folderOrder" to setOf("sidebar.folderOrder"),
                "sessionPinOrder" to setOf("sidebar.sessionPinOrder"),
                "order" to setOf("sidebar.order"),
                "hidden" to setOf("sidebar.forge", "sidebar.bots", "sidebar.automations"),
            ),
        VoiceSettings::class.java to
            mapOf(
                "kind" to setOf("dictation.with"),
                "service" to setOf("dictation.service"),
                "engines" to setOf("dictation.cloud", "dictation.provider"),
                "modelComputer" to setOf("dictation.modelComputer"),
                "cloudComputer" to setOf("dictation.cloudComputer"),
                "earlierComputer" to setOf("dictation.computer"),
                "pauseMs" to setOf("conversation.pause"),
                "firstPart" to setOf("conversation.read"),
            ),
        ReadAloudSettings::class.java to
            mapOf(
                "choice" to
                    SettingNames.everywhere
                        .plus(SettingNames.computer)
                        .filter { it.startsWith("readAloud.") }
                        .toSet(),
                "phoneVoice" to setOf("readAloud.deviceVoice"),
            ),
        ProofSound::class.java to mapOf("on" to setOf("proofs.aloud")),
        StartSetting::class.java to
            mapOf(
                "finished" to setOf("shown.gettingStarted"),
                "connects" to emptySet(),
                "showing" to emptySet(),
                "backToSessions" to emptySet(),
            ),
    )

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class SavedSettingsTest {
    private val phone = PhoneSettings()
    private val reading = ReadingSettings()
    private val voice = VoiceSettings()
    private val aloud = ReadAloudSettings().choice

    @Test
    fun aSettingBothHaveAllowsTheSameValuesAndStartsTheSame() {
        val start = StartSetting()
        runBlocking { start.load { false } }
        val engine = voice.engine("any")
        val settings =
            mapOf(
                "theme" to
                    compared(Theme.entries.associateWith { it.name.lowercase() }, phone.theme),
                "reader.mode" to
                    compared(ReaderMode.entries.associateWith { it.label }, reading.mode),
                "reader.foldReports" to compared(reading.foldReports),
                "messageTextSize" to compared(textSizes, reading.messages),
                "codeTextSize" to compared(textSizes, reading.code),
                "changes.colours" to
                    compared(
                        ChangeColours.entries.associateWith { it.word },
                        phone.colours.changes,
                    ),
                "changes.start" to
                    compared(
                        changeStarts.associate { (start) -> start to start },
                        phone.changesStart,
                    ),
                "ask.archive" to compared(phone.askArchive),
                "sessions.waitForEnd" to compared(phone.waitForEnd),
                "composer.returnKey" to
                    compared(returnKeys.associate { it.id to it.id }, phone.returnKey),
                "sessions.openAtLastMessage" to compared(phone.openAtLastMessage),
                "composer.showSkillsInSlash" to compared(phone.showSkillsInSlash),
                "dictation.enabled" to compared(phone.dictationEnabled),
                "newSession.fetchFirst" to compared(phone.fetchBeforeWorktree),
                "conversation.pause" to
                    Compared(
                        CONVERSATION_PAUSES.map(::JsonPrimitive).toSet(),
                        JsonPrimitive(voice.pauseMs),
                    ),
                "conversation.read" to
                    compared(mapOf(false to "full", true to "first"), voice.firstPart),
                "dictation.with" to
                    compared(
                        DictateWith.entries.associateWith { it.word } + (null to null),
                        voice.kind,
                    ),
                "dictation.service" to
                    compared(cloudProviders.associateWith { it } + (null to null), voice.service),
                "dictation.cloud" to compared(engine != LOCAL_ENGINE),
                "dictation.provider" to
                    compared(
                        cloudProviders.associateWith { it } + (LOCAL_ENGINE to null),
                        engine,
                    ),
                "readAloud.service" to
                    compared(
                        readAloudNames.keys.associateWith { it } + (null to null),
                        aloud.service,
                    ),
                "readAloud.skipCode" to compared(aloud.skipCode),
                "proofs.aloud" to compared(ProofSound().on),
                "sidebar.folderOrderMode" to
                    compared(
                        listOf("automatic", "manual").associateWith { it },
                        reading.folderOrderMode,
                    ),
                "sidebar.forge" to compared(Place.FORGE !in reading.hidden),
                "sidebar.bots" to compared(Place.BOTS !in reading.hidden),
                "sidebar.automations" to compared(Place.AUTOMATIONS !in reading.hidden),
                "notify.asked" to compared(SetupFlags().asks),
                "shown.gettingStarted" to compared(checkNotNull(start.finished)),
            ) + FileView.entries.associate { it.raw.name to compared(it.raw.initial) }
        for ((name, here) in settings) {
            assertEquals("The values of $name", sharedValues(name), here.values)
            assertEquals("The default of $name", sharedInitial(name), here.initial)
        }
        assertEquals(
            "The settings compared one by one",
            here -
                setOf(
                    "sidebar.order",
                    "sidebar.pinnedFolders",
                    "sidebar.folderOrder",
                    "sidebar.sessionPinOrder",
                ) -
                freeOfValues,
            settings.keys,
        )
    }

    @Test
    fun theSnoozeChoicesStartAsOnTheDesktop() {
        val initial =
            shared("sessions.snoozeTimes").getValue("initial").jsonArray.map {
                val entry = it.jsonObject
                fun text(key: String) = entry.getValue(key).jsonPrimitive.content
                if ("after" in entry) SnoozeTime.After(text("after").toInt())
                else
                    SnoozeTime.At(
                        SnoozeDay.entries.single { day ->
                            day.name.lowercase().startsWith(text("day"))
                        },
                        LocalTime.parse(text("at")),
                    )
            }
        assertEquals(initial, phone.snoozeTimes)
    }

    @Test
    fun whatReadsAloudStartsAsOnTheDesktop() {
        for (name in freeOfValues.filter { it.startsWith("readAloud.") }) {
            val initial =
                when (name) {
                    "readAloud.speed" -> JsonPrimitive(aloud.speed)
                    "readAloud.from" -> continue
                    else -> JsonNull
                }
            val shared = checkNotNull(sharedInitial(name))
            if (initial is JsonNull) assertEquals(name, initial, shared)
            else assertEquals(name, initial.double, shared.jsonPrimitive.double, 0.0)
        }
        assertEquals(ReadWith.MODEL, aloud.with)
        assertNull(aloud.modelComputer ?: aloud.cloudComputer)
        assertEquals(
            ReadWith.entries.map { JsonPrimitive(it.word) }.toSet() + JsonNull,
            sharedValues("readAloud.with"),
        )
    }

    @Test
    fun openingAndReturnSurviveRestartAndReturnTracksSharedChanges() = runTest {
        val app = RuntimeEnvironment.getApplication()
        val storage = NewestFirst()
        val first = PhoneSettings(backgroundScope, app, storage)
        assertEquals(false, first.openAtLastMessage)
        assertEquals("send", first.returnKey)
        first.openAtLastMessage(true)
        first.returnKey("newline")
        storage.runAll()
        val shared = sharedSettings(null, app)
        val again = PhoneSettings(null, app, shared = shared)
        again.load()
        assertEquals(true, again.openAtLastMessage)
        assertEquals("newline", again.returnKey)
        shared[Settings.returnKey] = "send"
        assertEquals("send", again.returnKey)
        again.returnKey("newline")
        assertEquals("newline", shared[Settings.returnKey])
        assertEquals(true, shared[Settings.openAtLastMessage])
    }

    @Test
    fun thePlacesComeInTheSameOrder() {
        assertEquals(
            shared("sidebar.sessionPinOrder")["names"]?.jsonArray?.toList(),
            reading.sessionPinOrder.map(::JsonPrimitive),
        )
        assertEquals(
            shared("sidebar.pinnedFolders")["names"]?.jsonArray?.toList(),
            reading.pinnedFolders.map(::JsonPrimitive),
        )
        assertEquals(
            shared("sidebar.folderOrder")["names"]?.jsonArray?.toList(),
            reading.folderOrder.map(::JsonPrimitive),
        )
        val order = reading.order.mapNotNull(sharedPlaces::get).map(::JsonPrimitive)
        assertEquals(shared("sidebar.order")["names"]?.jsonArray?.toList(), order)
    }

    /** Neither list holds the other's fonts: a phone has its own, and a desktop app brings some. */
    @Test
    fun theCodeFontsDifferAsTheyAreKnownTo() {
        assertEquals(listOf("MONOSPACE", "TYPEWRITER"), CodeFont.entries.map { it.name })
        assertEquals(
            setOf("match", "geist-mono", "jetbrains-mono", "system").map(::JsonPrimitive).toSet(),
            sharedValues("codeFont"),
        )
    }

    @Test
    fun everyStateOfThisAppIsAccountedFor() {
        for ((settings, names) in stateNames) {
            val states =
                settings.declaredFields
                    .map { it.name }
                    .filter { it.endsWith("\$delegate") }
                    .map { it.removeSuffix("\$delegate") }
            assertEquals("The states of ${settings.simpleName}", names.keys, states.toSet())
        }
    }

    @Test
    fun browserSearchStaysOnTheDesktop() {
        for (name in listOf("browser.searchEngine", "browser.searchUrl")) {
            assertEquals(true, name in SettingNames.device)
            assertEquals(JsonPrimitive("device"), shared(name)["belongs"])
        }
        assertEquals(JsonPrimitive("duckduckgo"), sharedInitial("browser.searchEngine"))
        assertEquals(JsonPrimitive(""), sharedInitial("browser.searchUrl"))
        assertEquals(JsonPrimitive(512), shared("browser.searchUrl")["max"])
        assertEquals(
            listOf("duckduckgo", "google", "bing", "brave", "kagi", "ecosia", "custom")
                .map(::JsonPrimitive)
                .toSet(),
            sharedValues("browser.searchEngine"),
        )
    }

    @Test
    fun theSharedListSaysOfEverySettingWhomItFollowsAsThisAppDoes() {
        fun names(test: (JsonObject) -> Boolean) =
            sharedSettings.filterValues { test(it.jsonObject) }.keys
        val everywhere = names { it["belongs"] == JsonPrimitive("everywhere") }
        val perComputer = names { it["perComputer"] == JsonPrimitive(true) }
        val computer = names { it["kind"] == JsonPrimitive("computer") } intersect everywhere
        assertEquals(sharedSettings.keys - everywhere, SettingNames.device)
        assertEquals(perComputer, SettingNames.perComputer)
        assertEquals(computer, SettingNames.computer)
        assertEquals(everywhere - perComputer - computer, SettingNames.everywhere)
    }
}
