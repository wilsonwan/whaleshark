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
    api(project(":saved"))
    testImplementation(testFixtures(project(":connection")))
    testImplementation(testFixtures(project(":saved")))
    testImplementation(testFixtures(project(":sessions")))

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

tasks.test {
    dependsOn(":checkNodeVersion")
    val repository = rootProject.layout.projectDirectory.dir("../..")
    systemProperty("whaleshark.repository", repository.asFile.path)
    inputs
        .files(
            repository.files(
                "tests/android-computers.ts",
                "tests/android-computers-partner.ts",
                "tests/desktop-support.ts",
                "tests/person-computers.ts",
                "tests/phone-commands.ts",
                "tests/saved-settings-app.ts",
            ),
            listOf("apps/server/src", "apps/desktop/src", "apps/web/src", "packages/protocol/src")
                .map(repository::dir),
        )
        .withPropertyName("desktopAndServer")
        .withPathSensitivity(PathSensitivity.RELATIVE)
}
