package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ConnectionEnd
import io.github.wilsonwan.whaleshark.protocol.Delivery
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.ForgeDestination
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.Phones
import io.github.wilsonwan.whaleshark.protocol.PullWrites
import io.github.wilsonwan.whaleshark.protocol.Question
import io.github.wilsonwan.whaleshark.protocol.QuestionAnswer
import io.github.wilsonwan.whaleshark.protocol.QuestionOption
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.protocol.matches
import io.github.wilsonwan.whaleshark.protocol.mergeStack
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionActionsTest {
    @Test
    fun removingAPairingAndSigningOutStayOnTheChosenConnection() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val id = "a".repeat(32)
        machine.drop()
        machine.features = listOf(Phones.FEATURE)
        machine.answers("phones.remove") { buildJsonObject { put("keyElsewhere", false) } }
        machine.answers("phones.signOutOthers") {
            buildJsonObject {
                put("removed", 2)
                put("keyElsewhere", true)
                put("keptByHub", 1)
            }
        }
        machine.connect()
        val old = machine.state.value as MachineState.Connected
        assertEquals(
            Failure("Update the server to sign out other devices."),
            actions.signOutOthers(old),
        )
        assertTrue(machine.calls("phones.remove").isEmpty())
        assertEquals(SessionResult.Success(Phones.Removed(false)), actions.removePhone(old, id))
        machine.drop()
        machine.features += Phones.SIGN_OUT
        machine.connect()
        val here = machine.state.value as MachineState.Connected
        assertTrue(actions.removePhone(old, id) is Failure)
        assertTrue(actions.signOutOthers(old) is Failure)
        assertTrue(actions.signOutOthers(here.copy()) is Failure)
        assertEquals(listOf(Phones.remove(id).params), machine.calls("phones.remove"))
        assertTrue(machine.calls("phones.signOutOthers").isEmpty())
        assertEquals(
            SessionResult.Success(Phones.SignedOut(2, true, 1)),
            actions.signOutOthers(here),
        )
        assertEquals(listOf(JsonObject(emptyMap())), machine.calls("phones.signOutOthers"))
    }

    @Test
    fun aListenerStopUsesOnlyTheConnectionThatGaveItsToken() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val old = machine.state.value as MachineState.Connected
        assertTrue(actions.stopPort(old, "s", "listener") is Failure)
        machine.features += SESSION_SERVERS
        machine.restart()
        val current = machine.state.value as MachineState.Connected
        machine.answers("ports.stop") { JsonObject(emptyMap()) }
        assertTrue(actions.stopPort(current.copy(), "s", "listener") is Failure)
        assertTrue(machine.calls("ports.stop").isEmpty())
        assertTrue(actions.stopPort(current, "s", "listener") is SessionResult.Success)
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("stopToken", "listener")
            },
            machine.calls("ports.stop").single(),
        )
        machine.restart()
        assertTrue(actions.stopPort(current, "s", "listener") is Failure)
        assertEquals(1, machine.calls("ports.stop").size)
    }

    @Test
    fun desktopPasteIsEnqueuedBeforeLaterInputWithoutWaitingForAReply() = runTest {
        val machine = fake()
        val devices = testActions(machine).devices
        val source = machine.state.value as MachineState.Connected
        machine.answers("devices.control") { JsonObject(emptyMap()) }
        val paste =
            async(start = CoroutineStart.UNDISPATCHED) { devices.paste(source, 1L, "one\ntwo") }
        assertEquals(1, machine.calls("devices.control").size)
        machine.sendData(source, 1L, byteArrayOf(6, 122))
        assertFalse(paste.isCompleted)
        assertTrue(paste.await() is SessionResult.Success)
    }

    @Test
    fun onlySteeringAndSendingNowAskAnOfferingServerForAQuickReply() = runTest {
        for (offers in listOf(false, true)) {
            val machine = fake()
            if (offers) {
                machine.drop()
                machine.features += "quick-replies"
                machine.connect()
            }
            val actions = testActions(machine)
            val source = machine.state.value as MachineState.Connected
            actions.write(source) {
                send("s", "start")
                send("s", "start explicitly", Delivery.START)
                send("s", "queue", Delivery.QUEUE)
                send("s", "steer", Delivery.STEER)
                sendQueued("s", "entry")
            }
            val flag = if (offers) "true" else null
            assertEquals(
                listOf(null, null, null, flag),
                machine.calls("sessions.send").map { it["quickReply"]?.toString() },
            )
            assertEquals(
                flag,
                machine.calls("sessions.sendQueued").single()["quickReply"]?.toString(),
            )
        }
    }

    @Test
    fun forgeAdviceIsCleanAndMarkedOnlyWhenCut() {
        val max = "🐳".repeat(4000)
        assertEquals(max, forgeMessage(max))
        assertEquals("🐳".repeat(3999) + "…", forgeMessage(max + "x"))
        assertEquals("??a?b?", forgeMessage("\u0001\uD800a\uDC00b\n"))
    }

    @Test
    fun composerReadsBindTheConnectionAndBoundFailures() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val source = machine.state.value as MachineState.Connected
        val project = FileTarget.Project("p")
        assertTrue(actions.commands(source, "s") is SessionResult.Success)
        assertTrue(actions.files(source, project, "") is SessionResult.Success)
        for (code in listOf("unsupported", "not_found")) {
            machine.failNext("sessions.commands", code, "unavailable")
            assertEquals(Failure("unavailable", code), actions.commands(source, "s"))
        }
        for (code in
            listOf(
                "files_busy",
                "timed_out",
                "not_found",
                "worktree_missing",
                "permission_denied",
            )) {
            machine.failNext("files.find", code, "x".repeat(301))
            val error = actions.files(source, project, "a") as Failure
            assertEquals(code, error.code)
            assertEquals(300, error.message.length)
        }
        val before = machine.calls.size
        assertTrue(actions.commands(source.copy(), "s") is Failure)
        assertTrue(actions.files(source.copy(), project, "") is Failure)
        assertEquals(before, machine.calls.size)
    }

    @Test
    fun offlineComposerReadsStopBeforeCallingTheLink() = runTest {
        val machine = fake()
        val source = machine.state.value as MachineState.Connected
        val actions =
            testActions(
                object : MachineLink by machine {
                    override suspend fun callOn(
                        connection: MachineState.Connected,
                        method: String,
                        params: JsonObject,
                    ): JsonObject = error("An offline read reached the link for $method")
                }
            )
        machine.drop()
        val offline = Failure("Not connected to Demo.")
        assertEquals(offline, actions.commands(source, "s"))
        assertEquals(offline, actions.files(source, FileTarget.Session("s"), "f"))
    }

    @Test
    fun theConnectionMustStillMatchWhenTheCallLeavesTheWorker() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val first = machine.state.value as MachineState.Connected
        val result =
            actions.write(first) {
                machine.drop()
                machine.connect()
                send("s", "hello")
            }
        assertTrue(result is Failure)
        assertNull(actions.write<Unit>(first) { error("The original connection has ended") })
        assertTrue(machine.calls("sessions.send").isEmpty())
    }

    @Test
    fun theWorkerDoesNotStartAWriteForAnEqualButDifferentConnection() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val other = (machine.state.value as MachineState.Connected).copy()
        assertNull(actions.write<Unit>(other) { error("Wrong connection") })
    }

    @Test
    fun setModelBindsTheConnectionAtTheLink() =
        checkBinding("sessions.setModel") {
            setModel("s", "b", null)
        }

    @Test
    fun restartRequiresAnOfferingConnectionAndCannotFollowAReconnect() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val previous = machine.state.value as MachineState.Connected
        val method = "sessions.restartAgent"
        val refusal = actions.write(previous) { restartAgent("s") }
        assertEquals("unsupported", (refusal as Failure).code)
        machine.drop()
        machine.features += "restart-agent"
        machine.connect()
        val source = machine.state.value as MachineState.Connected
        assertNull(actions.write(previous) { restartAgent("s") })
        assertTrue(machine.calls(method).isEmpty())
        assertTrue(actions.write(source) { restartAgent("s") } is SessionResult.Success)
        assertEquals(buildJsonObject { put("session", "s") }, machine.calls(method).single())
        val lost =
            actions.write(source) {
                machine.drop()
                machine.connect()
                restartAgent("s")
            }
        assertTrue(lost is Failure)
        assertEquals(1, machine.calls(method).size)
    }

    @Test
    fun compactBindsTheConnectionAtTheLink() =
        checkBinding("sessions.compact") {
            compact("s")
        }

    @Test
    fun sendBindsTheConnectionAtTheLink() =
        checkBinding("sessions.send") {
            send("s", "test", Delivery.QUEUE)
        }

    @Test
    fun unqueueBindsTheConnectionAtTheLink() =
        checkBinding("sessions.unqueue") {
            unqueue("s", "entry")
        }

    @Test
    fun editQueuedBindsTheConnectionAtTheLink() =
        checkBinding("sessions.editQueued") {
            editQueued("s", "entry", "changed", emptyList())
        }

    @Test
    fun moveQueuedBindsTheConnectionAtTheLink() =
        checkBinding("sessions.moveQueued") { moveQueued("s", "entry", null) }

    @Test
    fun sendQueuedBindsTheConnectionAtTheLink() =
        checkBinding("sessions.sendQueued") { sendQueued("s", "entry") }

    @Test
    fun restoreQueuedBindsTheConnectionAtTheLink() =
        checkBinding("sessions.restoreQueued") { restoreQueued("s", "entry") }

    @Test
    fun invalidAttachmentsAndTextNeverReachTheLink() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val source = machine.state.value as MachineState.Connected
        val image = Attachment("i", AttachmentKind.IMAGE, "test", 0, "image/png")
        assertTrue(
            actions.start("p", "fake", "", attachments = listOf(image, image))
                is StartResult.Refused
        )
        assertTrue(
            actions.start("p", "fake", "🌊".repeat(100001), attachments = listOf(image))
                is StartResult.Refused
        )
        assertTrue(machine.calls("sessions.start").isEmpty())
        actions.write<Unit>(source) {
            assertTrue(send("s", "", Delivery.QUEUE, listOf(image, image)) is Failure)
            assertTrue(send("s", "🌊".repeat(100001), Delivery.STEER, listOf(image)) is Failure)
            assertTrue(send("s", "ok", attachments = listOf(image.copy(size = 5242881))) is Failure)
            null
        }
        assertTrue(machine.calls("sessions.send").isEmpty())
        machine.drop()
        machine.connect()
        assertTrue(actions.queue(source, "s") is Failure)
        assertTrue(machine.calls("sessions.queue").isEmpty())
    }

    private fun checkBinding(
        methodName: String,
        call: suspend SessionActions.Writes.() -> SessionResult<Unit>,
    ) = runTest {
        val machine = fake()
        val source = machine.state.value as MachineState.Connected
        var bound: MachineState.Connected? = null
        val link =
            object : MachineLink by machine {
                override suspend fun callOn(
                    connection: MachineState.Connected,
                    method: String,
                    params: JsonObject,
                ): JsonObject {
                    if (method == methodName) bound = connection
                    return machine.callOn(connection, method, params)
                }
            }
        testActions(link).write(source, call)
        assertSame(source, bound)
    }

    @Test
    fun startAndListCannotMoveToAnotherConnection() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val first = machine.state.value as MachineState.Connected
        machine.drop()
        machine.connect()
        assertTrue(actions.agents(first) is Failure)
        assertTrue(actions.start("p", "fake", "hello", connection = first) is StartResult.Refused)
        assertTrue(actions.start("p", "fake", "hello") { false } is StartResult.Refused)
        assertTrue(machine.calls("agents.list").isEmpty())
        assertTrue(machine.calls("sessions.start").isEmpty())
    }

    @Test
    fun startSendsOnlyAfterCreationAndActionsLeaveChangesToTheServer() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        val agent = actions.agents().success().single()
        assertEquals("fake", agent.id)
        assertEquals(AgentState.READY, agent.state)
        assertTrue(machine.calls("agents.list").single().isEmpty())
        val started =
            actions.start("p", agent.id, "hello", PermissionMode.AUTO) as StartResult.Started
        assertNull(started.sendFailure)
        val id = started.id
        assertEquals(
            listOf("sessions.start", "sessions.send"),
            machine.calls.takeLast(2).map { it.method },
        )
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("agent", "fake")
                put("mode", "auto")
            },
            machine.calls("sessions.start").single(),
        )
        assertEquals(
            buildJsonObject {
                put("session", id)
                put("text", "hello")
            },
            machine.calls("sessions.send").single(),
        )
        assertEquals(SessionState.WORKING, machine.session(id).state)
        assertEquals("session_busy", (actions.send(id, "again") as Failure).code)
        actions.stop(id).success()
        assertEquals(
            buildJsonObject { put("session", id) },
            machine.calls("sessions.stop").single(),
        )
        assertEquals(SessionState.STOPPED, machine.session(id).state)
        actions.setMode(id, PermissionMode.ACCEPT_EDITS).success()
        assertEquals(
            buildJsonObject {
                put("session", id)
                put("mode", "accept-edits")
            },
            machine.calls("sessions.setMode").single(),
        )
        assertEquals("accept-edits", machine.session(id).mode)
    }

    @Test
    fun startRefusedLostOrCreatedWithFailedSend() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        suspend fun start() = actions.start("p", "fake", "hi")
        machine.failNext("sessions.start", "future", "a".repeat(400))
        val refusal = start() as StartResult.Refused
        assertEquals(Failure("a".repeat(300), "future"), refusal.failure)
        assertTrue(machine.calls("sessions.send").isEmpty())
        machine.failNext("sessions.send", "internal", "Error")
        val started = start() as StartResult.Started
        assertEquals(Failure("Error", "internal"), started.sendFailure)
        assertEquals(started.id, machine.calls("sessions.send").single().string("session"))
        val gate = machine.hold("sessions.start")
        val lost = async { start() }
        settle()
        assertEquals(StartResult.Refused(Failure("A session is already starting.")), start())
        machine.drop()
        assertTrue(lost.await() is StartResult.Uncertain)
        assertEquals(Failure("Not connected to Demo."), actions.send("s", "hi"))
        assertTrue(start() is StartResult.Refused)
        gate.complete(Unit)
        machine.connect()
        settle()
        assertEquals(3, machine.calls("sessions.start").size)
        assertEquals(1, machine.calls("sessions.send").size)
    }

    @Test
    fun invalidTextNeverCallsEitherMethod() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        for (text in listOf("", " \t\n", "\uFEFF\u00A0", "😀".repeat(100001))) {
            assertTrue(actions.send("s", text) is Failure)
            assertTrue(actions.start("p", "fake", text) is StartResult.Refused)
        }
        assertTrue(machine.calls("sessions.start").isEmpty())
        assertTrue(machine.calls("sessions.send").isEmpty())
        actions.send("s", "😀".repeat(100000)).success()
    }

    @Test
    fun linkFailuresAreLocalAndDoNotUsePeerText() = runTest {
        val machine = fake()
        for (error in
            listOf(
                NotConnectedException(),
                ConnectionEndedException("echo"),
                CallException(CallFailure.TooManyWaiting),
                CallException(CallFailure.Ended(ConnectionEnd.Closed)),
            )) {
            val link =
                object : MachineLink by machine {
                    override suspend fun call(method: String, params: JsonObject): JsonObject =
                        throw error
                }
            val actions = testActions(link)
            val result = actions.agents() as Failure
            assertFalse(result.message.contains("echo"))
            assertEquals(
                error is ConnectionEndedException ||
                    error is CallException && error.failure is CallFailure.Ended,
                result.replyLost,
            )
        }
    }

    @Test
    fun answersRequireDetailsAndAnExplicitChoiceAndNeverShowAnEcho() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        machine.play("s", Turn.APPROVAL)
        val request = machine.summary()
        val allow = Answer.Approval("allow")
        assertTrue(actions.answer("s", request, allow) is Failure)
        actions.requestDetails("s", request).success()
        for (answer in listOf(Answer.Approval("later"), Answer.Dismiss, Answer.Trust(true))) {
            assertTrue(actions.answer("s", request, answer) is Failure)
        }
        assertTrue(machine.calls("sessions.answer").isEmpty())
        machine.failNext("sessions.answer", "request_closed", "allow")
        assertEquals(
            Failure("This request was already answered or has ended.", "request_closed"),
            actions.answer("s", request, allow),
        )
        machine.failNext("sessions.answer", "future", "allow")
        assertEquals(
            Failure("The answer could not be sent.", "future"),
            actions.answer("s", request, allow),
        )
        actions.answer("s", request, allow).success()
        assertEquals(
            buildJsonObject {
                put("session", "s")
                put("request", request.id)
                putJsonObject("answer") {
                    put("kind", "approval")
                    put("choice", "allow")
                }
            },
            machine.calls("sessions.answer").last(),
        )
        assertTrue(actions.answer("s", request, allow) is Failure)
        assertEquals(3, machine.calls("sessions.answer").size)
    }

    @Test
    fun anAnswerToAPausedProjectSaysSoInOurWordsAndIsTakenAfterwards() = runTest {
        val machine = fake()
        val actions = testActions(machine)
        machine.play("s", Turn.APPROVAL)
        val request = machine.summary()
        val allow = Answer.Approval("allow")
        actions.requestDetails("s", request).success()
        machine.failNext("sessions.answer", "project_paused", "allow is not taken")
        assertEquals(
            Failure("This project is paused. Resume it to go on.", "project_paused"),
            actions.answer("s", request, allow),
        )
        actions.answer("s", request, allow).success()
        val (refused, taken) = machine.calls("sessions.answer")
        assertEquals(refused, taken)
    }

    @Test
    fun questionLabelsAndWritingMustFitEveryQuestion() {
        val q =
            Question(
                "Which?",
                null,
                listOf(QuestionOption("a", null), QuestionOption("b", null)),
                false,
                false,
            )
        val details = RequestDetails.Questions(listOf(q))
        fun answer(vararg labels: String, written: String? = null) =
            Answer.Questions(listOf(QuestionAnswer(labels.toList(), written)))
        assertTrue(answer("a").matches(details))
        assertTrue(Answer.Dismiss.matches(details))
        assertFalse(Answer.Questions(emptyList()).matches(details))
        assertFalse(Answer.Questions(answer("a").answers + answer("b").answers).matches(details))
        for (invalid in
            listOf(answer(), answer("c"), answer("a", "b"), answer("a", written = "x"))) {
            assertFalse(invalid.matches(details))
        }
        val both = RequestDetails.Questions(listOf(q.copy(multiple = true, written = true)))
        assertTrue(answer("a", "b", written = "😀".repeat(10000)).matches(both))
        assertFalse(answer("a", "a").matches(both))
        assertFalse(answer(written = "").matches(both))
        assertFalse(answer(written = "x".repeat(10001)).matches(both))
    }

    @Test
    fun defaultWorkerRunsCallsAndTimelineReadsOffTheCallerThread() = runTest {
        val machine = fake()
        val caller = Thread.currentThread()
        val agents = machine.call("agents.list", buildJsonObject {})
        val page = machine.call("timeline.subscribe", buildJsonObject { put("session", "s") })
        val read = CompletableDeferred<Thread>()
        var listThread: Thread? = null
        val link =
            object : MachineLink by machine {
                override suspend fun call(method: String, params: JsonObject): JsonObject =
                    when (method) {
                        "agents.list" -> {
                            listThread = Thread.currentThread()
                            agents
                        }
                        "timeline.subscribe" -> {
                            read.complete(Thread.currentThread())
                            page
                        }
                        else -> buildJsonObject {}
                    }
            }
        val actions = SessionActions(link, { "Demo" }, backgroundScope)
        actions.agents().success()
        actions.open("s")
        assertFalse(read.await() === caller)
        assertFalse(listThread === caller)
    }

    @Test
    fun theFirstMessageCannotFollowAReconnectAfterCreation() = runTest {
        val machine = fake()
        val link =
            object : MachineLink by machine {
                override suspend fun callOn(
                    connection: MachineState.Connected,
                    method: String,
                    params: JsonObject,
                ): JsonObject {
                    val reply = machine.callOn(connection, method, params)
                    if (method == "sessions.start") {
                        machine.drop()
                        machine.connect()
                    }
                    return reply
                }
            }
        val result = testActions(link).start("p", "fake", "hello") as StartResult.Started
        assertTrue(machine.state.value is MachineState.Connected)
        assertEquals(Failure("Not connected to Demo."), result.sendFailure)
        assertEquals(1, machine.calls("sessions.start").size)
        assertTrue(machine.calls("sessions.send").isEmpty())
    }

    @Test
    fun aNullStartingModeIsOmitted() = runTest {
        val machine = fake()
        val result =
            testActions(machine).start("p", "fake", "hello", mode = null) as StartResult.Started
        assertNull(result.sendFailure)
        assertFalse("mode" in machine.calls("sessions.start").single())
    }

    @Test
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun stackWriteWaitsForTheReportBeyondTheOrdinaryWriteTimeout() = runTest {
        val machine = fake()
        val source = machine.state.value as MachineState.Connected
        val actions = testActions(machine)
        val destination = ForgeDestination("p", ForgeRepository("github", "o", "r"), "me")
        val plan = PullWrites.previewStackMerge.result(machine.forge.example("previewStackMerge"))
        val call = destination.mergeStack(plan.selected, plan)
        val report = machine.forge.example("mergeStack")
        machine.answers(call.method.name) { report }
        val gate = machine.stall(call.method.name)
        val result = async { actions.write(source) { forgeWrite(call) } }
        settle()
        testScheduler.advanceTimeBy(590_000)
        assertFalse(result.isCompleted)
        gate.complete(Unit)
        assertEquals(SessionResult.Success(call.method.result(report)), result.await())
        assertEquals(1, machine.calls(call.method.name).size)
    }

    @Test
    fun closedAndFullConnectionsRefuseBeforeDispatch() = runTest {
        val machine = fake()
        val source = machine.state.value as MachineState.Connected
        val frames = mutableListOf<ByteArray>()
        val client =
            io.github.wilsonwan.whaleshark.protocol.ClientConnection({ frames.add(it) }, "1")
        client.open()
        client.streamClosed()
        frames.clear()
        val destination =
            io.github.wilsonwan.whaleshark.protocol.ForgeDestination(
                "p",
                io.github.wilsonwan.whaleshark.protocol.ForgeRepository("github", "o", "r"),
                "me",
            )
        for (full in listOf(false, true)) {
            var bound = false
            val actions =
                testActions(
                    object : MachineLink by machine {
                        override suspend fun callOn(
                            connection: MachineState.Connected,
                            method: String,
                            params: JsonObject,
                        ): JsonObject {
                            assertSame(source, connection)
                            bound = true
                            if (full) throw CallException(CallFailure.TooManyWaiting)
                            return client.call(method, params)
                        }
                    }
                )
            val failure =
                actions.write(source) { forgeWrite(destination.comment(41, "One")) } as Failure
            assertTrue(bound)
            assertTrue(frames.isEmpty())
            assertFalse(failure.replyLost)
            assertTrue(failure.message.startsWith(if (full) "Too many calls" else "Not connected"))
        }
    }
}
