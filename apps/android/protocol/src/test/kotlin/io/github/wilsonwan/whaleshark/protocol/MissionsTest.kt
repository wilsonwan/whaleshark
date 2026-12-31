package io.github.wilsonwan.whaleshark.protocol

import java.math.BigInteger
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MissionsTest {
    private val methods = ExportedExamples.table("methods")
    private val whole = results("missions.get").first()
    private val id = whole.obj("mission").str("id")

    private fun results(method: String) = methods.obj(method).objects("result")

    private fun params(method: String) = methods.obj(method).objects("params")

    private fun detail(json: JsonObject = whole) = Missions.get(id).method.result(json)

    private fun entity(kind: String, data: JsonObject) =
        readDirectorySubscribeResult(
                Fields(
                    buildJsonObject {
                        put("epoch", "e")
                        put("seq", 1)
                        put("reset", true)
                        putJsonArray("entities") {
                            addJsonObject {
                                put("kind", kind)
                                put("id", id)
                                put("seq", 1)
                                put("data", data)
                            }
                        }
                    },
                    "result",
                )
            )
            .entities
            .singleOrNull()
            ?.data

    private val directory =
        ExportedExamples.table("events").getValue("directory.changed").jsonArray.flatMap {
            it.jsonObject.objects("entities")
        }

    @Test
    fun aProjectIsReadWhole() {
        val read = detail()
        val raw = whole.obj("mission")
        assertEquals(raw.str("title"), read.mission.plan.title)
        assertEquals(raw.str("goal"), read.mission.plan.goal)
        assertEquals(
            raw.getValue("folders").jsonArray.map { it.jsonPrimitive.content },
            read.mission.plan.folders,
        )
        assertEquals(MissionAgent("claudecode", "opus", "high"), read.mission.plan.coordinator)
        assertNull(read.mission.reached)
        val basket = read.parts.single()
        assertEquals(PartState.CHECKING, basket.state)
        assertEquals(listOf(12L), basket.pulls)
        assertNull(basket.on)
        assertTrue(read.decisions.single().differs)
        assertEquals(listOf(false, true, false), read.asks.map { it.look })
        assertEquals(listOf("Yes", "Wait a week"), read.asks.first().choices)
        assertEquals(MISSION_INDEX, read.files.single().name)

        val archived = detail(results("missions.get").last())
        val tests = archived.parts.single()
        assertEquals("Desk", tests.on?.name)
        assertNull(tests.session)
        val reached = archived.mission
        assertEquals(listOf("Pictures of the products"), reached.reached?.next)
        assertNull(reached.session)
        assertNotNull(reached.archivedAt)
    }

    @Test
    fun whatALaterServerSendsDoesNoHarm() {
        val part = whole.objects("parts").single()
        val ask = whole.objects("asks").first()
        val later =
            whole
                .with("later", JsonPrimitive(1))
                .with(
                    "parts",
                    JsonArray(
                        listOf(
                            part.with("state", "blocked").with("later", "x"),
                            JsonObject(mapOf()),
                        )
                    ),
                )
                .with("asks", JsonArray(listOf(ask.with("kind", "vote"))))
                .with("mission", whole.obj("mission").with("state", "paused"))
        val read = detail(later)
        assertEquals(PartState.NEXT, read.parts.single().state)
        assertFalse(read.asks.single().look)

        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        val short = entity("mission", data.with("state", "paused").with("later", JsonPrimitive(1)))
        assertFalse((short as EntityData.Mission).reached)
        assertNull(entity("mission", data.with("done", "many")))
    }

    @Test
    fun anAskForAFolderIsReadWholeOrAsAQuestion() {
        val asks = whole.objects("asks")
        val ask = asks.single { "folder" in it }
        fun read(json: JsonObject) =
            detail(whole.with("asks", JsonArray(listOf(json)))).asks.single()
        val tea = AskedFolder("/home/sam/work/tea-notes", true)
        assertEquals(FolderAsk("List the tea notes", true, listOf(tea), true), read(ask).folder)
        assertNull(read(JsonObject(ask - "folder")).folder)

        val folder = ask.obj("folder")
        val place = folder.objects("places").single()
        fun places(vararg all: JsonObject) = folder.with("places", JsonArray(all.toList()))
        assertEquals(5, read(ask.with("folder", places(*Array(5) { place }))).folder?.places?.size)
        for (path in listOf("C:\\Code", "d:/Code", "\\\\?\\C:\\Code", "//home/sam/a\\b")) {
            val first = place.with("path", path).with("git", JsonPrimitive(false))
            val proposed = read(ask.with("folder", places(first, place)))
            assertEquals(listOf(AskedFolder(path, false), tea), proposed.folder?.places)
        }
        val broken =
            listOf(
                JsonNull,
                JsonPrimitive("/home/sam"),
                places(place, place.with("path", "C:Code")),
                places(place, place.with("path", "~\\Code")),
                places(place.with("path", "\\\\host\\share")),
                places(place.with("path", "\\\\.\\C:\\Code")),
                places(place.with("path", "\\\\?\\C:\\..\\Code")),
                JsonObject(folder - "title"),
                folder.with("starts", "yes"),
                places(),
                places(*Array(6) { place }),
                places(place, place.with("path", "work/tea")),
                places(place.with("git", JsonNull)),
                JsonObject(folder - "worktree"),
            )
        for (wrong in broken) {
            val question = read(ask.with("folder", wrong))
            assertNull(wrong.toString(), question.folder)
            assertFalse(question.look)
            assertEquals(listOf("Allow once", "No"), question.choices)
        }
    }

    @Test
    fun foldersAreGivenOnlyWhileTheyAreAsBefore() {
        val params = Missions.giveFolders(id, listOf("p", "q"), listOf("p")).params
        assertEquals(id, params.str("id"))
        assertEquals("[\"p\",\"q\"]", params.getValue("folders").toString())
        assertEquals("{\"folders\":[\"p\"]}", params.getValue("ifUnchanged").toString())
        assertFalse("ifUnchanged" in Missions.giveFolders(id, listOf("p")).params)
    }

    @Test
    fun aFolderThatWasRemovedIsNamed() {
        val method = Missions.rename(id, "Shop").method
        val read =
            method.result(results("missions.update").first { "goneFolders" in it.obj("mission") })
        assertEquals(
            listOf(GoneFolder(read.goneFolders.single().id, "Website")),
            read.goneFolders,
        )
        assertFalse(read.goneFolders.single().id in read.plan.folders)
        assertEquals(emptyList<GoneFolder>(), detail().mission.goneFolders)
        fun changed(value: JsonElement) =
            detail(whole.with("mission", whole.obj("mission").with("goneFolders", value)))
                .mission
                .goneFolders
        assertEquals(emptyList<GoneFolder>(), changed(JsonNull))
        assertEquals(emptyList<GoneFolder>(), changed(JsonPrimitive("web")))
        val nameless = buildJsonObject { put("id", "f") }
        assertEquals(emptyList<GoneFolder>(), changed(JsonArray(listOf(nameless))))
    }

    @Test
    fun aFirstGoalCanHaveTheSameWordsAsTheTemporaryOne() {
        val words = "Make a shop"
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("goal", words)
                putJsonObject("ifUnchanged") { put("goal", words) }
            },
            Missions.goal(id, words, words).params,
        )
        assertFalse("ifUnchanged" in Missions.goal(id, words).params)
    }

    @Test
    fun applyingTheWorkerToOpenThreadsChecksTheProjectFirstEvenWhenItAlreadyMatches() {
        val worker = MissionAgent("worker", "large", "high")
        val call = Missions.worker(id, worker, worker)
        val sent = call.params.getValue("worker")
        assertEquals(JsonPrimitive("large"), sent.jsonObject["model"])
        assertEquals(sent, call.params.getValue("ifUnchanged").jsonObject["worker"])
        assertFalse("ifUnchanged" in Missions.worker(id, worker).params)
    }

    @Test
    fun whetherItGoesOnAfterALimitIsSentAlone() {
        val sent = params("missions.update")
        assertTrue(Missions.continueAfterLimit(id, false, expected = true).params in sent)
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("continueAfterLimit", true)
            },
            Missions.continueAfterLimit(id, true).params,
        )
        val read = Missions.rename(id, "S").method
        val results = results("missions.update")
        assertTrue(results.any { read.result(it).continueAfterLimit == false })
        val old = JsonObject(results.first().obj("mission") - "continueAfterLimit")
        assertNull(read.result(buildJsonObject { put("mission", old) }).continueAfterLimit)
        for (broken in listOf(JsonNull, JsonPrimitive("true"), JsonPrimitive(1))) {
            val result = whole.with("mission", old.with("continueAfterLimit", broken))
            assertNull(detail(result).mission.continueAfterLimit)
        }
    }

    @Test
    fun theFoldersAreSentAlsoWhenTheyAreTheSame() {
        assertEquals(
            buildJsonObject {
                put("id", id)
                putJsonArray("folders") { add("a") }
                putJsonObject("ifUnchanged") { putJsonArray("folders") { add("a") } }
            },
            Missions.folders(id, listOf("a"), listOf("a")).params,
        )
    }

    @Test
    fun aProjectSaysWhatStandsInAndHowItBegan() {
        val method = Missions.create(detail().mission.plan).method
        val (older, named) = results("missions.create")
        method.result(older).run {
            assertEquals(emptySet<StandIn>(), standIn)
            assertNull(opening)
        }
        val read = method.result(named)
        assertEquals(setOf(StandIn.GOAL, StandIn.FOLDER), read.standIn)
        assertEquals(MissionOpening.WAITS, read.opening)
        assertEquals(read.plan.title, read.plan.goal)

        fun changed(key: String, value: JsonElement) =
            method.result(named.with("mission", named.obj("mission").with(key, value)))
        assertEquals(MissionOpening.BEGINS, changed("opening", JsonPrimitive("begins")).opening)
        assertEquals(MissionOpening.WAITS, changed("opening", JsonPrimitive("sleeps")).opening)
        val words = listOf("rules", "folder").map(::JsonPrimitive)
        assertEquals(setOf(StandIn.FOLDER), changed("standIn", JsonArray(words)).standIn)
        val stored = buildJsonObject { put("goal", "Kites") }
        assertEquals(emptySet<StandIn>(), changed("standIn", stored).standIn)
    }

    @Test
    fun aNameIsEnoughForAProject() {
        val agent = MissionAgent("claudecode")
        val plan = MissionPlan("Kites", "", "", emptyList(), agent, agent)
        val sent = Missions.create(plan).params
        val shown = params("missions.create").last()
        assertEquals(shown, Missions.create(plan, nameOnly = true).params)
        assertEquals(shown, JsonObject(sent.filterKeys { it in shown }))
        assertEquals(setOf("endless", "maxSessions", "rules"), sent.keys - shown.keys)
        assertEquals(JsonPrimitive(true), sent["endless"])
    }

    @Test
    fun theNumberOfFilesIsSentOnlyWhenThereAreSome() {
        val plan = detail().mission.plan
        assertFalse("files" in Missions.create(plan).params)
        for (count in listOf(1, 12, LibraryLimits.FILES)) assertEquals(
            JsonPrimitive(count),
            Missions.create(plan, count).params["files"],
        )
        for (count in listOf(-1, LibraryLimits.FILES + 1)) assertThrows(
            IllegalArgumentException::class.java
        ) {
            Missions.create(plan, count)
        }
    }

    @Test
    fun theDirectoryHasItInShortAndSessionsNameIt() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        val short = entity("mission", data) as EntityData.Mission
        assertEquals(
            listOf(3L, 7L, 1L, 2L),
            short.run { listOf(done, total, needsYou, newDecisions) },
        )
        assertTrue((entity("mission", data.with("state", "reached")) as EntityData.Mission).reached)
        assertFalse(short.hasAsks)
        val uncounted = data.with("needsYou", JsonPrimitive(0)).with("hasAsks", JsonPrimitive(true))
        assertEquals(short.copy(needsYou = 0, hasAsks = true), entity("mission", uncounted))

        val session = directory.first { it.str("kind") == "session" && "mission" in it.obj("data") }
        val own = (entity("session", session.obj("data")) as EntityData.Session).mission
        assertEquals(id, own?.id)
        assertNotNull(own?.part)
        val coordinator = session.obj("data").with("mission", buildJsonObject { put("id", id) })
        assertEquals(
            SessionMission(id),
            (entity("session", coordinator) as EntityData.Session).mission,
        )
    }

    @Test
    fun aCoordinatorIsRestartedByItsProject() {
        val call = Missions.restartCoordinator(id)
        assertEquals("missions.restartCoordinator", call.method.name)
        assertEquals(params("missions.restartCoordinator").single(), call.params)
        call.method.result(results("missions.restartCoordinator").single())
    }

    @Test
    fun aProjectSaysSinceWhenItsCoordinatorIsSilent() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        fun since(json: JsonObject) =
            (entity("mission", json) as EntityData.Mission?)?.run { silentSince }
        assertEquals(1766044800000, since(data.with("silentSince", JsonPrimitive(1766044800000))))
        assertNull(since(data.with("silentSince", JsonNull)))
        assertNotNull(entity("mission", JsonObject(data - "silentSince")))
        assertNull(since(JsonObject(data - "silentSince")))
        assertNull(entity("mission", data.with("silentSince", "long")))
    }

    @Test
    fun aPausedProjectSaysWhatWasCutOffAndHowMuchNewsWaits() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        fun read(json: JsonObject) = entity("mission", json) as EntityData.Mission?
        val paused = read(data)!!
        assertEquals(data.getValue("pausedAt").jsonPrimitive.long, paused.pausedAt)
        assertEquals(
            data.getValue("cutOff").jsonArray.map { it.jsonPrimitive.content },
            paused.cutOff,
        )
        assertEquals(3L, paused.newsWaiting)

        val older = JsonObject(data - "pausedAt" - "cutOff" - "newsWaiting")
        assertEquals(
            paused.copy(pausedAt = null, cutOff = emptyList(), newsWaiting = 0),
            read(older),
        )
        assertNull(read(data.with("pausedAt", JsonNull))!!.pausedAt)
        assertNull(read(data.with("cutOff", "all")))

        val mission = whole.obj("mission")
        assertNull(detail().mission.pausedAt)
        assertEquals(true, detail().mission.continueAfterLimit)
        assertEquals(true, detail().mission.projectMessages)
        val before = JsonObject(mission - "pausedAt" - "continueAfterLimit" - "projectMessages")
        val old = detail(whole.with("mission", before)).mission
        assertNull(old.continueAfterLimit)
        assertNull(old.projectMessages)
        assertNotNull(
            Missions.pause(id, true).method.result(results("missions.pause").first()).pausedAt
        )
    }

    @Test
    fun pausingAndGoingOnAreTheCallsOfTheDesktop() {
        assertEquals(
            params("missions.pause"),
            listOf(true, false).map { Missions.pause(id, it).params },
        )
        val sent = params("missions.goOn")
        val sessions = sent.last().getValue("sessions").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(sent, listOf(Missions.goOn(id), Missions.goOn(id, sessions)).map { it.params })
        assertThrows(IllegalArgumentException::class.java) { Missions.goOn(id, emptyList()) }
        assertEquals(params("missions.tellNews").single(), Missions.tellNews(id).params)
    }

    @Test
    fun aThreadSaysWhereItStands() {
        val sent = directory.filter { it.str("kind") == "mission-thread" }.map { it.obj("data") }
        val threads = sent.map { entity("mission-thread", it) }
        val (working, suggested, resolved, removed, turnedDown) = threads
        assertEquals(
            EntityData.MissionThread(
                mission = id,
                title = "Basket",
                state = MissionThreadState.WORKING,
                since = 1766048455000,
                session = sent.first().str("session"),
                about = "",
                origin = "coordinator",
                resolvedAt = null,
                resolvedBy = null,
                createdAt = 1766048410000,
            ),
            working,
        )
        suggested as EntityData.MissionThread
        assertEquals(MissionThreadState.SUGGESTED, suggested.state)
        assertNull(suggested.session)
        assertEquals("Every product gets a picture.", suggested.about)
        resolved as EntityData.MissionThread
        assertEquals(MissionThreadState.RESOLVED, resolved.state)
        assertEquals("person", resolved.resolvedBy)
        assertEquals(resolved.since, resolved.resolvedAt)
        val gone = sent[2].with("session", JsonNull).with("deletedWithFolder", JsonPrimitive(true))
        assertEquals(resolved.copy(session = null), entity("mission-thread", gone))
        assertEquals(EntityData.RemovedMissionThread, removed)
        turnedDown as EntityData.MissionThread
        assertEquals(MissionThreadState.ARCHIVED, turnedDown.state)
        assertNull(turnedDown.session)
        assertNull(turnedDown.resolvedAt)

        val (away, outOfReach) = threads.takeLast(2).map { it as EntityData.MissionThread }
        val desk = "7d1f0c52-3a84-4b6e-9f2d-5c8a1e6b0d94"
        assertEquals(
            ThreadElsewhere(desk, "Desk", "0b5e9d3a-6c1f-4a7e-8d24-f19c3b7a5e60"),
            away.on,
        )
        assertEquals(MissionThreadState.WORKING, away.state)
        assertNull(away.session)
        assertEquals(ThreadElsewhere(desk, "Desk", null, unreachable = true), outOfReach.on)

        val landing = entity("mission-thread", sent.first().with("state", "landing"))
        assertEquals(MissionThreadState.LANDING, (landing as EntityData.MissionThread).state)
        val later = sent.first().with("state", "merging").with("origin", "guest").with("later", "x")
        assertEquals(
            (working as EntityData.MissionThread).copy(
                state = MissionThreadState.IDLE,
                origin = "guest",
            ),
            entity("mission-thread", later),
        )
        assertNull(entity("mission-thread", sent.first().with("since", "long")))
        assertNull(entity("mission-thread", sent.first().with("mission", "other")))
    }

    @Test
    fun threadsAreReadInPages() {
        val (first, last) = results("missions.threads")
        val method = Missions.threads(id).method
        val page = method.result(first)
        assertEquals(
            listOf(MissionThreadState.SUGGESTED, MissionThreadState.WORKING),
            page.threads.map { it.thread.state },
        )
        assertEquals(first.objects("threads").map { it.str("id") }, page.threads.map { it.id })
        assertEquals(2L, page.next)
        assertNull(method.result(last).next)
        val broken = first.objects("threads").first().with("title", "")
        val kept = first.with("threads", JsonArray(listOf(broken) + first.objects("threads")))
        assertEquals(page, method.result(kept))
        assertEquals(
            params("missions.threads"),
            listOf(Missions.threads(id).params, Missions.threads(id, 2, 2).params),
        )
    }

    @Test
    fun aMissionSaysWhatEachThreadUsed() {
        val (whole, single, large) = results("missions.usage")
        val method = Missions.usage(id).method
        val usage = method.result(whole)
        assertEquals(listOf("Basket", "Prices"), usage.threads.map { it.title })
        val (basket, prices) = usage.threads
        assertEquals(
            listOf("sonnet" to tokens(1500, 800, 40000, 3000), "haiku" to tokens(500, 200, 6000, 0))
                .map { (model, tokens) -> UsedModel("claudecode", model, tokens) },
            basket.share.models,
        )
        assertEquals(
            basket.share.figures.tokens,
            basket.share.models.sumOf { checkNotNull(it.tokens).tokens },
        )
        assertEquals(listOf(UsedModel("codex", null)), prices.share.models)
        assertEquals(whole.objects("threads").first().str("session"), basket.session)
        assertEquals(
            usage.totals.tokens,
            usage.threads.fold(usage.coordinator.figures.tokens) { sum, thread ->
                sum + thread.share.figures.tokens
            },
        )
        assertNull(usage.others)
        assertEquals("2026-07-01", usage.pricesAsOf)
        assertEquals(1L, usage.overridden)

        val one = method.result(single)
        assertEquals(listOf(prices), one.threads)
        assertEquals(basket.share.figures, one.others)

        val exact = method.result(large)
        assertEquals(BigInteger("9007199254740992"), exact.totals.input)
        assertEquals(
            BigInteger("9007199254740992"),
            exact.threads.single().share.models.single().tokens?.input,
        )
        assertEquals(0L, exact.coordinator.figures.turns)
        assertNull(exact.threads.single().session)
        assertNull(exact.pricesAsOf)

        val broken = whole.objects("threads").first().with("title", "")
        val kept = whole.with("threads", JsonArray(listOf(broken) + whole.objects("threads")))
        assertEquals(usage, method.result(kept.with("later", "x")))
    }

    private fun tokens(vararg kinds: Long) =
        kinds.map(BigInteger::valueOf).let { (input, output, read, write) ->
            ModelTokens(input, output, read, write)
        }

    @Test
    fun aSessionMovesIntoAProjectAndOutAgain() {
        val (move, lower) = params("missions.addSession")
        val session = move.str("session")
        assertEquals(
            listOf(move, lower),
            listOf(false, true).map { Missions.addSession(id, session, it).params },
        )
        val answer = results("missions.addSession").single()
        assertEquals(answer.str("thread"), Missions.addSession(id, session).method.result(answer))
        assertThrows(JsonReadException::class.java) {
            Missions.addSession(id, session).method.result(answer.with("thread", "shop"))
        }
        val out = params("missions.takeOut").single()
        assertEquals(out, Missions.takeOut(id, out.str("thread")).params)
        assertThrows(IllegalArgumentException::class.java) { Missions.takeOut(id, "shop") }
    }

    @Test
    fun usageIsAskedForAProjectOrOneThread() {
        val sent = params("missions.usage")
        assertEquals(
            sent,
            listOf(
                Missions.usage(id).params,
                Missions.usage(id, thread = sent[1].str("thread")).params,
                Missions.usage(id, since = 1766048400000, until = 1766134800000).params,
            ),
        )
        assertThrows(IllegalArgumentException::class.java) { Missions.usage(id, 2, 1) }
        assertThrows(IllegalArgumentException::class.java) { Missions.usage(id, thread = "shop") }
    }

    @Test
    fun aThreadIsResolvedOrTurnedDown() {
        val sent = params("missions.changeThread")
        val (resolved, _, dismissed) = sent.map { it.str("thread") }
        assertEquals(
            sent,
            listOf(
                Missions.resolveThread(id, resolved, true).params,
                Missions.resolveThread(id, resolved, false).params,
                Missions.dismissThread(id, dismissed, true).params,
                Missions.dismissThread(id, dismissed, false).params,
            ),
        )
        val method = Missions.resolveThread(id, resolved, true).method
        assertEquals(Unit, method.result(results("missions.changeThread").single()))
    }

    @Test
    fun aNewTitleIsSentAloneAndCheckedWhenTheServerCan() {
        val plain = Missions.rename(id, "Kites")
        assertEquals("missions.update", plain.method.name)
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("title", "Kites")
            },
            plain.params,
        )
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("title", "Kites")
                putJsonObject("ifUnchanged") { put("title", "Shop") }
            },
            Missions.rename(id, "Kites", expected = "Shop").params,
        )
    }

    @Test
    fun aNewLookIsSentAlone() {
        val sent = params("missions.update")
        assertTrue(Missions.look(id, icon = "", color = "").params in sent)
        assertEquals("missions.update", Missions.look(id, icon = "").method.name)
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("icon", "")
            },
            Missions.look(id, icon = "").params,
        )
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("color", "red")
            },
            Missions.look(id, color = MissionColor.RED.wire).params,
        )
        assertThrows(IllegalArgumentException::class.java) { Missions.look(id) }
        val checked =
            Missions.look(id, color = "light-green", expectedIcon = "", expectedColor = "")
        assertTrue(checked.params in sent)
    }

    @Test
    fun aColourIsReadAndAnyOtherValueIsNone() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        fun listed(value: JsonObject) = (entity("mission", value) as EntityData.Mission).color
        fun read(value: JsonObject) = detail(whole.with("mission", value)).mission.plan.color
        val raw = whole.obj("mission")
        for (color in MissionColor.entries) {
            assertEquals(color, listed(data.with("color", color.wire)))
            assertEquals(color, read(raw.with("color", color.wire)))
        }
        val others =
            listOf("", "light-green", "RED").map(::JsonPrimitive) +
                listOf(JsonNull, JsonPrimitive(1), JsonArray(emptyList()), JsonObject(emptyMap()))
        for (other in others) {
            assertNull(listed(JsonObject(data + ("color" to other))))
            assertNull(read(JsonObject(raw + ("color" to other))))
        }
        assertNull(listed(JsonObject(data - "color")))
        assertNull(read(JsonObject(raw - "color")))
    }

    @Test
    fun aPressStartsSuggestionsAndChangesTheirTask() {
        val (one, two) = params("missions.startThreads")
        fun named(sent: JsonObject) =
            sent.getValue("threads").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(
            listOf(one, two),
            listOf(one, two).map { Missions.startThreads(id, named(it)).params },
        )
        val (first, second) = named(two)
        val method = Missions.startThreads(id, named(two)).method
        assertEquals(
            listOf(
                StartedThread(first, MissionThreadState.QUEUED),
                StartedThread(second, MissionThreadState.WORKING),
            ),
            method.result(results("missions.startThreads").last()),
        )
        for (bad in listOf(emptyList(), listOf(first, first), List(21) { "t$it" })) assertThrows(
            IllegalArgumentException::class.java
        ) {
            Missions.startThreads(id, bad)
        }
        val (plain, checked) = params("missions.changeTask")
        assertEquals(
            listOf(plain, checked),
            listOf(plain, checked).map {
                Missions.changeTask(
                        id,
                        it.str("thread"),
                        it.str("task"),
                        it["ifUnchanged"]?.jsonPrimitive?.content,
                    )
                    .params
            },
        )
        val changing = Missions.changeTask(id, first, "Go").method
        assertEquals(Unit, changing.result(results("missions.changeTask").single()))
    }

    @Test
    fun aChangeOfTheRulesIsUndone() {
        val sent = params("missions.undoRules").single()
        val call = Missions.undoRules(id, sent.str("change"))
        assertEquals(sent, call.params)
        val answer = results("missions.undoRules").single()
        assertEquals(id, call.method.result(answer).id)
        assertThrows(IllegalArgumentException::class.java) { Missions.undoRules(id, "last") }
    }

    @Test
    fun aNoticeTellsWhatChangedInTheRules() {
        val notice = itemExamples.first { "rules" in it }
        val rules = notice.obj("rules")
        fun read(rules: JsonObject) = notice.with("rules", rules).item().content
        fun changeOf(rules: JsonObject) = (read(rules) as ItemContent.Notice).rules!!
        assertEquals("", changeOf(rules.with("added", "")).added)
        assertEquals(4000, changeOf(rules.with("removed", "x".repeat(4000))).removed.length)
        assertEquals(ItemContent.Unknown, read(rules.with("removed", "x".repeat(4001))))
        assertEquals(ItemContent.Unknown, read(rules.with("change", "last")))
        assertEquals(ItemContent.Unknown, read(JsonObject(rules - "undone")))
        val older = JsonObject(notice - "rules").item().content
        assertEquals(ItemContent.Notice(notice.str("text")), older)
    }

    @Test
    fun aPartSaysWhatItsAgentIsToldToDo() {
        val sent = whole.getValue("parts").jsonArray.single().jsonObject
        fun read(part: JsonObject) =
            detail(whole.with("parts", JsonArray(listOf(part)))).parts.single().detail
        assertEquals(sent.str("detail"), read(sent))
        assertEquals("One\n  two", read(sent.with("detail", JsonPrimitive("One\n  two"))))
        val long = "🌱".repeat(4_000)
        assertEquals(long, read(sent.with("detail", JsonPrimitive(long))))
        assertEquals("", read(sent.with("detail", JsonPrimitive(""))))
        assertEquals("", read(JsonObject(sent - "detail")))
    }

    @Test
    fun checkedEditsSendOnlyTheOriginalValuesThatChanged() {
        val plan = detail().mission.plan
        val next = plan.copy(goal = "New goal")
        val edit = Missions.change(id, plan, next, checkOriginal = true)!!
        assertEquals(buildJsonObject { put("goal", plan.goal) }, edit.params["ifUnchanged"])
        assertNull(Missions.change(id, plan, plan, checkOriginal = true))
    }

    @Test
    fun aColourGoesWithANewProjectAndWithAChange() {
        val plain = detail().mission.plan.copy(color = null)
        val red = plain.copy(color = MissionColor.RED)
        assertFalse("color" in Missions.create(plain).params)
        assertEquals(JsonPrimitive("red"), Missions.create(red).params["color"])

        fun change(from: MissionPlan, to: MissionPlan) =
            Missions.change(id, from, to, checkOriginal = true)!!.params
        val chosen = change(plain, red)
        assertEquals(JsonPrimitive("red"), chosen["color"])
        assertEquals(JsonObject(emptyMap()), chosen["ifUnchanged"])
        val gone = change(red, plain)
        assertEquals(JsonPrimitive(""), gone["color"])
        assertEquals(buildJsonObject { put("color", "red") }, gone["ifUnchanged"])
        assertFalse("color" in change(red, red.copy(title = "Kites")))
    }

    @Test
    fun theCallsAreThoseOfTheDesktop() {
        val sent = params("missions.create").first()
        val mission = detail().mission
        assertEquals(sent, Missions.create(mission.plan.copy(mode = PermissionMode.AUTO)).params)

        val plan = mission.plan
        assertNull(Missions.change(id, plan, plan.copy(coordinator = MissionAgent("other"))))
        assertEquals(
            params("missions.update").filterNot {
                "color" in it ||
                    "notify" in it ||
                    "continueAfterLimit" in it ||
                    "projectMessages" in it
            },
            listOf(
                    plan.copy(rules = "- Decide by yourself."),
                    plan.copy(
                        title = "Shop",
                        icon = "",
                        folders = plan.folders.take(1),
                        maxSessions = 2,
                    ),
                    plan.copy(goal = "The shop is quick.", endless = true),
                )
                .mapIndexed { index, next ->
                    val from = if (index < 2) plan else plan.copy(worker = MissionAgent("other"))
                    Missions.change(id, from, next)?.params
                },
        )
        assertEquals(
            params("missions.update").single { "projectMessages" in it },
            Missions.messages(id, false).params,
        )
        assertEquals(
            params("missions.archive"),
            listOf(true, false).map { Missions.archive(id, it).params },
        )
        val (ask, look, folder) = detail().asks
        assertEquals(
            params("missions.answer"),
            listOf(
                Missions.answer(id, ask.id, "Yes").params,
                Missions.answer(id, look.id, null).params,
                Missions.answerFolder(id, folder.id, "/home/sam/work/tea-notes", false).params,
                Missions.answerFolder(id, folder.id, null).params,
            ),
        )
        val decision = detail().decisions.single()
        assertEquals(
            params("missions.keepDecision").single(),
            Missions.keep(id, decision.id).params,
        )
        assertEquals(
            params("missions.seen").single(),
            Missions.seen(id, decision.at).params,
        )
        assertEquals(
            params("missions.readFile").single(),
            Missions.readFile(id, MISSION_INDEX).params,
        )
        assertEquals(
            params("missions.writeFile"),
            listOf(
                Missions.writeFile(id, "shop.md", "Notes", null).params,
                Missions.writeFile(id, "shop.md", null, 1766048450000).params,
            ),
        )
        assertThrows(IllegalArgumentException::class.java) { Missions.get("other") }
    }

    @Test
    fun everyResultIsRead() {
        for (method in Missions.methods) for (result in results(method.name)) method.result(result)
        val file =
            Missions.readFile(id, MISSION_INDEX)
                .method
                .result(results("missions.readFile").single())
        assertEquals("The shop uses the API.", file.text)
    }

    @Test
    fun aNoticeCanBeAboutAnAsk() {
        fun notice(request: String) =
            readNotice(
                Fields(
                    buildJsonObject {
                        put("id", "n")
                        put("session", "s")
                        put("cause", "needs-you")
                        putJsonObject("request") {
                            put("id", request)
                            put("kind", "question")
                        }
                        put("at", 1)
                    },
                    "notice",
                )
            )
        assertEquals("a_b-_".padEnd(22, 'x'), notice("a_b-_".padEnd(22, 'x')).request?.id)
        assertThrows(JsonReadException::class.java) { notice("a_b") }
    }

    @Test
    fun howMuchAMissionNotifiesIsReadAndSent() {
        val data = directory.first { it.str("kind") == "mission" }.obj("data")
        fun short(json: JsonObject) = entity("mission", json) as EntityData.Mission
        assertEquals("coordinator-and-needs-you", short(data).notify)
        assertEquals("at-night", short(data.with("notify", "at-night")).notify)
        val older = JsonObject(data - "notify")
        assertNull(short(older).notify)
        assertNull(entity("mission", data.with("notify", "At night")))
        assertEquals("coordinator-and-needs-you", detail().mission.notify)
        val known = params("missions.update").mapNotNull { it["notify"]?.jsonPrimitive?.content }
        assertTrue(MissionNotices.entries.map { it.wire }.containsAll(known))
        assertEquals(
            buildJsonObject {
                put("id", id)
                put("notify", "nothing")
            },
            Missions.notify(id, MissionNotices.NOTHING).params,
        )
        assertTrue(
            Missions.notify(id, MissionNotices.ALL, "coordinator-and-needs-you").params in
                params("missions.update")
        )
        assertEquals(
            listOf("all", "coordinator-and-needs-you", "coordinator", "needs-you", "nothing"),
            MissionNotices.entries.map { it.wire },
        )
    }
}
