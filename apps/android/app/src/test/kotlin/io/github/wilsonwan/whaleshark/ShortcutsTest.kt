package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.content.pm.ShortcutManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class RecentSessionsTest {
    @Test
    fun newestUnarchivedSessionsAcrossConnectionsComeFirst() {
        val office =
            snapshot(
                "p" to EntityData.Project("notes", "/notes", null),
                "a" to session(SessionState.IDLE, at = 30, title = "Old").copy(project = "p"),
                "b" to
                    session(SessionState.IDLE, at = 90, title = "Archived")
                        .copy(project = "p", archivedAt = 91),
                "c" to
                    session(SessionState.WORKING, at = 70, title = "Working").copy(project = "p"),
            )
        val laptop = snapshot("d" to session(SessionState.IDLE, at = 50, title = ""))
        val recent = recentSessions(listOf("office" to office, "laptop" to laptop), 2)
        assertEquals(
            listOf(
                RecentSession("office", "c", "Working", "notes", "p"),
                RecentSession("laptop", "d", "New session", "Unknown folder"),
            ),
            recent,
        )
    }

    @Test
    fun aShortcutKeepsTheFolderChoiceEvenWhileItsSessionTitleIsHidden() {
        val folder = EntityData.Project("Atlas", "/atlas", null)
        val mark = FolderMark.Symbol("rocket", 5)
        fun shortcut(data: EntityData.Project): RecentSession {
            val directory =
                snapshot(
                    "p" to data,
                    "a" to session(SessionState.IDLE, at = 10, title = "Build").copy(project = "p"),
                )
            return recentSessions(listOf("office" to directory), 1).single()
        }
        val saved = shortcut(folder.copy(icon = LETTER_ICON, folderMark = mark))
        assertEquals(mark, saved.choice.mark)
        assertEquals(mark, saved.masked().choice.mark)
        assertEquals("Atlas", saved.masked().title)
        assertEquals("logo.png", shortcut(folder.copy(icon = "logo.png")).choice.path)
        assertTrue(shortcut(folder).choice.automatic)
    }

    @Test
    fun nothingIsShownWithoutSessions() {
        assertEquals(emptyList<RecentSession>(), recentSessions(emptyList(), 3))
        assertEquals(emptyList<RecentSession>(), recentSessions(listOf("m" to snapshot()), 0))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class ShortcutsTest {
    @Test
    fun resettingOneFolderIconKeepsTheOtherComputersShortcutAndMark() {
        val app = RuntimeEnvironment.getApplication() as ScriptedApp
        val shortcuts = Shortcuts(app)
        val manager = app.getSystemService(ShortcutManager::class.java)
        fun directory(name: String, mark: FolderMark?) =
            snapshot(
                "project" to
                    EntityData.Project(
                        name,
                        "/$name",
                        null,
                        icon = mark?.let { LETTER_ICON },
                        folderMark = mark,
                    ),
                "work" to session(SessionState.IDLE, title = "Build"),
            )
        val leaf = FolderMark.Emoji("🌿")
        val office = "office" to directory("Ash", leaf)
        fun publish(mark: FolderMark?): Map<String, FolderIconChoice> {
            val laptop = "laptop" to directory("Atlas", mark)
            val recent = recentSessions(listOf(office, laptop), 2).map { it.masked() }
            shortcuts.publish(recent)
            val shown = manager.dynamicShortcuts.filter { it.id.startsWith("session:") }
            assertEquals(
                mapOf(
                    "Ash" to NoticeDestination("office", "work"),
                    "Atlas" to NoticeDestination("laptop", "work"),
                ),
                shown.associate { it.shortLabel.toString() to it.intent?.opening()?.target },
            )
            return recent.associate { it.machine to it.choice }
        }
        val initials = FolderMark.Initials("AT", 5)
        val chosen = publish(initials)
        assertEquals(initials, chosen.getValue("laptop").mark)
        assertEquals(leaf, chosen.getValue("office").mark)
        val reset = publish(null)
        assertTrue(reset.getValue("laptop").automatic)
        assertEquals(chosen.getValue("office"), reset.getValue("office"))
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class TapActivityTest {
    private val app = RuntimeEnvironment.getApplication() as ScriptedApp

    private fun tap(intent: Intent): Intent {
        val controller = Robolectric.buildActivity(TapActivity::class.java, intent).create()
        assertTrue(controller.get().isFinishing)
        return shadowOf(app).nextStartedActivity
    }

    @Test
    fun aTapIsHandedToTheScreenThatIsUp() {
        val started =
            tap(
                Intent(Intent.ACTION_VIEW)
                    .setClassName(app, TAP)
                    .putExtra("machine", "m")
                    .putExtra("session", "s")
            )
        assertEquals(MainActivity::class.java.name, started.component?.className)
        assertTrue(started.flags and Intent.FLAG_ACTIVITY_SINGLE_TOP != 0)
        assertTrue(started.flags and Intent.FLAG_ACTIVITY_CLEAR_TOP != 0)
        assertNull(started.extras?.getString("session"))
        assertEquals(NoticeDestination("m", "s"), app.watch.opening.value?.target)
    }

    @Test
    fun onlyTheAppsOwnTapsOpenASession() {
        app.watch.opening.value = null
        tap(Intent(app, TapActivity::class.java).putExtra("machine", "m").putExtra("session", "s"))
        assertNull(app.watch.opening.value)
    }
}

class ShortcutsShellTest : ShellFixture() {
    private val manager
        get() = app.getSystemService(ShortcutManager::class.java)

    @Test
    fun theLauncherOffersNewSessionAndTheNewestSessions() = runTest {
        openList(5)
        compose.waitUntil(10000) { manager.dynamicShortcuts.size > 1 }
        val shortcuts = manager.dynamicShortcuts.sortedBy { it.rank }
        assertEquals("new-session", shortcuts.first().id)
        assertEquals(NEW_SESSION, shortcuts.first().intent?.action)
        assertTrue(shortcuts.size <= 4)
        val open = checkNotNull(shortcuts[1].intent).opening()
        assertEquals("m", open?.target?.machine)
        assertTrue(open?.target?.id.orEmpty().startsWith("s"))
    }

    @Test
    fun newSessionOpensAnEmptyBoxAndSendsNothing() = runTest {
        val fake = openList()
        compose.runOnIdle {
            org.robolectric.Robolectric.buildActivity(
                    TapActivity::class.java,
                    Intent(NEW_SESSION).setClass(app, TapActivity::class.java),
                )
                .create()
        }
        testScheduler.runCurrent()
        awaitTag("start-composer")
        tag("message")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString(""))
            )
        assertNull(app.sharing.waiting)
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    private fun speak() {
        compose.runOnIdle {
            Robolectric.buildActivity(
                    TapActivity::class.java,
                    Intent(SPEAK_SESSION).setClass(app, TapActivity::class.java),
                )
                .create()
        }
    }

    @Test
    fun aWidgetTapCannotRequestSpeechWhileDictationIsOff() = runTest {
        val fake = openList()
        compose.runOnIdle { app.phone.dictationEnabled(false) }
        speak()
        flush()
        assertNull(app.sharing.waiting)
        tag("start-composer").assertDoesNotExist()
        assertTrue(fake.calls.none { it.method.startsWith("dictation.") })
    }

    @Test
    fun aSessionByVoiceListensAtOnceAndOnlyOnce() = runTest {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = openList()
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        flush()
        val microphone = TestMicrophone()
        val sessions = checkNotNull(shell.machines.value?.single()?.sessions)
        sessions.microphone = microphone
        speak()
        loaded("dictation-status")
        flush()
        assertEquals(1, microphone.starts)
        tap("cancel-dictation")
        flush()
        assertEquals(1, microphone.starts)
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
    }

    @Test
    fun aSessionByVoiceDoesNotListenOnceThePersonTypes() = runTest {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = openList()
        flush()
        val microphone = TestMicrophone()
        checkNotNull(shell.machines.value?.single()?.sessions).microphone = microphone
        speak()
        loaded("start-composer")
        tag("message").performTextInput("typed")
        fake.drop()
        fake.features = listOf("dictation")
        fake.connect()
        flush()
        loaded("dictate")
        flush()
        assertEquals(0, microphone.starts)
    }

    @Test
    fun newSessionWithoutAConnectionShowsNoSharedLine() {
        compose.runOnIdle { app.sharing.startNew() }
        compose.waitForIdle()
        tag("discard-shared").assertDoesNotExist()
    }
}
