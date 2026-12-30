import org.gradle.api.artifacts.verification.DependencyVerificationMode

plugins {
    base
}

val repoRules = tasks.register("repoRules") {
    group = LifecycleBasePlugin.VERIFICATION_GROUP
    description = "Checks that dependency verification stays on and that CI (kotlin) stays safe for pull requests from forks."
    val root = layout.projectDirectory.asFile
    val buildScripts = fileTree(root) {
        include("**/*.gradle.kts")
        exclude("**/build/**")
    }
    val mode = gradle.startParameter.dependencyVerificationMode
    doLast {
        val problems = mutableListOf<String>()
        fun rule(ok: Boolean, problem: String) {
            if (!ok) problems += problem
        }

        rule(mode == DependencyVerificationMode.STRICT, "dependency verification runs in strict mode (this run: $mode)")
        val metadata = root.resolve("gradle/verification-metadata.xml").takeIf { it.isFile }?.readText().orEmpty()
        val config = Regex("<configuration>(.*?)</configuration>", RegexOption.DOT_MATCHES_ALL).find(metadata)?.groupValues?.get(1).orEmpty()
        val flags = Regex("<verify-(?:metadata|signatures)\\b[^<]*").findAll(config).map { it.value }.toList()
        rule(
            flags.sorted() == listOf("<verify-metadata>true", "<verify-signatures>true"),
            "gradle/verification-metadata.xml exists (without it, Gradle verifies nothing) and sets verify-metadata and verify-signatures to true, once each",
        )
        rule(!Regex("<trusted-artifacts|<trust\\b").containsMatchIn(metadata), "gradle/verification-metadata.xml trusts no artifacts")
        // The brackets keep this file from matching itself.
        val switches = Regex("\\b(?:[b]uildscript|[d]isableDependencyVerification)\\b")
        for (script in buildScripts) {
            rule(
                !switches.containsMatchIn(script.readText()),
                "${script.relativeTo(root)} has no build-script block and turns verification off for no configuration",
            )
        }

        val workflows = root.resolve(".github/workflows")
        val pin = Regex("\\s*(?:- )?uses: [\\w.-]+/[\\w.-]+(?:/[\\w.-]+)*@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+")
        for (file in workflows.listFiles { file -> file.extension in setOf("yml", "yaml") }.orEmpty()) {
            for (line in file.readLines().filter { Regex("^\\s*(?:- )?uses:").containsMatchIn(it) }) {
                rule(pin.matches(line), "${file.name}: `${line.trim()}` is pinned to a full commit SHA, with its version in a comment")
            }
        }

        val raw = workflows.resolve("ci-kotlin.yml").takeIf { it.isFile }?.readText().orEmpty()
        val ci = raw.lines().filterNot { it.isBlank() || it.trimStart().startsWith("#") }.joinToString("\n", postfix = "\n")
        fun block(key: String) = Regex("^$key:\n((?: .*\n)*)", RegexOption.MULTILINE).find(ci)?.groupValues?.get(1)
        rule(
            block("on") == "  push:\n    branches: [kotlin]\n  pull_request:\n  workflow_dispatch:\n",
            "ci-kotlin.yml runs on push to kotlin, pull_request and workflow_dispatch only",
        )
        rule(
            block("permissions") == "  contents: read\n" && Regex("^\\s*permissions:", RegexOption.MULTILINE).findAll(ci).count() == 1,
            "ci-kotlin.yml sets permissions once, at the top, to contents: read",
        )
        rule(!Regex("\\$\\{\\{[^}]*\\bsecrets\\b|^\\s*secrets:", RegexOption.MULTILINE).containsMatchIn(raw), "ci-kotlin.yml uses no secrets")
        for (step in ci.split(Regex("^ {6}- ", RegexOption.MULTILINE)).drop(1)) {
            if (Regex("^(?: {8})?uses: actions/checkout@", RegexOption.MULTILINE).containsMatchIn(step)) {
                rule(
                    Regex("^ {10}persist-credentials: false$", RegexOption.MULTILINE).containsMatchIn(step),
                    "ci-kotlin.yml checks out with persist-credentials: false",
                )
            }
        }
        for (run in Regex("^ {6}(?:- | {2})run:(.*(?:\n(?: {10,}.*)?)*)", RegexOption.MULTILINE).findAll(raw)) {
            val script = run.groupValues[1]
            rule("\${{" !in script, "ci-kotlin.yml: `run:${script.lineSequence().first()}` takes expressions through env:, not inline")
        }
        val calls = Regex("gradlew\\b[^\n&|;]*").findAll(raw.replace("\\\n", " ")).map { it.value }.toList()
        rule(calls.isNotEmpty(), "ci-kotlin.yml runs ./gradlew")
        val verificationFlags = Regex("\\s(?:-[FIM]|--dependency-verification|--write-verification-metadata|--export-keys|--init-script)")
        for (call in calls) {
            rule(!verificationFlags.containsMatchIn(call), "ci-kotlin.yml: `$call` passes no flag that turns off or replaces dependency verification")
        }

        if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "Broken repo rules (see AGENTS.md):\n") { "- $it" })
    }
}

tasks.check {
    dependsOn(repoRules)
}
