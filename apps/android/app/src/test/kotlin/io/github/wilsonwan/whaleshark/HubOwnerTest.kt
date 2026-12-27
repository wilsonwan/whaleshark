package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.QuietConnection
import io.github.wilsonwan.whaleshark.connection.QuietEnd
import io.github.wilsonwan.whaleshark.hub.HubFollowing
import io.github.wilsonwan.whaleshark.hub.HubStop
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubNotice
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeRequest
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.SessionNotice
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import io.github.wilsonwan.whaleshark.watch.sessionData
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

private const val OFFICE = "11111111-1111-4111-8111-111111111111"
private const val KILN = "22222222-2222-4222-8222-222222222222"

class HubOwnerTest : ShellFixture() {
    /** A hub that has [kept] for the first call and sends what a test gives it. */
    private class Quiet : QuietConnection {
        override val features = listOf(Hub.FEATURE)
        override val events = MutableSharedFlow<Event>()
        var kept = JsonArray(emptyList())

        override suspend fun <T> request(call: SessionCall<T>) =
            call.method.result(
                buildJsonObject {
                    put("epoch", "e")
                    put("seq", 1)
                    put("notices", kept)
                }
            )

        override suspend fun answers() = true
    }

    private val manager
        get() = app.getSystemService(NotificationManager::class.java)

    private val shown
        get() = manager.activeNotifications.filter { it.id == 1 }.map { it.notification }

    private val owner
        get() = app.hub

    private val quiet = Quiet()
    private var seq = 1

    private fun machine() = buildJsonObject {
        put("id", "server")
        put("seq", 5)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", "office")
            put("hostName", "office")
            put("icon", "")
            put("serverId", OFFICE)
        }
    }

    private suspend fun TestScope.open(vararg extra: JsonObject): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1"), machine()) + extra,
            )
        fake.features += Hub.FEATURE
        fake.answers("hub.subscribe") {
            buildJsonObject {
                put("hub", JsonNull)
                put("stays", "on")
                putJsonArray("removed") {}
            }
        }
        openList(fake)
        flush()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            shell.machines.value?.single()?.serverId == OFFICE &&
                owner.computers.picture.value.states.isNotEmpty()
        }
        app.hubWay = { work ->
            work(quiet)
            QuietEnd.Done
        }
        return fake
    }

    private fun allow() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        app.hubPhone.exempt = true
        compose.runOnIdle { owner.refresh() }
    }

    private var stops = 0
    private lateinit var lasting: Notification

    private fun promote() = compose.runOnIdle { owner.promote({ lasting = it }) { stops++ } }

    private fun follow() {
        allow()
        compose.runOnIdle { owner.choice.choose(OFFICE) }
        promote()
        compose.waitForIdle()
    }

    private fun rows(computer: String, vararg notices: HubNotice) =
        JsonArray(
            notices.map { notice ->
                buildJsonObject {
                    put("seq", ++seq)
                    put("computer", computer)
                    put("notice", notice.json())
                }
            }
        )

    private fun send(vararg notices: HubNotice, computer: String = OFFICE) {
        val data = buildJsonObject {
            put("epoch", "e")
            put("notices", rows(computer, *notices))
        }
        compose.runOnIdle { app.scope.launch { quiet.events.emit(Event(Hub.NOTICES, data)) } }
        compose.waitForIdle()
    }

    private fun HubNotice.json() = buildJsonObject {
        put("id", id)
        put(if (subject.change) "change" else "session", subject.id)
        if (this@json !is HubNotice.Standing) {
            put("ended", true)
            return@buildJsonObject
        }
        put("cause", notice.cause)
        put("at", 1)
        notice.by?.let { put("by", it) }
        put(
            "request",
            notice.request?.let {
                buildJsonObject {
                    put("id", it.id)
                    put("kind", it.kind)
                }
            } ?: JsonNull,
        )
        title?.let { put("title", it) }
        text?.let { put("text", it) }
    }

    private fun id(number: Int) = "3f1c2b7a-9d4e-4f60-8a15-6b2c7d8e9%03d".format(number)

    private fun notice(number: Int, session: String = "s1", cause: String = "finished") =
        HubNotice.Standing(
            SessionNotice(
                id(number),
                NoticeSubject(session),
                cause,
                NoticeRequest("r", "question").takeIf { cause == "needs-you" },
                1,
            ),
            "Title of $session",
            null,
            "Which colour?",
        )

    private fun Notification.rings() = groupAlertBehavior != Notification.GROUP_ALERT_SUMMARY

    @Test
    fun itFollowsOnlyWhatWasChosenHereAndWhileAndroidAllowsIt() = runTest {
        open()
        compose.runOnIdle { app.shared[Settings.hub] = OFFICE }
        allow()
        assertEquals("a choice made elsewhere starts nothing", 0, app.hubPhone.starts)
        compose.runOnIdle { owner.choice.confirm() }
        compose.waitForIdle()
        assertEquals(1, app.hubPhone.starts)
        promote()
        assertTrue(owner.running)
        assertEquals("hub", lasting.channelId)
        assertTrue(lasting.actions.isNullOrEmpty())
        compose.waitForIdle()
        assertEquals(HubFollowing.Connected, owner.following)
        assertEquals(1, app.hubPhone.alarms)
        assertEquals("nothing keeps the phone awake", 0, app.hubPhone.awake)
        compose.runOnIdle { owner.choice.stay(false) }
        compose.waitForIdle()
        assertFalse(owner.running)
        assertEquals(1, stops)
        assertEquals(0, app.hubPhone.alarms)
        compose.runOnIdle { owner.choice.stay(true) }
        compose.waitForIdle()
        promote()
        app.hubPhone.exempt = false
        compose.runOnIdle { owner.refresh() }
        assertFalse(owner.running)
        assertEquals(2, stops)
    }

    @Test
    fun anAlarmChecksTheConnectionAndSetsTheNextOne() = runTest {
        open()
        follow()
        var done = 0
        compose.runOnIdle { owner.wake { done++ } }
        compose.waitForIdle()
        assertEquals(1, done)
        assertEquals(2, app.hubPhone.alarms)
        assertEquals(0, app.hubPhone.awake)
    }

    @Test
    fun aHubThatIsNoneAnyMoreIsLeftWithAWordAndTriedAgainByThePerson() = runTest {
        open()
        follow()
        compose.runOnIdle { owner.visibility(false) }
        compose.runOnIdle {
            app.scope.launch { quiet.events.emit(Event(Hub.GONE, JsonObject(emptyMap()))) }
        }
        compose.waitForIdle()
        assertFalse(owner.running)
        assertEquals(HubStop.NoHub, owner.stopped?.why)
        val told = manager.activeNotifications.single { it.id == 8 }.notification
        assertEquals("background", told.channelId)
        val starts = app.hubPhone.starts
        compose.runOnIdle { owner.refresh() }
        assertEquals(starts, app.hubPhone.starts)
        compose.runOnIdle { owner.visibility(true) }
        assertEquals(starts + 1, app.hubPhone.starts)
    }

    @Test
    fun whatWasThereBeforeIsSilentAndOnlyRequestsShow() = runTest {
        open()
        quiet.kept = rows(KILN, notice(1, "a"), notice(2, "b", "needs-you"))
        follow()
        assertEquals("Title of b", shown.single().extras.getString(Notification.EXTRA_TITLE))
        assertFalse(shown.single().rings())
        send(notice(3, "a"), computer = KILN)
        assertEquals(2, shown.size)
        assertTrue(shown.any { it.rings() })
    }

    @Test
    fun aNoticeShowsOnceWhicheverWayItComesFirst() = runTest {
        val fake = open()
        follow()
        val working = FakeMachine.session("s1")
        val data = working.getValue("data").jsonObject
        fake.change(
            JsonObject(
                working +
                    ("data" to
                        JsonObject(
                            data +
                                mapOf(
                                    "state" to JsonPrimitive("done"),
                                    "unread" to JsonPrimitive(true),
                                )
                        ))
            )
        )
        flush()
        fun direct(number: Int) = buildJsonObject {
            put("id", id(number))
            put("session", "s1")
            put("cause", "finished")
            put("at", number)
            put("request", JsonNull)
        }
        fake.notifySession(direct(1))
        flush()
        assertTrue(shown.single().rings())
        val token = shown.single().extras.getString("token")
        send(notice(1))
        assertEquals(token, shown.single().extras.getString("token"))
        send(notice(2))
        val second = shown.single().extras.getString("token")
        assertNotEquals(token, second)
        fake.notifySession(direct(2))
        flush()
        assertEquals(second, shown.single().extras.getString("token"))
        assertFalse("it does not ring twice", shown.single().rings())
        send(HubNotice.Ended(id(1), NoticeSubject("s1")))
        assertEquals("an old end does not take a newer notice", 1, shown.size)
        send(HubNotice.Ended(id(2), NoticeSubject("s1")))
        assertTrue(shown.isEmpty())
        send(notice(2))
        assertTrue(shown.isEmpty())
    }

    @Test
    fun aHubRequestShowsImmediatelyDuringReconnect() = runTest {
        val (fake, _) = directApproval()
        fake.drop()
        val reply = fake.hold("directory.subscribe")
        val reconnect = launch { fake.connect() }
        flush()
        assertTrue(fake.directory.activity.value.pending)
        send(notice(3, "s1", "needs-you"))
        val during = shown.single().extras.getString("id")
        reply.complete(Unit)
        reconnect.join()
        assertEquals(id(3), during)
    }

    @Test
    fun anUnseenOldEndingLeavesTheDirectApprovalAndItsButtonsInPlace() = runTest {
        checkDirectApproval(HubNotice.Ended(id(1), NoticeSubject("s1")))
    }

    @Test
    fun anOldQuestionLeavesTheDirectApprovalAndItsButtonsInPlace() = runTest {
        checkDirectApproval(notice(1, "s1", "needs-you"))
    }

    private suspend fun TestScope.directApproval(): Pair<FakeMachine, HubNotice.Standing> {
        val fake = open()
        follow()
        fake.play("s1", Turn.APPROVAL)
        flush()
        val request = checkNotNull(fake.directory.snapshot.value.sessionData("s1")?.request)
        val approval =
            HubNotice.Standing(
                SessionNotice(id(2), "s1", "needs-you", NoticeRequest(request.id, request.kind), 1),
                "Title of s1",
                null,
                null,
            )
        fake.notifySession(approval.json())
        flush()
        return fake to approval
    }

    private suspend fun TestScope.checkDirectApproval(delayed: HubNotice) {
        val (_, approval) = directApproval()
        val original = shown.single()
        val buttons = original.actions.map { it.actionIntent }
        assertEquals(2, buttons.size)
        fun checkApproval() {
            assertEquals(
                original.extras.getString("token"),
                shown.single().extras.getString("token"),
            )
            assertEquals(buttons, shown.single().actions.map { it.actionIntent })
        }
        send(delayed)
        checkApproval()
        send(approval)
        checkApproval()
        send(HubNotice.Ended(approval.id, approval.subject))
        assertTrue(shown.isEmpty())
    }

    private fun hubChange(number: Int, by: String?) =
        HubNotice.Standing(
            SessionNotice(
                id(number),
                NoticeSubject("hub", NoticeAbout.CHANGE),
                "hub-changed",
                null,
                1,
                "Kiln is your hub now",
                by = by,
            ),
            "Kiln is your hub now",
            null,
            null,
        )

    @Test
    fun aChangeIsToldOnceByAnyWayAndNotInTheAppThatMadeIt() = runTest {
        val fake = open()
        follow()
        send(hubChange(1, app.shared.app))
        assertTrue(shown.isEmpty())
        send(hubChange(2, "0123456789ab"), computer = KILN)
        flush()
        compose.waitUntil(10000) { shown.isNotEmpty() }
        assertFalse(shown.single().rings())
        manager.cancelAll()
        fake.notifySession(hubChange(2, "0123456789ab").json())
        flush()
        send(hubChange(2, "0123456789ab"))
        flush()
        assertTrue(shown.isEmpty())
    }

    @Test
    fun aNoisyComputerGoesOnInSilence() = runTest {
        open()
        follow()
        val rung =
            (1..10).count { number ->
                send(notice(number, "s$number"), computer = KILN)
                shown.single { it.extras.getString("session") == "s$number" }.rings()
            }
        assertEquals(3, rung)
        assertEquals(10, shown.size)
    }

    @Test
    fun aRequestBringsThePhoneToThatComputerAndNoticesOfOthersDoNot() = runTest {
        val fake = open()
        follow()
        fake.drop()
        flush()
        val starts = app.watchStarts
        send(notice(1, "s1"))
        assertEquals(starts, app.watchStarts)
        send(notice(2, "s1", "needs-you"), computer = KILN)
        assertEquals("nobody knows the way there", starts, app.watchStarts)
        send(notice(3, "s1", "needs-you"))
        assertEquals(starts + 1, app.watchStarts)
        assertTrue(shown.all { it.actions.isNullOrEmpty() })
    }

    @Test
    fun aSessionOnAComputerWithoutAConnectionSaysSo() = runTest {
        open()
        follow()
        send(notice(1), computer = KILN)
        val tap = shadowOf(shown.single().contentIntent).savedIntent
        compose.runOnIdle { app.watch.tap(checkNotNull(Intent(tap).opening())) }
        flush()
        compose
            .onNodeWithText("This phone has no connection to that computer.", substring = true)
            .assertExists()
    }

    @Test
    fun aNoticeOfAKnownComputerOpensItsSession() = runTest {
        open()
        follow()
        send(notice(1))
        val tap = shadowOf(shown.single().contentIntent).savedIntent
        assertEquals(NoticeDestination("m", "s1"), tap.opening()?.target)
        compose.runOnIdle {
            app.watch.tap(Opening(NoticeDestination(OFFICE, NoticeSubject("s1"))))
        }
        flush()
        awaitTag("timeline")
    }
}
