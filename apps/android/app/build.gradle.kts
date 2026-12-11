import java.io.ByteArrayOutputStream
import java.io.OutputStream
import javax.inject.Inject
import org.gradle.process.ProcessExecutionException

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val appVersion =
    rootProject.file("version.txt").readText().trim().let { text ->
        val parts =
            Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})""").matchEntire(text)?.destructured?.toList()
                ?: throw GradleException(
                    "version.txt must hold major.minor.patch, each 0 to 999: $text"
                )
        val (major, minor, patch) = parts.map(String::toInt)
        text to major * 1_000_000 + minor * 1_000 + patch
    }

android {
    namespace = "io.github.wilsonwan.whaleshark"
    compileSdk {
        val (major, minor) = libs.versions.android.compileSdk.get().split('.').map(String::toInt)
        version = release(major) { minorApiLevel = minor }
    }
    buildToolsVersion = libs.versions.android.buildTools.get()

    defaultConfig {
        applicationId = "io.github.wilsonwan.whaleshark"
        minSdk = libs.versions.android.minSdk.get().toInt()
        targetSdk = libs.versions.android.targetSdk.get().toInt()
        versionName = appVersion.first
        versionCode = appVersion.second
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }

    lint {
        warningsAsErrors = true
        abortOnError = true
    }

    testOptions { unitTests { isIncludeAndroidResources = true } }
}

kotlin { compilerOptions { allWarningsAsErrors = true } }

val robolectricAndroidAll = configurations.create("robolectricAndroidAll") { isTransitive = false }

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)

    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    robolectricAndroidAll(libs.robolectric.androidAll)
}

tasks.withType<Test>().configureEach {
    inputs.files(robolectricAndroidAll)
    systemProperty("robolectric.offline", "true")
    jvmArgumentProviders.add(
        CommandLineArgumentProvider {
            listOf("-Drobolectric.dependency.dir=${robolectricAndroidAll.singleFile.parent}")
        }
    )
}

abstract class GenerateDesignTokens : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val nodeVersionFile: RegularFileProperty
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val required = nodeVersionFile.get().asFile.readText().trim().substringBefore('.').toInt()
        val installed = installedNodeMajor()
        if (installed == null || installed < required) {
            throw GradleException(
                "Node $required or newer is needed to build the Android app: it reads the design tokens and the protocol examples."
            )
        }
        val output =
            outputDirectory.get().file("io/github/wilsonwan/whaleshark/theme/ColorTokens.kt").asFile
        exec.exec { commandLine("node", script.get().asFile.path, output.path) }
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

val repository = rootProject.layout.projectDirectory.dir("../..")

androidComponents.onVariants { variant ->
    val generate =
        tasks.register<GenerateDesignTokens>(
            "generate${variant.name.replaceFirstChar(Char::uppercase)}DesignTokens"
        ) {
            script = repository.file("scripts/android-tokens.ts")
            sources.from(
                repository.file("apps/web/src/theme/tokens.css"),
                repository.dir("scripts").asFileTree.matching {
                    include("android-*.ts")
                    exclude("*.test.ts")
                },
            )
            nodeVersionFile = repository.file(".node-version")
        }
    variant.sources.kotlin?.addGeneratedSourceDirectory(
        generate,
        GenerateDesignTokens::outputDirectory,
    )
}
