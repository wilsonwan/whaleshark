import javax.inject.Inject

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

class ReleaseSigning(
    val store: File,
    val storePassword: String,
    val alias: String,
    val keyPassword: String,
)

fun releaseSigning(env: Map<String, String>): ReleaseSigning? {
    val names =
        listOf(
            "WHALESHARK_SIGNING_KEYSTORE",
            "WHALESHARK_SIGNING_STORE_PASSWORD",
            "WHALESHARK_SIGNING_KEY_ALIAS",
            "WHALESHARK_SIGNING_KEY_PASSWORD",
        )
    val missing = names.filter { env[it].isNullOrEmpty() }
    if (missing.size == names.size) return null
    if (missing.isNotEmpty()) {
        throw GradleException("Release signing needs all of: ${missing.joinToString()}.")
    }
    val (path, storePassword, alias, keyPassword) = names.map(env::getValue)
    val store = File(path)
    if (!store.isFile) throw GradleException("The release keystore file does not exist.")
    return ReleaseSigning(store, storePassword, alias, keyPassword)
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
            releaseSigning(System.getenv())?.let { signing ->
                signingConfig =
                    signingConfigs.create("release") {
                        storeFile = signing.store
                        storePassword = signing.storePassword
                        keyAlias = signing.alias
                        keyPassword = signing.keyPassword
                        enableV1Signing = false
                        enableV2Signing = true
                        enableV3Signing = true
                    }
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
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

val testReleaseSigning =
    tasks.register("testReleaseSigning") {
        val existing = rootProject.file("version.txt")
        doLast {
            val env =
                mapOf(
                    "WHALESHARK_SIGNING_KEYSTORE" to existing.path,
                    "WHALESHARK_SIGNING_STORE_PASSWORD" to "test-store",
                    "WHALESHARK_SIGNING_KEY_ALIAS" to "test-alias",
                    "WHALESHARK_SIGNING_KEY_PASSWORD" to "test-key",
                )
            check(releaseSigning(emptyMap()) == null)
            check(releaseSigning(env.mapValues { "" }) == null)
            val signing = checkNotNull(releaseSigning(env))
            check(signing.store == existing && signing.alias == "test-alias")
            check(signing.storePassword == "test-store" && signing.keyPassword == "test-key")
            val partial = env - "WHALESHARK_SIGNING_KEY_ALIAS" - "WHALESHARK_SIGNING_KEY_PASSWORD"
            val message = runCatching { releaseSigning(partial) }.exceptionOrNull()?.message
            check(
                message ==
                    "Release signing needs all of: WHALESHARK_SIGNING_KEY_ALIAS, WHALESHARK_SIGNING_KEY_PASSWORD."
            )
            check(partial.values.none { message.contains(it) })
            val absent = env + ("WHALESHARK_SIGNING_KEYSTORE" to existing.resolve("missing").path)
            check(
                runCatching { releaseSigning(absent) }.exceptionOrNull()?.message ==
                    "The release keystore file does not exist."
            )
        }
    }

tasks.named("check") { dependsOn(testReleaseSigning) }

kotlin { compilerOptions { allWarningsAsErrors = true } }

val robolectricAndroidAll = configurations.create("robolectricAndroidAll") { isTransitive = false }

dependencies {
    implementation(project(":connection"))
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
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val output =
            outputDirectory.get().file("io/github/wilsonwan/whaleshark/theme/ColorTokens.kt").asFile
        exec.exec { commandLine("node", script.get().asFile.path, output.path) }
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
            dependsOn(":checkNodeVersion")
        }
    variant.sources.kotlin?.addGeneratedSourceDirectory(
        generate,
        GenerateDesignTokens::outputDirectory,
    )
}
