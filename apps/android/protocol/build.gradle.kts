import javax.inject.Inject
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.android.lint)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
        allWarningsAsErrors = true
    }
}

lint {
    warningsAsErrors = true
    abortOnError = true
}

dependencies {
    api(libs.kotlinx.serialization.json)
    api(libs.kotlinx.coroutines.core)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

abstract class ExportProtocolFile : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    @get:Input abstract val fileName: Property<String>
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun export() {
        val output = outputDirectory.get().file(fileName.get()).asFile
        exec.exec { commandLine("node", script.get().asFile.path, output.path) }
    }
}

val repository = rootProject.layout.projectDirectory.dir("../..")

val exportProtocolExamples =
    tasks.register<ExportProtocolFile>("exportProtocolExamples") {
        dependsOn(":checkNodeVersion")
        fileName = "protocol-examples.json"
        script = repository.file("scripts/android-protocol-examples.ts")
        sources.from(
            repository.dir("packages/protocol/src").asFileTree.matching {
                include("*.ts")
                exclude("*.test.ts")
            },
            repository.dir("scripts").asFileTree.matching {
                include("android-protocol-*.ts")
                exclude("*.test.ts")
            },
        )
        outputDirectory = layout.buildDirectory.dir("generated/testResources/protocolExamples")
    }

sourceSets { test { resources.srcDir(exportProtocolExamples) } }

val exportFolderIcons =
    tasks.register<ExportProtocolFile>("exportFolderIcons") {
        dependsOn(":checkNodeVersion")
        fileName = "FolderIconCatalogue.kt"
        script = repository.file("scripts/android-folder-icons.ts")
        sources.from(
            script,
            repository.file("scripts/android-icons-convert.ts"),
            repository.file("packages/protocol/src/folder-marks.ts"),
            repository.file("packages/protocol/src/mission-icons.ts"),
        )
        outputDirectory = layout.buildDirectory.dir("generated/sources/folderIcons")
    }

kotlin.sourceSets { main { kotlin.srcDir(exportFolderIcons) } }
