package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import io.github.wilsonwan.whaleshark.protocol.BuildState
import io.github.wilsonwan.whaleshark.protocol.DevicePlatform
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

internal fun build(id: String = "b1", size: Long = 5, state: BuildState = BuildState.READY) =
    ItemContent.Build(
        id,
        "Pantry",
        "Quick add",
        DevicePlatform.ANDROID,
        "com.example.pantry",
        size,
        state,
    )

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class BuildInstallerTest {
    private val app
        get() = RuntimeEnvironment.getApplication()

    private val sessions
        get() = app.packageManager.packageInstaller.mySessions

    private fun refusal(status: Int, detail: String? = null) =
        (buildAnswer(status, detail, null) as BuildAnswer.Refused).message

    @Test
    fun anUpdateAndABuildLeaveTheSessionsOfTheOtherAlone() {
        val builds = BuildInstaller(app)
        val session = builds.begin(build())
        assertEquals("com.example.pantry", sessions.single().appPackageName)
        assertEquals("Pantry", sessions.single().appLabel)
        val own = builds.begin(build().copy(app = app.packageName))
        PhoneInstaller(app).clean()
        assertEquals(setOf(session, own), sessions.map { it.sessionId }.toSet())
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        val update = app.packageManager.packageInstaller.createSession(params)
        builds.clean()
        assertEquals(listOf(update), sessions.map { it.sessionId })
        builds.abandon(session)
    }

    @Test
    fun noAnswerAsksToRemoveTheAppThatThePersonIsIn() {
        fun own(status: Int, detail: String? = null) =
            (buildAnswer(status, detail, null, itself = true) as BuildAnswer.Refused).message
        val signature = own(PackageInstaller.STATUS_FAILURE_CONFLICT)
        assertTrue("another signature" in signature && "Remove" !in signature)
        val older =
            own(
                PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
                "INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected",
            )
        assertTrue("older" in older && "Remove" !in older)
    }

    @Test
    fun anAppThatIsNotHereWasNeverInstalled() {
        assertNull(BuildInstaller(app).installedAt("com.example.pantry"))
        assertNull(BuildInstaller(app).opener("com.example.pantry"))
    }

    @Test
    fun everyAnswerOfAndroidHasPlainWords() {
        val request = Intent("confirm")
        val asks = buildAnswer(PackageInstaller.STATUS_PENDING_USER_ACTION, null, request)
        assertSame(request, (asks as BuildAnswer.Confirm).request)
        assertSame(
            BuildAnswer.Installed,
            buildAnswer(PackageInstaller.STATUS_SUCCESS, "INSTALL_SUCCEEDED", null),
        )
        assertSame(
            BuildAnswer.Cancelled,
            buildAnswer(
                PackageInstaller.STATUS_FAILURE_ABORTED,
                "INSTALL_FAILED_ABORTED: User rejected permissions",
                null,
            ),
        )
        assertTrue(
            "test build" in
                refusal(
                    PackageInstaller.STATUS_FAILURE_INVALID,
                    "INSTALL_FAILED_TEST_ONLY: Failed to install test-only apk.",
                )
        )
        assertTrue(
            "newer version" in
                refusal(
                    PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
                    "INSTALL_FAILED_VERSION_DOWNGRADE: Downgrade detected",
                )
        )
        assertTrue("another signature" in refusal(PackageInstaller.STATUS_FAILURE_CONFLICT))
        assertEquals("Android blocked this app.", refusal(PackageInstaller.STATUS_FAILURE_BLOCKED))
        assertEquals(NO_ROOM, refusal(PackageInstaller.STATUS_FAILURE_STORAGE))
        assertEquals(
            "This build does not run on this phone.",
            refusal(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE),
        )
        assertEquals(
            "Android could not install this build.",
            refusal(PackageInstaller.STATUS_PENDING_USER_ACTION),
        )
    }
}
