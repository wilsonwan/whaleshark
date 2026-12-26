package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.content.SharedPreferences
import androidx.compose.runtime.mutableStateMapOf
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import java.io.IOException
import java.io.OutputStream
import kotlin.time.TimeSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal sealed interface BuildStage {
    /** Without a connection it is not [moving], and goes on by itself. */
    data class Downloading(val received: Long, val moving: Boolean) : BuildStage

    data object Installing : BuildStage

    /** Android wants the person to confirm, with [request]. */
    class Confirming(val request: Intent) : BuildStage

    data class Failed(val message: String) : BuildStage
}

internal sealed interface BuildAnswer {
    class Confirm(val request: Intent) : BuildAnswer

    data object Installed : BuildAnswer

    data object Cancelled : BuildAnswer

    class Refused(val message: String) : BuildAnswer
}

/** An app of a build that is on this phone. The way to [open] it is null when it has no page. */
internal class InstalledBuild(val open: Intent?)

internal class BuildFailure(message: String) : IOException(message)

/** The phone's side of installing builds. Its functions block, for a background thread. */
internal interface AppInstalls {
    /** The id of this very app, which Android closes when it installs a build of it. */
    val itself: String

    /** Removes what an earlier run of the app left behind. */
    fun clean()

    /** Begins an installation of [build], and gives its number. Throws [BuildFailure]. */
    fun begin(build: ItemContent.Build): Int

    /** Takes the file. Its end closes the stream. */
    fun write(session: Int, size: Long): OutputStream

    /** Hands it to Android, which answers later. */
    fun commit(session: Int)

    /** Takes back what was not installed. One that is gone already is fine. */
    fun abandon(session: Int)

    /** When [app] was last installed here, or null when it is not. */
    fun installedAt(app: String): Long?

    fun opener(app: String): Intent?
}

/** Brings builds to this phone and gives them to Android's own installer. */
internal class BuildInstalls(
    private val scope: CoroutineScope,
    private val phone: AppInstalls,
    private val clock: TimeSource = TimeSource.Monotonic,
    private val store: () -> SharedPreferences,
) {
    /** How far each build is that is on its way or failed, by its id. */
    val stages = mutableStateMapOf<String, BuildStage>()

    private val jobs = mutableMapOf<String, Job>()
    private val answers = mutableMapOf<Int, Channel<BuildAnswer>>()
    private var asked = emptySet<BuildStage.Confirming>()
    private val replacing = mutableSetOf<Int>()
    private val cleaned = scope.launch {
        withContext(Dispatchers.IO) {
            phone.clean()
            settle()
        }
    }

    /** Whether Android may close the app at any moment to install a build of it. */
    val closing
        get() = replacing.isNotEmpty()

    fun replacesThisApp(build: ItemContent.Build) = build.app == phone.itself

    fun start(machine: MachineSessions, build: ItemContent.Build) {
        val previous = jobs[build.build]
        if (previous?.isActive == true) return
        jobs[build.build] = scope.launch {
            previous?.join()
            stages[build.build] = BuildStage.Downloading(0, moving = true)
            try {
                cleaned.join()
                bring(machine, build)
                stages.remove(build.build)
            } catch (cancelled: CancellationException) {
                stages.remove(build.build)
                throw cancelled
            } catch (failure: BuildFailure) {
                stages[build.build] = BuildStage.Failed(failure.message.orEmpty())
            } catch (_: RuntimeException) {
                stages[build.build] = BuildStage.Failed(NOT_STORED)
            }
        }
    }

    fun cancel(build: String) {
        jobs[build]?.cancel()
    }

    /** Forgets why [build] could not be installed. */
    fun dismiss(build: String) {
        if (stages[build] is BuildStage.Failed) stages.remove(build)
    }

    fun answered(session: Int, answer: BuildAnswer) {
        answers[session]?.trySend(answer)
    }

    /** A question of Android to show by itself: each one once. */
    fun question(): Intent? {
        val open = stages.values.filterIsInstance<BuildStage.Confirming>()
        val next = open.firstOrNull { it !in asked }
        asked = open.filterTo(HashSet()) { it in asked || it === next }
        return next?.request
    }

    /** The app of [build] when this very build is the one on this phone. */
    suspend fun installed(build: ItemContent.Build): InstalledBuild? {
        cleaned.join()
        return withContext(Dispatchers.IO) {
            val at = phone.installedAt(build.app) ?: return@withContext null
            val known = store().getString(build.app, null)
            if (known != note(build.build, at)) null
            else InstalledBuild(if (replacesThisApp(build)) null else phone.opener(build.app))
        }
    }

    private fun note(build: String, at: Long?) = "$build $at"

    /** Notes what Android installed after it closed the app, which got no answer. */
    private fun settle() {
        val notes = store()
        val given = notes.all.filterKeys { it.startsWith(GIVEN) }
        notes.edit(commit = true) {
            for ((key, value) in given) {
                val app = key.removePrefix(GIVEN)
                val build = value.toString().substringBefore(' ')
                val at = phone.installedAt(app)
                if (at != null && value != note(build, at)) putString(app, note(build, at))
                remove(key)
            }
        }
    }

    private suspend fun bring(machine: MachineSessions, build: ItemContent.Build) {
        val session = withContext(Dispatchers.IO) { phone.begin(build) }
        var finished = false
        try {
            withContext(Dispatchers.IO) {
                storing {
                    phone.write(session, build.size).use { output ->
                        download(machine, build, output)
                    }
                }
            }
            install(session, build)
            finished = true
        } finally {
            answers.remove(session)
            replacing.remove(session)
            withContext(NonCancellable + Dispatchers.IO) {
                if (!finished) phone.abandon(session)
                store().edit(commit = true) { remove(GIVEN + build.app) }
            }
        }
    }

    private suspend fun download(
        machine: MachineSessions,
        build: ItemContent.Build,
        output: OutputStream,
    ) {
        val problem =
            machine.readParts(
                build.size,
                clock = clock,
                read = { connection, offset, length ->
                    machine.actions.builds.read(connection, build.build, offset, length)
                },
                progress = { received, moving ->
                    stages[build.build] = BuildStage.Downloading(received, moving)
                },
                take = output::write,
            )
        if (problem != null) throw BuildFailure(problem)
    }

    private suspend fun install(session: Int, build: ItemContent.Build) {
        val heard = Channel<BuildAnswer>(Channel.UNLIMITED)
        answers[session] = heard
        if (replacesThisApp(build)) replacing += session
        stages[build.build] = BuildStage.Installing
        withContext(Dispatchers.IO) {
            store().edit(commit = true) {
                putString(GIVEN + build.app, note(build.build, phone.installedAt(build.app)))
            }
            storing { phone.commit(session) }
        }
        for (answer in heard) when (answer) {
            is BuildAnswer.Confirm -> stages[build.build] = BuildStage.Confirming(answer.request)
            is BuildAnswer.Refused -> throw BuildFailure(answer.message)
            is BuildAnswer.Cancelled -> return
            is BuildAnswer.Installed -> return remember(build)
        }
    }

    private suspend fun remember(build: ItemContent.Build) =
        withContext(Dispatchers.IO) {
            val at = phone.installedAt(build.app) ?: return@withContext
            store().edit(commit = true) { putString(build.app, note(build.build, at)) }
        }

    private inline fun <T> storing(write: () -> T): T =
        try {
            write()
        } catch (failure: BuildFailure) {
            throw failure
        } catch (failure: IOException) {
            throw BuildFailure(if (failure.isFull()) NO_ROOM else NOT_STORED)
        }
}

internal const val NO_ROOM = "There is not enough space on this phone."
private const val GIVEN = "given "
private const val NOT_STORED = "This phone could not store the build. Try again."
