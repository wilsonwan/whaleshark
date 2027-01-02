import groovy.json.JsonOutput
import java.security.KeyStore
import java.security.PrivateKey
import java.util.zip.ZipFile
import javax.inject.Inject

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

class AppVersion(val name: String, val code: Int, val nightly: Boolean)

val nightlyVersion =
    providers.environmentVariable("WHALESHARK_NIGHTLY_VERSION").filter { it.isNotEmpty() }

fun stableApp(text: String): AppVersion {
    val parts =
        Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})""").matchEntire(text)?.destructured?.toList()
            ?: throw GradleException(
                "version.txt must hold major.minor.patch, each 0 to 999: $text"
            )
    val (major, minor, patch) = parts.map(String::toInt)
    return AppVersion(text, major * 1_000_000 + minor * 1_000 + patch, nightly = false)
}

fun nightlyApp(text: String): AppVersion {
    val (date, number) =
        Regex("""\d{1,3}\.\d{1,3}\.\d{1,3}-nightly\.20(\d{6})\.([1-9]\d?)""")
            .matchEntire(text)
            ?.destructured
            ?: throw GradleException(
                "WHALESHARK_NIGHTLY_VERSION must hold <base>-nightly.<YYYYMMDD>.<1 to 99>."
            )
    return AppVersion(text, date.toInt() * 100 + number.toInt(), nightly = true)
}

val appVersion =
    nightlyVersion.orNull?.let(::nightlyApp)
        ?: stableApp(rootProject.file("version.txt").readText().trim())

class ReleaseSigning(env: Map<String, String>) {
    val store = env["WHALESHARK_SIGNING_KEYSTORE"]?.let(::File)
    val storePassword = env["WHALESHARK_SIGNING_STORE_PASSWORD"]
    val alias = env["WHALESHARK_SIGNING_KEY_ALIAS"]
    val keyPassword = env["WHALESHARK_SIGNING_KEY_PASSWORD"]
    private val names =
        listOf(
            "WHALESHARK_SIGNING_KEYSTORE",
            "WHALESHARK_SIGNING_STORE_PASSWORD",
            "WHALESHARK_SIGNING_KEY_ALIAS",
            "WHALESHARK_SIGNING_KEY_PASSWORD",
        )
    private val missing = names.filter { env[it].isNullOrEmpty() }
    val complete = missing.isEmpty()
    val unsigned = missing.size == names.size

    fun validate() {
        if (unsigned) return
        if (!complete) {
            throw GradleException("Release signing needs all of: ${missing.joinToString()}.")
        }
        if (store == null || !store.isFile) {
            throw GradleException("The release keystore file does not exist.")
        }
        val unlocked =
            try {
                val keys = KeyStore.getInstance(store, storePassword!!.toCharArray())
                keys.getKey(alias, keyPassword!!.toCharArray()) is PrivateKey &&
                    keys.getCertificate(alias) != null
            } catch (_: Exception) {
                false
            }
        if (!unlocked) throw GradleException("Cannot unlock the release signing key.")
    }
}

val signing = ReleaseSigning(System.getenv())

val commit =
    if (providers.environmentVariable("CI").isPresent) ""
    else
        runCatching {
                providers
                    .exec {
                        commandLine("git", "rev-parse", "--short=7", "HEAD")
                        isIgnoreExitValue = true
                    }
                    .standardOutput
                    .asText
                    .get()
                    .trim()
            }
            .getOrDefault("")
val checkReleaseSigning = tasks.register("checkReleaseSigning") { doLast { signing.validate() } }

androidComponents.onVariants(androidComponents.selector().withBuildType("release")) {
    it.lifecycleTasks.registerPreBuild(checkReleaseSigning)
}

tasks
    .matching { it.name == "validateSigningRelease" }
    .configureEach {
        dependsOn(checkReleaseSigning)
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
        if (appVersion.nightly) applicationIdSuffix = ".nightly"
        testInstrumentationRunner = "io.github.wilsonwan.whaleshark.PageContainmentTest"
        minSdk = libs.versions.android.minSdk.get().toInt()
        targetSdk = libs.versions.android.targetSdk.get().toInt()
        versionName = appVersion.name
        versionCode = appVersion.code
        buildConfigField("String", "OWN_BUILD", if (signing.unsigned) "\"$commit\"" else "null")
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            if (signing.complete) {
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

    packaging {
        jniLibs {
            useLegacyPackaging = true
            excludes += "lib/x86/**"
        }
    }

    if (appVersion.nightly) sourceSets.getByName("release").res.srcDir("src/nightly/res")

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures { buildConfig = true }

    lint {
        warningsAsErrors = true
        abortOnError = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            // Robolectric closes file descriptors through this package of the JDK.
            all { it.jvmArgs("--add-exports=java.base/jdk.internal.access=ALL-UNNAMED") }
        }
    }
}

val testReleaseSigning =
    tasks.register("testReleaseSigning") {
        val existing = rootProject.file("version.txt")
        val release = android.buildTypes.getByName("release").signingConfig
        doLast {
            val env =
                mapOf(
                    "WHALESHARK_SIGNING_KEYSTORE" to existing.path,
                    "WHALESHARK_SIGNING_STORE_PASSWORD" to "test-store",
                    "WHALESHARK_SIGNING_KEY_ALIAS" to "test-alias",
                    "WHALESHARK_SIGNING_KEY_PASSWORD" to "test-key",
                )
            if (signing.unsigned) check(release == null)
            if (signing.complete) {
                checkNotNull(release)
                check(release.storeFile == signing.store)
                check(release.storePassword == signing.storePassword)
                check(release.keyAlias == signing.alias)
                check(release.keyPassword == signing.keyPassword)
                check(release.enableV1Signing == false)
                check(release.enableV2Signing == true)
                check(release.enableV3Signing == true)
                val credentials = System.getenv().filterKeys { it in env }
                for ((name, replacement) in env) {
                    val invalid =
                        credentials +
                            (name to
                                if (name == "WHALESHARK_SIGNING_KEYSTORE") replacement
                                else credentials.getValue(name) + "-wrong")
                    val failure = runCatching {
                        ReleaseSigning(invalid).validate()
                    }
                        .exceptionOrNull()
                    check(failure?.message == "Cannot unlock the release signing key.")
                }
            }
            check(ReleaseSigning(emptyMap()).unsigned)
            check(ReleaseSigning(env.mapValues { "" }).unsigned)
            check(ReleaseSigning(env).complete)
            for (name in env.keys) {
                val partial = env - name
                val error = runCatching { ReleaseSigning(partial).validate() }.exceptionOrNull()
                check(error?.message == "Release signing needs all of: $name.")
                check(partial.values.none { error.message!!.contains(it) })
            }
            val partial = env - "WHALESHARK_SIGNING_KEY_ALIAS" - "WHALESHARK_SIGNING_KEY_PASSWORD"
            val message = runCatching {
                ReleaseSigning(partial).validate()
            }
                .exceptionOrNull()
                ?.message
            check(
                message ==
                    "Release signing needs all of: WHALESHARK_SIGNING_KEY_ALIAS, WHALESHARK_SIGNING_KEY_PASSWORD."
            )
            check(partial.values.none { message.contains(it) })
            val absent = env + ("WHALESHARK_SIGNING_KEYSTORE" to existing.resolve("missing").path)
            check(
                runCatching { ReleaseSigning(absent).validate() }.exceptionOrNull()?.message ==
                    "The release keystore file does not exist."
            )
        }
    }

tasks.named("check") { dependsOn(testReleaseSigning) }

kotlin { compilerOptions { allWarningsAsErrors = true } }

val robolectricAndroidAll = configurations.create("robolectricAndroidAll") { isTransitive = false }

dependencies {
    implementation(project(":connection"))
    implementation(project(":sessions"))
    implementation(project(":forge"))
    implementation(project(":dictation"))
    implementation(project(":watch"))
    implementation(project(":saved"))
    implementation(project(":computers"))
    implementation(project(":hub"))
    implementation(project(":setup"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.navigation3.ui)
    implementation(libs.camera.view)
    implementation(libs.camera.camera2)
    implementation(libs.zxing.core)
    implementation(libs.markdown)
    implementation(libs.termlib) {
        exclude("androidx.appcompat")
        exclude("androidx.core", "core-ktx")
        exclude("com.google.android.material")
    }
    implementation(libs.tink)
    implementation(libs.webkit)

    testImplementation(platform(libs.compose.bom))
    testImplementation(testFixtures(project(":sessions")))
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    robolectricAndroidAll(libs.robolectric.androidAll)
}

tasks.register("downloadTestAndReleaseLibraries") {
    val libraries = files(robolectricAndroidAll, configurations["composeMappingProducerClasspath"])
    doLast { libraries.files }
}

val examples =
    project(":protocol").layout.buildDirectory.dir("generated/testResources/protocolExamples")

val connectionWords =
    tasks.register<Sync>("connectionWords") {
        from(rootDir.resolve("../web/src/connection/words-cases.json"))
        from(rootDir.resolve("../web/src/diff/changed-words-cases.json"))
        from(rootDir.resolve("../web/src/proofs/notes-cases.json"))
        from(rootDir.resolve("../web/src/files/left-out-cases.json"))
        from(rootDir.resolve("../../packages/protocol/src/mission-icon-cases.json"))
        into(layout.buildDirectory.dir("generated/testResources/connectionWords"))
    }

val hiddenCharacterRule =
    providers
        .fileContents(rootProject.layout.projectDirectory.file("../../packages/protocol/README.md"))
        .asText
        .map { text ->
            text.lines().single {
                it.contains("each bidirectional control and zero-width character")
            }
        }

val visualStyle =
    providers
        .fileContents(
            rootProject.layout.projectDirectory.file("../../packages/protocol/src/visual-style.ts")
        )
        .asText

val sentenceExamples =
    rootProject.layout.projectDirectory.file("../web/src/schedules/sentence-examples.json")

val appTestPart = providers.gradleProperty("whaleshark.appTestPart").map(String::toInt)

val appTestParts = 5

/** Chosen on 2 January 2027 by the number of tests: on CI, the tests of a part take 3.0 to 4.1 minutes. */
val evenPartsFactor = 3219

fun partOfTestClass(fileName: String) =
    fileName
        .removeSuffix(".class")
        .substringBefore('$')
        .fold(0) { hash, letter -> hash * evenPartsFactor + letter.code }
        .mod(appTestParts) + 1

tasks.withType<Test>().configureEach {
    maxParallelForks = 4
    appTestPart.orNull?.let { part ->
        check(part in 1..appTestParts) { "whaleshark.appTestPart is 1 to $appTestParts." }
        exclude { !it.isDirectory && partOfTestClass(it.name) != part }
    }
    inputs.files(robolectricAndroidAll)
    systemProperty("whaleshark.visualStyle", visualStyle.get())
    inputs.file(sentenceExamples).withPathSensitivity(PathSensitivity.NONE)
    jvmArgumentProviders.add(
        CommandLineArgumentProvider {
            listOf("-Dwhaleshark.sentenceExamples=${sentenceExamples.asFile.path}")
        }
    )
    systemProperty("whaleshark.hiddenCharacterRule", hiddenCharacterRule.get())
    inputs
        .files(
            rootProject.fileTree(rootProject.layout.projectDirectory) {
                include("**/*.kt", "**/*.kts", "**/lint.xml")
                include(
                    "gradle/libs.versions.toml",
                    "gradle/verification-metadata.xml",
                    "gradle.properties",
                )
                exclude("**/build/**", "**/.*/**", "**/.*")
            }
        )
        .withPropertyName("androidRuleInputs")
        .withPathSensitivity(PathSensitivity.RELATIVE)
    systemProperty("robolectric.offline", "true")
    jvmArgumentProviders.add(
        CommandLineArgumentProvider {
            listOf("-Drobolectric.dependency.dir=${robolectricAndroidAll.singleFile.parent}")
        }
    )
}

abstract class GenerateThemeSource : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    @get:Input abstract val fileName: Property<String>
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val folder = outputDirectory.get().dir("io/github/wilsonwan/whaleshark/theme")
        val output = folder.file(fileName.get()).asFile
        exec.exec { commandLine("node", script.get().asFile.path, output.path) }
    }
}

val repository = rootProject.layout.projectDirectory.dir("../..")

/** Writes all guides into one file, because the release check must be able to read its name. */
abstract class BundleGuides : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val guides: ConfigurableFileCollection
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun bundle() {
        val texts = guides.files.sortedBy { it.name }.associate { it.name to it.readText() }
        outputDirectory.file("guides.json").get().asFile.writeText(JsonOutput.toJson(texts))
    }
}

abstract class BundlePdf : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.NAME_ONLY)
    abstract val modules: ConfigurableFileCollection
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:OutputDirectory abstract val sourceDirectory: DirectoryProperty

    @TaskAction
    fun bundle() {
        val folder = outputDirectory.dir("pdf").get().asFile
        folder.mkdirs()
        val files = modules.files.sortedBy { it.name }
        check(files.any { it.extension == "bcmap" })
        files.forEach { it.copyTo(folder.resolve(it.name), overwrite = true) }
        // The APK verifier cannot follow asset paths assembled from WebView requests.
        val assetName = Regex("[A-Za-z0-9_.-]+")
        val source = buildString {
            appendLine("package io.github.wilsonwan.whaleshark")
            appendLine("import android.content.res.AssetManager")
            appendLine("import java.io.InputStream")
            appendLine("internal fun AssetManager.openPdfAsset(name: String): InputStream? =")
            appendLine("    when (name) {")
            for (name in listOf("reader.html", "reader.js") + files.map { it.name }) {
                check(assetName.matches(name)) { "Invalid PDF asset name: $name" }
                appendLine("        \"$name\" -> open(\"pdf/$name\")")
            }
            appendLine("        else -> null")
            appendLine("    }")
        }
        sourceDirectory.file("PdfAssets.kt").get().asFile.writeText(source)
    }
}

abstract class GenerateLicences : DefaultTask() {
    /** A JSON object for each library: its id and the notices in it. */
    @get:Input abstract val libraries: ListProperty<String>
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun generate() {
        val found = temporaryDir.resolve("libraries.json")
        found.writeText(libraries.get().joinToString(",\n", "[", "]"))
        val output = outputDirectory.file("licences.json").get().asFile
        exec.exec { commandLine("node", script.get().asFile.path, found.path, output.path) }
    }
}

abstract class ExportFromRepository : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val script: RegularFileProperty
    /** The file in the output folder that the script writes, or empty to give it the folder. */
    @get:Input abstract val fileName: Property<String>
    @get:OutputDirectory abstract val outputDirectory: DirectoryProperty
    @get:Inject abstract val exec: ExecOperations

    @TaskAction
    fun export() {
        val output = outputDirectory.get().asFile.resolve(fileName.get())
        exec.exec { commandLine("node", script.get().asFile.path, output.path) }
    }
}

val releaseFileScripts =
    repository.files(
        "apps/desktop/nightly-key.pub",
        "apps/desktop/release-key.pub",
        "apps/desktop/src/update/signature.ts",
        "apps/desktop/src/update/signed-list.ts",
        "apps/server/src/bundle/version.ts",
        "packages/protocol/src/server-version.ts",
        "scripts/android-bounded-read.ts",
        "scripts/android-release-key-export.ts",
        "scripts/android-update-export.ts",
        "scripts/release-files.ts",
        "scripts/release-key.ts",
        "scripts/release-manifest.ts",
        "scripts/release-version.ts",
        "scripts/test-release-signature.ts",
    )

val exportThemeExamples =
    tasks.register<ExportFromRepository>("exportThemeExamples") {
        script = repository.file("scripts/android-theme-examples.ts")
        sources.from(
            script,
            repository.file("scripts/android-colours.ts"),
            repository.file("scripts/android-tokens-convert.ts"),
            repository.file("scripts/android-bounded-read.ts"),
            repository.file("apps/web/src/theme/colours.ts"),
            repository.file("apps/web/src/theme/tokens.css"),
        )
        fileName = "themes.json"
        outputDirectory = layout.buildDirectory.dir("generated/testResources/themes")
        dependsOn(":checkNodeVersion")
    }

val exportUpdateExamples =
    tasks.register<ExportFromRepository>("exportUpdateExamples") {
        script = repository.file("scripts/android-update-examples.ts")
        sources.from(releaseFileScripts, script)
        fileName = "update-examples.json"
        outputDirectory = layout.buildDirectory.dir("generated/testResources/updateExamples")
        dependsOn(":checkNodeVersion")
    }

fun noticesIn(library: File): List<String> =
    ZipFile(library).use { zip ->
        zip.entries()
            .asSequence()
            .filter {
                Regex("""META-INF/(.*/)?(LICENSE|NOTICE)[^/]*""", RegexOption.IGNORE_CASE)
                    .matches(it.name) && !it.isDirectory
            }
            .sortedBy { it.name }
            .map { zip.getInputStream(it).reader().readText() }
            .toList()
    }

val releaseLibraries = provider {
    configurations["releaseRuntimeClasspath"]
        .incoming
        .artifactView { componentFilter { it is ModuleComponentIdentifier } }
        .artifacts
        .artifacts
        .map { artifact ->
            val id = artifact.id.componentIdentifier as ModuleComponentIdentifier
            JsonOutput.toJson(
                mapOf(
                    "id" to "${id.group}:${id.module}:${id.version}",
                    "notices" to noticesIn(artifact.file),
                )
            )
        }
        .sorted()
}

androidComponents.onVariants { variant ->
    val pdf =
        tasks.register<BundlePdf>("bundle${variant.name.replaceFirstChar(Char::uppercase)}Pdf") {
            val library = repository.dir("apps/web/node_modules/pdfjs-dist")
            modules.from(
                library.file("legacy/build/pdf.min.mjs"),
                library.file("legacy/build/pdf.worker.min.mjs"),
                library.file("wasm/jbig2_nowasm_fallback.js"),
                library.file("wasm/openjpeg_nowasm_fallback.js"),
                library.dir("cmaps").asFileTree.matching { include("*.bcmap") },
            )
        }
    variant.sources.assets?.addGeneratedSourceDirectory(pdf, BundlePdf::outputDirectory)
    variant.sources.kotlin?.addGeneratedSourceDirectory(pdf, BundlePdf::sourceDirectory)
    val guides =
        tasks.register<BundleGuides>(
            "bundle${variant.name.replaceFirstChar(Char::uppercase)}Guides"
        ) {
            guides.from(repository.dir("docs").asFileTree.matching { include("*.md") })
        }
    variant.sources.assets?.addGeneratedSourceDirectory(guides, BundleGuides::outputDirectory)
    val licences =
        tasks.register<GenerateLicences>(
            "generate${variant.name.replaceFirstChar(Char::uppercase)}Licences"
        ) {
            libraries = releaseLibraries
            script = repository.file("scripts/android-licences.ts")
            sources.from(
                repository.files(
                    "LICENSE",
                    "apps/web/package.json",
                    "apps/web/src/licences/list.ts",
                ),
                repository.dir("scripts/licences"),
                repository.file("scripts/android-licences-list.ts"),
            )
            dependsOn(":checkNodeVersion")
        }
    variant.sources.assets?.addGeneratedSourceDirectory(
        licences,
        GenerateLicences::outputDirectory,
    )
    if (variant.buildType == "release") {
        val releaseKey =
            tasks.register<ExportFromRepository>("exportReleaseKey") {
                script = repository.file("scripts/android-release-key.ts")
                sources.from(releaseFileScripts, script)
                inputs.property("nightlyVersion", nightlyVersion).optional(true)
                fileName = ""
                dependsOn(":checkNodeVersion")
            }
        variant.sources.assets?.addGeneratedSourceDirectory(
            releaseKey,
            ExportFromRepository::outputDirectory,
        )
    }
    variant.hostTests.values.forEach { test ->
        test.lifecycleTasks.registerPreBuild(":protocol:exportProtocolExamples")
        test.sources.resources?.addStaticSourceDirectory(examples.get().asFile.path)
        test.lifecycleTasks.registerPreBuild(connectionWords)
        test.sources.resources?.addStaticSourceDirectory(
            layout.buildDirectory.dir("generated/testResources/connectionWords").get().asFile.path
        )
        test.sources.resources?.addGeneratedSourceDirectory(
            exportThemeExamples,
            ExportFromRepository::outputDirectory,
        )
        test.sources.resources?.addGeneratedSourceDirectory(
            exportUpdateExamples,
            ExportFromRepository::outputDirectory,
        )
    }
    for ((name, script, read) in
        listOf(
            Triple(
                "ColorTokens",
                "android-tokens.ts",
                listOf("apps/web/src/theme/tokens.css", "apps/web/src/theme/colours.ts"),
            ),
            Triple("LineIcons", "android-icons.ts", listOf("apps/web/package.json")),
            Triple(
                "MissionPictures",
                "android-mission-icons.ts",
                listOf("apps/web/package.json", "packages/protocol/src/mission-icons.ts"),
            ),
            Triple(
                "AgentMarks",
                "android-marks.ts",
                listOf("apps/web/package.json", "apps/web/src/new-session/pi.svg"),
            ),
            Triple(
                "AutomationTemplates",
                "android-templates.ts",
                listOf(
                    "apps/web/src/schedules/template-list.ts",
                    "packages/protocol/src/schedules.ts",
                ),
            ),
        )) {
        val generate =
            tasks.register<GenerateThemeSource>(
                "generate${variant.name.replaceFirstChar(Char::uppercase)}$name"
            ) {
                this.script = repository.file("scripts/$script")
                fileName = "$name.kt"
                sources.from(
                    read.map(repository::file),
                    repository.dir("scripts").asFileTree.matching {
                        include("android-*.ts")
                        exclude("*.test.ts")
                    },
                )
                dependsOn(":checkNodeVersion")
            }
        variant.sources.kotlin?.addGeneratedSourceDirectory(
            generate,
            GenerateThemeSource::outputDirectory,
        )
    }
}
