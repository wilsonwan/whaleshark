package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.*
import android.content.Intent
import android.os.Bundle
import android.service.notification.StatusBarNotification
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.watch.*
import java.util.Base64
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowNotificationManager

/** Android lists a notification only some time after it was posted. */
@Implements(NotificationManager::class)
class LateNotifications : ShadowNotificationManager() {
    @Implementation
    override fun getActiveNotifications(): Array<StatusBarNotification> =
        if (late) emptyArray() else super.getActiveNotifications()

    companion object {
        var late = false
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class NoticeAnswersTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val manager
        get() = app.getSystemService(NotificationManager::class.java)

    private val lock
        get() = shadowOf(app.getSystemService(KeyguardManager::class.java))

    private lateinit var notices: Notices
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private var saved = true
    private val answers
        get() = fake.params("sessions.answer")

    private val snapshot
        get() = fake.directory.snapshot.value

    private suspend fun TestScope.open(
        count: Int = 1,
        main: ComposerRulesTest.PausableWorker? = null,
        prepare: FakeMachine.() -> Unit = {},
    ) {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        notices = app.watch.notices
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project()) + (1..count).map { FakeMachine.session("s$it") },
            )
        fake.prepare()
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine =
            MachineSessions(
                fake,
                "m",
                if (main == null) backgroundScope else backgroundScope + main,
                MutableStateFlow(null),
                worker,
            )
        testScheduler.runCurrent()
    }

    private fun refresh() {
        notices.reconcile("m", snapshot)
        notices.follow("m", machine) { saved }
    }

    private fun post(id: String = "s1", serial: String = id) {
        val summary = checkNotNull(snapshot.sessionData(id)?.request)
        notices.show(
            "m",
            "name",
            snapshot,
            SessionNotice(serial, id, "needs-you", NoticeRequest(summary.id, summary.kind), 1),
            NoticeDelivery.ALERT,
            null,
        )
        refresh()
    }

    private suspend fun TestScope.ask(turn: Turn = Turn.APPROVAL, id: String = "s1") {
        fake.play(id, turn)
        testScheduler.runCurrent()
        post(id)
        testScheduler.runCurrent()
    }

    private fun notice(id: String = "s1") =
        manager.activeNotifications.single { it.tag == NoticeDestination("m", id).tag }.notification

    private fun intent(index: Int = 0, id: String = "s1") =
        Intent(shadowOf(notice(id).actions[index].actionIntent).savedIntent)

    private fun text(id: String = "s1") =
        notice(id).extras.getCharSequence(Notification.EXTRA_TEXT).toString()

    private fun reply(value: String): Intent {
        val inputs = notice().actions.single().remoteInputs
        return intent().also {
            RemoteInput.addResultsToIntent(
                inputs,
                it,
                Bundle().apply { putCharSequence(inputs.single().resultKey, value) },
            )
        }
    }

    private fun checkPrivacy(n: Notification) {
        assertEquals(Notification.VISIBILITY_PRIVATE, n.visibility)
        assertFalse(n.allowSystemGeneratedContextualActions)
        assertTrue(n.publicVersion.actions.isNullOrEmpty())
        assertEquals(
            "A session needs you",
            n.publicVersion.extras.getCharSequence(Notification.EXTRA_TEXT),
        )
        assertNotNull(n.contentIntent)
        for (action in n.actions.orEmpty()) {
            assertTrue(action.isAuthenticationRequired)
            assertFalse(action.allowGeneratedReplies)
            val pending = shadowOf(action.actionIntent)
            assertEquals(WatchService::class.java.name, pending.savedIntent.component?.className)
            assertTrue(action.actionIntent.isForegroundService)
            assertEquals(16, Base64.getUrlDecoder().decode(pending.savedIntent.identifier).size)
            val flag =
                if (action.title == "Reply") PendingIntent.FLAG_MUTABLE
                else PendingIntent.FLAG_IMMUTABLE
            assertEquals(PendingIntent.FLAG_ONE_SHOT or flag, pending.flags)
        }
    }

    @Test
    fun aFailedReadRetriesOnTheSameConnectionUntilDismissedOrAnswered() = runTest {
        open(2)
        fake.failNext("timeline.fetch", "internal", "try later")
        ask()
        assertTrue(notice().actions.isNullOrEmpty())
        refresh()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("timeline.fetch").size)
        kotlinx.coroutines.delay(1001)
        assertEquals(2, notice().actions?.size)
        fake.failNext("timeline.fetch", "internal", "try later")
        ask(id = "s2")
        notices.dismiss(notice("s2").extras.getString("token"))
        kotlinx.coroutines.delay(31000)
        assertEquals(3, fake.params("timeline.fetch").size)
    }

    @Test
    fun privateOneShotActionsRejectAlterationsReplayAndSiblings() = runTest {
        open(2)
        ask()
        ask(id = "s2")
        checkPrivacy(notice())
        assertEquals("Run this command? pnpm test", text())
        assertEquals("pnpm test", notice().extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
        assertFalse(
            manager.activeNotifications
                .single { it.id == 3 }
                .notification
                .extras
                .toString()
                .contains("pnpm")
        )
        val allow = intent()
        val deny = intent(1)
        assertNotEquals(allow.identifier, deny.identifier)
        for ((field, value) in
            listOf(
                "machine" to "other",
                "session" to "s2",
                "choice" to "deny",
                "choice" to "missing",
                "request" to "closed",
            )) notices.answer(Intent(allow).putExtra(field, value))
        notices.answer(Intent(allow).setIdentifier("x".repeat(22)))
        notices.answer(Intent(allow).setAction("DENY"))
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertEquals(allow.identifier, intent().identifier)
        notices.answer(allow)
        assertEquals("Sending…", text())
        assertTrue(notice().actions.isNullOrEmpty())
        checkPrivacy(notice())
        notices.answer(deny)
        notices.answer(allow)
        notices.answer(intent(1, "s2"))
        testScheduler.runCurrent()
        assertEquals(
            listOf("allow", "deny"),
            answers.map {
                it.getValue("answer").jsonObject.getValue("choice").jsonPrimitive.content
            },
        )
        for (id in listOf("s1", "s2")) assertEquals("Working", text(id))
        assertTrue(fake.params("timeline.subscribe").isEmpty())
    }

    private suspend fun TestScope.says(line: JsonObject) {
        val session = fake.directory.snapshot.value.sessionData("s1")!!
        fake.change(
            FakeMachine.session("s1").sessionData {
                put("state", "needs-you")
                put("unread", true)
                put("line", line)
                putJsonObject("request") {
                    val request = session.request!!
                    put("id", request.id)
                    put("kind", request.kind)
                    put("at", request.at)
                    put("seq", request.seq)
                }
            }
        )
        testScheduler.runCurrent()
        refresh()
        testScheduler.runCurrent()
    }

    @Test
    fun severalFilesAreNamedTogetherAndAnsweredOnlyOnTheirCard() = runTest {
        open()
        ask()
        val allow = intent()
        says(
            buildJsonObject {
                put("kind", "request")
                put("text", "Read 2 files?")
                put("files", 2)
            }
        )
        assertEquals("Read 2 files?", text())
        assertTrue(notice().actions.isNullOrEmpty())
        notices.answer(allow)
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())

        says(
            buildJsonObject {
                put("kind", "request")
                put("text", "Run this command? pnpm test")
            }
        )
        assertEquals("Run this command? pnpm test", text())
        assertEquals(2, notice().actions.size)
    }

    @Test
    fun intentBoundsCountMachineUnitsAndIdentifierPoints() = runTest {
        open()
        ask()
        val whale = "🐳"
        for ((field, limit) in
            mapOf("machine" to 64, "session" to 200, "request" to 64, "choice" to 64)) {
            assertNotNull(intent().putExtra(field, whale.repeat(limit)).answerDestination())
            assertNull(intent().putExtra(field, whale.repeat(limit) + "!").answerDestination())
            assertNull(intent().putExtra(field, "").answerDestination())
            assertNull(intent().putExtra(field, 1).answerDestination())
        }
        assertNull(intent().setIdentifier("x".repeat(23)).answerDestination())
        assertNull(intent().setAction("longer").answerDestination())
    }

    @Test
    fun bothLockChecksDiscardInputAndIssueFreshButtons() = runTest {
        open(3)
        ask(Turn.QUESTION)
        ask(id = "s2")
        ask(id = "s3")
        checkPrivacy(notice())
        assertEquals("Your answer", notice().actions.single().remoteInputs.single().label)
        for (n in 1..3) {
            val id = "s$n"
            fun tap() = if (n == 1) reply("private answer") else intent(n - 2, id)
            val first = tap()
            lock.setIsDeviceLocked(true)
            notices.answer(first)
            assertEquals("Unlock your phone to answer.", text(id))
            assertNotEquals(first.identifier, tap().identifier)
            checkPrivacy(notice(id))
            lock.setIsDeviceLocked(false)
            worker.paused = true
            notices.answer(first)
            val second = tap()
            notices.answer(second)
            testScheduler.runCurrent()
            assertEquals("Sending…", text(id))
            lock.setIsDeviceLocked(true)
            worker.resume()
            testScheduler.runCurrent()
            assertEquals("Unlock your phone to answer.", text(id))
            assertNotEquals(second.identifier, tap().identifier)
            assertFalse(notice(id).extras.toString().contains("private answer"))
        }
        assertTrue(answers.isEmpty())
        assertEquals(0, machine.drafts.answers.writtenCount("m"))
    }

    @Test
    fun lockingBeforeDisconnectDiscardsAPendingReply() = runTest {
        open()
        ask(Turn.QUESTION)
        worker.paused = true
        notices.answer(reply("private answer"))
        assertEquals("Sending…", text())
        lock.setIsDeviceLocked(true)
        fake.drop()
        refresh()
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(0, machine.drafts.answers.writtenCount("m"))
        assertTrue(answers.isEmpty())
    }

    @Test
    fun aDisconnectedReplyWaitsForManualRetry() = runTest {
        open()
        ask(Turn.QUESTION)
        val value = " private answer "
        worker.paused = true
        notices.answer(reply(value))
        assertEquals("Sending…", text())
        fake.drop()
        refresh()
        worker.resume()
        retryAfterReconnect(value)
    }

    @Test
    fun replyDeliveredAfterDisconnectBeforeRefresh() = runTest {
        deliverOffline(refreshFirst = false)
    }

    @Test
    fun replyDeliveredAfterDisconnectAndRefresh() = runTest {
        deliverOffline(refreshFirst = true)
    }

    @Test
    fun replyDeliveredOfflineStillRequiresAnUnlockedPhoneAndValidText() = runTest {
        open()
        ask(Turn.QUESTION)
        for (value in listOf("locked", " ", "x".repeat(10001))) {
            val action = reply(value)
            fake.drop()
            refresh()
            lock.setIsDeviceLocked(value == "locked")
            notices.answer(action)
            lock.setIsDeviceLocked(false)
            assertTrue(notice().actions.isNullOrEmpty())
            assertEquals(0, machine.drafts.answers.writtenCount("m"))
            fake.connect()
            testScheduler.runCurrent()
            refresh()
            testScheduler.runCurrent()
        }
        val value = " private answer "
        val action = reply(value)
        fake.drop()
        refresh()
        notices.answer(action)
        retryAfterReconnect(value)
    }

    private suspend fun TestScope.deliverOffline(refreshFirst: Boolean) {
        open()
        ask(Turn.QUESTION)
        val value = " private answer "
        val action = reply(value)
        fake.drop()
        if (refreshFirst) refresh()
        notices.answer(action)
        refresh()
        assertTrue(notice().actions.isNullOrEmpty())
        retryAfterReconnect(value)
    }

    private suspend fun TestScope.retryAfterReconnect(value: String) {
        testScheduler.runCurrent()
        assertFalse(notice().extras.toString().contains(value))
        fake.connect()
        testScheduler.runCurrent()
        refresh()
        testScheduler.runCurrent()
        checkPrivacy(notice())
        assertFalse(notice().extras.toString().contains(value))
        machine.selected.value = "s1"
        testScheduler.runCurrent()
        val request = checkNotNull(machine.composer?.request)
        assertEquals(value, request.responses.single().written.text)
        assertTrue(answers.isEmpty())
        request.answer(
            checkNotNull(machine.connection),
            Answer.Questions(request.responses.map { it.answer() }),
        )
        testScheduler.runCurrent()
        val sent = answers.single().getValue("answer").jsonObject.getValue("answers").jsonArray
        assertEquals(JsonPrimitive(value), sent.single().jsonObject["written"])
        assertEquals(0, machine.drafts.answers.writtenCount("m"))
    }

    @Test
    fun writtenTextIsExactBoundedAndNeverEchoed() = runTest {
        open()
        ask(Turn.QUESTION)
        val value = "🐳".repeat(9998) + " x"
        for (bad in listOf(null, "", " \n\t")) {
            notices.answer(if (bad == null) intent() else reply(bad))
            assertEquals("Write an answer to send it.", text())
        }
        notices.answer(reply(value + "!"))
        assertEquals("Answers are limited to 10,000 characters.", text())
        assertTrue(answers.isEmpty())
        fake.failNext("sessions.answer", "invalid_params", "private answer")
        notices.answer(reply("private answer"))
        testScheduler.runCurrent()
        assertEquals("The answer could not be sent.", text())
        assertTrue(
            manager.activeNotifications.none {
                it.notification.extras.toString().contains("private answer")
            }
        )
        assertTrue(ShadowLog.getLogs().none { it.msg.contains("private answer") })
        assertEquals("", machine.composerFor("s1", snapshot.cursor!!.epoch).draft.text)
        notices.answer(reply(value))
        testScheduler.runCurrent()
        assertEquals(2, answers.size)
        val answer = answers.last().getValue("answer").jsonObject
        assertEquals(
            buildJsonObject {
                put("kind", "question")
                putJsonArray("answers") {
                    addJsonObject {
                        putJsonArray("chosen") {}
                        put("written", value)
                    }
                }
            },
            answer,
        )
        assertTrue(
            encodeMessage(fake.calls.last { it.method == "sessions.answer" }).size < 128 * 1024
        )
        assertEquals("Working", text())
        assertFalse(notice().extras.toString().contains(value.takeLast(20)))
    }

    private suspend fun TestScope.projectQuestion(main: ComposerRulesTest.PausableWorker? = null) {
        open(main = main) {
            missions(missions.add("shop", session = "s1"))
            features += MISSION_PAUSE
        }
        fake.change(
            FakeMachine.session("s1").sessionData {
                putJsonObject("mission") { put("id", ScriptedMissions.id("shop")) }
            }
        )
        ask(Turn.QUESTION)
    }

    @Test
    fun aPauseAlreadyShownKeepsTheReplyWithoutTryingToSendIt() = runTest {
        projectQuestion()
        fake.change(fake.missions.add("shop", session = "s1", pausedAt = 10))
        testScheduler.runCurrent()
        notices.answer(reply("The blue one"))
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertEquals(PAUSED_REFUSAL, text())
        assertFalse(notice().extras.toString().contains("The blue one"))
        val request = checkNotNull(machine.composerFor("s1", snapshot.cursor!!.epoch).request)
        assertEquals("The blue one", request.responses.single().written.text)
        assertEquals(1, machine.drafts.answers.writtenCount("m"))
        assertEquals(
            PAUSED_REFUSAL,
            (machine.messageWay("s1", "comments") as MessageWay.Closed).why,
        )
    }

    @Test
    fun aPauseWhileTheQuestionIsCheckedKeepsTheReplyToo() = runTest {
        val main = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        projectQuestion(main)
        main.paused = true
        notices.answer(reply("By the beach"))
        assertEquals("Sending…", text())
        fake.change(fake.missions.add("shop", session = "s1", pausedAt = 11))
        testScheduler.runCurrent()
        main.resume()
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertEquals(PAUSED_REFUSAL, text())
        assertFalse(notice().extras.toString().contains("By the beach"))
        val request = checkNotNull(machine.composerFor("s1", snapshot.cursor!!.epoch).request)
        assertEquals("By the beach", request.responses.single().written.text)
    }

    @Test
    fun aReplyToAPausedProjectSaysSoIsKeptAndCanBeSentAgain() = runTest {
        open()
        ask(Turn.QUESTION)
        fake.failNext("sessions.answer", ErrorCodes.PROJECT_PAUSED, "server words")
        notices.answer(reply("private answer"))
        testScheduler.runCurrent()
        assertEquals("This project is paused. Resume it to go on.", text())
        assertFalse(notice().extras.toString().contains("private answer"))
        assertFalse(notice().extras.toString().contains("server words"))
        checkPrivacy(notice())
        assertEquals("Reply", notice().actions.single().title)
        val request = checkNotNull(machine.composerFor("s1", snapshot.cursor!!.epoch).request)
        assertEquals("private answer", request.responses.single().written.text)
        assertEquals(1, machine.drafts.answers.writtenCount("m"))
        notices.answer(reply("second answer"))
        testScheduler.runCurrent()
        assertEquals(
            listOf("private answer", "second answer"),
            answers.map {
                val given = it.getValue("answer").jsonObject.getValue("answers").jsonArray
                given.single().jsonObject.getValue("written").jsonPrimitive.content
            },
        )
        assertEquals("Working", text())
        assertEquals(0, machine.drafts.answers.writtenCount("m"))
    }

    private fun result(cause: String, serial: String = "result") =
        notices.show(
            "m",
            "name",
            snapshot,
            SessionNotice(serial, "s1", cause, null, 2),
            NoticeDelivery.ALERT,
            null,
        )

    private suspend fun TestScope.allow() {
        open()
        ask()
        notices.answer(intent())
        testScheduler.runCurrent()
        refresh()
    }

    @Test
    fun anAnsweredNoticeShowsTheWorkAndThenTheResultInOnePlace() = runTest {
        allow()
        notices.ended("computer", "m", HubNotice.Ended("s1", NoticeSubject("s1")))
        val working = notice()
        assertEquals("Working", text())
        assertTrue(working.extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
        assertTrue(working.actions.isNullOrEmpty())
        assertEquals("needs-you", working.channelId)
        assertEquals(
            "A session is working",
            working.publicVersion.extras.getCharSequence(Notification.EXTRA_TEXT),
        )
        assertEquals(setOf(NoticeDestination("m", "s1")), notices.running)
        result("finished")
        assertEquals(1, manager.activeNotifications.count { it.id == 1 })
        assertFalse(notice().extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
        assertNotEquals("Working", text())
        assertTrue(notices.running.isEmpty())
    }

    @Test
    fun theNoticeStaysWhenTheRequestIsGoneBeforeTheReply() = runTest {
        open()
        ask()
        val reply = fake.hold("sessions.answer")
        notices.answer(intent())
        testScheduler.runCurrent()
        val row = FakeMachine.session("s1")
        val data = row.getValue("data").jsonObject + ("state" to JsonPrimitive("working"))
        fake.change(JsonObject(row + ("data" to JsonObject(data))))
        repeat(2) {
            testScheduler.runCurrent()
            refresh()
        }
        notices.ended("computer", "m", HubNotice.Ended("s1", NoticeSubject("s1")))
        assertEquals("Sending…", text())
        reply.complete(Unit)
        testScheduler.runCurrent()
        refresh()
        assertEquals("Working", text())
    }

    @Test
    fun theWorkIsTakenAwayWhenNoResultComes() = runTest {
        var now = 1_000L
        open()
        notices = Notices(app, { true }, elapsed = { now })
        ask()
        notices.answer(intent())
        testScheduler.runCurrent()
        val row = checkNotNull(snapshot.sessionData("s1"))
        fun become(state: SessionState) {
            val key = snapshot.entities.entries.single { it.value.data === row }.key
            val entity = snapshot.entities.getValue(key)
            val next = entity.copy(data = row.copy(state = state, request = null))
            notices.reconcile("m", snapshot.copy(entities = snapshot.entities + (key to next)))
        }
        become(SessionState.WORKING)
        assertNull(notices.due)
        become(SessionState.IDLE)
        assertEquals("Working", text())
        assertEquals(6_000L, notices.due)
        now = 5_999
        become(SessionState.IDLE)
        assertEquals("Working", text())
        now++
        become(SessionState.IDLE)
        assertTrue(manager.activeNotifications.isEmpty())
        assertNull(notices.due)
    }

    @Test
    fun theWorkSaysWhatTheAgentDoesAtMostEveryFiveSeconds() = runTest {
        var now = 1_000L
        open()
        notices = Notices(app, { true }, elapsed = { now })
        ask()
        notices.answer(intent())
        testScheduler.runCurrent()
        suspend fun step(words: String) {
            val row = FakeMachine.session("s1")
            val data =
                row.getValue("data").jsonObject +
                    ("state" to JsonPrimitive("working")) +
                    ("line" to
                        buildJsonObject {
                            put("kind", "step")
                            put("text", words)
                        })
            fake.change(JsonObject(row + ("data" to JsonObject(data))))
            testScheduler.runCurrent()
            refresh()
        }
        step("Running pnpm test")
        assertEquals("Running pnpm test", text())
        now += 4_999
        step("Editing one file")
        assertEquals("Running pnpm test", text())
        now++
        step("Editing two files")
        assertEquals("Editing two files", text())
        assertTrue(notice().extras.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE))
    }

    @Test
    fun theWorkGoesWhenItsComputerIsNotWatchedOrTheAppStartsAgain() = runTest {
        allow()
        notices.retainWork(setOf("m"))
        assertEquals("Working", text())
        Notices(app, { true })
        assertTrue(manager.activeNotifications.none { it.id == 1 })
    }

    @Test
    fun workOfAComputerThatIsNotWatchedIsTakenAway() = runTest {
        allow()
        notices.retainWork(emptySet())
        assertTrue(manager.activeNotifications.isEmpty())
    }

    private fun alerts() =
        notice().groupAlertBehavior != Notification.GROUP_ALERT_SUMMARY &&
            notice().flags and Notification.FLAG_ONLY_ALERT_ONCE == 0

    @Test
    fun onlyAFailureSoundsAfterAnAnswer() = runTest {
        allow()
        assertFalse(alerts())
        result("finished")
        assertFalse(alerts())
        result("failed", serial = "worse")
        assertTrue(alerts())
    }

    @Test
    fun aFailureSoundsRightAfterTheWork() = runTest {
        allow()
        result("failed")
        assertTrue(alerts())
    }

    @Test
    fun aNewRequestTakesThePlaceOfTheWork() = runTest {
        allow()
        fake.play("s1", Turn.APPROVAL)
        testScheduler.runCurrent()
        val summary = checkNotNull(snapshot.sessionData("s1")?.request)
        val request = NoticeRequest(summary.id, summary.kind)
        notices.show(
            "m",
            "name",
            snapshot,
            SessionNotice("second", "s1", "needs-you", request, 2),
            NoticeDelivery.ALERT,
            null,
        )
        assertTrue(alerts())
        refresh()
        testScheduler.runCurrent()
        assertEquals("Run this command? pnpm test", text())
        assertEquals(2, notice().actions.size)
        assertEquals("needs-you", notice().channelId)
        assertEquals(1, manager.activeNotifications.count { it.id == 1 })
    }

    @Test
    fun oldTokensDoNotSurviveProcessDeathOrIdleAndRefusedStarts() = runTest {
        open(2)
        ask(Turn.QUESTION)
        ask(id = "s2")
        val written = reply("private answer")
        val stale = intent(id = "s2")
        val restarted = Notices(app)
        val original = text()
        assertEquals("Run this command? pnpm test", text("s2"))
        restarted.answer(Intent(written).putExtra("request", "another"))
        assertEquals(original, text())
        restarted.answer(written)
        restarted.answer(stale)
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        for (id in listOf("s1", "s2")) {
            assertTrue(notice(id).actions.isNullOrEmpty())
            assertEquals("Answer not sent. Open the session to answer.", text(id))
        }
        val owner = app.watch
        var promoted = 0
        var stopped = 0
        owner.promote(false, { promoted++ }, { stopped++ }, Intent(stale).setIdentifier("stale"))
        owner.promote(
            false,
            { throw ForegroundServiceStartNotAllowedException("test") },
            { stopped++ },
            stale,
        )
        testScheduler.runCurrent()
        assertEquals(1, promoted)
        assertEquals(2, stopped)
        assertFalse(owner.running)
        assertEquals(0, app.watchStarts)
        assertTrue(answers.isEmpty())
    }

    @Test
    fun refusedStartReportsAnUnsentReply() = runTest {
        open()
        ask(Turn.QUESTION)
        app.watch.promote(
            false,
            { throw ForegroundServiceStartNotAllowedException("test") },
            {},
            reply("private answer"),
        )
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertEquals("Answer not sent. Open the session to answer.", text())
        assertTrue(notice().actions.isNullOrEmpty())
    }

    @Test
    fun closedFailuresExpireOnlyTheirOwnPosting() = runTest {
        open(3)
        for ((i, code) in listOf("request_closed", "not_found", "not_found").withIndex()) {
            val id = "s${i+1}"
            ask(id = id)
            fake.failNext("sessions.answer", code, "echo")
            notices.answer(intent(id = id))
            testScheduler.runCurrent()
            assertEquals("This request was already answered or has ended.", text(id))
            assertTrue(notice(id).actions.isNullOrEmpty())
        }
        notices.opened(NoticeDestination("m", "s3"))
        notices.show(
            "m",
            "name",
            snapshot,
            SessionNotice("next", "s3", "finished", null, 1),
            NoticeDelivery.ALERT,
            null,
        )
        kotlinx.coroutines.delay(9999)
        testScheduler.runCurrent()
        assertEquals(3, manager.activeNotifications.count { it.id == 1 })
        kotlinx.coroutines.delay(1)
        testScheduler.runCurrent()
        assertEquals(1, manager.activeNotifications.count { it.id == 1 })
        assertEquals("Finished", text("s3"))
    }

    @Test
    fun readsAreBoundToPostingsAndUnknownKindsNeverFetch() = runTest {
        open(5)
        for ((id, kind) in mapOf("s1" to "later", "s2" to "future")) {
            fake.change(
                FakeMachine.session(id).sessionData {
                    put("unread", true)
                    put("state", "needs-you")
                    putJsonObject("request") {
                        put("kind", kind)
                        put("id", "r")
                        put("seq", 1)
                        put("at", 1)
                    }
                }
            )
            testScheduler.runCurrent()
            post(id)
            testScheduler.runCurrent()
            assertTrue(notice(id).actions.isNullOrEmpty())
            assertEquals("Needs you", text(id))
        }
        assertTrue(fake.params("timeline.fetch").isEmpty())
        val gate = fake.hold("timeline.fetch")
        ask(id = "s3")
        assertTrue(notice("s3").actions.isNullOrEmpty())
        notices.dismiss(notice("s3").extras.getString("token"))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, manager.activeNotifications.count { it.id == 1 })
        fake.failNext("timeline.fetch", "not_found", "echo")
        ask(id = "s4")
        assertEquals("Needs you: Approval", text("s4"))
        assertTrue(notice("s4").actions.isNullOrEmpty())
        ask(Turn.TRUST, "s5")
        assertTrue(notice("s5").actions.isNullOrEmpty())
        assertEquals("Trust this folder: /demo", text("s5"))
        assertEquals("/demo", notice("s5").extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
    }

    @Test
    fun evictionInvalidatesBothTokensAndCacheMissRereadsDetails() = runTest {
        open(25)
        for (n in 1..24) ask(id = "s$n")
        val tokens = (1..24).flatMap { n -> (0..1).map { intent(it, "s$n").identifier } }
        assertEquals(48, tokens.distinct().size)
        val first = intent()
        val second = intent(1)
        ask(id = "s25")
        notices.answer(first)
        notices.answer(second)
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertEquals(25, fake.params("timeline.fetch").size)
        notices.answer(intent(id = "s2"))
        testScheduler.runCurrent()
        assertEquals(26, fake.params("timeline.fetch").size)
        assertEquals(1, answers.size)
        fake.failNext("timeline.fetch", "not_found", "echo")
        notices.answer(intent(id = "s3"))
        testScheduler.runCurrent()
        assertEquals("Needs you: Approval", text("s3"))
        assertTrue(notice("s3").actions.isNullOrEmpty())
        assertEquals(1, answers.size)
        kotlinx.coroutines.delay(1001)
        assertEquals(2, notice("s3").actions?.size)
        assertEquals(1, answers.size)
    }

    @Test
    fun panelAndNotificationShareTheReservationAndEarlyClosure() = runTest {
        open()
        ask()
        machine.selected.value = "s1"
        testScheduler.runCurrent()
        val request = checkNotNull(machine.composer?.request)
        val source = checkNotNull(machine.connection)
        val gate = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "invalid_params", "echo")
        notices.answer(intent())
        request.answer(source, Answer.Approval("deny"))
        testScheduler.runCurrent()
        assertTrue(request.busy)
        assertEquals(1, answers.size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(request.busy)
        fake.failNext("sessions.answer", "invalid_params", "echo")
        request.answer(source, Answer.Approval("deny"))
        notices.answer(intent())
        testScheduler.runCurrent()
        assertEquals(2, answers.size)
        fake.publish(
            "s1",
            example(32).changed {
                put("id", "item-1")
                put("seq", 1)
                put("rev", 2)
                put("request", "r-1")
                put("outcome", "cancelled")
            },
        )
        testScheduler.runCurrent()
        assertTrue(request.closed)
        assertTrue(manager.activeNotifications.isEmpty())
    }

    @Test
    fun droppedReplyCannotBeRetriedUntilANewConnectionAndTap() = runTest {
        open()
        ask()
        val old = intent()
        val gate = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "invalid_params", "echo")
        notices.answer(old)
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        assertEquals(LOST_ANSWER, text())
        assertTrue(notice().actions.isNullOrEmpty())
        refresh()
        assertEquals(LOST_ANSWER, text())
        gate.complete(Unit)
        fake.connect()
        testScheduler.runCurrent()
        worker.paused = true
        refresh()
        testScheduler.runCurrent()
        assertEquals(LOST_ANSWER, text())
        assertTrue(notice().actions.isNullOrEmpty())
        worker.resume()
        testScheduler.runCurrent()
        assertEquals("Run this command? pnpm test", text())
        assertNotEquals(old.identifier, intent().identifier)
        notices.answer(old)
        testScheduler.runCurrent()
        assertEquals(1, answers.size)
        notices.answer(intent())
        testScheduler.runCurrent()
        assertEquals(2, answers.size)
    }

    @Test
    fun queuedWorkCannotCrossRemovalReplacementDisconnectOrEpoch() = runTest {
        open(5)
        for (n in 1..5) ask(id = "s$n")
        worker.paused = true
        for (n in 1..5) notices.answer(intent(id = "s$n"))
        testScheduler.runCurrent()
        notices.opened(NoticeDestination("m", "s1"))
        notices.dismiss(notice("s2").extras.getString("token"))
        post("s3", "replacement")
        val fourth = checkNotNull(snapshot.session("s4"))
        val read = fourth.copy(data = checkNotNull(snapshot.sessionData("s4")).copy(unread = false))
        notices.reconcile("m", snapshot.copy(entities = snapshot.entities + (fourth.key to read)))
        testScheduler.runCurrent()
        refresh()
        fake.drop()
        refresh()
        assertTrue(notice("s5").actions.isNullOrEmpty())
        fake.connect()
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        refresh()
        testScheduler.runCurrent()
        assertEquals(2, manager.activeNotifications.count { it.id == 1 })
        worker.paused = true
        notices.answer(intent(id = "s3"))
        testScheduler.runCurrent()
        fake.restart()
        worker.resume()
        testScheduler.runCurrent()
        refresh()
        assertTrue(answers.isEmpty())
        assertTrue(manager.activeNotifications.isEmpty())
    }

    @Test
    fun anotherAllowingChoiceAndChangedDetailsAreRefused() = runTest {
        open(17)
        fake.play("s1", Turn.APPROVAL)
        fun item(command: String) =
            example(32).changed {
                put("id", "item-1")
                put("seq", 1)
                put("rev", 1)
                put("request", "r-1")
                put(
                    "details",
                    example(32).getValue("details").jsonObject.changed {
                        putJsonObject("subject") {
                            put("kind", "command")
                            put("command", command)
                        }
                    },
                )
            }
        fake.publish("s1", item("first"))
        testScheduler.runCurrent()
        post()
        testScheduler.runCurrent()
        val original = intent()
        assertEquals("allow-once", original.getStringExtra("choice"))
        notices.answer(Intent(original).putExtra("choice", "allow-session"))
        testScheduler.runCurrent()
        assertEquals(original.identifier, intent().identifier)
        for (n in 2..17) ask(id = "s$n")
        fake.publish("s1", item("different"))
        notices.answer(original)
        testScheduler.runCurrent()
        assertEquals(18, fake.params("timeline.fetch").size)
        assertEquals("Needs you: Approval", text())
        assertTrue(notice().actions.isNullOrEmpty())
        assertTrue(answers.isEmpty())
    }

    @Test
    fun removalWhileAWriteIsQueuedAndLateRepliesCannotAffectTheNextPosting() = runTest {
        open(4)
        for (n in 1..4) ask(id = "s$n")
        for (n in 1..2) {
            val id = "s$n"
            notices.answer(intent(id = id))
            worker.paused = true
            testScheduler.runCurrent()
            assertTrue(answers.isEmpty())
            if (n == 1) notices.dismiss(notice(id).extras.getString("token")) else saved = false
            worker.resume()
            testScheduler.runCurrent()
            saved = true
            assertTrue(answers.isEmpty())
        }
        for (n in 3..4) {
            val id = "s$n"
            val gate = fake.hold("sessions.answer")
            fake.failNext("sessions.answer", "request_closed", "echo")
            notices.answer(intent(id = id))
            testScheduler.runCurrent()
            assertEquals("Sending…", text(id))
            if (n == 3) notices.opened(NoticeDestination("m", id))
            else {
                notices.show(
                    "m",
                    "name",
                    snapshot,
                    SessionNotice("later", id, "finished", null, 1),
                    NoticeDelivery.ALERT,
                    null,
                )
            }
            gate.complete(Unit)
            testScheduler.runCurrent()
        }
        assertEquals(2, answers.size)
        assertEquals("Finished", text("s4"))
        assertEquals(2, manager.activeNotifications.count { it.id == 1 })
    }

    @Test
    fun lostReplyAfterTheRequestClosedDoesNotReturnOnReconnect() = runTest {
        open()
        ask()
        val gate = fake.hold("sessions.answer")
        notices.answer(intent())
        testScheduler.runCurrent()
        refresh()
        fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        fake.connect()
        testScheduler.runCurrent()
        refresh()
        assertTrue(manager.activeNotifications.isEmpty())
        assertEquals(1, answers.size)
    }

    @Test
    fun replacingAndDismissingReadsReleasesSlotsWithoutRestoringOldActions() = runTest {
        open(5)
        val gates = List(4) { fake.hold("timeline.fetch") }
        for (n in 1..5) ask(id = "s$n")
        assertEquals(4, fake.params("timeline.fetch").size)
        notices.dismiss(notice().extras.getString("token"))
        testScheduler.runCurrent()
        assertEquals(5, fake.params("timeline.fetch").size)
        assertEquals("Run this command? pnpm test", text("s5"))
        post("s2", "next")
        testScheduler.runCurrent()
        val fresh = intent(id = "s2")
        gates.forEach { it.complete(Unit) }
        testScheduler.runCurrent()
        assertEquals(fresh.identifier, intent(id = "s2").identifier)
        assertEquals(4, manager.activeNotifications.count { it.id == 1 })
    }

    @Test
    @Config(shadows = [LateNotifications::class])
    fun aFreshPostingGetsItsAnswersAlsoBeforeAndroidListsIt() = runTest {
        open()
        LateNotifications.late = true
        try {
            ask()
        } finally {
            LateNotifications.late = false
        }
        assertEquals("Run this command? pnpm test", text())
        notices.answer(intent())
        testScheduler.runCurrent()
        assertEquals(1, answers.size)
    }

    private fun cancelPosting() = manager.cancel(NoticeDestination("m", "s1").tag, 1)

    @Test
    fun aRemovedPostingCannotSendBeforeTheDismissalCallback() = runTest {
        open()
        ask()
        notices.answer(intent())
        worker.paused = true
        testScheduler.runCurrent()
        assertEquals("Sending…", text())
        cancelPosting()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertTrue(manager.activeNotifications.none { it.id == 1 })
    }

    @Test
    fun aLateReadCannotRestoreARemovedPosting() = runTest {
        open()
        val gate = fake.hold("timeline.fetch")
        ask()
        cancelPosting()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(manager.activeNotifications.none { it.id == 1 })
    }

    @Test
    fun aLateClosedAnswerCannotRestoreARemovedPosting() = runTest {
        open()
        ask()
        val gate = fake.hold("sessions.answer")
        fake.failNext("sessions.answer", "request_closed", "echo")
        notices.answer(intent())
        testScheduler.runCurrent()
        assertEquals(1, answers.size)
        cancelPosting()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(manager.activeNotifications.none { it.id == 1 })
    }

    @Test
    fun aDifferentPostingUnderTheSameTagSurvivesTheOldTimer() = runTest {
        open()
        ask()
        fake.failNext("sessions.answer", "request_closed", "echo")
        notices.answer(intent())
        testScheduler.runCurrent()
        val tag = NoticeDestination("m", "s1").tag
        val replacement = notice().clone()
        replacement.extras.putString("token", "replacement")
        manager.notify(tag, 1, replacement)
        kotlinx.coroutines.delay(10_001)
        assertEquals("replacement", notice().extras.getString("token"))
    }

    @Test
    fun uncertaintyOnTheSameConnectionBlocksAQueuedWrite() = runTest {
        open()
        ask()
        val request = checkNotNull(machine.composerFor("s1", snapshot.cursor!!.epoch).request)
        notices.answer(intent())
        worker.paused = true
        testScheduler.runCurrent()
        request.finish(
            checkNotNull(machine.connection),
            SessionResult.Failure("lost", replyLost = true),
        )
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(answers.isEmpty())
        assertTrue(notice().actions.isNullOrEmpty())
    }

    @Test
    fun timelineClosureBlocksTheActionBeforeThePanelObserverRuns() = runTest {
        val main = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        open(main = main)
        ask()
        machine.selected.value = "s1"
        testScheduler.runCurrent()
        val request = checkNotNull(machine.composer?.request)
        val old = intent()
        main.paused = true
        fake.publish(
            "s1",
            example(32).changed {
                put("id", "item-1")
                put("seq", 1)
                put("rev", 2)
                put("request", "r-1")
                put("outcome", "cancelled")
            },
        )
        testScheduler.runCurrent()
        assertFalse(request.closed)
        assertTrue(request.timelineClosed())
        lock.setIsDeviceLocked(true)
        notices.answer(old)
        assertTrue(notice().actions.isNullOrEmpty())
        main.resume()
        testScheduler.runCurrent()
        assertTrue(manager.activeNotifications.isEmpty())
        assertTrue(answers.isEmpty())
    }

    @Test
    fun workerRejectsAnIneligibleButtonEvenWhenTheAnswerMatches() = runTest {
        open()
        ask()
        val summary = checkNotNull(snapshot.sessionData("s1")?.request)
        val source = checkNotNull(machine.connection)
        val details = (machine.actions.requestDetails("s1", summary) as SessionResult.Success).value
        val allow = details.noticePreview().buttons.first()
        val answer = Answer.Approval(checkNotNull(allow.choice))
        assertTrue(answer.matches(details))
        val wrongEffect = allow.copy(action = NoticeAction.DENY)
        val result =
            machine.actions.write(source) {
                answerNotice("s1", summary, details, wrongEffect, answer) { true }
            }
        assertNull(result)
        val mismatched =
            machine.actions.write(source) {
                answerNotice("s1", summary, details, allow, Answer.Approval("deny")) { true }
            }
        assertNull(mismatched)
        assertTrue(answers.isEmpty())
    }

    @Test
    fun evictionAndReadElsewhereInvalidateReadsQueuedWritesAndLateAnswers() = runTest {
        open(6)
        val reads = List(2) { fake.hold("timeline.fetch") }
        for (id in 1..6) ask(id = "s$id")
        val replies =
            (3..4).map { id ->
                val gate = fake.hold("sessions.answer")
                fake.failNext("sessions.answer", "request_closed", "echo")
                notices.answer(intent(id = "s$id"))
                testScheduler.runCurrent()
                gate
            }
        for (id in 5..6) notices.answer(intent(id = "s$id"))
        worker.paused = true
        testScheduler.runCurrent()
        assertEquals(2, answers.size)
        val read =
            snapshot.entities.mapValues { (_, entity) ->
                val data = entity.data
                if (data is EntityData.Session && entity.id in setOf("s1", "s3", "s5"))
                    entity.copy(data = data.copy(unread = false))
                else entity
            }
        notices.reconcile("m", snapshot.copy(entities = read))
        assertEquals(4, manager.activeNotifications.count { it.id == 1 })
        repeat(24) { index ->
            notices.show(
                "other-$index",
                "other",
                snapshot,
                SessionNotice("done", "s1", "finished", null, 1),
                NoticeDelivery.SILENT,
                null,
            )
        }
        worker.resume()
        (reads + replies).forEach { it.complete(Unit) }
        testScheduler.runCurrent()
        assertEquals(2, answers.size)
        val children = manager.activeNotifications.filter { it.id == 1 }
        assertEquals(24, children.size)
        assertTrue(children.none { it.notification.extras.getString("machine") == "m" })
    }

    @Test
    fun aSecretShowsItsLabelAndTheSwitchTakesWhatIsAskedAwayAndBack() = runTest {
        open(2)
        var asks = true
        notices = Notices(app, { asks })
        ask(Turn.SECRET)
        assertTrue(text().startsWith("Needs a secret: "))
        assertTrue(notice().actions.isNullOrEmpty())
        ask(id = "s2")
        assertEquals(2, notice("s2").actions.size)
        asks = false
        refresh()
        assertEquals("Needs you: Secret", text())
        assertEquals("Needs you: Approval", text("s2"))
        assertTrue(notice("s2").actions.isNullOrEmpty())
        asks = true
        refresh()
        testScheduler.runCurrent()
        assertEquals("Run this command? pnpm test", text("s2"))
        assertEquals(2, notice("s2").actions.size)
    }
}
