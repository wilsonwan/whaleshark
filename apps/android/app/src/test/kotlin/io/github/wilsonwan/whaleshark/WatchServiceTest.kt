package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.*
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.NoticeRequest
import io.github.wilsonwan.whaleshark.protocol.SessionNotice
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.watch.NoticeDelivery
import io.github.wilsonwan.whaleshark.watch.sessionData
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class WatchServiceTest : ShellFixture() {
    private val manager
        get() = app.getSystemService(NotificationManager::class.java)

    private val active
        get() = manager.activeNotifications

    private val owner
        get() = app.watch

    private var stops = 0

    private fun openExplanation() {
        tag("skip-notifications").assertDoesNotExist()
        awaitTag("session-s1")
        openSettings("notifications")
        awaitTag("request-notifications")
        tap("request-notifications")
        awaitTag("skip-notifications")
    }

    private fun grant() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        owner.refresh()
    }

    private fun promote(): Notification {
        lateinit var value: Notification
        owner.promote(
            false,
            { value = it },
            {
                manager.cancel(WATCH_ID)
                stops++
            },
        )
        return value
    }

    private fun session(state: String, id: String): JsonObject {
        val base = FakeMachine.session(id)
        val data =
            base.getValue("data").jsonObject +
                mapOf("state" to JsonPrimitive(state), "unread" to JsonPrimitive(true))
        return JsonObject(base + ("data" to JsonObject(data)))
    }

    private suspend fun FakeMachine.setState(state: String, id: String = "s1") {
        change(session(state, id))
        compose.waitForIdle()
        owner.refresh()
    }

    @Test
    fun permissionOnceCoalescingAndStopForThisRunOnly() = runTest {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val fake = openList()
        fake.setState("working")
        openExplanation()
        assertControls()
        tap("skip-notifications")
        owner.refresh()
        tag("skip-notifications").assertDoesNotExist()
        assertEquals(0, app.watchStarts)
        grant()
        owner.refresh()
        owner.visibility(false)
        assertEquals(1, app.watchStarts)
        val ongoing = promote()
        val token = shadowOf(ongoing.actions.single().actionIntent).savedIntent.identifier
        owner.stop("wrong")
        assertTrue(owner.running)
        owner.stop(token)
        owner.refresh()
        assertEquals(1, stops)
        assertEquals(1, app.watchStarts)
        owner.visibility(true)
        assertEquals(2, app.watchStarts)
        promote()
        owner.stop(token)
        assertTrue(owner.running)
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        owner.refresh()
        assertEquals(2, stops)
        tag("allow-notifications").assertDoesNotExist()
    }

    @Test
    fun refusedStartsAndPromotionsAreThrottled() = runTest {
        grant()
        app.refuse = true
        val fake = openList()
        fake.setState("working")
        assertEquals(1, app.watchStarts)
        assertFalse(owner.running)
        assertEquals("background", active.single().notification.channelId)
        manager.cancelAll()
        owner.visibility(false)
        owner.refresh()
        assertEquals(1, app.watchStarts)
        app.refuse = false
        app.elapsed = 3599999
        owner.visibility(true)
        owner.promote(
            false,
            { throw ForegroundServiceStartNotAllowedException("test") },
            { stops++ },
        )
        assertEquals(1, stops)
        assertTrue(active.isEmpty())
        app.elapsed++
        app.refuse = true
        owner.visibility(false)
        owner.visibility(true)
        assertEquals(3, app.watchStarts)
        assertEquals(1, active.size)
    }

    @Test
    fun finalEventDrainsAndOngoingUpdatesAreSpaced() = runTest {
        grant()
        val fake = openList()
        fake.setState("working")
        val ongoing = promote()
        assertEquals("New session", ongoing.extras.getCharSequence(Notification.EXTRA_TITLE))
        app.elapsed = 4999
        fake.setState("working", "s2")
        assertTrue(active.isEmpty())
        app.elapsed++
        owner.refresh()
        assertEquals(
            "2 sessions running",
            active.single().notification.extras.getCharSequence(Notification.EXTRA_TITLE),
        )
        fake.setState("done", "s2")
        fake.setState("done")
        assertTrue(owner.running)
        assertFalse(active.any { it.id == 1 })
        fake.notifySession(notice("3", session = "s1"))
        testScheduler.runCurrent()
        compose.waitForIdle()
        owner.refresh()
        assertEquals(1, active.count { it.id == 1 })
        assertEquals(1, stops)
    }

    @Test
    fun aTapOpensTheLastKnownSessionOfAComputerThatIsOff() = runTest {
        val fake = openList()
        fake.disconnect(MachineState.Reconnecting(Long.MAX_VALUE, "No route"))
        owner.tap(Opening(NoticeDestination("m", "s1")))
        awaitTag("conversation")
        compose.onNodeWithText("Opening the session…").assertDoesNotExist()
    }

    @Test
    fun aTapSaysThatAnUnknownSessionCannotBeOpenedWhileItsComputerIsOff() = runTest {
        val fake = openList()
        fake.disconnect(MachineState.Connecting(person = false))
        owner.tap(Opening(NoticeDestination("m", "new")))
        compose.onNodeWithText("Opening the session…").assertExists()
        fake.disconnect(MachineState.Reconnecting(Long.MAX_VALUE, "No route"))
        compose
            .onNodeWithText("office cannot be reached, so this session cannot be opened.")
            .assertExists()
        compose.onNodeWithText("Opening the session…").assertDoesNotExist()
    }

    @Test
    fun aSessionWithANoticeOfItsOwnIsNotInTheLastingOne() = runTest {
        grant()
        val fake = openList()
        fake.setState("working")
        fake.setState("working", "s2")
        promote()
        val base = FakeMachine.session("s2")
        val data = buildJsonObject {
            base.getValue("data").jsonObject.forEach { (k, v) -> put(k, v) }
            put("state", "needs-you")
            put("unread", true)
            putJsonObject("request") {
                put("kind", "question")
                put("id", "r")
                put("seq", 1)
                put("at", 1)
            }
        }
        fake.change(JsonObject(base + ("data" to data)))
        fun lasting() =
            active
                .single { it.id == WATCH_ID }
                .notification
                .extras
                .getCharSequence(Notification.EXTRA_TITLE)
        fake.notifySession(notice("9", "needs-you", "s2"))
        testScheduler.runCurrent()
        compose.waitForIdle()
        owner.refresh()
        val own = active.single { it.id == 1 }.notification
        assertEquals("New session", lasting())
        owner.notices.dismiss(shadowOf(own.deleteIntent).savedIntent.identifier)
        owner.refresh()
        assertEquals("2 sessions, one needs you", lasting())
    }

    @Test
    fun tapOpensAnArchivedSessionOutsideTheDirectory() = runTest {
        val archived =
            FakeMachine.session("old").sessionData {
                put("archivedAt", 1)
                put("state", "done")
            }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), archived),
            )
        openList(fake)
        assertNull(fake.directory.snapshot.value.sessionData("old"))
        owner.tap(Opening(NoticeDestination("m", "old")))
        flush()
        loaded("timeline")
        assertTrue("timeline.subscribe old" in fake.timelineCalls())
        assertEquals(1L, fake.directory.snapshot.value.sessionData("old")?.archivedAt)
    }

    @Test
    fun verifiedNavigationWaitsForCurrentDirectoryAndSurvivesRotation() = runTest {
        grant()
        val fake = openList()
        fake.setState("done")
        val key = NoticeDestination("m", "s1")
        val directory = fake.directory.snapshot.value
        owner.notices.show(
            "m",
            "office",
            directory,
            SessionNotice("1", "s1", "finished", null, 1),
            NoticeDelivery.ALERT,
            null,
        )
        val tap = shadowOf(active.single { it.id == 1 }.notification.contentIntent).savedIntent
        assertEquals(key, tap.opening()?.target)
        assertNull(
            Intent(app, MainActivity::class.java).putExtras(checkNotNull(tap.extras)).opening()
        )
        owner.tap(checkNotNull(tap.opening()))
        compose.waitForIdle()
        testScheduler.runCurrent()
        awaitTag("timeline")
        assertTrue(active.isEmpty())
        compose.activityRule.scenario.recreate()
        awaitTag("timeline")
        testScheduler.runCurrent()
        assertEquals(1, fake.calls.count { it.method == "sessions.markRead" })
        tap("back")
        awaitTag("session-s1")
        owner.tap(Opening(NoticeDestination("m", "missing")))
        flush()
        compose.onNodeWithText("This session is no longer on office.").assertIsDisplayed()
        owner.tap(Opening(NoticeDestination("gone", "s1")))
        awaitTag("search")
    }

    @Test
    fun turningPreviewsOnRestoresApprovalButtons() = runTest {
        grant()
        val fake = openList()
        val files = WatchFiles(app.noBackupFilesDir, 0)
        fun approval() = active.single { it.id == 1 }.notification
        val release = CountDownLatch(1)
        val main = Thread.currentThread()
        app.pauseStorage = {
            if (Thread.currentThread() !== main) check(release.await(30, TimeUnit.SECONDS))
        }
        try {
            owner.updateSetup { copy(asks = false) }
            compose.waitUntil(10000) { !files.setup().asks }
            showApproval(fake)
            compose.waitForIdle()
            assertTrue(approval().actions.isNullOrEmpty())
            owner.updateSetup { copy(asks = true) }
            assertFalse(owner.asks)
        } finally {
            app.pauseStorage = null
            release.countDown()
        }
        compose.waitUntil(10000) { owner.asks }
        testScheduler.runCurrent()
        assertFalse(approval().actions.isNullOrEmpty())
    }

    private suspend fun TestScope.showApproval(fake: FakeMachine) {
        fake.play("s1", Turn.APPROVAL)
        testScheduler.runCurrent()
        val snapshot = fake.directory.snapshot.value
        val request = checkNotNull(snapshot.sessionData("s1")?.request)
        owner.notices.show(
            "m",
            "office",
            snapshot,
            SessionNotice("1", "s1", "needs-you", NoticeRequest(request.id, request.kind), 1),
            NoticeDelivery.ALERT,
            null,
        )
        owner.refresh()
        testScheduler.runCurrent()
    }

    private suspend fun TestScope.answerWhileAnotherSessionRuns(): FakeMachine {
        grant()
        val fake = openList()
        fake.setState("working", "s2")
        promote()
        showApproval(fake)
        val notice = active.single { it.id == 1 }.notification
        owner.notices.answer(shadowOf(notice.actions.first().actionIntent).savedIntent)
        testScheduler.runCurrent()
        return fake
    }

    @Test
    fun hidingAStepDuringAnOutageKeepsTheResultDeadline() = runTest {
        val fake = answerWhileAnotherSessionRuns()
        val row = FakeMachine.session("s1")
        val data = buildJsonObject {
            row.getValue("data").jsonObject.forEach { (k, v) -> put(k, v) }
            put("state", "working")
            putJsonObject("line") {
                put("kind", "step")
                put("text", "Editing a file")
            }
        }
        fake.change(JsonObject(row + ("data" to data)))
        testScheduler.runCurrent()
        owner.refresh()
        fun text() =
            active
                .single { it.id == 1 }
                .notification
                .extras
                .getCharSequence(Notification.EXTRA_TEXT)
        assertEquals("Editing a file", text())
        fake.setState("idle")
        fake.disconnect(MachineState.Reconnecting(Long.MAX_VALUE, "No route"))
        app.elapsed = 4_999
        owner.refresh()
        assertEquals(5_000L, owner.notices.due)
        owner.updateSetup { copy(asks = false) }
        assertEquals("Working", text())
        assertEquals(5_000L, owner.notices.due)
        app.elapsed++
        owner.refresh()
        assertFalse(active.any { it.id == 1 })
    }

    @Test
    fun waitingForAResultEndsDuringAnOutageWhileAnotherSessionRuns() = runTest {
        val fake = answerWhileAnotherSessionRuns()
        fake.setState("idle")
        assertEquals(5_000L, owner.notices.due)
        fake.disconnect(MachineState.Reconnecting(Long.MAX_VALUE, "No route"))
        app.elapsed = 4_999
        owner.refresh()
        assertEquals(5_000L, owner.notices.due)
        app.elapsed++
        owner.refresh()
        assertTrue(owner.running)
        assertNull(owner.notices.due)
        assertFalse(active.any { it.id == 1 })
    }

    @Test
    fun outageTerminalStatesAndFreshConnection() = runTest {
        grant()
        val fake = openList()
        fake.setState("working")
        promote()
        fake.disconnect(MachineState.Reconnecting(10, "private"))
        owner.refresh()
        app.elapsed = 3599999
        owner.refresh()
        assertTrue(owner.running)
        app.elapsed++
        owner.refresh()
        assertFalse(owner.running)
        assertTrue(
            active
                .single()
                .notification
                .extras
                .getCharSequence(Notification.EXTRA_TEXT)
                .toString()
                .contains("an hour")
        )
        for (state in
            listOf(
                MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded),
                MachineState.Incompatible(AppInfo("app", "1"), 2),
                MachineState.NotInstalled(NotInstalledReason.Missing, 0),
            )) {
            fake.connect()
            owner.refresh()
            assertTrue(active.isEmpty())
            promote()
            fake.disconnect(state)
            owner.refresh()
            assertFalse(owner.running)
            assertTrue(
                active
                    .single()
                    .notification
                    .extras
                    .getCharSequence(Notification.EXTRA_TEXT)
                    .toString()
                    .contains(state.status().words)
            )
        }
        shell.machines.value = emptyList()
        compose.waitForIdle()
        assertTrue(active.isEmpty())
    }

    @Test fun restoredWatchAlertsOnceWhenDirectoryArrivesFirst() = restoredResult("finished", true)

    @Test fun restoredWatchAlertsOnceForFailure() = restoredResult("failed", false)

    @Test fun restoredWatchSkipsEarlierFinishWithoutFirstReply() = restoredWorking(false)

    @Test fun restoredWatchAlertsForNewFinishAfterFirstReply() = restoredWorking(true)

    private fun restoredWorking(firstReply: Boolean) = runTest {
        val original = workingMachine()
        original.standing.add(notice("1", session = "s1"))
        if (!firstReply) original.hold("notifications.subscribe")
        val fake = workingMachine()
        fake.standing.add(notice(if (firstReply) "2" else "1", session = "s1"))
        restart(original, fake) {
            assertEquals(if (firstReply) listOf("2") else emptyList(), alertIds())
            assertTrue(it.running)
        }
    }

    private fun alertIds() =
        active.filter { it.id == 1 }.map { it.notification.extras.getString("id") }.sortedBy { it }

    @Test
    fun restoredWatchWaitsForLiveFinishAfterSubscriptionSnapshot() = runTest {
        val fake = workingMachine(session("done", "s2"))
        fake.standing.add(notice("2", session = "s2"))
        val reply = fake.hold("notifications.subscribe")
        restart(workingMachine(session("working", "s2")), fake) { watch ->
            fake.setState("done")
            watch.refresh()
            reply.complete(Unit)
            testScheduler.runCurrent()
            compose.waitForIdle()
            watch.refresh()
            assertEquals(listOf("2"), alertIds())
            assertTrue(watch.running)
            fake.notifySession(notice("1", session = "s1"))
            testScheduler.runCurrent()
            compose.waitForIdle()
            watch.refresh()
            assertEquals(listOf("1", "2"), alertIds())
            assertEquals(1, stops)
        }
    }

    private fun TestScope.workingMachine(vararg others: JsonObject) =
        FakeMachine(
            backgroundScope,
            listOf(FakeMachine.project(), session("working", "s1"), *others),
        )

    private fun restoredResult(cause: String, directoryFirst: Boolean) = runTest {
        val original = workingMachine(session("working", "s3"))
        val earlier = notice("3", session = "s3")
        original.standing.add(earlier)
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    session(if (cause == "failed") "error" else "done", "s1"),
                    session("done", "s2"),
                    session("done", "s3"),
                ),
            )
        fake.standing.add(notice("1", cause, "s1"))
        fake.standing.add(notice("2", session = "s2"))
        fake.standing.add(earlier)
        val reply = if (directoryFirst) fake.hold("notifications.subscribe") else null
        restart(original, fake) { watch ->
            if (reply != null) {
                assertTrue(watch.running)
                reply.complete(Unit)
                testScheduler.runCurrent()
                compose.waitForIdle()
                watch.refresh()
            }
            assertEquals(listOf("1"), alertIds())
            assertEquals(1, stops)
        }
    }

    private suspend fun TestScope.restart(
        original: FakeMachine,
        fake: FakeMachine,
        check: suspend (WatchOwner) -> Unit,
    ) {
        grant()
        openList(original)
        testScheduler.runCurrent()
        compose.waitForIdle()
        promote()
        compose.waitUntil(10000) { app.noBackupFilesDir.resolve("watch-links").exists() }
        supply(fake)
        val fresh = ScriptedApp()
        fresh.handshake = CompletableDeferred()
        fresh.restartWith(app)
        try {
            fresh.watch.promote(true, {}, { stops++ })
            compose.waitUntil(10000) {
                shadowOf(android.os.Looper.getMainLooper()).idle()
                fresh.shell.machines.value?.singleOrNull()?.connection?.state?.value is
                    MachineState.Connecting
            }
            fake.connect()
            testScheduler.runCurrent()
            compose.waitForIdle()
            fresh.watch.refresh()
            check(fresh.watch)
        } finally {
            fresh.onTerminate()
        }
    }

    @Test
    fun stickyRestartWaitsForLoadAndBothPendingDirectories() = runTest {
        grant()
        owner.visibility(false)
        app.engine.connections.appHidden()
        app.handshake = CompletableDeferred()
        shell.machines.value = null
        app.elapsed = 3600000
        val files = WatchFiles(app.noBackupFilesDir, 0)
        files.save(mapOf("one" to null, "two" to 1000L, "gone" to null))
        val service = org.robolectric.Robolectric.buildService(WatchService::class.java).create()
        assertEquals(android.app.Service.START_STICKY, service.get().onStartCommand(null, 0, 1))
        assertTrue(owner.running)
        val fakes = listOf("one", "two").associateWith { FakeMachine(backgroundScope) }
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
            )
        }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
            )
        shell.load()
        compose.waitUntil(10000) {
            shell.machines.value!!.all { it.connection?.state?.value is MachineState.Connecting }
        }
        assertTrue(owner.running)
        fakes.getValue("one").connect()
        owner.refresh()
        assertTrue(owner.running)
        app.elapsed += 1000
        owner.refresh()
        assertFalse(owner.running)
        assertEquals("background", active.single { it.id == 4 }.notification.channelId)
        compose.waitUntil(10000) { !java.io.File(app.noBackupFilesDir, "watch-links").exists() }
        service.destroy()
    }

    @Test
    fun grantReconcilesOnlyThePendingRequestAndScreenSuppressesLiveTurns() = runTest {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val fake = openList()
        val base = FakeMachine.session("s1")
        val data = buildJsonObject {
            base.getValue("data").jsonObject.forEach { (k, v) -> put(k, v) }
            put("state", "needs-you")
            put("unread", true)
            putJsonObject("request") {
                put("kind", "question")
                put("id", "r")
                put("seq", 1)
                put("at", 1)
            }
        }
        fake.change(JsonObject(base + ("data" to data)))
        openExplanation()
        tap("skip-notifications")
        fake.notifySession(notice("1", "needs-you", "s1"))
        testScheduler.runCurrent()
        assertTrue(active.isEmpty())
        grant()
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertEquals(2, fake.calls.count { it.method == "notifications.subscribe" })
        assertEquals(1, active.count { it.id == 1 })
        owner.screen(NoticeDestination("m", "s1"))
        fake.notifySession(notice("2", session = "s1"))
        testScheduler.runCurrent()
        assertTrue(active.isEmpty())
        owner.visibility(false)
        fake.notifySession(notice("3", session = "s1"))
        testScheduler.runCurrent()
        assertEquals(1, active.count { it.id == 1 })
    }

    @Test
    fun refusalPersistsAndRestartWithoutPermissionClearsOnlyTheLinks() = runTest {
        grant()
        val fake = openList()
        app.refuse = true
        fake.setState("working")
        val folder = app.noBackupFilesDir
        val files = WatchFiles(folder, 0)
        compose.waitUntil(10000) { java.io.File(folder, "watch-settings").exists() }
        val refused = files.flags(0).refused
        assertTrue(refused > 0)
        files.save(mapOf("m" to null))
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        owner.promote(true, {}, { stops++ })
        assertFalse(owner.running)
        assertEquals(1, stops)
        compose.waitUntil(10000) { !java.io.File(folder, "watch-links").exists() }
        assertEquals(refused, files.flags(0).refused)
    }

    @Test
    fun hiddenSettlementExpiresOnNextEventAndSnoozingSkipsTheWait() = runTest {
        grant()
        val fake = openList()
        fake.setState("working")
        promote()
        owner.visibility(false)
        fake.setState("done")
        app.elapsed = 29999
        owner.refresh()
        assertTrue(owner.running)
        app.elapsed++
        fake.setState("done", "s2")
        assertFalse(owner.running)
        fake.setState("working")
        assertEquals(2, app.watchStarts)
        promote()
        val base = FakeMachine.session("s1")
        val data =
            base.getValue("data").jsonObject +
                mapOf(
                    "state" to JsonPrimitive("working"),
                    "snoozedUntil" to JsonPrimitive(9007199254740991L),
                )
        fake.change(JsonObject(base + ("data" to JsonObject(data))))
        owner.refresh()
        assertFalse(owner.running)
    }

    private suspend fun TestScope.workingWithHeldReply(
        failure: Boolean
    ): Pair<FakeMachine, CompletableDeferred<Unit>> {
        grant()
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.connect()
        fake.standing.add(notice("1", session = "s1"))
        val reply = fake.hold("notifications.subscribe")
        if (failure) fake.failNext("notifications.subscribe", "unknown_method", "unsupported")
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        assertEquals(1, fake.calls.count { it.method == "notifications.subscribe" })
        fake.setState("working")
        promote()
        assertTrue(owner.running)
        return fake to reply
    }

    @Test
    fun previousStandingFinishCannotReleaseTheCurrentTurn() = runTest {
        val (fake, reply) = workingWithHeldReply(false)
        fake.setState("done")
        assertTrue(owner.running)
        reply.complete(Unit)
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertTrue(owner.running)
        assertFalse(active.any { it.id == 1 })
        fake.notifySession(notice("2", session = "s1"))
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertEquals("2", active.single { it.id == 1 }.notification.extras.getString("id"))
        assertEquals(1, stops)
    }

    @Test
    fun failedSubscriptionReleasesHoldUntilFreshConnection() = runTest {
        val (fake, reply) = workingWithHeldReply(true)
        reply.complete(Unit)
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertFalse(owner.running)
        assertEquals(1, stops)
        fake.setState("working")
        assertEquals(1, app.watchStarts)
        fake.drop()
        fake.connect()
        owner.refresh()
        assertEquals(2, app.watchStarts)
    }

    @Test
    fun passingSnoozeJoinsAtMinuteCheck() = runTest {
        grant()
        val fake = openList()
        app.watchWall = 1000
        val base = FakeMachine.session("s1")
        val data =
            base.getValue("data").jsonObject +
                mapOf("state" to JsonPrimitive("working"), "snoozedUntil" to JsonPrimitive(61000))
        fake.change(JsonObject(base + ("data" to JsonObject(data))))
        testScheduler.runCurrent()
        compose.waitForIdle()
        owner.refresh()
        val main = shadowOf(android.os.Looper.getMainLooper())
        app.elapsed = 59999
        app.watchWall = 60999
        main.idleFor(java.time.Duration.ofMillis(59999))
        assertEquals(0, app.watchStarts)
        app.elapsed++
        app.watchWall = 61000
        main.idleFor(java.time.Duration.ofMillis(1))
        assertEquals(1, app.watchStarts)
    }

    @Test
    fun readWhileAwayClearsNoticeOnReconnect() = runTest {
        grant()
        val fake = openList()
        fake.setState("done")
        fake.notifySession(notice("1", session = "s1"))
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertEquals(1, active.count { it.id == 1 })
        val scenario = compose.activityRule.scenario
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        fake.drop()
        fake.change(FakeMachine.session("s1"))
        testScheduler.runCurrent()
        assertEquals(1, active.count { it.id == 1 })
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED)
        fake.connect()
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertTrue(active.isEmpty())
    }

    @Test
    fun coveredConversationAlertsUntilUncovered() = runTest {
        grant()
        val fake = openList()
        tap("session-s1")
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
        tap("menu-New session")
        tap("session-files")
        compose.waitForIdle()
        testScheduler.runCurrent()
        awaitTag("entry-0")
        fake.setState("done")
        fake.notifySession(notice("1", session = "s1"))
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertEquals(1, active.count { it.id == 1 })
        tap("back")
        awaitTag("conversation")
        assertTrue(active.isEmpty())
    }

    @Test
    fun permissionPromptStaysDismissedAcrossProcessRecreation() = runTest {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val fake = openList()
        fake.setState("working")
        openExplanation()
        tap("skip-notifications")
        compose.activityRule.scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED)
        val fresh = ScriptedApp()
        fresh.restartWith(app)
        try {
            fresh.watch.visibility(true)
            compose.waitUntil(10000) {
                shadowOf(android.os.Looper.getMainLooper()).idle()
                fresh.watch.settingsLoaded && fresh.shell.machines.value != null
            }
            assertEquals(1, fresh.shell.machines.value!!.size)
            assertFalse(fresh.watch.explain.value)
            shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
            fresh.watch.refresh()
            assertEquals(1, fresh.watchStarts)
        } finally {
            fresh.onTerminate()
        }
    }
}
