package io.github.wilsonwan.whaleshark

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.content.pm.PackageManager
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import java.io.IOException
import java.io.OutputStream

/** Whether a session installs a build. An update of this app gives its session no label. */
internal val PackageInstaller.SessionInfo.isBuild
    get() = appLabel != null

internal class BuildInstaller(private val context: Context) : AppInstalls {
    private val packages = context.packageManager
    private val installer
        get() = packages.packageInstaller

    override val itself: String
        get() = context.packageName

    override fun clean() {
        for (session in installer.mySessions) if (session.isBuild) abandon(session.sessionId)
    }

    override fun begin(build: ItemContent.Build): Int {
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(build.app)
        params.setAppLabel(build.name)
        params.setSize(build.size)
        params.setInstallReason(PackageManager.INSTALL_REASON_USER)
        params.setRequireUserAction(SessionParams.USER_ACTION_REQUIRED)
        return try {
            installer.createSession(params)
        } catch (_: IOException) {
            // Android throws this only when it finds no volume with room for the size.
            throw BuildFailure(NO_ROOM)
        }
    }

    override fun write(session: Int, size: Long): OutputStream {
        val opened = installer.openSession(session)
        val output = opened.openWrite("base.apk", 0, size)
        return object : OutputStream() {
            override fun write(byte: Int) = output.write(byte)

            override fun write(bytes: ByteArray, from: Int, count: Int) =
                output.write(bytes, from, count)

            override fun close() {
                opened.use { output.use(it::fsync) }
            }
        }
    }

    override fun commit(session: Int) {
        // Android fills in its answer, so the intent must be mutable.
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
        val answer = Intent(context, BuildResult::class.java)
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

    override fun installedAt(app: String): Long? =
        try {
            packages.getPackageInfo(app, 0).lastUpdateTime
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }

    override fun opener(app: String): Intent? = packages.getLaunchIntentForPackage(app)
}

private const val BLOCKED = "Android blocked this app."

/**
 * What Android's [status] for a build means. Its [detail] begins with the name of the reason.
 * [itself] is true for a build of this very app.
 */
internal fun buildAnswer(
    status: Int,
    detail: String?,
    request: Intent?,
    itself: Boolean = false,
): BuildAnswer {
    fun because(reason: String) = detail?.startsWith("INSTALL_FAILED_$reason") == true
    return when {
        status == PackageInstaller.STATUS_SUCCESS -> BuildAnswer.Installed
        status == PackageInstaller.STATUS_PENDING_USER_ACTION && request != null ->
            BuildAnswer.Confirm(request)
        status == PackageInstaller.STATUS_FAILURE_ABORTED -> BuildAnswer.Cancelled
        because("TEST_ONLY") ->
            BuildAnswer.Refused(
                "This is a test build, which Android installs only from a computer. Ask for one that is not testOnly."
            )
        because("VERSION_DOWNGRADE") ->
            BuildAnswer.Refused(
                if (itself)
                    "This build is older than the Whaleshark you are using. Ask for one that is not."
                else "A newer version is on this phone. Remove it first."
            )
        status == PackageInstaller.STATUS_FAILURE_CONFLICT ->
            BuildAnswer.Refused(
                if (itself)
                    "This build has another signature than the Whaleshark you are using. Ask for one with its own app id, which is installed beside it."
                else
                    "This app is on this phone with another signature. Remove it first, which deletes its data."
            )
        status == PackageInstaller.STATUS_FAILURE_BLOCKED -> BuildAnswer.Refused(BLOCKED)
        status == PackageInstaller.STATUS_FAILURE_STORAGE -> BuildAnswer.Refused(NO_ROOM)
        status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
            BuildAnswer.Refused("This build does not run on this phone.")
        else -> BuildAnswer.Refused("Android could not install this build.")
    }
}

/** Gets Android's answers about the builds it was given. */
class BuildResult : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status =
            intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val request = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
        val detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        val itself =
            intent.getStringExtra(PackageInstaller.EXTRA_PACKAGE_NAME) == context.packageName
        (context.applicationContext as WhalesharkApp)
            .builds
            .answered(
                intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1),
                buildAnswer(status, detail, request, itself),
            )
    }
}
