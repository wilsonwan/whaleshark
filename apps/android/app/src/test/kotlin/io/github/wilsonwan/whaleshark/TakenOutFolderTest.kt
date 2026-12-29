package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import org.junit.Test

class TakenOutFolderTest : ComputersFixture() {
    @Test
    fun anotherComputerGetsItsOnlyFolderAfterTheFirstWasTakenOut() = runTest {
        computers(
            "laptop" to listOf(FakeMachine.project("a", "Atlas", "/code/atlas")),
            "office" to listOf(FakeMachine.project("n", "Notes", "/notes")),
        ) {
            missions()
        }
        for (name in listOf("place-MISSIONS", "project-new", "project-folder-out-a")) press(name)
        tag("project-folder-a").assertDoesNotExist()
        press("project-computer")
        press("project-on-office")
        tag("project-folder-n").assertExists()
        press("project-computer")
        press("project-on-laptop")
        tag("project-folder-a").assertExists()
    }
}
