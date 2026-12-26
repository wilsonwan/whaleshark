package io.github.wilsonwan.whaleshark

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

class NotificationSetupTest : ShellFixture() {
    private val scenario
        get() = compose.activityRule.scenario

    private val owner
        get() = app.watch

    private val off = NotificationState(false, false, false, false, false, "other")

    private fun resume(state: NotificationState) {
        scenario.moveToState(Lifecycle.State.STARTED)
        compose.activity.readNotifications = { state }
        scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
    }

    private fun menu() {
        openSettings("notifications")
        awaitTag("notification-settings")
    }

    private fun back() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    private fun click(name: String) {
        tag(name).performScrollTo().performClick()
        compose.waitForIdle()
    }

    private fun session(state: String): JsonObject {
        val base = FakeMachine.session("s1")
        val data = base.getValue("data").jsonObject + ("state" to JsonPrimitive(state))
        return JsonObject(base + ("data" to JsonObject(data)))
    }

    private suspend fun TestScope.load(fake: FakeMachine, host: String = "work.example") {
        supply(fake)
        val entry = MachineEntry("m", "office", "sam", listOf(Address(host, 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        shell.load()
    }

    @Test
    fun theFirstConnectionLeavesTheListInView() = runTest {
        resume(off)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        awaitTag("session-s1")
        tag("session-s1").assertIsDisplayed()
        tag("notification-settings").assertDoesNotExist()
        assertFalse(owner.explain.value)
        scenario.recreate()
        awaitTag("session-s1")
        tag("notification-settings").assertDoesNotExist()
    }

    private fun requestPermission(grant: Boolean) {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        resume(off)
        menu()
        click("request-notifications")
        val activity = compose.activity
        assertNull(shadowOf(activity).lastRequestedPermission)
        tap("allow-notifications")
        compose.waitForIdle()
        val request = shadowOf(activity).lastRequestedPermission
        assertEquals(
            listOf(Manifest.permission.POST_NOTIFICATIONS),
            request.requestedPermissions.toList(),
        )
        activity.readNotifications = {
            off.copy(allowed = grant, granted = grant, exempt = true)
        }
        compose.runOnUiThread {
            assertTrue(activity.activityResultRegistry.dispatchResult(request.requestCode, grant))
        }
        assertTrue(owner.flags!!.asked)
        assertEquals(activity.readNotifications(), activity.notifications)
        tag("allow-notifications").assertDoesNotExist()
        tag("request-notifications").assertDoesNotExist()
    }

    @Test
    fun grantRefreshesBothStepsWithoutResume() {
        requestPermission(true)
        compose.onAllNodesWithText("Done").assertCountEquals(2)
    }

    @Test
    fun denialRefreshesBothStepsAndNeverRelaunches() {
        requestPermission(false)
        compose.onAllNodesWithText("Done").assertCountEquals(1)
        compose.onNodeWithText("Notifications are off.", substring = true).assertExists()
        scenario.recreate()
        assertNull(shadowOf(compose.activity).lastRequestedPermission)
        tag("request-notifications").assertDoesNotExist()
        resume(off.copy(rationale = true))
        tag("request-notifications").assertExists()
    }

    @Test
    fun backAndUpgradeRespectEarlierPermissionAndSettingsCanChangeOnResume() = runTest {
        owner.requested()
        resume(off)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        menu()
        compose.onNodeWithText("Notifications are off.", substring = true).assertExists()
        resume(off.copy(rationale = true))
        click("request-notifications")
        assertControls()
        tap("skip-notifications")
        resume(off.copy(allowed = true, granted = true, exempt = true))
        compose.onAllNodesWithText("Done").assertCountEquals(2)
        tag("allow-background").assertDoesNotExist()
        tag("request-notifications").assertDoesNotExist()
        tag("notification-settings").assertExists()
        resume(off.copy(granted = true))
        compose.onAllNodesWithText("Done").assertCountEquals(0)
        tag("allow-background").assertExists()
        tag("request-notifications").assertDoesNotExist()
    }

    @Test
    fun menuWorksAtBothWidthsAndOnlySamsungShowsSleepLists() {
        resume(off)
        menu()
        assertControls()
        tag("samsung-done").assertDoesNotExist()
        tag("app-settings").assertDoesNotExist()
        compose.onNodeWithText("Android restricts", substring = true).assertDoesNotExist()
        resume(off.copy(restricted = true))
        compose
            .onNodeWithText("Android restricts background use. Open Whaleshark to start watching.")
            .assertExists()
        tag("app-settings").assertExists()
        back()
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        scenario.recreate()
        awaitTag("places")
        menu()
        for (maker in listOf("samsung", "SAMSUNG")) {
            resume(off.copy(manufacturer = maker))
            compose.onNodeWithText("Whaleshark cannot check this setting.").assertExists()
            tag("samsung-done").assertExists()
            assertControls()
        }
        click("samsung-done")
        scenario.recreate()
        resume(off.copy(manufacturer = "samsung"))
        compose.onNodeWithText("You marked this as done.").assertExists()
        back()
        tag("notification-settings").assertDoesNotExist()
    }

    @Test
    fun settingsUseTheInstalledPackageAndOnlyFallBackOnLaunchFailure() {
        resume(off.copy(restricted = true))
        menu()
        val name = compose.activity.packageName
        val details = Settings.ACTION_APPLICATION_DETAILS_SETTINGS
        val routes =
            mapOf(
                "allow-background" to
                    listOf(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS,
                        details,
                    ),
                "notification-settings" to
                    listOf(Settings.ACTION_APP_NOTIFICATION_SETTINGS, details),
                "app-settings" to listOf(details),
            )
        for ((tag, actions) in routes) {
            for (failures in 0..actions.size) {
                val intents = mutableListOf<Intent>()
                compose.activity.launchSettings = {
                    intents.add(it)
                    if (intents.size <= failures) {
                        if (failures == actions.size) throw SecurityException()
                        throw ActivityNotFoundException()
                    }
                }
                click(tag)
                resume(off.copy(restricted = true))
                assertEquals(actions.take(failures + 1), intents.map { it.action })
                for (intent in intents) {
                    val notifications = intent.action == Settings.ACTION_APP_NOTIFICATION_SETTINGS
                    val list = intent.action == Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS
                    assertEquals(
                        if (notifications || list) null else "package:$name",
                        intent.dataString,
                    )
                    if (notifications) {
                        assertEquals(setOf(Settings.EXTRA_APP_PACKAGE), intent.extras!!.keySet())
                        assertEquals(name, intent.getStringExtra(Settings.EXTRA_APP_PACKAGE))
                    } else assertNull(intent.extras)
                }
                val manual =
                    compose.onNodeWithText("Open Android Settings and find Whaleshark under Apps.")
                if (failures == actions.size) manual.assertIsDisplayed()
                else manual.assertDoesNotExist()
            }
        }
    }

    @Test
    fun detailsKeepTheDisplayedRefusalAndLeaveANewerOneForMachines() = runTest {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        app.refuse = true
        app.watchWall = 123456789L
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        awaitTag("refusal-details")
        tap("refusal-details")
        val date = DateFormat.getDateTimeInstance().format(Date(123456789L))
        val text = "Android could not start background watching on $date. Check background use."
        compose.onNodeWithText(text).assertExists()
        assertNull(owner.unseen)
        app.watchWall = 223456789L
        owner.visibility(false)
        owner.visibility(true)
        scenario.recreate()
        compose.onNodeWithText(text).assertExists()
        assertEquals(223456789L, owner.unseen?.time)
        back()
        tap("refusal-dismiss")
        tag("refusal-details").assertDoesNotExist()
        app.refuse = false
        owner.visibility(false)
        owner.visibility(true)
        tag("refusal-details").assertDoesNotExist()
        menu()
        compose.onNodeWithText("Android could not start", substring = true).assertDoesNotExist()
    }

    @Test
    fun notificationsWaitForStorageAndKeepTheLoadedRefusal() {
        val time = 123456789L
        WatchFiles(app.noBackupFilesDir, 0)
            .save(WatchFlags(refused = time, sequence = Long.MAX_VALUE))
        val release = CountDownLatch(1)
        val scope = app.scope + SupervisorJob(app.scope.coroutineContext.job)
        val previous = app.watch
        try {
            app.pauseStorage = { check(release.await(30, TimeUnit.SECONDS)) }
            app.watch = app.createWatch(scope)
            scenario.recreate()
            awaitTag("places")
            openSettings("notifications")
            compose.waitForIdle()
            assertFalse(owner.settingsLoaded)
            tag("settings").assertDoesNotExist()
            release.countDown()
            awaitTag("notification-settings")
            val date = DateFormat.getDateTimeInstance().format(Date(time))
            val text = "Android could not start background watching on $date. Check background use."
            compose.onNodeWithText(text).assertExists()
            assertNull(owner.unseen)
            scenario.recreate()
            compose.onNodeWithText(text).assertExists()
            back()
            tag("refusal-details").assertDoesNotExist()
        } finally {
            release.countDown()
            app.pauseStorage = null
            app.watch = previous
            scope.cancel()
        }
    }

    private suspend fun TestScope.refuseStart() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        app.refuse = true
        app.watchWall = 223456789L
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        awaitTag("refusal-details")
    }

    @Test
    fun laterRefusalSurvivesClockRollback() = runTest {
        refuseStart()
        tap("refusal-dismiss")
        tag("refusal-details").assertDoesNotExist()
        app.watchWall = 123456789L
        owner.visibility(false)
        owner.visibility(true)
        assertEquals(123456789L, owner.flags!!.refused)
        tag("refusal-details").assertExists()
        tap("refusal-details")
        val date = DateFormat.getDateTimeInstance().format(Date(123456789L))
        compose
            .onNodeWithText(
                "Android could not start background watching on $date. Check background use."
            )
            .assertExists()
        back()
        tag("refusal-details").assertDoesNotExist()
    }

    private fun afterRestart(check: (WatchOwner) -> Unit) {
        val folder = app.noBackupFilesDir
        owner.requested()
        compose.waitUntil(10000) {
            File(folder, "watch-settings").let {
                it.exists() && it.inputStream().use { input -> input.read() == 3 }
            }
        }
        scenario.moveToState(Lifecycle.State.CREATED)
        val fresh = ScriptedApp()
        fresh.restartWith(app)
        try {
            compose.waitUntil(10000) {
                shadowOf(android.os.Looper.getMainLooper()).idle()
                fresh.watch.settingsLoaded && fresh.shell.machines.value != null
            }
            check(fresh.watch)
        } finally {
            fresh.onTerminate()
        }
    }

    @Test
    fun dismissedRefusalSurvivesProcessRestart() = runTest {
        refuseStart()
        tap("refusal-dismiss")
        compose.waitForIdle()
        afterRestart {
            assertEquals(223456789L, it.flags!!.refused)
            assertNull(it.unseen)
            assertEquals(223456789L, it.setup!!.acknowledged)
        }
    }

    @Test
    fun resumeReadsBatteryExemptionForTheInstalledPackage() {
        menu()
        val power = shadowOf(compose.activity.getSystemService(PowerManager::class.java))
        for (allowed in listOf(true, false)) {
            scenario.moveToState(Lifecycle.State.STARTED)
            power.setIgnoringBatteryOptimizations(compose.activity.packageName, allowed)
            scenario.moveToState(Lifecycle.State.RESUMED)
            if (allowed) tag("allow-background").assertDoesNotExist()
            else tag("allow-background").assertExists()
        }
    }

    @Test
    fun repeatedTimestampStillIdentifiesDistinctStarts() = runTest {
        refuseStart()
        val previous = checkNotNull(owner.unseen)
        tap("refusal-dismiss")
        tag("refusal-details").assertDoesNotExist()
        owner.visibility(false)
        owner.visibility(true)
        owner.acknowledge(previous)
        tag("refusal-details").assertExists()
        assertEquals(previous.time, owner.unseen?.time)
        assertNotEquals(previous.sequence, owner.unseen?.sequence)
    }

    @Test
    fun theSwitchForWhatIsAskedIsOnAtFirst() {
        menu()
        tag("notification-asks").performScrollTo().assertIsOn()
        click("notification-asks")
        tag("notification-asks").assertIsOff()
        assertFalse(owner.setup!!.asks)
        scenario.recreate()
        tag("notification-asks").assertIsOff()
    }

    @Test
    fun aFailedAcknowledgementKeepsWidgetTitlesHidden() {
        val folder = app.noBackupFilesDir
        val files = WatchFiles(folder, 0)
        val hidden = SetupFlags(asks = false)
        assertTrue(files.save(hidden))
        val pending = File(folder, "notification-setup.new")
        assertTrue(pending.mkdir())
        assertFalse(files.save(hidden.copy(acknowledged = 123L)))
        pending.delete()

        assertEquals(hidden, WatchFiles(folder, 0).setup())
        val row =
            WidgetSession(
                NoticeDestination("m", "s"),
                "Title",
                "notes",
                SessionState.WORKING,
                "Working",
                "Detail",
            )
        val state = WidgetState(Known(listOf(row)))
        assertEquals(row.masked(), Widgets(app).shownSessions(state).items.single())
    }

    @Test
    fun turningPreviewsOffCanBeRetriedAfterAWriteFailure() {
        menu()
        val pending = File(app.noBackupFilesDir, "notification-setup.new")
        assertTrue(pending.mkdir())
        click("notification-asks")
        awaitTag("retry-notification-asks")
        compose
            .onNodeWithText(
                "Could not save this change. Previews may return when the app restarts."
            )
            .assertExists()
        assertFalse(owner.asks)
        val files = WatchFiles(app.noBackupFilesDir, 0)
        assertTrue(files.setup().asks)
        pending.delete()
        click("retry-notification-asks")
        compose.waitUntil(10000) { !owner.previewsNotSaved }
        assertFalse(files.setup().asks)
        tag("retry-notification-asks").assertDoesNotExist()
        tag("notification-asks").assertIsOff()
    }

    @Test
    fun previewsStayOffWhenTurningThemOnCannotBeSaved() {
        menu()
        click("notification-asks")
        val files = WatchFiles(app.noBackupFilesDir, 0)
        compose.waitUntil(10000) { !files.setup().asks }
        val pending = File(app.noBackupFilesDir, "notification-setup.new")
        assertTrue(pending.mkdir())
        click("notification-asks")
        compose.waitUntil(10000) { owner.setup?.asks == false }
        pending.delete()
        assertFalse(owner.asks)
        assertFalse(files.setup().asks)
        tag("notification-asks").assertIsOff()
    }

    @Test
    fun existingRecordsKeepTheirAcknowledgement() {
        val files = WatchFiles(app.cacheDir, 0)
        File(app.cacheDir, "notification-setup").outputStream().use {
            val data = java.io.DataOutputStream(it)
            data.write(byteArrayOf(1, 1, 0, 1))
            data.writeLong(123L)
        }
        File(app.cacheDir, "watch-settings").outputStream().use {
            val data = java.io.DataOutputStream(it)
            data.writeByte(1)
            data.writeLong(123L)
            data.writeLong(42L)
            data.writeInt(0)
        }
        assertEquals(SetupFlags(false, true, 123L), files.setup())
        assertEquals(WatchFlags(true, 123L, 42L), files.flags(50L))
    }

    @Test
    fun refusalSequenceRejectsDamageAndWrapsAtTheLimit() {
        val files = WatchFiles(app.noBackupFilesDir, 0)
        val record = File(app.noBackupFilesDir, "watch-settings")
        val flags = WatchFlags(refused = 223456789L, sequence = Long.MAX_VALUE)
        files.save(flags)
        val bytes = record.readBytes()
        assertEquals(29, bytes.size)
        assertEquals(flags, files.flags(0))
        assertEquals(1L, files.flags(0).nextSequence)
        for (bad in
            listOf(
                bytes.copyOf(21),
                bytes.copyOf(28),
                bytes.copyOf(30),
                bytes.clone().apply { this[0] = 4 },
                bytes.clone().apply { this[21] = -1 },
            )) {
            record.writeBytes(bad)
            assertEquals(WatchFlags(), files.flags(0))
        }
    }

    @Test
    fun fixedRecordChecksEveryFlagVersionTimestampAndLength() {
        val folder = app.cacheDir
        val files = WatchFiles(folder, 0)
        val file = File(folder, "notification-setup")
        val flags = SetupFlags(true, true, Long.MAX_VALUE, asks = false)
        files.save(flags)
        val valid = file.readBytes()
        assertEquals(21, valid.size)
        assertEquals(flags, WatchFiles(folder, 1).setup())
        for (size in listOf(0, 11, 12, 13, 19, 20, 22, 32, 33)) {
            file.writeBytes(valid.copyOf(size))
            assertEquals(SetupFlags(), files.setup())
        }
        for (index in listOf(0, 1, 2, 3, 4, 12, 20)) {
            file.writeBytes(valid.clone().apply { this[index] = -1 })
            assertEquals(SetupFlags(), files.setup())
        }
    }
}
