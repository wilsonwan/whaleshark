package io.github.wilsonwan.whaleshark

import android.content.Intent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.onNodeWithText
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MAX_BUILD_PART_BYTES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val PIXEL = "emulator-5554"

/** A phone that stores what it is told and installs nothing. */
internal class NotingPhone : AppInstalls {
    val committed = CopyOnWriteArrayList<Int>()
    val abandoned = CopyOnWriteArrayList<Int>()
    val stored = ByteArrayOutputStream()
    @Volatile var full = false
    @Volatile var closeFailure: IOException? = null
    @Volatile var installed: Long? = null
    private var sessions = 0

    override var itself = "com.example.whaleshark"

    override fun clean() = Unit

    override fun begin(build: ItemContent.Build) = ++sessions

    override fun write(session: Int, size: Long): OutputStream {
        stored.reset()
        return object : OutputStream() {
            override fun close() {
                closeFailure?.let { throw it }
            }

            override fun write(byte: Int) = stored.write(byte)

            override fun write(bytes: ByteArray, from: Int, count: Int) {
                if (full) throw IOException("The disk is broken")
                stored.write(bytes, from, count)
            }
        }
    }

    override fun commit(session: Int) {
        committed += session
    }

    override fun abandon(session: Int) {
        abandoned += session
    }

    override fun installedAt(app: String) = installed

    override fun opener(app: String) = Intent("open").setPackage(app)
}

@OptIn(ExperimentalCoroutinesApi::class)
class BuildCardTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private lateinit var installs: BuildInstalls
    private val phone = NotingPhone()
    private val file = ByteArray(1_500_000) { it.toByte() }

    private fun item(state: String = "ready") = buildJsonObject {
        put("id", "build-item")
        put("kind", "build")
        put("seq", 1)
        put("rev", 1)
        put("time", 1)
        put("build", "b1")
        put("name", "Pantry")
        put("about", "Quick add")
        put("platform", "android")
        put("app", "com.example.pantry")
        put("size", file.size)
        put("state", state)
    }

    private suspend fun TestScope.enter(
        state: String = "ready",
        builds: Boolean = true,
        desktop: Boolean = false,
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to listOf(item(state))),
            )
        fake.devices.offer()
        if (desktop) fake.features = fake.features + "agent-desktops"
        fake.devices.add(PIXEL, "Pixel 9", "off")
        if (builds) fake.builds.offer(mapOf("b1" to file))
        fake.connect()
        supply(fake)
        val make = app.sessions
        val known = app.getSharedPreferences("test-builds", 0)
        installs = BuildInstalls(backgroundScope, phone, testScheduler.timeSource) { known }
        app.sessions = { connection, project ->
            checkNotNull(make)(connection, project).also { it.installs = installs }
        }
        openSavedMachine()
        awaitTag("sessions")
        tap("session-s1")
        until { count("build-b1") == 1 }
    }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun TestScope.until(holds: () -> Boolean) {
        compose.waitUntil(10_000) {
            settle()
            holds()
        }
    }

    private suspend fun TestScope.opened(
        state: String,
        problem: String? = null,
        device: String = PIXEL,
        seq: Int? = null,
    ) {
        fake.devices.has(
            device,
            "ready",
            buildJsonObject {
                put("id", "b1")
                put("state", state)
                if (problem != null) put("problem", problem)
                if (seq != null) put("seq", seq)
            },
        )
        settle()
    }

    private fun words() =
        tag("build-line").fetchSemanticsNode().config[SemanticsProperties.Text].joinToString()

    private fun count(name: String) =
        compose.onAllNodes(hasTestTag(name)).fetchSemanticsNodes().size

    private fun canInstall() =
        compose
            .onAllNodes(hasTestTag("install-build") and isEnabled())
            .fetchSemanticsNodes()
            .isNotEmpty()

    private fun line(text: String) = tag("build-line").assertTextEquals(text)

    @Test
    fun aDesktopDoesNotTakeAnAndroidBuild() = runTest {
        enter(desktop = true)
        fake.devices.add("desktop/one", "Editor", kind = "desktop")
        fake.devices.removed(PIXEL)
        settle()
        tag("open-build").assertDoesNotExist()
    }

    @Test
    fun aBuildOpensOnADeviceAndTheCardSaysHowItGoes() = runTest {
        enter()
        line("Quick add")
        assertControls()
        tap("open-build")
        settle()
        assertEquals(listOf("b1" to null), fake.builds.opened)
        opened("starting")
        line("Opening on Pixel 9")
        tag("open-build").assertIsNotEnabled().assertTextContains("Starting")
        opened("installing")
        line("Installing on Pixel 9")
        opened("open")
        line("Open on Pixel 9")
        tap("show-build")
        settle()
        tag("device").assertIsDisplayed()
        compose.onNodeWithText("Pixel 9").assertIsDisplayed()
    }

    @Test
    fun aLaterInstallationFromAnotherClientShowsItsFailure() = runTest {
        enter()
        tap("open-build")
        settle()
        opened("open")
        line("Open on Pixel 9")
        val tablet = "emulator-5556"
        fake.devices.add(tablet, "Tablet")
        opened("installing", device = tablet)
        line("Installing on Tablet")
        opened("failed", "No space.", tablet)
        line("No space.")
        assertEquals(0, count("show-build"))
    }

    @Test
    fun aNewerFailureIsShownEvenWhenProgressWasMissed() = runTest {
        enter()
        tap("open-build")
        settle()
        opened("open", seq = 1)
        line("Open on Pixel 9")
        val tablet = "emulator-5556"
        fake.devices.add(tablet, "Tablet")
        opened("failed", "No space.", tablet, seq = 2)
        line("No space.")
        opened("open", seq = 3)
        line("Open on Pixel 9")
    }

    @Test
    fun aRemoteInstallationClearsAnEarlierRefusal() = runTest {
        enter()
        fake.failNext("devices.openBuild", "failed", "Not enough memory.")
        tap("open-build")
        settle()
        line("Not enough memory.")
        fake.devices.add("phone-1", "Fairphone", kind = "phone")
        opened("installing", device = "phone-1")
        line("Installing on Fairphone")
        opened("open", device = "phone-1")
        line("Open on Fairphone")
    }

    @Test
    fun aDisconnectedComputerCannotShowAnOpenBuild() = runTest {
        enter()
        opened("open")
        tag("show-build").assertIsDisplayed()
        fake.drop()
        settle()
        assertEquals(0, count("show-build"))
        line("Quick add")
    }

    @Test
    fun aQueuedBuildOpensDespiteAnEarlierFailure() = runTest {
        enter()
        opened("failed", "Earlier error.", seq = 1)
        val off = "avd:Tablet"
        fake.devices.add(off, "Tablet", "off")
        fake.answers("devices.openBuild") { buildJsonObject { put("device", off) } }
        tap("open-build")
        settle()
        fake.devices.has(
            off,
            "off",
            buildJsonObject {
                put("id", "b1")
                put("state", "starting")
            },
        )
        settle()
        tag("open-build").assertIsNotEnabled().assertTextContains("Starting")
        val running = "emulator-5556"
        fake.devices.moved(off, running, "ready")
        opened("open", device = running, seq = 2)
        line("Open on Tablet")
        tag("show-build").assertIsDisplayed()
    }

    @Test
    fun whatWentWrongIsSaidAndCanBeTriedAgain() = runTest {
        enter()
        fake.failNext("devices.openBuild", "failed", "There is no room on this computer.")
        tap("open-build")
        settle()
        line("There is no room on this computer.")
        tap("open-build")
        settle()
        opened("failed", "The device has too little space left.")
        line("The device has too little space left.")
        tag("open-build").assertTextContains("Open here")
    }

    @Test
    fun aRealPhoneIsNamedWhenThereIsNoEmulator() = runTest {
        enter()
        fake.devices.add("phone-1", "Fairphone", kind = "phone")
        fake.devices.removed(PIXEL)
        settle()
        tap("open-build")
        settle()
        assertEquals(listOf("b1" to "phone-1"), fake.builds.opened)
        opened("open", device = "phone-1")
        line("Open on Fairphone")
        fake.devices.becomes("phone-1", "offline")
        settle()
        assertEquals(0, count("show-build"))
        line("Quick add")
    }

    @Test
    fun anEmulatorThatCannotBeUsedIsNotOffered() = runTest {
        enter()
        assertEquals(1, count("open-build"))
        fake.devices.has(PIXEL, "isStopping" to JsonPrimitive(true))
        settle()
        assertEquals(0, count("open-build"))
        fake.devices.has(PIXEL, "isStopping" to null)
        settle()
        assertEquals(1, count("open-build"))
        fake.devices.offerEmulators(problem = "kvm-closed")
        fake.devices.becomes(PIXEL, "off")
        settle()
        assertEquals(0, count("open-build"))
    }

    @Test
    @Config(qualifiers = "w800dp-h900dp")
    fun theDeviceComesBesideTheConversationWhereThereIsRoom() = runTest {
        enter()
        tap("open-build")
        settle()
        tag("device").assertIsDisplayed()
        tag("build-b1").assertExists()
    }

    @Test
    fun aBuildIsInstalledOnThisPhone() = runTest {
        enter()
        tap("install-build")
        until { phone.committed.isNotEmpty() }
        assertArrayEquals(file, phone.stored.toByteArray())
        assertTrue(fake.builds.read.all { (_, length) -> length <= MAX_BUILD_PART_BYTES })
        line("Installing")
        val request = Intent("confirm")
        installs.answered(1, BuildAnswer.Confirm(request))
        until { count("confirm-install") == 1 }
        line("Android asks you to confirm")
        assertTrue(shadowOf(compose.activity).nextStartedActivity == null)
        tap("confirm-install")
        assertEquals("confirm", shadowOf(compose.activity).nextStartedActivity.action)
        phone.installed = 77
        installs.answered(1, BuildAnswer.Installed)
        until { count("open-app") == 1 }
        line("Installed on this phone")
        assertTrue(phone.abandoned.isEmpty())
        tap("open-app")
        assertEquals("open", shadowOf(compose.activity).nextStartedActivity.action)
        phone.installed = 78
        assertEquals(null, installs.installed(build(size = file.size.toLong())))
    }

    @Test
    fun aDropWhileReportingProgressPausesTheDownload() = runTest {
        enter()
        val machine = shell.machines.value!!.single().sessions!!
        val gate = fake.hold("builds.read")
        var moving = true
        var dropped = false
        val download = async {
            machine.readParts(
                file.size.toLong(),
                read = { connection, offset, length ->
                    machine.actions.builds.read(connection, "b1", offset, length)
                },
                progress = { received, active ->
                    if (received > 0 && !dropped) {
                        dropped = true
                        fake.drop()
                    }
                    moving = active
                },
                take = phone.stored::write,
            )
        }
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(false, moving)
        fake.connect()
        assertEquals(null, download.await())
        assertArrayEquals(file, phone.stored.toByteArray())
    }

    @Test
    fun aRetiredConnectionStopsWaitingForABuild() = runTest {
        enter()
        val gate = fake.hold("builds.read")
        tap("install-build")
        until { fake.builds.read.isNotEmpty() && count("cancel-install") == 1 }
        fake.drop()
        gate.complete(Unit)
        until { words().startsWith("Goes on once") }
        shell.machines.value!!.single().sessions!!.cancel()
        until { phone.abandoned.size == 1 }
        assertTrue(phone.committed.isEmpty())
    }

    @Test
    fun aFullDiskAtCloseAbandonsTheInstallation() = runTest {
        enter()
        phone.closeFailure =
            IOException(android.system.ErrnoException("fsync", android.system.OsConstants.ENOSPC))
        tap("install-build")
        until { words() == NO_ROOM }
        assertEquals(listOf(1), phone.abandoned)
        assertTrue(phone.committed.isEmpty())
    }

    @Test
    fun aDownloadGoesOnWhereTheConnectionWasLost() = runTest {
        enter()
        val gate = fake.hold("builds.read")
        tap("install-build")
        until { fake.builds.read.isNotEmpty() && count("cancel-install") == 1 }
        line("Downloading, 0 of 1 MB")
        fake.drop()
        gate.complete(Unit)
        until { words().startsWith("Goes on once") }
        fake.connect()
        until { phone.committed.isNotEmpty() }
        assertArrayEquals(file, phone.stored.toByteArray())
    }

    @Test
    fun aDownloadIsCancelledOrFailsAndLeavesNothing() = runTest {
        enter()
        val gate = fake.hold("builds.read")
        tap("install-build")
        until { fake.builds.read.isNotEmpty() && count("cancel-install") == 1 }
        tap("cancel-install")
        gate.complete(Unit)
        until { words() == "Quick add" }
        until { phone.abandoned.size == 1 }
        phone.full = true
        tap("install-build")
        until { words() == "This phone could not store the build. Try again." }
        until { phone.abandoned.size == 2 }
        phone.full = false
        fake.builds.drop("b1")
        tap("install-build")
        until { words() == "This build is not kept any more." }
        until { phone.abandoned.size == 3 }
        assertTrue(phone.committed.isEmpty())
    }

    @Test
    fun aRefusalOfAndroidIsSaidAndACancelIsNot() = runTest {
        enter()
        tap("install-build")
        until { phone.committed.size == 1 }
        installs.answered(1, BuildAnswer.Refused("Android blocked this app."))
        until { words() == "Android blocked this app." }
        assertEquals(1, phone.abandoned.size)
        tap("install-build")
        until { phone.committed.size == 2 }
        installs.answered(2, BuildAnswer.Cancelled)
        until { count("install-build") == 1 }
        until { words() == "Quick add" }
    }

    @Test
    fun aBuildOfThisAppSaysThatItClosesAndIsKnownAfterwards() = runTest {
        phone.itself = "com.example.pantry"
        phone.installed = 77
        enter()
        tag("build-closes").assertTextContains("closes for a moment", substring = true)
        tap("install-build")
        until { phone.committed.isNotEmpty() }
        assertTrue(installs.closing)
        phone.installed = 78
        val known = app.getSharedPreferences("test-builds", 0)
        val build = build(size = file.size.toLong())
        val next = BuildInstalls(backgroundScope, phone, testScheduler.timeSource) { known }
        val found = async { next.installed(build) }
        until { found.isCompleted }
        assertEquals(null, checkNotNull(found.await()).open)
        assertEquals(setOf("com.example.pantry"), known.all.keys)
    }

    @Test
    fun aBuildOfThisAppThatWasNotInstalledIsNotSaidToBe() = runTest {
        phone.itself = "com.example.pantry"
        phone.installed = 77
        enter()
        tap("install-build")
        until { phone.committed.size == 1 }
        val known = app.getSharedPreferences("test-builds", 0)
        val build = build(size = file.size.toLong())
        val next = BuildInstalls(backgroundScope, phone, testScheduler.timeSource) { known }
        val found = async { next.installed(build) }
        until { found.isCompleted }
        assertEquals(null, found.await())
        assertTrue(known.all.isEmpty())
        installs.answered(1, BuildAnswer.Cancelled)
        until { canInstall() && !installs.closing }
        assertEquals(1, count("build-closes"))
        tap("install-build")
        until { phone.committed.size == 2 }
        installs.answered(2, BuildAnswer.Refused("Android blocked this app."))
        until { words() == "Android blocked this app." }
        assertEquals(0, count("build-closes"))
        phone.installed = 78
        assertEquals(null, installs.installed(build))
    }

    @Test
    fun openingItSaysMoreThanAnInstallationThatFailedBefore() = runTest {
        enter()
        tap("install-build")
        until { phone.committed.isNotEmpty() }
        installs.answered(1, BuildAnswer.Refused("Android blocked this app."))
        until { words() == "Android blocked this app." }
        tap("open-build")
        settle()
        opened("failed", "The device has too little space left.")
        line("The device has too little space left.")
    }

    @Test
    fun aBuildThatIsOverIsAQuietLine() = runTest {
        enter("replaced")
        tag("build-b1").assertTextContains("Pantry · There is a newer build.")
        assertEquals(0, count("install-build") + count("open-build"))
    }

    @Test
    fun anOlderServerOffersNothingToPress() = runTest {
        enter(builds = false)
        line("Quick add")
        assertEquals(0, count("install-build") + count("open-build"))
    }

    @Test
    fun aQuestionOfAndroidComesByItselfOnlyOnce() = runTest {
        enter()
        tap("install-build")
        until { phone.committed.isNotEmpty() }
        assertEquals(null, installs.question())
        val request = Intent("confirm")
        installs.answered(1, BuildAnswer.Confirm(request))
        until { count("confirm-install") == 1 }
        assertEquals(request, installs.question())
        assertEquals(null, installs.question())
    }

    @Test
    fun aPartGrowsOnAFastLineAndShrinksOnASlowOne() {
        assertEquals(256 * 1024, nextPart(128 * 1024, 100.milliseconds))
        assertEquals(MAX_BUILD_PART_BYTES, nextPart(MAX_BUILD_PART_BYTES, 10.milliseconds))
        assertEquals(128 * 1024, nextPart(128 * 1024, 500.milliseconds))
        assertEquals(64 * 1024, nextPart(128 * 1024, 3.seconds))
        assertEquals(16 * 1024, nextPart(16 * 1024, 30.seconds))
    }
}
