# AGENTS.md

This is the `kotlin` branch of Locksmith: the Kotlin implementation, a Spring Boot starter over an engine that needs no Spring context. It serves the same HTTP contract as the TypeScript library on `main` (the same routes, cookies, tables, migrations, CLI and settings file), so a site can switch between the two by redeploying.

## Branches

- `kotlin` is an orphan branch. It shares no history with `main`, and the two never merge in either direction. Every change lands by pull request into `kotlin`.
- Dependabot config and scheduled workflows live on `main`, including those for this branch.

## Build

- Java 25 (Temurin) and the Gradle wrapper. `check` also runs `tools/contract-pin-test.sh`, which needs bash, git 2.28 or later, tar, `cmp` (diffutils) and GNU coreutils (`sha256sum`).
- `./gradlew --no-daemon check` runs CI's `check` job. The `contract-pin` job is `tools/contract-pin.sh`, which uses the network, plus the loop over Java majors in the CI section. `./gradlew help` checks the build files alone.
- Artifacts come from Maven Central only, declared once in `settings.gradle.kts`. Build files use the Kotlin DSL (`*.gradle.kts`, no Groovy `*.gradle`) and declare no repositories and no `buildscript` block.

## Modules

- Each library module is a top-level `locksmith-*` folder: `locksmith-core` today; `locksmith-server`, `locksmith-mail-smtp`, `locksmith-cli` and the Spring Boot `locksmith-spring-boot-*` modules come later. Sample apps live under `samples/`, and repo scripts under `tools/`.
- Packages are `com.gahyki.locksmith.*`. `locksmith-core` holds no server, HTTP or database code.

## Contract

- `contract/` is a byte copy of `main`'s `contract/` at the `main` commit named in `contract/UPSTREAM`. Never edit it here: it changes only through the sync PR from `main`, which replaces it and rewrites `UPSTREAM`.
- `tools/contract-pin.sh` is the `contract-pin` check, and runs locally too: `UPSTREAM` is one full commit id and a line end, `migrations/SHA256SUMS` is exactly `sha256sum`'s lines for the migrations in name order, `UPSTREAM` is on `origin`'s `main`, and `contract/` equals `UPSTREAM`'s. Each run fetches `main` from `origin`; a shallow clone fetches `UPSTREAM`'s commit first, so that fetch stops there. `tools/contract-pin-test.sh`, part of `check`, runs it on throwaway repos. `./gradlew verifyContract`, part of `check`, checks the same two forms with no network; change both together.
- `ContractVectorsTest` checks each file in `contract/vectors/` in the PR that ports the code it pins, with a check that reads the file. A file whose code comes later is skipped by name, with that PR, and may be listed before the sync brings it. An unlisted file fails the test. Most of the skipped files pin `locksmith-server` code: the first PR that checks one there moves this listing into `locksmith-core`'s test fixtures, so each module's vector test lists its own files.
- `ConfigCasesTest` runs every `config/cases.json` case that gives a Kotlin verdict, and fails on a case field it doesn't read. When `main` adds or changes a case the Kotlin reader doesn't pass yet, a kotlin PR lists its id in the test's `later` first, with the PR that passes it, so the sync PR that brings the case stays green. The PR that passes the case takes it off the list.

## Java range

Password hashes depend on the runtime's NFKC, so `JavaRange` allows only the Java majors on which `NodeText`'s NFKC gives the digest in `vectors/nfkc-node.txt`, for each code point alone: 25 to 27 today. On Java 25, some sequences of marks new in Unicode 17 still normalize differently from Node's (see `NodeText`).

`JavaRange.problem()` says why Locksmith must stay off on this runtime: another major, or `NodeText` no longer turning U+A7F1 into `S`. That second check fails only if the patch is gone, which the vector test catches too; on a runtime, the major is what it checks. Nothing calls it yet: the engine's off state and the CLI call it at startup, once they exist.

`contract-pin` runs `locksmith-core`'s tests on each allowed major, and `repoRules` checks that its list is `JavaRange`'s. Given `-PtestJava=<major>`, the root build fails unless `:locksmith-core:test` runs on that major. To add a major, make one change: raise `JavaRange.NEWEST`, add the major to that job's `java-version` list and loop, and run `./gradlew --no-daemon :locksmith-core:test -PtestJava=<major> -Dorg.gradle.java.installations.paths=<its JDK home>`. Keep the change only if every test passes. The NFKC vector test is the one that decides.

## Dependency verification

`gradle/verification-metadata.xml` has Gradle check every artifact it resolves, plugins included: its PGP signature against the trusted keys (`--export-keys` writes them to `gradle/verification-keyring.keys`), and its sha256 where one is listed. Keep both checks on. `./gradlew repoRules`, part of `check`, reads the file with Gradle's own reader, so it sees what Gradle sees: a check left out or commented out takes Gradle's default (verify-metadata on, verify-signatures off). It fails if the file is missing (Gradle then verifies nothing), if either check is off, if it trusts artifacts, if verification runs in any mode but strict, or if a build file turns it off.

After adding or bumping a dependency or plugin, regenerate it with the tasks CI runs, each pass from an empty Gradle home. A warm one hides artifacts that only a fresh resolve asks for.

```sh
GRADLE_USER_HOME=$(mktemp -d) ./gradlew --no-daemon --write-verification-metadata sha256,pgp --export-keys check
# The first pass leaves out the sha256 of an artifact a trusted key signs; this adds it, so a signature that fails to download falls back to it.
GRADLE_USER_HOME=$(mktemp -d) ./gradlew --no-daemon --write-verification-metadata sha256 check
```

Gradle keeps entries and keys that nothing resolves any more. After dropping a dependency, delete its `<component>` and `<trusted-key>` lines, and its block in the keyring, before the two passes.

In this mode Gradle trusts whatever key signed a new artifact. Before committing, compare every new or changed trusted key with the fingerprint its project publishes, and say in the commit message why each new key is trusted.

## Gradle wrapper

`gradle/wrapper/gradle-wrapper.properties` pins the distribution by `distributionSha256Sum`. To move to version `<v>`, take `<sum>` from `https://services.gradle.org/distributions/gradle-<v>-bin.zip.sha256` and run this twice. The second run writes the new version's own scripts and jar. `repoRules` imports Gradle's internal reader for `verification-metadata.xml`. If a new version moves it, the build stops compiling until the import points at its new place.

```sh
./gradlew wrapper --gradle-version <v> --distribution-type bin --gradle-distribution-sha256-sum <sum>
```

## CI

`.github/workflows/ci-kotlin.yml` is the `CI (kotlin)` workflow. Its `check` and `contract-pin` jobs are the required checks on `kotlin`.

- `check` validates `gradle-wrapper.jar` first. It runs `./gradlew --no-daemon check` in a step with only `name:` and `run:`, with no flag but `--no-daemon`, `--stacktrace`, `--info`, `--continue` or `--warning-mode=`, and nothing after the call. The job has no `if:`, `continue-on-error` or `defaults`, and the workflow has no `defaults`.
- `contract-pin` runs `tools/contract-pin.sh` in a step of its own. Then it runs `locksmith-core`'s tests on every major `JavaRange` allows, each in its `java-version` list too, in a step with only a `name:` and this `run:`:

  ```yaml
          run: |
            for java in 25 26 27; do
              ./gradlew --no-daemon :locksmith-core:test -PtestJava="$java" -Dorg.gradle.java.installations.fromEnv="JAVA_HOME_${java}_X64"
            done
  ```

  The job has no `if:`, `continue-on-error` or `defaults`. In both jobs, checkout has no input but `persist-credentials: false`.

The repo is public, so pull requests from forks run this workflow, and GitHub gives those runs a read-only token and no secrets. Keep it that way:

- `ci-kotlin.yml`: the triggers stay `push`, `pull_request` and `workflow_dispatch`; `permissions` stays `contents: read`, set once at the top; no secrets, which belong only in the release and smoke environments.
- Every workflow: no `pull_request_target` or `workflow_run` trigger; checkout keeps `persist-credentials: false` under `with:`; `run:` steps take `${{ }}` values through `env:`, never inline; no `./gradlew` flag that turns off or replaces verification, or excludes a task, and no `org.gradle.dependency.verification` anywhere (through `-D` or `GRADLE_OPTS` it turns verification off); every action pinned to a full commit SHA with its version in a comment.
- Every workflow restores no cache: it uses only the actions on `repoRules`' list (`actions/checkout`, `actions/setup-java`, `actions/upload-artifact`, `gradle/actions/wrapper-validation`) and sets no `cache:` input. Other actions may restore one, some by default, so check that a new action restores none before adding it to the list. Runs on `kotlin` can restore entries that runs on `main`, the default branch, wrote, and a restored Gradle distribution runs without its `distributionSha256Sum` check.
- Jobs run on GitHub-hosted runners. Never register a self-hosted runner on this repo: a fork PR sets `runs-on` in its own copy of the workflow.

`repoRules` checks all of these but the runner rule. It catches slips, not a PR that sets out to change them: a pull request runs the workflow and build files as that PR has them, so a PR that changes `.github/`, a build file or `gradle/` defines its own `check`. Read those diffs before merging.

`repoRules` reads each workflow as text, so it accepts one layout and fails on any other: keys at 0, 2, 4, 6 or 8 spaces; steps as `- ` items at 6 under `steps:`; each block 2 spaces deeper than the key that opens it; `run:` scripts and other block text at 10 or more; quoted values on one line; flow lists of plain words only (`[kotlin]`); LF line ends; no flow mappings, anchors, aliases, tags or indent digits after `|`. Keep that layout, or change `repoRules` in the same PR.

## Public repo

- Everything committed is public: code, tests, resources and commit messages. None of it names a local path, a machine's host name, an internal tool or a work email. `gradle/verification-keyring.keys` is the exception for emails: Gradle exports each signing key with its signer's public user id.
- Library code, defaults, resources and samples are site-neutral: no owner's name, domain or email. Package coordinates and publishing metadata are the exception.
- Test secrets are generated per run or are obvious dummies.

## Writing

- Few code comments: one plain line where the reason isn't obvious.
- Commit with explicit paths (`git add <path>…`).
