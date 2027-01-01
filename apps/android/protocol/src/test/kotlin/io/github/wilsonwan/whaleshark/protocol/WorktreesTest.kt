package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WorktreesTest {
    private val examples =
        ExportedExamples.root.obj("methods").obj("worktrees.bases").objects("result")

    @Test
    fun basesSayWhatIsCheckedOutAndWhatTheServerWouldTake() {
        val (full, empty) = examples.map(SessionMethods.bases::result)
        assertEquals(Checkout("main", "4f2a9c1"), full.current)
        assertEquals(listOf(Base.Local("main"), Base.Local("ws/fix-login")), full.local)
        assertEquals(Base.Remote("origin", "main"), full.default)
        assertTrue(full.offers(Base.Current))
        assertTrue(full.offers(Base.Remote("origin", "release/1.2", fetch = false)))
        assertFalse(full.offers(Base.Local("gone")))
        assertEquals(Checkout(null, null), empty.current)
        assertFalse(empty.offers(Base.Current))
        assertTrue(empty.worktreeByDefault)
        assertTrue(empty.truncated)
    }

    @Test
    fun aWorktreeSaysWhichFolderItsSessionWorksIn() {
        val found = ExportedExamples.root.obj("methods").obj("sessions.worktree").objects("result")
        val folder = "/home/ada/.whaleshark/worktrees/api-2f4c9a1e/ws-fix-login"
        assertEquals(
            listOf(folder, "$folder/services/api"),
            found.map(SessionMethods.worktreeFolder::result),
        )
        val details = worktreeDetails("s").method.result(found.last())
        assertEquals("ws/session", details.branch)
        assertEquals(Base.Remote("origin", "main"), details.base)
        assertEquals("9e8d7c6", details.commit.take(7))
        assertEquals("$folder/services/api", details.sessionFolder)
    }

    @Test
    fun setupMayBeAbsentAndUsesTheSavedSnapshotAndTerminal() {
        val examples =
            ExportedExamples.root.obj("methods").obj("sessions.worktreeSetup").objects("result")
        val method = worktreeSetup("s").method
        assertEquals(null, method.result(examples.first()).setup)
        val raw = examples.last()
        val setup = checkNotNull(method.result(raw).setup)
        assertEquals(WorktreeSetupState.RUNNING, setup.state)
        assertFalse(setup.waitForSetup)
        val waiting = raw.with("setup", raw.obj("setup").with("waitForSetup", JsonPrimitive(true)))
        assertTrue(checkNotNull(method.result(waiting).setup).waitForSetup)
        assertEquals(WorktreeCommand("Prepare", "make prepare"), setup.command)
        assertEquals("term-1", setup.terminal)
        assertEquals(116L, setup.steps.single { it.kind == WorktreeStepKind.CHECKOUT }.elapsedMs)
        for ((key, bad) in listOf("terminal" to "bad id", "state" to "mystery")) {
            assertThrows(JsonReadException::class.java) {
                method.result(raw.with("setup", raw.obj("setup").with(key, bad)))
            }
        }
    }

    @Test
    fun aBaseOfAnUnknownKindIsRefused() {
        val raw = examples.first()
        val other = raw.with("default", buildJsonObject { put("kind", "tag") })
        assertThrows(JsonReadException::class.java) { SessionMethods.bases.result(other) }
        assertThrows(JsonReadException::class.java) {
            SessionMethods.bases.result(raw.with("current", JsonNull))
        }
    }

    @Test
    fun preparationOnlyCarriesTheChoiceAndItsId() {
        val id = "372fe142-b6e4-4701-90d8-2c2ab5450eb0"
        val base = Base.Local("main")
        val prepared = prepareWorktree("p", base, id)
        assertEquals(setOf("project", "base", "preparation"), prepared.params.keys)
        val start = startSession("p", "fake", worktree = base, preparation = id)
        assertEquals(
            buildJsonObject {
                put("base", prepared.params.getValue("base"))
                put("preparation", id)
            },
            start.params["worktree"],
        )
        assertEquals(buildJsonObject { put("preparation", id) }, releaseWorktree(id).params)
    }

    @Test
    fun aStartCarriesTheBaseOfItsWorktree() {
        fun sent(base: Base?) = startSession("p", "fake", worktree = base).params["worktree"]
        assertEquals(null, sent(null))
        assertEquals(
            buildJsonObject { putJsonObject("base") { put("kind", "current") } },
            sent(Base.Current),
        )
        assertEquals(
            buildJsonObject {
                putJsonObject("base") {
                    put("kind", "remote")
                    put("remote", "origin")
                    put("branch", "main")
                    put("fetch", JsonPrimitive(false))
                }
            },
            sent(Base.Remote("origin", "main", fetch = false)),
        )
        assertThrows(IllegalArgumentException::class.java) { sent(Base.Local("x".repeat(256))) }
    }
}
