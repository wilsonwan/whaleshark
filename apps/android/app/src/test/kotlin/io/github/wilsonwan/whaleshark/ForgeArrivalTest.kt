package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ForgeArrivalTest : ComputersFixture() {
    @Test
    fun switchingToRunsDoesNotWaitForPullRequests() = runTest {
        val projects = List(4) { FakeMachine.project("p$it", "Project $it", "/p$it") }
        val fake = computers("a" to projects).getValue("a")
        val held = List(4) { fake.hold("forge.pullRequests") }
        press("place-FORGE")
        assertEquals(4, fake.params("forge.pullRequests").size)
        press("forge-RUNS")
        assertEquals(4, fake.params("forge.runs").size)
        tag("forge-row-1001").assertIsDisplayed()
        held.forEach { it.complete(Unit) }
        press("forge-PULLS")
        tag("forge-row-42").assertIsDisplayed()
    }

    @Test
    fun aFreshRunWinsWhileTheFirstComputerIsSlowAndAfterItFails() = runTest {
        val machines =
            computers("a" to listOf(FakeMachine.project()), "b" to listOf(FakeMachine.project()))
        compose.runOnIdle { app.forge.select(ForgeTab.RUNS) }
        press("place-FORGE")
        val slow = machines.getValue("a")
        val fast = machines.getValue("b")
        val page = fast.forge.example("runs")
        val run =
            page.getValue("items").jsonArray.first().jsonObject.changed {
                put("id", "1001")
                put("title", "Finished build")
                put("status", "completed")
                put("result", "passed")
            }
        fast.forge.enqueue("runs", page.changed { put("items", JsonArray(listOf(run))) })
        val held = slow.hold("forge.runs")
        slow.failNext("forge.runs", "forge_unavailable", "Offline")
        op("forge-refresh")
        settle()
        val row = tag("forge-row-1001")
        val finished = hasContentDescription("Finished build", substring = true)
        row.assert(finished)
        held.complete(Unit)
        settle()
        row.assert(finished)
    }

    @Test
    fun fourSlowProjectsCannotBlockAnotherComputer() = runTest {
        val machines =
            computers(
                "a" to List(5) { FakeMachine.project("p$it", "Project $it", "/p$it") },
                "b" to listOf(FakeMachine.project()),
                "c" to listOf(FakeMachine.project()),
                off = setOf("c"),
            )
        val slow = machines.getValue("a")
        val fast = machines.getValue("b")
        val held = List(4) { slow.hold("forge.runs") }
        compose.runOnIdle { app.forge.select(ForgeTab.RUNS) }
        press("place-FORGE")
        assertEquals(4, slow.params("forge.runs").size)
        assertEquals(1, fast.params("forge.runs").size)
        assertEquals(0, machines.getValue("c").params("forge.runs").size)
        tag("forge-row-1001").assertIsDisplayed()
        held.first().complete(Unit)
        settle()
        assertEquals(5, slow.params("forge.runs").size)
        slow.drop()
        settle()
        tag("forge-row-1001").assertIsEnabled()
    }

    @Test
    fun runsDoNotWaitForAccountsOrOtherProjects() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.project("other", "Other")),
            )
        openList(fake, empty = true)
        flush()
        compose.runOnIdle { app.forge.select(ForgeTab.RUNS) }
        val accounts = List(2) { fake.hold("forge.account") }
        val page = fake.forge.example("runs")
        val row = page.getValue("items").jsonArray.first().jsonObject
        fun answer(id: String, title: String) = page.changed {
            put(
                "repository",
                page.getValue("repository").jsonObject.changed { put("name", "project$id") },
            )
            putJsonArray("items") {
                add(
                    row.changed {
                        put("id", id)
                        put("title", title)
                    }
                )
            }
        }
        fake.forge.enqueue(
            "runs",
            answer("1002", "Test the build"),
            answer("1001", "Check the changes"),
        )
        val slow = fake.hold("forge.runs")
        val fast = fake.hold("forge.runs")
        tap("place-FORGE")
        flush()
        assertEquals(0, fake.params("forge.account").size)
        assertEquals(2, fake.params("forge.runs").size)
        testScheduler.advanceTimeBy(100)
        fast.complete(Unit)
        settle()
        val first = tag("forge-row-1001")
        first.assertIsDisplayed()
        tag("forge-row-1002").assertDoesNotExist()
        val top = first.getUnclippedBoundsInRoot().top
        first.performTouchInput { down(center) }
        testScheduler.advanceTimeBy(2900)
        accounts.forEach { it.complete(Unit) }
        testScheduler.advanceTimeBy(2000)
        slow.complete(Unit)
        settle()
        assertEquals(top, first.getUnclippedBoundsInRoot().top)
        tag("forge-row-1002").assertDoesNotExist()
        first.performTouchInput { cancel() }
        settle()
        tag("forge-row-1002").assertIsDisplayed()
        first.assertIsDisplayed()
        assertEquals(2, fake.params("forge.runs").size)
    }

    @Test
    fun askingForAnotherPageDoesNotMakeTheFirstPageOld() = runTest {
        val fake = openList()
        val page = fake.forge.example("runs")
        val first = page.getValue("items").jsonArray.first().jsonObject
        val id = first.getValue("id").jsonPrimitive.content
        fake.forge.enqueue("runs", page.changed { put("next", "later") })
        compose.runOnIdle { app.forge.select(ForgeTab.RUNS) }
        press("place-FORGE")
        val held = fake.hold("forge.runs")
        press("forge-more")
        tag("forge-row-$id")
            .assert(!hasContentDescription("Showing previous data", substring = true))
        assertEquals(JsonPrimitive("later"), fake.params("forge.runs").last()["cursor"])
        held.complete(Unit)
        settle()
    }

    @Test
    fun keptRunsAreMarkedUntilReplaced() = runTest {
        val fake = openList()
        compose.runOnIdle { app.forge.select(ForgeTab.RUNS) }
        press("place-FORGE")
        val first = tag("forge-row-1001")
        first.assertIsDisplayed()
        press("forge-ISSUES")
        press("forge-RUNS")
        first.assertIsDisplayed()
        assertEquals(1, fake.params("forge.runs").size)
        val held = fake.hold("forge.runs")
        op("forge-refresh")
        settle()
        val old = hasContentDescription("Showing previous data", substring = true)
        first.assert(old)
        val line = compose.onAllNodesWithTag("forge-line", useUnmergedTree = true).onFirst()
        line.assertTextContains("Showing previous data", substring = true)
        held.complete(Unit)
        settle()
        first.assert(!old)
        line.assert(!hasText("Showing previous data", substring = true))
        fake.failNext("forge.runs", "unknown_method", "Not available")
        op("forge-refresh")
        settle()
        first.assert(old)
        op("forge-refresh")
        settle()
        first.assert(!old)
        fake.drop()
        settle()
        first.assert(old).assertIsNotEnabled()
    }
}
