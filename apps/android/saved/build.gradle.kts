import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    `java-test-fixtures`
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.android.lint)
}

evaluationDependsOn(":protocol")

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
    api(project(":protocol"))
    api(project(":sessions"))
    testImplementation(testFixtures(project(":sessions")))

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

sourceSets { test { resources.srcDir(project(":protocol").tasks.named("exportProtocolExamples")) } }

tasks.test {
    dependsOn(":checkNodeVersion")
    val repository = rootProject.layout.projectDirectory.dir("../..")
    systemProperty("whaleshark.repository", repository.asFile.path)
    inputs
        .files(
            repository.files(
                "tests/android-settings.ts",
                "tests/android-settings-partner.ts",
                "tests/phone-commands.ts",
                "tests/desktop-support.ts",
                "tests/saved-settings-app.ts",
            ),
            listOf("apps/server/src", "apps/desktop/src", "apps/web/src", "packages/protocol/src")
                .map(repository::dir),
        )
        .withPropertyName("desktopAndServer")
        .withPathSensitivity(PathSensitivity.RELATIVE)
}
