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

    implementation(libs.sshlib)
    implementation(libs.tink)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testFixturesApi(libs.sshd.core)
    testFixturesImplementation(libs.junit)
    testFixturesRuntimeOnly(libs.bouncycastle)
}

val phoneLineCases =
    tasks.register<Sync>("phoneLineCases") {
        from(rootDir.resolve("../server/src/phones/authorized-keys-cases.json"))
        into(layout.buildDirectory.dir("phone-line-cases"))
    }

sourceSets {
    named("test") { resources.srcDir(phoneLineCases) }
    named("testFixtures") {
        resources.srcDir(project(":protocol").tasks.named("exportProtocolExamples"))
    }
}
