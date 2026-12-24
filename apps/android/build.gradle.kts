import java.io.ByteArrayOutputStream
import java.io.OutputStream
import javax.inject.Inject
import org.gradle.process.ProcessExecutionException

plugins {
    base
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.lint) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.jvm) apply false
}

val ktfmt =
    configurations.create("ktfmt") {
        attributes {
            attribute(Usage.USAGE_ATTRIBUTE, objects.named(Usage.JAVA_RUNTIME))
            attribute(Category.CATEGORY_ATTRIBUTE, objects.named(Category.LIBRARY))
            attribute(
                LibraryElements.LIBRARY_ELEMENTS_ATTRIBUTE,
                objects.named(LibraryElements.JAR),
            )
            attribute(Bundling.BUNDLING_ATTRIBUTE, objects.named(Bundling.EXTERNAL))
            attribute(
                TargetJvmEnvironment.TARGET_JVM_ENVIRONMENT_ATTRIBUTE,
                objects.named(TargetJvmEnvironment.STANDARD_JVM),
            )
        }
    }

dependencies { ktfmt(libs.ktfmt) }

val kotlinFiles =
    fileTree(layout.projectDirectory) {
        include("**/*.kt", "**/*.kts")
        exclude("**/build/", ".gradle/", ".kotlin/")
    }

fun registerKtfmt(name: String, vararg options: String) =
    tasks.register<JavaExec>(name) {
        classpath = ktfmt
        mainClass = "com.facebook.ktfmt.cli.Main"
        args("--kotlinlang-style", *options)
        argumentProviders.add(CommandLineArgumentProvider { kotlinFiles.files.map { it.path } })
    }

val ktfmtCheck = registerKtfmt("ktfmtCheck", "--dry-run", "--set-exit-if-changed")

registerKtfmt("ktfmtFormat")

tasks.check { dependsOn(ktfmtCheck) }

abstract class CheckNodeVersion : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val nodeVersionFile: RegularFileProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun check() {
        val required = nodeVersionFile.get().asFile.readText().trim().substringBefore('.').toInt()
        val installed = installedNodeMajor()
        if (installed == null || installed < required) {
            throw GradleException(
                "Node $required or newer is needed to build the Android app: it reads the design tokens and the protocol examples."
            )
        }
    }

    private fun installedNodeMajor(): Int? {
        val version = ByteArrayOutputStream()
        val capped =
            object : OutputStream() {
                override fun write(byte: Int) {
                    if (version.size() < 64) version.write(byte)
                }
            }
        val result =
            try {
                exec.exec {
                    commandLine("node", "--version")
                    standardOutput = capped
                    isIgnoreExitValue = true
                }
            } catch (_: ProcessExecutionException) {
                return null
            }
        if (result.exitValue != 0) return null
        return version.toString().trim().removePrefix("v").substringBefore('.').toIntOrNull()
    }
}

tasks.register<CheckNodeVersion>("checkNodeVersion") {
    nodeVersionFile = layout.projectDirectory.file("../../.node-version")
}

val deepTests = providers.gradleProperty("whaleshark.testGroup").map { it == "deep" }

subprojects {
    tasks.withType<Test>().configureEach {
        val runsDeepTests = deepTests.getOrElse(false)
        exclude { !it.isDirectory && isDeepTest(it.name) != runsDeepTests }
    }
}

/** The second group, which `pnpm test:deep:phone` runs and the checks on GitHub do not. */
fun isDeepTest(classFile: String) =
    classFile.removeSuffix(".class").substringBefore('$').endsWith("DeepTest")
