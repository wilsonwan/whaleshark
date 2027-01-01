package io.github.wilsonwan.whaleshark

import android.content.res.Configuration
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.COPILOT_OPTIONS
import io.github.wilsonwan.whaleshark.protocol.ContextTier
import io.github.wilsonwan.whaleshark.protocol.CopilotAgent
import io.github.wilsonwan.whaleshark.protocol.setModel
import io.github.wilsonwan.whaleshark.sessions.*
import java.time.LocalDate
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private val seven = arrayOf("minimal", "low", "medium", "high", "xhigh", "max", "ultra")

class ModelSheetTest : ConversationFixture() {
    @Test
    fun windowsSeparatePricesAndMarkPastSchedules() {
        val small = ContextTier("standard", 200000, false)
        val large = ContextTier("large", 1000000, false)
        val yesterday = LocalDate.now().minusDays(1)
        val model =
            AgentModel(
                "a",
                "Alpha",
                null,
                true,
                emptyList(),
                null,
                contextTiers = listOf(small),
                retirementDate = yesterday.toString(),
                retentionNote = "One day",
            )
        assertTrue(model.windows().isEmpty())
        assertEquals("Retirement was scheduled for $yesterday · One day", model.notes())
        assertEquals("1M", large.sizeLabel())
        assertEquals("200K", small.sizeLabel())
        assertEquals(large, model.copy(contextTiers = listOf(small, large)).preferredTier())
        for (cost in listOf(true, null)) {
            val expensive = large.copy(extraCost = cost)
            assertEquals(small, model.copy(contextTiers = listOf(small, expensive)).preferredTier())
        }
        assertEquals("Each token costs more", large.copy(extraCost = true).price())
        assertEquals(
            "2× per token",
            large.copy(extraCost = true, priceNote = "2× per token").price(),
        )
        val editor = CopilotAgent("a", "Editor", "user", "Checks spelling")
        assertEquals("Personal · Checks spelling", editor.details())
        assertEquals(
            "Repository · Checks spelling · Invalid file name",
            editor.copy(source = "project", unavailableReason = "Invalid file name").details(),
        )
    }

    private suspend fun TestScope.windowSheet(saved: String? = null): FakeMachine {
        val fake =
            open(0) {
                features = features + COPILOT_OPTIONS
                agents = catalogue(capable("copilot", "models"))
                models["copilot"] =
                    listing(
                        model("a", "low", "high", default = true).changed {
                            putJsonArray("contextTiers") {
                                addJsonObject {
                                    put("id", "standard")
                                    put("tokens", 200000)
                                    put("extraCost", false)
                                }
                                addJsonObject {
                                    put("id", "large")
                                    put("tokens", 936000)
                                    put("extraCost", true)
                                }
                            }
                            put("defaultContextTier", "standard")
                        }
                    )
                change(
                    conversation("copilot").sessionData {
                        if (saved != null) put("contextTier", saved)
                    }
                )
                drop()
                connect()
            }
        settle()
        tap("message")
        tap("model")
        settle()
        return fake
    }

    @Test
    fun anUnsetWindowHasNoSelection() = runTest {
        windowSheet()
        tag("context-standard").assertIsNotSelected()
        tag("context-large").assertIsNotSelected()
    }

    @Test
    fun choosesTheWindowWithoutChangingEffort() = runTest {
        val fake = windowSheet("standard")
        tag("context-standard").assertIsSelected()
        tag("context-large").performScrollTo().performClick()
        settle()
        assertEquals(setModel("s", "a", "high", contextTier = "large").params, fake.sent().single())
    }

    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun tap(value: String) = tag(value).performClick()

    private fun state(value: String) =
        SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, value)

    private val slider
        get() = tag("thinking")

    private fun FakeMachine.sent() = params("sessions.setModel")

    private fun favorite(agent: String, model: String) = buildJsonObject {
        put("agent", agent)
        put("model", model)
        put("name", "Name $model")
    }

    private fun provided(id: String, name: String, provider: String) =
        model(id).changed {
            put("name", name)
            put("provider", provider)
        }

    private suspend fun TestScope.sheet(setup: suspend FakeMachine.() -> Unit): FakeMachine {
        val fake =
            open(0) {
                setup()
                change(conversation())
                drop()
                connect()
            }
        settle()
        tap("message")
        tap("model")
        settle()
        return fake
    }

    private suspend fun TestScope.levels(vararg levels: String, default: String? = null) = sheet {
        agents = catalogue(capable("fake", "models"))
        models["fake"] = listing(model("a", *levels, default = true, level = default))
    }

    private fun TouchInjectionScope.stop(index: Int, of: Int) =
        Offset(width * (index + 0.5f) / of, centerY)

    @Test
    fun profileIsChosenSeparatelyFromModelAndThinking() = runTest {
        val fake =
            open(0) {
                features += listOf("custom-acp", "acp-offers")
                agents =
                    catalogue(
                        capable("acpink", "models").changed {
                            putJsonObject("acp") { putJsonArray("auth") {} }
                        }
                    )
                models["acpink"] = listing(model("a", "high", default = true))
                answers("agents.acpOffers") {
                    Json.parseToJsonElement(
                            """{"auth":[],"known":false,"commands":[],"options":[{"id":"profile","name":"Profile","currentValue":"one","choices":[{"value":"one","name":"Reader"},{"value":"two","name":"Poet","group":"Roles"}]}]}"""
                        )
                        .jsonObject
                }
                change(conversation("acpink"))
                drop()
                connect()
            }
        settle()
        tap("message")
        tap("model")
        settle()
        tap("acp-options")
        settle()
        tap("acp-profile-two")
        settle()
        assertEquals(
            setModel("s", "a", "high", acpOptions = mapOf("profile" to "two")).params,
            fake.sent().single(),
        )
        tag("acp-options-back").assertExists()
        fake.answers("agents.acpOffers") {
            Json.parseToJsonElement("""{"auth":[],"known":true,"commands":[],"options":[]}""")
                .jsonObject
        }
        tap("acp-options-back")
        settle()
        tap("acp-options")
        settle()
        tap("acp-forget")
        settle()
        assertEquals(JsonArray(emptyList()), fake.sent().last()["acpOptions"])
    }

    @Test
    fun aTapOnAStopChoosesThatLevel() = runTest {
        val fake = levels("low", "medium", "high", "max")
        slider.assert(state("Think high")).performTouchInput { click(stop(0, 4)) }
        settle()
        assertEquals(setModel("s", "a", "low").params, fake.sent().single())
        slider.assert(state("Think low"))
    }

    @Test
    @Config(qualifiers = "w480dp-h900dp")
    fun aDragNamesEachLevelAndAppliesOnlyTheLastOne() = runTest {
        val fake = levels("low", "medium", "high", "max", default = "medium")
        slider.performTouchInput {
            down(stop(2, 4))
            moveBy(Offset(-viewConfiguration.touchSlop * 2, 0f))
            moveTo(stop(1, 4))
        }
        settle()
        slider.assert(state("Think medium"))
        text("Think medium · Default").assertExists()
        assertTrue(fake.sent().isEmpty())
        slider.performTouchInput { moveTo(stop(3, 4)) }
        settle()
        slider.assert(state("Think max"))
        assertTrue(fake.sent().isEmpty())
        slider.performTouchInput { up() }
        settle()
        assertEquals(setModel("s", "a", "max").params, fake.sent().single())
    }

    @Test
    fun aScreenReaderReadsAndMovesTheSlider() = runTest {
        val fake = levels("low", "medium", "high", "max")
        slider
            .assertContentDescriptionEquals("Thinking")
            .assertRangeInfoEquals(ProgressBarRangeInfo(2f, 0f..3f, 2))
            .performSemanticsAction(SemanticsActions.SetProgress) { assertTrue(it(3f)) }
        settle()
        assertEquals(setModel("s", "a", "max").params, fake.sent().single())
        slider.assertRangeInfoEquals(ProgressBarRangeInfo(3f, 0f..3f, 2))
    }

    @Test
    @Config(qualifiers = "ar-ldrtl")
    fun rightToLeftTheLeastThinkingIsOnTheRight() = runTest {
        val fake = levels("low", "medium", "high", "max")
        slider.performTouchInput { click(stop(3, 4)) }
        settle()
        assertEquals(setModel("s", "a", "low").params, fake.sent().single())
    }

    @Test
    fun oneLevelIsOnlyNamed() = runTest {
        levels("high", default = "high")
        slider.assertDoesNotExist()
        text("Think high · Default").assertExists()
        tag("thinking-only").assertDoesNotExist()
    }

    private suspend fun TestScope.sevenLevels() {
        val fake = levels(*seven, default = "medium")
        val sheet = tag("short-fake-a").getUnclippedBoundsInRoot()
        val bounds = slider.performScrollTo().getUnclippedBoundsInRoot()
        assertTrue(bounds.left >= sheet.left && bounds.right <= sheet.right)
        assertTrue("$bounds", bounds.right - bounds.left >= 24.dp * 7 - 1.dp)
        for (index in listOf(6, 0)) {
            slider.performTouchInput { click(stop(index, 7)) }
            settle()
            assertEquals(setModel("s", "a", seven[index]).params, fake.sent().last())
            slider.assert(state("Think ${seven[index]}"))
        }
        text("Thinking").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun sevenLevelsFitANarrowPhone() = runTest { sevenLevels() }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun sevenLevelsFitANarrowPhoneWithLargeText() = runTest {
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        assertEquals(2f, compose.activity.resources.configuration.fontScale)
        sevenLevels()
    }

    private fun FakeMachine.threeAgents() {
        agents =
            catalogue(
                capable("fake", "models"),
                capable("other", "models"),
                agentEntry("strict", modes = listOf("full-access")).changed {
                    putJsonObject("capabilities") { put("models", true) }
                },
            )
        models["fake"] =
            listing(
                model("a", "low", "high", default = true),
                model("b", "high"),
                provided("astra-1", "Nova", "Sky"),
            )
        models["other"] =
            listing(
                provided("o", "Astra", "Sky"),
                provided("p", "Old Astra", "Sky"),
                provided("q", "Plain", "Astra Labs"),
            )
        models["strict"] = listing(model("x", default = true))
        favorites(favorite("other", "p"))
    }

    @Test
    fun searchLooksThroughEveryAgentAndAsksBeforeItSwitches() = runTest {
        val fake = sheet { threeAgents() }
        tap("all-models")
        settle()
        tag("agents").assertExists()
        tag("model-search").performTextInput("astra")
        settle()
        tag("agents").assertDoesNotExist()
        tag("found-other-o").assertTextEquals("Astra", "Agent other · Sky")
        tag("found-fake-astra-1").assertTextEquals("Nova", "Agent fake · Sky")
        val tops =
            listOf("found-other-o", "found-other-p", "found-other-q", "found-fake-astra-1").map {
                tag(it).getUnclippedBoundsInRoot().top
            }
        assertEquals(tops.sorted(), tops)
        tap("model-search-clear")
        settle()
        tag("agent-fake").assertIsSelected()
        tag("model-search").performTextInput("nothing like this")
        settle()
        text("No matching models").assertExists()
        tag("model-search").performTextReplacement("sky")
        settle()
        tap("found-other-p")
        settle()
        text("Continue with Agent other?").assertExists()
        assertTrue(fake.params("sessions.switchAgent").isEmpty())
        tap("stay-with-agent")
        settle()
        tag("model-search").assertTextContains("sky")
        tap("found-other-p")
        settle()
        tap("switch-agent")
        settle()
        assertEquals(1, fake.params("sessions.switchAgent").size)
        assertEquals("p", fake.sent().single().getValue("model").jsonPrimitive.content)
        tag("close-sheet").assertDoesNotExist()
    }

    @Test
    fun choosingAModelClosesTheSheetButASettingDoesNot() = runTest {
        val fake = sheet { threeAgents() }
        slider.performTouchInput { click(stop(0, 2)) }
        settle()
        tag("close-sheet").assertExists()
        tap("short-fake-b")
        settle()
        assertEquals("b", fake.sent().last().getValue("model").jsonPrimitive.content)
        tag("close-sheet").assertDoesNotExist()
    }

    @Test
    fun anAgentWithoutTheModeOfTheSessionIsRefused() = runTest {
        val fake = sheet { threeAgents() }
        tap("all-models")
        settle()
        tag("agent-strict").performScrollTo().performClick()
        settle()
        tap("model-id-x")
        settle()
        compose.onNodeWithText("Agent strict does not offer", substring = true).assertExists()
        tag("switch-agent").assertIsNotEnabled()
        tap("stay-with-agent")
        settle()
        tag("model-id-x").assertExists()
        assertTrue(fake.params("sessions.switchAgent").isEmpty())
    }

    private fun top(value: String) = tag(value).getUnclippedBoundsInRoot().top

    @Test
    fun aModelPickedOnAllModelsClosesTheSheetAndComesFirstNextTime() = runTest {
        sheet { threeAgents() }
        tag("short-fake-a").assertIsSelected()
        assertTrue(top("short-fake-a") < top("short-other-p"))
        assertTrue(top("short-other-p") < top("short-fake-b"))
        tap("all-models")
        settle()
        tap("model-id-astra-1")
        settle()
        tag("close-sheet").assertDoesNotExist()
        tap("model")
        settle()
        tag("short-fake-astra-1").assertIsSelected()
        assertTrue(top("short-fake-astra-1") < top("short-other-p"))
    }

    @Test
    fun tappingAHiddenFavouriteOnTheShortListChangesTheModel() = runTest {
        val hidden = buildJsonObject {
            putJsonObject("fake") { putJsonArray("hidden") { add("b") } }
        }
        val fake = sheet {
            agents = catalogue(capable("fake", "models"))
            models["fake"] = fullList
            favorites(favorite("fake", "b"))
            change(FakeMachine.settings("agentPreferences" to hidden))
        }
        tag("short-fake-a").assertIsSelected()
        tap("short-fake-b")
        settle()
        assertEquals(listOf(setModel("s", "b", "high").params), fake.sent())
        tag("close-sheet").assertDoesNotExist()
    }

    @Test
    fun aStarredModelOfAnAgentThatIsTurnedOffIsLeftOut() = runTest {
        val off = buildJsonObject { putJsonObject("other") { put("off", true) } }
        sheet {
            threeAgents()
            change(FakeMachine.settings("agentPreferences" to off))
        }
        tag("short-fake-a").assertExists()
        tag("short-other-p").assertDoesNotExist()
        tap("all-models")
        settle()
        tag("agent-other").assertDoesNotExist()
        tag("agent-starred").performScrollTo().performClick()
        settle()
        tag("starred-other-p").assertDoesNotExist()
    }

    @Test
    fun theSheetHasOnlyTheModelsAnAgentIsLimitedTo() = runTest {
        sheet {
            threeAgents()
            change(
                FakeMachine.settings(
                    "agentPreferences" to buildJsonObject {},
                    "onlyModels" to buildJsonObject { putJsonArray("fake") { add("a") } },
                )
            )
        }
        tap("all-models")
        settle()
        tag("model-id-a").assertExists()
        tag("model-id-b").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w752dp-h835dp")
    fun unfoldedTheSheetIsNarrowAndInTheMiddle() = runTest {
        assertEquals(
            Configuration.ORIENTATION_PORTRAIT,
            compose.activity.resources.configuration.orientation,
        )
        levels("low", "high")
        val row = tag("short-fake-a").getUnclippedBoundsInRoot()
        assertEquals(460f - 28f, (row.right - row.left).value, 1f)
        assertEquals(752f / 2, ((row.right + row.left) / 2).value, 1f)
    }
}
