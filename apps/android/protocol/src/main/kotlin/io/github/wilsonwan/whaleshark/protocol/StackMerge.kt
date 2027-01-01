package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*

const val GITHUB_STACK_MERGE = "github-stack-merge"

data class StackLayer(
    val number: Int,
    val title: String,
    val head: String,
    val base: String,
    val headCommit: String,
    val action: String,
)

data class StackPlan(val layers: List<StackLayer>, val method: String) {
    val selected
        get() = layers.last { it.action == "merge" }.number
}

data class StackStep(val number: Int, val action: String, val status: String, val message: String?)

data class StackReport(val steps: List<StackStep>) : ForgeChange

internal fun readStackPlan(f: Fields): StackPlan {
    val layers =
        f.list("layers", 2, 10) {
            StackLayer(
                it.itemNumber(),
                it.text("title", 300),
                it.ref("head"),
                it.ref("base"),
                it.match("headCommit", Regex("(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})")),
                it.one("action", "merge", "retarget"),
            )
        }
    if (
        layers.distinctBy { it.number }.size != layers.size ||
            layers[1].action != "merge" ||
            layers.dropLast(1).any { it.action != "merge" } ||
            layers.zipWithNext().any { (a, b) -> a.head != b.base }
    )
        invalid(f.at("layers"), "invalid stack")
    return StackPlan(layers, f.one("method", "merge"))
}

internal fun readStackReport(f: Fields) =
    StackReport(
        f.list("steps", 1, 19) {
            val status = it.one("status", "done", "failed", "uncertain", "skipped")
            val message = if ("message" in it.json) it.text("message", 1000) else null
            if (status in setOf("failed", "uncertain") && message.isNullOrBlank())
                invalid(it.at("message"), "missing reason")
            StackStep(it.itemNumber(), it.one("action", "merge", "retarget"), status, message)
        }
    )

fun ForgeDestination.previewStackMerge(number: Int) = call(PullWrites.previewStackMerge, number) {}

fun ForgeDestination.mergeStack(number: Int, plan: StackPlan) =
    call(PullWrites.mergeStack, number) {
        require(plan.selected == number && plan.method == "merge")
        put("method", plan.method)
        putJsonArray("layers") {
            for (layer in plan.layers) addJsonObject {
                put("number", layer.number)
                put("title", layer.title)
                put("head", layer.head)
                put("base", layer.base)
                put("headCommit", layer.headCommit)
                put("action", layer.action)
            }
        }
    }
