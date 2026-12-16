package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel
import org.junit.Assert.*
import org.junit.Test

class ModelSectionsTest {
    private fun row(name: String, provider: String? = null, description: String? = null) =
        AgentModel("$provider/$name", name, description, false, emptyList(), null, provider)

    private fun List<AgentModel>.shown() = map { listOfNotNull(it.name, it.provider) }

    @Test
    fun sectionsFollowTheListingAndModelsWithoutAProviderComeFirst() {
        val sections =
            modelSections(
                listOf(row("B1", "Beta"), row("A1", "Alpha"), row("B2", "Beta"), row("Own"))
            )
        assertEquals(
            listOf(null to listOf("Own"), "Beta" to listOf("B1", "B2"), "Alpha" to listOf("A1")),
            sections?.map { (provider, models) -> provider to models.map { it.name } },
        )
    }

    @Test
    fun oneProviderOrNoneMakesNoSections() {
        assertNull(modelSections(emptyList()))
        assertNull(modelSections(listOf(row("A"), row("B"))))
        assertNull(modelSections(listOf(row("A", "Alpha"), row("B", "Alpha"), row("C"))))
    }

    @Test
    fun aMatchInTheNameComesBeforeOneInTheProvider() {
        val rows =
            listOf(
                row("Nine", "Northwind"),
                row("Great North", "One"),
                row("North 5", "One"),
                row("North", "Two"),
            )
        assertEquals(
            listOf(
                listOf("North", "Two"),
                listOf("North 5", "One"),
                listOf("Great North", "One"),
                listOf("Nine", "Northwind"),
            ),
            searchModels(rows, " NORTH ").shown(),
        )
    }

    @Test
    fun theWordsOfASearchCanBeSharedBetweenTheNameAndTheProvider() {
        val rows = listOf(row("North 5", "One"), row("North 5", "Two"), row("Nine", "Two"))
        assertEquals(listOf(listOf("North 5", "Two")), searchModels(rows, "north  two").shown())
        assertTrue(searchModels(rows, "north three").isEmpty())
        assertEquals(rows, searchModels(rows, " "))
    }

    @Test
    fun aDescriptionThatOnlyNamesTheProviderIsLeftOut() {
        assertNull(row("A", "Alpha", "Provider: alpha").ownDescription)
        assertEquals("Provider: alpha", row("A", null, "Provider: alpha").ownDescription)
        assertEquals("Provider: a b", row("A", "Alpha", "Provider: a b").ownDescription)
    }
}
