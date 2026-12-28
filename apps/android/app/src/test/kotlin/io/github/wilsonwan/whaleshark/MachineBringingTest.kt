package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

private const val ADDRESS = "https://github.com/acme/atlas.git"
private const val KEY = "github.com/acme/atlas"

internal fun cloneId(n: Int) = "0b2c4f1e-6d3a-4c58-9e7f-1a2b3c4d5e%02d".format(n)

internal fun cloneOf(
    url: String,
    id: String,
    state: String = "running",
    project: String? = null,
    code: String? = null,
    message: String? = null,
) = buildJsonObject {
    put("id", id)
    put("url", url)
    put("parent", "/home/projects")
    put("name", "atlas")
    put("phase", "receiving")
    put("percent", 40)
    put("received", null as Long?)
    put("startedAt", 1)
    put("endedAt", if (state == "running") null else 2)
    put("project", project)
    put("code", code)
    put("message", message)
    put("state", state)
}

internal fun clonesOf(vararg clones: JsonObject) = buildJsonObject {
    put("clones", JsonArray(clones.toList()))
}

class MachineBringingTest {
    private lateinit var list: ProjectsToBring
    private val way = BringWay.Address(ADDRESS)
    private var asked = 0

    private suspend fun TestScope.start(
        features: List<String> = listOf(SHARED_PROJECTS, GITHUB_REPOSITORIES)
    ): Pair<FakeMachine, MachineSessions> {
        val dispatcher = StandardTestDispatcher(testScheduler)
        list = ProjectsToBring(io = dispatcher)
        val fake = FakeMachine(backgroundScope, emptyList())
        fake.features = features
        fake.answers("clones.subscribe") { clonesOf() }
        fake.answers("clones.cancel") { buildJsonObject {} }
        fake.answers("projects.bring") { buildJsonObject { put("clone", cloneId(++asked)) } }
        val machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                dispatcher,
                toBring = list,
            )
        return fake to machine
    }

    private suspend fun TestScope.tell(fake: FakeMachine, vararg clones: JsonObject) {
        fake.emit(Event(CLONES_CHANGED, clonesOf(*clones)))
        testScheduler.runCurrent()
    }

    @Test
    fun itWaitsForItsComputerAsksOnceAndEndsWhenTheProjectIsThere() = runTest {
        val (fake, _) = start()
        list.bring(listOf("office", "laptop"), "Atlas", way)
        testScheduler.runCurrent()
        assertEquals(0, asked)
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(ADDRESS), fake.params("projects.bring").single()["address"])
        tell(fake, cloneOf(ADDRESS, cloneId(1)))
        assertEquals(2, list.all.value.size)
        fake.change(FakeMachine.project(sharedKey = KEY, address = ADDRESS))
        testScheduler.runCurrent()
        assertEquals(listOf("laptop"), list.all.value.map { it.machine })
        assertEquals(1, asked)
    }

    @Test
    fun aProjectThatIsThereAlreadyIsNotAskedFor() = runTest {
        val (fake, _) = start()
        fake.connect()
        fake.change(FakeMachine.project(sharedKey = KEY))
        testScheduler.runCurrent()
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        assertTrue(list.all.value.isEmpty())
        assertEquals(0, asked)
    }

    @Test
    fun aFailedCloneStopsItUntilThePersonTriesAgain() = runTest {
        val (fake, machine) = start()
        fake.connect()
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        tell(fake, cloneOf(ADDRESS, cloneId(1)))
        val failed =
            cloneOf(
                ADDRESS,
                cloneId(1),
                "failed",
                code = "authentication_failed",
                message = "Sign in to GitHub first.",
            )
        tell(fake, failed)
        val entry = list.all.value.single()
        assertEquals(
            BringFailure("Sign in to GitHub first.", "authentication_failed"),
            entry.failure,
        )
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(1, asked)
        machine.bringing.again(entry)
        testScheduler.runCurrent()
        assertEquals(2, asked)
        assertTrue(machine.clones.open.isEmpty())
        machine.bringing.giveUp(list.all.value.single())
        assertTrue(list.all.value.isEmpty())
    }

    @Test
    fun aLostReplyIsAskedAgainOnTheNextConnection() = runTest {
        val (fake, _) = start()
        fake.connect()
        val gate = fake.hold("projects.bring")
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(list.all.value.single().failure)
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(2, fake.params("projects.bring").size)
        assertNull(list.all.value.single().failure)
    }

    @Test
    fun withTooManyClonesItWaitsForOneToEnd() = runTest {
        val (fake, _) = start()
        fake.connect()
        testScheduler.runCurrent()
        val others =
            listOf("a", "b").mapIndexed { i, name ->
                cloneOf("https://github.com/acme/$name.git", cloneId(50 + i))
            }
        tell(fake, *others.toTypedArray())
        fake.failNext("projects.bring", ErrorCodes.TOO_MANY_CLONES, "Two run already.")
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        assertNull(list.all.value.single().failure)
        assertEquals(1, fake.params("projects.bring").size)
        tell(fake, others.first())
        assertEquals(2, fake.params("projects.bring").size)
    }

    @Test
    fun aCloneThatEndsBeforeTheRefusalIsReadDoesNotLeaveItWaiting() = runTest {
        val (fake, _) = start()
        fake.connect()
        testScheduler.runCurrent()
        val others =
            listOf("a", "b").mapIndexed { i, name ->
                cloneOf("https://github.com/acme/$name.git", cloneId(50 + i))
            }
        tell(fake, *others.toTypedArray())
        fake.failNext("projects.bring", ErrorCodes.TOO_MANY_CLONES, "Two run already.")
        val refusal = fake.hold("projects.bring")
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        tell(fake, others.first())
        assertEquals(1, fake.params("projects.bring").size)
        refusal.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, fake.params("projects.bring").size)
    }

    @Test
    fun aRefusalWithNoNewsOfTheClonesIsNotAskedAgainAtOnce() = runTest {
        val (fake, _) = start()
        fake.connect()
        testScheduler.runCurrent()
        tell(fake, cloneOf("https://github.com/acme/a.git", cloneId(50)))
        fake.failNext("projects.bring", ErrorCodes.TOO_MANY_CLONES, "Two run already.")
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        assertEquals(1, fake.params("projects.bring").size)
    }

    @Test
    fun givingUpCancelsTheCloneThatRunsForIt() = runTest {
        val (fake, machine) = start()
        fake.connect()
        list.bring(listOf("office"), "Atlas", way)
        testScheduler.runCurrent()
        tell(fake, cloneOf(ADDRESS, cloneId(1)))
        machine.bringing.giveUp(list.all.value.single())
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(cloneId(1)), fake.params("clones.cancel").single()["clone"])
        assertTrue(list.all.value.isEmpty())
    }

    @Test
    fun anEarlierServerClonesWhatItHasNotFromGitHubAndSaysWhatNeedsAnUpdate() = runTest {
        val (fake, _) = start(listOf(GITHUB_REPOSITORIES))
        fake.answers("projects.repositories") {
            buildJsonObject { put("projects", JsonArray(emptyList())) }
        }
        fake.answers("projects.clone") { buildJsonObject { put("clone", cloneId(9)) } }
        fake.connect()
        list.bring(listOf("office"), "Atlas", way)
        list.bring(listOf("office"), "notes", BringWay.Folder("notes"))
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(ADDRESS), fake.params("projects.clone").single()["url"])
        assertEquals(
            "The server there needs an update before it can add notes.",
            list.all.value.single { it.name == "notes" }.failure?.message,
        )
        assertTrue(fake.params("projects.bring").isEmpty())
    }
}
