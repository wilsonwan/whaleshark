package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.core.content.edit
import java.io.EOFException
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val CLOSING = "Whaleshark will close to finish updating."

internal enum class UpdateProblem(val message: String) {
    OFFLINE("Could not get the update: no connection. Check the connection and try again."),
    CUT_OFF("The download was cut off. Nothing was installed. Check the connection and try again."),
    UNREADABLE("The release could not be read. Nothing was installed. See the release page."),
    UNSIGNED(
        "The release is not signed by the project's key. Nothing was downloaded. Wait for a signed release."
    ),
    CHECKSUM(
        "The download did not match the release's signed checksum. Nothing was installed. Try again."
    ),
    WRONG_APP(
        "The download is not an update for this copy of Whaleshark. Nothing was installed. See the release page."
    ),
    SPACE(
        "There is not enough space on this phone. Nothing was installed. Free some space and try again."
    ),
    CANCELLED("You cancelled the update. Nothing was installed. Try again when you like."),
    REFUSED(
        "Android does not allow Whaleshark to install apps. Allow it to update here, or use the release page."
    ),
    BLOCKED("Android blocked the update. Nothing was installed. Use the release page."),
    INCOMPATIBLE(
        "This version does not run on this phone. Nothing was installed. See the release page."
    ),
    INTERRUPTED("The last update was interrupted. Nothing was installed. Try again."),
    FAILED(
        "Could not finish the update. Nothing was installed. Try again, or use the release page."
    ),
}

internal class UpdateFailure(val problem: UpdateProblem) : IOException(problem.message)

internal sealed interface InstallState {
    data object Idle : InstallState

    /** Waits for the person to allow installing apps, in Android's settings. */
    data object Permission : InstallState

    enum class Waiting(val message: String) : InstallState {
        READING("Waiting for the reading to finish…"),
        PAUSED("Resume or stop the reading to continue."),
        SESSION("Waiting for dictation, an upload, a voice conversation or sign-in to finish…"),
    }

    data class Downloading(val received: Long, val total: Long?) : InstallState

    data object Verifying : InstallState

    /** Android has the update and its answer is on the way. */
    data object Installing : InstallState

    /** Android wants the person to confirm, with [request]. */
    class Confirming(val request: Intent) : InstallState

    data class Failed(val problem: UpdateProblem) : InstallState
}

internal sealed interface InstallAnswer {
    class Confirm(val request: Intent) : InstallAnswer

    data object Installed : InstallAnswer

    class Refused(val problem: UpdateProblem) : InstallAnswer
}

/** The phone's side of an update. Everything but [allowed] blocks, for a background thread. */
internal interface PackageInstalls {
    /** Whether the person lets this app install apps. */
    fun allowed(): Boolean

    /** Removes what an earlier attempt left behind, and says whether there was anything. */
    fun clean(): Boolean

    /** A file to download the APK to, which does not exist yet. */
    fun file(): File

    /** Makes sure that [file] has room for [bytes], or throws [UpdateFailure]. */
    fun reserve(file: File, bytes: Long)

    /**
     * Checks that [apk] has the SHA-256 [digest] and is [version] of this very app, and gives a
     * copy of it to Android as a session to [commit]. Throws [UpdateFailure]. [alive] throws to
     * stop.
     */
    fun prepare(apk: File, version: String, digest: String, alive: () -> Unit): Int

    fun commit(session: Int)

    /** Takes back a session that was not installed. One that is gone already is fine. */
    fun abandon(session: Int)
}

/** Downloads, checks and installs one version at a time. Call it on the main thread. */
internal class UpdateInstall(
    private val scope: CoroutineScope,
    private val files: ReleaseFiles,
    private val phone: PackageInstalls,
    private val store: () -> SharedPreferences,
    private val waiting: () -> InstallState.Waiting?,
) {
    var state by mutableStateOf<InstallState>(InstallState.Idle)
        private set

    /** Whether the app may close at any moment, so that nothing new should begin. */
    val closing
        get() = state is InstallState.Installing || state is InstallState.Confirming

    val active
        get() = state !is InstallState.Idle && state !is InstallState.Failed

    private var wanted: String? = null
    private var session: Int? = null
    private var job: Job? = null
    private var asked: InstallState.Confirming? = null
    private var answers = Channel<InstallAnswer>(Channel.UNLIMITED)

    /** Cleans up after an attempt that the end of the app cut short. */
    suspend fun recover(offered: Boolean) {
        val found = withContext(Dispatchers.IO) { phone.clean() }
        if (found && offered && state is InstallState.Idle)
            state = InstallState.Failed(UpdateProblem.INTERRUPTED)
    }

    fun start(version: String) {
        if (active) return
        wanted = version
        if (phone.allowed()) run(version) else state = InstallState.Permission
    }

    /** Opens Android's settings with [open], which says whether it could. */
    fun allow(open: () -> Boolean) {
        val version = wanted ?: return
        if (state !is InstallState.Permission) return
        scope.launch {
            // Android may end the app when the permission changes.
            withContext(Dispatchers.IO) {
                store().edit(commit = true) { putString(ALLOWING, version) }
            }
            if (!open()) {
                forget()
                if (state is InstallState.Permission)
                    state = InstallState.Failed(UpdateProblem.REFUSED)
            }
        }
    }

    private suspend fun forget() =
        withContext(Dispatchers.IO) { store().edit(commit = true) { remove(ALLOWING) } }

    /** Goes on when the person comes back from Android's settings. */
    suspend fun returned(offered: (String) -> Boolean) {
        val version = withContext(Dispatchers.IO) { store().getString(ALLOWING, null) } ?: return
        forget()
        if (active && state !is InstallState.Permission) return
        when {
            !offered(version) -> state = InstallState.Idle
            phone.allowed() -> run(version)
            else -> state = InstallState.Failed(UpdateProblem.REFUSED)
        }
    }

    /** Stops the attempt. Once Android is installing without a question, nothing can. */
    fun cancel() {
        if (state is InstallState.Installing) return
        if (active && state !is InstallState.Permission) {
            job?.cancel()
            state = InstallState.Failed(UpdateProblem.CANCELLED)
        } else state = InstallState.Idle
    }

    /** The question to show by itself: each one once. */
    fun question(): Intent? {
        val confirming = state as? InstallState.Confirming ?: return null
        if (asked === confirming) return null
        asked = confirming
        return confirming.request
    }

    fun answered(from: Int, answer: InstallAnswer) {
        if (from == session) answers.trySend(answer)
    }

    private fun run(version: String) {
        val previous = job
        state = InstallState.Downloading(0, null)
        job = scope.launch {
            previous?.join()
            try {
                attempt(version)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                ensureActive()
                state = InstallState.Failed(problem(failure))
            }
        }
    }

    private suspend fun attempt(version: String) {
        val file = withContext(Dispatchers.IO) { phone.file() }
        var finished = false
        try {
            quiet()
            state = InstallState.Downloading(0, null)
            val digest = files.digest(version)
            download(version, file)
            state = InstallState.Verifying
            withContext(Dispatchers.IO) {
                session = phone.prepare(file, version, digest) { ensureActive() }
                file.delete()
            }
            quiet()
            install(checkNotNull(session))
            finished = true
        } finally {
            withContext(NonCancellable + Dispatchers.IO) {
                file.delete()
                if (!finished) session?.let(phone::abandon)
            }
            session = null
        }
    }

    private suspend fun quiet() {
        while (true) {
            val reason = waiting() ?: return
            state = reason
            snapshotFlow(waiting).first { it != reason }
        }
    }

    private suspend fun download(version: String, file: File) = coroutineScope {
        val progress = MutableStateFlow(InstallState.Downloading(0, null))
        val shown = launch { progress.collect { state = it } }
        withContext(Dispatchers.IO) {
            saving { file.outputStream() }
                .use { output ->
                    var begun = false
                    val download =
                        object : Download {
                            override fun begin(total: Long?) {
                                begun = true
                                progress.value = InstallState.Downloading(0, total)
                                if (total != null) phone.reserve(file, total)
                            }

                            override fun receive(bytes: ByteArray, count: Int) {
                                saving { output.write(bytes, 0, count) }
                                progress.value =
                                    progress.value.run { copy(received = received + count) }
                            }
                        }
                    try {
                        files.apk(version, download)
                    } catch (failure: IOException) {
                        if (!begun || failure is UpdateFailure || failure is Unreadable)
                            throw failure
                        throw UpdateFailure(UpdateProblem.CUT_OFF)
                    }
                    saving { output.fd.sync() }
                }
        }
        shown.cancel()
    }

    private suspend fun install(session: Int) {
        answers = Channel(Channel.UNLIMITED)
        state = InstallState.Installing
        withContext(Dispatchers.IO) { phone.commit(session) }
        for (answer in answers) {
            when (answer) {
                is InstallAnswer.Confirm -> state = InstallState.Confirming(answer.request)
                is InstallAnswer.Refused -> throw UpdateFailure(answer.problem)
                is InstallAnswer.Installed -> {
                    state = InstallState.Installing
                    return
                }
            }
        }
    }

    private companion object {
        const val ALLOWING = "allowing"
    }
}

/** Runs [write] on the phone's storage, and tells a full one from any other trouble. */
internal fun <T> saving(write: () -> T): T =
    try {
        write()
    } catch (failure: UpdateFailure) {
        throw failure
    } catch (failure: IOException) {
        throw UpdateFailure(if (failure.isFull()) UpdateProblem.SPACE else UpdateProblem.FAILED)
    }

private fun problem(failure: Exception) =
    when (failure) {
        is UpdateFailure -> failure.problem
        is Unsigned -> UpdateProblem.UNSIGNED
        is Unreadable -> UpdateProblem.UNREADABLE
        is EOFException -> UpdateProblem.CUT_OFF
        is IOException -> UpdateProblem.OFFLINE
        else -> UpdateProblem.FAILED
    }
