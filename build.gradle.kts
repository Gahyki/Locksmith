import org.gradle.api.artifacts.verification.DependencyVerificationMode
import org.gradle.api.internal.artifacts.verification.serializer.DependencyVerificationsXmlReader

plugins {
    base
}

val repoRules = tasks.register("repoRules") {
    group = LifecycleBasePlugin.VERIFICATION_GROUP
    description = "Checks that dependency verification stays on, that the workflows stay safe for pull requests from forks, and that contract-pin runs."
    val root = layout.projectDirectory.asFile
    val buildScripts = fileTree(root) {
        include("**/*.gradle.kts", "**/*.gradle")
        exclude("**/build/**", ".gradle/**")
    }
    val mode = gradle.startParameter.dependencyVerificationMode
    val javaRange = "locksmith-core/src/main/kotlin/com/gahyki/locksmith/crypto/JavaRange.kt"
    doLast {
        val problems = mutableListOf<String>()
        fun rule(ok: Boolean, problem: String) {
            if (!ok) problems += problem
        }

        rule(mode == DependencyVerificationMode.STRICT, "dependency verification runs in $mode mode, not strict")
        // Gradle's own reader (internal), so comments and markup count as they do for Gradle.
        val config = runCatching {
            root.resolve("gradle/verification-metadata.xml").inputStream().use { DependencyVerificationsXmlReader.readFromXml(it).configuration }
        }.onFailure {
            problems += "gradle/verification-metadata.xml is missing or Gradle can't read it (without it, Gradle verifies nothing): ${it.message}"
        }.getOrNull()
        if (config != null) {
            rule(config.isVerifyMetadata, "gradle/verification-metadata.xml turns verify-metadata off")
            rule(config.isVerifySignatures, "gradle/verification-metadata.xml turns verify-signatures off")
            rule(config.trustedArtifacts.isEmpty(), "gradle/verification-metadata.xml trusts artifacts")
        }
        // The brackets keep this file from matching itself.
        val buildscriptBlock = Regex("\\b[b]uildscript\\b")
        val verificationOff = Regex("\\b[d]isableDependencyVerification\\b")
        for (script in buildScripts) {
            val name = script.relativeTo(root)
            val text = script.readText()
            rule(script.name.endsWith(".gradle.kts"), "$name is a Groovy build file; build files use the Kotlin DSL (*.gradle.kts)")
            rule(!buildscriptBlock.containsMatchIn(text), "$name has a build-script block")
            rule(!verificationOff.containsMatchIn(text), "$name turns dependency verification off for a configuration")
        }

        val workflows = root.resolve(".github/workflows")
            .listFiles { file -> file.isFile && file.extension.lowercase() in setOf("yml", "yaml") }.orEmpty().sortedBy { it.name }
        fun yaml(raw: String) = raw.lines().filterNot { it.isBlank() || it.trimStart().startsWith("#") }.joinToString("\n", postfix = "\n")
        val pin = Regex("\\s*(?:- )?uses: [\\w.-]+/[\\w.-]+(?:/[\\w.-]+)*@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+")
        // Actions known to restore no cache; any other may, some by default.
        val actions = setOf("actions/checkout", "actions/setup-java", "actions/upload-artifact", "gradle/actions/wrapper-validation")
        // The rules after the layout rule read this layout only, so any other layout fails.
        val value = """(?: (?:[^\s"'&*!|>{\[#%@`].*|\[[\w., -]*]|"[^"\\]*"|'[^']*'|[|>][-+]?)(?: #.*)?)?"""
        val shape = Regex("""(?:  ){0,4}(?:#.*|[\w-]+:$value)| {6}- [\w-]+:$value| {10,}\S.*""")
        val opener = Regex("""( *)(- )?[\w-]+:""")
        val steps = Regex("^ {6}- ", RegexOption.MULTILINE)
        val refused = Regex("\\s(?:-[FIMx]|--dependency-verification|--write-verification-metadata|--export-keys|--init-script|--exclude-task)")
        for (file in workflows) {
            val name = file.name
            val raw = file.readText()
            rule(!Regex("[\r\u0085\u2028\u2029]").containsMatchIn(raw), "$name breaks a line with something other than LF")
            var opened: Int? = null
            for ((i, line) in raw.lines().withIndex()) {
                if (line.isBlank()) continue
                rule(shape.matches(line), "$name:${i + 1} is not in the layout repoRules reads")
                if (line.trimStart().startsWith("#")) continue
                val indent = line.length - line.trimStart().length
                opened?.let { rule(indent == it + 2 || indent <= it, "$name:${i + 1} sits more than 2 spaces deeper than the key that opens its block") }
                opened = opener.matchEntire(line)?.let { it.groupValues[1].length + it.groupValues[2].length }?.takeIf { it < 10 }
            }
            for (line in raw.lines().filter { Regex("^\\s*(?:- )?uses:").containsMatchIn(it) }) {
                rule(pin.matches(line), "$name: `${line.trim()}` is not pinned to a full commit SHA with its version in a comment")
                val action = line.substringAfter("uses:").trim().substringBefore("@").substringBefore(" ")
                rule(action.lowercase() in actions, "$name uses `$action`, which is not on repoRules' list of actions that restore no cache")
            }
            val text = yaml(raw)
            rule(!Regex("\\b(?:pull_request_target|workflow_run)\\b").containsMatchIn(text), "$name runs on pull_request_target or workflow_run")
            rule(!Regex("^\\s*cache:", setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE)).containsMatchIn(text), "$name sets a cache: input, which restores a cache")
            rule(!Regex("org\\.gradle\\.dependency\\.verification").containsMatchIn(text), "$name sets org.gradle.dependency.verification, which can turn dependency verification off")
            for (step in text.split(steps).drop(1)) {
                if (Regex("^(?: {8})?uses: actions/checkout@", setOf(RegexOption.MULTILINE, RegexOption.IGNORE_CASE)).containsMatchIn(step)) {
                    rule(
                        Regex("^(?: {8})?with:\n(?: {10}.*\n)*? {10}persist-credentials: false\n", RegexOption.MULTILINE).containsMatchIn(step) &&
                            step.split("persist-credentials").size == 2,
                        "$name: a checkout step doesn't set persist-credentials: false, once, under with:",
                    )
                }
            }
            val runs = Regex("^ {6}(?:- | {2})run:(.*(?:\n(?: {10,}.*| *$))*)", RegexOption.MULTILINE).findAll(raw).map { it.groupValues[1] }.toList()
            for (script in runs) {
                rule("\${{" !in script, "$name: `run:${script.lineSequence().first()}` puts an expression inline; pass it through env:")
            }
            // Outside a `|` block, YAML folds a run's later lines into the same command line.
            val folded = runs.filterNot { it.trimStart().startsWith("|") }.map { it.replace(Regex("\\s*\n\\s*"), " ") }
            val calls = (folded + raw.replace("\\\n", " ")).flatMap { text -> Regex("gradlew\\b[^\n&|;]*").findAll(text).map { it.value.trim() } }
            for (call in calls.distinct()) {
                rule(!refused.containsMatchIn(call), "$name: `$call` passes a flag that turns off or replaces dependency verification, or excludes a task")
            }
        }

        val ciRaw = workflows.find { it.name == "ci-kotlin.yml" }?.readText()
        rule(ciRaw != null, ".github/workflows/ci-kotlin.yml is missing")
        if (ciRaw != null) {
            val ci = yaml(ciRaw)
            fun block(key: String) = Regex("^$key:\n((?: .*\n)*)", RegexOption.MULTILINE).find(ci)?.groupValues?.get(1)
            rule(
                block("on") == "  push:\n    branches: [kotlin]\n  pull_request:\n  workflow_dispatch:\n",
                "ci-kotlin.yml's triggers are not exactly push to kotlin, pull_request and workflow_dispatch",
            )
            rule(
                block("permissions") == "  contents: read\n" && Regex("^\\s*permissions:", RegexOption.MULTILINE).findAll(ci).count() == 1,
                "ci-kotlin.yml sets permissions other than once, at the top, to contents: read",
            )
            rule(!Regex("\\$\\{\\{[^}]*\\bsecrets\\b|^\\s*secrets:", RegexOption.MULTILINE).containsMatchIn(ciRaw), "ci-kotlin.yml uses a secret")
            val checkJob = Regex("^jobs:\n(?: .*\n)*?  check:\n((?: {4}.*\n)*)", RegexOption.MULTILINE).find(ci)?.groupValues?.get(1).orEmpty()
            rule(
                !Regex("^ {4}(?:if|continue-on-error|defaults):", RegexOption.MULTILINE).containsMatchIn(checkJob) &&
                    !Regex("^defaults:", RegexOption.MULTILINE).containsMatchIn(ci),
                "ci-kotlin.yml: the check job has if:, continue-on-error or defaults, or the workflow has defaults",
            )
            val arg = "(?:--no-daemon|--stacktrace|--info|--continue|--warning-mode=\\w+|\\w[\\w:-]*)"
            val gradle = Regex("(?:name: .*\n {8})?run: \\./gradlew(?: $arg)*? (?:check|build)(?: $arg)*\n(?: {8}name: .*\n)?")
            rule(
                checkJob.split(steps).drop(1).any { gradle.matches(it) },
                "ci-kotlin.yml: no step in the check job runs only `./gradlew check` (or build) with no flag but --no-daemon, --stacktrace, --info, --continue or --warning-mode=",
            )

            val pinJob = Regex("^jobs:\n(?: .*\n)*?  contract-pin:\n((?: {4}.*\n)*)", RegexOption.MULTILINE).find(ci)?.groupValues?.get(1).orEmpty()
            rule(pinJob.isNotEmpty(), "ci-kotlin.yml has no contract-pin job")
            rule(
                !Regex("^ {4}(?:if|continue-on-error|defaults):", RegexOption.MULTILINE).containsMatchIn(pinJob),
                "ci-kotlin.yml: the contract-pin job has if:, continue-on-error or defaults",
            )
            rule(pinJob.split(steps).drop(1).any { it == "run: tools/contract-pin.sh\n" }, "ci-kotlin.yml: no step in the contract-pin job runs only tools/contract-pin.sh")
            val checkout = Regex("(?:name: .*\n {8})?uses: actions/checkout@[0-9a-f]{40} # v\\d+\\.\\d+\\.\\d+\n {8}with:\n {10}persist-credentials: false\n")
            rule(
                listOf(checkJob, pinJob).flatMap { it.split(steps).drop(1) }.filter { "actions/checkout@" in it }.all { checkout.matches(it) },
                "ci-kotlin.yml: a checkout step in check or contract-pin has an input other than persist-credentials: false, so it may not check out the commit under test",
            )
            val range = root.resolve(javaRange).takeIf { it.isFile }?.readText()?.let { source ->
                val bound = { name: String -> Regex("const val $name = (\\d+)\n").find(source)?.groupValues?.get(1)?.toInt() }
                bound("OLDEST")?.let { oldest -> bound("NEWEST")?.let { newest -> (oldest..newest).toList() } }
            }
            rule(range != null, "$javaRange has no OLDEST and NEWEST to read")
            val installed = Regex("^ {10}java-version: \\|\n((?: {12}\\d+\n)+)", RegexOption.MULTILINE).find(pinJob)?.groupValues?.get(1)
                ?.lines()?.filter { it.isNotBlank() }?.map { it.trim().toInt() }
            // The whole step, so nothing in it or on it lets a major's failure through.
            val loop = Regex(
                """(?:name: .*\n {8})?run: \|\n {10}for java in (\d+(?: \d+)*); do\n {12}\./gradlew --no-daemon :locksmith-core:test -PtestJava="\${'$'}java" """ +
                    """-Dorg\.gradle\.java\.installations\.fromEnv="JAVA_HOME_\${'$'}\{java}_X64"\n {10}done\n(?: {8}name: .*\n)?""",
            )
            val tested = pinJob.split(steps).drop(1).firstNotNullOfOrNull { loop.matchEntire(it) }?.groupValues?.get(1)?.split(" ")?.map { it.toInt() }
            rule(
                range != null && installed?.sorted() == range && tested == range,
                "ci-kotlin.yml: the contract-pin job doesn't install the Java majors JavaRange allows, $range, and test each in a step that is exactly AGENTS.md's `for java in` loop",
            )
        }

        if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "Broken repo rules (see AGENTS.md):\n") { "- $it" })
    }
}

val verifyContract = tasks.register("verifyContract") {
    group = LifecycleBasePlugin.VERIFICATION_GROUP
    description = "Checks contract/migrations/SHA256SUMS against the migrations, and that contract/UPSTREAM names one commit."
    val contract = layout.projectDirectory.dir("contract").asFile
    doLast {
        val problems = mutableListOf<String>()
        val migrations = contract.resolve("migrations")
        val names = migrations.list { _, name -> name.endsWith(".sql") }.orEmpty().sorted()
        val sums = names.joinToString("") { name ->
            val digest = java.security.MessageDigest.getInstance("SHA-256").digest(migrations.resolve(name).readBytes())
            "${java.util.HexFormat.of().formatHex(digest)}  $name\n"
        }
        if (names.isEmpty()) problems += "contract/migrations holds no migration"
        if (migrations.resolve("SHA256SUMS").takeIf { it.isFile }?.readText() != sums) {
            problems += "contract/migrations/SHA256SUMS doesn't list exactly the migrations with their sha256, in name order"
        }
        if (!Regex("[0-9a-f]{40}\n").matches(contract.resolve("UPSTREAM").takeIf { it.isFile }?.readText().orEmpty())) {
            problems += "contract/UPSTREAM doesn't hold one full commit id from main, in lowercase hex, and a line end"
        }
        if (problems.isNotEmpty()) throw GradleException(problems.joinToString("\n", "Broken contract copy (see AGENTS.md):\n") { "- $it" })
    }
}

val contractPinTest = tasks.register<Exec>("contractPinTest") {
    group = LifecycleBasePlugin.VERIFICATION_GROUP
    description = "Runs tools/contract-pin.sh in throwaway repos and checks what it accepts and refuses."
    commandLine("bash", "tools/contract-pin-test.sh")
    // As under a hook or `git rebase -x`. The script must clear them; if it doesn't, its git calls fail here.
    environment("GIT_DIR", "/dev/null")
    environment("GIT_INDEX_FILE", "/dev/null")
}

tasks.check {
    dependsOn(repoRules, verifyContract, contractPinTest)
}

// contract-pin's loop passes -PtestJava=<major>, which locksmith-core/build.gradle.kts turns into the test task's Java.
providers.gradleProperty("testJava").orNull?.let { major ->
    gradle.taskGraph.whenReady {
        val test = allTasks.find { it.path == ":locksmith-core:test" } as? Test
            ?: throw GradleException("-PtestJava=$major is given, but :locksmith-core:test doesn't run (see AGENTS.md)")
        val java = test.javaLauncher.get().metadata.languageVersion.asInt()
        if (java.toString() != major) throw GradleException("-PtestJava=$major runs :locksmith-core:test on Java $java (see AGENTS.md)")
    }
}
