import org.gradle.api.tasks.testing.logging.TestExceptionFormat

plugins {
    alias(libs.plugins.kotlin.jvm)
    `java-library`
}

kotlin {
    jvmToolchain(25)
}

dependencies {
    implementation(libs.bouncycastle)
    implementation(libs.jackson.core)

    testImplementation(platform(libs.junit.bom))
    testImplementation(libs.junit.jupiter)
    testImplementation(libs.assertj.core)
    testRuntimeOnly(libs.junit.platform.launcher)
}

tasks.processTestResources {
    from(rootProject.layout.projectDirectory.dir("contract/vectors")) { into("vectors") }
    from(rootProject.layout.projectDirectory.dir("contract/config")) { into("config") }
    from(rootProject.layout.projectDirectory.file("contract/routes.json"))
}

tasks.test {
    useJUnitPlatform()
    // contract-pin runs the tests again on each Java major JavaRange allows: -PtestJava=<major>. The root build checks it.
    providers.gradleProperty("testJava").orNull?.let { major ->
        javaLauncher = javaToolchains.launcherFor { languageVersion = JavaLanguageVersion.of(major) }
    }
    testLogging {
        events("failed", "skipped")
        exceptionFormat = TestExceptionFormat.FULL
    }
}
