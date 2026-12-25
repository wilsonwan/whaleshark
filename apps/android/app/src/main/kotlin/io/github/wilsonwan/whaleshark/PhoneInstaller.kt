package io.github.wilsonwan.whaleshark

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.content.res.AssetManager
import android.os.storage.StorageManager
import android.system.ErrnoException
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.security.MessageDigest

/** The key of [channel] that this build carries, or null for a build that cannot check releases. */
internal fun releaseKey(assets: AssetManager, channel: ReleaseChannel): ReleaseKey? =
    try {
        assets.open(channel.keyFile).use {
            ReleaseKey.read(it.readBytes().decodeToString(), channel)
        }
    } catch (_: IOException) {
        null
    }

internal fun IOException.isFull() =
    generateSequence<Throwable>(this) { it.cause }
        .any { it is ErrnoException && it.errno == OsConstants.ENOSPC }

internal data class AppIdentity(
    val name: String,
    val version: String?,
    val code: Long,
    val signers: Set<Signature>,
) {
    /**
     * Whether this app can replace [running] as the [offered] version, whose build has the version
     * code [expected] when that is known.
     */
    fun updates(running: AppIdentity, offered: String, expected: Long? = null) =
        name == running.name &&
            version == offered &&
            code > running.code &&
            (expected == null || code == expected) &&
            signers.isNotEmpty() &&
            signers == running.signers
}

private fun PackageInfo.identity() =
    AppIdentity(
        packageName,
        versionName,
        longVersionCode,
        signingInfo?.apkContentsSigners.orEmpty().toSet(),
    )

internal class PhoneInstaller(
    private val context: Context,
    private val channel: ReleaseChannel = ReleaseChannel.STABLE,
) : PackageInstalls {
    private val packages = context.packageManager
    private val installer
        get() = packages.packageInstaller

    private val folder
        get() = context.filesDir.resolve("update")

    override fun allowed() = packages.canRequestPackageInstalls()

    override fun clean(): Boolean {
        val sessions = installer.mySessions.filterNot { it.isBuild(context.packageName) }
        sessions.forEach { abandon(it.sessionId) }
        val files = folder.listFiles().orEmpty()
        files.forEach { it.delete() }
        return sessions.isNotEmpty() || files.isNotEmpty()
    }

    override fun file(): File {
        folder.mkdirs()
        folder.listFiles()?.forEach { it.delete() }
        return folder.resolve("whaleshark.apk")
    }

    override fun reserve(file: File, bytes: Long) {
        val storage = context.getSystemService(StorageManager::class.java)
        try {
            RandomAccessFile(file, "rw").use { storage.allocateBytes(it.fd, bytes) }
        } catch (_: IOException) {
            throw UpdateFailure(UpdateProblem.SPACE)
        }
    }

    override fun prepare(apk: File, version: String, digest: String, alive: () -> Unit): Int {
        if (hash(apk, alive) { _, _ -> } != digest) throw UpdateFailure(UpdateProblem.CHECKSUM)
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        val found = packages.getPackageArchiveInfo(apk.path, flags)?.identity()
        val running = packages.getPackageInfo(context.packageName, flags).identity()
        if (found?.updates(running, version, channel.code(version)) != true)
            throw UpdateFailure(UpdateProblem.WRONG_APP)
        val size = apk.length()
        val session = create(size)
        try {
            copy(apk, size, session, digest, alive)
        } catch (failure: Exception) {
            abandon(session)
            throw failure
        }
        return session
    }

    private fun create(size: Long): Int {
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        params.setSize(size)
        params.setInstallReason(PackageManager.INSTALL_REASON_USER)
        params.setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
        return try {
            installer.createSession(params)
        } catch (_: IOException) {
            // Android throws this only when it finds no volume with room for the size.
            throw UpdateFailure(UpdateProblem.SPACE)
        }
    }

    private fun copy(apk: File, size: Long, id: Int, digest: String, alive: () -> Unit) {
        val copied = saving {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, size).use { output ->
                    hash(apk, alive) { bytes, count -> output.write(bytes, 0, count) }
                        .also { session.fsync(output) }
                }
            }
        }
        if (copied != digest) throw UpdateFailure(UpdateProblem.CHECKSUM)
    }

    private fun hash(file: File, alive: () -> Unit, each: (ByteArray, Int) -> Unit): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val bytes = ByteArray(1024 * 1024)
        file.inputStream().use { input ->
            while (true) {
                alive()
                val count = input.read(bytes)
                if (count < 0) break
                digest.update(bytes, 0, count)
                each(bytes, count)
            }
        }
        return digest.digest().toHexString()
    }

    override fun commit(session: Int) {
        // Android fills in its answer, so the intent must be mutable.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        val answer = Intent(context, InstallResult::class.java)
        val receiver = PendingIntent.getBroadcast(context, session, answer, flags)
        installer.openSession(session).use { it.commit(receiver.intentSender) }
    }

    override fun abandon(session: Int) {
        try {
            installer.abandonSession(session)
        } catch (_: SecurityException) {
            return
        }
    }
}

/** What Android's [status] for a session means here. */
internal fun installAnswer(status: Int, request: Intent?): InstallAnswer =
    when (status) {
        PackageInstaller.STATUS_SUCCESS -> InstallAnswer.Installed
        PackageInstaller.STATUS_PENDING_USER_ACTION ->
            request?.let(InstallAnswer::Confirm) ?: InstallAnswer.Refused(UpdateProblem.FAILED)
        PackageInstaller.STATUS_FAILURE_ABORTED -> InstallAnswer.Refused(UpdateProblem.CANCELLED)
        PackageInstaller.STATUS_FAILURE_BLOCKED -> InstallAnswer.Refused(UpdateProblem.BLOCKED)
        PackageInstaller.STATUS_FAILURE_STORAGE -> InstallAnswer.Refused(UpdateProblem.SPACE)
        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
            InstallAnswer.Refused(UpdateProblem.INCOMPATIBLE)
        PackageInstaller.STATUS_FAILURE_CONFLICT -> InstallAnswer.Refused(UpdateProblem.WRONG_APP)
        else -> InstallAnswer.Refused(UpdateProblem.FAILED)
    }

/** Gets Android's answers about the update it was given. */
class InstallResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val install = (context.applicationContext as WhalesharkApp).updates.install ?: return
        val status =
            intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val request = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        install.answered(
            intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1),
            installAnswer(status, request),
        )
    }
}
