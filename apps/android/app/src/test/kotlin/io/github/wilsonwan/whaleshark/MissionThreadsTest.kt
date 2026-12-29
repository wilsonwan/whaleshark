package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.ThreadGroup.ARCHIVED
import io.github.wilsonwan.whaleshark.ThreadGroup.IDLE
import io.github.wilsonwan.whaleshark.ThreadGroup.LANDING
import io.github.wilsonwan.whaleshark.ThreadGroup.PINNED
import io.github.wilsonwan.whaleshark.ThreadGroup.RESOLVED
import io.github.wilsonwan.whaleshark.ThreadGroup.REVIEW
import io.github.wilsonwan.whaleshark.ThreadGroup.SUGGESTED
import io.github.wilsonwan.whaleshark.ThreadGroup.WAITING
import io.github.wilsonwan.whaleshark.ThreadGroup.WORKING
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import org.junit.Assert.*
import org.junit.Test

private const val SHOP = "shop"
private const val OWN = "own"
private const val MINUTE = 60_000L

class MissionThreadsTest {
    private val now = 1_000 * MINUTE

    private fun part(
        id: String = "pay",
        state: PartState = PartState.WORKING,
        session: String? = OWN,
        note: String = "",
        pulls: List<Long> = emptyList(),
        updatedAt: Long = 1,
    ) = MissionPart(id, "Part $id", state, note, session, pulls, updatedAt)

    private fun ask(
        id: String = "ask",
        look: Boolean = false,
        part: String? = null,
        session: String? = null,
        at: Long = 1,
    ) = MissionAsk(id, look, !look, "Text of $id", emptyList(), part, session, null, at)

    private fun detail(
        parts: List<MissionPart>,
        asks: List<MissionAsk> = emptyList(),
    ): MissionDetail {
        val agent = MissionAgent("fake")
        val plan = MissionPlan("Shop", "", "Sell kites", listOf("p"), agent, agent)
        val mission = Mission(SHOP, plan, null, "chat", 0, 1, 1, null)
        return MissionDetail(mission, parts, emptyList(), asks, emptyList())
    }

    private fun works(
        state: SessionState = SessionState.IDLE,
        part: String? = "pay",
        at: Long = 1,
        kind: String? = null,
        parent: String? = null,
    ) = session(state, at, kind).copy(mission = SessionMission(SHOP, part), parent = parent)

    private fun pull(state: String) =
        SessionPull(12, state, "none", 0, 0, null, supportsWatch = false)

    private fun sections(
        parts: List<MissionPart>,
        asks: List<MissionAsk> = emptyList(),
        vararg sessions: Pair<String, EntityData>,
    ) = missionThreads(detail(parts, asks), snapshot(*sessions)).sections()

    private fun List<ThreadSection>.names() = associate { section ->
        section.group to section.rows.map { row -> row.items.map { it.key } }
    }

    private fun thread(
        part: MissionPart,
        vararg sessions: Pair<String, EntityData>,
        asks: List<MissionAsk> = emptyList(),
    ) = missionThreads(detail(listOf(part), asks), snapshot(*sessions)).threads.single()

    private fun own(session: EntityData.Session) = OWN to session

    private val background =
        SessionBackground("b", BackgroundKind.entries.first(), "Dev server", 1, null, true, null)

    @Test
    fun everyThreadStandsInTheGroupOfWhatItNeeds() {
        val asks = works(SessionState.NEEDS_YOU, kind = "approval")
        val done = works(SessionState.DONE)
        val goes = works(SessionState.WORKING)
        val open = done.copy(pullRequest = pull("open"))
        val failed = works(SessionState.ERROR)
        val queue = SessionQueue(1, 1)
        val finished = part(state = PartState.DONE)
        val question = ask(part = "pay")
        fun below(state: SessionState) = "below" to works(state, parent = OWN)
        class Case(
            val name: String,
            val group: ThreadGroup,
            val part: MissionPart,
            vararg val sessions: Pair<String, EntityData>,
            val asks: List<MissionAsk> = emptyList(),
        )
        val cases =
            listOf(
                Case("archived session", ARCHIVED, part(), own(goes.copy(archivedAt = 5))),
                Case("session not listed", ARCHIVED, part()),
                Case("done part of an archived session", ARCHIVED, finished),
                Case("done", RESOLVED, finished, own(done)),
                Case(
                    "done without a session",
                    RESOLVED,
                    part(state = PartState.DONE, session = null),
                ),
                Case("done, works again", WORKING, finished, own(goes)),
                Case(
                    "done, held by a tool",
                    WORKING,
                    finished,
                    own(done.copy(hold = SessionHold("Build", 9))),
                ),
                Case("done, asks", WAITING, finished, own(asks)),
                Case("next", SUGGESTED, part(state = PartState.NEXT, session = null)),
                Case("the directory knows its session", WORKING, part(session = null), own(goes)),
                Case(
                    "a subagent is not its own session",
                    SUGGESTED,
                    part(state = PartState.NEXT, session = null),
                    below(SessionState.WORKING),
                ),
                Case(
                    "question",
                    WAITING,
                    part(),
                    own(works(SessionState.NEEDS_YOU, kind = "question")),
                ),
                Case("permission", WAITING, part(), own(asks)),
                Case("subagent asks", WAITING, part(), own(goes), below(SessionState.NEEDS_YOU)),
                Case("coordinator asks", WAITING, part(), own(goes), asks = listOf(question)),
                Case(
                    "coordinator asks about the session",
                    WAITING,
                    part(),
                    own(goes),
                    asks = listOf(ask(session = OWN)),
                ),
                Case("failed", WAITING, part(), own(failed)),
                Case(
                    "usage limit",
                    WORKING,
                    part(),
                    own(failed.copy(limitAction = LimitAction.NONE)),
                ),
                Case(
                    "works with an open pull request",
                    WORKING,
                    part(),
                    own(goes.copy(pullRequest = pull("open"))),
                ),
                Case("subagent works", WORKING, part(), own(done), below(SessionState.WORKING)),
                Case(
                    "archived subagent",
                    IDLE,
                    part(),
                    own(done),
                    "below" to asks.copy(parent = OWN, archivedAt = 5),
                ),
                Case(
                    "held by a tool",
                    WORKING,
                    part(),
                    own(done.copy(hold = SessionHold("Build", 9))),
                ),
                Case("queued message", WORKING, part(), own(done.copy(queue = queue))),
                Case(
                    "stopped with a queued message",
                    IDLE,
                    part(),
                    own(works(SessionState.STOPPED).copy(queue = queue)),
                ),
                Case("empty queue", IDLE, part(), own(done.copy(queue = SessionQueue(0, 4)))),
                Case("open pull request", REVIEW, part(), own(open)),
                Case("draft", IDLE, part(), own(done.copy(pullRequest = pull("draft")))),
                Case("merged", IDLE, part(), own(done.copy(pullRequest = pull("merged")))),
                Case("closed", IDLE, part(), own(done.copy(pullRequest = pull("closed")))),
                Case(
                    "a result to look at",
                    REVIEW,
                    part(),
                    own(done),
                    asks = listOf(ask(look = true, part = "pay")),
                ),
                Case("rests", IDLE, part(), own(done)),
                Case("stopped", IDLE, part(), own(works(SessionState.STOPPED))),
                Case(
                    "background work",
                    IDLE,
                    part(),
                    own(done.copy(background = listOf(background))),
                ),
                Case("pinned", PINNED, part(), own(done.copy(pinnedAt = 3))),
                Case("pinned, asks", PINNED, part(), own(asks.copy(pinnedAt = 3))),
                Case("pinned, done", RESOLVED, finished, own(done.copy(pinnedAt = 3))),
            )
        for (case in cases) {
            val found =
                missionThreads(detail(listOf(case.part), case.asks), snapshot(*case.sessions))
            assertEquals(case.name, case.group, found.threads.single().group)
        }
        assertEquals(ThreadState.WAITING, thread(part(), own(asks.copy(pinnedAt = 3))).state)
    }

    @Test
    fun theNewestSessionWithoutAParentIsItsOwn() {
        val goes = works(SessionState.WORKING)
        val found =
            thread(
                part(session = null),
                "old" to works(SessionState.DONE).copy(created = 1),
                "new" to goes.copy(created = 2),
                "below" to goes.copy(created = 3, parent = "new"),
            )
        assertEquals("new", found.own)
    }

    @Test
    fun aRequestOfASessionThatTwoPartsNameStandsBelowOne() {
        val asks = works(SessionState.NEEDS_YOU, kind = "approval")
        val sections = sections(listOf(part(), part("cart")), emptyList(), own(asks))
        assertEquals(
            mapOf(WAITING to listOf(listOf("thread-cart"), listOf("thread-pay", "request-own"))),
            sections.names(),
        )
    }

    @Test
    fun whatWaitedLongestIsFirstAndElseWhatWasActiveLast() {
        fun at(part: String, state: SessionState, at: Long, asked: Long? = null) =
            "s-$part" to
                works(state, part, at)
                    .copy(request = asked?.let { SessionRequest("r", "question", it, 1) })
        fun of(vararg ids: String) = ids.map { part(it, session = "s-$it") }
        val parts =
            of("late", "early", "equal", "b", "a", "new") +
                listOf("two", "one").map { part(it, PartState.NEXT, null) } +
                part("older", PartState.DONE, null, updatedAt = 5) +
                part("newer", PartState.DONE, null, updatedAt = 6)
        val sections =
            sections(
                parts,
                listOf(ask("lost", at = 25), ask("seen", look = true, at = 9)),
                at("late", SessionState.NEEDS_YOU, 1, asked = 30),
                at("early", SessionState.NEEDS_YOU, 90, asked = 20),
                at("equal", SessionState.NEEDS_YOU, 50, asked = 20),
                at("b", SessionState.DONE, 7),
                at("a", SessionState.DONE, 7),
                at("new", SessionState.DONE, 8),
            )
        assertEquals(
            mapOf(
                WAITING to
                    listOf(
                        listOf("thread-early", "request-s-early"),
                        listOf("thread-equal", "request-s-equal"),
                        listOf("ask-lost"),
                        listOf("thread-late", "request-s-late"),
                    ),
                REVIEW to listOf(listOf("ask-seen")),
                IDLE to listOf(listOf("thread-new"), listOf("thread-a"), listOf("thread-b")),
                SUGGESTED to listOf(listOf("thread-two"), listOf("thread-one")),
                RESOLVED to listOf(listOf("thread-newer"), listOf("thread-older")),
            ),
            sections.names(),
        )
    }

    @Test
    fun requestsStandBelowTheirThread() {
        fun asks(at: Long, parent: String? = null, part: String? = "pay") =
            works(SessionState.NEEDS_YOU, part, parent = parent)
                .copy(request = SessionRequest("r", "approval", at, 1))
        val sections =
            sections(
                listOf(part()),
                listOf(ask("why", part = "pay"), ask("shown", look = true, session = OWN)),
                own(asks(9).copy(pinnedAt = 3)),
                "below" to asks(4, OWN),
                "gone" to asks(5, part = "unknown"),
                "chat" to asks(7, part = null),
                "helper" to asks(6, "chat", part = null),
                "other" to asks(1).copy(mission = SessionMission("another", "pay")),
            )
        assertEquals(
            mapOf(
                PINNED to
                    listOf(
                        listOf("thread-pay", "request-below", "request-own", "ask-why", "ask-shown")
                    ),
                WAITING to
                    listOf(
                        listOf("request-gone"),
                        listOf("request-helper"),
                        listOf("coordinator-asks"),
                    ),
            ),
            sections.names(),
        )
    }

    @Test
    fun anAskAboutAThreadThatNeedsNothingIsARowOfItsOwn() {
        val asks =
            listOf(
                ask("question", part = "pay"),
                ask("result", look = true, part = "pay"),
                ask("lost", part = "unknown"),
            )
        val sections =
            sections(
                listOf(part(state = PartState.DONE)),
                asks,
                own(works(SessionState.DONE)),
            )
        assertEquals(
            mapOf(
                WAITING to listOf(listOf("ask-lost"), listOf("ask-question")),
                REVIEW to listOf(listOf("ask-result")),
                RESOLVED to listOf(listOf("thread-pay")),
            ),
            sections.names(),
        )
        val item = sections.first().rows.last().items.single() as ThreadItem.Asked
        assertEquals("pay", item.thread?.id)
        assertFalse(item.below)
    }

    @Test
    fun aRowSaysTheFirstThingThereIsToSay() {
        val done = works(SessionState.DONE)
        val says = SessionLine(SessionLineKind.STEP, "Runs the\ntests")
        val noted = part(note = "Waits for the texts", pulls = listOf(12, 13))
        fun line(part: MissionPart, session: EntityData.Session) = thread(part, own(session)).line()
        with(ColorTokens) {
            assertEquals(
                Status("Asks for an approval", statusApprBadgeFg),
                line(noted, works(SessionState.NEEDS_YOU, kind = "approval")),
            )
            assertEquals(
                Status("Runs the tests", statusApprBadgeFg),
                line(noted, works(SessionState.NEEDS_YOU, kind = "approval").copy(line = says)),
            )
            val failed = works(SessionState.ERROR).copy(line = says)
            assertEquals(Status("Stopped with an error", statusError), line(noted, failed))
            assertEquals(
                Status("Waits for the usage limit", textMuted),
                line(noted, failed.copy(limitAction = LimitAction.CONTINUE)),
            )
            assertEquals(
                Status("Stopped", textMuted),
                line(noted, works(SessionState.STOPPED).copy(line = says)),
            )
            assertEquals(Status("Runs the tests", textMuted), line(noted, done.copy(line = says)))
            assertEquals(Status("Waits for the texts", textMuted), line(noted, done))
            assertEquals(Status("#12, #13", textMuted), line(noted.copy(note = ""), done))
        }
        assertNull(line(part(), done))
        assertNull(line(noted.copy(state = PartState.DONE), done.copy(line = says)))
        val asking = works(SessionState.NEEDS_YOU, kind = "question", parent = OWN)
        assertEquals(
            "Has a question for you",
            thread(noted, own(works(SessionState.WORKING).copy(line = says)), "below" to asking)
                .line()
                ?.words,
        )
    }

    @Test
    fun aRowSaysThatThePauseCutItsSessionOffAfterAQuestionOrAFailure() {
        val said = SessionLine(SessionLineKind.ANSWER, "Half of it")
        val noted = part(note = "Testing", pulls = listOf(7))
        fun line(session: EntityData.Session, cutOff: List<String>, part: MissionPart = noted) =
            thread(
                    part,
                    own(session),
                    SHOP to
                        EntityData.Mission(
                            "Shop",
                            "",
                            false,
                            "chat",
                            0,
                            1,
                            0,
                            0,
                            1,
                            1,
                            null,
                            pausedAt = 1,
                            cutOff = cutOff,
                        ),
                )
                .line()
                ?.words
        val stopped = works(SessionState.STOPPED).copy(line = said)
        val cut = listOf("chat", OWN)
        assertEquals("Stopped by the pause", line(stopped, cut))
        assertEquals("Stopped by the pause", line(works(SessionState.DONE).copy(line = said), cut))
        assertEquals("Stopped", line(stopped, listOf("chat")))
        val asks = works(SessionState.NEEDS_YOU, kind = "approval")
        assertEquals("Asks for an approval", line(asks, cut))
        assertEquals("Stopped with an error", line(works(SessionState.ERROR), cut))
        assertNull(line(stopped, cut, noted.copy(state = PartState.DONE)))
    }

    @Test
    fun aRowIsHeardAsOneSentence() {
        val session =
            works(SessionState.DONE, at = now - 4 * MINUTE)
                .copy(
                    unread = true,
                    pinnedAt = 3,
                    line = SessionLine(SessionLineKind.ANSWER, "All\u202e done"),
                    pullRequest = pull("open"),
                )
        assertEquals(
            "Part pay, ready for review, All${hiddenMark('\u202e')} done, unread, 1 pull request, open, " +
                "4 min ago",
            thread(part(), own(session)).label(now),
        )
        val finished = part(state = PartState.DONE, note = "Merged", updatedAt = now)
        assertEquals("Part pay, resolved, just now", thread(finished, own(session)).label(now))
        val next = part(state = PartState.NEXT, session = null, note = "After the cart")
        assertEquals("Part pay, suggested, After the cart", thread(next).label(now))
    }

    private fun listed(
        state: MissionThreadState,
        session: String? = OWN,
        title: String = "Now",
        mission: String = SHOP,
        about: String = "",
        suggestion: ThreadSuggestion? = null,
    ) =
        "pay" to
            EntityData.MissionThread(
                mission,
                title,
                state,
                1,
                session,
                about,
                "coordinator",
                null,
                null,
                1,
                suggestion,
            )

    @Test
    fun aThreadOnAnotherComputerSaysWhichFirst() {
        val desk = ThreadElsewhere("7d1f0c52-3a84-4b6e-9f2d-5c8a1e6b0d94", "Desk", "there")
        fun elsewhere(state: MissionThreadState, on: ThreadElsewhere = desk) =
            listed(state, session = null).let { (id, data) -> id to data.copy(on = on) }

        fun thread(
            state: MissionThreadState,
            note: String = "",
            on: ThreadElsewhere = desk,
            asks: List<MissionAsk> = emptyList(),
        ) =
            thread(
                part(session = null, note = note),
                elsewhere(state, on),
                asks = asks,
            )
        val works = thread(MissionThreadState.WORKING, note = "Testing")
        assertEquals(WORKING, works.group)
        assertEquals("On Desk · Testing", works.line()?.words)
        assertEquals("Now, working, On Desk · Testing, 16 h ago", works.label(now))
        assertEquals("On Desk", thread(MissionThreadState.IDLE).line()?.words)
        assertEquals("On Desk", thread(MissionThreadState.RESOLVED, note = "Merged").line()?.words)
        val archived = thread(MissionThreadState.ARCHIVED, note = "Tests passed")
        assertEquals(ARCHIVED, archived.group)
        assertEquals("On Desk · Tests passed", archived.line()?.words)
        val away = desk.copy(unreachable = true)
        assertEquals(
            "On Desk, which is away",
            thread(MissionThreadState.WORKING, on = away).line()?.words,
        )
        val shop = SHOP to mission().copy(cutOff = listOf("away-for:${desk.computer}:there"))
        val rests = elsewhere(MissionThreadState.IDLE)
        assertEquals(
            "On Desk · Stopped by the pause",
            thread(part(session = null), rests, shop).line()?.words,
        )
        val asked = listOf(ask("why", part = "pay"))
        assertTrue(thread(MissionThreadState.WAITING, asks = asked).keepsAsks)
        val face = ThreadFace("Now", ThreadState.WORKING, place = "On Desk")
        assertEquals("Started the thread Now, working, On Desk", face.heard(STARTED))
    }

    @Test
    fun inAnArchivedProjectThePlanSaysWhereAThreadRan() {
        val desk = ThreadElsewhere("7d1f0c52-3a84-4b6e-9f2d-5c8a1e6b0d94", "Desk", "there")
        val ran = part(session = null).copy(on = desk)
        val open = detail(listOf(ran, part("tea", session = null)))
        val archived = open.copy(mission = open.mission.copy(archivedAt = 5))
        val (there, never) = missionThreads(archived, snapshot()).threads
        assertEquals(ARCHIVED, there.group)
        assertEquals("On Desk", there.line()?.words)
        assertEquals(SUGGESTED, never.group)
        assertEquals(IDLE, thread(ran).group)

        val local = own(works(SessionState.WORKING))
        val fromPlan = missionThreads(archived, snapshot(local)).threads.first()
        assertEquals(ARCHIVED, fromPlan.group)
        assertNull(fromPlan.own)
        assertEquals(IDLE, thread(ran, local).group)
    }

    @Test
    fun whatTheServerSaysOfAThreadIsFirst() {
        val rests = own(works(SessionState.DONE))
        val groups =
            mapOf(
                MissionThreadState.ARCHIVED to ARCHIVED,
                MissionThreadState.RESOLVED to RESOLVED,
                MissionThreadState.QUEUED to WORKING,
                MissionThreadState.SUGGESTED to SUGGESTED,
                MissionThreadState.WAITING to WAITING,
                MissionThreadState.WORKING to WORKING,
                MissionThreadState.LANDING to LANDING,
                MissionThreadState.REVIEW to REVIEW,
                MissionThreadState.IDLE to IDLE,
            )
        assertEquals(MissionThreadState.entries.toSet(), groups.keys)
        for ((state, group) in groups) {
            val thread = thread(part(state = PartState.NEXT), rests, listed(state))
            assertEquals(state.wire, group, thread.group)
            assertEquals("Now", thread.title)
            assertEquals(OWN, thread.own)
        }
        val queued = thread(part(session = null), listed(MissionThreadState.QUEUED, null))
        assertEquals(ThreadState.QUEUED, queued.state)
        assertEquals("Starts when there is room", queued.line()?.words)
        val begins = ThreadSuggestion("l1", starting = true)
        val starting =
            thread(
                part(session = null),
                listed(MissionThreadState.QUEUED, null, suggestion = begins),
            )
        assertEquals("Starting", starting.line()?.words)
        val other = listed(MissionThreadState.WAITING, mission = "another")
        assertEquals("of another project", IDLE, thread(part(), rests, other).group)
        assertEquals("Part pay", thread(part(), rests).title)
    }

    @Test
    fun aDeletedConversationKeepsTheResolvedSignFromTheServer() {
        val listed = listed(MissionThreadState.RESOLVED, session = null)
        for (state in listOf(PartState.WORKING, PartState.CHECKING, PartState.DONE)) {
            val row = thread(part(state = state, session = null), listed)
            assertEquals(ThreadState.RESOLVED, row.state)
            assertEquals(RESOLVED, row.group)
            assertNull(row.own)
        }
    }

    @Test
    fun aSuggestionSaysWhatItIsAboutOrWhyItDidNotStart() {
        val next = part(state = PartState.NEXT, session = null, note = "After the cart")
        fun line(about: String, failed: Boolean = false) =
            thread(
                    next,
                    listed(
                        MissionThreadState.SUGGESTED,
                        null,
                        about = about,
                        suggestion = ThreadSuggestion("l1", failed = failed),
                    ),
                )
                .line()
        assertEquals("Takes cards", line("Takes cards")?.words)
        assertEquals("After the cart", line("")?.words)
        val failed = line("The folder is gone.", failed = true)
        assertEquals("The folder is gone.", failed?.words)
        assertEquals(ColorTokens.statusError, failed?.color)
    }

    @Test
    fun aSuggestionThatWasPutAwayStandsUnderArchived() {
        val away = listed(MissionThreadState.ARCHIVED, null)
        val section = sections(emptyList(), emptyList(), away).single()
        assertEquals(ARCHIVED, section.group)
        val thread = missionThreads(detail(emptyList()), snapshot(away)).threads.single()
        assertEquals("Put away", thread.line()?.words)
        assertTrue(thread.isNotStarted)
        val elsewhere = listed(MissionThreadState.ARCHIVED, null, mission = "another")
        val began = listed(MissionThreadState.ARCHIVED)
        for (other in
            listOf(elsewhere, began, listed(MissionThreadState.SUGGESTED, null))) assertTrue(
            sections(emptyList(), emptyList(), other).isEmpty()
        )
        assertEquals(1, missionThreads(detail(listOf(part())), snapshot(away)).threads.size)
    }

    @Test
    fun aThreadThatMergesByItselfStandsBetweenThoseThatWorkAndThoseAtRest() {
        val open = works(SessionState.DONE, at = now).copy(pullRequest = pull("open"))
        val lands = listed(MissionThreadState.LANDING)
        fun listedAs(part: String, state: MissionThreadState) =
            part to listed(state, session = "s-$part").second
        val states =
            listOf(
                "rest" to MissionThreadState.IDLE,
                "land" to MissionThreadState.LANDING,
                "work" to MissionThreadState.WORKING,
                "look" to MissionThreadState.REVIEW,
            )
        val sessions = states.flatMap { (id, state) ->
            listOf("s-$id" to open.copy(mission = SessionMission(SHOP, id)), listedAs(id, state))
        }
        val sections =
            sections(
                states.map { (id) -> part(id, session = "s-$id") },
                emptyList(),
                *sessions.toTypedArray(),
            )
        assertEquals(listOf(REVIEW, WORKING, LANDING, IDLE), sections.map { it.group })
        assertTrue(sections.all { it.opens(archived = false) })
        assertEquals("landing", LANDING.key)

        val thread = thread(part(), own(open), lands)
        assertEquals("Now, landing, 1 pull request, open, just now", thread.label(now))
        val pinned = thread(part(), own(open.copy(pinnedAt = 3)), lands)
        assertEquals(PINNED, pinned.group)
        assertEquals(ThreadState.LANDING, pinned.state)
        assertEquals("without a word of the server", REVIEW, thread(part(), own(open)).group)

        val face = ThreadFace("Now", ThreadState.LANDING, stopped = false, OWN)
        assertEquals("Thread Now, landing", face.heard(""))
        val look = listOf(ask(look = true, part = "pay"))
        assertEquals(
            mapOf(LANDING to listOf(listOf("thread-pay", "ask-ask"))),
            sections(listOf(part()), look, own(open), lands).names(),
        )
    }

    @Test
    fun aRequestStaysBelowItsRowWhateverTheServerSays() {
        val asks =
            works(SessionState.NEEDS_YOU).copy(request = SessionRequest("r", "approval", 4, 1))
        for (state in MissionThreadState.entries) {
            val sections =
                sections(
                    listOf(part()),
                    listOf(ask("why", part = "pay")),
                    own(asks),
                    listed(state),
                )
            assertEquals(
                state.wire,
                listOf(listOf("thread-pay", "request-own", "ask-why")),
                sections.names().values.single(),
            )
        }
    }

    @Test
    fun aFailedSessionStaysNamedWhileTheCoordinatorTakesCareOfIt() {
        val failed = own(works(SessionState.ERROR))
        val thread = thread(part(), failed, listed(MissionThreadState.WORKING))
        assertEquals(WORKING, thread.group)
        assertEquals("Stopped with an error", thread.line()?.words)
    }

    @Test
    fun finishedWorkIsFoldedUnlessTheProjectIsArchivedOrItAsks() {
        fun section(group: ThreadGroup, vararg items: ThreadItem) =
            ThreadSection(group, listOf(ThreadRow(1, "id", items.toList())))
        assertTrue(section(WAITING).opens(archived = false))
        assertFalse(section(RESOLVED).opens(archived = true))
        assertFalse(section(ARCHIVED).opens(archived = false))
        assertTrue(section(ARCHIVED).opens(archived = true))
        val asks = ThreadSession("below", works(SessionState.NEEDS_YOU, parent = OWN))
        assertTrue(section(ARCHIVED, ThreadItem.Request(asks, null)).opens(archived = false))
        val shown =
            listOf(section(IDLE, ThreadItem.Coordinator(1)), section(RESOLVED)).shown(setOf(IDLE))
        assertEquals(
            listOf("threads-IDLE", "coordinator-asks", "threads-RESOLVED"),
            shown.map { it.item.key },
        )
    }
}
