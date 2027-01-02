#!/usr/bin/env bash
# Runs tools/contract-pin.sh in throwaway repos whose origin is a local bare repo, and checks what it accepts and refuses.
set -euo pipefail
# Hooks and `git rebase -x` export GIT_DIR and the like; left set, every git call below would write into the caller's repo.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
script="$(cd "$(dirname "$0")" && pwd)/contract-pin.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.invalid
origin="file://$work/origin.git"
git init -q --bare "$work/origin.git"

git init -q -b main "$work/main"
commit() {
  git -C "$work/main" add -A
  git -C "$work/main" commit -qm "$1"
  git -C "$work/main" rev-parse HEAD
}
echo readme > "$work/main/README"
before=$(commit "before the contract")
mkdir -p "$work/main/contract/migrations" "$work/main/contract/vectors"
echo 'create table a ();' > "$work/main/contract/migrations/0001_a.sql"
(cd "$work/main/contract/migrations" && sha256sum 0001_a.sql > SHA256SUMS)
echo '{}' > "$work/main/contract/vectors/a.json"
good=$(commit "contract")
echo 'create table b ();' > "$work/main/contract/migrations/0001_a.sql"
badSum=$(commit "a migration that its sum doesn't match")
echo 'create table a ();' > "$work/main/contract/migrations/0001_a.sql"
echo 'create table c ();' > "$work/main/contract/migrations/0002_c.sql"
unlisted=$(commit "a migration that isn't listed")
git -C "$work/main" push -q "$origin" main

# Branch $1 on origin, with main's contract/ at $2 and UPSTREAM $3 (default $2), in a repo that has none of main's commits.
kotlin() {
  local dir="$work/$1"
  git init -q -b "$1" "$dir"
  git -C "$dir" remote add origin "$origin"
  git -C "$work/main" archive "$2" contract | tar -x -C "$dir"
  printf '%s\n' "${3:-$2}" > "$dir/contract/UPSTREAM"
  git -C "$dir" add contract
  git -C "$dir" commit -qm "$1"
  git -C "$dir" push -q origin "$1"
}
# The way CI checks a branch out: one commit, shallow.
shallow() { git clone -q --depth=1 --branch "$1" "$origin" "$work/$1-ci"; }

failed=0
problem() {
  echo "contract-pin-test: $*" >&2
  failed=1
}
expect() {
  local out rc=0
  out=$(cd "$work/$1" && "$BASH" "$script" 2>&1) || rc=$?
  [[ $rc == "$2" && $out == *"$3"* ]] || problem "$1: wanted exit $2 and \"$3\", got exit $rc: $out"
}
shallowness() {
  [[ $(git -C "$work/$1" rev-parse --is-shallow-repository) == "$2" ]] || problem "$1: shallow should be $2"
}

kotlin full "$good"
expect full 0 "contract/ is main's at $good."
shallowness full false

shallow full
expect full-ci 0 "contract/ is main's at $good."
shallowness full-ci true
if git -C "$work/full-ci" cat-file -e "$before^{commit}" 2>/dev/null; then problem "full-ci: main's fetch went past UPSTREAM"; fi

kotlin edited "$good"
echo '{"x":1}' > "$work/edited/contract/vectors/a.json"
expect edited 1 "contract/ has changes that aren't committed."
git -C "$work/edited" commit -qam "edit the contract"
expect edited 1 "contract/ differs from main's at $good."

# A migration edited with its sum to match passes the sums check, so only the diff refuses it.
kotlin migration "$good"
echo 'create table b ();' > "$work/migration/contract/migrations/0001_a.sql"
(cd "$work/migration/contract/migrations" && sha256sum 0001_a.sql > SHA256SUMS)
git -C "$work/migration" commit -qam "edit a migration and its sum"
expect migration 1 "contract/ differs from main's at $good."

kotlin added "$good"
echo '# Contract' > "$work/added/contract/CONTRACT.md"
git -C "$work/added" add contract
git -C "$work/added" commit -qm "add a contract file"
expect added 1 "contract/ differs from main's at $good."

# An edit, then UPSTREAM pointed at the edit's commit. GitHub serves a PR's commits, so origin does too.
kotlin own "$good"
echo '{"x":1}' > "$work/own/contract/vectors/a.json"
git -C "$work/own" commit -qam "edit the contract"
own=$(git -C "$work/own" rev-parse HEAD)
git -C "$work/own" push -q origin "$own:refs/pull/1/head"
printf '%s\n' "$own" > "$work/own/contract/UPSTREAM"
git -C "$work/own" commit -qam "UPSTREAM names the edit"
git -C "$work/own" push -q origin own
shallow own
expect own-ci 1 "contract/UPSTREAM names $own, which isn't on origin's main"

kotlin short "$good" "${good:0:12}"
expect short 1 "contract/UPSTREAM must hold one full commit id"
kotlin no-line-end "$good"
printf '%s' "$good" > "$work/no-line-end/contract/UPSTREAM"
git -C "$work/no-line-end" commit -qam "UPSTREAM with no line end"
expect no-line-end 1 "contract/UPSTREAM must hold one full commit id"
kotlin blank-line "$good"
printf '%s\n\n' "$good" > "$work/blank-line/contract/UPSTREAM"
git -C "$work/blank-line" commit -qam "UPSTREAM with a blank line"
expect blank-line 1 "contract/UPSTREAM must hold one full commit id"

sums="SHA256SUMS doesn't list exactly the migrations with their sha256, in name order."
kotlin bad-sum "$badSum"
expect bad-sum 1 "$sums"
kotlin unlisted "$unlisted"
expect unlisted 1 "$sums"
# The right sums, but no line end after the last: sha256sum --check would take it.
kotlin sums-line-end "$good"
printf '%s' "$(<"$work/sums-line-end/contract/migrations/SHA256SUMS")" > "$work/sums-line-end/contract/migrations/SHA256SUMS"
git -C "$work/sums-line-end" commit -qam "SHA256SUMS with no line end"
expect sums-line-end 1 "$sums"

missing=ffffffffffffffffffffffffffffffffffffffff
kotlin missing "$good" "$missing"
shallow missing
expect missing-ci 1 "origin has no commit $missing."

mkdir "$work/no-tools"
PATH="$work/no-tools" expect full 1 "needs sha256sum"
mkdir "$work/no-cmp"
ln -s "$(command -v sha256sum)" "$work/no-cmp/sha256sum"
PATH="$work/no-cmp" expect full 1 "needs cmp"

exit "$failed"
