#!/usr/bin/env bash
# Runs what fork-release.yml runs on a pull request, plus the format check, and
# stops at the first failure. Keep the steps the same as that workflow's
# `checks` and `bundle` jobs.
#
#   anchor --remote .github/fork/check-sync.sh
#
# Uncommitted changes count. It needs a CPU with AVX, because oxfmt and oxlint
# do. It refuses to run without one: the lint step also reports the type errors,
# so a run that skipped it would miss what fails most often.

set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if .github/fork/fmt-fallback.sh --needed; then
  echo "check-sync: this CPU has no AVX. Run: anchor --remote .github/fork/check-sync.sh" >&2
  exit 2
fi

# vp is a workspace dependency and is often not installed globally.
export PATH="$PWD/node_modules/.bin:$PATH"

step=setup
trap 'echo "check-sync: FAILED at: $step (after ${SECONDS}s)" >&2' ERR

run() {
  step="$1"
  shift
  local start=$SECONDS
  echo "check-sync: $step"
  "$@"
  echo "check-sync: $step passed in $((SECONDS - start))s"
}

build_libraries() {
  pkg-config --exists libsecret-1 2> /dev/null && return
  sudo apt-get update -qq
  sudo apt-get install -y -qq libsecret-1-dev pkg-config > /dev/null
}

# The test files the fork changes, and the tests beside source files it changes.
fork_tests() {
  local tag file dir rel base candidate package files
  local -a candidates
  tag="$(tr -d '[:space:]' < .github/fork/upstream-tag)"
  git fetch --quiet --no-tags --depth=1 https://github.com/pingdotgg/t3code.git "refs/tags/$tag"
  local -A tests=([apps/server]=" src/provider/AgentContextBudget.test.ts")
  while read -r file; do
    [[ "$file" =~ ^((apps|packages)/[^/]+|scripts)/(.+)$ ]] || continue
    dir="${BASH_REMATCH[1]}"
    rel="${BASH_REMATCH[3]}"
    if [[ "$rel" =~ \.test\.tsx?$ ]]; then
      candidates=("$rel")
    else
      base="${rel%.*}"
      candidates=("$base.test.ts" "$base.test.tsx" "$base.browser.test.ts" "$base.browser.test.tsx")
    fi
    for candidate in "${candidates[@]}"; do
      if [[ -f "$dir/$candidate" ]]; then
        tests[$dir]+=" $candidate"
      fi
    done
  done < <(git diff --name-only FETCH_HEAD && git ls-files --others --exclude-standard)

  for dir in "${!tests[@]}"; do
    package="$(node -p 'require(process.argv[1]).name' "./$dir/package.json")"
    files="$(tr ' ' '\n' <<< "${tests[$dir]}" | sort -u | xargs)"
    step="fork tests in $package"
    case "$package" in
      @t3tools/web) node apps/web/node_modules/playwright/cli.js install --with-deps --only-shell chromium ;;
      t3) node apps/server/node_modules/playwright-core/cli.js install --with-deps --only-shell chromium ;;
    esac
    # shellcheck disable=SC2086 # one argument per test file
    vp run --filter "$package" test $files
  done
}

bundle() {
  local name
  for name in T3CODE_CLERK_PUBLISHABLE_KEY T3CODE_CLERK_JWT_TEMPLATE \
    T3CODE_CLERK_CLI_OAUTH_CLIENT_ID T3CODE_RELAY_URL; do
    export "$name=$(sed -n "s/^$name=//p" .env.example)"
  done
  T3CODE_TELEMETRY_CHANNEL=dev vp run build:desktop
}

run "install dependencies" pnpm install --frozen-lockfile
run "format" vp fmt --check
run "i18n catalogs" vp run i18n:check
run "Electron runtime" vp run --filter @t3tools/desktop ensure:electron
run "typecheck and lint" vp exec effect-tsgo vp check --no-fmt
run "browser secret helper build libraries" build_libraries
run "fork tests" fork_tests
run "JS bundle" bundle
echo "check-sync: all checks passed in ${SECONDS}s"
