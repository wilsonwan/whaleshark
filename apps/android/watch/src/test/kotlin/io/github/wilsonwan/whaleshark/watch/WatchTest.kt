package io.github.wilsonwan.whaleshark.watch

import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test

class WatchTest {
    private val working =
        EntityData.Session(
            "p",
            "agent",
            "title",
            SessionState.WORKING,
            1,
            1,
            null,
            null,
            null,
            unread = true,
        )
    private val done = working.copy(state = SessionState.DONE)
    private val request = SessionRequest("r", "secret", 1, 1)
    private val asking = working.copy(state = SessionState.NEEDS_YOU, request = request)
    private val needs = SessionNotice("n", "s", "needs-you", NoticeRequest("r", "secret"), 1)
    private val finished = SessionNotice("f", "s", "finished", null, 2)

    private fun directory(row: EntityData.Session, epoch: String = "e") =
        DirectorySnapshot(Cursor(epoch, 1), mapOf(EntityKey("session", "s") to Entity("s", 1, row)))

    @Test
    fun statesAndSnooze() {
        for (state in SessionState.entries) assertEquals(
            state in listOf(SessionState.WORKING, SessionState.NEEDS_YOU),
            watched(directory(working.copy(state = state)), 0).isNotEmpty(),
        )
        assertTrue(watched(directory(working.copy(archivedAt = 0)), 0).isEmpty())
        val snoozed =
            directory(working.copy(snoozedUntil = 60000, hold = SessionHold("background", 90000)))
        assertTrue(watched(snoozed, 59999).isEmpty())
        assertEquals(setOf("s"), watched(snoozed, 60000))
    }

    @Test
    fun reachingAComputerForANoticeEndsSoonAndWithoutAWord() {
        val watch = Watch()
        watch.reach(1000)
        assertTrue(watch.held && watch.reaching)
        assertEquals(121_000L, watch.deadline)
        assertFalse(watch.disconnected(120_999))
        assertTrue(watch.held)
        assertFalse(watch.disconnected(121_000))
        assertFalse(watch.held)
        watch.reach(200_000)
        watch.connected(320_000)
        assertFalse(watch.held)
        watch.reach(400_000)
        watch.update(directory(asking), 0, 401_000, true)
        assertFalse(watch.reaching)
        assertEquals(setOf("s"), watch.sessions)
        watch.reach(402_000)
        assertFalse(watch.reaching)
        assertFalse(watch.disconnected(402_000))
        assertTrue(watch.disconnected(402_000 + HOUR))
    }

    @Test
    fun deadlineUsesElapsedEvenWithNoWallTimeChange() {
        val watch = Watch()
        fun update(row: EntityData.Session, now: Long) = watch.update(directory(row), 0, now, true)
        update(working, 0)
        update(done, 2)
        update(done, 30001)
        assertTrue(watch.held)
        update(done, 30002)
        assertFalse(watch.held)
        update(working, 40000)
        update(done, 40001)
        watch.delivered(finished, directory(done))
        assertFalse(watch.held)
        update(working, 50000)
        val queued = done.copy(queue = SessionQueue(1, 1))
        update(queued, 50001)
        watch.delivered(finished, directory(queued))
        assertTrue(watch.held)
        update(working, 50002)
        assertNull(watch.deadline)
        assertFalse(watch.disconnected(50003))
        assertTrue(watch.active)
        assertFalse(watch.disconnected(50003 + HOUR - 1))
        assertTrue(watch.disconnected(50003 + HOUR))
        assertFalse(watch.held)
    }

    @Test
    fun noGraceAfterArchiveSnoozeOrDropAndRestoresAreIndependent() {
        val a = Watch()
        val b = Watch()
        a.restore(100)
        b.restore(200)
        a.update(directory(done), 0, 300, true)
        assertFalse(a.held)
        assertTrue(b.pending)
        assertTrue(b.disconnected(200 + HOUR))
        for (row in listOf(working.copy(snoozedUntil = 1), working.copy(archivedAt = 1), done)) {
            a.update(directory(working), 0, 400, true)
            a.update(directory(row), 0, 401, true)
            assertEquals(row == done, a.held)
            a.disconnected(402)
            assertFalse(a.held)
        }
    }

    @Test
    fun removalAndKinds() {
        assertTrue(needs.matches(asking))
        for (row in
            listOf(
                null,
                working,
                asking.copy(unread = false),
                asking.copy(archivedAt = 0),
                asking.copy(request = request.copy(id = "other")),
                asking.copy(request = request.copy(kind = "trust")),
            )) assertFalse(needs.matches(row))
        assertTrue(finished.matches(working.copy(snoozedUntil = 900)))
        assertFalse(finished.copy(cause = "other").matches(working))
        for (kind in listOf("approval", "question", "trust", "secret", "other")) {
            val n = needs.copy(request = NoticeRequest("r", kind))
            assertEquals(
                if (kind == "other") "Needs you"
                else "Needs you: " + kind.replaceFirstChar { it.uppercase() },
                n.words(),
            )
        }
    }

    @Test
    fun firstGrantReconnectAndReusedIds() {
        val history = NoticeHistory()
        val modes = mutableListOf<NoticeDelivery>()
        fun receive(
            n: SessionNotice,
            epoch: String = "e",
            grant: Boolean = false,
            events: List<SessionNotice> = emptyList(),
        ) {
            history.receive(
                directory(asking, epoch),
                StandingNotifications(epoch, listOf(n)),
                events.map { SentNotification(epoch, it) },
                grant,
            ) { _, mode ->
                modes.add(mode)
                !grant
            }
        }
        receive(needs)
        receive(needs, grant = true)
        receive(needs, grant = true)
        receive(finished, events = listOf(needs, finished, finished.copy(id = "new", at = 3)))
        assertEquals(
            listOf(
                NoticeDelivery.SILENT,
                NoticeDelivery.SILENT,
                NoticeDelivery.ALERT,
                NoticeDelivery.ALERT,
            ),
            modes,
        )
        history.closed()
        receive(finished.copy(id = "old"))
        receive(finished, "next")
        assertEquals(listOf(NoticeDelivery.SKIP, NoticeDelivery.SKIP), modes.takeLast(2))
    }

    @Test
    fun boundedEventsAndNewerStandingNotice() {
        val batch = NoticeBatch()
        repeat(101) {
            batch.hold(SentNotification("e", finished.copy(id = "$it", at = it.toLong())))
        }
        val events = batch.drain()
        assertEquals(100, events.size)
        assertEquals("1", events.first().notification.id)
        val ids = mutableListOf<String>()
        NoticeHistory().receive(
            directory(done),
            StandingNotifications("e", listOf(finished.copy(at = 1000))),
            events,
            false,
        ) { n, _ ->
            ids.add(n.id)
            false
        }
        assertEquals(listOf("f"), ids)
    }

    @Test
    fun aNoticeAboutGuestsNeedsNoSessionAndIsToldOnceAlsoWhenItStood() {
        val directory = DirectorySnapshot(Cursor("e", 1), emptyMap())
        fun guest(id: String, about: String) =
            SessionNotice(
                id,
                NoticeSubject(about, NoticeAbout.GUEST),
                "guest-link",
                null,
                1,
                "Made",
            )
        assertTrue(guest("a", "one").matches(directory))
        val history = NoticeHistory()
        val told = mutableListOf<Pair<String, NoticeDelivery>>()
        fun receive(reply: StandingNotifications?, vararg events: SessionNotice) =
            history.receive(
                directory,
                reply,
                events.map { SentNotification("e", it) },
                false,
            ) { n, mode ->
                told.add(n.id to mode)
                false
            }
        receive(StandingNotifications("e", listOf(guest("a", "one"))))
        receive(null, guest("b", "two"), guest("b", "two"))
        assertEquals(listOf("a" to NoticeDelivery.SILENT, "b" to NoticeDelivery.ALERT), told)
        val hub = NoticeSubject("hub", NoticeAbout.CHANGE)
        history.closed()
        receive(StandingNotifications("e", listOf(SessionNotice("c", hub, "hub-changed", null, 1))))
        assertEquals("c" to NoticeDelivery.SILENT, told.last())
    }

    @Test
    fun aFailedAutomationIsToldOnceAndHoldsUntilALaterRunEnds() {
        val id = "a".repeat(22)
        fun directory(outcome: RunOutcome?) =
            DirectorySnapshot(
                Cursor("e", 1),
                listOfNotNull(
                        outcome?.let {
                            Entity(id, 1, EntityData.Schedule(true, 9, 1, LastRun(it, 1)))
                        }
                    )
                    .associateBy { it.key },
            )
        val failed =
            SessionNotice(
                "a",
                NoticeSubject(id, NoticeAbout.AUTOMATION),
                "automation-failed",
                null,
                1,
            )
        assertEquals("Automation failed", failed.words())
        for (outcome in RunOutcome.entries) assertEquals(
            outcome == RunOutcome.FAILED || outcome == RunOutcome.STARTING,
            failed.matches(directory(outcome)),
        )
        assertFalse(failed.matches(directory(null)))
        assertFalse(failed.copy(cause = "finished").matches(directory(RunOutcome.FAILED)))

        val history = NoticeHistory()
        val told = mutableListOf<String>()
        fun receive(reply: StandingNotifications?, vararg events: SessionNotice) =
            history.receive(
                directory(RunOutcome.FAILED),
                reply,
                events.map { SentNotification("e", it) },
                false,
            ) { n, _ ->
                told.add(n.id)
                false
            }
        receive(StandingNotifications("e", emptyList()), failed)
        receive(null, failed, failed.copy(id = "b", at = 2))
        assertEquals(listOf("a", "b"), told)
    }

    @Test
    fun matchingRequestStillRequiresNeedsYouState() {
        assertFalse(needs.matches(asking.copy(state = SessionState.WORKING)))
    }

    @Test fun snapshotSupersedesEqualTimeEvents() = overlappingBatch(10)

    @Test fun snapshotSupersedesEventsAfterClockRollback() = overlappingBatch(5)

    private fun overlappingBatch(latestTime: Long) {
        val history = NoticeHistory()
        val old = finished.copy(id = "old", at = 10)
        val latest = finished.copy(id = "new", at = latestTime)
        val seen = mutableListOf<String>()
        fun subscribe(list: List<SessionNotice>, vararg events: SessionNotice) {
            history.receive(
                directory(done),
                StandingNotifications("e", list),
                events.map { SentNotification("e", it) },
                false,
            ) { n, _ ->
                seen.add(n.id)
                false
            }
        }
        subscribe(emptyList())
        subscribe(listOf(latest), old, latest)
        subscribe(listOf(latest))
        assertEquals(listOf("new"), seen)
        val next = finished.copy(id = "next", at = 1)
        subscribe(listOf(latest), old, latest, next)
        subscribe(listOf(next))
        assertEquals(listOf("new", "next"), seen)
    }

    @Test
    fun whatACoordinatorAsksStaysUntilNothingOfItsProjectWaits() {
        val ask = SessionNotice("n", "s", "needs-you", NoticeRequest("a".repeat(22), "question"), 1)
        val coordinator = done.copy(unread = false, mission = SessionMission("m"))
        val mission = EntityData.Mission("First release", "", false, "s", 1, 2, 1, 0, 1, 1, null)
        fun waits(row: EntityData.Session, of: EntityData.Mission? = mission) =
            ask.matches(
                DirectorySnapshot(
                    Cursor("e", 1),
                    buildMap {
                        put(EntityKey("session", "s"), Entity("s", 1, row))
                        if (of != null) put(EntityKey("mission", "m"), Entity("m", 1, of))
                    },
                )
            )
        assertTrue(waits(coordinator))
        assertTrue(waits(coordinator.copy(state = SessionState.WORKING)))
        assertFalse(waits(coordinator, mission.copy(needsYou = 0)))
        assertFalse(waits(coordinator, mission.copy(archivedAt = 1)))
        assertFalse(waits(coordinator, null))
        assertFalse(waits(coordinator.copy(archivedAt = 1)))
        assertFalse(waits(coordinator.copy(mission = SessionMission("m", "part"))))
        assertFalse(waits(done))
    }
}
