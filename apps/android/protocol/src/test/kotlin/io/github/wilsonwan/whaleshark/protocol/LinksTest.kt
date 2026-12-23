package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class LinksTest {
    private fun json(text: String) = Json.parseToJsonElement(text).jsonObject

    private val repository =
        """{"forge":"github","host":"github.com","owner":"acme","name":"shop-web"}"""
    private val key =
        LinkKey(LinkedKind.PULL, LinkRepository("github", "github.com", "acme", "shop-web"), 216)
    private val pull =
        json(
            """{"repository":$repository,"number":216,"url":null,"title":"Add the page",
            "linkedBy":"later-word","linkedAt":1,"checkedAt":2,"state":"open","head":"a","base":"main",
            "urgency":"failed","checks":{"summary":"failed",
            "counts":{"passed":1,"failed":2,"pending":3,"skipped":4}},"conflict":null,"review":null,
            "reviewRequested":false,"ready":false,"stack":{"id":"s","position":2,"size":3},
            "watch":{"state":"on","reason":null,"until":null,"wakes":0,"on":true,"by":"agent",
            "since":5,"lastWakeAt":null,"pending":0},"main":true}"""
        )
    private val issue =
        json(
            """{"repository":$repository,"number":206,"url":"https://github.com/acme/shop-web/issues/206",
            "title":"Codes vanish","linkedBy":"person","linkedAt":1,"checkedAt":2,"state":"open"}"""
        )
    private val stack =
        json("""{"id":"s","repository":$repository,"base":"main","size":3,"pulls":[213,216]}""")

    private fun links(
        pulls: List<JsonObject> = listOf(pull),
        issues: List<JsonObject> = listOf(issue),
        stacks: List<JsonObject> = listOf(stack),
    ) = buildJsonObject {
        put("pulls", JsonArray(pulls))
        put("issues", JsonArray(issues))
        put("stacks", JsonArray(stacks))
    }

    private fun JsonObject.with(key: String, value: String) =
        JsonObject(this + (key to Json.parseToJsonElement(value)))

    private fun rejects(block: () -> Unit) {
        assertThrows(JsonReadException::class.java, block)
    }

    private fun summary(text: String) = readLinkSummary(Fields(json(text), "links"))

    @Test
    fun aSummaryKeepsItsCountsWithAWordItDoesNotKnow() {
        for (state in LinkState.entries) assertEquals(
            LinkSummary(3, 2, state),
            summary("""{"pulls":3,"issues":2,"state":"${state.wire}"}"""),
        )
        for (state in listOf("null", "\"later\"")) assertEquals(
            LinkSummary(3, 2, null),
            summary("""{"pulls":3,"issues":2,"state":$state}"""),
        )
        assertEquals(
            LinkSummary(3, 2, LinkState.OPEN, ready = true),
            summary("""{"pulls":3,"issues":2,"state":"open","ready":true}"""),
        )
        rejects { summary("""{"pulls":-1,"issues":2,"state":null}""") }
        rejects { summary("""{"pulls":1,"issues":2}""") }
    }

    @Test
    fun theSessionHasLinksOnlyWhenTheServerSendsThem() {
        val session =
            json(
                """{"project":"p","agent":"claude","title":"","state":"idle","created":1,
                "lastActivity":1,"request":null}"""
            )
        fun read(raw: JsonObject) = readSession(Fields(raw, "data")).links
        assertNull(read(session))
        assertNull(read(session.with("links", "null")))
        assertEquals(
            LinkSummary(0, 1, null),
            read(session.with("links", """{"pulls":0,"issues":1,"state":null}""")),
        )
    }

    @Test
    fun aListReadsPullsIssuesAndStacks() {
        val read = SessionLinks.list.result(links())
        val link = read.pulls.single()
        assertEquals(key, link.key)
        assertNull(link.url)
        assertEquals("later-word", link.linkedBy)
        assertEquals(LinkState.FAILED, link.urgency)
        assertEquals(LinkChecks("failed", CheckCounts(1, 2, 3, 4)), link.checks)
        assertEquals(StackPlace("s", 2, 3), link.stack)
        assertEquals("on", link.watch?.summary?.state)
        assertNull(link.conflict)
        assertEquals(key.copy(kind = LinkedKind.ISSUE, number = 206), read.issues.single().key)
        assertEquals(
            LinkStack("s", key.repository, "main", 3, listOf(213, 216)),
            read.stacks.single(),
        )
        assertEquals(50, SessionLinks.list.result(links(List(50) { pull })).pulls.size)
    }

    @Test
    fun openWordsAreReadAndMissingFieldsAreNot() {
        fun read(raw: JsonObject) = SessionLinks.list.result(links(listOf(raw))).pulls.single()
        assertNull(read(pull.with("urgency", "\"later\"")).urgency)
        assertEquals("later", read(pull.with("review", "\"later\"")).review)
        assertEquals(UNKNOWN_WORD, read(pull.with("state", "\"later\"")).state)
        assertNull(read(pull.with("stack", "null").with("watch", "null")).stack)
        for (name in pull.keys) rejects { read(JsonObject(pull - name)) }
        for (name in issue.keys) rejects {
            SessionLinks.list.result(links(issues = listOf(JsonObject(issue - name))))
        }
        for (name in stack.keys) rejects {
            SessionLinks.list.result(links(stacks = listOf(JsonObject(stack - name))))
        }
        rejects { read(pull.with("number", "0")) }
        rejects { read(pull.with("number", "2147483648")) }
        rejects { SessionLinks.list.result(links(stacks = listOf(stack.with("pulls", "[0]")))) }
    }

    @Test
    fun aRefreshSaysWhichLinksCouldNotBeRead() {
        fun problem(kind: String) =
            """{"kind":"$kind","repository":$repository,"number":216,"code":"gone","message":"No."}"""
        val read =
            SessionLinks.refresh.result(
                links().with("problems", "[${problem("pullRequest")},${problem("later")}]")
            )
        assertEquals(
            listOf(LinkProblem(key, "gone", "No."), LinkProblem(null, "gone", "No.")),
            read.problems,
        )
        rejects { SessionLinks.refresh.result(links()) }
    }

    @Test
    fun changesAnswerWithTheLinks() {
        val added =
            json("""{"added":{"kind":"issue","repository":$repository,"number":206}}""")
                .with("links", links().toString())
        val read = SessionLinks.add.result(added)
        assertEquals(key.copy(kind = LinkedKind.ISSUE, number = 206), read.added)
        assertEquals(1, read.links.pulls.size)
        assertEquals(
            1,
            SessionLinks.remove.result(JsonObject(mapOf("links" to links()))).issues.size,
        )
    }

    @Test
    fun everyExampleOfTheServerIsRead() {
        for (method in with(SessionLinks) { listOf(list, refresh, get, add, remove) }) {
            val examples = ExportedExamples.table("methods").obj(method.name).objects("result")
            assertTrue(examples.isNotEmpty())
            examples.forEach { method.result(it) }
        }
    }

    @Test
    fun callsNameTheLink() {
        val place = """"repository":$repository,"number":216"""
        assertEquals(json("""{"session":"s"}"""), listLinks("s").params)
        assertEquals(json("""{"session":"s"}"""), refreshLinks("s").params)
        assertEquals(json("""{"session":"s","force":true}"""), refreshLinks("s", true).params)
        assertEquals(json("""{"session":"s",$place}"""), getLink("s", key).params)
        assertEquals(
            json("""{"session":"s","kind":"pullRequest",$place}"""),
            removeLink("s", key).params,
        )
        assertEquals(
            json("""{"session":"s",$place}"""),
            addLink("s", LinkTarget.Number(216, key.repository)).params,
        )
        assertEquals(
            json("""{"session":"s","number":7}"""),
            addLink("s", LinkTarget.Number(7)).params,
        )
        assertEquals(
            json("""{"session":"s","url":"https://a.b/c"}"""),
            addLink("s", LinkTarget.Address("https://a.b/c")).params,
        )
        assertThrows(IllegalArgumentException::class.java) { listLinks("") }
        assertThrows(IllegalArgumentException::class.java) { addLink("s", LinkTarget.Number(0)) }
    }

    @Test
    fun oneFieldTakesANumberOrAnAddress() {
        for (text in listOf("216", "#216", " 216\n")) assertEquals(
            LinkTarget.Number(216),
            linkTarget(text),
        )
        val address = "https://github.com/acme/shop-web/pull/216"
        for (text in listOf(address, " $address\n", address.removePrefix("https://"))) assertEquals(
            LinkTarget.Address(address),
            linkTarget(text),
        )
        for (text in
            listOf(
                "",
                "0",
                "-1",
                "99999999999",
                "2147483648",
                "the page",
                "https://github.com",
                "$address and more",
                "ftp://a.b/c",
                "https://a.b/" + "x".repeat(2000),
            )) assertNull(text, linkTarget(text))
    }
}
