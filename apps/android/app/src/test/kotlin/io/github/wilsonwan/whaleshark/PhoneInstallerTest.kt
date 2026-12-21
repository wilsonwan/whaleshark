package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.Signature
import android.content.pm.SigningInfo
import android.system.ErrnoException
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class PhoneInstallerTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val phone
        get() = PhoneInstaller(app)

    private val sessions
        get() = app.packageManager.packageInstaller.mySessions

    private fun problem(run: () -> Unit) = assertThrows(UpdateFailure::class.java) { run() }.problem

    @Test
    fun onlyANewerBuildOfTheSameAppWithTheSameCertificateUpdates() {
        val mine = setOf(Signature("0a"))
        val running = AppIdentity("app", "1.0.0", 1_000_000, mine)
        val update = AppIdentity("app", "1.0.1", 1_000_001, mine)
        assertTrue(update.updates(running, "1.0.1"))
        for (other in
            listOf(
                update.copy(name = "app.debug"),
                update.copy(version = "1.0.2"),
                update.copy(version = null),
                update.copy(code = 1_000_000),
                update.copy(code = 999_999),
                update.copy(signers = setOf(Signature("0b"))),
                update.copy(signers = mine + Signature("0b")),
                update.copy(signers = emptySet()),
            )) assertFalse("$other", other.updates(running, "1.0.1"))
        assertFalse(update.updates(running.copy(signers = emptySet()), "1.0.1"))
        val unsigned = update.copy(signers = emptySet())
        assertFalse(unsigned.updates(running.copy(signers = emptySet()), "1.0.1"))
    }

    private fun info(code: Long, signer: String) =
        PackageInfo().apply {
            packageName = app.packageName
            versionName = "1.0.1"
            longVersionCode = code
            signingInfo =
                Shadow.newInstanceOf(SigningInfo::class.java).also {
                    shadowOf(it).setSignatures(arrayOf(Signature(signer)))
                }
        }

    private fun downloaded(): Pair<File, String> {
        val file = phone.file()
        file.writeBytes(ByteArray(3_000_000) { it.toByte() })
        val digest = MessageDigest.getInstance("SHA-256").digest(file.readBytes()).toHexString()
        return file to digest
    }

    @Test
    fun androidGetsOnlyTheBytesThatWereSigned() {
        val (file, digest) = downloaded()
        val packages = shadowOf(app.packageManager)
        packages.installPackage(info(1, "0a"))
        assertEquals(
            UpdateProblem.CHECKSUM,
            problem { phone.prepare(file, "1.0.1", "0".repeat(64)) {} },
        )
        assertEquals(
            UpdateProblem.WRONG_APP,
            problem { phone.prepare(file, "1.0.1", digest) {} },
        )
        packages.setPackageArchiveInfo(file.path, info(2, "0b"))
        assertEquals(
            UpdateProblem.WRONG_APP,
            problem { phone.prepare(file, "1.0.1", digest) {} },
        )
        packages.setPackageArchiveInfo(file.path, info(2, "0a"))
        assertEquals(
            UpdateProblem.WRONG_APP,
            problem { phone.prepare(file, "1.0.2", digest) {} },
        )
        assertTrue(sessions.isEmpty())
        var calls = 0
        assertThrows(IllegalStateException::class.java) {
            phone.prepare(file, "1.0.1", digest) { check(++calls < 6) }
        }
        assertTrue(sessions.isEmpty())
        val session = phone.prepare(file, "1.0.1", digest) {}
        assertEquals(listOf(session), sessions.map { it.sessionId })
        assertEquals(app.packageName, sessions.single().appPackageName)
        phone.abandon(session)
        phone.abandon(session)
        assertTrue(sessions.isEmpty())
    }

    @Test
    fun whatAnEarlierAttemptLeftIsRemovedOnce() {
        assertFalse(phone.clean())
        val (file) = downloaded()
        assertTrue(phone.clean())
        assertFalse(file.exists())
        val params =
            PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        app.packageManager.packageInstaller.createSession(params)
        assertTrue(phone.clean())
        assertTrue(sessions.isEmpty())
        assertFalse(phone.clean())
    }

    @Test
    fun everyAnswerOfAndroidHasAMeaning() {
        fun problem(status: Int) = (installAnswer(status, null) as InstallAnswer.Refused).problem
        assertEquals(
            InstallAnswer.Installed,
            installAnswer(PackageInstaller.STATUS_SUCCESS, null),
        )
        val request = Intent("confirm")
        val confirm =
            installAnswer(PackageInstaller.STATUS_PENDING_USER_ACTION, request)
                as InstallAnswer.Confirm
        assertSame(request, confirm.request)
        assertEquals(
            UpdateProblem.FAILED,
            problem(PackageInstaller.STATUS_PENDING_USER_ACTION),
        )
        assertEquals(UpdateProblem.CANCELLED, problem(PackageInstaller.STATUS_FAILURE_ABORTED))
        assertEquals(UpdateProblem.BLOCKED, problem(PackageInstaller.STATUS_FAILURE_BLOCKED))
        assertEquals(UpdateProblem.SPACE, problem(PackageInstaller.STATUS_FAILURE_STORAGE))
        assertEquals(UpdateProblem.WRONG_APP, problem(PackageInstaller.STATUS_FAILURE_CONFLICT))
        assertEquals(
            UpdateProblem.INCOMPATIBLE,
            problem(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE),
        )
        assertEquals(UpdateProblem.FAILED, problem(PackageInstaller.STATUS_FAILURE_INVALID))
        assertEquals(UpdateProblem.FAILED, problem(PackageInstaller.STATUS_FAILURE))
    }

    @Test
    fun aFullPhoneIsToldFromOtherTrouble() {
        fun write(error: Int) = problem {
            saving { throw IOException("write", ErrnoException("write", error)) }
        }
        assertEquals(UpdateProblem.SPACE, write(OsConstants.ENOSPC))
        assertEquals(UpdateProblem.FAILED, write(OsConstants.EIO))
    }

    @Test
    fun aDebugBuildCarriesNoReleaseKey() {
        assertNull(releaseKey(app.assets, ReleaseChannel.STABLE))
    }
}
