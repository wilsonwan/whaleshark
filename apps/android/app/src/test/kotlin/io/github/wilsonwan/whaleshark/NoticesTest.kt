package io.github.wilsonwan.whaleshark

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.watch.HOUR
import io.github.wilsonwan.whaleshark.watch.NoticeDelivery
import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class NoticesTest {
    @get:Rule val storage = TemporaryFolder()
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val manager
        get() = app.getSystemService(NotificationManager::class.java)

    private val active
        get() = manager.activeNotifications

    private val notices
        get() = app.watch.notices

    private val row =
        EntityData.Session(
            "p",
            "agent",
            "private title",
            SessionState.NEEDS_YOU,
            1,
            1,
            SessionRequest("r", "approval", 1, 1),
            null,
            null,
            unread = true,
        )

    private fun snapshot(session: String, data: EntityData.Session = row) =
        DirectorySnapshot(
            Cursor("epoch", 1),
            listOf(
                    Entity("p", 1, EntityData.Project("private project", "/home", null)),
                    Entity(session, 1, data),
                )
                .associateBy { it.key },
        )

    private fun post(
        session: String,
        cause: String = "finished",
        machine: String = "m",
        screen: NoticeDestination? = null,
    ) =
        notices.show(
            machine,
            "private machine",
            snapshot(session),
            SessionNotice("$cause-$session", session, cause, NoticeRequest("r", "approval"), 1),
            NoticeDelivery.ALERT,
            screen,
        )

    private fun redacted(notification: Notification) {
        assertEquals(R.drawable.ic_whale_shark, notification.smallIcon.resId)
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        val public = checkNotNull(notification.publicVersion)
        assertTrue(public.actions.isNullOrEmpty())
        assertEquals("Whaleshark", public.extras.getCharSequence(Notification.EXTRA_TITLE))
        assertFalse(public.extras.toString().contains("private"))
        assertFalse(notification.allowSystemGeneratedContextualActions)
    }

    @Test
    fun channelsCausesActionsPrivacyAndTaps() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        for ((id, importance) in
            mapOf("background" to 2, "turns" to 3, "needs-you" to 4)) assertEquals(
            importance,
            manager.getNotificationChannel(id).importance,
        )
        post("s", "other")
        post("s", screen = NoticeDestination("m", "s"))
        assertTrue(active.isEmpty())
        val intents = mutableSetOf<android.app.PendingIntent>()
        for (cause in listOf("needs-you", "finished", "failed")) {
            post("s", cause)
            assertEquals(2, active.size)
            active.forEach { redacted(it.notification) }
            val notification = active.single { it.id == 1 }.notification
            assertEquals(if (cause == "needs-you") "needs-you" else "turns", notification.channelId)
            assertEquals(1L, notification.`when`)
            val tap = notification.contentIntent
            assertTrue(tap.isImmutable)
            assertEquals(NoticeDestination("m", "s"), shadowOf(tap).savedIntent.opening()?.target)
            intents.add(tap)
        }
        post("s", machine = "another")
        intents.add(
            active
                .single { it.tag == NoticeDestination("another", "s").tag }
                .notification
                .contentIntent
        )
        assertEquals(2, intents.size)
        assertNull(
            Intent(app, MainActivity::class.java)
                .putExtra("machine", "m")
                .putExtra("session", "s")
                .opening()
        )
        val ongoing = notices.ongoing(Ongoing(names = listOf("private machine")), "run")
        redacted(ongoing)
        assertNull(ongoing.deleteIntent)
        assertTrue(ongoing.actions.single().actionIntent.isImmutable)
        assertEquals("Stop watching", ongoing.actions.single().title)
        assertEquals("run", shadowOf(ongoing.actions.single().actionIntent).savedIntent.identifier)
        assertTrue(ShadowLog.getLogsForTag("WhalesharkWatch").none { it.msg.contains("private") })
        notices.retain(emptySet())
        assertTrue(active.isEmpty())
    }

    @Test
    fun capSummaryRecreationReadAndDismissal() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        repeat(24) { post("s$it") }
        assertEquals(24, active.count { it.id == 1 })
        post("s24")
        assertEquals(24, active.count { it.id == 1 })
        assertFalse(active.any { it.tag == NoticeDestination("m", "s0").tag })
        val summary = active.single { it.id == 3 }.notification
        assertEquals(6, summary.extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.size)
        val restored = Notices(app)
        val last = active.single { it.tag == NoticeDestination("m", "s24").tag }
        restored.dismiss(shadowOf(last.notification.deleteIntent).savedIntent.identifier)
        assertEquals(23, active.count { it.id == 1 })
        restored.reconcile(
            "m",
            snapshot("s1", row.copy(state = SessionState.WORKING, snoozedUntil = 20)),
        )
        assertEquals(2, active.size)
        restored.reconcile("m", snapshot("s1", row.copy(unread = false)))
        assertTrue(active.isEmpty())
        post("s", "needs-you")
        notices.reconcile("m", snapshot("s", row.copy(request = null)))
        assertTrue(active.isEmpty())
    }

    @Test
    fun markedTextStaysWhole() {
        val whale = "🐳"
        assertEquals(whale.repeat(100), noticeText(whale.repeat(100)))
        assertEquals(whale.repeat(99) + "…", noticeText(whale.repeat(101)))
        assertEquals("x".repeat(88) + "…", noticeText("x".repeat(88) + "\u202e"))
        val marked = noticeText("\u202e" + "x".repeat(2000))
        assertTrue(marked.startsWith("hidden character U+202E"))
        assertEquals(100, marked.length)
        assertEquals(200, noticeText("x".repeat(201), 200).length)
        assertNotEquals(NoticeDestination("a", "bc").tag, NoticeDestination("ab", "c").tag)
    }

    @Test
    fun restartRecordsAreBoundedAndIndependent() {
        val folder = storage.root
        val files = WatchFiles(folder, 1)
        val records =
            (0 until 32).associate { it.toString().padStart(128, '\u0000') to it.toLong() }
        files.save(records)
        assertEquals(records, files.restore(31))
        assertThrows(IllegalArgumentException::class.java) { files.save(records + ("x" to null)) }
        for (id in listOf("", "a".repeat(129))) assertThrows(IllegalArgumentException::class.java) {
            files.save(mapOf(id to null))
        }
        val flags = WatchFlags(true, 99, 5)
        files.save(flags)
        files.save(emptyMap())
        assertEquals(flags, files.flags(5))
        assertFalse(flags.canWarn(HOUR + 4))
        assertTrue(flags.canWarn(HOUR + 5))
        assertEquals(flags.copy(warned = null), WatchFiles(folder, 2).flags(0))
        for (size in listOf(1, 32768, 32769)) {
            val file = File(folder, "watch-links")
            file.writeBytes(ByteArray(size))
            assertTrue(files.restore(31).isEmpty())
            assertFalse(file.exists())
        }
        for (size in listOf(1, 64, 65)) {
            val file = File(folder, "watch-settings")
            file.writeBytes(ByteArray(size))
            assertEquals(WatchFlags(), files.flags(1))
            assertFalse(file.exists())
        }
    }

    @Test
    fun coldAndWarmTapsUseOnlyThePrivateAlias() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        post("s")
        val cold = shadowOf(active.single { it.id == 1 }.notification.contentIntent).savedIntent
        fun tap(intent: Intent) =
            org.robolectric.Robolectric.buildActivity(TapActivity::class.java, intent)
                .create()
                .destroy()
        tap(cold)
        assertEquals(NoticeDestination("m", "s"), app.watch.opening.value?.target)
        assertTrue(active.isEmpty())
        app.watch.opening.value = null
        val main =
            org.robolectric.Robolectric.buildActivity(
                    MainActivity::class.java,
                    Intent(app, MainActivity::class.java).putExtras(checkNotNull(cold.extras)),
                )
                .create()
        try {
            assertNull(app.watch.opening.value)
            tap(Intent(cold).putExtra("session", "x".repeat(201)))
            assertNull(app.watch.opening.value)
            post("second")
            tap(shadowOf(active.single { it.id == 1 }.notification.contentIntent).savedIntent)
            assertEquals(NoticeDestination("m", "second"), app.watch.opening.value?.target)
        } finally {
            main.destroy()
        }
    }

    @Test
    fun blockedChannelDoesNotStopOtherAlertsOrEnterTheSummary() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val channel = manager.getNotificationChannel("needs-you")
        channel.importance = NotificationManager.IMPORTANCE_NONE
        manager.createNotificationChannel(channel)
        post("s", "needs-you")
        assertTrue(active.isEmpty())
        assertTrue(notices.allowed)
        post("s2")
        assertEquals(
            1,
            active
                .single { it.id == 3 }
                .notification
                .extras
                .getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
                ?.size,
        )
        notices.reconcile("m", snapshot("s2", row.copy(archivedAt = 10)))
        assertTrue(active.isEmpty())
    }

    @Test
    fun oldSummaryCannotDismissReplacement() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        fun deletion() =
            shadowOf(active.single { it.id == 3 }.notification.deleteIntent).savedIntent
        post("s")
        val old = deletion()
        notices.retain(emptySet())
        post("s", "failed")
        NoticeDismissed().onReceive(app, old)
        assertEquals("failed-s", active.single { it.id == 1 }.notification.extras.getString("id"))
        post("other")
        val overlapping = deletion()
        post("s", "finished")
        NoticeDismissed().onReceive(app, overlapping)
        assertEquals("finished-s", active.single { it.id == 1 }.notification.extras.getString("id"))
        NoticeDismissed().onReceive(app, deletion())
        assertTrue(active.isEmpty())
    }

    @Test
    fun thirtyThreeValidRestartRecordsAreRejectedOnRead() {
        val file = File(storage.root, "watch-links")
        java.io.DataOutputStream(file.outputStream()).use { data ->
            data.writeInt(33)
            repeat(33) {
                val id = "machine-$it"
                data.writeInt(id.length)
                data.writeChars(id)
                data.writeLong(-1)
            }
        }
        assertTrue(WatchFiles(storage.root, 1).restore(0).isEmpty())
        assertFalse(file.exists())
    }

    private val automation = NoticeSubject("a".repeat(22), NoticeAbout.AUTOMATION)

    private fun postAutomation(name: String?, screen: NoticeDestination? = null, id: String = "1") =
        notices.show(
            "m",
            "private machine",
            DirectorySnapshot(
                Cursor("epoch", 1),
                listOf(
                        Entity(
                            automation.id,
                            1,
                            EntityData.Schedule(true, 9, 1, LastRun(RunOutcome.FAILED, 1)),
                        )
                    )
                    .associateBy { it.key },
            ),
            SessionNotice(id, automation, "automation-failed", null, 1),
            NoticeDelivery.ALERT,
            screen,
            name,
        )

    private fun title(notification: Notification) =
        notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString()

    @Test
    fun aFailedAutomationHasItsNameAndOpensIt() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val target = NoticeDestination("m", automation)
        postAutomation("Morning briefing", target)
        assertTrue(active.isEmpty())
        postAutomation(null)
        fun shown() = active.single { it.id == 1 }.notification
        assertEquals("An automation", title(shown()))
        notices.named("m", automation.id, "Morning briefing")
        assertEquals("Morning briefing", title(shown()))
        assertEquals("automations", shown().channelId)
        redacted(shown())
        assertEquals(target, shadowOf(shown().contentIntent).savedIntent.opening()?.target)
        val restored = Notices(app)
        restored.reconcile("m", DirectorySnapshot(Cursor("epoch", 1), emptyMap()))
        assertTrue(active.isEmpty())
    }

    @Test
    fun appLockKeepsTheNameOfAnAutomationOutOfItsNotice() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val hiding = Notices(app) { true }
        hiding.show(
            "m",
            "machine",
            DirectorySnapshot(
                Cursor("epoch", 1),
                mapOf(
                    EntityKey("schedule", automation.id) to
                        Entity(
                            automation.id,
                            1,
                            EntityData.Schedule(true, 9, 1, LastRun(RunOutcome.FAILED, 1)),
                        )
                ),
            ),
            SessionNotice("1", automation, "automation-failed", null, 1),
            NoticeDelivery.ALERT,
            null,
            "Morning briefing",
        )
        hiding.named("m", automation.id, "Morning briefing")
        assertEquals("An automation", title(active.single { it.id == 1 }.notification))
    }

    private val guestLink =
        SessionNotice(
            "1",
            NoticeSubject("AAAAAAAAAAAAAAAA", NoticeAbout.GUEST),
            "guest-link",
            null,
            1,
            "A guest link was made for Kim",
            "For a day, for “Kite”",
        )

    private fun showGuest(notices: Notices): Notification {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val directory = DirectorySnapshot(Cursor("epoch", 1), emptyMap())
        notices.show("m", null, directory, guestLink, NoticeDelivery.ALERT, null)
        return active.single { it.id == 1 }.notification
    }

    @Test
    fun aGuestLinkThatWasMadeSaysForWhomAndOutlivesARestart() {
        val shown = showGuest(notices)
        assertEquals("A guest link was made for Kim", title(shown))
        assertEquals(
            "For a day, for “Kite”",
            shown.extras.getCharSequence(Notification.EXTRA_TEXT).toString(),
        )
        assertEquals("guests", shown.channelId)
        assertEquals(
            NoticeDestination("m", guestLink.subject),
            shadowOf(shown.contentIntent).savedIntent.opening()?.target,
        )
        val restored = Notices(app)
        restored.reconcile("m", DirectorySnapshot(Cursor("epoch", 1), emptyMap()))
        assertEquals(1, active.count { it.id == 1 })
    }

    @Test
    fun appLockKeepsTheGuestAndTheSessionOutOfTheNotice() {
        val shown = showGuest(Notices(app) { true })
        assertEquals("A guest link was made", title(shown))
        val all = shown.extras.toString() + shown.publicVersion.extras
        assertFalse(all.contains("Kim") || all.contains("Kite"))
    }

    @Test
    fun theHubBringsANoticeAboutGuestsToo() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val target = NoticeDestination("computer", guestLink.subject)
        val standing = HubNotice.Standing(guestLink, guestLink.title, null, guestLink.text)
        notices.showFromHub(target, "computer", "Lamp", standing, null, silent = false)
        val shown = active.single { it.id == 1 }.notification
        assertEquals("A guest link was made for Kim", title(shown))
        assertEquals(
            "For a day, for “Kite”",
            shown.extras.getCharSequence(Notification.EXTRA_TEXT).toString(),
        )
    }

    private fun change(
        id: String,
        subject: String = "device-kim",
        cause: String = "device-let-in",
    ) =
        SessionNotice(
            id,
            NoticeSubject(subject, NoticeAbout.CHANGE),
            cause,
            null,
            1,
            "Phone of Kim was let in",
        )

    @Test
    fun oneChangeOnSeveralComputersIsOneQuietNoticeWithTheirNames() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        notices.showChange(change("1"), "Lamp")
        notices.showChange(change("2"), "Kiln")
        assertEquals("Phone of Kim was let in", title(shown()))
        assertEquals("Lamp, Kiln", text())
        assertEquals(Notification.GROUP_ALERT_SUMMARY, shown().groupAlertBehavior)
        assertNull(shadowOf(shown().contentIntent).savedIntent.opening()?.target)
        Notices(app).retain(emptySet())
        Notices(app).reconcile("m", snapshot("s"))
        assertEquals("Lamp, Kiln", text())
        Notices(app).hideTexts()
        assertEquals("Lamp, Kiln", text())
        notices.hideTexts()
        assertEquals("Lamp, Kiln", text())
        notices.showChange(change("3", "device-sam"), "Lamp")
        assertEquals(2, active.count { it.id == 1 })
    }

    @Test
    fun togglingPreviewsKeepsTheComputerOnARestoredSharingNotice() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val shared =
            change("1", "mcp-1", "mcp-shared")
                .copy(title = "Tools was shared", text = "MCP server for all your computers")
        Notices(app, { false }).showChange(shared, "Lamp")
        assertEquals("Lamp", text(Notification.EXTRA_BIG_TEXT))
        val restored = Notices(app, { true })
        restored.hideTexts()
        assertEquals("Lamp", text())
        assertEquals("Lamp", text(Notification.EXTRA_BIG_TEXT))
    }

    @Test
    fun aChangeThatWasPutAwayDoesNotComeBackForAnotherComputer() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        notices.showChange(change("1"), "Lamp")
        manager.cancelAll()
        notices.showChange(change("2"), "Kiln")
        assertEquals(0, active.count { it.id == 1 })
    }

    @Test
    fun aSecondChangeOfTheHubIsToldAlsoWhenTheFirstWasPutAway() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        notices.showChange(change("1", "hub", "hub-changed"), "Lamp")
        manager.cancelAll()
        notices.showChange(change("2", "hub", "hub-changed"), "Kiln")
        assertEquals(1, active.count { it.id == 1 })
    }

    @Test
    fun cleanupFailureWorksWithoutASessionAndHidesItsNameWhenLocked() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val failure =
            change("1", "cleanup-one", "worktree-cleanup-failed")
                .copy(title = "Worktree cleanup failed", text = "Open Shop in Archived.")
        Notices(app, { true }).showChange(failure, "Lamp")
        assertEquals("Worktree cleanup failed", title(shown()))
        assertEquals("Open Shop in Archived.", text(Notification.EXTRA_BIG_TEXT))
        Notices(app) { true }.showChange(failure, "Lamp")
        assertEquals("Worktree cleanup failed", title(shown()))
        assertFalse(shown().extras.toString().contains("Shop"))
    }

    @Test
    fun appLockKeepsNamesOutOfAChange() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        Notices(app) { true }.showChange(change("1"), "Lamp")
        assertEquals("A device was let in", title(shown()))
        assertFalse(shown().extras.toString().contains("Kim"))
    }

    private fun finished(asks: Boolean, name: String?, hidden: Boolean = false): Notification {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val line = SessionLine(SessionLineKind.ANSWER, "private answer.")
        Notices(app, { asks }) { hidden }
            .show(
                "m",
                name,
                snapshot("s", row.copy(line = line)),
                SessionNotice("$asks$name$hidden", "s", "finished", null, 1),
                NoticeDelivery.ALERT,
                null,
            )
        return active.single { it.id == 1 }.notification.also(::redacted)
    }

    @Test
    fun switchingOffPreviewsHidesTheAnswerOnARestoredFinish() {
        finished(true, null)
        assertEquals("Finished: private answer.", text())
        assertEquals("Finished: private answer.", text(Notification.EXTRA_BIG_TEXT))
        val restored = Notices(app)
        restored.hideTexts()
        assertEquals("Finished", text())
        assertNull(text(Notification.EXTRA_BIG_TEXT))
    }

    @Test
    fun aFinishSaysHowTheAnswerStartsUnlessSwitchedOffOrLocked() {
        fun Notification.text(name: String) = extras.getCharSequence(name)?.toString()
        val shown = finished(true, null)
        assertEquals("Finished: private answer.", shown.text(Notification.EXTRA_TEXT))
        assertEquals("private project", shown.text(Notification.EXTRA_SUB_TEXT))
        val off = finished(false, "machine")
        assertEquals("Finished", off.text(Notification.EXTRA_TEXT))
        assertEquals("machine · private project", off.text(Notification.EXTRA_SUB_TEXT))
        assertEquals("Finished", finished(true, null, true).text(Notification.EXTRA_TEXT))
    }

    @Test
    fun whatACoordinatorAsksStaysWithoutButtonsUntilNothingWaits() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val ask = NoticeRequest("ask_".padEnd(22, '_'), "question")
        fun directory(needsYou: Long) =
            snapshot(
                    "s",
                    row.copy(
                        state = SessionState.DONE,
                        request = null,
                        unread = false,
                        mission = SessionMission("shop"),
                    ),
                )
                .let {
                    it.copy(
                        entities =
                            it.entities +
                                (EntityKey("mission", "shop") to
                                    Entity("shop", 1, mission(needsYou = needsYou)))
                    )
                }
        notices.show(
            "m",
            "machine",
            directory(1),
            SessionNotice("1", "s", "needs-you", ask, 1),
            NoticeDelivery.ALERT,
            null,
        )
        notices.reconcile("m", directory(1))
        val shown = active.single { it.id == 1 }.notification
        assertTrue(shown.actions.isNullOrEmpty())
        assertEquals("needs-you", shown.channelId)
        assertEquals(
            NoticeDestination("m", "s"),
            shadowOf(shown.contentIntent).savedIntent.opening()?.target,
        )
        notices.reconcile("m", directory(0))
        assertTrue(active.isEmpty())
    }

    private fun fromHub(
        id: String,
        session: String = "s",
        machine: String = "computer",
        cause: String = "needs-you",
        to: Notices = notices,
        directory: Cursor? = null,
    ) {
        val request = NoticeRequest("r", "approval").takeIf { cause == "needs-you" }
        to.showFromHub(
            NoticeDestination(machine, session),
            "computer",
            "kiln",
            HubNotice.Standing(
                SessionNotice(id, session, cause, request, 1),
                "private title",
                "private project",
                "private text",
            ),
            directory,
            silent = false,
        )
    }

    private fun shown() = active.single { it.id == 1 }.notification

    private fun text(name: String = Notification.EXTRA_TEXT) =
        shown().extras.getCharSequence(name)?.toString()

    @Test
    fun aNoticeFromTheHubLooksLikeAnyOtherAndHasNoButtons() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        fromHub("1")
        redacted(shown())
        assertEquals("needs-you", shown().channelId)
        assertEquals("private title", title(shown()))
        assertEquals("private text", text())
        assertEquals("kiln · private project", text(Notification.EXTRA_SUB_TEXT))
        assertTrue(shown().actions.isNullOrEmpty())
        assertEquals(
            NoticeDestination("computer", "s"),
            shadowOf(shown().contentIntent).savedIntent.opening()?.target,
        )
        notices.retain(setOf("m"))
        assertEquals("a computer without a connection keeps its notices", 2, active.size)
        notices.hideTexts()
        assertEquals("Needs you: Approval", text())
        Notices(app).ended("computer", "computer", HubNotice.Ended("1", NoticeSubject("s")))
        assertTrue(active.isEmpty())
    }

    @Test
    fun aRequestSaysWhatIsAskedFromItsFirstPostingAndAfterARestart() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val asking = snapshot("s", row.copy(line = SessionLine(SessionLineKind.REQUEST, "Push?")))
        fun ask(to: Notices, id: String) =
            to.show(
                "m",
                null,
                asking,
                SessionNotice(id, "s", "needs-you", NoticeRequest("r", "approval"), 1),
                NoticeDelivery.ALERT,
                null,
            )
        ask(Notices(app, { false }), "1")
        assertEquals("Needs you: Approval", text())
        ask(Notices(app) { true }, "2")
        assertEquals("Needs you: Approval", text())
        ask(notices, "3")
        redacted(shown())
        assertEquals("Push?", text())
        val restored = Notices(app)
        restored.reconcile("m", asking)
        assertEquals("Push?", text())
        restored.hideTexts()
        assertEquals("Needs you: Approval", text())
        Notices(app).reconcile("m", asking)
        assertEquals("Needs you: Approval", text())
    }

    @Test
    fun appLockAndTheSwitchHoldForTheHubToo() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        fromHub("1", to = Notices(app) { true })
        assertEquals("Session in private project", title(shown()))
        assertEquals("Needs you: Approval", text())
        fromHub("2", to = Notices(app, { false }))
        assertEquals("private title", title(shown()))
        assertEquals("Needs you: Approval", text())
    }

    @Test
    fun theSameNoticeFromTheComputerItselfTakesTheHubsPlaceInSilence() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        fromHub("needs-you-s")
        assertNotEquals(Notification.GROUP_ALERT_SUMMARY, shown().groupAlertBehavior)
        notices.belong("computer", "m")
        assertEquals(NoticeDestination("m", "s").tag, active.single { it.id == 1 }.tag)
        val token = shown().extras.getString("token")
        post("s", "needs-you")
        assertEquals(token, shown().extras.getString("token"))
        assertEquals("epoch", shown().extras.getString("epoch"))
        assertEquals(Notification.GROUP_ALERT_SUMMARY, shown().groupAlertBehavior)
        notices.reconcile("m", snapshot("s", row.copy(unread = false)))
        assertTrue(active.isEmpty())
    }

    @Test
    fun aListThatIsBehindDoesNotTakeAwayWhatTheHubBrought() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        var now = 0L
        val timed = Notices(app, elapsed = { now })
        val read = snapshot("s", row.copy(unread = false))
        val later = read.copy(cursor = Cursor("epoch", 2))
        fromHub("1", machine = "m", to = timed, directory = read.cursor)
        now = 60_000
        timed.reconcile("m", read)
        assertEquals("nothing came over that connection since", 2, active.size)
        fromHub("2", machine = "m", to = timed, directory = read.cursor)
        timed.reconcile("m", later)
        assertEquals("what comes may still be older", 2, active.size)
        now += 10_001
        timed.reconcile("m", later)
        assertTrue(active.isEmpty())
    }

    @Test
    fun aComputerThatSendsMuchPushesOutOnlyItsOwn() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        post("mine")
        repeat(40) { fromHub("$it", "s$it", cause = "finished") }
        assertEquals(24, active.count { it.id == 1 })
        assertTrue(active.any { it.tag == NoticeDestination("m", "mine").tag })
        assertTrue(active.any { it.tag == NoticeDestination("computer", "s39").tag })
    }

    private fun ofProject(
        part: String?,
        data: EntityData.Session,
        known: Boolean = true,
        thread: String? = "Fix the login",
    ): DirectorySnapshot {
        val session = snapshot("s", data.copy(mission = SessionMission("shop", part)))
        val project = Entity("shop", 1, mission(title = "The new shop"))
        val work = thread?.let {
            Entity(
                "login",
                1,
                EntityData.MissionThread(
                    "shop",
                    it,
                    MissionThreadState.WAITING,
                    1,
                    "s",
                    "",
                    "coordinator",
                    null,
                    null,
                    1,
                ),
            )
        }
        val more = listOfNotNull(project.takeIf { known }, work).associateBy { it.key }
        return session.copy(entities = session.entities + more)
    }

    private fun tell(
        directory: DirectorySnapshot,
        cause: String,
        id: String = cause,
        to: Notices = notices,
    ) {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val request = NoticeRequest("r", "approval").takeIf { cause == "needs-you" }
        val notice = SessionNotice(id, "s", cause, request, 1)
        to.show("m", null, directory, notice, NoticeDelivery.ALERT, null)
        redacted(shown())
    }

    private fun ended(line: String?) =
        row.copy(line = line?.let { SessionLine(SessionLineKind.ANSWER, it) })

    private fun lines() =
        active
            .single { it.id == 3 }
            .notification
            .extras
            .getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
            ?.map { it.toString() }

    @Test
    fun aNoticeOfAThreadNamesTheProjectAndTheThread() {
        val asking = row.copy(line = SessionLine(SessionLineKind.REQUEST, "Which colour?"))
        tell(ofProject("login", asking), "needs-you")
        assertEquals("The new shop", title(shown()))
        assertEquals("Fix the login: Which colour?", text())
        assertEquals("Fix the login: Which colour?", text(Notification.EXTRA_BIG_TEXT))
        assertEquals("private project", text(Notification.EXTRA_SUB_TEXT))
        assertEquals(listOf("The new shop · Fix the login: Needs you: Approval"), lines())
        val restored = Notices(app)
        restored.reconcile("m", ofProject("login", asking))
        assertEquals("Fix the login: Which colour?", text())
        restored.hideTexts()
        assertEquals("Fix the login: Needs you: Approval", text())

        tell(ofProject("login", ended("No tests start")), "failed")
        assertEquals("Fix the login: Failed: No tests start", text())
        val again = Notices(app)
        again.hideTexts()
        assertEquals("Fix the login: Failed", text())
        tell(ofProject("login", ended("It works")), "finished")
        assertEquals("Fix the login: Finished: It works", text())
        tell(ofProject("login", ended(null), thread = null), "failed", "2")
        assertEquals("private title: Failed", text())
        tell(ofProject("login", ended(null), thread = "x".repeat(100)), "failed", "3")
        assertEquals("x".repeat(59) + "…: Failed", text())
    }

    @Test
    fun aMessageOfTheCoordinatorIsItsFirstWords() {
        val wrote = ofProject(null, ended("The login works."))
        tell(wrote, "finished")
        assertEquals("The new shop", title(shown()))
        assertEquals("The login works.", text())
        assertEquals(listOf("The new shop · New message"), lines())
        Notices(app).hideTexts()
        assertEquals("New message", text())
        tell(ofProject(null, ended(null)), "finished", "2")
        assertEquals("New message", text())
        tell(wrote, "finished", "3", Notices(app, { false }))
        assertEquals("New message", text())
        tell(wrote, "failed", "4")
        assertEquals("Failed: The login works.", text())
        tell(ofProject(null, ended("The login works."), known = false), "finished", "5")
        assertEquals("private title", title(shown()))
        assertEquals("Finished: The login works.", text())
    }

    @Test
    fun appLockKeepsTheProjectAndTheThreadOutOfTheNotice() {
        val locked = Notices(app) { true }
        for (part in listOf(null, "login")) {
            val asking = row.copy(line = SessionLine(SessionLineKind.REQUEST, "Which colour?"))
            tell(ofProject(part, asking), "needs-you", "1-${part?.length}", locked)
            assertEquals("Session in private project", title(shown()))
            assertEquals("Needs you: Approval", text())
            tell(ofProject(part, ended("It works")), "finished", "2-${part?.length}", locked)
            assertEquals("Session in private project", title(shown()))
            assertEquals("Finished", text())
            for (item in active) for (name in listOf("new shop", "login", "It works")) assertFalse(
                item.notification.extras.toString().contains(name, true)
            )
        }
    }

    @Test
    fun theHubSaysTheWordsOfAProjectAndKeepsTheFolderForTheLock() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        fun hub(to: Notices, id: String) =
            to.showFromHub(
                NoticeDestination("m", "s"),
                "computer",
                "kiln",
                HubNotice.Standing(
                    SessionNotice(id, "s", "needs-you", NoticeRequest("r", "approval"), 1),
                    "The new shop",
                    "website",
                    "Fix the login: Which colour?",
                ),
                null,
                silent = false,
            )
        hub(Notices(app) { true }, "1")
        assertEquals("Session in website", title(shown()))
        assertEquals("Needs you: Approval", text())
        hub(notices, "needs-you")
        assertEquals("The new shop", title(shown()))
        assertEquals("Fix the login: Which colour?", text())
        tell(ofProject("login", row), "needs-you")
        assertEquals("Fix the login: Needs you: Approval", text())
    }
}
