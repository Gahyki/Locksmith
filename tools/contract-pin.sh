#!/usr/bin/env bash
# contract-pin: contract/ is a byte copy of main's contract/ at the commit in contract/UPSTREAM, which is on main.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

fail() {
  echo "contract-pin: $*" >&2
  exit 1
}

[[ -f contract/UPSTREAM ]] || fail "contract/UPSTREAM is missing."
upstream=$(<contract/UPSTREAM)
[[ $upstream =~ ^[0-9a-f]{40}$ ]] || fail "contract/UPSTREAM must hold one full commit id from main, in lowercase hex."
[[ -z $(git status --porcelain -- contract) ]] || fail "contract/ has changes that aren't committed."

(cd contract/migrations && sha256sum --check --strict --quiet SHA256SUMS) || fail "a migration doesn't match contract/migrations/SHA256SUMS."
listed=$(cut -d' ' -f3- contract/migrations/SHA256SUMS)
present=$(cd contract/migrations && LC_ALL=C ls -1 -- *.sql)
[[ $listed == "$present" ]] || fail "contract/migrations/SHA256SUMS doesn't list exactly the migrations, in name order."

# A CI checkout is shallow and holds only the commit under test. UPSTREAM's commit comes first, so main's fetch stops there.
if [[ $(git rev-parse --is-shallow-repository) == true ]] && ! git cat-file -e "$upstream^{commit}" 2>/dev/null; then
  git fetch --no-tags --depth=1 origin "$upstream" || fail "origin has no commit $upstream."
fi
git fetch --no-tags origin main || fail "can't fetch main from origin."
main=$(git rev-parse FETCH_HEAD)
git merge-base --is-ancestor "$upstream" "$main" 2>/dev/null || fail "contract/UPSTREAM names $upstream, which isn't on origin's main ($main)."

if ! git diff --quiet "$upstream" HEAD -- contract ':!contract/UPSTREAM'; then
  git diff --stat "$upstream" HEAD -- contract ':!contract/UPSTREAM' >&2 || true
  fail "contract/ differs from main's at $upstream. It changes only through the sync PR from main."
fi
echo "contract/ is main's at $upstream."
