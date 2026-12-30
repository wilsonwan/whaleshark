package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private const val HOUR = 3_600_000L

@Config(qualifiers = "w400dp-h900dp")
class ComingBackTest : ProjectChatFixture() {
    private val today = LocalDate.of(2026, 3, 10)

    private fun said(at: String, locale: Locale = Locale.UK, hours24: Boolean = true) =
        saidAt(
                LocalDateTime.parse(at).toInstant(ZoneOffset.UTC).toEpochMilli(),
                today,
                ZoneOffset.UTC,
                locale,
                hours24,
            )
            .replace('\u202F', ' ')

    @Test
    fun theTimeIsWrittenAsThePhoneDoes() {
        assertEquals("Today, 11:39", said("2026-03-10T11:39:00"))
        assertEquals("Yesterday, 18:02", said("2026-03-09T18:02:00"))
        assertEquals("8 March, 09:15", said("2026-03-08T09:15:00"))
        assertEquals("12 March 2025, 09:15", said("2025-03-12T09:15:00"))
        assertEquals(
            "March 8, 9:15 PM",
            said("2026-03-08T21:15:00", Locale.US, hours24 = false),
        )
    }

    @Test
    fun theDayChangesAtMidnight() {
        val midnight =
            today.plusDays(1).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val began = compose.mainClock.currentTime
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    TimeLine(midnight - HOUR) {
                        midnight - 60_000 + compose.mainClock.currentTime - began
                    }
                }
            }
        }
        compose.waitForIdle()
        tag("time").assertTextContains("Today", substring = true)
        compose.mainClock.advanceTimeBy(61_000)
        tag("time").assertTextContains("Yesterday", substring = true)
    }

    private val unread = member("chat").sessionData { put("unread", true) }

    private val old =
        listOf(ask(1, "Begin", now - 3 * HOUR), say(2, "It is on its way.", now - 3 * HOUR + 1))

    private suspend fun TestScope.back(
        seen: Long? = 2,
        timeline: List<JsonObject> = old + say(3, "The first is done.") + say(4, "And the second."),
        chat: JsonObject = unread,
    ): FakeMachine {
        if (seen != null) seenPlaces.keep("m", "chat", seen)
        val fake = open(timeline, chat = chat)
        openChat()
        return fake
    }

    private fun follows(first: String, second: String) =
        assertTrue("$first above $second", top(first) < top(second))

    @Test
    fun aLineStandsAboveWhatIsNewUntilThePersonLeaves() = runTest {
        val fake = back()
        tag("new-line")
            .assertTextEquals("New")
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        follows("item-a2", "new-line")
        follows("new-line", "item-a3")
        val times = compose.onAllNodesWithTag("time").assertCountEquals(2)
        val time = times[1].fetchSemanticsNode().boundsInRoot
        assertTrue("the time is first", time.top < top("new-line"))
        fake.publish("chat", say(5, "And a third."))
        settle()
        follows("new-line", "item-a3")
        RuntimeEnvironment.setQualifiers("w900dp-h800dp")
        compose.activityRule.scenario.recreate()
        settle()
        find("new-line")
        assertFalse(fake.directory.snapshot.value.sessions().any { it.session.unread })
        go("place-SESSIONS")
        openChat()
        gone("new-line")
        assertEquals(5L, seenPlaces.on("m", "chat"))
    }

    @Test
    fun nothingIsMarkedAsNewByGuessing() = runTest {
        back(seen = null)
        gone("new-line")
        find("item-a4")
        assertEquals("from now on it is known", 4L, seenPlaces.on("m", "chat"))
    }

    @Test
    fun whatWasReadHasNoLine() = runTest {
        back(chat = member("chat"))
        gone("new-line")
    }

    @Test
    fun aMessageOfThePersonTakesTheLineAway() = runTest {
        back()
        tag("new-line").assertExists()
        tag("message").performTextInput("Thank you")
        settle()
        tag("send").performClick()
        settle()
        gone("new-line")
    }

    @Test
    fun theLineIsSetWhenTheAppComesBackToTheFront() = runTest {
        val fake = back(chat = member("chat"))
        gone("new-line")
        val scenario = compose.activityRule.scenario
        scenario.moveToState(Lifecycle.State.CREATED)
        fake.publish("chat", say(5, "And a third."))
        fake.change(unread)
        repeat(3) { testScheduler.runCurrent() }
        assertEquals(4L, seenPlaces.on("m", "chat"))
        scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        follows("item-a4", "new-line")
        follows("new-line", "item-a5")
        assertEquals(5L, seenPlaces.on("m", "chat"))
    }

    @Test
    fun readingOnAnotherDeviceKeepsTheLine() = runTest {
        val fake = back()
        fake.change(member("chat"))
        settle()
        tag("new-line").assertExists()
    }

    @Test
    fun whatIsNewInTheFoldedDaysIsMarkedAboveThem() = runTest {
        val day = 24 * HOUR
        val timeline =
            listOf(
                ask(1, "Begin", now - 2 * day),
                say(2, "It is on its way.", now - 2 * day),
                say(3, "The first is done.", now - day),
                ask(4, "Go on"),
                say(5, "I do."),
            )
        back(timeline = timeline)
        follows("new-line", "earlier")
        go("earlier")
        tag("timeline").performScrollToNode(hasTestTag("new-line"))
        follows("item-a2", "new-line")
        follows("new-line", "item-a3")
    }

    @Test
    fun openingTheFoldedDaysBelowWhatIsNewKeepsThePlace() = runTest {
        val day = 24 * HOUR
        val before =
            listOf(ask(1, "Begin", now - day)) +
                (2..12).map { say(it, "Message $it\n\nof yesterday", now - day + it) }
        val after = (14..40).map { say(it, "Message $it\n\nof today") }
        back(timeline = before + ask(13, "Go on") + after)
        find("new-line")
        follows("new-line", "earlier")
        val place = top("item-u13")
        go("earlier")
        assertEquals(place, top("item-u13"), 2f)
        find("item-a3")
        follows("item-a2", "new-line")
        follows("new-line", "item-a3")
    }

    @Test
    fun aChatOverMidnightKeepsTheLastQuestionAndItsAnswer() = runTest {
        val midnight =
            LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val minute = HOUR / 60
        back(
            seen = null,
            timeline =
                listOf(
                    ask(1, "Begin", midnight - 5 * HOUR),
                    say(2, "It is on its way.", midnight - 5 * HOUR + minute),
                    ask(3, "How far is it?", midnight - 25 * minute),
                    say(4, "Almost there.", midnight - 24 * minute),
                    say(5, "It is done.", midnight + 5 * minute),
                ),
        )
        follows("earlier", "item-u3")
        follows("item-u3", "item-a4")
        follows("item-a4", "item-a5")
        gone("item-u1")
        go("earlier")
        find("item-u1")
    }

    @Test
    fun anotherSessionKeepsItsLinesForDays() = runTest {
        seenPlaces.keep("m", "mine", 1)
        val rows = listOf(ask(1, "Begin", now - 48 * HOUR), say(2, "Yes.", now))
        val fake = open(others = mapOf("mine" to rows))
        fake.change(FakeMachine.session("mine").sessionData { put("unread", true) })
        settle()
        go("session-mine")
        gone("time")
        gone("new-line")
        compose.onAllNodesWithTag("day").assertCountEquals(2)
    }

    @Test
    fun aThreadHasTheLinesToo() = runTest {
        seenPlaces.keep("m", "one", 1)
        val fake =
            open(
                others =
                    mapOf(
                        "one" to
                            listOf(
                                ask(1, "Build it", from = "chat"),
                                say(2, "It is built."),
                            )
                    )
            )
        fake.change(member("one", "cart").sessionData { put("unread", true) })
        settle()
        go("place-MISSIONS", "project-${id("shop")}", "project-overview", "thread-${id("cart")}")
        tag("time").assertExists()
        follows("time", "told")
        follows("told", "new-line")
        follows("new-line", "item-a2")
    }
}
