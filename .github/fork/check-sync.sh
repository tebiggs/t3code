#!/usr/bin/env bash
# Runs what fork-release.yml runs on a pull request, plus a format check, and
# stops at the first failure. Keep the steps the same as that workflow's
# `checks` and `bundle` jobs.
#
#   anchor --remote --type large .github/fork/check-sync.sh
#   .github/fork/check-sync.sh --workflows   checks only the workflow files, on any x64 CPU
#
# Uncommitted changes count. The lint step runs out of memory in the default
# 8 GB sandbox. The script needs a CPU with AVX, because oxfmt and oxlint do. It
# refuses to run without one: the lint step also reports the type errors,
# so a run that skipped it would miss what fails most often.

set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [[ "${1:-}" != --workflows ]] && .github/fork/fmt-fallback.sh --needed; then
  echo "check-sync: this CPU has no AVX. Run: anchor --remote --type large .github/fork/check-sync.sh" >&2
  exit 2
fi

# vp is a workspace dependency and is often not installed globally.
export PATH="$PWD/node_modules/.bin:$PATH"

step=setup
trap 'code=$?; ((code == 0)) || echo "check-sync: FAILED at: $step (exit $code, after ${SECONDS}s)" >&2' EXIT

# A sandbox can replace its home directory while the script runs. The old working
# directory then has another path, and Vitest fails when it sees both paths.
reenter() { cd "$PWD"; }

run() {
  local name="$1" start=$SECONDS
  shift
  step="$name"
  reenter
  echo "check-sync: $name"
  "$@"
  echo "check-sync: $name passed in $((SECONDS - start))s"
}

# The tests need the Node.js version CI uses, which the sandbox does not have.
use_node() {
  local version name dir
  version="v$(node -p 'require("./package.json").engines.node')"
  [[ "$(node --version)" == "$version" ]] && return
  name="node-$version-linux-x64"
  dir="$HOME/.cache/check-sync"
  if [[ ! -x "$dir/$name/bin/node" ]]; then
    mkdir -p "$dir"
    curl -fsSL --retry 3 -o "$dir/$name.tar.xz" "https://nodejs.org/dist/$version/$name.tar.xz"
    curl -fsSL --retry 3 "https://nodejs.org/dist/$version/SHASUMS256.txt" |
      grep " $name.tar.xz\$" | (cd "$dir" && sha256sum --check --quiet)
    tar -xJf "$dir/$name.tar.xz" -C "$dir"
  fi
  export PATH="$dir/$name/bin:$PATH"
}

# Checks the two workflow files GitHub runs in the fork, mainly that
# fork-release.yml passes only inputs release-desktop.yml has. GitHub refuses to
# start a workflow that breaks this, so the PR would get no checks. Upstream's
# other workflows are disabled here. No actionlint release knows the background
# and wait steps GitHub runs in release-desktop.yml, so `workflows` ignores those
# two messages. Remove them when a newer version below supports the steps.
ACTIONLINT_VERSION=1.7.12
ACTIONLINT_SHA256=8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8

workflows() {
  local dir="$HOME/.cache/check-sync/actionlint-$ACTIONLINT_VERSION"
  if [[ ! -x "$dir/actionlint" ]]; then
    mkdir -p "$dir"
    curl -fsSL --retry 3 -o "$dir/actionlint.tar.gz" \
      "https://github.com/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz"
    sha256sum --check --quiet <<< "$ACTIONLINT_SHA256  $dir/actionlint.tar.gz"
    tar -xzf "$dir/actionlint.tar.gz" -C "$dir" actionlint
  fi
  # Without shellcheck and pyflakes, the result does not depend on what is installed.
  "$dir/actionlint" -oneline -shellcheck= -pyflakes= \
    -ignore '^unexpected key "background" for step ' \
    -ignore '^step must run script with "run" section or run action with "uses" section$' \
    .github/workflows/fork-release.yml .github/workflows/release-desktop.yml
}

fetch_bases() {
  local tag
  local -a depth=()
  # A depth limit would cut the history of a full clone.
  [[ "$(git rev-parse --is-shallow-repository)" == false ]] || depth=(--depth=1)
  tag="$(tr -d '[:space:]' < .github/fork/upstream-tag)"
  git fetch --quiet --no-tags "${depth[@]}" https://github.com/pingdotgg/t3code.git "refs/tags/$tag"
  upstream="$(git rev-parse FETCH_HEAD)"
  git fetch --quiet --no-tags "${depth[@]}" https://github.com/tebiggs/t3code.git refs/heads/main
  main="$(git rev-parse FETCH_HEAD)"
}

# Stores the checkout, with its uncommitted and new files, as a git tree. In a
# sandbox's partial clone, git 2.43 crashes when it compares a commit with
# uncommitted files. Uses a copy of the index, so nothing gets staged.
snapshot() {
  local index
  index="$(mktemp)"
  # Keeps the timestamp, which git compares with file times to find recent edits.
  cp -p "$(git rev-parse --git-path index)" "$index"
  GIT_INDEX_FILE="$index" git add --all
  tree="$(GIT_INDEX_FILE="$index" git write-tree)"
  rm "$index"
}

# The files that differ from the given commit. Read it with a plain assignment:
# Bash ignores a failure inside `< <(...)`, and an empty list would pass without
# checking anything.
changed_from() {
  git diff --name-only --no-renames --diff-filter=d "$1" "$tree"
}

# Only the files this change wrote by hand: those that match neither upstream
# nor the fork's main. CI has no format check, so main can hold older problems.
format() {
  local from_upstream from_main
  local -a files
  from_upstream="$(changed_from "$upstream" | sort)"
  from_main="$(changed_from "$main" | sort)"
  mapfile -t files < <(comm -12 <(echo "$from_upstream") <(echo "$from_main") | grep .)
  if ((${#files[@]})); then
    vp fmt --check --no-error-on-unmatched-pattern "${files[@]}" && return
    echo "check-sync: to fix a file, run: anchor --remote --fetch <file> -- node_modules/.bin/vp fmt <file>" >&2
    return 1
  else
    echo "check-sync: no files to format"
  fi
}

build_libraries() {
  pkg-config --exists libsecret-1 2> /dev/null && return
  sudo apt-get update -qq
  sudo apt-get install -y -qq libsecret-1-dev pkg-config > /dev/null
}

# The test files the fork changes, and the tests beside source files it changes.
fork_tests() {
  local file dir rel base candidate package files changed
  local -a candidates
  local -A tests=([apps/server]=" src/provider/AgentContextBudget.test.ts")
  changed="$(changed_from "$upstream")"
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
  done <<< "$changed"

  for dir in "${!tests[@]}"; do
    package="$(node -p 'require(process.argv[1]).name' "./$dir/package.json")"
    files="$(tr ' ' '\n' <<< "${tests[$dir]}" | sort -u | xargs)"
    step="fork tests in $package"
    reenter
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

run "workflow files" workflows
[[ "${1:-}" != --workflows ]] || exit 0
run "Node.js version" use_node
run "install dependencies" pnpm install --frozen-lockfile
run "fetch upstream's tag and the fork's main" fetch_bases
run "list changed files" snapshot
run "format" format
run "i18n catalogs" vp run i18n:check
run "Electron runtime" vp run --filter @t3tools/desktop ensure:electron
run "typecheck and lint" vp exec effect-tsgo vp check --no-fmt
run "browser secret helper build libraries" build_libraries
run "fork tests" fork_tests
run "JS bundle" bundle
echo "check-sync: all checks passed in ${SECONDS}s"
