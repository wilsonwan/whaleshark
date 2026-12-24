package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust

/** Asks whether agents may use what the folder of a new [project] brings along. */
@Composable
internal fun TrustStep(
    projects: MachineProjects,
    id: String,
    project: EntityData.Project,
    connected: Boolean,
) {
    var failure by remember(id) { mutableStateOf<String?>(null) }
    val enabled = connected && !projects.busy(id)
    fun decide(trust: ProjectTrust) {
        failure = null
        projects.setTrust(id, trust) { failure = it }
    }
    Column(
        Modifier.fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 16.dp)
            .testTag("trust-step"),
        Arrangement.spacedBy(12.dp),
    ) {
        Wrapped(project.path)
        Explained(
            "It holds settings or instructions for agents. $TRUST_WHY It also lets the folder tell agents what to do."
        )
        failure?.let { MessageLine(it) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Action("Trust", "trust-new", enabled = enabled, look = Look.FILLED) {
                decide(ProjectTrust.TRUSTED)
            }
            Action("Don't trust", "distrust-new", enabled = enabled) {
                decide(ProjectTrust.UNTRUSTED)
            }
        }
    }
}
