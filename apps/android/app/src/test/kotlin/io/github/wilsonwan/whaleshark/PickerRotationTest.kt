package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Parcel
import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class PickerRotationTest : ConversationFixture() {
    @Test
    fun pendingPickerSurvivesRotationOnceAndKeepsSourceOutOfSavedState() = runTest {
        val app = compose.activity.application as ScriptedApp
        val provider = PickProvider()
        provider.install(app)
        shadowOf(app.contentResolver).registerInputStream(provider.uri, "pdf".byteInputStream())
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        fake.capabilities("files")
        val held = fake.hold("attachments.upload")
        val scope = backgroundScope
        val worker = StandardTestDispatcher(testScheduler)
        app.sessions = { _, project ->
            MachineSessions(fake, "office", scope, project, worker).also { sessions = it }
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        fun tap(tag: String) {
            await(hasTestTag(tag))
            compose.onNodeWithTag(tag).performClick()
        }
        tap("open-m")
        tap("session-s")
        settle()
        tap("attach")
        tap("attach-file")
        val request = shadowOf(compose.activity).nextStartedActivityForResult
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, request.intent.action)
        compose.activityRule.scenario.recreate()
        settle()
        await(hasTestTag("attach") and isNotEnabled())
        assertNull(shadowOf(compose.activity).nextStartedActivityForResult)
        compose.runOnIdle {
            compose.activity.activityResultRegistry.dispatchResult(
                request.requestCode,
                Activity.RESULT_OK,
                Intent().setData(provider.uri),
            )
        }
        await(hasText("Waiting for uploads"))
        settle()
        assertEquals(listOf(provider.uri), provider.queries)
        assertEquals(1, fake.params("attachments.upload").size)
        val chip = sessions.composer!!.input.draft.chips.single()
        val saved = Bundle()
        compose.runOnIdle {
            InstrumentationRegistry.getInstrumentation()
                .callActivityOnSaveInstanceState(compose.activity, saved)
        }
        val address = provider.uri.toString()
        assertFalse(saved.containsText(address))
        assertFalse(saved.containsText("report.pdf"))
        saved.putParcelable("example", provider.uri)
        saved.putString("name", "report.pdf")
        assertTrue(saved.containsText(address))
        assertTrue(saved.containsText("report.pdf"))
        held.complete(Unit)
        settle()
        assertEquals("report.pdf", chip.ready?.name)
    }

    private fun Bundle.containsText(text: String): Boolean {
        val parcel = Parcel.obtain()
        try {
            parcel.writeBundle(this)
            val bytes = parcel.marshall()
            return bytes.decodeToString().contains(text) ||
                bytes.toString(Charsets.UTF_16LE).contains(text)
        } finally {
            parcel.recycle()
        }
    }

    @Test
    fun staleDocumentResultIsConsumedWithoutSavingItsUri() = runTest {
        val fake = open(0) { capabilities("files") }
        val provider = PickProvider()
        provider.install(compose.activity.application)
        for (tag in listOf("attach", "attach-file")) {
            await(hasTestTag(tag))
            compose.onNodeWithTag(tag).performClick()
        }
        val request = shadowOf(compose.activity).nextStartedActivityForResult
        sessions.composer!!.input.edit("new draft")
        settle()
        val saved = Bundle()
        compose.runOnIdle {
            val registry = compose.activity.activityResultRegistry
            registry.dispatchResult(
                request.requestCode,
                Activity.RESULT_OK,
                Intent().setData(provider.uri),
            )
            registry.onSaveInstanceState(saved)
        }
        settle()
        assertTrue(provider.queries.isEmpty())
        assertTrue(fake.params("attachments.upload").isEmpty())
        assertFalse(saved.containsText(provider.uri.toString()))
    }
}
