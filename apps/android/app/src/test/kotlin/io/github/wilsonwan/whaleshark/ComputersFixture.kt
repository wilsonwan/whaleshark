package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*

/** An app with several saved computers. */
abstract class ComputersFixture : ShellFixture() {
    /** The computers by their names, each connected unless it is named in [off]. */
    protected suspend fun TestScope.computers(
        vararg projects: Pair<String, List<JsonObject>>,
        off: Set<String> = emptySet(),
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val fakes = answering(*projects, prepare = prepare)
        for ((name, fake) in fakes) if (name !in off) fake.connect()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                fakes.keys.map { MachineEntry(it, it, "sam", listOf(Address("$it.example", 22))) }
            )
        shell.load()
        settle()
        return fakes
    }

    /** What answers for the computers of these names from now on. None is connected. */
    protected fun TestScope.answering(
        vararg projects: Pair<String, List<JsonObject>>,
        prepare: FakeMachine.() -> Unit = {},
    ): Map<String, FakeMachine> {
        val fakes =
            projects.toMap().mapValues { (_, entities) ->
                FakeMachine(backgroundScope, entities).apply {
                    features = listOf(SHARED_PROJECTS, GITHUB_REPOSITORIES, NEW_FOLDER)
                    folders[null] = folderResult()
                    answers("clones.subscribe") { clonesOf() }
                    answers("clones.cancel") { buildJsonObject {} }
                    answers("projects.repositories") {
                        buildJsonObject { putJsonArray("projects") {} }
                    }
                    answers("forge.repositories") {
                        buildJsonObject {
                            putJsonArray("repositories") {}
                            put("next", null as String?)
                            put("complete", true)
                        }
                    }
                    answers("projects.clone") { buildJsonObject { put("clone", cloneId(1)) } }
                    answers("projects.bring") { buildJsonObject { put("clone", cloneId(2)) } }
                    prepare()
                }
            }
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                machineId = connection.entry.id,
                drafts = app.drafts,
                clock = testScheduler.timeSource,
                toBring = app.toBring,
            )
        }
        return fakes
    }

    protected fun TestScope.settle() =
        repeat(3) {
            testScheduler.runCurrent()
            compose.waitForIdle()
        }

    protected fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    protected fun TestScope.fromMenu(name: String, entry: String) {
        press("menu-$name")
        press(entry)
    }
}
