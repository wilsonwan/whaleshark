package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_KEPT_FILES
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIBRARY
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIMITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@Config(qualifiers = "w400dp-h900dp")
class ProjectSettingsTest : ProjectChatFixture() {
    private val chat = listOf(ask(1, "Build the shop"), say(2, "I begin."))
    private val all =
        listOf(
            MISSION_EDITS,
            MISSION_KEPT_FILES,
            MISSION_LIMITS,
            MISSION_LOOKS,
            MISSION_NOTICES,
            MISSION_PAUSE,
        )

    private fun FakeMachine.project(
        title: String = "New shop",
        goal: String = "People can order in the new shop.",
        rules: String = "- Ask before a release.",
        folders: List<String> = listOf("p"),
        files: Map<String, String> =
            mapOf("index.md" to "The shop sells kites.", "the-pay.md" to "Cards only."),
        missing: Map<String, String> = emptyMap(),
        standIn: List<String> = emptyList(),
        archivedAt: Long? = null,
        notify: String = "coordinator-and-needs-you",
        icon: String = "",
        color: String? = null,
    ) =
        missions.add(
            "shop",
            title,
            session = "chat",
            goal = goal,
            rules = rules,
            folders = folders,
            files = files,
            missing = missing,
            standIn = standIn,
            archivedAt = archivedAt,
            notify = notify,
            icon = icon,
            color = color,
            continues = false,
        )

    private suspend fun TestScope.settings(
        with: List<String> = all,
        folders: List<JsonObject> = emptyList(),
        make: FakeMachine.() -> JsonObject = { project() },
    ): FakeMachine {
        val fake =
            open(chat, threads = emptyList()) {
                missions(make())
                features = features + with
                for (folder in folders) change(folder)
            }
        openChat()
        go("title-press")
        return fake
    }

    private fun TestScope.press(row: String) {
        tag("settings-list").performScrollToNode(hasTestTag(row))
        settle()
        tag(row).performClick()
        settle()
    }

    private fun row(name: String): SemanticsNodeInteraction {
        tag("settings-list").performScrollToNode(hasTestTag(name))
        return tag(name)
    }

    private fun TestScope.type(text: String) {
        tag("text-field").performTextReplacement(text)
        settle()
    }

    private fun TestScope.back() {
        dialogBack()
        settle()
    }

    private fun FakeMachine.sent() = params("missions.update").map { JsonObject(it - "id") }

    private fun changed(key: String, before: JsonElement, next: JsonElement) = buildJsonObject {
        put(key, next)
        putJsonObject("ifUnchanged") { put(key, before) }
    }

    private suspend fun TestScope.change(fake: FakeMachine, entity: JsonObject) {
        fake.change(entity)
        settle()
    }

    @Test
    fun theNameInTheHeaderIsAButtonWithAChevronThatIsNeverCut() = runTest {
        val long = "A shop for everybody who flies kites by the sea and in the hills"
        open(chat, threads = emptyList()) { missions(project(title = long)) }
        openChat()
        val press = tag("title-press").assertHeightIsAtLeast(48.dp)
        val label = press.fetchSemanticsNode().config[SemanticsActions.OnClick].label
        assertEquals("open the settings of the project", label)
        val chevron = compose.onNodeWithTag("title-chevron", useUnmergedTree = true)
        val shown = chevron.getUnclippedBoundsInRoot()
        assertEquals(18f, (shown.right - shown.left).value, 0.5f)
        assertTrue(shown.right <= press.getUnclippedBoundsInRoot().right)
        go("title-press")
        tag("settings-list").assertExists()
        go("settings-close")
        gone("settings-list")
        tag("conversation").assertExists()
    }

    @Test
    fun theMenusOpenThemOverWhatIsThere() = runTest {
        open(chat, threads = emptyList()) { missions(project()) }
        openChat()
        fun menu(page: String) {
            compose
                .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag(page)))
                .performClick()
        }
        tag("message").performTextInput("Half")
        menu("conversation")
        go("project-settings", "settings-close")
        tag("message").assertTextContains("Half")
        go("project-overview")
        menu("overview")
        go("project-settings", "settings-close")
        tag("overview").assertExists()
        repeat(2) {
            systemBack()
            settle()
        }
        tag("project-${id("shop")}").performTouchInput { longClick() }
        settle()
        go("menu-1 selected", "project-settings")
        tag("settings-list").assertExists()
        go("settings-close")
        tag("project-${id("shop")}").assertIsSelected()
    }

    @Test
    fun theMenuOfTheChatOpensNotificationsDirectly() = runTest {
        val fake =
            open(chat, threads = emptyList()) {
                missions(project())
                features = features + all
            }
        openChat()
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("conversation")))
            .performClick()
        go("project-notices", "notices-all")
        assertEquals(
            changed("notify", JsonPrimitive("coordinator-and-needs-you"), JsonPrimitive("all")),
            fake.sent().single(),
        )
        gone("settings-list")
        tag("conversation").assertExists()
    }

    private suspend fun TestScope.sections(with: List<String>): Pair<SettingsPlace, String> {
        open(chat, threads = emptyList()) {
            missions(project())
            features = features + with
        }
        val place = SettingsPlace()
        val machine = checkNotNull(shell.machines.value).single()
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    MissionSettingsSheet(place, listOf(machine.source()))
                }
            }
        }
        return place to machine.entry.id
    }

    @Test
    fun eachSectionOpensAtItsHeading() = runTest {
        val (place, connection) = sections(all)
        val headings =
            mapOf(
                SettingsSection.GENERAL to "General",
                SettingsSection.RULES to "Rules",
                SettingsSection.FOLDERS to "Works in",
                SettingsSection.MODELS to "Models",
                SettingsSection.MEMORY to "Memory",
                SettingsSection.NOTIFICATIONS to "Notifications",
                SettingsSection.PAUSE to "Pause and archive",
            )
        for ((section, heading) in headings) {
            compose.runOnIdle { place.openSettings(connection, id("shop"), section) }
            settle()
            compose
                .onNode(isFocused() and hasAnyDescendant(hasText(heading) and isHeading()))
                .assertIsDisplayed()
            compose.runOnIdle { place.close() }
            settle()
        }
    }

    @Test
    fun sectionsThatTheServerDoesNotKnowOpenAtTheTop() = runTest {
        val (place, connection) = sections(all - MISSION_NOTICES - MISSION_PAUSE)
        for (section in listOf(SettingsSection.NOTIFICATIONS, SettingsSection.PAUSE, null)) {
            compose.runOnIdle { place.openSettings(connection, id("shop"), section) }
            settle()
            tag("settings-name").assertIsDisplayed()
            row("settings-archive")
            gone("settings-notices")
            gone("settings-pause")
            compose.runOnIdle { place.close() }
            settle()
        }
    }

    @Test
    fun restoredEditAndAddFolderPagesWaitForTheProjectAndOpenOnlyOnce() = runTest {
        open(chat, threads = emptyList()) { missions(project()) }
        val computer = checkNotNull(shell.machines.value).single()
        val machine = mutableStateOf<Machine?>(null)
        val place = SettingsPlace()
        val route = mutableStateOf<String?>("change-project")
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme {
                    val current = machine.value
                    ReopenSettings(place, current, computer.entry.id, "chat", route.value) {
                        route.value = it
                    }
                    if (current != null) MissionSettingsSheet(place, listOf(current.source()))
                }
            }
        }
        settle()
        assertEquals(OVERVIEW, route.value)
        gone("settings-list")
        compose.runOnIdle { machine.value = computer }
        settle()
        tag("settings-name").assertTextContains("New shop")
        go("settings-close")
        gone("settings-list")
        compose.runOnIdle { route.value = "add-to-project" }
        settle()
        assertNull(route.value)
        tag("project-add-folder").assertExists()
        go("project-add-folder", "project-folder-not-now", "settings-close")
        gone("settings-list")
    }

    @Test
    fun eachChoiceIsOneCallAndShowsAtOnce() = runTest {
        val fake = settings()
        press("settings-endless")
        row("settings-endless").assertIsOn()
        press("settings-continue")
        row("settings-continue").assertIsOn()
        press("settings-notices")
        go("notices-nothing")
        press("settings-pin")
        row("settings-pin").assertIsOn()
        assertEquals(
            listOf(
                changed("endless", JsonPrimitive(false), JsonPrimitive(true)),
                changed("continueAfterLimit", JsonPrimitive(false), JsonPrimitive(true)),
                changed(
                    "notify",
                    JsonPrimitive("coordinator-and-needs-you"),
                    JsonPrimitive("nothing"),
                ),
            ),
            fake.sent(),
        )
        assertEquals(1, fake.params("sessions.pin").size)
        go("settings-close", "title-press")
        row("settings-endless").assertIsOn()
        row("settings-continue").assertIsOn()
    }

    @Test
    fun changingColourAndResettingBothPartsOfTheIconAreOneChoiceEach() = runTest {
        val fake = settings { project(icon = "🪁", color = "green") }
        go("settings-look")
        tag("look-green").assertIsSelected()
        go("look-red")
        assertEquals(
            changed("color", JsonPrimitive("green"), JsonPrimitive("red")),
            fake.sent().single(),
        )
        go("look-reset")
        assertEquals(2, fake.sent().size)
        assertEquals(
            buildJsonObject {
                put("icon", "")
                put("color", "")
                putJsonObject("ifUnchanged") {
                    put("icon", "🪁")
                    put("color", "red")
                }
            },
            fake.sent().last(),
        )
        tag("look-reset").assertIsNotEnabled()
    }

    @Test
    fun theIconStillWorksWithoutColourAndAnOldServerCannotRemoveMemory() = runTest {
        val fake =
            settings(with = all - MISSION_LOOKS - MISSION_KEPT_FILES) { project(icon = "🪁") }
        go("settings-look")
        gone("look-red")
        go("look-reset")
        assertEquals(changed("icon", JsonPrimitive("🪁"), JsonPrimitive("")), fake.sent().single())
        dismissSheet("Icon")
        settle()
        press("settings-file-the-pay.md")
        gone("file-menu")
        type("New words")
        go("save-text")
        assertEquals(JsonPrimitive("New words"), fake.params("missions.writeFile").single()["text"])
    }

    @Test
    fun aRefusedChoiceGoesBackAndSaysWhyBelowItself() = runTest {
        val fake = settings()
        fake.failNext("missions.update", "internal", "The disk is full.")
        press("settings-endless")
        row("settings-endless").assertIsOff()
        tag("setting-problem").assert(hasAnyDescendant(hasText("The disk is full.")))
        press("settings-endless")
        gone("setting-problem")
        row("settings-endless").assertIsOn()
    }

    @Test
    fun refusingPinTheLimitAndTheLevelLeavesEachReasonWithItsRow() = runTest {
        val fake = settings()
        fake.failNext("sessions.pin", "internal", "Could not pin this chat.")
        press("settings-pin")
        row("settings-pin").assertIsOff()
        compose.onNodeWithText("Could not pin this chat.").assertExists()
        fake.failNext("missions.update", "internal", "The limit could not be saved.")
        press("settings-continue")
        row("settings-continue").assertIsOff()
        fake.failNext("missions.update", "internal", "The level could not be saved.")
        press("settings-notices")
        go("notices-nothing")
        row("settings-notices").assertTextContains("Coordinator and what needs you")
        compose.onNodeWithText("The level could not be saved.").assertExists()
        compose.onNodeWithText("The limit could not be saved.").assertExists()
        row("settings-pin")
        compose.onNodeWithText("Could not pin this chat.").assertExists()
        assertEquals(2, fake.sent().size)
        assertEquals(1, fake.params("sessions.pin").size)
    }

    @Test
    fun aRefusedColourAndNumberShowTheirSavedValuesAndTheirReasons() = runTest {
        val fake = settings { project(color = "green") }
        fake.failNext("missions.update", "internal", "The colour could not be saved.")
        go("settings-look", "look-red")
        tag("look-green").assertIsSelected()
        dismissSheet(ICON_AND_COLOR)
        settle()
        compose.onNodeWithText("The colour could not be saved.").assertExists()
        fake.failNext("missions.update", "internal", "Too many sessions.")
        press("settings-sessions-more")
        testScheduler.advanceTimeBy(600)
        settle()
        compose.onNodeWithText("Too many sessions.").assertExists()
        press("settings-sessions-more")
        testScheduler.advanceTimeBy(600)
        settle()
        assertEquals(
            listOf(5, 5),
            fake.sent().mapNotNull { it["maxSessions"]?.jsonPrimitive?.int },
        )
        compose.onNodeWithText("Too many sessions.").assertDoesNotExist()
    }

    @Test
    fun aChoiceThatWasChangedElsewhereShowsThePresentValue() = runTest {
        val fake = settings()
        fake.failNext("missions.update", "conflict", "It changed.")
        press("settings-endless")
        tag("setting-problem")
            .assert(hasAnyDescendant(hasText("Changed elsewhere. This is the present value.")))
        row("settings-endless").assertIsOff()
        change(fake, fake.project(rules = "New ones"))
        row("settings-rules").assert(hasText("New ones", substring = true))
    }

    @Test
    fun quickChangesArriveInTheirOrder() = runTest {
        val fake = settings()
        val gate = fake.hold("missions.update")
        press("settings-endless")
        press("settings-endless")
        press("settings-continue")
        assertEquals(1, fake.sent().size)
        gate.complete(Unit)
        settle()
        assertEquals(
            listOf("endless" to true, "endless" to false, "continueAfterLimit" to true),
            fake.sent().map { call ->
                val key = (call.keys - "ifUnchanged").single()
                key to call.getValue(key).jsonPrimitive.boolean
            },
        )
        row("settings-endless").assertIsOff()
    }

    @Test
    fun theNumberOfSessionsIsSentOnceThePersonStopped() = runTest {
        val fake = settings()
        repeat(3) { press("settings-sessions-more") }
        assertTrue(fake.sent().isEmpty())
        testScheduler.advanceTimeBy(600)
        settle()
        assertEquals(JsonPrimitive(7), fake.sent().single()["maxSessions"])
        press("settings-sessions-fewer")
        go("settings-close")
        assertEquals(JsonPrimitive(6), fake.sent().last()["maxSessions"])
    }

    @Test
    fun theNameIsSavedWithDoneAndByClosingButNotEmptyOrTooLong() = runTest {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        compose.activityRule.scenario.recreate()
        val fake = settings()
        fun name(text: String) = tag("settings-name").performTextReplacement(text)
        name("Kites")
        assertTrue(fake.sent().isEmpty())
        tag("settings-name").performImeAction()
        settle()
        assertEquals(JsonPrimitive("Kites"), fake.sent().single()["title"])
        name(" ")
        tag("settings-name").performImeAction()
        settle()
        tag("settings-name").assertTextContains("Kites")
        name("Reefs")
        go("settings-close")
        assertEquals(JsonPrimitive("Reefs"), fake.sent().last()["title"])
        assertEquals(2, fake.sent().size)
        go("title-press")
        name("x".repeat(MissionLimits.TITLE + 1))
        settle()
        compose.onNodeWithText("The name is too long.").assertExists()
        go("settings-close")
        tag("question-stay").assertIsFocused()
        go("question-go")
        gone("settings-list")
        assertEquals(2, fake.sent().size)
    }

    @Test
    fun aNameChangedElsewhereIsOverwrittenOnlyWithAPress() = runTest {
        val fake = settings()
        tag("settings-name").performTextReplacement("Mine")
        change(fake, fake.project(title = "Theirs"))
        tag("settings-name").assertTextContains("Mine")
        tag("name-elsewhere").assertTextContains("Theirs", substring = true)
        go("settings-close", "question-stay")
        assertTrue(fake.sent().isEmpty())
        go("name-mine")
        assertEquals(
            changed("title", JsonPrimitive("Theirs"), JsonPrimitive("Mine")),
            fake.sent().single(),
        )
        gone("name-elsewhere")
        go("settings-close")
        gone("settings-list")
    }

    @Test
    fun aTextIsSavedByLeavingItInAnyWay() = runTest {
        val fake = settings()
        val ways =
            listOf<Pair<String, TestScope.() -> Unit>>(
                "back" to { back() },
                "arrow" to { go("settings-back") },
                "drag" to
                    {
                        compose.onNode(openSheet).performTouchInput {
                            swipeDown(16.dp.toPx(), 200.dp.toPx())
                        }
                        settle()
                    },
                "outside" to
                    {
                        compose.onNode(isDialog()).performTouchInput {
                            click(Offset(centerX, 4.dp.toPx()))
                        }
                        settle()
                    },
                "cross" to { go("settings-close") },
            )
        for ((index, way) in ways.withIndex()) {
            if (!shows("settings-list")) go("title-press")
            press("settings-rules")
            type("Rule $index")
            way.second(this)
            assertEquals(way.first, JsonPrimitive("Rule $index"), fake.sent().last()["rules"])
            assertEquals(way.first, index + 1, fake.sent().size)
            gone("text-page")
        }
        gone("settings-list")
    }

    @Test
    fun typingInTheMiddleOfTheRulesKeepsTheCursorAndSavesTheEdit() = runTest {
        val fake = settings { project(rules = "Run tests.") }
        press("settings-rules")
        val field = tag("text-field")
        field.performClick().performTextInputSelection(TextRange(4))
        field.performTextInput("the ")
        settle()
        field.performTextInput("unit ")
        field.assertTextContains("Run the unit tests.")
        go("settings-back")
        assertEquals(
            changed("rules", JsonPrimitive("Run tests."), JsonPrimitive("Run the unit tests.")),
            fake.sent().single(),
        )
    }

    @Test
    fun typingDuringASaveStartsFromWhatWasSent() = runTest {
        val fake = settings()
        press("settings-rules")
        val gate = fake.hold("missions.update")
        type("First")
        go("save-text")
        type("First and second")
        gate.complete(Unit)
        settle()
        tag("text-field").assertTextContains("First and second")
        gone("changed-elsewhere")
        back()
        assertEquals(
            changed("rules", JsonPrimitive("First"), JsonPrimitive("First and second")),
            fake.sent().last(),
        )
    }

    @Test
    fun whatCannotBeSavedAsksAndKeepsEverything() = runTest {
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        compose.activityRule.scenario.recreate()
        val fake = settings()
        press("settings-rules")
        val long = "a".repeat(MissionLimits.RULES + 200)
        type(long)
        tag("text-count").assertTextEquals("200 too many")
        tag("save-text").assertIsNotEnabled()
        dismissSheet()
        settle()
        tag("question-stay").assertIsFocused()
        go("question-stay")
        tag("text-field").assertTextContains(long)
        type("Short")
        fake.failNext("missions.update", "internal", "The disk is full.")
        back()
        compose.onNodeWithText("The disk is full.", substring = true).assertExists()
        go("question-stay")
        fake.disconnect(MachineState.Idle)
        settle()
        back()
        tag("question-go").assertExists()
        go("question-go")
        gone("text-page")
        row("settings-rules").assert(hasText("Ask before a release.", substring = true))
    }

    @Test
    fun theCounterStandsFromFourFifthsOn() = runTest {
        settings()
        press("settings-goal")
        gone("text-count")
        val most = MissionLimits.GOAL
        type("a".repeat(most * 8 / 10 - 1))
        gone("text-count")
        type("a".repeat(most * 8 / 10))
        val words = "%,d of %,d".format(java.util.Locale.US, most * 8 / 10, most)
        tag("text-count").assertTextEquals(words)
    }

    @Test
    fun aTextThatWasChangedElsewhereIsOverwrittenOnlyWithAPress() = runTest {
        val fake = settings()
        press("settings-rules")
        type("Mine")
        change(fake, fake.project(rules = "Theirs"))
        tag("text-field").assertTextContains("Mine")
        tag("changed-elsewhere").assertExists()
        back()
        go("question-stay")
        assertTrue(fake.sent().isEmpty())
        go("show-other")
        compose.onNodeWithText("Theirs").assertExists()
        dismissSheet("The other text")
        settle()
        go("save-mine")
        assertEquals(
            changed("rules", JsonPrimitive("Theirs"), JsonPrimitive("Mine")),
            fake.sent().single(),
        )
        gone("changed-elsewhere")
    }

    @Test
    fun aTextThatNobodyWritesInFollowsAChangeElsewhere() = runTest {
        val fake = settings()
        press("settings-rules")
        change(fake, fake.project(rules = "Theirs"))
        tag("text-field").assertTextContains("Theirs")
        type("Theirs and mine")
        go("discard-text")
        tag("text-field").assertTextContains("Theirs")
        go("undo-discard")
        tag("text-field").assertTextContains("Theirs and mine")
    }

    @Test
    fun halfTypedTextSurvivesTurningThePhoneAndTheEndOfTheApp() = runTest {
        val fake = settings()
        press("settings-rules")
        type("Half a rule")
        RuntimeEnvironment.setQualifiers("w900dp-h400dp")
        compose.activityRule.scenario.recreate()
        settle()
        tag("text-field").assertTextContains("Half a rule")
        val gate = fake.hold("missions.get")
        endApp()
        settle()
        tag("settings-draft").assertTextContains("Half a rule")
        gate.complete(Unit)
        settle()
        tag("text-field").assertTextContains("Half a rule")
        assertTrue(fake.sent().isEmpty())
    }

    @Test
    fun aGoalIsGivenOnceAndCannotBeTakenAway() = runTest {
        val fake = settings { project(goal = "Work it out", standIn = listOf("goal")) }
        row("settings-goal").assert(hasText("No goal yet", substring = true))
        press("settings-goal")
        back()
        assertTrue(fake.sent().isEmpty())
        press("settings-goal")
        type("Sell a kite")
        go("save-text")
        assertEquals(JsonPrimitive("Sell a kite"), fake.sent().single()["goal"])
        change(fake, fake.project(goal = "Sell a kite"))
        type("")
        tag("save-text").assertIsNotEnabled()
        compose.onNodeWithText("cannot be taken away", substring = true).assertExists()
        go("discard-text", "goal-to-rules")
        tag("text-field").assertTextContains("- Ask before a release.")
    }

    @Test
    fun theFirstGoalCannotReplaceOneGivenElsewhereWhileTheSaveWaits() = runTest {
        val fake = settings { project(goal = "Work it out", standIn = listOf("goal")) }
        val gate = fake.hold("sessions.pin")
        press("settings-pin")
        press("settings-goal")
        type("Sell a kite")
        go("save-text")
        change(fake, fake.project(goal = "Run the market"))
        gate.complete(Unit)
        settle()
        assertTrue(fake.sent().isEmpty())
        tag("text-field").assertTextContains("Sell a kite")
        tag("changed-elsewhere").assertExists()
        go("save-mine")
        assertEquals(
            changed("goal", JsonPrimitive("Run the market"), JsonPrimitive("Sell a kite")),
            fake.sent().single(),
        )
    }

    @Test
    fun editingTheNameKeepsTheHiddenFolderTheUnassignedGoalAndAnUnavailableAgent() = runTest {
        val old = buildJsonObject {
            put("agent", "retired")
            put("model", "old")
            put("thinkingLevel", JsonNull)
        }
        val fake = settings {
            missions.add(
                "shop",
                "Kites",
                session = "chat",
                goal = "Kites",
                folders = listOf("p"),
                worker = old,
                standIn = listOf("goal", "folder"),
            )
        }
        tag("settings-name").performTextReplacement("New kites")
        go("settings-close")
        assertEquals(
            changed("title", JsonPrimitive("Kites"), JsonPrimitive("New kites")),
            fake.sent().single(),
        )
        go("title-press")
        row("settings-goal").assertTextContains("No goal yet")
        row("settings-folders")
        gone("settings-folder-p")
        assertTrue(fake.params("sessions.setModel").isEmpty())
    }

    @Test
    fun aRemovedFileComesBackWithUndo() = runTest {
        val fake = settings()
        press("settings-file-index.md")
        gone("file-menu")
        back()
        press("settings-file-the-pay.md")
        go("file-menu", "file-remove")
        assertEquals(JsonNull, fake.params("missions.writeFile").single()["text"])
        press("file-undo-the-pay.md")
        val again = fake.params("missions.writeFile").last()
        assertEquals(JsonPrimitive("Cards only."), again["text"])
        assertEquals(JsonNull, again["ifUpdatedAt"])
        press("settings-file-the-pay.md")
        tag("text-field").assertTextContains("Cards only.")
    }

    @Test
    fun removingAFileChecksTheVersionWhenItsPageOpenedEvenAfterTurning() = runTest {
        val fake = settings()
        press("settings-file-the-pay.md")
        tag("text-field").assertTextContains("Cards only.")
        change(fake, fake.project(files = mapOf("the-pay.md" to "Cash only.")))
        tag("text-field").assertTextContains("Cash only.")
        compose.activityRule.scenario.recreate()
        settle()
        go("file-menu", "file-remove")
        assertTrue(fake.params("missions.writeFile").isEmpty())
        compose.onNodeWithText("so it was not removed", substring = true).assertExists()
        tag("text-field").assertTextContains("Cash only.")
    }

    @Test
    fun removingAnEditedFileChecksTheOpeningTimeBeforeSaving() = runTest {
        val fake = settings()
        press("settings-file-the-pay.md")
        change(fake, fake.project(files = mapOf("the-pay.md" to "Cash only.")))
        tag("text-field").assertTextContains("Cash only.")
        type("Cash and cards.")
        go("file-menu", "file-remove")
        assertTrue(fake.params("missions.writeFile").isEmpty())
        compose.onNodeWithText("so it was not removed", substring = true).assertExists()
        tag("text-field").assertTextContains("Cash and cards.")
        compose.onNodeWithText("Cash only.").assertExists()
    }

    @Test
    fun aReplacementArrivingDuringTheSaveBeforeRemovalIsKept() = runTest {
        val fake = settings()
        press("settings-file-the-pay.md")
        type("Cash and cards.")
        val reply = fake.hold("missions.writeFile")
        go("file-menu", "file-remove")
        change(fake, fake.project(files = mapOf("the-pay.md" to "Invoices only.")))
        reply.complete(Unit)
        settle()
        assertEquals(
            JsonPrimitive("Cash and cards."),
            fake.params("missions.writeFile").single()["text"],
        )
        compose.onNodeWithText("so it was not removed", substring = true).assertExists()
        tag("text-field").assertTextContains("Invoices only.")
    }

    @Test
    fun aFileThatChangedIsNotRemovedAndOneThatIsGoneCanBeWrittenAgain() = runTest {
        val fake = settings()
        press("settings-file-the-pay.md")
        fake.failNext("missions.writeFile", "conflict", "It changed.")
        go("file-menu", "file-remove")
        compose.onNodeWithText("so it was not removed", substring = true).assertExists()
        type("Cards and cash.")
        change(fake, fake.project(files = mapOf("index.md" to "The shop sells kites.")))
        tag("file-gone").assertExists()
        go("save-again")
        val written = fake.params("missions.writeFile").last()
        assertEquals(JsonPrimitive("Cards and cash."), written["text"])
        assertEquals(JsonNull, written["ifUpdatedAt"])
        gone("file-gone")
    }

    private fun folder(id: String, name: String) = FakeMachine.project(id, name, "/$id")

    @Test
    @Config(qualifiers = "w400dp-h360dp")
    fun gitIsAskedWhenWorksInComesIntoViewAndTheChoiceBelongsToTheFolder() = runTest {
        val method = "projects.setWorktreeSettings"
        var worktree = false
        val fake = settings {
            answers("worktrees.bases") { PlaceSheetTest.bases(worktree) }
            answers(method) {
                worktree = it.getValue("worktreeByDefault").jsonPrimitive.boolean
                buildJsonObject {}
            }
            project()
        }
        val before = fake.params("worktrees.bases").size
        row("settings-folder-p")
        settle()
        val asked = fake.params("worktrees.bases").drop(before)
        assertEquals(JsonPrimitive("p"), asked.single()["project"])
        val gate = fake.hold(method)
        press("folder-start-p")
        compose.onNodeWithText("all new sessions in this folder", substring = true).assertExists()
        go("folder-start-in-worktree")
        row("folder-start-p").assertTextContains("New sessions get their own worktree")
        press("folder-start-p")
        go("folder-start-in-folder")
        assertEquals(1, fake.params(method).size)
        gate.complete(Unit)
        settle()
        assertEquals(
            listOf(true, false),
            fake.params(method).map { it.getValue("worktreeByDefault").jsonPrimitive.boolean },
        )
        fake.failNext(method, "internal", "Cannot save the worktree choice.")
        press("folder-start-p")
        go("folder-start-in-worktree")
        row("folder-start-p").assertTextContains("New sessions work in the folder")
        compose.onNodeWithText("Cannot save the worktree choice.").assertExists()
        assertTrue(fake.sent().isEmpty())
    }

    @Test
    @Config(qualifiers = "w400dp-h360dp")
    fun aVisibleFolderFollowsTheWorktreeDefaultOnAnotherDevice() = runTest {
        var worktree = false
        val fake = settings {
            answers("worktrees.bases") { PlaceSheetTest.bases(worktree) }
            project()
        }
        row("settings-folder-p")
        settle()
        row("folder-start-p").assertTextContains("New sessions work in the folder")
        worktree = true
        compose.mainClock.advanceTimeBy(5_100)
        settle()
        tag("folder-start-p").assertTextContains("New sessions get their own worktree")
        fake.failNext("worktrees.bases", "internal", "Git is busy.")
        worktree = false
        compose.mainClock.advanceTimeBy(5_100)
        settle()
        tag("folder-start-p").assertTextContains("New sessions get their own worktree")
        compose.mainClock.advanceTimeBy(5_100)
        settle()
        tag("folder-start-p").assertTextContains("New sessions work in the folder")
        assertTrue(fake.params("projects.setWorktreeSettings").isEmpty())
        tag("settings-list").performScrollToIndex(0)
        settle()
        val reads = fake.params("worktrees.bases").size
        compose.mainClock.advanceTimeBy(5_100)
        settle()
        assertEquals(reads, fake.params("worktrees.bases").size)
    }

    @Test
    fun addingAFolderInSettingsOnlyOffersFoldersOnTheComputerAndRepositories() = runTest {
        val fake = settings(with = all + MISSION_LIBRARY)
        press("project-context")
        tag("project-add-folder").assertIsEnabled()
        tag("project-add-repository").assertIsEnabled()
        for (kind in listOf("photos", "files", "copy")) gone("project-add-$kind")
        go("project-add-repository", "project-folder-not-now")
        assertTrue(fake.sent().isEmpty())
    }

    @Test
    fun foldersAreTakenOutAndComeBackInTheirPlace() = runTest {
        val more = listOf(folder("q", "Logo"), folder("r", "Text"))
        val fake = settings(folders = more) { project(folders = listOf("p", "q")) }
        row("settings-folder-p").assert(hasAnyDescendant(hasText("The coordinator works here")))
        gone("folder-menu-p")
        press("folder-menu-q")
        go("folder-remove-q")
        fun ids(vararg names: String) = buildJsonArray { names.forEach(::add) }
        assertEquals(changed("folders", ids("p", "q"), ids("p")), fake.sent().single())
        press("folder-undo-q")
        assertEquals(ids("p", "q"), fake.sent().last()["folders"])
        press("project-context")
        go("project-add-folder", "project-folder-not-now")
        assertEquals(2, fake.sent().size)
        press("project-context")
        go("project-add-folder", "project-folder-agree")
        gone("project-in-q")
        go("project-in-r")
        assertEquals(ids("p", "q", "r"), fake.sent().last()["folders"])
    }

    @Test
    fun aRefusedRemovalDoesNotLeaveAnUndoForSomebodyElsesChange() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(folders = listOf("p", "q"))
            }
        fake.failNext("missions.update", "internal", "Keep this folder.")
        press("folder-menu-q")
        go("folder-remove-q")
        row("settings-folder-q").assertExists()
        row("setting-problem").assert(hasAnyDescendant(hasText("Keep this folder.")))
        change(fake, fake.project())
        row("settings-folders")
        gone("settings-folder-q")
        gone("folder-undo-q")
    }

    @Test
    fun undoAfterRemovingTwoFoldersKeepsTheirOrderEvenWhenOneTryFails() = runTest {
        val more = listOf(folder("q", "Logo"), folder("r", "Text"))
        val folders = listOf("p", "q", "r")
        val fake = settings(folders = more) { project(folders = folders) }
        for (id in folders.drop(1)) {
            press("folder-menu-$id")
            go("folder-remove-$id")
        }
        fake.failNext("missions.update", "internal", "The disk is full.")
        press("folder-undo-q")
        row("setting-problem").assert(hasAnyDescendant(hasText("The disk is full.")))
        press("folder-undo-q")
        press("folder-undo-r")
        assertEquals(buildJsonArray { folders.forEach(::add) }, fake.sent().last()["folders"])
    }

    @Test
    fun aPrivateFolderIsNeverShownAndSentAsItWas() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(folders = listOf("p"), standIn = listOf("folder"))
            }
        row("settings-folders")
        gone("settings-folder-p")
        press("project-context")
        go("project-add-folder", "project-folder-agree", "project-in-q")
        assertEquals(
            buildJsonArray {
                add("p")
                add("q")
            },
            fake.sent().single()["folders"],
        )
    }

    @Test
    fun aFolderThatIsGoneIsNamedAndReplacedInOneChange() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(missing = mapOf("g" to "shop"))
            }
        row("folder-gone-g").assert(hasAnyDescendant(hasText("shop")))
        press("folder-gone-other")
        go("project-add-folder", "project-folder-agree", "project-in-q")
        assertEquals(
            buildJsonArray {
                add("p")
                add("q")
            },
            fake.sent().single()["folders"],
        )
        gone("folder-gone-g")
    }

    @Test
    fun theLastFolderThatIsGoneCanBeReplacedWithoutAnEmptyCheck() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(folders = emptyList(), missing = mapOf("g" to "shop"))
            }
        row("folder-gone-g").assertExists()
        gone("folder-gone-out")
        press("folder-gone-other")
        go("project-add-folder", "project-folder-agree", "project-in-q")
        assertEquals(buildJsonObject { putJsonArray("folders") { add("q") } }, fake.sent().single())
        gone("folder-gone-g")
        row("settings-folder-q").assert(hasAnyDescendant(hasText("The coordinator works here")))
    }

    @Test
    fun replacingTheLastGoneFolderKeepsWhatAnotherDeviceChose() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(folders = emptyList(), missing = mapOf("g" to "shop"))
            }
        press("folder-gone-other")
        go("project-add-folder", "project-folder-agree")
        fake.project(folders = listOf("p"))
        go("project-in-q")
        assertTrue(fake.sent().isEmpty())
        tag("setting-problem")
            .assert(hasAnyDescendant(hasText("Changed elsewhere. This is the present value.")))
        row("settings-folder-p").assertExists()
        gone("settings-folder-q")
    }

    @Test
    fun theLastGoneFolderIsNotReplacedWhenTheProjectCannotBeRead() = runTest {
        val fake =
            settings(folders = listOf(folder("q", "Logo"))) {
                project(folders = emptyList(), missing = mapOf("g" to "shop"))
            }
        press("folder-gone-other")
        go("project-add-folder", "project-folder-agree")
        fake.failNext("missions.get", "internal", "It broke.")
        go("project-in-q")
        assertTrue(fake.sent().isEmpty())
        row("folder-gone-g").assertExists()
        tag("setting-problem").assert(hasAnyDescendant(hasText("nothing was changed", true)))
    }

    @Test
    fun whatAFolderMeansIsAskedOnceUntilTheSettingsClose() = runTest {
        val more = listOf("q", "r", "s").map { folder(it, "Folder $it") }
        val fake = settings(folders = more)
        press("project-context")
        go("project-add-folder", "project-folder-agree", "project-in-q")
        press("project-context")
        go("project-add-folder", "project-in-r")
        go("settings-close", "title-press")
        press("project-context")
        go("project-add-folder")
        gone("project-in-s")
        go("project-folder-agree", "project-in-s")
        val ids = buildJsonArray { listOf("p", "q", "r", "s").forEach(::add) }
        assertEquals(ids, fake.sent().last()["folders"])
    }

    @Test
    fun aFolderThatIsGoneCanBeLeftOut() = runTest {
        val fake = settings { project(missing = mapOf("g" to "shop")) }
        press("folder-gone-out")
        assertEquals(buildJsonArray { add("p") }, fake.sent().single()["folders"])
        gone("folder-gone-g")
    }

    @Test
    fun anOldServerHasNoRowThatCannotWork() = runTest {
        val fake = settings(with = emptyList())
        tag("settings-list").performScrollToNode(hasTestTag("settings-archive"))
        gone("settings-pause")
        for (text in listOf("When a usage limit is reached", "Notifications")) assertEquals(
            text,
            0,
            compose.onAllNodes(hasText(text) and isHeading()).fetchSemanticsNodes().size,
        )
        press("settings-endless")
        assertEquals(
            buildJsonObject { put("endless", true) },
            fake.sent().single(),
        )
    }

    @Test
    fun aServerCanKnowPausingAndNotUsageLimits() = runTest {
        settings(with = all - MISSION_LIMITS)
        row("settings-pause").assertIsEnabled()
        gone("settings-continue")
        row("settings-notices").assertIsEnabled()
    }

    @Test
    fun aServerCanKnowUsageLimitsAndNotPausingOrEditChecks() = runTest {
        val fake = settings(with = all - MISSION_PAUSE - MISSION_EDITS)
        row("settings-archive")
        gone("settings-pause")
        press("settings-continue")
        assertEquals(buildJsonObject { put("continueAfterLimit", true) }, fake.sent().single())
    }

    @Test
    fun anArchivedProjectIsReadAndComesBack() = runTest {
        val fake =
            open(chat, threads = emptyList()) {
                missions(project(archivedAt = 5))
                features = features + all
            }
        go("place-MISSIONS", "projects-archived", "project-${id("shop")}", "title-press")
        tag("settings-archived").assertExists()
        row("settings-endless").assertIsNotEnabled()
        press("settings-rules")
        tag("text-field").assertTextContains("- Ask before a release.")
        back()
        go("settings-bring-back")
        assertEquals(
            JsonPrimitive(false),
            fake.params("missions.archive").single()["archived"],
        )
        gone("settings-archived")
        row("settings-endless").assertIsEnabled()
    }

    @Test
    fun archivingAsksAsInTheMenus() = runTest {
        val fake = settings()
        press("settings-archive")
        go("cancel")
        assertTrue(fake.params("missions.archive").isEmpty())
        press("settings-archive")
        go("confirm")
        assertEquals(
            JsonPrimitive(true),
            fake.params("missions.archive").single()["archived"],
        )
    }

    @Test
    fun withoutAConnectionTheyAreOnlyRead() = runTest {
        val fake = settings()
        fake.disconnect(MachineState.Idle)
        settle()
        tag("settings-away").assertExists()
        row("settings-endless").assertIsNotEnabled()
        press("settings-rules")
        tag("text-field").assertTextContains("- Ask before a release.")
    }

    @Test
    fun notificationsThatAreOffOnThisPhoneAreSaidAndAllowed() = runTest {
        val fake = settings()
        fun phone(allowed: Boolean) {
            compose.activity.readNotifications = {
                NotificationState(allowed, allowed, false, true, false, "other")
            }
            compose.runOnUiThread { compose.activity.refreshNotifications() }
            settle()
        }
        phone(false)
        row("settings-notices").assert(hasText("Off on this phone", substring = true))
        press("settings-notices")
        tag("notices-off").assertExists()
        tag("notices-allow").assertIsEnabled()
        phone(true)
        gone("notices-off")
        go("notices-all")
        assertEquals(JsonPrimitive("all"), fake.sent().single()["notify"])
        assertFalse(
            row("settings-notices").fetchSemanticsNode().config[SemanticsProperties.Text].any {
                "Off on this phone" in it.text
            }
        )
    }
}
