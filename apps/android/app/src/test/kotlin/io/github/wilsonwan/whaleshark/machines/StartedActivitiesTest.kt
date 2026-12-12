package io.github.wilsonwan.whaleshark.machines

import org.junit.Assert.assertEquals
import org.junit.Test

class StartedActivitiesTest {
    private val calls = mutableListOf<String>()
    private val activities = StartedActivities({ calls.add("visible") }, { calls.add("hidden") })

    @Test
    fun theAppIsVisibleFromTheFirstStartToTheLastStop() {
        activities.started()
        activities.started()
        activities.stopped(comesBack = false)
        assertEquals(listOf("visible"), calls)
        activities.stopped(comesBack = false)
        assertEquals(listOf("visible", "hidden"), calls)
        activities.started()
        assertEquals(listOf("visible", "hidden", "visible"), calls)
    }

    @Test
    fun anActivityMadeAgainDoesNotHideTheApp() {
        activities.started()
        activities.stopped(comesBack = true)
        activities.started()
        assertEquals(listOf("visible"), calls)
        activities.stopped(comesBack = false)
        assertEquals(listOf("visible", "hidden"), calls)
    }
}
