package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.hub.SwitchAt
import io.github.wilsonwan.whaleshark.protocol.AgentsAtOnce
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.ComputerLinkState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.LinkedTo
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_HISTORY
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_PROPOSALS
import io.github.wilsonwan.whaleshark.protocol.SESSION_MOVE_SETTINGS
import io.github.wilsonwan.whaleshark.protocol.ShareTurn
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val KILN = "11111111-1111-4111-8111-111111111111"
private const val LAMP = "22222222-2222-4222-8222-222222222222"
private const val ATTIC = "33333333-3333-4333-8333-333333333333"
private const val KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

private const val CONTROLS_ALL =
    "Whoever controls the hub can then start work on your other computers."

class WorkOnOthersTest : ComputersFixture() {
    private var moveSettings = false
    private var moveProposals = false
    private val ids = linkedMapOf("Kiln" to KILN, "Lamp" to LAMP, "Attic" to ATTIC)
    private val on = mutableMapOf<String, MutableSet<String>>()

    private fun machine(name: String, id: String) = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            put("hostName", name.lowercase())
            put("icon", "")
            put("serverId", id)
        }
    }

    private fun hubState(id: String) = buildJsonObject {
        put("hub", KILN)
        put("stays", "on")
        putJsonArray("removed") {}
        if (id == KILN)
            putJsonArray("members") {
                for (member in listOf(LAMP, ATTIC)) addJsonObject {
                    put("computer", member)
                    put("name", "x")
                    put("key", KEY)
                    put("lastAt", JsonNull)
                }
            }
        else
            putJsonObject("link") {
                put("key", KEY)
                put("state", "reached")
            }
    }

    private var sharing: JsonObject? = null
    private val otherSettings = mutableMapOf<String, JsonObject>()

    private fun linkState(id: String, linked: Boolean = false) = buildJsonObject {
        put("hub", KILN)
        (if (id == LAMP) sharing else otherSettings[id])?.forEach { (key, value) ->
            put(key, value)
        }
        for (switch in listOf("uses", "takes")) put(switch, switch in on[id].orEmpty())
        putJsonArray("out") {}
        putJsonArray("to") {
            if (linked && id == KILN)
                for ((name, computer) in ids) if ("takes" in on[computer].orEmpty())
                    addJsonObject {
                        put("computer", computer)
                        put("name", name)
                        put("key", KEY)
                        put("state", LinkedTo.OPEN)
                    }
        }
        putJsonArray("from") {
            if (linked && id != KILN && "takes" in on[id].orEmpty())
                addJsonObject {
                    put("computer", KILN)
                    put("name", "Kiln")
                    put("key", KEY)
                    put("lastAt", JsonNull)
                }
        }
    }

    /** Kiln is the hub. */
    private suspend fun TestScope.open(
        old: String? = null,
        move: List<JsonObject>? = null,
        lampAgents: JsonObject? = null,
    ): Map<String, FakeMachine> {
        if (move != null) {
            on[KILN] = mutableSetOf("uses")
            on[LAMP] = mutableSetOf("takes")
            if (old == null) on[ATTIC] = mutableSetOf("takes")
        }
        val fakes =
            computers(
                *ids.map { (name, id) ->
                        val rows =
                            when {
                                move == null -> emptyList()
                                id == KILN ->
                                    listOf(
                                        FakeMachine.project(
                                            address =
                                                move
                                                    .firstOrNull()
                                                    ?.get("data")
                                                    ?.jsonObject
                                                    ?.get("address")
                                                    ?.jsonPrimitive
                                                    ?.content
                                        ),
                                        FakeMachine.session("s"),
                                    )
                                id == LAMP || old == null -> move
                                else -> emptyList()
                            }
                        name to (rows + machine(name, id))
                    }
                    .toTypedArray(),
                off = ids.keys,
            )
        for ((name, fake) in fakes) {
            val id = ids.getValue(name)
            if (id == LAMP && lampAgents != null) fake.agents = lampAgents
            fake.features += Hub.FEATURE
            if (name != old) fake.features += ComputerLinks.FEATURE
            if (move != null && name != old)
                fake.features += listOf(SESSION_MOVE, SESSION_MOVE_HISTORY)
            if (moveSettings) fake.features += SESSION_MOVE_SETTINGS
            if (moveProposals && name != old) fake.features += SESSION_MOVE_PROPOSALS
            fake.answers("hub.subscribe") { hubState(id) }
            fake.answers("computerLinks.subscribe") { linkState(id, move != null) }
            fake.answers("computerLinks.switch") { params ->
                for (switch in listOf("uses", "takes")) params[switch]?.let {
                    val all = on.getOrPut(id) { mutableSetOf() }
                    if (it.jsonPrimitive.boolean) all += switch else all -= switch
                }
                JsonObject(emptyMap())
            }
            fake.connect()
        }
        settle()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value.orEmpty().count { it.serverId != null } == 3
        }
        compose.runOnIdle { app.hub.choice.choose(KILN) }
        settle()
        if (move == null) {
            openSettings("hub-computers")
        }
        settle()
        return fakes
    }

    private fun preview(size: Long = 15, problem: String? = null) = buildJsonObject {
        put("state", "ready")
        put("bytes", 9)
        putJsonObject("repository") {
            put("commits", 3)
            put("changed", 4)
            put("untracked", 1)
            put("bytes", size)
            put("ignored", JsonNull)
            if (problem != null) put("problem", problem)
        }
        putJsonObject("stays") {
            put("terminals", 1)
            put("previews", 0)
            put("background", 0)
            put("sideChats", 0)
            put("guestLinks", 0)
            put("automations", 0)
        }
    }

    private fun ticket(request: JsonObject) = buildJsonObject {
        put("state", "ready")
        put("ticket", "a".repeat(64))
        put("expires", System.currentTimeMillis() + 600_000)
        put("chosen", request.getValue("wanted"))
    }

    private suspend fun TestScope.moveMenu(
        folders: List<JsonObject> =
            listOf(FakeMachine.project("there", address = "https://github.com/example/demo.git")),
        lampAgents: JsonObject? = null,
        prepare: suspend (FakeMachine, FakeMachine) -> Unit = { _, _ -> },
    ): Pair<FakeMachine, FakeMachine> {
        val computers = open(old = "Attic", move = folders, lampAgents = lampAgents)
        val source = computers.getValue("Kiln")
        val destination = computers.getValue("Lamp")
        source.answers("sessions.inspectMove") { preview() }
        destination.answers("sessions.expectMove", ::ticket)
        source.answers("sessions.startMove") { buildJsonObject {} }
        prepare(source, destination)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            app.hub.linked.picture.value.moveObstacle(KILN, LAMP) == null
        }
        more("s")
        row("menu-move").performClick()
        settle()
        return source to destination
    }

    @Test
    fun moveShowsTheReasonAndOpensTheAgentOnTheDestination() = runTest {
        val (_, destination) =
            moveMenu(
                lampAgents = catalogue(agentEntry("codex", "signed-out", name = "Codex"), capable())
            ) { _, remote ->
                val off = buildJsonObject { putJsonObject("fake") { put("off", true) } }
                remote.change(FakeMachine.settings("agentPreferences" to off))
            }
        compose.onNodeWithText("Codex is signed out").assertExists()
        tag("confirm-move").assertDoesNotExist()
        assertTrue(destination.params("sessions.expectMove").isEmpty())
        destination.failNext("agents.list", "invalid", "Could not load the list.")
        row("move-agents").performClick()
        settle()
        row("move-agents")
        compose.onNodeWithText("Could not load the list.").assertExists()
        compose.onNodeWithText("Checking agents…").assertDoesNotExist()
        row("move-agents").performClick()
        settle()
        row("move-open-agent").performClick()
        settle()
        tag("agent-page").assertExists()
        compose.onNodeWithText("Codex").assertExists()
    }

    @Test
    fun moveSaysThatWaitingMessagesArriveOnHold() = runTest {
        moveMenu { source, _ ->
            source.change(
                FakeMachine.session("s").sessionData {
                    putJsonObject("queue") {
                        put("version", 1)
                        put("count", 1)
                    }
                }
            )
        }
        compose.onNodeWithText("Waiting messages move on hold.").assertExists()
    }

    @Test
    fun matchingNamesWithoutRemotesCanTakeCode() = runTest {
        val (_, destination) = moveMenu(listOf(FakeMachine.project("there")))
        tag("move-code").assertIsOn()
        val request = destination.params("sessions.expectMove").single()
        assertEquals(JsonPrimitive(true), request["code"])
        assertEquals(JsonPrimitive(9), request["bytes"])
    }

    @Test
    fun retryKeepsTheChosenFolderAgentAndCode() = runTest {
        val (source, destination) =
            moveMenu(
                listOf(FakeMachine.project("a"), FakeMachine.project("b", path = "/other/demo"))
            )
        dismissSheet()
        source.change(FakeMachine.session("s", agent = "missing"))
        press("session-s")
        loaded("message")
        compose.onNodeWithContentDescription("Menu").performClick()
        row("menu-move").performClick()
        settle()
        row("move-folder-b").performClick()
        settle()
        row("move-agent-fake").performClick()
        settle()
        row("move-code").performClick()
        settle()
        source.failNext("sessions.startMove", "session_busy", "Please wait.")
        row("confirm-move").performClick()
        settle()
        press("move-retry")
        tag("move-to-Lamp").assertIsSelected()
        tag("move-folder-b").assertIsSelected()
        tag("move-agent-fake").assertIsSelected()
        tag("move-code").assertIsOff()
        assertEquals(destination.params("sessions.expectMove").takeLast(2).distinct().size, 1)
    }

    @Test
    fun anExpiredOfferIsReplacedWithoutClosingTheSheet() = runTest {
        var first = true
        val (source, destination) =
            moveMenu { _, remote ->
                remote.answers("sessions.expectMove") { request ->
                    if (first) {
                        first = false
                        ticket(request).changed { put("expires", 1) }
                    } else ticket(request).changed { put("ticket", "b".repeat(64)) }
                }
            }
        compose.mainClock.advanceTimeBy(29000)
        settle()
        assertEquals(1, destination.params("sessions.expectMove").size)
        compose.mainClock.advanceTimeBy(1500)
        settle()
        row("confirm-move").performClick()
        settle()
        assertEquals(
            JsonPrimitive("b".repeat(64)),
            source.params("sessions.startMove").single()["ticket"],
        )
    }

    @Test
    fun offlineDestinationRemainsInTheSheet() = runTest {
        val (_, destination) = moveMenu()
        dismissSheet()
        destination.drop()
        settle()
        more("s")
        row("menu-move").performClick()
        settle()
        tag("move-to-Lamp")
            .assertIsNotEnabled()
            .assertTextContains("Lamp")
            .assertTextContains("Not connected")
        tag("confirm-move").assertDoesNotExist()
    }

    @Test
    fun losingTheSelectedComputerRequiresChoosingAgain() = runTest {
        val computers = open(move = listOf(FakeMachine.project("there")))
        computers.getValue("Kiln").answers("sessions.inspectMove") { preview() }
        for (name in listOf("Lamp", "Attic")) computers
            .getValue(name)
            .answers("sessions.expectMove", ::ticket)
        more("s")
        row("menu-move").performClick()
        settle()
        tag("confirm-move").assertExists()
        val selected = computers.values.single { it.params("sessions.expectMove").isNotEmpty() }
        selected.drop()
        settle()
        tag("confirm-move").assertDoesNotExist()
        val other = if (selected === computers["Lamp"]) "Attic" else "Lamp"
        row("move-to-$other").performClick()
        settle()
        tag("confirm-move").assertExists()
    }

    @Test
    fun liveProgressKeepsTheMoveReviewAndInvitationOpen() = runTest {
        moveProposals = true
        fun working(step: Int) =
            FakeMachine.session("s").sessionData {
                put("state", "working")
                putJsonObject("moveProposal") {
                    put("id", "44444444-4444-4444-8444-444444444444")
                    put("reason", "More room")
                    put("computer", LAMP)
                    put("state", "offered")
                }
                putJsonObject("context") {
                    put("used", 100 + step)
                    put("limit", 1000)
                }
                putJsonArray("plan") {
                    addJsonObject {
                        put("text", "Check file $step")
                        put("state", "doing")
                    }
                }
                putJsonObject("line") {
                    put("kind", "step")
                    put("text", "Step $step")
                }
            }
        val (source, destination) = moveMenu { here, _ -> here.change(working(0)) }
        repeat(5) {
            source.change(working(it + 1))
            settle()
            tag("confirm-move").assertIsEnabled()
        }
        assertEquals(1, source.params("sessions.inspectMove").size)
        assertEquals(
            JsonPrimitive(true),
            destination.params("sessions.expectMove").single()["resume"],
        )

        source.change(working(5).sessionData { put("model", "large") })
        settle()
        assertEquals(2, source.params("sessions.inspectMove").size)
        val offers = destination.params("sessions.expectMove")
        assertEquals(2, offers.size)
        assertEquals(JsonPrimitive("large"), offers.last().getValue("wanted").jsonObject["model"])
    }

    @Test
    fun moveChecksBothCodeChoicesAndStartsOnlyOnTheOldOne() = runTest {
        val (source, destination) = moveMenu()
        assertEquals(JsonPrimitive("s"), source.params("sessions.inspectMove").single()["session"])
        tag("move-to-Attic").assertIsNotEnabled()
        tag("move-link-Attic").assertDoesNotExist()
        tag("move-to-Lamp").assertIsSelected()
        assertTrue(source.params("sessions.startMove").isEmpty())
        row("move-code").assertIsOn().performClick()
        settle()
        val offers = destination.params("sessions.expectMove")
        assertEquals(listOf(true, false), offers.map { it.getValue("code").jsonPrimitive.boolean })
        assertEquals(listOf(9L, 9L), offers.map { it.getValue("bytes").jsonPrimitive.long })
        assertEquals(JsonPrimitive("there"), offers.last()["project"])
        assertEquals(JsonPrimitive(KILN), offers.last()["computer"])
        row("confirm-move").performClick()
        settle()
        tag("confirm-move").assertDoesNotExist()
        val start = source.params("sessions.startMove").single()
        assertEquals(JsonPrimitive(false), start["code"])
        assertEquals(JsonPrimitive(LAMP), start["computer"])
        assertEquals(JsonPrimitive("s"), start["session"])
        assertEquals(JsonPrimitive("a".repeat(64)), start["ticket"])
        assertTrue(destination.params("sessions.startMove").isEmpty())
    }

    @Test
    fun multipleFoldersRequireAChoiceBeforeAskingForATicket() = runTest {
        val (_, destination) =
            moveMenu(
                listOf(FakeMachine.project("a"), FakeMachine.project("b", path = "/other/demo"))
            )
        assertTrue(destination.params("sessions.expectMove").isEmpty())
        row("move-folder-b").performClick()
        settle()
        assertEquals(
            JsonPrimitive("b"),
            destination.params("sessions.expectMove").single()["project"],
        )
    }

    @Test
    fun chooseEvenOneUnmatchedFolderAndCompareHistory() = runTest {
        val (source, destination) = moveMenu(listOf(FakeMachine.project("other", path = "/other")))
        assertTrue(destination.params("sessions.expectMove").isEmpty())
        compose.onNodeWithText("We’ll compare Git histories first.").assertExists()
        row("move-folder-other").performClick()
        settle()
        assertEquals(
            JsonPrimitive("other"),
            destination.params("sessions.expectMove").single()["project"],
        )
        row("confirm-move").performClick()
        settle()
        assertEquals(
            JsonPrimitive(true),
            source.params("sessions.startMove").single()["compareHistory"],
        )
    }

    @Test
    fun aNonGitSessionCanAddItsFolderBesideAnUnrelatedProject() = runTest {
        val (_, destination) =
            moveMenu(listOf(FakeMachine.project("other", path = "/other"))) { source, _ ->
                source.answers("sessions.inspectMove") {
                    JsonObject(preview() + ("repository" to JsonNull))
                }
            }
        checkAddFolder(destination)
    }

    @Test
    fun missingFolderLeadsToTheReceivingComputer() = runTest {
        val (_, destination) = moveMenu(emptyList())
        checkAddFolder(destination)
    }

    private fun TestScope.checkAddFolder(destination: FakeMachine) {
        tag("move-to-Lamp").assertIsNotEnabled()
        row("move-add-Lamp").performClick()
        settle()
        assertTrue(destination.params("sessions.expectMove").isEmpty())
        compose.onNodeWithText("Add a folder").assertExists()
    }

    @Test
    fun aSourceRefusalNeverAsksForATicket() = runTest {
        var reason = "turn"
        val (_, destination) =
            moveMenu { source, _ ->
                source.answers("sessions.inspectMove") {
                    buildJsonObject {
                        put("state", "refused")
                        put("reason", reason)
                        put("message", "Cannot move ($reason).")
                    }
                }
            }
        val reasons =
            listOf(
                "turn",
                "subagent-running",
                "question",
                "changing",
                "subagent",
                "mission",
                "away",
                "guest",
                "busy",
            )
        for (next in reasons) {
            if (next != reason) {
                reason = next
                row("move-retry").performClick()
                settle()
            }
            compose.onNodeWithText("Cannot move ($next). The session is still here.").assertExists()
            tag("confirm-move").assertDoesNotExist()
        }
        assertTrue(destination.params("sessions.expectMove").isEmpty())
    }

    @Test
    fun noRoomCanBeRetriedWithoutCode() = runTest {
        val (_, destination) =
            moveMenu { _, remote ->
                remote.answers("sessions.expectMove") { request ->
                    if (!request.getValue("code").jsonPrimitive.boolean) ticket(request)
                    else
                        buildJsonObject {
                            put("state", "refused")
                            put("reason", "space")
                            put("message", "Not enough space.")
                        }
                }
            }
        tag("confirm-move").assertDoesNotExist()
        row("move-code").performClick()
        settle()
        tag("confirm-move").assertExists()
        assertEquals(JsonPrimitive(9), destination.params("sessions.expectMove").last()["bytes"])
    }

    @Test
    fun aMoveCanFitEvenWhenTheEstimateExceedsFreeSpace() = runTest {
        val (source, _) =
            moveMenu { _, remote ->
                remote.answers("sessions.expectMove") { request ->
                    if (request.getValue("bytes").jsonPrimitive.long <= 15) ticket(request)
                    else
                        buildJsonObject {
                            put("state", "refused")
                            put("reason", "space")
                            put("message", "Not enough space.")
                        }
                }
            }
        row("confirm-move").performClick()
        settle()
        assertEquals(JsonPrimitive(true), source.params("sessions.startMove").single()["code"])
    }

    @Test
    fun aLargeCodeEstimateStillLetsYouMoveWithCode() = runTest {
        val (_, destination) =
            moveMenu { source, _ ->
                source.answers("sessions.inspectMove") { preview(1_000_000_000) }
            }
        row("confirm-move").assertIsEnabled()
        val offer = destination.params("sessions.expectMove").single()
        assertEquals(JsonPrimitive(true), offer["code"])
        assertEquals(JsonPrimitive(9), offer["bytes"])
    }

    @Test
    fun removingTheChosenFolderRequiresChoosingAgain() = runTest {
        val (_, destination) =
            moveMenu(
                listOf(FakeMachine.project("a"), FakeMachine.project("b", path = "/other/demo"))
            )
        row("move-folder-b").performClick()
        settle()
        tag("confirm-move").assertExists()
        destination.removeProject("b")
        settle()
        tag("confirm-move").assertDoesNotExist()
        row("move-folder-a").performClick()
        settle()
        tag("confirm-move").assertExists()
        assertEquals(
            JsonPrimitive("a"),
            destination.params("sessions.expectMove").last()["project"],
        )
    }

    @Test
    fun aRepositoryProblemOffersOnlyTheConversation() = runTest {
        val (_, destination) =
            moveMenu { source, _ ->
                source.answers("sessions.inspectMove") { preview(problem = "Finish the merge.") }
            }
        compose.onNodeWithText("Finish the merge.").assertExists()
        tag("move-code").assertDoesNotExist()
        assertEquals(
            JsonPrimitive(false),
            destination.params("sessions.expectMove").single()["code"],
        )
    }

    @Test
    fun childSettingsAreCheckedBeforeMoving() = runTest {
        moveSettings = true
        val children = buildJsonArray {
            addJsonObject {
                put("id", "child")
                put("agent", "codex")
                put("mode", "ask")
                put("model", "large")
                put("thinkingLevel", JsonNull)
                put("fast", true)
            }
        }
        val (_, destination) =
            moveMenu { source, _ ->
                source.change(FakeMachine.session("s").sessionData { put("model", "large") })
                source.answers("sessions.inspectMove") {
                    preview().changed {
                        put("children", children)
                        put("fast", true)
                    }
                }
            }
        assertEquals(
            JsonPrimitive(true),
            destination
                .params("sessions.expectMove")
                .single()
                .getValue("wanted")
                .jsonObject["fast"],
        )
        assertEquals(children, destination.params("sessions.expectMove").single()["children"])
        compose
            .onNodeWithText("Some child sessions will lose Fast mode.", substring = true)
            .assertExists()
    }

    @Test
    fun anOlderDestinationWarnsBeforeTurningSettingsOff() = runTest {
        val (source, destination) =
            moveMenu { here, _ ->
                here.change(
                    FakeMachine.session("s").sessionData {
                        put("model", "large")
                        put("fast", true)
                        put("ultracode", true)
                    }
                )
            }
        val wanted =
            destination.params("sessions.expectMove").single().getValue("wanted").jsonObject
        assertFalse("fast" in wanted || "ultracode" in wanted)
        row("confirm-move").assertIsEnabled()
        compose
            .onNodeWithText("Fast mode and Ultracode may turn off", substring = true)
            .assertExists()
        compose.onNodeWithText("Fast mode will be off.", substring = true).assertExists()
        compose.onNodeWithText("Ultracode will be off.", substring = true).assertExists()
        assertTrue(source.params("sessions.startMove").isEmpty())
    }

    @Test
    fun anotherAgentNeedsAnExplicitChoice() = runTest {
        val (source, destination) = moveMenu()
        dismissSheet()
        source.change(FakeMachine.session("s", agent = "missing"))
        settle()
        val count = destination.params("sessions.expectMove").size
        more("s")
        row("menu-move").performClick()
        settle()
        assertEquals(count, destination.params("sessions.expectMove").size)
        row("move-agent-fake").performClick()
        settle()
        val wanted = destination.params("sessions.expectMove").last().getValue("wanted").jsonObject
        assertEquals(JsonPrimitive("fake"), wanted["agent"])
        assertEquals(JsonNull, wanted["model"])
        assertEquals(count + 1, destination.params("sessions.expectMove").size)
    }

    private fun arrived() =
        FakeMachine.session("s").sessionData {
            put("archivedAt", 100)
            putJsonObject("move") {
                put("step", "done")
                put("name", "Lamp")
                put("computer", LAMP)
                put("session", "new")
            }
        }

    @Test
    fun theDraftFollowsWhileTheListStaysPut() = runTest {
        val (source, destination) = moveMenu()
        val before = DraftKey("Kiln", "s")
        val after = DraftKey("Lamp", "new")
        compose.runOnIdle { app.drafts[before] = Draft("still writing") }
        row("confirm-move").performClick()
        settle()
        destination.change(FakeMachine.session("new", "there"))
        source.change(arrived())
        settle()
        tag("session-s").assertDoesNotExist()
        tag("session-new").assertExists()
        // The old draft goes only once the new one is on the disk.
        compose.waitUntil(10_000) { app.drafts[before].empty }
        assertEquals("still writing", app.drafts[after].text)
    }

    @Test
    fun filesAloneLeaveANoteAtTheNewComposer() = runTest {
        val (source, destination) = moveMenu()
        val old = DraftKey("Kiln", "s")
        val file = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        compose.runOnIdle { app.drafts[old] = Draft(attachments = listOf(file)) }
        row("confirm-move").performClick()
        settle()
        destination.change(FakeMachine.session("new", "there"))
        source.change(arrived())
        settle()
        press("session-new")
        loaded("message")
        compose.onNodeWithText("Uploaded files stayed in the old draft.").assertExists()
        assertEquals(listOf(file), app.drafts[old].attachments)
    }

    @Test
    fun theOpenConversationFollowsTheMove() = runTest {
        val (source, destination) = moveMenu()
        dismissSheet()
        press("session-s")
        loaded("message")
        tag("message").performTextInput("unfinished")
        compose.onNodeWithContentDescription("Menu").performClick()
        row("menu-move").performClick()
        settle()
        compose
            .onNodeWithText("Draft text follows on this phone. Attachments stay here.")
            .assertExists()
        row("confirm-move").performClick()
        settle()
        destination.change(FakeMachine.session("new", "there"))
        source.change(arrived())
        settle()
        loaded("message")
        compose.waitUntil(10_000) { !app.drafts[DraftKey("Lamp", "new")].empty }
        tag("message").assertTextContains("unfinished")
        assertTrue(destination.timelineCalls().any { it.endsWith(" new") })
    }

    @Test
    fun aDraftThatCannotBeSavedIsNamedInTheNewConversation() = runTest {
        val (source, destination) = moveMenu()
        val before = DraftKey("Kiln", "s")
        compose.runOnIdle { app.drafts[before] = Draft("unfinished") }
        val inTheWay =
            app.noBackupFilesDir.resolve("drafts").resolve(draftFileName(DraftKey("Lamp", "new")))
        assertTrue(inTheWay.mkdirs())
        row("confirm-move").performClick()
        settle()
        destination.change(FakeMachine.session("new", "there"))
        source.change(arrived())
        settle()
        compose.waitUntil(10_000) { before in app.drafts.notes }
        press("session-new")
        loaded("message")
        compose
            .onNodeWithText("Your draft is still in the old session.", substring = true)
            .assertExists()
        assertEquals("unfinished", app.drafts[before].text)
    }

    private suspend fun TestScope.hears(fakes: Map<String, FakeMachine>, name: String) {
        val state = linkState(ids.getValue(name))
        fakes.getValue(name).emit(Event(ComputerLinks.CHANGED, state))
        settle()
    }

    private fun row(name: String) = tag(name).performScrollTo()

    private fun FakeMachine.switches() =
        calls.filter { it.method == "computerLinks.switch" }.map { it.params.toString() }

    private fun settings(shares: Boolean, turn: String = "normal", chosen: Int? = null) =
        buildJsonObject {
            put("shares", shares)
            put("turn", turn)
            putJsonObject("atOnce") {
                put("bySize", 3)
                if (chosen != null) put("chosen", chosen)
            }
        }

    @Test
    fun pendingLimitChangesKeepTheLastReportedValuesAndDisableCopying() = runTest {
        for (id in ids.values) on[id] = mutableSetOf("takes")
        otherSettings[KILN] = settings(false)
        otherSettings[ATTIC] = settings(false)
        sharing = settings(false, chosen = 7)
        val lamp = open().getValue("Lamp")
        val copy = lamp.hold("computerLinks.switch")
        lamp.failNext("computerLinks.switch", "invalid", "Busy.")
        row("compare-limit").performClick()
        press("compare-limit-3")
        compose.onNodeWithText("Saving…").assertExists()
        compose.onNodeWithText("Lamp · Chosen · 3 based on size").assertExists()
        tag("compare-limit-3").assertIsNotEnabled()
        tag("compare-limit-7").assertIsNotEnabled()
        press("compare-limit-done")
        row("compare-limit").assert(hasText("Values differ"))
        copy.complete(Unit)
        settle()
        compose.onNodeWithText("Lamp · Refused · Busy.").assertExists()

        val edit = lamp.hold("computerLinks.switch")
        row("links-limit-$LAMP-more").performClick()
        settle()
        row("compare-limit").assert(hasText("Values differ")).performClick()
        tag("compare-limit-3").assertIsNotEnabled()
        tag("compare-limit-7").assertIsNotEnabled()
        edit.complete(Unit)
        settle()
        tag("compare-limit-3").assertIsEnabled()
        assertEquals(
            listOf("""{"hub":"$KILN","atOnce":3}""", """{"hub":"$KILN","atOnce":8}"""),
            lamp.switches(),
        )
    }

    @Test
    fun copyTheSizeLimitOnceLeavingTheOfflineComputerAlone() = runTest {
        for (id in ids.values) on[id] = mutableSetOf("takes")
        otherSettings[KILN] = settings(false)
        otherSettings[ATTIC] = settings(false, chosen = 2)
        sharing = settings(false, chosen = 7)
        val fakes = open()
        val lamp = fakes.getValue("Lamp")
        val attic = fakes.getValue("Attic")
        attic.drop()
        settle()
        row("compare-limit").assert(hasText("Values differ")).performClick()
        compose.onNodeWithText("Kiln · Based on size").assertExists()
        compose.onNodeWithText("Lamp · Chosen · 3 based on size").assertExists()
        compose.onNodeWithText("Attic · Not connected").assertExists()
        tag("compare-limit-7")
            .assertContentDescriptionEquals("Use this on all connected computers · 7")
        assertTrue(fakes.values.all { it.switches().isEmpty() })
        press("compare-limit-3")
        sharing = settings(false, chosen = 3)
        hears(fakes, "Lamp")
        tag("compare-limit-3").assertDoesNotExist()
        press("compare-limit-done")
        row("compare-limit").assert(hasText("3"))
        attic.connect()
        settle()
        row("compare-limit").assert(hasText("Values differ"))
        row("links-limit-$LAMP-more").performClick()
        settle()
        assertEquals(
            listOf("""{"hub":"$KILN","atOnce":3}""", """{"hub":"$KILN","atOnce":4}"""),
            lamp.switches(),
        )
        assertTrue(attic.switches().isEmpty())
        assertTrue(fakes.getValue("Kiln").switches().isEmpty())
    }

    @Test
    fun copyingWorkSettingsLeavesAnOldServerAndAccessAlone() = runTest {
        for (id in ids.values) on[id] = mutableSetOf("uses")
        otherSettings[KILN] = settings(true, "never")
        sharing = settings(false, "less")
        val fakes = open(old = "Attic")
        row("compare-shares").assert(hasText("Values differ")).performClick()
        compose.onNodeWithText("Attic · Its server is too old").assertExists()
        press("compare-shares-true")
        sharing = settings(true, "less")
        hears(fakes, "Lamp")
        press("compare-shares-done")
        row("compare-turn").assert(hasText("Values differ")).performClick()
        press("compare-turn-LESS")
        otherSettings[KILN] = settings(true, "less")
        hears(fakes, "Kiln")
        press("compare-turn-done")
        row("compare-turn").assert(hasText("Less often"))
        row("links-confirm-$LAMP").assertExists()
        assertEquals(listOf("""{"hub":"$KILN","shares":true}"""), fakes.getValue("Lamp").switches())
        assertEquals(listOf("""{"hub":"$KILN","turn":"less"}"""), fakes.getValue("Kiln").switches())
        assertTrue(fakes.getValue("Attic").switches().isEmpty())
    }

    @Test
    fun sharingFollowsTheServerAndNeverConfirmsOrChangesADirection() = runTest {
        on[LAMP] = mutableSetOf("uses")
        on[KILN] = mutableSetOf("takes")
        sharing = settings(false)
        val fakes = open(old = "Attic")
        val lamp = fakes.getValue("Lamp")
        tag("links-most-$KILN").assertDoesNotExist()
        tag("links-shares-$ATTIC").assertDoesNotExist()
        tag("links-most-$LAMP").assertDoesNotExist()
        tag("links-turn-$LAMP").assertDoesNotExist()
        val hold = lamp.hold("computerLinks.switch")
        row("links-shares-$LAMP").assertIsOff().performClick()
        settle()
        row("links-uses-$LAMP").assertIsNotEnabled()
        row("links-shares-$LAMP").assertIsNotEnabled()
        hold.complete(Unit)
        sharing = settings(true)
        hears(fakes, "Lamp")
        row("links-shares-$LAMP").assertIsOn()
        row("links-limit-$LAMP").assertTextEquals("3")
        tag("links-reset-$LAMP").assertDoesNotExist()
        row("links-limit-$LAMP-more").performClick()
        settle()
        sharing = settings(true, chosen = 4)
        hears(fakes, "Lamp")
        row("links-reset-$LAMP").performClick()
        settle()
        row("links-turn-$LAMP").performClick()
        press("links-turn-$LAMP-never")
        sharing = settings(true, "never")
        hears(fakes, "Lamp")
        tag("links-limit-$LAMP").assertDoesNotExist()
        on[LAMP] = mutableSetOf("takes")
        hears(fakes, "Lamp")
        tag("links-shares-$LAMP").assertDoesNotExist()
        lamp.failNext("computerLinks.switch", "invalid", "Keep the current cap.")
        row("links-most-$LAMP").performClick()
        press("links-most-$LAMP-ask")
        row("links-problem-$LAMP-0").assertTextContains("Keep the current cap.")
        row("links-most-$LAMP").assertTextContains("Inherit")
        sharing = settings(false, chosen = 100).changed { put("most", "accept-edits") }
        hears(fakes, "Lamp")
        row("links-limit-$LAMP-more").assertIsNotEnabled()
        row("links-most-$LAMP").assertTextContains("Accept edits").performClick()
        press("links-most-$LAMP-inherit")
        row("links-confirm-$LAMP").assertExists()
        assertTrue(fakes.getValue("Kiln").switches().isEmpty())
        assertEquals(
            listOf(
                """{"hub":"$KILN","shares":true}""",
                """{"hub":"$KILN","atOnce":4}""",
                """{"hub":"$KILN","atOnce":null}""",
                """{"hub":"$KILN","turn":"never"}""",
                """{"hub":"$KILN","most":"ask"}""",
                """{"hub":"$KILN","most":null}""",
            ),
            lamp.switches(),
        )
        lamp.drop()
        settle()
        tag("links-most-$LAMP").assertDoesNotExist()
    }

    @Test
    fun sharingNeedsAllThreeFieldsAndTheChosenHub() {
        val full =
            state(takes = true)
                .copy(
                    shares = false,
                    turn = ShareTurn.NORMAL,
                    atOnce = AgentsAtOnce(8),
                )
        fun shown(state: ComputerLinkState) = lamp(LinkedPicture(mapOf(LAMP to state))).sharing
        assertEquals(full, shown(full))
        for (hidden in
            listOf(
                full.copy(hub = ATTIC),
                full.copy(shares = null),
                full.copy(turn = null),
                full.copy(atOnce = null),
            )) assertNull(shown(hidden))
    }

    @Test
    fun bothSwitchesAreOffAtFirstAndAPressSwitchesOneOn() = runTest {
        val fakes = open()
        for (id in ids.values) for (switch in listOf("uses", "takes")) row("links-$switch-$id")
            .assertIsOff()
            .assertIsEnabled()
        row("links-uses-$KILN").assertTextContains(CONTROLS_ALL)
        assertControls()
        row("links-takes-$LAMP").performClick()
        settle()
        hears(fakes, "Lamp")
        row("links-takes-$LAMP").assertIsOn().assertIsEnabled()
        tag("links-confirm-$LAMP").assertDoesNotExist()
        assertEquals(
            listOf("""{"hub":"$KILN","takes":true}"""),
            fakes.getValue("Lamp").switches(),
        )
        tap("back")
        tap("hub-hub-privacy")
        compose
            .onNodeWithText("It cannot start, read or change anything there.", substring = true)
            .assertExists()
    }

    @Test
    fun whatAnotherDeviceSwitchedOnIsAskedAndOneThatIsAwayCanOnlyBeSwitchedOff() = runTest {
        on[LAMP] = mutableSetOf("uses")
        val fakes = open(old = "Attic")
        assertTrue(fakes.getValue("Attic").params("computerLinks.subscribe").isEmpty())
        assertTrue(fakes.getValue("Lamp").params("computerLinks.subscribe").isNotEmpty())
        tag("links-uses-$ATTIC").assertDoesNotExist()
        row("links-$ATTIC").assert(hasAnyDescendant(hasText("Its server is too old")))
        row("links-uses-$LAMP").assertIsOn()
        row("links-question-$LAMP")
            .assertTextEquals(
                "Switched on from another device. This phone does not link it before you say so."
            )
        assertControls()
        row("links-confirm-$LAMP").performClick()
        settle()
        tag("links-confirm-$LAMP").assertDoesNotExist()
        fakes.getValue("Lamp").drop()
        settle()
        row("links-takes-$LAMP").assertIsOff().assertIsNotEnabled()
        row("links-uses-$LAMP").assertIsOn().assertIsEnabled().performClick()
        settle()
        row("links-uses-$LAMP").assertIsOff().assertIsNotEnabled()
        assertEquals(emptyList<String>(), fakes.getValue("Lamp").switches())
        fakes.getValue("Lamp").connect()
        settle()
        assertEquals(
            listOf("""{"hub":"$KILN","uses":false}"""),
            fakes.getValue("Lamp").switches(),
        )
    }

    private val lamp = NamedComputer(LAMP, "Lamp")

    private fun state(
        hub: String? = KILN,
        uses: Boolean = false,
        takes: Boolean = false,
        closed: String? = null,
        to: List<LinkedTo> = emptyList(),
        problem: String? = null,
    ) = ComputerLinkState(hub, uses, takes, closed, to, emptyList(), emptySet(), problem)

    private fun lamp(picture: LinkedPicture) =
        linkedPlaces(NamedComputer(KILN, "Kiln"), listOf(lamp), picture).last()

    @Test
    fun aComputerThatCannotTakeWorkSaysWhy() {
        val why = "Computers in the Linux of a Windows computer cannot take work yet."
        val (uses, takes) = lamp(LinkedPicture(mapOf(LAMP to state(closed = why)))).switches
        assertTrue(uses.enabled)
        assertNull(uses.detail)
        assertFalse(takes.enabled)
        assertEquals(why, takes.detail)
    }

    @Test
    fun everyProblemIsUnderItsComputer() {
        val to = LinkedTo(KILN, "Kiln", KEY, "unreachable", "Kiln cannot be reached now.")
        val failed = JoinProblem("No SSH server.", "start it")
        val place =
            lamp(
                LinkedPicture(
                    mapOf(LAMP to state(uses = true, to = listOf(to), problem = "A key is left.")),
                    failed = mapOf(LAMP to listOf(failed)),
                    refused = mapOf(LAMP to "The disk is full."),
                )
            )
        assertEquals(
            listOf(
                failed,
                JoinProblem("The disk is full."),
                JoinProblem("A key is left."),
                JoinProblem("Kiln cannot be reached now."),
            ),
            place.problems,
        )
        assertTrue(place.retry)
    }

    @Test
    fun nothingIsOfferedThatCannotWorkNow() {
        val unaware = lamp(LinkedPicture(mapOf(LAMP to state(hub = null))))
        assertEquals("It does not know of the hub yet", unaware.text)
        assertTrue(unaware.switches.none { it.enabled })
        val looking = lamp(LinkedPicture(looking = setOf(LAMP)))
        assertTrue(looking.switches.none { it.enabled })
        assertTrue(lamp(LinkedPicture()).switches.none { it.enabled || it.on })
        val at = SwitchAt(LAMP, LinkSwitch.TAKES)
        val asked = lamp(LinkedPicture(mapOf(LAMP to state()), changing = mapOf(at to true)))
        val takes = asked.switches.single { it.at == at }
        assertEquals(true to false, takes.on to takes.enabled)
        assertEquals(emptySet<SwitchAt>(), asked.unconfirmed)
        val link = LinkedTo(LAMP, "Lamp", KEY, "open", null)
        val listed = LinkedPicture(mapOf(KILN to state(uses = true, to = listOf(link))))
        assertEquals(listOf(at), lamp(listed).switches.filter { it.on && it.enabled }.map { it.at })
    }
}
