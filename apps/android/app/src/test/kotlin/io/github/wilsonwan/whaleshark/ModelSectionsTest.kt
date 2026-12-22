package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel
import org.junit.Assert.*
import org.junit.Test

class ModelSectionsTest {
    private fun row(name: String, provider: String? = null, description: String? = null) =
        AgentModel("$provider/$name", name, description, false, emptyList(), null, provider)

    private fun search(rows: List<AgentModel>, text: String) =
        searchEveryAgent(rows.map { FoundModel("a", it) }, text, emptyList()).map { (_, model) ->
            listOfNotNull(model.name, model.provider)
        }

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
            search(rows, " NORTH "),
        )
    }

    @Test
    fun theWordsOfASearchCanBeSharedBetweenTheNameAndTheProvider() {
        val rows = listOf(row("North 5", "One"), row("North 5", "Two"), row("Nine", "Two"))
        assertEquals(listOf(listOf("North 5", "Two")), search(rows, "north  two"))
        assertTrue(search(rows, "north three").isEmpty())
    }

    @Test
    fun aSearchOverEveryAgentRanksNameThenProviderThenId() {
        fun model(id: String, name: String, provider: String? = null) =
            AgentModel(id, name, null, false, emptyList(), null, provider)
        val all =
            listOf(
                FoundModel("a", model("north-1", "Zero")),
                FoundModel("a", model("2", "Nine", "Northwind")),
                FoundModel("b", model("3", "Great North")),
                FoundModel("b", model("4", "North 5")),
                FoundModel("c", model("5", "North 6")),
                FoundModel("c", model("6", "North")),
                FoundModel("c", model("7", "Other")),
            )
        fun found(text: String, vararg favoured: Int) =
            searchEveryAgent(all, text, favoured.map { all[it].ref }).map(all::indexOf)
        assertEquals(listOf(5, 3, 4, 2, 1, 0), found(" NORTH "))
        assertEquals(listOf(5, 4, 3, 2, 1, 0), found("north", 0, 4, 3))
        assertEquals(listOf(1), found("wind nine"))
        assertEquals(emptyList<Int>(), found("north three"))
        assertEquals(emptyList<Int>(), found(" "))
    }

    @Test
    fun aDescriptionThatOnlyNamesTheProviderIsLeftOut() {
        assertNull(row("A", "Alpha", "Provider: alpha").ownDescription)
        assertEquals("Provider: alpha", row("A", null, "Provider: alpha").ownDescription)
        assertEquals("Provider: a b", row("A", "Alpha", "Provider: a b").ownDescription)
    }
}
