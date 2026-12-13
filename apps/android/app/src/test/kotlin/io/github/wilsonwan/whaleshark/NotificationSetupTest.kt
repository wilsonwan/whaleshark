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
import io.github.wilsonwan.whaleshark.connection.SignInNotice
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

class NotificationSetupTest : ShellFixture(setupShown = false) {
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
        tap("menu-Machines")
        tap("menu-Notifications")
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
    fun filteredLinksAndOpenFormsCannotTriggerSetup() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.connect()
        load(fake, "192.168.1.2")
        awaitTag("open-m")
        assertNull(shell.machines.value!!.single().sessions)
        assertFalse(owner.connectedOnce)
        tap("add")
        awaitTag("name")
        load(fake)
        compose.waitForIdle()
        assertTrue(owner.connectedOnce)
        tag("name").assertExists()
        assertFalse(owner.setup!!.shown)
        back()
        awaitTag("finish-setup")
    }

    @Test
    fun anOpeningConversationKeepsPriorityUntilBack() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        load(fake)
        owner.tap(Opening(NoticeDestination("m", "s1")))
        awaitTag("machine")
        fake.connect()
        awaitTag("conversation")
        assertFalse(owner.setup!!.shown)
        back()
        awaitTag("finish-setup")
        click("finish-setup")
        awaitTag("session-s1")
    }

    @Test
    fun addingAMachineKeepsItsPaneBehindSetup() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("idle")))
        fake.connect()
        supply(fake)
        tap("add")
        tag("name").performTextInput("studio")
        tag("user").performTextInput("sam")
        tag("host0").performTextInput("work.example")
        click("save")
        awaitTag("trust")
        tap("cancel")
        awaitTag("finish-setup")
        back()
        awaitTag("session-s1")
        back()
        awaitTag("menu-Machines")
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
    fun simultaneousActiveConnectionsWaitForVisibilityAndPromptsThenShowOnce() = runTest {
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        supply(fake)
        val first = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                listOf(
                    first,
                    first.copy(
                        id = "n",
                        name = "home",
                        addresses = listOf(Address("home.example", 22)),
                    ),
                )
            )
        shell.load()
        tap("open-m")
        awaitTag("machine")
        scenario.moveToState(Lifecycle.State.STARTED)
        fake.connect()
        compose.waitForIdle()
        assertTrue(owner.connectedOnce)
        assertFalse(owner.setup!!.shown)
        shell.pendingPermission.value = "n"
        scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        tag("finish-setup").assertDoesNotExist()
        shell.prompts.notice(SignInNotice("office", "Sign in", null))
        awaitTag("close")
        shell.pendingPermission.value = null
        compose.waitForIdle()
        assertFalse(owner.setup!!.shown)
        tap("close")
        awaitTag("finish-setup")
        assertTrue(owner.setup!!.shown)
        tag("skip-notifications").assertDoesNotExist()
        scenario.recreate()
        awaitTag("skip-setup")
        assertFalse(owner.explain.value)
        click("finish-setup")
        awaitTag("session-s1")
        back()
        awaitTag("notification-setup")
        assertEquals(0, app.watchStarts)
        fake.drop()
        fake.connect()
        compose.waitForIdle()
        tag("finish-setup").assertDoesNotExist()
    }

    @Test
    fun skipAndCardFollowEligibleWorkAndNotNowIsPermanent() = runTest {
        resume(off)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("idle")))
        fake.connect()
        load(fake)
        awaitTag("skip-setup")
        click("skip-setup")
        tag("notification-setup").assertDoesNotExist()
        fake.change(session("working"))
        awaitTag("notification-setup")
        resume(off.copy(allowed = true, granted = true, exempt = true))
        tag("notification-setup").assertDoesNotExist()
        resume(off.copy(allowed = true, granted = true))
        tap("notification-setup")
        awaitTag("allow-background")
        back()
        resume(off.copy(exempt = true))
        tap("hide-setup")
        app.watchWall = System.currentTimeMillis() + 365L * 86400000
        owner.refresh()
        scenario.recreate()
        awaitTag("open-m")
        tag("notification-setup").assertDoesNotExist()
        assertTrue(owner.watching)
        assertTrue(owner.setup!!.hidden)
    }

    @Test
    fun backAndUpgradeRespectEarlierPermissionAndSettingsCanChangeOnResume() = runTest {
        owner.requested()
        resume(off)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        awaitTag("finish-setup")
        tag("request-notifications").assertDoesNotExist()
        tag("allow-notifications").assertDoesNotExist()
        back()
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
        back()
        tag("finish-setup").assertDoesNotExist()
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
        awaitTag("menu-Machines")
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
        tap("back")
        awaitTag("menu-Machines")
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
        awaitTag("skip-setup")
        click("skip-setup")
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
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val previous = app.watch
        try {
            app.pauseStorage = { check(release.await(30, TimeUnit.SECONDS)) }
            app.watch = app.createWatch(scope)
            scenario.recreate()
            awaitTag("menu-Machines")
            tap("menu-Machines")
            tap("menu-Notifications")
            compose.waitForIdle()
            assertFalse(owner.settingsLoaded)
            tag("menu-Machines").assertDoesNotExist()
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
        awaitTag("skip-setup")
        click("skip-setup")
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
    fun notNowSurvivesProcessRestart() = runTest {
        resume(off)
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), session("working")))
        fake.connect()
        load(fake)
        awaitTag("skip-setup")
        click("skip-setup")
        tap("hide-setup")
        compose.waitForIdle()
        afterRestart { assertTrue(it.setup!!.hidden) }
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
        assertEquals(SetupFlags(true, false, true, 123L), files.setup())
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
        val flags = SetupFlags(true, true, true, Long.MAX_VALUE)
        files.save(flags)
        val valid = file.readBytes()
        assertEquals(20, valid.size)
        assertEquals(flags, WatchFiles(folder, 1).setup())
        for (size in listOf(0, 11, 12, 13, 19, 21, 32, 33)) {
            file.writeBytes(valid.copyOf(size))
            assertEquals(SetupFlags(), files.setup())
        }
        for (index in listOf(0, 1, 2, 3, 4, 12)) {
            file.writeBytes(valid.clone().apply { this[index] = -1 })
            assertEquals(SetupFlags(), files.setup())
        }
    }
}
