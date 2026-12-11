plugins {
    base
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.compose) apply false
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
