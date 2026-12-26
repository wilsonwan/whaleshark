package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class ForgeFormFileTest {
    @get:Rule val phone = TemporaryFolder()

    private val file
        get() = phone.root.resolve("forge-forms.json")

    private suspend fun TestScope.startApp(use: suspend (Drafts, ForgeStore) -> Unit) {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        val drafts = Drafts()
        ForgeFormFile { phone.root }.load(drafts.forge)
        val sessions =
            MachineSessions(
                fake,
                "Office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                machineId = "office",
                drafts = drafts,
            )
        fake.connect()
        runCurrent()
        val store =
            ForgeStore(
                fake,
                sessions.actions,
                backgroundScope,
                "p",
                ForgeTab.PULLS,
                "42",
                drafts.forge,
            )
        runCurrent()
        store.foreground { true }
        store.begin(ForgeOperation.COMMENT, store.state.value)
        use(drafts, store)
        sessions.cancel()
    }

    private fun saveUntil(work: ForgeWork, done: () -> Boolean) = runBlocking {
        val saving = launch { ForgeFormFile { phone.root }.keep(work) }
        withTimeout(5000) { while (!done()) delay(5) }
        saving.cancelAndJoin()
    }

    @Test
    fun retriesAfterStorageRecoversWithoutAnotherEdit() = runTest {
        startApp { drafts, store ->
            val form = store.state.value.form!!
            store.update(form, form.copy(body = "Unsent"))
            assertTrue(file.mkdir())
            runBlocking {
                val files = ForgeFormFile { phone.root }
                val saving = launch { files.keep(drafts.forge) }
                withTimeout(5000) { while (!files.background.failed) delay(5) }
                assertTrue(file.delete())
                withTimeout(5000) { while (files.background.failed) delay(5) }
                saving.cancelAndJoin()
            }
        }
        startApp { _, store -> assertEquals("Unsent", store.state.value.form!!.body) }
    }

    @Test
    fun whatWasWrittenIsThereAfterTheAppWasEnded() = runTest {
        startApp { drafts, store ->
            val form = store.state.value.form!!
            store.update(form, form.copy(body = "Half a thought"))
            saveUntil(drafts.forge) { file.exists() }
        }
        startApp { drafts, store ->
            assertEquals("Half a thought", store.state.value.form!!.body)
            store.cancelForm(discard = true)
            saveUntil(drafts.forge) { !file.exists() }
        }
        startApp { _, store -> assertEquals("", store.state.value.form!!.body) }
    }

    @Test
    fun formsGoWithTheirRemovedConnection() = runTest {
        startApp { drafts, store ->
            val form = store.state.value.form!!
            store.update(form, form.copy(body = "Half a thought"))
            saveUntil(drafts.forge) { file.exists() }
        }
        val drafts = Drafts()
        ForgeFormFile { phone.root }.load(drafts.forge)
        drafts.removeMachine("office")
        saveUntil(drafts.forge) { !file.exists() }
    }

    @Test
    fun aDamagedFileIsNoForms() = runTest {
        file.writeText("[{")
        startApp { _, store -> assertEquals("", store.state.value.form!!.body) }
    }
}
