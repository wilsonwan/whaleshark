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
    ) {
        val work = ForgeWork()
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
            work.load(kept)
            if (connect) time.launchNow { fake.connect() }
            work.follow(fake, "office")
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

        fun restartServer() {
            time.launchNow { fake.restart() }
            work.follow(fake, "office")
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
