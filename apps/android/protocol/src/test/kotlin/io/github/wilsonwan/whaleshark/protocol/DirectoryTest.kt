package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DirectoryTest {
    private fun readKept(vararg entities: String): Result<List<Entity>> = runCatching {
        val result =
            """{"epoch":"e","seq":1,"reset":true,"entities":[${entities.joinToString(",")}]}"""
        readDirectorySubscribeResult(Fields(Json.parseToJsonElement(result).jsonObject, "result"))
            .entities
    }

    private fun read(vararg entities: String): Result<List<Entity>> =
        readKept(*entities).mapCatching {
            check(it.size == entities.size) { "an entity was left out" }
            it
        }

    private fun entity(kind: String, data: String, id: String = "\"i\"") =
        """{"kind":"$kind","id":$id,"seq":1,"data":$data}"""

    private fun session(fields: String = "") =
        entity(
            "session",
            """{"project":"p","agent":"fake","title":"","state":"idle","created":1,"lastActivity":2$fields}""",
        )

    private fun readSession(fields: String = "") =
        read(session(fields)).getOrThrow().single().data as EntityData.Session

    private fun assertLeftOut(vararg entities: String) {
        val kept = session().replace("\"id\":\"i\"", "\"id\":\"kept\"")
        for (entity in entities) {
            val result = readKept(entity, kept)
            assertEquals("$entity gave $result", listOf("kept"), result.getOrThrow().map { it.id })
        }
    }

    @Test
    fun onlyRemovedWorktreesCanBeMarkedAsCleaned() {
        fun tree(state: String, more: String = "") =
            readSession(""","worktree":{"branch":"topic","state":"$state"$more}""")

        assertEquals(false, tree("removed").worktreeCleaned)
        assertEquals(false, tree("ready", ""","cleaned":true""").worktreeCleaned)
        val removed = tree("removed", ""","cleaned":true""")
        assertEquals(WorktreeState.REMOVED, removed.worktree)
        assertTrue(removed.worktreeCleaned)
    }

    @Test
    fun linkedPullIsNullableAndDistinguishesUnavailableWatchingFromOff() {
        assertEquals(readSession(), readSession(""","pullRequest":null"""))
        fun link(extra: String) =
            readSession(
                    ""","pullRequest":{"number":12,"state":"open","checks":"passed","failed":0,"pending":0$extra}"""
                )
                .pullRequest!!
        assertEquals(false, link("").supportsWatch)
        assertEquals(true, link(""","watch":null""").supportsWatch)
        assertEquals(
            WatchSummary("later", null, null, 5),
            link(""","watch":{"state":"later","wakes":5,"future":true}""").watch,
        )
        assertLeftOut(session(""","pullRequest":{}"""))
    }

    @Test
    fun listFieldsAreOptionalAndTimesAreNullableSafeCounts() {
        assertEquals(false, readSession().neverAutoArchive)
        assertEquals(
            true,
            readSession(""","archivedAt":3,"neverAutoArchive":true""").neverAutoArchive,
        )
        assertLeftOut(session(""","neverAutoArchive":1"""))
        val old = readSession()
        assertEquals(false, old.unread)
        assertEquals(
            old,
            readSession(
                ""","parent":null,"limitWait":null,"unread":false,"snoozedUntil":null,"pinnedAt":null,"archivedAt":null"""
            ),
        )
        assertEquals(old.copy(parent = "a"), readSession(""","parent":"a""""))
        for (bad in listOf("1", "\"\"")) assertLeftOut(session(""","parent":$bad"""))
        assertEquals(
            old.copy(unread = true, pinnedAt = 0, snoozedUntil = MAX_SAFE_INTEGER),
            readSession(""","unread":true,"pinnedAt":0,"snoozedUntil":$MAX_SAFE_INTEGER"""),
        )
        assertEquals(
            old.copy(archivedAt = 1),
            readSession(""","pinnedAt":2,"snoozedUntil":3,"archivedAt":1"""),
        )
        for (field in listOf("pinnedAt", "snoozedUntil", "archivedAt")) {
            for (bad in listOf("-1", "0.5", "9007199254740992", "\"1\"")) assertLeftOut(
                session(""","$field":$bad""")
            )
        }
        for (bad in listOf("null", "1", "\"true\"")) assertLeftOut(session(""","unread":$bad"""))
    }

    @Test
    fun anIdleSessionCanReportWorkOutsideItsBackgroundList() {
        val idle = readSession()
        assertEquals(false, idle.hasRunningSubagents)
        assertEquals(false, idle.unconfirmedCommands)
        assertEquals(
            idle.copy(hasRunningSubagents = true),
            readSession(""","hasRunningSubagents":true,"unconfirmedCommands":false"""),
        )
        assertEquals(
            idle.copy(unconfirmedCommands = true),
            readSession(""","hasRunningSubagents":false,"unconfirmedCommands":true"""),
        )
        assertEquals(
            idle.copy(hasRunningSubagents = true, unconfirmedCommands = true),
            readSession(""","hasRunningSubagents":true,"unconfirmedCommands":true"""),
        )
    }

    @Test
    fun aSessionIsBackFromASnoozeUntilItIsReadOrMovesOn() {
        assertEquals(null, readSession().wokeAt)
        assertEquals(false, readSession().back)
        val woken = readSession(""","unread":true,"wokeAt":2""")
        assertEquals(2L, woken.wokeAt)
        assertTrue(woken.back)
        assertEquals(false, woken.copy(unread = false).back)
        assertEquals(false, woken.copy(lastActivity = 3).back)
        assertEquals(
            listOf(5L, 9L),
            listOf(5L, 1L).map {
                woken.copy(lastActivity = it, wokeAt = if (it == 5L) 2 else 9).movedAt
            },
        )
        for (bad in listOf("null", "-1", "0.5", "\"1\"")) assertLeftOut(
            session(""","wokeAt":$bad""")
        )
    }

    @Test
    fun archivedCountIsOptionalAndSafe() {
        fun machine(value: String) =
            entity("machine", """{"name":"box","archivedSessions":$value}""")
        for (n in listOf(0L, MAX_SAFE_INTEGER)) assertEquals(
            EntityData.Machine("box", n),
            read(machine(n.toString())).getOrThrow().single().data,
        )
        for (bad in listOf("-1", "0.1", "9007199254740992", "null", "true")) assertLeftOut(
            machine(bad)
        )
    }

    @Test
    fun nameAndIconAreOptionalAndBounded() {
        fun data(fields: String) = entity("machine", """{"name":"Studio"$fields}""")
        assertEquals(
            EntityData.Machine("Studio", null, "box", "", "laptop"),
            read(data(""","hostName":"box","icon":"","detectedIcon":"laptop""""))
                .getOrThrow()
                .single()
                .data,
        )
        val id = "11111111-1111-4111-8111-111111111111"
        assertEquals(
            EntityData.Machine("Studio", serverId = id),
            read(data(""","serverId":"$id"""")).getOrThrow().single().data,
        )
        for (bad in
            listOf(
                ""","serverId":"local" """,
                ""","hostName":"" """,
                ""","detectedIcon":"" """,
                ""","icon":"${"a".repeat(33)}" """,
                ""","detectedIcon":"${"a".repeat(33)}" """,
            )) assertLeftOut(data(bad))
    }

    @Test
    fun awakeProblemIsOptionalAndBounded() {
        fun data(problem: String) =
            entity("machine", """{"name":"box","awakeProblem":"$problem"}""")
        assertEquals(
            EntityData.Machine("box", awakeProblem = "later"),
            read(data("later")).getOrThrow().single().data,
        )
        for (bad in listOf("", "a".repeat(33))) assertLeftOut(data(bad))
    }

    @Test
    fun readsEachKind() {
        val entities =
            read(
                    entity("machine", """{"name":"box"}"""),
                    entity("project", """{"name":"api","path":"/a","trust":"trusted"}"""),
                    session(
                        ""","request":{"id":"r-1","kind":"approval","at":3,"seq":4},"mode":"ask","queue":{"count":2,"version":5}"""
                    ),
                    entity(
                        "settings",
                        """{"defaultPermissionMode":"full-access","defaultProjectTrust":"untrusted"}""",
                        "\"machine\"",
                    ),
                )
                .getOrThrow()
        assertEquals(
            listOf(
                Entity("i", 1, EntityData.Machine("box")),
                Entity("i", 1, EntityData.Project("api", "/a", ProjectTrust.TRUSTED)),
                Entity(
                    "i",
                    1,
                    EntityData.Session(
                        "p",
                        "fake",
                        "",
                        SessionState.IDLE,
                        1,
                        2,
                        SessionRequest("r-1", "approval", 3, 4),
                        "ask",
                        SessionQueue(2, 5),
                    ),
                ),
                Entity("machine", 1, EntityData.Settings("full-access", ProjectTrust.UNTRUSTED)),
            ),
            entities,
        )
        assertEquals(EntityKey("settings", "machine"), entities[3].key)
    }

    @Test
    fun optionalFieldsMayBeAbsent() {
        assertEquals(
            null,
            (read(entity("project", """{"name":"a","path":"/a"}""")).getOrThrow().single().data
                    as EntityData.Project)
                .trust,
        )
        val session = readSession()
        assertEquals(
            listOf(null, null, null, null),
            listOf(session.request, session.mode, session.queue, session.suggestion),
        )
    }

    @Test
    fun titleWriterAndConnectionAreIndependentAndTolerateFutureForms() {
        fun settings(writer: String, api: String = "null"): EntityData.Settings {
            val data =
                """{"defaultPermissionMode":"ask","defaultProjectTrust":"ask","titleWriter":$writer,"titleApi":$api}"""
            return read(entity("settings", data, "\"machine\"")).getOrThrow().single().data
                as EntityData.Settings
        }
        assertEquals(TitleWriter.Session, settings("null").titleWriter)
        val api =
            settings(
                "\"api\"",
                """{"kind":"openai","address":"https://example.org/v1","model":"m"}""",
            )
        assertEquals(TitleWriter.Api, api.titleWriter)
        assertEquals(TitleApi("openai", "https://example.org/v1", "m"), api.titleApi)
        assertEquals(
            TitleWriter.Chosen("fake", "m", "low"),
            settings("""{"agent":"fake","model":"m","thinkingLevel":"low"}""").titleWriter,
        )
        for (future in listOf("\"later\"", "[]", """{"agent":{}}""")) {
            val unknown = settings(future, future)
            assertEquals(TitleWriter.Unknown, unknown.titleWriter)
            assertEquals(null, unknown.titleApi)
        }
    }

    @Test
    fun readsTheSuggestedNextPrompt() {
        assertEquals(
            "Run the tests again",
            readSession(""","suggestion":"Run the tests again"""").suggestion,
        )
        assertLeftOut(session(""","suggestion":null"""), session(""","suggestion":3"""))
    }

    @Test
    fun readsTheLineOfASessionAndLeavesOutOneItDoesNotKnow() {
        fun line(json: String) = readSession(""","line":$json""").line
        val long = "a".repeat(160)
        for (kind in SessionLineKind.entries) assertEquals(
            SessionLine(kind, long),
            line("""{"kind":"${kind.wire}","text":"$long"}"""),
        )
        assertEquals(null, readSession().line)
        fun files(json: String) = line("""{"kind":"request","text":"a","files":$json}""")?.files
        assertEquals(listOf(2L, null, null), listOf("2", "1", "\"2\"").map(::files))
        for (unknown in
            listOf(
                "null",
                "3",
                """{"kind":"later","text":"a"}""",
                """{"kind":"step"}""",
                """{"kind":"step","text":""}""",
                """{"kind":"step","text":"${long}a"}""",
            )) assertEquals(null, line(unknown))
    }

    @Test
    fun readsTheStepsOfASessionAndLeavesOutWhatIsWrong() {
        fun plan(json: String) = readSession(""","plan":$json""").plan
        fun step(text: String, state: String) = """{"text":"$text","state":"$state"}"""
        assertEquals(
            listOf(
                PlanStep("Read it", StepState.DONE),
                PlanStep("Change it", StepState.DOING),
                PlanStep("Test it", StepState.TODO),
                PlanStep("Ship it", StepState.TODO),
            ),
            plan(
                listOf(
                        step("Read it", "done"),
                        step("Change it", "doing"),
                        step("Test it", "todo"),
                        step("Ship it", "later"),
                    )
                    .toString()
            ),
        )
        assertEquals(emptyList<PlanStep>(), readSession().plan)
        for (wrong in listOf("null", "3", "\"todo\"", "{}")) assertEquals(
            emptyList<PlanStep>(),
            plan(wrong),
        )
        assertEquals(
            listOf(PlanStep("Read it", StepState.TODO)),
            plan("""[4,{"state":"done"},{"text":" "},{"text":7},{"text":"Read it","state":1}]"""),
        )
        val many = List(31) { step("Step $it", "todo") }.toString()
        assertEquals(List(30) { "Step $it" }, plan(many).map { it.text })
    }

    @Test
    fun aSessionRequestMayBeNullButNoOtherOptionalField() {
        assertEquals(null, readSession(""","request":null""").request)
        assertLeftOut(session(""","mode":null"""))
        assertLeftOut(session(""","queue":null"""))
        assertLeftOut(entity("project", """{"name":"a","path":"/a","trust":null}"""))
    }

    @Test
    fun anEntityOfAnUnknownKindIsLeftOut() {
        assertEquals(
            listOf("machine"),
            readKept(
                    entity("worktree", """{"anything":[1]}"""),
                    entity("machine", """{"name":"box"}"""),
                )
                .getOrThrow()
                .map { it.data.kind },
        )
    }

    @Test
    fun everyEntityHasItsEnvelopeCheckedWhateverItsKind() {
        assertLeftOut(entity("worktree", "{}", id = "\"\""))
        assertLeftOut(entity("worktree", "[]"))
        assertLeftOut("""{"kind":"worktree","id":"i","seq":-1,"data":{}}""")
        assertLeftOut("""{"kind":1,"id":"i","seq":1,"data":{}}""")
        assertLeftOut("[]")
    }

    @Test
    fun aKnownKindWithBadDataIsLeftOutOfTheList() {
        assertLeftOut(entity("machine", """{"name":""}"""))
    }

    @Test
    fun anUnknownStateIsReadAsIdle() {
        assertEquals(SessionState.IDLE, readSession().state)
        val state = { wire: String ->
            (read(session().replace("\"state\":\"idle\"", "\"state\":\"$wire\""))
                    .getOrThrow()
                    .single()
                    .data as EntityData.Session)
                .state
        }
        assertEquals(SessionState.NEEDS_YOU, state("needs-you"))
        assertEquals(SessionState.IDLE, state("paused"))
        assertEquals(SessionState.IDLE, state(""))
    }

    @Test
    fun aThreadSaysWhichCardSuggestsItAndHowItsStartStands() {
        val own = "t".repeat(22)
        fun thread(more: String) =
            entity(
                "mission-thread",
                """{"mission":"$own","title":"Cart","state":"suggested","since":1,"session":null,"about":"","origin":"coordinator","resolvedAt":null,"resolvedBy":null,"createdAt":1$more}""",
            )
        fun suggestion(more: String) =
            (read(thread(more)).getOrThrow().single().data as EntityData.MissionThread).suggestion
        assertEquals(null, suggestion(""))
        val known =
            mapOf(
                """{"card":"c1"}""" to ThreadSuggestion("c1"),
                """{"card":null,"failed":true}""" to ThreadSuggestion(null, failed = true),
                """{"card":"c1","starting":true,"later":1}""" to
                    ThreadSuggestion("c1", starting = true),
            )
        for ((wire, expected) in known) assertEquals(
            expected,
            suggestion(""","suggestion":$wire"""),
        )
        assertLeftOut(thread(""","suggestion":{"card":1}"""))
        assertLeftOut(thread(""","suggestion":"yes""""))
    }

    @Test
    fun anUnknownTrustIsReadAsAskWithinItsLength() {
        val trust = { wire: String ->
            read(entity("project", """{"name":"a","path":"/a","trust":"$wire"}""")).map {
                (it.single().data as EntityData.Project).trust
            }
        }
        assertEquals(ProjectTrust.ASK, trust("sometimes").getOrThrow())
        assertEquals(ProjectTrust.ASK, trust("x".repeat(64)).getOrThrow())
        assertTrue(trust("x".repeat(65)).isFailure)
        assertTrue(trust("").isFailure)
    }

    @Test
    fun anAgentIsALowercaseAsciiWordOfAtMost64Characters() {
        val agent = { id: String ->
            read(session().replace("\"agent\":\"fake\"", "\"agent\":\"$id\""))
        }
        assertTrue(agent("a1" + "b".repeat(62)).isSuccess)
        for (bad in listOf("", "Fake", "1a", "fa-ke", "a" + "b".repeat(64), "fake\\n")) {
            assertTrue(bad, agent(bad).isFailure)
        }
    }

    @Test
    fun aRequestIdIsUpTo64AsciiLettersDigitsAndHyphens() {
        val request = { id: String ->
            read(session(""","request":{"id":"$id","kind":"question","at":1,"seq":1}"""))
        }
        assertTrue(request("Ab-9".repeat(16)).isSuccess)
        for (bad in listOf("", "a_b", "Ab-9".repeat(16) + "x", "a b", "a\\n")) assertTrue(
            bad,
            request(bad).isFailure,
        )
    }

    @Test
    fun aQueueCountIsAnyWholeNumberNotOnlyUpTo20() {
        assertEquals(
            SessionQueue(21, 0),
            readSession(""","queue":{"count":21,"version":0}""").queue,
        )
        assertEquals(
            SessionQueue(1000, 0),
            readSession(""","queue":{"count":1000,"version":0}""").queue,
        )
        assertLeftOut(session(""","queue":{"count":-1,"version":0}"""))
    }

    @Test
    fun textsHaveTheirLengthsInCodePoints() {
        val astral = "😀"
        val cases =
            listOf(
                { n: Int -> entity("machine", """{"name":"${astral.repeat(n)}"}""") } to 255,
                { n: Int ->
                    entity("project", """{"name":"${astral.repeat(n)}","path":"/a"}""")
                } to 100,
                { n: Int ->
                    entity("project", """{"name":"a","path":"${astral.repeat(n)}"}""")
                } to 4096,
                { n: Int ->
                    entity("machine", """{"name":"m"}""", id = "\"${astral.repeat(n)}\"")
                } to 200,
                { n: Int -> session(""","mode":"${astral.repeat(n)}"""") } to 64,
                { n: Int -> session(""","suggestion":"${astral.repeat(n)}"""") } to 2000,
                { n: Int ->
                    session().replace("\"project\":\"p\"", "\"project\":\"${astral.repeat(n)}\"")
                } to 200,
                { n: Int ->
                    entity(
                        "settings",
                        """{"defaultPermissionMode":"${astral.repeat(n)}","defaultProjectTrust":"ask"}""",
                    )
                } to 64,
                { n: Int ->
                    session(""","request":{"id":"r","kind":"${astral.repeat(n)}","at":1,"seq":1}""")
                } to 64,
            )
        for ((entity, max) in cases) {
            assertTrue(entity(max), read(entity(max)).isSuccess)
            assertTrue(entity(max + 1), read(entity(max + 1)).isFailure)
            assertTrue(entity(0), read(entity(0)).isFailure)
        }
    }

    @Test
    fun anEpochIs1To100CodePoints() {
        val result = { epoch: String ->
            runCatching {
                readDirectorySubscribeResult(
                    Fields(
                        Json.parseToJsonElement(
                                """{"epoch":"$epoch","seq":1,"reset":false,"entities":[]}"""
                            )
                            .jsonObject,
                        "result",
                    )
                )
            }
        }
        assertTrue(result("e".repeat(100)).isSuccess)
        assertTrue(result("e".repeat(101)).isFailure)
        assertTrue(result("").isFailure)
    }

    @Test
    fun aChangeHasItsSeqAbovePrevious() {
        val change = { previous: Int, seq: Int ->
            runCatching {
                readDirectoryChange(
                    Fields(
                        Json.parseToJsonElement(
                                """{"epoch":"e","previous":$previous,"seq":$seq,"entities":[]}"""
                            )
                            .jsonObject,
                        "data",
                    )
                )
            }
        }
        assertEquals(DirectoryChange("e", 3, 5, emptyList()), change(3, 5).getOrThrow())
        assertTrue(change(3, 3).isFailure)
        assertTrue(change(4, 3).isFailure)
    }

    @Test
    fun windowsShellPathsAreLocalAndOnlyTheChoiceIsSentBack() {
        fun settings(file: String, choice: String = "git-bash") =
            read(
                entity(
                    "settings",
                    """{"defaultPermissionMode":"auto","defaultProjectTrust":"ask",
                    "windowsShell":"$choice","windowsShells":{"pwsh":null,"powershell":null,
                    "git-bash":"$file","effective":"git-bash"}}""",
                )
            )
        val file = "D:/Git Tools/bin/bash.exe"
        val data = settings(file).getOrThrow().single().data as EntityData.Settings
        assertEquals(WindowsShell.GIT_BASH, data.windowsShell)
        assertEquals(WindowsShells(null, null, file, InstalledShell.GIT_BASH), data.windowsShells)
        assertTrue(settings("bash.exe").isFailure)
        assertTrue(settings("//host/share/bash.exe").isFailure)
        assertTrue(settings("D:/" + "x".repeat(ProtocolLimits.MAX_PATH_LENGTH)).isFailure)
        assertTrue(settings(file, "other").isFailure)
        for (choice in WindowsShell.entries) {
            val call = changeSettings(SettingsChange(windowsShell = choice))
            val word = choice.wire
            assertEquals("""{"windowsShell":"$word"}""", call.params.toString())
        }
    }

    @Test
    fun readsServerSettingsAndTheirAbsenceFromOlderServers() {
        val full =
            read(
                    entity(
                        "settings",
                        """{"defaultPermissionMode":"auto","defaultProjectTrust":"trusted",
                        "newSessionAgent":{"agent":"codex","model":"m","thinkingLevel":null,"fast":true},
                        "worktreeFolder":null,"branchPrefix":"","branchNaming":"semantic",
                        "titleInstructions":"Use uppercase.\n\tShort titles.",
                        "branchInstructions":"Say why","gitTextStyle":"custom",
                        "gitTextRules":"Start with TEA:\n\tIn English.","pullRequestTemplate":true,
                        "dropAgentCredit":false,"continueAfterLimit":true,
                        "snoozeUntilLimit":false,"promptSuggestions":true,"keepAwake":false,"keepRecord":false,"worktreeSweep":false,
                        "worktreeIdleDays":14,
                        "archiveInactive":true,
                        "archiveIdleDays":7,
                        "archiveKeepPullRequests":false,
                        "archiveOnClose":true,
                        "updateByItself":false,
                        "updateAgents":true,
                        "checkAgentUpdates":false,
                        "usageSources":{"codex":true,"pi":false},
                        "agentDetails":{"codex":{"name":"Night shift","colour":"#7757dc","later":1},
                        "pi":{"removed":true,"colour":"teal"},"grok":{"later":1},"Bad id":{"removed":true}},
                        "onlyHere":["branchPrefix","titleInstructions","later"],"later":1}""",
                    )
                )
                .getOrThrow()
                .single()
                .data as EntityData.Settings
        assertEquals(
            EntityData.Settings(
                "auto",
                ProjectTrust.TRUSTED,
                knowsNewSessionAgent = true,
                newSessionAgent = NewSessionAgent("codex", "m", null, true),
                branchPrefix = "",
                branchNaming = BranchNaming.SEMANTIC,
                titleInstructions = "Use uppercase.\n\tShort titles.",
                branchInstructions = "Say why",
                gitTextStyle = GitTextStyle.CUSTOM,
                gitTextRules = "Start with TEA:\n\tIn English.",
                pullRequestTemplate = true,
                dropAgentCredit = false,
                continueAfterLimit = true,
                snoozeUntilLimit = false,
                promptSuggestions = true,
                keepAwake = false,
                keepRecord = false,
                worktreeSweep = false,
                worktreeIdleDays = 14,
                archiveInactive = true,
                archiveIdleDays = 7,
                archiveKeepPullRequests = false,
                archiveOnClose = true,
                updateByItself = false,
                updateAgents = true,
                checkAgentUpdates = false,
                onlyHere = setOf(FollowedSetting.BRANCH_PREFIX, FollowedSetting.TITLE_INSTRUCTIONS),
                usageSources = mapOf("codex" to true, "pi" to false),
                agentDetails =
                    mapOf(
                        "codex" to AgentDetail("Night shift", "#7757dc"),
                        "pi" to AgentDetail(removed = true),
                    ),
            ),
            full,
        )
        val old =
            read(
                    entity(
                        "settings",
                        """{"defaultPermissionMode":"ask","defaultProjectTrust":"x"}""",
                    )
                )
                .getOrThrow()
                .single()
                .data
        assertEquals(EntityData.Settings("ask", ProjectTrust.ASK), old)
        assertLeftOut(
            entity(
                "settings",
                """{"defaultPermissionMode":"ask","defaultProjectTrust":"ask","worktreeIdleDays":0}""",
            )
        )
    }

    @Test
    fun readsAgentPreferencesAndChangesThemWhole() {
        fun settings(preferences: String) =
            read(
                entity(
                    "settings",
                    """{"defaultPermissionMode":"ask","defaultProjectTrust":"ask",
                    "agentPreferences":$preferences}""",
                )
            )
        val read =
            settings(
                    """{"codex":{"off":true,"hidden":["a"],"order":["b","a"],
                    "added":[{"id":"x/y","name":"Mine"},{"id":"z"}],"startWith":"b"},
                    "claudecode":{}}"""
                )
                .getOrThrow()
                .single()
                .data as EntityData.Settings
        val codex =
            AgentPreference(
                off = true,
                hidden = listOf("a"),
                order = listOf("b", "a"),
                added = listOf(AddedModel("x/y", "Mine"), AddedModel("z")),
                startWith = "b",
            )
        assertEquals(
            mapOf("codex" to codex, "claudecode" to AgentPreference()),
            read.agentPreferences,
        )
        assertTrue(settings("""{"Codex":{}}""").isFailure)
        assertTrue(settings("""{"codex":{"added":[{"id":"z"},{"id":"z"}]}}""").isFailure)
        assertTrue(settings("""{"codex":{"hidden":["a b"]}}""").isFailure)
        val params =
            changeSettings(
                    SettingsChange(
                        agentPreferences =
                            mapOf("codex" to codex, "claudecode" to AgentPreference())
                    )
                )
                .params
        assertEquals(
            """{"agentPreferences":{"codex":{"off":true,"hidden":["a"],"order":["b","a"],""" +
                """"added":[{"id":"x/y","name":"Mine"},{"id":"z"}],"startWith":"b"}}}""",
            params.toString(),
        )
        assertThrows(IllegalArgumentException::class.java) {
            changeSettings(
                SettingsChange(
                    agentPreferences =
                        mapOf("codex" to AgentPreference(added = List(21) { AddedModel("m$it") }))
                )
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            changeSettings(
                SettingsChange(
                    agentPreferences =
                        (1..40).associate {
                            "a$it" to AgentPreference(hidden = List(100) { "model-number-$it" })
                        }
                )
            )
        }
    }

    @Test
    fun readsAndWritesTheModelsAnAgentIsLimitedTo() {
        fun settings(more: String) =
            read(
                    entity(
                        "settings",
                        """{"defaultPermissionMode":"ask","defaultProjectTrust":"ask"$more}""",
                    )
                )
                .map { (it.single().data as EntityData.Settings).agentPreferences }
        val only = """"onlyModels":{"codex":["a"],"other":[]}"""
        val read = settings(""","agentPreferences":{"codex":{"off":true}},$only""").getOrThrow()
        assertEquals(
            mapOf(
                "codex" to AgentPreference(off = true, only = listOf("a")),
                "other" to AgentPreference(only = emptyList()),
            ),
            read,
        )
        assertEquals(null, settings(",$only").getOrThrow())
        val change =
            SettingsChange(agentPreferences = read, onlyModels = onlyModels(checkNotNull(read)))
        assertEquals(
            """{"agentPreferences":{"codex":{"off":true}},$only}""",
            changeSettings(change).params.toString(),
        )
        assertThrows(IllegalArgumentException::class.java) {
            changeSettings(SettingsChange(onlyModels = mapOf("codex" to List(501) { "m$it" })))
        }
    }

    @Test
    fun theColoursOfAgentsAreTheOnesEveryOtherAppOffers() {
        assertEquals(
            ExportedExamples.root.objects("agentColours").map { it.str("name") to it.str("value") },
            agentColours.map { it.name to it.value },
        )
    }

    @Test
    fun removingAnAgentIsOneChangeOfBothSettings() {
        val change =
            SettingsChange(
                agentPreferences = mapOf("codex" to AgentPreference(off = true)),
                agentDetails =
                    mapOf(
                        "codex" to AgentDetail("Second pair of eyes", "#1c9488", removed = true),
                        "pi" to AgentDetail(),
                    ),
                changed =
                    mapOf(
                        "agentPreferences" to listOf("codex/off"),
                        "agentDetails" to listOf("codex"),
                    ),
            )
        val example =
            ExportedExamples.table("methods").obj("settings.update").objects("params").single {
                "agentPreferences" in it && "agentDetails" in it
            }
        assertEquals(example, changeSettings(change).params)
    }

    @Test
    fun refusesDetailsOfAgentsThatTheServerWouldRefuse() {
        val name = "é".repeat(39) + "🐋"
        val good = mapOf("codex" to AgentDetail(name, agentColours.first().value))
        changeSettings(SettingsChange(agentDetails = good))
        for (bad in
            listOf(
                AgentDetail(name = name + "x"),
                AgentDetail(name = " x"),
                AgentDetail(name = "a\tb"),
                AgentDetail(name = ""),
                AgentDetail(colour = "#D14343"),
                AgentDetail(colour = "d14343"),
            )) assertThrows("$bad", IllegalArgumentException::class.java) {
            changeSettings(SettingsChange(agentDetails = mapOf("codex" to bad)))
        }
        assertThrows(IllegalArgumentException::class.java) {
            val many = List(65) { "a$it" to AgentDetail(removed = true) }.toMap()
            changeSettings(SettingsChange(agentDetails = many))
        }
    }

    @Test
    fun readsMcpServers() {
        val servers =
            (read(
                        entity(
                            "mcp",
                            """{"servers":[
                            {"id":"a","name":"files","enabled":true,"status":"ok","createdAt":1,"updatedAt":1,
                            "transport":{"kind":"command","command":"npx","args":[],"env":{},"secretEnv":[]}},
                            {"id":"b","name":"docs","enabled":false,"status":"later","createdAt":1,"updatedAt":1,
                            "transport":{"kind":"http","url":"https://example.com/mcp","headers":{},"auth":"none","secretHeaders":[]}}
                            ],"switches":[]}""",
                            id = "\"machine\"",
                        )
                    )
                    .getOrThrow()
                    .single()
                    .data as EntityData.Mcp)
                .servers
        assertEquals(
            listOf(
                McpServer("a", "files", true, McpStatus.OK, McpTransport.Program("npx"), 1),
                McpServer(
                    "b",
                    "docs",
                    false,
                    null,
                    McpTransport.Remote("https://example.com/mcp"),
                    1,
                ),
            ),
            servers,
        )
    }
}
