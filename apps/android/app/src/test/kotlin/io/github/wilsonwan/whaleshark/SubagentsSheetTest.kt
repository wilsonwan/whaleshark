package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SubagentsSheetTest : ConversationFixture() {
    private val running = 81
    private val done = 82
    private val failed = 83

    private fun subagent(seq: Int, kind: Int, change: JsonObjectBuilder.() -> Unit = {}) =
        JsonObject(example(kind) - "on").changed {
            put("id", "i$seq")
            put("seq", seq)
            put("rev", seq)
            put("time", 1)
            change()
        }

    private fun child(id: String, state: String, title: String, at: Int = 1) =
        FakeMachine.session(id).let { entity ->
            JsonObject(
                entity +
                    ("data" to
                        entity.getValue("data").jsonObject.changed {
                            put("parent", "s")
                            put("state", state)
                            put("title", title)
                            put("lastActivity", at)
                        })
            )
        }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun press(name: String) {
        tag(name).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private fun openMenuList() {
        compose.onNodeWithContentDescription("Menu").performClick()
        press("menu-subagents")
    }

    @Test
    fun aLineOpensOneSubagentWithItsReport() = runTest {
        open(2, { if (it == 1) row(1) else subagent(2, done) })
        settle()
        tag("subagents").assertContentDescriptionEquals("Subagent: Check the build")
        tag("show-background").assertDoesNotExist()
        press("subagents")
        compose.onAllNodesWithText("Check the build").assertCountEquals(2)
        text("Done 0s").assertExists()
        text("general-purpose · 3 tools · 540 tokens").assertExists()
        await(hasText("The build passed."))
        tag("stop-subagent").assertDoesNotExist()
        text("Report cut short").assertDoesNotExist()
        press("close-subagent")
        tag("subagent-detail").assertDoesNotExist()
    }

    @Test
    fun severalOpenTheirListAndBackReturnsToIt() = runTest {
        open(2, { subagent(it, if (it == 1) done else failed) })
        settle()
        tag("subagents").assertContentDescriptionEquals("2 subagents, 1 failed")
        press("subagents")
        press("subagent-i2")
        text("The build log was missing").assertExists()
        press("subagent-back")
        tag("subagent-i1").assertExists()
        press("close-subagents")
        tag("subagent-list").assertDoesNotExist()
    }

    @Test
    fun aRunningOneIsFoundFromTheMenuAndStops() = runTest {
        val machine = open(1, { subagent(1, running) }) { capabilities("stopSubagent") }
        settle()
        openMenuList()
        press("subagent-i1")
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        press("subagent-back")
        press("stop-i1")
        text("Check the build stops where it is. What it has already changed stays.").assertExists()
        press("cancel-stop")
        settle()
        assertFalse(machine.calls.any { it.method == "sessions.stopSubagent" })
        press("stop-i1")
        press("confirm-stop")
        settle()
        tag("stop-i1").assertDoesNotExist()
        tag("subagent-i1")
            .assert(hasAnyDescendant(hasText("Stopped", true)) or hasText("Stopped", true))
        tag("show-background").assertDoesNotExist()
    }

    @Test
    fun aStopThatFailsSaysWhy() = runTest {
        val machine = open(1, { subagent(1, running) }) { capabilities("stopSubagent") }
        machine.failNext("sessions.stopSubagent", "timed_out", "The agent did not confirm")
        settle()
        openMenuList()
        press("stop-i1")
        press("confirm-stop")
        settle()
        text("The agent did not confirm").assertExists()
        tag("stop-i1").assertExists()
    }

    @Test
    fun anAgentThatCannotStopOneOffersNoStop() = runTest {
        open(1, { subagent(1, running) })
        settle()
        openMenuList()
        tag("subagent-i1").assertExists()
        tag("stop-i1").assertDoesNotExist()
    }

    @Test
    fun nativeStepsAreReadOnlyAndHidingLeavesTheConversationAlone() = runTest {
        val machine =
            open(
                2,
                {
                    if (it == 1)
                        subagent(1, done) {
                            put("task", "Read the guide and examples")
                            put("stepsCut", true)
                            putJsonArray("steps") {
                                addJsonObject {
                                    put("label", "List folder docs")
                                    put("status", "done")
                                }
                                addJsonObject {
                                    put("label", "Read docs/guide.md")
                                    put("status", "failed")
                                }
                            }
                        }
                    else
                        row(2).changed {
                            put("kind", "agent")
                            put("author", "Guide")
                            put("model", JsonNull)
                            put("streaming", false)
                            put("text", "Parent answer")
                        }
                },
            )
        settle()
        openMenuList()
        press("subagent-i1")
        text("Read-only subagent").assertExists()
        tag("open-subagent").assertDoesNotExist()
        text("Read the guide and examples").assertDoesNotExist()
        press("subagent-assignment")
        text("Read the guide and examples").assertExists()
        press("subagent-steps")
        text("List folder docs").assertExists()
        text("Read docs/guide.md").assertExists()
        text("Earlier steps omitted").assertExists()
        press("subagent-back")
        tag("subagent-i1").performSemanticsAction(SemanticsActions.OnLongClick)
        press("cancel-hide")
        press("more-i1")
        text("Hide from list").performClick()
        press("confirm-hide")
        settle()
        tag("subagent-i1").assertDoesNotExist()
        press("close-subagents")
        await(hasText("Parent answer"))
        tag("subagents").assertExists()
        compose.activityRule.scenario.recreate()
        showConversation(machine)
        settle()
        openMenuList()
        press("show-hidden")
        press("restore-i1")
        tag("subagent-i1").assertExists()
        tag("subagent-i1").performSemanticsAction(SemanticsActions.OnLongClick)
        machine.publish("s", subagent(1, running) { put("rev", 3) })
        settle()
        press("confirm-hide")
        tag("subagent-i1").assertExists()
        press("close-subagents")
        await(hasText("Parent answer"))
    }

    @Test
    fun detailsAndStopFollowOnlyTheThreeDelegatedRuns() = runTest {
        fun taskAt(index: Int) =
            subagent(index, running) {
                put("name", "Guide $index")
                if (index != 4) put("awaited", true)
            }
        val machine =
            open(4, ::taskAt) {
                capabilities("stopSubagent")
                val parent = FakeMachine.session("s")
                change(
                    parent.changed {
                        put(
                            "data",
                            parent.getValue("data").jsonObject.changed { put("state", "working") },
                        )
                    }
                )
            }
        settle()
        compose.onNodeWithText("3 subagents running", substring = true).assertExists()
        press("wait-details")
        press("subagent-i3")
        text("No individual steps reported").assertExists()
        press("subagent-back")
        press("close-subagents")
        machine.publish("s", subagent(1, done) { put("rev", 5) })
        settle()
        compose.onNodeWithText("2 subagents running", substring = true).assertExists()
        machine.failNext("sessions.stopSubagent", "timed_out", "Still busy")
        press("wait-stop")
        settle()
        text("Still busy").assertExists()
        compose.onNodeWithText("1 subagent running", substring = true).assertExists()
        assertEquals(
            setOf("i2", "i3"),
            machine
                .params("sessions.stopSubagent")
                .map { it.getValue("item").jsonPrimitive.content }
                .toSet(),
        )
        press("wait-stop")
        settle()
        tag("subagent-wait").assertDoesNotExist()
        assertFalse(machine.calls.any { it.method == "sessions.stop" })
        openMenuList()
        tag("stop-i4").assertExists()
    }

    private suspend fun TestScope.openReview(otherTitle: String?, kind: Int = done): FakeMachine {
        val machine =
            open(
                1,
                {
                    subagent(1, kind) {
                        put("name", "Review API")
                        put("description", "fake")
                    }
                },
            ) {
                change(child("first", if (kind == running) "working" else "done", "Review API"))
                if (otherTitle != null) change(child("second", "done", otherTitle, at = 2))
            }
        settle()
        return machine
    }

    @Test
    fun extendingARunningChildTitleDoesNotCountItsReportTwice() = runTest {
        val machine = openReview(null, running)
        text("1 running").assertExists()
        machine.change(child("first", "working", "Review API tests"))
        settle()
        text("1 running").assertExists()
        press("subagents")
        tag("open-subagent").assertDoesNotExist()
        press("close-subagent")
        openMenuList()
        tag("subagent-i1").assertExists()
    }

    @Test
    fun aLongerTitleWithMoreRecentActivityDoesNotTakeTheLink() = runTest {
        openReview("Review API tests")
        press("subagents")
        press("open-subagent")
        assertEquals(listOf("first"), openedSessions)
    }

    @Test
    fun aRunningReportWithTwoMatchingSessionsDoesNotCountTwice() = runTest {
        openReview("Review API", running)
        text("1 running").assertExists()
        openMenuList()
        tag("subagent-i1").assertExists()
    }

    @Test
    fun identicalTitlesWithoutAnIdKeepTheReportWithoutALink() = runTest {
        openReview("Review API")
        press("subagents")
        await(hasText("The build passed."))
        tag("open-subagent").assertDoesNotExist()
        press("close-subagent")
        openMenuList()
        tag("subagent-i1").assertExists()
    }

    @Test
    fun oneWithItsOwnSessionOpensItAndStopsIt() = runTest {
        val machine =
            open(
                1,
                {
                    subagent(1, running) {
                        put("name", "Tides")
                        put("description", "fake")
                    }
                },
            ) {
                change(child("c", "working", "Tides"))
            }
        settle()
        text("1 running").assertExists()
        tag("subagents").assertContentDescriptionEquals("Subagent: Tides, Running")
        openMenuList()
        tag("subagent-i1").assertDoesNotExist()
        press("stop-c")
        press("confirm-stop")
        settle()
        assertEquals(
            JsonPrimitive("c"),
            machine.calls.last { it.method == "sessions.stop" }.params.jsonObject["session"],
        )
        press("subagent-c")
        assertEquals(listOf("c"), openedSessions)
        press("subagents")
        press("open-subagent")
        assertEquals(listOf("c", "c"), openedSessions)
    }

    @Test
    fun aReportSaysWhichSubagentItIsFrom() = runTest {
        open(
            1,
            {
                row(1).changed {
                    put("text", "All tides are right.")
                    putJsonObject("from") { put("session", "c") }
                }
            },
        ) {
            change(child("c", "done", "Tides"))
        }
        settle()
        await(hasContentDescription("From Tides: All tides are right."))
        tag("message-from").assertContentDescriptionEquals("Open session Tides")
        press("message-from")
        assertEquals(listOf("c"), openedSessions)
    }

    @Test
    fun aReportOfAStartedSessionNamesAndOpensIt() = runTest {
        open(
            1,
            {
                row(1).changed {
                    put("text", "Session \"Tides\" (c) ended its turn: done.")
                    putJsonObject("from") { put("session", "c") }
                }
            },
        ) {
            change(
                child("c", "done", "Tides").let { entity ->
                    JsonObject(
                        entity +
                            ("data" to
                                entity.getValue("data").jsonObject.changed {
                                    put("parent", JsonNull)
                                    put("startedBy", "s")
                                })
                    )
                }
            )
        }
        settle()
        await(hasContentDescription("From Tides:", substring = true))
        press("message-from")
        assertEquals(listOf("c"), openedSessions)
    }

    @Test
    fun aSubagentsSessionLeadsToItsParent() = runTest {
        val machine = open(1)
        machine.change(FakeMachine.session("top"))
        machine.change(
            FakeMachine.session("s").let { entity ->
                JsonObject(
                    entity +
                        ("data" to
                            entity.getValue("data").jsonObject.changed { put("parent", "top") })
                )
            }
        )
        settle()
        text("Subagent of New session").assertExists()
        press("open-parent")
        assertEquals(listOf("top"), openedSessions)
    }

    @Test
    fun lookingBackAfterAnEarlyEditFindsSubagentsInTheGap() = runTest {
        val machine =
            open(
                120,
                {
                    when (it) {
                        3 -> subagent(it, running)
                        40,
                        110 -> subagent(it, done)
                        else -> row(it)
                    }
                },
            )
        settle()
        machine.publish("s", subagent(3, done) { put("rev", 121) })
        settle()
        openMenuList()
        press("look-back")
        settle()
        tag("subagent-i40").assertExists()
    }

    @Test
    fun lookingBackSkipsASubagentAlreadyShownByAnUpdate() = runTest {
        val machine = open(120, { if (it in setOf(3, 40)) subagent(it, running) else row(it) })
        settle()
        machine.publish("s", row(1, 121), subagent(40, done) { put("rev", 122) })
        settle()
        openMenuList()
        tag("subagent-i40").assertExists()
        press("look-back")
        settle()
        tag("subagent-i3").assertExists()
    }

    @Test
    fun lookingBackSkipsARunAlreadyListedAsAChildSession() = runTest {
        open(
            120,
            {
                when (it) {
                    3 -> subagent(it, done)
                    40 ->
                        subagent(it, done) {
                            put("name", "Tides")
                            put("description", "fake")
                        }
                    else -> row(it)
                }
            },
        ) {
            change(child("c", "working", "Tides"))
        }
        settle()
        openMenuList()
        tag("subagent-c").assertExists()
        press("look-back")
        settle()
        tag("subagent-i40").assertDoesNotExist()
        tag("subagent-i3").assertExists()
    }

    @Test
    fun lookingBackStartsFromTheNewHistoryAfterAReset() = runTest {
        val machine = open(120, { if (it == 3) subagent(it, done) else row(it) })
        settle()
        openMenuList()
        press("look-back")
        settle()
        tag("subagent-i3").assertExists()
        press("close-subagents")
        machine.drop()
        settle()
        val added = (121..621).map { if (it == 200) subagent(it, done) else row(it) }
        machine.publish("s", *added.toTypedArray())
        machine.connect()
        settle()
        assertEquals(572L, sessions.timeline.value!!.snapshot.value.pageBoundary)
        openMenuList()
        repeat(2) {
            press("look-back")
            settle()
        }
        tag("subagent-i200").assertExists()
    }

    @Test
    fun anEmptyLookupCanBeReopenedFromHistory() = runTest {
        val machine = open(200)
        await(hasText("message 200"))
        assertTrue(sessions.timeline.value!!.loadTo(40))
        settle()
        openMenuList()
        settle()
        tag("look-back").assertDoesNotExist()
        press("close-subagents")
        machine.publish("s", subagent(201, running))
        settle()
        openMenuList()
        settle()
        tag("subagent-i201").assertExists()
    }

    @Test
    fun retryRefreshesTheLatestRunsAfterReachingTheBeginning() = runTest {
        val machine = open(200, { if (it == 190) subagent(it, done) else row(it) })
        await(hasText("message 200"))
        assertTrue(sessions.timeline.value!!.loadTo(40))
        settle()
        openMenuList()
        settle()
        press("look-back")
        settle()
        tag("look-back").assertDoesNotExist()
        press("close-subagents")
        machine.publish("s", subagent(201, running))
        settle()
        machine.failNext("timeline.fetch", "busy", "busy")
        openMenuList()
        settle()
        tag("look-back").assertTextContains("Try again")
        press("look-back")
        settle()
        tag("subagent-i201").assertExists()
    }

    @Test
    fun aRunFoundInHistoryCanFinishWhileDetached() = runTest {
        val machine =
            open(300, { if (it == 140) subagent(it, running) else row(it) }) {
                capabilities("stopSubagent")
            }
        await(hasText("message 300"))
        val store = sessions.timeline.value!!
        assertTrue(store.loadTo(40))
        settle()
        openMenuList()
        settle()
        tag("stop-i140").assertExists()
        press("close-subagents")
        machine.publish("s", subagent(140, done) { put("rev", 301) })
        settle()
        openMenuList()
        settle()
        tag("subagent-i140").assertExists()
        tag("stop-i140").assertDoesNotExist()
        assertTrue(store.snapshot.value.items.none { it.seq == 140L })
    }

    @Test
    fun aRunBetweenRefreshesStaysVisiblePastTheNewestPage() = runTest {
        val machine = open(300)
        await(hasText("message 300"))
        val store = sessions.timeline.value!!
        assertTrue(store.loadTo(40))
        settle()
        openMenuList()
        settle()
        press("close-subagents")
        machine.publish("s", subagent(301, running), *(302..351).map { row(it) }.toTypedArray())
        settle()
        openMenuList()
        settle()
        tag("subagent-i301").assertExists()
        assertTrue(store.snapshot.value.items.none { it.seq >= 301L })
    }

    @Test
    fun lookingBeforeAJumpStillShowsTheLatestRunAfterwards() = runTest {
        val machine = open(300, { if (it == 280) subagent(it, done) else row(it) })
        await(hasText("message 300"))
        openMenuList()
        tag("subagent-i280").assertExists()
        press("look-back")
        settle()
        press("close-subagents")
        val store = sessions.timeline.value!!
        val before = machine.params("timeline.fetch").size
        assertTrue(store.loadTo(40))
        assertTrue(store.snapshot.value.detached)
        assertEquals(before + 1, machine.params("timeline.fetch").size)
        assertTrue(store.snapshot.value.items.none { it.seq == 150L })
        machine.publish("s", subagent(301, done))
        settle()
        openMenuList()
        settle()
        tag("subagent-i280").assertExists()
        tag("subagent-i301").assertExists()
        press("close-subagents")
        machine.publish("s", subagent(302, done))
        settle()
        openMenuList()
        settle()
        tag("subagent-i302").assertExists()
        val resumed = machine.params("timeline.fetch").size
        press("look-back")
        settle()
        assertEquals(
            "252",
            machine.params("timeline.fetch")[resumed].getValue("before").jsonPrimitive.content,
        )
    }

    @Test
    fun returningToLatestRestartsTheLookupEvenWithoutNewMessages() = runTest {
        val machine = open(1100, { if (it in setOf(3, 1000)) subagent(it, done) else row(it) })
        await(hasText("message 1100"))
        val store = sessions.timeline.value!!
        val cursor = store.snapshot.value.cursor
        assertTrue(store.loadTo(90))
        settle()
        assertTrue(store.snapshot.value.detached)
        val before = machine.calls.count { it.method == "timeline.fetch" }
        openMenuList()
        settle()
        tag("subagent-i1000").assertExists()
        assertEquals(3, machine.calls.count { it.method == "timeline.fetch" } - before)
        repeat(4) {
            val previous = machine.calls.count { it.method == "timeline.fetch" }
            press("look-back")
            settle()
            assertTrue(machine.calls.count { it.method == "timeline.fetch" } - previous in 1..5)
        }
        tag("subagent-i3").assertExists()
        tag("look-back").assertDoesNotExist()
        press("close-subagents")
        jump().performClick()
        settle()
        await(hasText("message 1100"))
        assertEquals(cursor, store.snapshot.value.cursor)
        assertEquals(1051L, store.snapshot.value.pageBoundary)
        openMenuList()
        press("look-back")
        settle()
        tag("subagent-i1000").assertExists()
    }

    @Test
    fun lookingFurtherBackFindsTheOlderOnes() = runTest {
        open(900, { if (it in setOf(3, 890)) subagent(it, done) else row(it) })
        settle()
        openMenuList()
        tag("subagent-i3").assertDoesNotExist()
        repeat(4) {
            if (compose.onAllNodesWithTag("look-back").fetchSemanticsNodes().isNotEmpty()) {
                press("look-back")
                settle()
            }
        }
        tag("subagent-i3").assertExists()
        tag("look-back").assertDoesNotExist()
        tag("subagent-i890").assertExists()
    }
}
