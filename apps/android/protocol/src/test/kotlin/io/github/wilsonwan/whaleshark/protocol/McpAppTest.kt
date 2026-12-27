package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class McpAppTest {
    @Test
    fun appUsesTheExistingMcpRoute() {
        assertTrue(McpMethods.all.any { it.name == "mcp.app" })
    }

    private val key = "aab164ff-c062-4f74-9def-947abd645e13"

    @Test
    fun theStepKeepsAnOptionalApp() {
        fun read(extra: String): Tool.Other {
            val json =
                Json.parseToJsonElement(
                    """{"id":"t","seq":1,"rev":1,"time":1,"kind":"tool","status":"done","duration":null,"tool":{"kind":"other","name":"map","summary":null,"input":null,"output":null,"outputTruncated":false$extra}}"""
                )
            return (readItem(Fields(json.jsonObject, "item")).content as ItemContent.ToolRun).tool
                as Tool.Other
        }
        assertEquals(read(""), read(""","app":"bad""""))
        assertNotEquals(read(""), read(""","app":"$key""""))
    }

    @Test
    fun approvalsTravelOnlyInTheCall() {
        val args = buildJsonObject { put("seats", 2) }
        val call = mcpApp("one", key, McpAppCall("book", args, key))
        assertEquals(
            Json.parseToJsonElement(
                """{"session":"one","app":"$key","call":{"name":"book","arguments":{"seats":2},"approval":"$key"}}"""
            ),
            call.params,
        )
        assertEquals(key, call.method.result(buildJsonObject { put("confirm", key) }).confirm)
        assertThrows(JsonReadException::class.java) {
            call.method.result(buildJsonObject { put("confirm", "bad") })
        }
        assertThrows(JsonReadException::class.java) {
            call.method.result(
                buildJsonObject {
                    putJsonObject("csp") {
                        putJsonArray("resourceDomains") {
                            repeat(65) { add("https://maps.example") }
                        }
                    }
                }
            )
        }
        assertThrows(JsonReadException::class.java) {
            call.method.result(buildJsonObject { put("html", "a".repeat(512 * 1024 + 1)) })
        }
    }
}
