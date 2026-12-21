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
    api(project(":connection"))
    implementation(project(":protocol"))
    testImplementation(testFixtures(project(":connection")))
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

abstract class ExportSetup : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:InputFile abstract val script: RegularFileProperty
    @get:Optional @get:Input abstract val releasePath: Property<String>
    @get:Optional @get:InputFile abstract val release: RegularFileProperty
    @get:Input abstract val variant: Property<String>
    @get:OutputDirectory abstract val output: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun export() {
        exec.exec {
            commandLine("node", script.get().asFile.path, variant.get(), output.get().asFile.path)
            release.orNull?.let { args(it.asFile.path) }
        }
    }
}

val repository = rootProject.layout.projectDirectory.dir("../..")
val listPath = providers.gradleProperty("whaleshark.serverRelease")
val android = rootProject.layout.projectDirectory

fun setupExport(name: String, kind: String) =
    tasks.register<ExportSetup>(name) {
        dependsOn(":checkNodeVersion")
        inputs.file(android.file("version.txt"))
        inputs
            .property("nightlyVersion", providers.environmentVariable("WHALESHARK_NIGHTLY_VERSION"))
            .optional(true)
        script = repository.file("scripts/android-setup-scripts.ts")
        sources.from(
            repository.asFileTree.matching {
                include(
                    "packages/protocol/src/**/*.ts",
                    "packages/server-release/src/**/*.ts",
                    "scripts/android-setup-*.ts",
                    "scripts/android-bounded-read.ts",
                    "scripts/release-manifest.ts",
                    "scripts/release-version.ts",
                )
                exclude("**/*.test.ts")
            }
        )
        releasePath = listPath
        release = listPath.map { android.file(it) }
        variant = kind
        output = layout.buildDirectory.dir("generated/setup/$kind")
    }

val exportSetup = setupExport("exportSetup", "main")
val exportSetupExamples = setupExport("exportSetupExamples", "test")

kotlin.sourceSets {
    main { kotlin.srcDir(exportSetup) }
    test { kotlin.srcDir(exportSetupExamples.map { it.output.dir("kotlin") }) }
}

sourceSets { test { resources.srcDir(exportSetupExamples.map { it.output.dir("resources") }) } }
