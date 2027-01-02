# AGENTS.md

This is the `kotlin` branch of Locksmith: the Kotlin implementation, a Spring Boot starter over an engine that needs no Spring context. It serves the same HTTP contract as the TypeScript library on `main` (the same routes, cookies, tables, migrations, CLI and settings file), so a site can switch between the two by redeploying.

## Branches

- `kotlin` is an orphan branch. It shares no history with `main`, and the two never merge in either direction. Every change lands by pull request into `kotlin`.
- Dependabot config and scheduled workflows live on `main`, including those for this branch.

## Build

- Java 25 (Temurin) and the Gradle wrapper. `check` also runs `tools/contract-pin-test.sh`, which needs bash, git 2.32 or later, tar, `cmp` (diffutils) and GNU coreutils (`sha256sum`).
- `./gradlew --no-daemon check` runs CI's `check` job. The `contract-pin` job is `tools/contract-pin.sh`, which uses the network. `./gradlew help` checks the build files alone.
- Artifacts come from Maven Central only, declared once in `settings.gradle.kts`. Build files use the Kotlin DSL (`*.gradle.kts`, no Groovy `*.gradle`) and declare no repositories and no `buildscript` block.

## Contract

- `contract/` is a byte copy of `main`'s `contract/` at the `main` commit named in `contract/UPSTREAM`. Never edit it here: it changes only through the sync PR from `main`, which replaces it and rewrites `UPSTREAM`.
- `tools/contract-pin.sh` is the `contract-pin` check, and runs locally too: `UPSTREAM` is one full commit id and a line end, `migrations/SHA256SUMS` is exactly `sha256sum`'s lines for the migrations in name order, `UPSTREAM` is on `origin`'s `main`, and `contract/` equals `UPSTREAM`'s. Each run fetches `main` from `origin`; a shallow clone fetches `UPSTREAM`'s commit first, so that fetch stops there. In a shallow clone that already holds `main`'s tip with no history (after `git fetch --depth=1 origin main`, say), the pin can't find `UPSTREAM` in `main`'s history and blames `UPSTREAM`; run `git fetch --unshallow origin` first. `tools/contract-pin-test.sh`, part of `check`, runs it on throwaway repos. `./gradlew verifyContract`, part of `check`, checks the same two forms with no network; change both together.
- The pin doesn't check that the copy is `main`'s newest: a copy of an older `main` commit passes. `main`'s daily `Contract drift` workflow fails while `kotlin`'s `contract/` differs from `main`'s.
- The pin compares committed files, not the ones checkout writes, and `.gitattributes` decides those: with a line such as `contract/**/*.json text eol=crlf`, the JSON files on disk get CRLF line ends and the pin still passes.

## Dependency verification

`gradle/verification-metadata.xml` has Gradle check every artifact it resolves, plugins included: its PGP signature against the trusted keys (`--export-keys` writes them to `gradle/verification-keyring.keys`), and its sha256 where one is listed. Keep both checks on. `./gradlew repoRules`, part of `check`, reads the file with Gradle's own reader, so it sees what Gradle sees: a check left out or commented out takes Gradle's default (verify-metadata on, verify-signatures off). It fails if the file is missing (Gradle then verifies nothing), if either check is off, if it trusts artifacts, if verification runs in any mode but strict, or if a build file turns it off.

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

`.github/workflows/ci-kotlin.yml` is the `CI (kotlin)` workflow. Its `check` and `contract-pin` jobs are the required checks on `kotlin`, and the `kotlin` ruleset must list both: a job it doesn't list can fail, or be deleted by the PR itself, and the PR still merges.

- `check` validates `gradle-wrapper.jar` first. It runs `./gradlew --no-daemon check` in a step with only `name:` and `run:`, with no flag but `--no-daemon`, `--stacktrace`, `--info`, `--continue` or `--warning-mode=`, and nothing after the call.
- `contract-pin` has a step that is only `run: tools/contract-pin.sh`, with no `name:` and nothing after the call.
- Neither job has `if:`, `needs:`, `continue-on-error` or `defaults`, and the workflow has no `defaults`. In both jobs, checkout has no input but `persist-credentials: false`.

The repo is public, so pull requests from forks run this workflow, and GitHub gives those runs a read-only token and no secrets. Keep it that way:

- `ci-kotlin.yml`: the triggers stay `push`, `pull_request` and `workflow_dispatch`; `permissions` stays `contents: read`, set once at the top; no secrets, which belong only in the release and smoke environments.
- Every workflow: no `pull_request_target` or `workflow_run` trigger; checkout keeps `persist-credentials: false` under `with:`; `run:` steps take `${{ }}` values through `env:`, never inline; no `./gradlew` flag that turns off or replaces verification, or excludes a task; every action pinned to a full commit SHA with its version in a comment.
- Every workflow restores no cache: it uses only the actions on `repoRules`' list (`actions/checkout`, `actions/setup-java`, `actions/upload-artifact`, `gradle/actions/wrapper-validation`) and sets no `cache:` input. Other actions may restore one, some by default, so check that a new action restores none before adding it to the list. Runs on `kotlin` can restore entries that runs on `main`, the default branch, wrote, and a restored Gradle distribution runs without its `distributionSha256Sum` check.
- Jobs run on GitHub-hosted runners. Never register a self-hosted runner on this repo: a fork PR sets `runs-on` in its own copy of the workflow.

`repoRules` checks all of these but the runner rule. It catches slips, not a PR that sets out to change them: a pull request runs the workflow, build files and scripts as that PR has them, so a PR that changes `.github/`, `tools/`, `gradlew`, a build file or `gradle/` defines its own `check` and `contract-pin`, and one that changes `.gitattributes` changes the files checkout writes, `contract/`'s included. Read those diffs before merging.

`repoRules` reads each workflow as text, so it accepts one layout and fails on any other: keys at 0, 2, 4, 6 or 8 spaces; steps as `- ` items at 6 under `steps:`; each block 2 spaces deeper than the key that opens it; `run:` scripts and other block text at 10 or more; quoted values on one line; flow lists of plain words only (`[kotlin]`); LF line ends; no flow mappings, anchors, aliases, tags or indent digits after `|`. Keep that layout, or change `repoRules` in the same PR.

## Public repo

- Everything committed is public: code, tests, resources and commit messages. None of it names a local path, a machine's host name, an internal tool or a work email.
- Library code, defaults, resources and samples are site-neutral: no owner's name, domain or email. Package coordinates and publishing metadata are the exception.
- Test secrets are generated per run or are obvious dummies.

## Writing

- Few code comments: one plain line where the reason isn't obvious.
- Commit with explicit paths (`git add <path>…`).
