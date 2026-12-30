# AGENTS.md

This is the `kotlin` branch of Locksmith: the Kotlin implementation, a Spring Boot starter over an engine that needs no Spring context. It serves the same HTTP contract as the TypeScript library on `main` (the same routes, cookies, tables, migrations, CLI and settings file), so a site can switch between the two by redeploying.

## Branches

- `kotlin` is an orphan branch. It shares no history with `main`, and the two never merge in either direction. Every change lands by pull request into `kotlin`.
- Dependabot config and scheduled workflows live on `main`, including those for this branch.

## Build

- Java 25 (Temurin) and the Gradle wrapper.
- `./gradlew --no-daemon check` runs what CI runs. `./gradlew help` checks the build files alone.
- Artifacts come from Maven Central only, declared once in `settings.gradle.kts`. Build files use the Kotlin DSL (`*.gradle.kts`, no Groovy `*.gradle`) and declare no repositories and no `buildscript` block.

## Dependency verification

`gradle/verification-metadata.xml` has Gradle check every artifact it resolves, plugins included: its PGP signature against the trusted keys (`--export-keys` writes them to `gradle/verification-keyring.keys`), and its sha256 where one is listed. Keep both checks on. `./gradlew repoRules`, part of `check`, reads the file with Gradle's own reader, so a check that is commented out counts as off, as it does for Gradle. It fails if the file is missing (Gradle then verifies nothing), if either check is off, if it trusts artifacts, if verification runs in any mode but strict, or if a build file turns it off.

After adding or bumping a dependency or plugin, regenerate it with the tasks CI runs, each pass from an empty Gradle home. A warm one hides artifacts that only a fresh resolve asks for.

```sh
GRADLE_USER_HOME=$(mktemp -d) ./gradlew --no-daemon --write-verification-metadata sha256,pgp --export-keys check
# The first pass leaves out the sha256 of an artifact a trusted key signs; this adds it, so a signature that fails to download falls back to it.
GRADLE_USER_HOME=$(mktemp -d) ./gradlew --no-daemon --write-verification-metadata sha256 check
```

In this mode Gradle trusts whatever key signed a new artifact. Before committing, compare every new or changed trusted key with the fingerprint its project publishes, and say in the commit message why each new key is trusted.

## Gradle wrapper

`gradle/wrapper/gradle-wrapper.properties` pins the distribution by `distributionSha256Sum`. To move to version `<v>`, take `<sum>` from `https://services.gradle.org/distributions/gradle-<v>-bin.zip.sha256` and run this twice. The second run writes the new version's own scripts and jar. `repoRules` imports Gradle's internal reader for `verification-metadata.xml`. If a new version moves it, the build stops compiling until the import points at its new place.

```sh
./gradlew wrapper --gradle-version <v> --distribution-type bin --gradle-distribution-sha256-sum <sum>
```

## CI

`.github/workflows/ci-kotlin.yml` is the `CI (kotlin)` workflow. Its `check` job is the required check on `kotlin`, and it validates `gradle-wrapper.jar` first. It runs `./gradlew --no-daemon check` in a step with only `name:` and `run:`, with no flag but `--no-daemon`, `--stacktrace`, `--info`, `--continue` or `--warning-mode=`, and nothing after the call. The job has no `if:`, `continue-on-error` or `defaults`, and the workflow has no `defaults`. So a broken rule fails the required check.

The repo is public, so pull requests from forks run this workflow. Keep it safe for them: the triggers stay `push`, `pull_request` and `workflow_dispatch`; `permissions` stays `contents: read`, set once at the top; jobs use no secrets, which belong only in the release and smoke environments; checkout keeps `persist-credentials: false` under `with:`; `run:` steps take `${{ }}` values through `env:`, never inline; every action is pinned to a full commit SHA with its version in a comment. `repoRules` checks each of these.

`repoRules` reads `ci-kotlin.yml` as text, so it accepts one layout and fails on any other: keys at 0, 2, 4, 6 or 8 spaces; steps as `- ` items at 6 under `steps:`; each block 2 spaces deeper than the key that opens it; `run:` scripts and other block text at 10 or more; quoted values on one line; LF line ends; no flow mappings, anchors, aliases, tags or indent digits after `|`. Keep that layout, or change `repoRules` in the same PR.

## Public repo

- Everything committed is public: code, tests, resources and commit messages. None of it names a local path, a machine's host name, an internal tool or a work email.
- Library code, defaults, resources and samples are site-neutral: no owner's name, domain or email. Package coordinates and publishing metadata are the exception.
- Test secrets are generated per run or are obvious dummies.

## Writing

- Few code comments: one plain line where the reason isn't obvious.
- Commit with explicit paths (`git add <path>…`).
