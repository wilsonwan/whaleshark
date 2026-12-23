package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.cloudProviders
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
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
            Place.USAGE -> null
        }
    }

/** Settings of the shared list that this app does not have. */
private val notHere =
    setOf(
        "sameEverywhere",
        "font",
        "interfaceSize",
        "sidebar.grouping",
        "sidebar.sort",
        "sidebar.foldAfter",
        "sidebar.needsYouFirst",
        "sidebar.width",
        "tools.width",
        "bottom.height",
        "session.summary",
        "forge.width",
        "automations.width",
        "forge.pullRequests",
        "forge.issues",
        "ask.archive",
        "ask.deleteAutomation",
        "ask.stopAgent",
        "ask.closeTerminal",
        "dictation.modelComputer",
        "dictation.cloudComputer",
        "dictation.computer",
        "dictation.sendRecordings",
        "dictation.shortcut",
        "dictation.microphone",
        "readAloud.with",
        "readAloud.service",
        "readAloud.modelComputer",
        "readAloud.cloudComputer",
        "readAloud.xaiVoice",
        "readAloud.groqModel",
        "readAloud.groqVoice",
        "readAloud.openrouterModel",
        "readAloud.openrouterVoice",
        "readAloud.elevenlabsModel",
        "readAloud.elevenlabsVoice",
        "readAloud.customModel",
        "readAloud.customVoice",
        "readAloud.from",
        "readAloud.modelVoice",
        "readAloud.deviceVoice",
        "readAloud.speed",
        "readAloud.skipCode",
        "notify.approval",
        "notify.question",
        "notify.finished",
        "notify.failed",
        "notify.automation",
        "notify.badge",
        "shown.notes",
        "gettingStarted.step",
    )

/** Settings of the shared list that this app keeps outside the classes of [stateNames]. */
private val keptElsewhere = setOf("notify.asked")

/**
 * What each state a settings class holds is called in the shared list; empty when it is not there.
 */
private val stateNames =
    mapOf(
        PhoneSettings::class.java to
            mapOf(
                "theme" to setOf("theme"),
                "fetchBeforeWorktree" to setOf("newSession.fetchFirst"),
                "fullScreenSessions" to emptySet(),
            ),
        ReadingSettings::class.java to
            mapOf(
                "messages" to setOf("messageTextSize"),
                "code" to setOf("codeTextSize"),
                "font" to setOf("codeFont"),
                "order" to setOf("sidebar.order"),
                "hidden" to setOf("sidebar.forge", "sidebar.bots", "sidebar.automations"),
            ),
        VoiceSettings::class.java to
            mapOf(
                "kind" to setOf("dictation.with"),
                "service" to setOf("dictation.service"),
                "engines" to setOf("dictation.cloud", "dictation.provider"),
                "pauseMs" to setOf("conversation.pause"),
                "firstPart" to setOf("conversation.read"),
            ),
        StartSetting::class.java to
            mapOf(
                "finished" to setOf("shown.gettingStarted"),
                "step" to emptySet(),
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

    @Test
    fun aSettingBothHaveAllowsTheSameValuesAndStartsTheSame() {
        val start = StartSetting()
        runBlocking { start.load { false } }
        val engine = voice.engine("any")
        val settings =
            mapOf(
                "theme" to
                    compared(Theme.entries.associateWith { it.name.lowercase() }, phone.theme),
                "messageTextSize" to compared(textSizes, reading.messages),
                "codeTextSize" to compared(textSizes, reading.code),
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
                "sidebar.forge" to compared(Place.FORGE !in reading.hidden),
                "sidebar.bots" to compared(Place.BOTS !in reading.hidden),
                "sidebar.automations" to compared(Place.AUTOMATIONS !in reading.hidden),
                "notify.asked" to compared(SetupFlags().asks),
                "shown.gettingStarted" to compared(checkNotNull(start.finished)),
            )
        for ((name, here) in settings) {
            assertEquals("The values of $name", sharedValues(name), here.values)
            assertEquals("The default of $name", sharedInitial(name), here.initial)
        }
        assertEquals(
            "The settings compared one by one",
            sharedSettings.keys - notHere - setOf("sidebar.order", "codeFont"),
            settings.keys,
        )
    }

    @Test
    fun thePlacesComeInTheSameOrder() {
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
    fun everySettingOfEitherSideIsAccountedFor() {
        for ((settings, names) in stateNames) {
            val states =
                settings.declaredFields
                    .map { it.name }
                    .filter { it.endsWith("\$delegate") }
                    .map { it.removeSuffix("\$delegate") }
            assertEquals("The states of ${settings.simpleName}", names.keys, states.toSet())
        }
        val here = stateNames.values.flatMap { it.values.flatten() }.toSet() + keptElsewhere
        assertEquals("In both lists", emptySet<String>(), here intersect notHere)
        assertEquals("The shared list", sharedSettings.keys, here + notHere)
    }
}
