package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

class ShortListTest {
    private fun ref(name: String) = ModelRef(name.substringBefore('/'), name.substringAfter('/'))

    private fun refs(vararg names: String) = names.map(::ref)

    private fun order(
        current: String?,
        starred: List<ModelRef> = emptyList(),
        recent: List<ModelRef> = emptyList(),
        others: List<ModelRef> = emptyList(),
        gone: List<ModelRef> = emptyList(),
    ) = shortList(ShortListBasis(current?.let(::ref), starred, recent), others) { it !in gone }

    @Test
    fun theCurrentModelComesFirstThenStarsThenTheLastUsedWithoutDoubles() {
        assertEquals(
            refs("a/1", "b/2", "c/3", "a/4"),
            order(
                "a/1",
                starred = refs("b/2", "a/1"),
                recent = refs("b/2", "c/3", "a/1", "a/4", "a/5"),
            ),
        )
    }

    @Test
    fun starsMayTakeTheListUpToSixAndTheLastUsedOnlyFillFour() {
        val stars = refs("b/1", "b/2", "b/3", "b/4", "b/5", "b/6")
        val recent = refs("c/1", "c/2")
        assertEquals(refs("a/1") + stars.take(3), order("a/1", stars.take(3), recent))
        assertEquals(refs("a/1") + stars.take(4), order("a/1", stars.take(4), recent))
        assertEquals(refs("a/1") + stars.take(5), order("a/1", stars, recent))
        assertEquals(stars.take(5), order(null, stars.take(5), recent))
    }

    @Test
    fun aShortListIsFilledWithTheModelsOfTheCurrentAgent() {
        val others = refs("a/1", "a/2", "a/3", "a/4", "a/5")
        assertEquals(
            refs("a/1", "b/1", "a/2", "a/3"),
            order("a/1", recent = refs("b/1"), others = others),
        )
        assertEquals(refs("a/1", "a/2"), order("a/1", others = others.take(2)))
        assertEquals(emptyList<ModelRef>(), order(null))
    }

    @Test
    fun modelsThatAreGoneAreLeftOutButNotTheCurrentOne() {
        assertEquals(
            refs("a/1", "a/2"),
            order(
                "a/1",
                starred = refs("b/1", "a/2"),
                recent = refs("c/1"),
                gone = refs("a/1", "b/1", "c/1"),
            ),
        )
    }

    private lateinit var owner: MachineSessions

    private suspend fun TestScope.choices(
        choice: ModelChoice,
        starred: List<FavoriteModel> = emptyList(),
        starting: Boolean = false,
        preferences: Map<String, AgentPreference> = emptyMap(),
        setup: FakeMachine.() -> Unit = {},
    ): AgentChoices {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), conversation()),
                agents =
                    catalogue(
                        capable("fake", "models"),
                        capable("next", "models"),
                        agentEntry("out", state = "signed-out"),
                    ),
            )
        fake.models["fake"] = fullList
        fake.models["next"] =
            listing(model("d", "low", "high", default = true, level = "low"), model("e"))
        fake.setup()
        fake.connect()
        owner =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        owner.selected.value = "s"
        testScheduler.runCurrent()
        val connection = checkNotNull(owner.connection)
        owner.models.readAlso(setOf("next"))
        testScheduler.runCurrent()
        return AgentChoices(
            owner.models,
            connection,
            owner.agents.agent(connection, "fake"),
            "fake",
            choice,
            mode = null,
            busy = false,
            modeBusy = false,
            failure = null,
            chooseModel = {},
            chooseMode = {},
            agents = owner.agents.cached,
            starting = starting,
            stars =
                object : Stars {
                    override val models = starred
                    override val failure = null

                    override fun toggle(favorite: FavoriteModel) = Unit
                },
            preferences = preferences,
        )
    }

    private fun AgentChoices.listed(vararg recent: String): List<ModelRef> {
        val used = recent.map { ref(it).let { ref -> UsedModel(ref.agent, ref.model!!, "") } }
        return shortList(shortListBasis(current(Running(this)), used))
    }

    private fun star(name: String) = ref(name).let { FavoriteModel(it.agent, it.model!!, "") }

    @Test
    fun starsAndUsedModelsOfAnAgentThatCannotRunOrWasTurnedOffAreLeftOut() = runTest {
        val stars = listOf(star("out/x"), star("next/d"), star("next/gone"))
        val on = choices(ModelChoice("b"), stars)
        assertEquals(refs("fake/b", "next/d", "next/e", "fake/a"), on.listed("out/y", "next/e"))
        val off =
            choices(
                ModelChoice("b"),
                stars,
                preferences = mapOf("next" to AgentPreference(off = true)),
            )
        assertEquals(refs("fake/b", "fake/a", "fake/c"), off.listed("next/e"))
    }

    @Test
    fun theCurrentModelStaysWhenItsAgentNoLongerOffersIt() = runTest {
        val gone = choices(ModelChoice("old", "high"))
        assertEquals(refs("fake/old", "fake/a", "fake/b", "fake/c"), gone.listed())
    }

    @Test
    fun aHiddenModelIsShownOnlyWithAStar() = runTest {
        val hidden = mapOf("fake" to AgentPreference(hidden = listOf("b", "c")))
        assertEquals(
            refs("fake/a"),
            choices(ModelChoice("a"), preferences = hidden).listed("fake/b"),
        )
        assertEquals(
            refs("fake/a", "fake/b"),
            choices(ModelChoice("a"), listOf(star("fake/b")), preferences = hidden).listed(),
        )
    }

    @Test
    fun aRowNamesTheLevelItsModelWouldStartWith() = runTest {
        fun AgentChoices.level(name: String): String? {
            val ref = ref(name)
            val model = modelsOf(ref.agent)!!.first { it.id == ref.model }
            return startLevel(ref.agent, model)?.name
        }
        val running = choices(ModelChoice("a", "high"))
        assertEquals("Think high", running.level("fake/b"))
        assertNull(running.level("fake/c"))
        assertEquals("Think low", running.level("next/d"))
        assertNull(choices(ModelChoice("a", "high"), starting = true).level("fake/b"))
    }

    @Test
    fun theSheetReadsAKnownListAgainEachTimeItOpensAndKeepsItMeanwhile() = runTest {
        lateinit var fake: FakeMachine
        choices(ModelChoice("a")) { fake = this }
        val reads = fake.params("agents.models").size
        val connection = checkNotNull(owner.connection)
        val held = List(2) { fake.hold("agents.models") }
        owner.models.readAlso(emptySet())
        owner.models.readAlso(setOf("fake"))
        testScheduler.runCurrent()
        assertEquals(reads + 1, fake.params("agents.models").size)
        assertNotNull(owner.models.offered(connection, "fake"))
        held.forEach { it.complete(Unit) }
        testScheduler.runCurrent()
        owner.models.readAlso(emptySet())
        owner.models.readAlso(setOf("next"))
        testScheduler.runCurrent()
        assertEquals(reads + 2, fake.params("agents.models").size)
    }

    @Test
    fun theLineAboutFastModeFollowsHowTheAgentCharges() {
        assertEquals("Quicker answers, uses more of your limit", fastModeLine("codex"))
        assertEquals("Quicker answers, paid from usage credits", fastModeLine("claudecode"))
        assertEquals("Quicker answers, costs more", fastModeLine("other"))
    }
}
