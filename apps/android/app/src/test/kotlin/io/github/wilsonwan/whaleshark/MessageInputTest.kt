package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.COMPOSER_REFERENCES
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.QUOTE_PLACES
import io.github.wilsonwan.whaleshark.protocol.SKILLS
import io.github.wilsonwan.whaleshark.protocol.SKILL_TEXT
import io.github.wilsonwan.whaleshark.saved.SavedPrompt
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

internal fun commandReply(vararg names: String) = buildJsonObject {
    put("known", true)
    putJsonArray("commands") {
        for (name in names) addJsonObject {
            put("name", name)
            put("hint", "<path>")
            put("description", "Run $name")
        }
    }
}

internal fun skillReply(vararg names: String, readable: Set<String> = emptySet()) =
    buildJsonObject {
        putJsonArray("skills") {
            for (name in names) addJsonObject {
                put("name", name)
                put("hint", null as String?)
                put("description", "About $name")
                put("skill", true)
                if (name in readable) put("canInsertText", true)
            }
        }
    }

internal fun fileReply(vararg names: String, complete: Boolean = true) = buildJsonObject {
    put("complete", complete)
    put("paths", JsonArray(names.map(::JsonPrimitive)))
}

class MessageInputTest {
    private lateinit var fake: FakeMachine
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private lateinit var owner: MachineSessions
    private lateinit var field: MessageInput
    private val shown
        get() = checkNotNull(field.suggestions)

    private val queries
        get() = fake.params("files.find").map { it.getValue("query").jsonPrimitive.content }

    private suspend fun TestScope.open(
        commands: Boolean = true,
        projects: Boolean = true,
        skills: Boolean = false,
        quotes: Boolean = false,
        agent: String = "fake",
        insert: Boolean = false,
        references: Boolean = false,
        secondAgent: Boolean = false,
    ) {
        val entities =
            if (projects)
                listOf(
                    FakeMachine.project(),
                    projectEntry("b", "Other"),
                    FakeMachine.session("s", agent = agent),
                    FakeMachine.session("other"),
                )
            else emptyList()
        fake = FakeMachine(backgroundScope, entities)
        if (agent != "fake") fake.agents = catalogue(capable(agent, "commands"))
        if (commands) fake.capabilities("commands")
        if (skills) fake.features = listOf(SKILLS)
        if (insert) fake.features = listOf(SKILLS, SKILL_TEXT)
        if (quotes) fake.features = listOf(QUOTE_PLACES)
        if (references) {
            fake.capabilities("models", "files")
            fake.features = listOf(COMPOSER_REFERENCES)
            fake.models["fake"] = listing(model("shop"))
            if (secondAgent) {
                fake.agents =
                    catalogue(capable("fake", "models", "files"), capable("other", "models"))
                fake.models["other"] = listing(model("shop-two"))
            }
        }
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        owner =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                clock = testScheduler.timeSource,
            )
        if (projects) owner.selected.value = "s" else owner.newSession.open(null)
        testScheduler.runCurrent()
        field = owner.composer?.input ?: owner.newSession.input
        field.focus(true)
    }

    private fun edit(text: String, selection: TextRange = TextRange(text.length)) =
        field.change(TextFieldValue(text, selection))

    @Test
    fun aColonAtAWordStartListsOnlyReadableSkillsAndRanksBeforeLimiting() = runTest {
        open(insert = true)
        val names = List(55) { "more$it" } + listOf("Recheck", "REview")
        fake.skills = skillReply("remote", *names.toTypedArray(), readable = names.toSet())
        fake.commands = commandReply("rerun")
        field.prompts = listOf(SavedPrompt("1", "Release", "Write the notes"))
        for (text in listOf("meet 12:30", "host:443", "x:re", "https://desk", "end :re ")) {
            edit(text)
            testScheduler.runCurrent()
            assertNull(field.suggestions)
        }
        assertTrue(fake.params("skills.list").isEmpty())
        edit("please\u00a0:")
        testScheduler.runCurrent()
        assertEquals(50, shown.rows.size)
        edit("please\u00a0:rE")
        assertEquals(listOf("Recheck", "REview") + names.take(48), shown.rows.map { it.label })
        assertEquals("About Recheck", shown.rows.first().about)
        assertTrue(shown.insertOnly)
        edit(":remote")
        assertEquals("No skills to insert.", shown.message)
        assertNull(shown.failure)
        assertTrue(fake.params("skills.read").isEmpty())
    }

    @Test
    fun theSkillBodyIsOneUndoableEditThatKeepsAttachmentsAndQuotes() = runTest {
        open(insert = true)
        val name = "skill:brief"
        val body = "# Plan\n  - Check the change\n\nKeep the result."
        fake.skills = skillReply(name, readable = setOf(name))
        fake.skillTexts = mapOf(name to body)
        val attachment = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        val quote = Excerpt(ExcerptKind.QUOTE, "Answer", "First")
        owner.composer!!.draft = Draft(attachments = listOf(attachment), excerpts = listOf(quote))
        edit("Before :brief after", TextRange(9))
        testScheduler.runCurrent()
        val before = field.draft
        val chip = before.chips.single()
        field.pick(shown, shown.rows.single())
        assertTrue(shown.loading)
        testScheduler.runCurrent()
        assertEquals(
            buildJsonObject {
                put("agent", "fake")
                put("name", name)
                putJsonObject("target") { put("session", "s") }
            },
            fake.params("skills.read").single(),
        )
        assertEquals(TextFieldValue("Before $body after", TextRange(7 + body.length)), field.value)
        assertSame(chip, field.draft.chips.single())
        assertEquals(listOf(quote), field.draft.excerpts)
        assertEquals(field.draft.message, savedText(field.draft.saved().encode()).draft().message)
        assertTrue(field.focused)
        assertNull(field.suggestions)
        assertTrue(fake.params("sessions.send").isEmpty())
        assertTrue(field.undoInsertion())
        assertSame(before, field.draft)
        assertEquals(TextRange(9), field.value.selection)
        assertFalse(field.undoInsertion())
    }

    @Test
    fun aDisabledOrUnmatchedSkillCanNeverSupplyAnInsertion() = runTest {
        open(agent = "codex", insert = true)
        fake.skills = skillReply("local", "disabled", readable = setOf("disabled", "local"))
        fake.commands = buildJsonObject {
            put("known", true)
            put("commands", skillReply("remote", "local").getValue("skills"))
        }
        edit(":")
        testScheduler.runCurrent()
        assertEquals("local", shown.rows.single().label)
        edit("/")
        testScheduler.runCurrent()
        assertEquals(listOf("/local", "/remote"), shown.rows.map { it.label })
        assertNull(shown.rows.last().textSkill)
        field.pick(shown, shown.rows.last())
        assertEquals("/remote ", field.draft.text)
        assertTrue(fake.params("skills.read").isEmpty())
    }

    @Test
    fun hidingSkillsRestoresShadowedCommandsButTheMenuAndColonStillFindSkills() = runTest {
        open(insert = true)
        fake.skills = skillReply("same", readable = setOf("same"))
        val direct = commandReply("same", "test").getValue("commands").jsonArray
        val reported = skillReply("reported").getValue("skills").jsonArray
        fake.commands = commandReply().changed { put("commands", JsonArray(direct + reported)) }
        field.prompts = listOf(SavedPrompt("1", "Plan", "Outline"))
        edit("/")
        testScheduler.runCurrent()
        val all = listOf("/same", "/reported", "Plan", "/test")
        assertEquals(all, shown.rows.map { it.label })
        assertEquals(SuggestionKind.SKILL, shown.rows.first().kind)
        field.showSkillsInSlash = false
        assertEquals(listOf("Plan", "/same", "/test"), shown.rows.map { it.label })
        assertEquals(SuggestionKind.COMMAND, shown.rows[1].kind)
        field.showSkillsInSlash = true
        assertEquals(all, shown.rows.map { it.label })
        field.showSkillsInSlash = false
        edit(":")
        testScheduler.runCurrent()
        assertEquals("same", shown.rows.single().label)
        edit("")
        field.begin('/')
        testScheduler.runCurrent()
        assertEquals(all, shown.rows.map { it.label })
        edit("/sa")
        field.pick(shown, shown.rows.single())
        assertEquals("/same ", field.draft.text)
        edit("/")
        testScheduler.runCurrent()
        assertEquals(listOf("Plan", "/same", "/test"), shown.rows.map { it.label })
    }

    @Test
    fun anOlderServerKeepsColonsPlainAndSlashesInvocable() = runTest {
        open(skills = true)
        fake.skills = skillReply("plan", readable = setOf("plan"))
        edit(":plan")
        testScheduler.runCurrent()
        assertNull(field.suggestions)
        assertTrue(fake.params("skills.list").isEmpty())
        edit("/plan")
        testScheduler.runCurrent()
        assertNull(shown.rows.single().textSkill)
        field.pick(shown, shown.rows.single())
        assertEquals("/plan ", field.draft.text)
        val refused =
            owner.actions.skillText(
                checkNotNull(owner.connection),
                "fake",
                FileTarget.Session("s"),
                "plan",
            )
        assertEquals("unsupported", (refused as SessionResult.Failure).code)
        assertTrue(fake.params("skills.read").isEmpty())
    }

    @Test
    fun listingAndReadingFailuresCanBeRetriedOrDismissedWithoutLosingTheDraft() = runTest {
        open(insert = true)
        fake.skills = skillReply("notes", readable = setOf("notes"))
        fake.failNext("skills.list", "permission_denied", "Cannot list skills.")
        edit("Try :n now", TextRange(6))
        val before = field.draft
        testScheduler.runCurrent()
        assertEquals("Cannot list skills.", shown.failure)
        field.retry(shown)
        testScheduler.runCurrent()
        fake.failNext("skills.read", "not_found", "This skill is gone.")
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertEquals("This skill is gone.", shown.failure)
        assertSame(before, field.draft)
        assertEquals(TextRange(6), field.value.selection)
        val stale = shown
        field.dismiss()
        field.retry(stale)
        testScheduler.runCurrent()
        assertNull(field.suggestions)
        assertSame(before, field.draft)
        assertEquals(1, fake.params("skills.read").size)
        edit("Try :n now", TextRange(5))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertNotNull(shown.failure)
        fake.skillTexts = mapOf("notes" to "Use paragraphs.")
        field.retry(shown)
        testScheduler.runCurrent()
        assertEquals("Try Use paragraphs. now", field.draft.text)
        assertNull(field.suggestions)
    }

    @Test
    fun theCompleteMessageIncludingQuotesMustFitWithoutCuttingTheBody() = runTest {
        open(insert = true)
        fake.skills = skillReply("plan", readable = setOf("plan"))
        val body = "🐋".repeat(99998)
        fake.skillTexts = mapOf("plan" to body)
        edit(":a x", TextRange(2))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertEquals(TextFieldValue("$body x", TextRange(body.length)), field.value)
        edit(":a xx", TextRange(2))
        testScheduler.runCurrent()
        val before = field.draft
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertSame(before, field.draft)
        assertNull(field.draft.attempted)
        assertTrue(shown.failure.orEmpty().contains("100,000"))
        field.dismiss()
        owner.composer!!.ask(Excerpt(ExcerptKind.QUOTE, "Answer", "First"))
        edit(":a x", TextRange(2))
        testScheduler.runCurrent()
        val quoted = field.draft
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertSame(quoted, field.draft)
        assertTrue(shown.failure.orEmpty().contains("100,000"))
    }

    @Test
    fun aLateSkillCannotReplaceALaterEditSelectionOrChoice() = runTest {
        for (action in listOf("dismiss", "text", "selection", "choice", "quote", "blur")) {
            open(insert = true)
            fake.skills = skillReply("plan", "plot", readable = setOf("plan", "plot"))
            fake.skillTexts = mapOf("plan" to "First", "plot" to "Second")
            edit("Use :pl now", TextRange(7))
            testScheduler.runCurrent()
            val gate = fake.hold("skills.read")
            field.pick(shown, shown.rows.first())
            testScheduler.runCurrent()
            assertTrue(shown.loading)
            assertEquals(1, fake.params("skills.read").size)
            when (action) {
                "dismiss" -> field.dismiss()
                "text" -> edit("Use :pl later", TextRange(7))
                "selection" -> edit("Use :pl now", TextRange(6))
                "choice" -> {
                    edit("Use :pl now", TextRange(6))
                    testScheduler.runCurrent()
                    field.pick(shown, shown.rows.last())
                }
                "quote" -> owner.composer!!.ask(Excerpt(ExcerptKind.QUOTE, "Answer", "First"))
                "blur" -> field.focus(false)
            }
            gate.complete(Unit)
            testScheduler.runCurrent()
            val expected =
                when (action) {
                    "text" -> "Use :pl later"
                    "choice" -> "Use Second now"
                    else -> "Use :pl now"
                }
            assertEquals(action, expected, field.draft.text)
            if (action == "selection") assertEquals(TextRange(6), field.value.selection)
            if (action == "quote") assertEquals(1, field.draft.excerpts.size)
            assertTrue(fake.params("sessions.send").isEmpty())
        }
    }

    @Test
    fun aSkillReadBelongsToOneSessionAgentProjectAndConnection() = runTest {
        for (action in listOf("session", "agent", "project", "restart", "connection", "machine")) {
            open(insert = true)
            fake.skills = skillReply("plan", readable = setOf("plan"))
            fake.skillTexts = mapOf("plan" to "Late")
            if (action == "project") {
                owner.newSession.open("p")
                testScheduler.runCurrent()
                field = owner.newSession.input
                field.focus(true)
            }
            edit(":p")
            testScheduler.runCurrent()
            val gate = fake.hold("skills.read")
            field.pick(shown, shown.rows.single())
            testScheduler.runCurrent()
            val request = fake.params("skills.read").single()
            when (action) {
                "session" -> owner.selected.value = "other"
                "agent" -> fake.change(FakeMachine.session("s", agent = "other"))
                "project" -> {
                    assertEquals(buildJsonObject { put("project", "p") }, request["target"])
                    owner.newSession.chooseProject("b")
                }
                "restart" -> fake.restart()
                "connection" -> {
                    fake.drop()
                    fake.connect()
                }
                "machine" -> owner.cancel()
            }
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(action, ":p", field.draft.text)
            assertTrue(fake.params("sessions.send").isEmpty())
        }
    }

    @Test
    fun codexUsesDiskSkillsOnlyUntilItReportsItsList() = runTest {
        open(skills = true, agent = "codex")
        fake.skills = skillReply("review")
        fake.commands = buildJsonObject {
            put("known", false)
            putJsonArray("commands") {}
        }
        edit("/")
        testScheduler.runCurrent()
        assertEquals("/review", shown.rows.single().label)
        edit("")
        fake.commands = commandReply()
        edit("/")
        testScheduler.runCurrent()
        assertTrue(shown.rows.isEmpty())
        edit("")
        fake.commands = buildJsonObject {
            put("known", true)
            put("commands", skillReply("example", "changed").getValue("skills"))
        }
        edit("/")
        testScheduler.runCurrent()
        assertEquals(listOf("/changed", "/example"), shown.rows.map { it.label })
    }

    @Test
    fun aCaretInsideASurrogatePairCannotSearchOrSplitTheDraft() = runTest {
        open()
        fake.foundFiles = fileReply("file")
        val text = "@🐋"
        edit(text)
        testScheduler.runCurrent()
        val previous = shown
        edit(text, TextRange(2))
        delay(150)
        testScheduler.runCurrent()
        field.pick(previous, previous.rows.single())
        assertEquals(listOf("🐋"), queries)
        assertNull(field.suggestions)
        assertEquals(text, field.draft.text)
        edit(text, TextRange(1))
        testScheduler.runCurrent()
        assertEquals(listOf("🐋", ""), queries)
        field.pick(shown, shown.rows.single())
        assertEquals("@file 🐋", field.draft.text)
    }

    @Test
    fun movingACommandKeepsTheNextLine() = runTest {
        open()
        fake.commands = commandReply("review")
        edit("Review /rev\nKeep the tests unchanged", TextRange(11))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        assertEquals("/review Review \nKeep the tests unchanged", field.draft.text)
    }

    @Test fun aPickedCommandReceivesTheLinkedQuote() = checkQuotedCommand("review")

    @Test
    fun aCommandWithAnInternalSlashReceivesTheLinkedQuote() = checkQuotedCommand("git:commit/all")

    private fun checkQuotedCommand(name: String) = runTest {
        open(quotes = true)
        fake.commands = commandReply(name)
        val composer = checkNotNull(owner.composer)
        composer.ask(Excerpt(ExcerptKind.QUOTE, "Answer", "First", AnswerPlace("a", 1)))
        edit("/" + name.take(3))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        edit(field.draft.text + "Check")
        composer.send(owner.connection, field.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        val sent = fake.params("sessions.send").single()
        assertEquals("/$name\n\n> First\n\nCheck", sent.getValue("text").jsonPrimitive.content)
        val link = sent.getValue("quotes").jsonArray.single().jsonObject
        assertEquals(name.length + 3, link.getValue("start").jsonPrimitive.int)
        assertEquals(name.length + 10, link.getValue("end").jsonPrimitive.int)
    }

    @Test
    fun pickingTheExactWordKeepsItsIdentityUntilItIsEditedIntoAPath() = runTest {
        open()
        fake.commands = commandReply("git:commit/all")
        checkNotNull(owner.composer).ask(Excerpt(ExcerptKind.QUOTE, "Answer", "First"))
        val command = "/git:commit/all"
        edit(command)
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        assertEquals("$command\n\n> First", savedText(field.draft.saved().encode()).draft().message)
        edit("/usr/bin is missing")
        assertEquals("> First\n\n/usr/bin is missing", field.draft.message)
    }

    @Test
    fun commandMatchingPreservesSigmaPrefixesAndSupplementaryCasePairs() = runTest {
        open()
        fake.commands = commandReply("xος", "ΟΣΑ", "ΟΣ", "x𐐀", "𐐨a")
        edit("/ΟΣ")
        testScheduler.runCurrent()
        val expected = listOf("/ΟΣΑ", "/ΟΣ", "/xος")
        assertEquals(expected, shown.rows.map { it.label })
        edit("/οσ")
        assertEquals(expected, shown.rows.map { it.label })
        edit("/𐐨")
        assertEquals(listOf("/𐐨a", "/x𐐀"), shown.rows.map { it.label })
    }

    @Test
    fun commandsNeedAnExistingSessionWithTheCapabilityAndFilesNeedAProject() = runTest {
        open(commands = false)
        edit("/")
        assertNull(field.suggestions)
        assertEquals("/", field.draft.text)
        open(projects = false)
        edit("/")
        assertNull(field.suggestions)
        edit("@")
        assertNull(field.suggestions)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.commands").isEmpty())
        assertTrue(queries.isEmpty())
    }

    @Test
    fun replacingTheDraftWithIdenticalTextInvalidatesThePick() = runTest {
        open()
        fake.foundFiles = fileReply("file")
        edit("@f")
        testScheduler.runCurrent()
        val old = shown
        val replacement = Draft("@f")
        owner.composer!!.draft = replacement
        field.pick(old, old.rows.single())
        assertSame(replacement, field.draft)
    }

    @Test
    fun selectingAnotherSessionInvalidatesAPickBeforeTheCollectorRuns() = runTest {
        open()
        fake.commands = commandReply("format")
        edit("/f")
        testScheduler.runCurrent()
        val old = shown
        owner.selected.value = "other"
        assertSame(field, owner.composer!!.input)
        field.pick(old, old.rows.single())
        assertEquals("/f", field.draft.text)
    }

    @Test
    fun unfocusedEditsCannotOpenListsOrStartReads() = runTest {
        open()
        field.focus(false)
        for (text in listOf("/f", "@f")) {
            edit(text)
            testScheduler.runCurrent()
            assertNull(field.suggestions)
        }
        assertTrue(fake.params("sessions.commands").isEmpty())
        assertTrue(queries.isEmpty())
    }

    @Test
    fun changingTheTriggerWithTheSameQuerySwitchesLists() = runTest {
        open()
        fake.commands = commandReply("format")
        fake.foundFiles = fileReply("file")
        edit("@f")
        testScheduler.runCurrent()
        assertEquals("file", shown.rows.single().label)
        edit("/f")
        testScheduler.runCurrent()
        assertEquals("/format", shown.rows.single().label)
        edit("@f")
        delay(150)
        testScheduler.runCurrent()
        assertEquals("file", shown.rows.single().label)
        assertEquals(listOf("f", "f"), queries)
    }

    @Test
    fun aHeldFileReplyCannotSearchForThePendingCommand() = runTest {
        open()
        val files = fake.hold("files.find")
        val commands = fake.hold("sessions.commands")
        fake.commands = commandReply("format")
        edit("see\ufeff@file")
        testScheduler.runCurrent()
        assertEquals(listOf("file"), queries)
        edit("/f")
        testScheduler.runCurrent()
        files.complete(Unit)
        delay(150)
        testScheduler.runCurrent()
        assertTrue(shown.loading)
        assertEquals(SKILLS_TITLE, shown.title)
        assertEquals(listOf("file"), queries)
        commands.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("/format", shown.rows.single().label)
    }

    @Test
    fun commandReplyUsesTheLatestWholeWordAndFiltersBeforeTakingFifty() = runTest {
        open()
        for (text in listOf("x/", "/a ", "a@b", "@f ", "/a\n")) {
            edit(text)
            assertNull(field.suggestions)
        }
        val names = List(400) { "other$it" } + List(98) { "xRe$it" } + listOf("reZ", "REa")
        fake.commands = commandReply(*names.toTypedArray())
        val gate = fake.hold("sessions.commands")
        edit("/")
        testScheduler.runCurrent()
        assertTrue(shown.loading)
        edit("/r")
        assertTrue(shown.loading)
        edit("/Re tail", TextRange(2))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf("/reZ", "/REa") + List(48) { "/xRe$it" }, shown.rows.map { it.label })
        val old = shown
        edit("/none")
        assertNull(field.suggestions)
        field.pick(old, old.rows.first())
        assertEquals("/none", field.value.text)
        edit("/Re tail", TextRange(2))
        assertEquals(1, fake.params("sessions.commands").size)
        field.pick(shown, shown.rows[1])
        assertEquals(TextFieldValue("/REa  tail", TextRange(5)), field.value)
        assertNull(field.suggestions)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aSlashListsSkillsThenPromptsThenTheAgentsOwnCommands() = runTest {
        open(skills = true)
        fake.skills = skillReply("core", "review")
        fake.commands = commandReply("review", "recap")
        field.prompts =
            listOf(
                SavedPrompt("1", "Release", "Write the\nnotes"),
                SavedPrompt("2", "Tone", "Be brief"),
            )
        edit("Please /")
        testScheduler.runCurrent()
        assertEquals(
            listOf("/core", "/review", "Release", "Tone", "/recap"),
            shown.rows.map { it.label },
        )
        assertEquals("Write the notes", shown.rows[2].about)
        assertEquals(
            "s",
            fake
                .params("skills.list")
                .single()
                .getValue("target")
                .jsonObject
                .getValue("session")
                .jsonPrimitive
                .content,
        )
        edit("Please /re now", TextRange(10))
        assertEquals(listOf("/review", "/core", "Release", "/recap"), shown.rows.map { it.label })
        field.pick(shown, shown.rows[0])
        assertEquals(TextFieldValue("Please /review  now", TextRange(15)), field.value)
        edit("Please /re now", TextRange(10))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows[2])
        assertEquals("Please Write the\nnotes now", field.draft.text)
        edit("Please /re now", TextRange(10))
        testScheduler.runCurrent()
        field.pick(shown, shown.rows[3])
        assertEquals(TextFieldValue("/recap Please now", TextRange(17)), field.value)
        edit("see /usr/bin")
        testScheduler.runCurrent()
        assertNull(field.suggestions)
    }

    @Test
    fun oneWordNamesConversationsFoldersAndModelsWithoutSwitchingOrSending() = runTest {
        open(references = true)
        fake.change(FakeMachine.session("other").sessionData { put("title", "Shop plan") })
        fake.change(FakeMachine.project("b", "shop", "/work files/shop"))
        fake.change(FakeMachine.project("c", "shop", "/archive/shop", archived = true))
        fake.foundChats = buildJsonArray {
            addJsonObject {
                put("session", "other")
                put("id", "aside")
                put("title", "Shop cost?")
            }
        }
        fake.foundFiles = fileReply("shop.md").changed { putJsonArray("folders") { add("shop") } }
        testScheduler.runCurrent()
        edit("Read @SHOP")
        testScheduler.runCurrent()
        assertEquals(
            listOf("SESSION", "SIDE", "PROJECT", "MODEL", "FOLDER", "FILE"),
            shown.rows.map { it.kind.name },
        )
        assertEquals(JsonPrimitive(true), fake.params("files.find").single()["folders"])
        assertTrue(shown.rows[1].conversation!!.attach)
        assertTrue(shown.rows[1].about!!.contains("Shop plan"))
        assertEquals("@\"/work files/shop\" ", shown.rows[2].insertion)
        field.pick(shown, shown.rows.first())
        assertEquals("Read Shop plan (session_read {\"session\":\"other\"}) ", field.value.text)
        edit("Use @shop:FAK")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(SuggestionKind.MODEL, shown.rows.single().kind)
        field.pick(shown, shown.rows.single())
        assertEquals(
            "Use Name shop (subagent_start {\"agent\":\"fake\",\"model\":\"shop\"}) ",
            field.value.text,
        )
        assertTrue(fake.params("sessions.setModel").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun typingAReferenceLetterByLetterHighlightsTheFirstMatch() = runTest {
        open(references = true)
        fake.change(FakeMachine.session("other").sessionData { put("title", "Shop plan") })
        fake.foundFiles = fileReply("shop.md")
        testScheduler.runCurrent()
        edit("@")
        testScheduler.runCurrent()
        assertEquals(SuggestionKind.FILE, shown.rows.single().kind)
        for (word in listOf("@s", "@sh")) {
            edit(word)
            delay(150)
            testScheduler.runCurrent()
            assertEquals(
                listOf(SuggestionKind.SESSION, SuggestionKind.MODEL, SuggestionKind.FILE),
                shown.rows.map { it.kind },
            )
            assertEquals(0, shown.active)
        }
        field.pick(shown, shown.rows[shown.active])
        assertEquals("Shop plan (session_read {\"session\":\"other\"}) ", field.value.text)
    }

    @Test
    fun movingBackToTheFirstFileKeepsItHighlightedWhenModelsArrive() = runTest {
        open(references = true)
        val models = fake.hold("agents.models")
        fake.foundFiles = fileReply("shop.md", "shop.txt")
        edit("@sh")
        testScheduler.runCurrent()
        assertTrue(shown.move(1))
        assertTrue(shown.move(-1))
        models.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(SuggestionKind.MODEL, shown.rows.first().kind)
        assertEquals("shop.md", shown.rows[shown.active].label)
    }

    @Test
    fun filesStayUsableAndTheNextWordSearchesWhileModelsAndChatsArePending() = runTest {
        open(references = true, secondAgent = true)
        val models = fake.hold("agents.models")
        val chats = fake.hold("sideChats.find")
        fake.foundFiles = fileReply("shop.md")
        edit("@shop")
        testScheduler.runCurrent()
        assertTrue(shown.loading)
        assertEquals(listOf(SuggestionKind.MODEL, SuggestionKind.FILE), shown.rows.map { it.kind })
        assertEquals("shop.md", shown.rows.last().label)
        val moreChats = fake.hold("sideChats.find")
        fake.foundFiles = fileReply("shopper.md")
        edit("@shopper")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(listOf("shop", "shopper"), queries)
        assertTrue(shown.loading)
        models.complete(Unit)
        chats.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("shopper.md", shown.rows.single().label)
        field.pick(shown, shown.rows.single())
        moreChats.complete(Unit)
        testScheduler.runCurrent()
        assertNull(field.suggestions)
        assertEquals("@shopper.md ", field.value.text)
    }

    @Test
    fun aThreadCannotOfferAnotherProjectsChatForReading() = runTest {
        open()
        fake.change(fake.missions.add("shop"))
        fake.change(fake.missions.add("garden", session = "other"))
        fake.change(
            FakeMachine.session("s").sessionData {
                putJsonObject("mission") {
                    put("id", ScriptedMissions.id("shop"))
                    put("part", ScriptedMissions.id("cart"))
                }
            }
        )
        fake.change(
            FakeMachine.session("other").sessionData {
                put("title", "Garden notes")
                putJsonObject("mission") { put("id", ScriptedMissions.id("garden")) }
            }
        )
        fake.change(FakeMachine.session("log").sessionData { put("title", "Garden log") })
        testScheduler.runCurrent()
        edit("@garden")
        testScheduler.runCurrent()
        assertEquals("Garden log", shown.rows.single().label)
    }

    @Test
    fun olderServersStillFindProjectFoldersAndExactOrFilteredPullRequests() = runTest {
        open()
        edit("name@Other https://example.org/#52")
        assertNull(field.suggestions)
        edit("@oth")
        testScheduler.runCurrent()
        assertFalse("folders" in fake.params("files.find").single())
        assertTrue(fake.params("sideChats.find").isEmpty())
        assertEquals("Other", shown.rows.first().label)
        edit("#52")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(52), fake.params("forge.pullRequest").single()["number"])
        assertTrue(shown.rows.single().label.startsWith("#52 "))
        edit("#Shop")
        delay(150)
        testScheduler.runCurrent()
        val call = fake.params("forge.pullRequests").single()
        assertEquals(buildJsonObject { put("session", "s") }, call["target"])
        assertEquals(
            buildJsonObject {
                put("state", "all")
                put("sort", "updated")
                put("query", "Shop")
            },
            call["filter"],
        )
        assertTrue(shown.rows.any { it.about == "merged" })
        fake.failNext("forge.pullRequest", "not_found", "#42 is an issue.")
        edit("#42")
        delay(150)
        testScheduler.runCurrent()
        assertEquals("No pull request matches.", shown.message)
        assertNull(shown.failure)
        fake.failNext("forge.pullRequests", "forge_busy", "Service busy")
        edit("#todo")
        delay(150)
        testScheduler.runCurrent()
        assertEquals("Service busy", shown.failure)
        fake.failNext("forge.pullRequests", "no_remote", "No remote")
        edit("#")
        delay(150)
        testScheduler.runCurrent()
        assertTrue(shown.failure!!.contains("supported repository"))
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aRemoteConversationUsesItsOriginalIdOrAttachesOnlyAfterUpload() = runTest {
        open(references = true)
        val entry = FakeMachine.session("original").sessionData { put("title", "Distant") }
        val question = buildJsonObject {
            put("kind", "user")
            put("id", "question")
            put("seq", 1)
            put("rev", 1)
            put("time", 1)
            put("text", "How much? 🐋")
        }
        val thought = question.changed {
            put("id", "thought")
            put("kind", "thinking")
            put("seq", 2)
            put("rev", 2)
            put("text", "private")
            put("streaming", false)
        }
        val answer = thought.changed {
            put("id", "answer")
            put("kind", "agent")
            put("seq", 3)
            put("rev", 3)
            put("author", "Helper")
            put("model", JsonNull)
            put("text", "Five")
        }
        val task = question.changed {
            put("id", "task")
            put("seq", 4)
            put("text", "Check the price")
            putJsonObject("from") { put("session", "planner") }
        }
        val forwarded = task.changed {
            put("id", "forwarded")
            put("seq", 5)
            put("text", "Include tax")
            putJsonObject("forwarded") {}
        }
        val scheduled = question.changed {
            put("id", "scheduled")
            put("seq", 6)
            put("automatic", "schedule")
            put("text", "Check the price again")
        }
        val update = answer.changed {
            put("id", "update")
            put("seq", 7)
            put("text", "Still five")
        }
        val items = listOf(question, thought, answer, task, forwarded, scheduled, update)
        val remote =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), entry),
                mapOf("original" to items),
            )
        remote.connect()
        val other = MachineSessions(remote, "Desk", backgroundScope, MutableStateFlow(null), worker)
        owner.computers = { listOf(owner, other) }
        val server = "dfaba3f4-654d-48fd-914a-ea164596df35"
        owner.linkedServer = { server }
        testScheduler.runCurrent()
        edit("@dist")
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        assertTrue(field.value.text.contains("away-for:$server:original"))
        owner.linkedServer = { null }
        edit("Read @dist")
        delay(150)
        testScheduler.runCurrent()
        assertTrue(shown.rows.single().conversation!!.attach)
        val held = fake.hold("attachments.upload")
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertTrue(shown.loading)
        field.dismiss()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(field.draft.chips.isEmpty())
        assertEquals("Read @dist", field.value.text)
        edit("Read @distant")
        delay(150)
        testScheduler.runCurrent()
        fake.failNext("attachments.upload", "unsupported", "Cannot upload")
        field.pick(shown, shown.rows.single())
        testScheduler.runCurrent()
        assertEquals("Cannot upload", shown.failure)
        assertEquals("Read @distant", field.value.text)
        field.retry(shown)
        testScheduler.runCurrent()
        assertEquals("Read Distant ", field.value.text)
        assertEquals("Conversation.txt", field.draft.chips.single().ready!!.name)
        assertEquals(
            "Distant\n\nUser:\nHow much? 🐋\n\nHelper:\nFive" +
                "\n\nSession planner:\nCheck the price\n\nUser:\nInclude tax" +
                "\n\nAutomation:\nCheck the price again\n\nHelper:\nStill five",
            fake.uploaded.last().decodeToString(),
        )
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun appActionsComeBeforeCommandsAndTakeOnlyTheInvokingWord() = runTest {
        open()
        val names = listOf("/model", "/side", "/fork", "/compact")
        val taken = mutableListOf<String>()
        field.appActions = names.associateWith { name -> { taken += name } }
        fake.commands = commandReply("more")
        edit("/")
        testScheduler.runCurrent()
        assertEquals(names + "/more", shown.rows.map { it.label })
        for (name in names) {
            edit("Keep $name this", TextRange(5 + name.length))
            testScheduler.runCurrent()
            field.pick(shown, shown.rows.first())
            assertEquals("Keep  this", field.value.text)
            assertEquals(TextRange(5), field.value.selection)
        }
        assertEquals(names, taken)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun filesFoundBeforeStayWhileTheNextSearchRuns() = runTest {
        open()
        fake.foundFiles = fileReply("src/apple.ts", "banana.ts")
        edit("@a")
        testScheduler.runCurrent()
        fake.foundFiles = fileReply("app.ts")
        edit("@ap")
        assertEquals(listOf("apple.ts"), shown.rows.map { it.label })
        assertTrue(shown.loading)
        delay(150)
        testScheduler.runCurrent()
        assertEquals(listOf("app.ts"), shown.rows.map { it.label })
        assertFalse(shown.loading)
    }

    @Test
    fun dismissalAndReopeningIsolateLateCommandsAndErrors() = runTest {
        open()
        edit("/")
        testScheduler.runCurrent()
        assertEquals("No skills found.", shown.message)
        edit("/", TextRange(0))
        assertNull(field.suggestions)
        fake.failNext("sessions.commands", "unsupported", "Still loading")
        val late = fake.hold("sessions.commands")
        edit("/")
        testScheduler.runCurrent()
        field.dismiss()
        edit("/", TextRange(0))
        fake.commands = commandReply("run")
        edit("/")
        testScheduler.runCurrent()
        late.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("/run", shown.rows.single().label)
        assertEquals(3, fake.params("sessions.commands").size)
        val read = shown
        fake.capabilities()
        owner.agents.refresh(owner.connection!!)
        field.pick(read, read.rows.first())
        testScheduler.runCurrent()
        assertNull(field.suggestions)
        assertEquals("/", field.draft.text)
    }

    @Test
    fun onlyOneFileCallRunsAndOnlyTheNewestQueryWaits() = runTest {
        open()
        val gate = fake.hold("files.find")
        fake.failNext("files.find", "files_busy", "Old failure")
        edit("@")
        testScheduler.runCurrent()
        assertEquals(listOf(""), queries)
        assertEquals(
            buildJsonObject { put("session", "s") },
            fake.params("files.find").single()["target"],
        )
        edit("@old")
        delay(300)
        edit("@new")
        testScheduler.runCurrent()
        assertEquals(listOf(""), queries)
        assertTrue(shown.loading)
        fake.foundFiles = fileReply("folder/ok")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf("", "new"), queries)
        assertEquals("ok", shown.rows.single().label)
        assertNull(shown.message)
    }

    @Test
    fun fastRepliesAreSpacedAndOverlongQueriesDoNotSearch() = runTest {
        open()
        val max = "🐋".repeat(200)
        edit("go\u00a0@")
        testScheduler.runCurrent()
        assertEquals("No file matches.", shown.message)
        edit("@old")
        delay(149)
        edit("@$max")
        testScheduler.runCurrent()
        assertEquals(listOf(""), queries)
        delay(1)
        testScheduler.runCurrent()
        assertEquals(listOf("", max), queries)
        edit("@next")
        edit("@$max!")
        delay(200)
        assertEquals("No file matches.", shown.message)
        assertEquals(listOf("", max), queries)
        edit("@new")
        testScheduler.runCurrent()
        edit("@later")
        field.focus(false)
        delay(200)
        assertEquals(listOf("", max, "new"), queries)
        assertNull(field.suggestions)
    }

    @Test
    fun queuedSearchesStartOnTheWorkerAtLeast150MillisecondsApart() = runTest {
        open()
        worker.paused = true
        edit("@a")
        testScheduler.runCurrent()
        delay(300)
        edit("@b")
        worker.resume()
        testScheduler.runCurrent()
        assertEquals(listOf("b"), queries)
        edit("@c")
        delay(149)
        testScheduler.runCurrent()
        assertEquals(listOf("b"), queries)
        delay(1)
        testScheduler.runCurrent()
        assertEquals(listOf("b", "c"), queries)
    }

    @Test
    fun aLateFileReplyCannotReplaceANewerOpeningForTheSameQuery() = runTest {
        open()
        fake.foundFiles = fileReply("old")
        val gate = fake.hold("files.find")
        edit("@a")
        testScheduler.runCurrent()
        field.dismiss()
        edit("@a", TextRange(0))
        edit("@a")
        fake.foundFiles = fileReply("new")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(listOf("a"), queries)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf("a", "a"), queries)
        assertEquals("new", shown.rows.single().label)
        val old = shown
        edit("@a @a")
        field.pick(old, old.rows.single())
        assertEquals("@a @a", field.value.text)
        delay(150)
        testScheduler.runCurrent()
        field.pick(shown, shown.rows.single())
        assertEquals("@a @new ", field.value.text)
    }

    @Test
    fun anAgentChangeRestartOrReplacedMachineInvalidatesPicks() = runTest {
        for (symbol in listOf("/", "@", "#52")) {
            for (change in listOf("agent", "restart", "replacement", "draft")) {
                open()
                fake.commands = commandReply("run")
                fake.foundFiles = fileReply("run")
                edit(symbol)
                testScheduler.runCurrent()
                val before = shown
                when (change) {
                    "agent" -> fake.change(FakeMachine.session("s", agent = "other"))
                    "restart" -> fake.restart()
                    "replacement" -> owner.cancel()
                    "draft" -> owner.composer!!.draft = Draft("changed")
                }
                field.pick(before, before.rows.first())
                testScheduler.runCurrent()
                assertEquals(if (change == "draft") "changed" else symbol, field.draft.text)
            }
        }
    }

    @Test
    fun fileQueryEndsAtTheCaretAndPicksUseTheUnmodifiedPath() = runTest {
        open()
        fake.foundFiles = fileReply("a\u202e/b\u202e c", "plain", complete = false)
        val text = "go\n@abc!"
        field.change(TextFieldValue(text, TextRange(6), TextRange(4, 6)))
        testScheduler.runCurrent()
        assertEquals(TextRange(4, 6), field.value.composition)
        assertEquals(listOf("ab"), queries)
        assertTrue(shown.incomplete)
        assertEquals(listOf("b\u202e c", "plain"), shown.rows.map { it.label })
        assertEquals("a\u202e", shown.rows.first().about)
        field.pick(shown, shown.rows.first())
        val prefix = "go\n@\"a\u202e/b\u202e c\" "
        assertEquals(TextFieldValue(prefix + "c!", TextRange(prefix.length)), field.value)
        assertNull(field.suggestions)
        assertTrue(fake.params("files.read").isEmpty())
    }

    @Test
    fun aProjectChangeOrAClosedFormInvalidatesRepliesAndPicks() = runTest {
        open()
        val form = owner.newSession
        form.open("p")
        testScheduler.runCurrent()
        field = form.input
        field.focus(true)
        edit("/")
        assertNull(field.suggestions)
        val gate = fake.hold("files.find")
        fake.foundFiles = fileReply("one")
        edit("@")
        testScheduler.runCurrent()
        form.chooseProject("b")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(field.suggestions)
        edit("@o")
        delay(150)
        testScheduler.runCurrent()
        assertEquals(
            listOf("p", "b"),
            fake.params("files.find").map {
                it.getValue("target").jsonObject.getValue("project").jsonPrimitive.content
            },
        )
        val stale = shown
        form.close()
        field.pick(stale, stale.rows.first())
        assertEquals("@o", field.value.text)
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun selectionFocusOfflineAndDifferentSessionsInvalidateBothKindsOfResult() = runTest {
        for ((symbol, method) in listOf("/" to "sessions.commands", "@" to "files.find")) {
            open()
            fake.commands = commandReply("go")
            fake.foundFiles = fileReply("go")
            field.change(TextFieldValue(symbol, TextRange(1), TextRange(0, 1)))
            testScheduler.runCurrent()
            assertEquals(TextRange(0, 1), field.value.composition)
            val old = shown
            edit(symbol, TextRange(1, 0))
            assertNull(field.suggestions)
            field.pick(old, old.rows.single())
            assertEquals(symbol, field.value.text)
            edit(symbol)
            field.focus(false)
            assertNull(field.suggestions)
            field.focus(true)
            fake.drop()
            edit(symbol + "g")
            testScheduler.runCurrent()
            assertNull(field.suggestions)
            assertEquals(1, fake.params(method).size)
            fake.connect()
            testScheduler.runCurrent()
            assertNull(field.suggestions)
            val late = fake.hold(method)
            edit(symbol)
            delay(150)
            testScheduler.runCurrent()
            assertEquals(2, fake.params(method).size)
            owner.selected.value = "other"
            late.complete(Unit)
            testScheduler.runCurrent()
            assertNull(field.suggestions)
            assertEquals(symbol, field.draft.text)
            assertTrue(owner.composer!!.draft.empty)
        }
    }

    @Test
    fun bothInsertionsRespectTheWholeDraftLimitAndKeepTheOriginalOnFailure() = runTest {
        for (symbol in listOf("/", "@")) {
            open()
            fake.commands = commandReply("🐋")
            fake.foundFiles = fileReply("🐋")
            for (count in listOf(99996, 99997)) {
                val rest = " " + "🐋".repeat(count)
                edit(symbol + rest, TextRange(1))
                delay(150)
                testScheduler.runCurrent()
                field.pick(shown, shown.rows.single())
                if (count == 99996) {
                    assertEquals(symbol + "🐋 " + rest, field.value.text)
                    assertNull(field.draft.attempted)
                } else {
                    assertEquals(TextFieldValue(symbol + rest, TextRange(1)), field.value)
                    assertEquals(100001, field.draft.attempted)
                }
                assertNull(field.suggestions)
            }
        }
    }
}
