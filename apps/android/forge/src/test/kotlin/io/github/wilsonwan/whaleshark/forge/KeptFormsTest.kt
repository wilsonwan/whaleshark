package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class KeptFormsTest {
    private class Phone(
        val time: TestScope,
        val fake: FakeMachine = FakeMachine(time.backgroundScope, listOf(FakeMachine.project())),
        kept: List<JsonObject> = emptyList(),
        connect: Boolean = true,
        val work: ForgeWork = ForgeWork(),
        private val name: String = "office",
    ) {
        val store
            get() = stores.last()

        private val actions =
            SessionActions(
                fake,
                { "test" },
                time.backgroundScope,
                StandardTestDispatcher(time.testScheduler),
            )
        private val stores = mutableListOf<ForgeStore>()

        init {
            if (kept.isNotEmpty()) work.load(kept)
            if (connect) time.launchNow { fake.connect() }
            work.follow(fake, name)
        }

        fun open(tab: ForgeTab, item: String?) {
            stores += ForgeStore(fake, actions, time.backgroundScope, "p", tab, item, work)
            time.runCurrent()
            store.foreground { true }
        }

        fun form(action: ForgeOperation): ForgeForm {
            store.begin(action, store.state.value)
            return checkNotNull(store.state.value.form)
        }

        fun write(action: ForgeOperation, change: ForgeForm.() -> ForgeForm): ForgeForm {
            val form = form(action)
            store.update(form, form.change())
            return checkNotNull(store.state.value.form)
        }

        fun review(body: String): ForgeForm {
            val head = store.state.value.selection.pull!!.summary.headCommit
            val key = FormKey(store.place()!!, ForgeOperation.REVIEW)
            val line = ReviewLine(Anchor("lib/a", "new", 1), body)
            return checkNotNull(
                work.save(ForgeForm(key, commit = head, lines = listOf(PendingLine(head, line))))
            )
        }

        val reviews
            get() = work.drafts.value.values.flatMap { it.lines }.map { it.line.body }

        fun restartServer() {
            time.launchNow { fake.restart() }
            work.follow(fake, name)
        }

        fun end() =
            Json.parseToJsonElement(JsonArray(work.kept()).toString()).jsonArray.map {
                it.jsonObject
            }
    }

    @Test
    fun aCommentComesBackWhenTheAppStartsAgain() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        before.write(ForgeOperation.COMMENT) { copy(body = "Half a thought") }
        val after = Phone(this, kept = before.end())
        after.open(ForgeTab.PULLS, "42")
        assertEquals("Half a thought", after.form(ForgeOperation.COMMENT).body)
    }

    @Test
    fun aCommentStaysWhenTheServerStartsAgain() = runTest {
        val phone = Phone(this)
        phone.open(ForgeTab.ISSUES, "41")
        phone.write(ForgeOperation.COMMENT) { copy(body = "Half a thought") }
        phone.restartServer()
        phone.open(ForgeTab.ISSUES, "41")
        assertEquals("Half a thought", phone.form(ForgeOperation.COMMENT).body)
    }

    @Test
    fun restoredAssigneesNeedTheirOriginalSelection() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.ISSUES, "41")
        before.write(ForgeOperation.ASSIGNEES) { copy(assignees = listOf("sam")) }
        val row = before.end().single()
        for (legacy in listOf(false, true)) {
            val kept = if (legacy) JsonObject(row - "originalField") else row
            val after = Phone(this, kept = listOf(kept))
            after.open(ForgeTab.ISSUES, "41")
            val draft = after.form(ForgeOperation.ASSIGNEES)
            val issue = after.store.state.value.detail!!
            assertEquals(listOf("sam"), draft.assignees)
            assertEquals(legacy, draft.problem(issue) != null)
            assertNotNull(draft.problem(issue.copy(assignees = emptyList())))
        }
    }

    @Test
    fun everythingInAFormIsKept() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        val place = before.store.place()!!
        val anchor = Anchor("lib/a b.kt", "new", 9, 7)
        val form =
            before.work.save(
                ForgeForm(
                    FormKey(place, ForgeOperation.REVIEW, "thread"),
                    Original(5, "Old title", null, true),
                    "Title",
                    "Body",
                    "duplicate",
                    "7",
                    listOf("bug", "größer"),
                    listOf("ada"),
                    "3",
                    complete = false,
                    replacementChosen = true,
                    conflict = true,
                    commit = "c".repeat(40),
                    anchor = anchor,
                    method = "squash",
                    event = "approve",
                    lines = listOf(PendingLine("c".repeat(40), ReviewLine(anchor, "Line"))),
                    sent = true,
                    protectedWrites = setOf(listOf(1, -2, 127)),
                )
            )!!
        val after = Phone(this, before.fake, before.end(), connect = false)
        val back = after.work.drafts.value.getValue(form.key)
        assertEquals(form, back.copy(revision = form.revision, draftId = form.draftId))
    }

    @Test
    fun aFormThatWasOnlyOpenedIsNotKept() = runTest {
        val phone = Phone(this)
        phone.open(ForgeTab.PULLS, "42")
        phone.form(ForgeOperation.EDIT)
        assertTrue(phone.end().isEmpty())
    }

    @Test
    fun aKeyInAFormIsMasked() = runTest {
        val key = "ghp_" + "a1B2c3D4e5F6".repeat(3)
        val phone = Phone(this)
        phone.open(ForgeTab.PULLS, "42")
        phone.write(ForgeOperation.COMMENT) { copy(body = "Use $key here") }
        val kept = phone.end().single()
        assertFalse(key in kept.toString())
        assertEquals(hideKeys("Use $key here"), kept.getValue("body").jsonPrimitive.content)
    }

    @Test
    fun aFormBeingSentComesBackAsPerhapsSent() = runTest {
        for ((tab, item) in listOf(ForgeTab.ISSUES to "41", ForgeTab.PULLS to "42")) {
            val before = Phone(this)
            before.open(tab, item)
            val form = before.write(ForgeOperation.COMMENT) { copy(body = "Only once") }
            before.fake.hold("forge.addComment")
            before.store.submit(form)
            runCurrent()
            val after = Phone(this, kept = before.end())
            after.open(tab, item)
            val back = after.form(ForgeOperation.COMMENT)
            assertEquals("Only once", back.body)
            after.store.submit(back)
            runCurrent()
            assertTrue(after.fake.calls.none { it.method == "forge.addComment" })
            assertTrue(
                back.problem(after.store.state.value)!!.startsWith("This change may have happened.")
            )
        }
    }

    @Test
    fun aCommentThatIsSentLeavesTheReviewBesideItOpen() = runTest {
        val phone = Phone(this)
        phone.open(ForgeTab.PULLS, "42")
        phone.review("Line")
        val form = phone.write(ForgeOperation.COMMENT) { copy(body = "Beside") }
        phone.fake.hold("forge.addComment")
        phone.store.submit(form)
        runCurrent()
        val sent =
            Phone(this, kept = phone.end()).work.drafts.value.values.associate {
                it.action to it.sent
            }
        assertEquals(
            mapOf(ForgeOperation.REVIEW to false, ForgeOperation.COMMENT to true),
            sent,
        )
    }

    @Test
    fun issueSearchChangesAndRejectedEditsKeepTheWarningAfterRestart() = runTest {
        for (change in listOf("clear", "search", "find-LABELS", "title")) {
            val before = Phone(this)
            before.open(ForgeTab.ISSUES, null)
            val draft =
                before.write(ForgeOperation.CREATE) {
                    copy(title = "Once", searches = mapOf(ForgeOperation.LABELS.name to "bug"))
                }
            before.fake.hold("forge.createIssue")
            before.store.submit(draft)
            runCurrent()
            val edited =
                if (change == "clear") draft.copy(replacementChosen = true, searches = emptyMap())
                else draft.copy(refusals = mapOf(change to "The edit exceeds the limit."))
            before.store.update(draft, edited)
            val after = Phone(this, kept = before.end())
            after.open(ForgeTab.ISSUES, null)
            assertTrue(change, after.form(ForgeOperation.CREATE).sent)
        }
    }

    @Test
    fun aCommentOnAnIssueWithoutAnAnswerIsNotSentAgainAfterARestart() = runTest {
        val phone = Phone(this)
        phone.open(ForgeTab.ISSUES, "41")
        val form = phone.write(ForgeOperation.COMMENT) { copy(body = "Only once") }
        phone.fake.hold("forge.addComment")
        phone.store.submit(form)
        runCurrent()
        phone.fake.drop()
        runCurrent()
        assertTrue(phone.work.pending.value.isEmpty())
        assertTrue(phone.work.drafts.value.values.single().sent)
        phone.restartServer()
        assertTrue(phone.work.drafts.value.values.single().sent)
    }

    @Test
    fun aSecondReviewWaitsUntilTheFirstIsGone() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        before.review("Office")
        val home = Phone(this, kept = before.end(), name = "home")
        home.open(ForgeTab.PULLS, "42")
        val first = home.review("Home")
        Phone(this, work = home.work)
        assertEquals(listOf("Home"), home.reviews)
        assertEquals(2, home.end().size)
        home.work.discard(first)
        assertEquals(listOf("Office"), home.reviews)
        assertEquals(1, home.end().size)
    }

    @Test
    fun aReviewOfAnotherSignInDoesNotBlockANewOne() = runTest {
        val phone = Phone(this)
        phone.open(ForgeTab.PULLS, "42")
        val place = phone.store.place()!!
        val other = place.copy(destination = place.destination.copy(login = "someone"))
        val review = phone.review("Earlier")
        phone.work.discard(review)
        phone.work.save(review.copy(key = review.key.copy(place = other)))
        phone.store.section(PullTab.Files)
        runCurrent()
        phone.store.openFile("lib/a")
        runCurrent()
        val hunk = phone.store.state.value.selection.diff!!.diff.hunks!!.first()
        phone.store.choose(phone.store.state.value, "new", hunk.newStart)
        phone.store.pend(phone.write(ForgeOperation.LINE) { copy(body = "New") })
        assertEquals(listOf("New"), phone.reviews)
        assertEquals(2, phone.end().size)
        phone.work.discard(phone.work.pendingReview!!)
        assertNull(phone.work.pendingReview)
        phone.work.matchReviews(other)
        assertEquals(listOf("Earlier"), phone.reviews)
    }

    @Test
    fun anEmptyFormDoesNotHideAReviewThatWaits() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        before.review("Office")
        val home = Phone(this, name = "home")
        home.open(ForgeTab.PULLS, "42")
        val first = home.review("Home")
        val office = Phone(this, work = home.work)
        office.open(ForgeTab.PULLS, "42")
        home.work.load(before.end())
        office.form(ForgeOperation.REVIEW)
        office.store.cancelForm()
        home.work.discard(first)
        assertEquals(listOf("Office"), home.reviews)
    }

    @Test
    fun aKeyStaysThroughARestartOfTheServerAndIsMissedAfterOneOfTheApp() = runTest {
        val key = "ghp_" + "a1B2c3D4e5F6".repeat(3)
        val phone = Phone(this)
        phone.open(ForgeTab.PULLS, "42")
        phone.write(ForgeOperation.COMMENT) { copy(body = "Use $key here") }
        phone.restartServer()
        assertEquals("Use $key here", phone.work.drafts.value.values.single().body)
        val once = Phone(this, kept = phone.end())
        val twice = Phone(this, kept = once.end())
        twice.open(ForgeTab.PULLS, "42")
        val back = twice.form(ForgeOperation.COMMENT)
        assertEquals(HIDDEN_IN_FORM, back.problem(twice.store.state.value))
    }

    @Test
    fun aFormWaitsForItsConnectionAndGoesWithIt() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        before.write(ForgeOperation.COMMENT) { copy(body = "Wait") }
        val kept = before.end()
        val after = Phone(this, kept = kept, connect = false)
        assertTrue(after.work.drafts.value.isEmpty())
        assertEquals(kept, after.end())
        launchNow { after.fake.connect() }
        after.work.follow(after.fake, "office")
        assertEquals("Wait", after.work.drafts.value.values.single().body)
        after.work.retire(after.fake, removed = true)
        assertTrue(after.work.drafts.value.isEmpty())
        assertEquals(kept, after.end())
        after.work.removeMachine("office")
        assertTrue(after.end().isEmpty())
    }

    @Test
    fun aRowOfAnotherShapeIsLeftOut() = runTest {
        val before = Phone(this)
        before.open(ForgeTab.PULLS, "42")
        before.write(ForgeOperation.COMMENT) { copy(body = "Good") }
        val good = before.end().single()
        val rows =
            listOf(
                JsonObject(emptyMap()),
                JsonObject(good + ("action" to JsonPrimitive("SING"))),
                JsonObject(good - "body"),
                good,
            )
        assertEquals("Good", Phone(this, kept = rows).work.drafts.value.values.single().body)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
private fun TestScope.launchNow(block: suspend () -> Unit) {
    backgroundScope.launch { block() }
    runCurrent()
}
