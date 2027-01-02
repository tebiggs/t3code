#!/usr/bin/env bash
# Formats the staged files on an x64 CPU without AVX, where vp's oxfmt and
# oxlint crash with an illegal instruction. .vite-hooks/pre-commit calls it.
#
#   fmt-fallback.sh --needed   exits 0 when this CPU has no AVX, 1 otherwise
#   fmt-fallback.sh            formats the staged files and stages the result
#
# It uses an older oxfmt that runs without AVX, with the `fmt` settings from
# vite.config.ts. The two versions format some code differently, so it leaves
# a file alone when the older version would also change the committed file.
# It does not lint. CI does.

set -Eeuo pipefail

# The newest version that runs without AVX. 0.80 and 0.81 crash.
OXFMT_VERSION=0.79.0

no_avx() {
  [[ "$(uname -sm)" == "Linux x86_64" && -r /proc/cpuinfo ]] && ! grep -qw avx /proc/cpuinfo
}

if [[ "${1:-}" == --needed ]]; then
  no_avx && exit 0
  exit 1
fi

cd "$(git rev-parse --show-toplevel)"
export LC_ALL=C
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# In a merge, files taken unchanged from either parent are already formatted.
parents=(HEAD)
git rev-parse --quiet --verify MERGE_HEAD > /dev/null && parents+=(MERGE_HEAD)
git diff --cached --name-only --no-renames --diff-filter=AM -z > "$tmp/staged"
if ((${#parents[@]} > 1)); then
  git diff --cached --name-only --no-renames --diff-filter=AM -z MERGE_HEAD > "$tmp/other"
  comm -z -12 "$tmp/staged" "$tmp/other" > "$tmp/both"
  mv "$tmp/both" "$tmp/staged"
fi

files=()
declare -A mode
while IFS= read -r -d '' file; do
  entry="$(git --literal-pathspecs ls-files --stage -- "$file")"
  [[ "$entry" == 100* ]] || continue # not a symlink or submodule
  files+=("$file")
  mode[$file]="${entry%% *}"
done < "$tmp/staged"
((${#files[@]})) || exit 0

oxfmt="$HOME/.cache/oxfmt-${OXFMT_VERSION%.*}/node_modules/.bin/oxfmt"
if [[ ! -x "$oxfmt" ]]; then
  npm install --silent --no-audit --no-fund --prefix "${oxfmt%/node_modules/*}" "oxfmt@$OXFMT_VERSION"
fi
config="$(node --input-type=module -e '
  const { default: config } = await import(process.argv[1]);
  console.log(JSON.stringify(config.fmt));
' "$PWD/vite.config.ts")"

# Ignore patterns are relative to the config file, so each copy gets its own.
mkdir "$tmp/new"
printf '%s\0' "${files[@]}" | git checkout-index -z --stdin --prefix="$tmp/new/"
cp -r "$tmp/new" "$tmp/original"
printf '%s\n' "$config" > "$tmp/new/.oxfmtrc.json"
(cd "$tmp/new" && "$oxfmt" --no-error-on-unmatched-pattern . > /dev/null)

declare -A disagrees
for parent in "${parents[@]}"; do
  base="$tmp/$parent"
  mkdir "$base"
  printf '%s\n' "$config" > "$base/.oxfmtrc.json"
  for file in "${files[@]}"; do
    git cat-file -e "$parent:$file" 2> /dev/null || continue
    mkdir -p "$base/$(dirname "$file")"
    git show "$parent:$file" > "$base/$file"
  done
  while IFS= read -r file; do
    disagrees[$file]=1
  done < <(cd "$base" && "$oxfmt" --list-different --no-error-on-unmatched-pattern . 2> /dev/null)
done

for file in "${files[@]}"; do
  cmp -s "$tmp/original/$file" "$tmp/new/$file" && continue
  if [[ -n "${disagrees[$file]:-}" ]]; then
    echo "pre-commit: left $file as staged, because oxfmt $OXFMT_VERSION and the repo's oxfmt format it differently" >&2
    continue
  fi
  blob="$(git hash-object -w --path="$file" "$tmp/new/$file")"
  git update-index --cacheinfo "${mode[$file]},$blob,$file"
  # Unstaged edits stay in the working copy as they are.
  if cmp -s "$tmp/original/$file" "$file"; then
    cat "$tmp/new/$file" > "$file"
  fi
  echo "pre-commit: formatted $file" >&2
done
echo "pre-commit: this CPU has no AVX, so oxfmt $OXFMT_VERSION formatted the staged files and lint was skipped. CI lints." >&2
