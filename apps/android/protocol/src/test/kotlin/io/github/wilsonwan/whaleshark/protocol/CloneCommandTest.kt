package io.github.wilsonwan.whaleshark.protocol

import org.junit.Assert.assertEquals
import org.junit.Test

class CloneCommandTest {
    @Test
    fun aCloneCommandNamesWhatItNamesInEveryOtherApp() {
        for (example in ExportedExamples.root.objects("cloneCommands")) assertEquals(
            example.str("says"),
            example.str("names"),
            withoutCloneCommand(example.str("text")),
        )
    }
}
