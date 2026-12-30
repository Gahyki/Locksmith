import org.gradle.api.artifacts.verification.DependencyVerificationMode
import org.gradle.api.internal.artifacts.verification.serializer.DependencyVerificationsXmlReader

plugins {
    base
}

val repoRules = tasks.register("repoRules") {
    group = LifecycleBasePlugin.VERIFICATION_GROUP
    description = "Checks that dependency verification stays on and that CI (kotlin) stays safe for pull requests from forks."
    val root = layout.projectDirectory.asFile
    val buildScripts = fileTree(root) {
        include("**/*.gradle.kts", "**/*.gradle")
        exclude("**/build/**", ".gradle/**")
    }
    val mode = gradle.startParameter.dependencyVerificationMode
    doLast {
        val problems = mutableListOf<String>()
        fun rule(ok: Boolean, problem: String) {
            if (!ok) problems += problem
        }

        rule(mode == DependencyVerificationMode.STRICT, "dependency verification runs in strict mode (this run: $mode)")
        // Gradle's own reader (internal), so comments and markup count as they do for Gradle.
        val config = runCatching {
            root.resolve("gradle/verification-metadata.xml").inputStream().use { DependencyVerificationsXmlReader.readFromXml(it).configuration }
        }.onFailure {
            problems += "gradle/verification-metadata.xml exists (without it, Gradle verifies nothing) and Gradle can read it: ${it.message}"
        }.getOrNull()
        if (config != null) {
            rule(config.isVerifyMetadata && config.isVerifySignatures, "gradle/verification-metadata.xml turns on verify-metadata and verify-signatures")
            rule(config.trustedArtifacts.isEmpty(), "gradle/verification-metadata.xml trusts no artifacts")
        }
        // The brackets keep this file from matching itself.
        val switches = Regex("\\b(?:[b]uildscript|[d]isableDependencyVerification)\\b")
        for (script in buildScripts) {
            val name = script.relativeTo(root)
            rule(script.name.endsWith(".gradle.kts"), "$name: build files use the Kotlin DSL (*.gradle.kts)")
            rule(!switches.containsMatchIn(script.readText()), "$name has no build-script block and turns verification off for no configuration")
        }

        val workflows = root.resolve(".github/workflows")
        val pin = Regex("\\s*(?:- )?uses: [\\w.-]+/[\\w.-]+(?:/[\\w.-]+)*@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+")
        for (file in workflows.listFiles { file -> file.extension in setOf("yml", "yaml") }.orEmpty()) {
            for (line in file.readLines().filter { Regex("^\\s*(?:- )?uses:").containsMatchIn(it) }) {
                rule(pin.matches(line), "${file.name}: `${line.trim()}` is pinned to a full commit SHA, with its version in a comment")
            }
        }

        val raw = workflows.resolve("ci-kotlin.yml").takeIf { it.isFile }?.readText().orEmpty()
        rule(!Regex("[\r\u0085\u2028\u2029]").containsMatchIn(raw), "ci-kotlin.yml breaks lines with LF only")
        // The rules after this one read this layout only, so any other layout fails.
        val value = """(?: (?:[^\s"'&*!|>{\[#%@`].*|\[[\w., -]*]|"[^"\\]*"|'[^']*'|[|>][-+]?)(?: #.*)?)?"""
        val shape = Regex("""(?:  ){0,4}(?:#.*|[\w-]+:$value)| {6}- [\w-]+:$value| {10,}\S.*""")
        val opener = Regex("""( *)(- )?[\w-]+:""")
        var opened: Int? = null
        for ((i, line) in raw.lines().withIndex()) {
            if (line.isBlank()) continue
            rule(shape.matches(line), "ci-kotlin.yml:${i + 1} is in the layout repoRules reads")
            if (line.trimStart().startsWith("#")) continue
            val indent = line.length - line.trimStart().length
            opened?.let { rule(indent == it + 2 || indent <= it, "ci-kotlin.yml:${i + 1} sits 2 spaces deeper than the key that opens its block, or no deeper") }
            opened = opener.matchEntire(line)?.let { it.groupValues[1].length + it.groupValues[2].length }?.takeIf { it < 10 }
        }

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
        val steps = Regex("^ {6}- ", RegexOption.MULTILINE)
        for (step in ci.split(steps).drop(1)) {
            if (Regex("^(?: {8})?uses: actions/checkout@", setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE)).containsMatchIn(step)) {
                rule(
                    Regex("^(?: {8})?with:\n(?: {10}.*\n)*? {10}persist-credentials: false\n", RegexOption.MULTILINE).containsMatchIn(step) &&
                        step.split("persist-credentials").size == 2,
                    "ci-kotlin.yml checks out with persist-credentials: false, set once under with:",
                )
            }
        }
        for (run in Regex("^ {6}(?:- | {2})run:(.*(?:\n(?: {10,}.*| *$))*)", RegexOption.MULTILINE).findAll(raw)) {
            val script = run.groupValues[1]
            rule("\${{" !in script, "ci-kotlin.yml: `run:${script.lineSequence().first()}` takes expressions through env:, not inline")
        }

        val checkJob = Regex("^jobs:\n(?: .*\n)*?  check:\n((?: {4}.*\n)*)", RegexOption.MULTILINE).find(ci)?.groupValues?.get(1).orEmpty()
        rule(
            !Regex("^ {4}(?:if|continue-on-error|defaults):", RegexOption.MULTILINE).containsMatchIn(checkJob) &&
                !Regex("^defaults:", RegexOption.MULTILINE).containsMatchIn(ci),
            "ci-kotlin.yml: the check job has no if:, continue-on-error or defaults, and the workflow has no defaults",
        )
        val arg = "(?:--no-daemon|--stacktrace|--info|--continue|--warning-mode=\\w+|\\w[\\w:-]*)"
        val gradle = Regex("(?:name: .*\n {8})?run: \\./gradlew(?: $arg)*? (?:check|build)(?: $arg)*\n(?: {8}name: .*\n)?")
        rule(
            checkJob.split(steps).drop(1).any { gradle.matches(it) },
            "ci-kotlin.yml: the check job has a step that only runs `./gradlew check` (or build), with no flag but --no-daemon, --stacktrace, --info, --continue or --warning-mode=",
        )
        val calls = Regex("gradlew\\b[^\n&|;]*").findAll(raw.replace("\\\n", " ")).map { it.value }.toList()
        val refused = Regex("\\s(?:-[FIMx]|--dependency-verification|--write-verification-metadata|--export-keys|--init-script|--exclude-task)")
        for (call in calls) {
            rule(!refused.containsMatchIn(call), "ci-kotlin.yml: `$call` passes no flag that turns off or replaces dependency verification, or excludes a task")
        }

        if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "Broken repo rules (see AGENTS.md):\n") { "- $it" })
    }
}

tasks.check {
    dependsOn(repoRules)
}
