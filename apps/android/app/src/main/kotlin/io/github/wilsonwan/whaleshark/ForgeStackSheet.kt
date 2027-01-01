package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.ForgeStore
import io.github.wilsonwan.whaleshark.forge.StackDialog

@Composable
internal fun StackSheet(store: ForgeStore, dialog: StackDialog, dismiss: () -> Unit) {
    val title = if (dialog is StackDialog.Report) "Stack merge report" else "Merge stack"
    Sheet(title, dismiss, tall = true) {
        val scroll = key(dialog) { rememberScrollState() }
        Column(
            Modifier.weight(1f).verticalScroll(scroll).padding(20.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            when (dialog) {
                is StackDialog.Loading -> Text("Checking stack…")
                StackDialog.Running ->
                    Text("Merging pull requests in order…", Modifier.testTag("stack-running"))
                is StackDialog.Confirm -> {
                    val repo = dialog.destination.repository
                    val base = dialog.plan.layers.first().base
                    Text(
                        forgeLine(
                            "${repo.owner}/${repo.name} · @${dialog.destination.login} · $base · Merge commits"
                        ),
                        inlineContent = marks,
                    )
                    for ((index, layer) in dialog.plan.layers.withIndex()) {
                        val action = if (layer.action == "merge") "Merge" else "Leave open"
                        val change =
                            if (index == 0) "" else "Change base from ${layer.base} to $base · "
                        Text(
                            buildAnnotatedString {
                                append(forgeLine("#${layer.number} ${layer.title}"))
                                append("\n")
                                append(forgeLine(layer.head))
                                append("\n${layer.headCommit}\n")
                                append(forgeLine(change + action))
                            },
                            Modifier.testTag("stack-layer-${layer.number}"),
                            inlineContent = marks,
                        )
                    }
                    Text("Completed merges will stand if a later step fails.")
                }
                is StackDialog.Report -> {
                    dialog.error?.let { Text(forgeLine(it), inlineContent = marks) }
                    for ((index, step) in dialog.steps.withIndex()) {
                        val action = if (step.action == "merge") "Merge" else "Change base"
                        val status =
                            when (step.status) {
                                "done" -> "Completed"
                                "failed" -> "Failed"
                                "uncertain" -> "Outcome uncertain"
                                else -> "Not attempted"
                            }
                        val why = step.message?.let { " · $it" }.orEmpty()
                        Text(
                            forgeLine("#${step.number} · $action · $status$why"),
                            Modifier.testTag("stack-step-$index"),
                            inlineContent = marks,
                        )
                    }
                }
            }
        }
        FlowRow(
            Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (dialog is StackDialog.Report) {
                ForgeButton("Dismiss", "stack-dismiss", click = dismiss)
                ForgeButton("Refresh", "stack-refresh", click = store::refresh)
            } else if (dialog != StackDialog.Running) {
                ForgeButton("Cancel", "stack-cancel", click = dismiss)
                if (dialog is StackDialog.Confirm) {
                    val count = dialog.plan.layers.count { it.action == "merge" }
                    Action("Merge $count pull requests", "stack-confirm", look = Look.FILLED) {
                        store.mergeStack(dialog)
                    }
                }
            }
        }
    }
}
