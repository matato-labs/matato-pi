#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "$*" >&2; exit 1; }

help() {
  cat <<'HELP'
Usage: bash scripts/release.sh

Check gh authentication, fetch origin tags, select and validate the version,
build one Linux AppImage, then publish it.
Optional debugging commands:
       bash scripts/release.sh version [--ci]
       bash scripts/release.sh status <version>
       bash scripts/release.sh draft-version
       bash scripts/release.sh build <version>
       bash scripts/release.sh publish <version>

Native Linux x86_64/aarch64 builds only. Requires Node 24+, npm, Git,
authenticated gh, jq, appimagetool on PATH and native Electron build tools.
version uses Conventional Commits and stable tags on main. It fails when no
release is needed. CI mode adds a patch for otherwise untagged changed HEAD.
status prints missing, draft or published only for the exact checked-out HEAD.
Missing version dependencies are installed automatically.
build installs locked dependencies and stamps a temporary tracked-source copy.
Output: artifacts/matato-pi-<version>-<x86_64|aarch64>.AppImage.
Run the AppImage without arguments for desktop, or with backend for headless use.
Desktop requires host support for Electron's sandbox; it is never disabled.
AppImage does not install a system sandbox helper or desktop-menu entry.
publish creates or resumes a draft v<version>, uploads one AppImage, checks
the exact remote asset set, then publishes. It refuses changes to published
releases. No Actions storage.
HELP
}

validate_version() {
  [[ $1 =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail 'Expected stable major.minor.patch version'
}

detect_arch() {
  [[ $(uname -s) == Linux ]] || fail 'AppImage builds require Linux'
  case $(uname -m) in
    x86_64) echo x86_64 ;;
    aarch64|arm64) echo aarch64 ;;
    *) fail 'Unsupported Linux architecture' ;;
  esac
}

build() {
  local version=$1 arch stage app_dir output
  arch=$(detect_arch)
  command -v appimagetool >/dev/null || fail 'Install appimagetool and add it to PATH'
  stage=$(mktemp -d)
  trap "rm -rf '$stage'" EXIT
  mkdir -p "$stage/source" artifacts
  git ls-files -z | tar --null -T - -cf - | tar -xf - -C "$stage/source"
  (
    cd "$stage/source"
    npm ci >&2
    npm ci --ignore-scripts --prefix pi-package >&2
    npm version "$version" --no-git-tag-version --ignore-scripts --allow-same-version >&2
    npm run package >&2
  )
  local bundles=()
  while IFS= read -r -d '' bundle; do bundles+=("$bundle"); done < <(find "$stage/source/out" -mindepth 1 -maxdepth 1 -type d -name '*-linux-*' -print0)
  [[ ${#bundles[@]} == 1 ]] || fail 'Expected one Linux application bundle'
  case "${bundles[0]}:$arch" in
    *-linux-x64:x86_64|*-linux-arm64:aarch64) ;;
    *) fail 'Application bundle architecture does not match the host' ;;
  esac
  [[ -x ${bundles[0]}/matatoPi.bin && -x ${bundles[0]}/resources/launcher.sh ]] || fail 'Missing desktop runtime or launcher'
  app_dir="$stage/MatatoPi.AppDir"
  mv "${bundles[0]}" "$app_dir"
  chmod 755 "$app_dir"
  ln -s matatoPi "$app_dir/AppRun"
  ln -s matatoPi "$app_dir/matato-pi"
  cp scripts/matatoPi.desktop "$app_dir/"
  # The existing favicon is PNG data despite its .ico extension.
  cp public/favicon.ico "$app_dir/matatoPi.png"
  output="matato-pi-$version-$arch.AppImage"
  ARCH="$arch" VERSION="$version" appimagetool "$app_dir" "$stage/$output" >&2
  [[ -s $stage/$output && -x $stage/$output ]] || fail 'Missing or non-executable AppImage'
  mv "$stage/$output" "artifacts/$output"
}

draft_version() {
  local commit tag
  commit=$(git rev-parse --verify HEAD) || return $?
  tag=$(gh api --paginate 'repos/{owner}/{repo}/releases?per_page=100' | \
    jq -r --arg commit "$commit" '.[] | select(.draft and .target_commitish == $commit) | .tag_name') || return $?
  [[ -n $tag ]] || return 0
  [[ $tag == v* ]] || fail 'Expected a versioned draft'
  validate_version "${tag#v}"
  echo "${tag#v}"
}

release_status() {
  local tag="v$1" record draft target commit tagged
  commit=$(git rev-parse --verify HEAD) || return $?
  tagged=$(git tag --list "$tag") || return $?
  if [[ -n $tagged ]]; then
    tagged=$(git rev-parse --verify "refs/tags/$tag^{commit}") || return $?
    [[ $tagged == "$commit" ]] || fail "$tag points to a different commit"
  fi
  record=$(gh api --paginate 'repos/{owner}/{repo}/releases?per_page=100' | \
    jq -r --arg tag "$tag" '.[] | select(.tag_name == $tag) | [.draft, .target_commitish] | @tsv') || return $?
  if [[ -z $record ]]; then echo missing; return; fi
  IFS=$'\t' read -r draft target <<< "$record"
  case $draft in
    true) [[ $target == "$commit" ]] || fail "$tag draft targets a different commit"; echo draft ;;
    false) [[ $tagged == "$commit" ]] || fail "$tag published without an exact source tag"; echo published ;;
    *) fail 'Invalid release status response' ;;
  esac
}

publish() {
  local version=$1 arch tag="v$1" file state expected actual commit
  arch=$(detect_arch)
  file="artifacts/matato-pi-$version-$arch.AppImage"
  [[ -s $file && -x $file && ! -L $file ]] || fail "Missing, non-executable or empty AppImage: $file"
  expected=${file##*/}
  state=$(release_status "$version")
  [[ $state != published ]] || fail "$tag is already published"
  if [[ $state == missing ]]; then
    commit=$(git rev-parse --verify HEAD)
    gh release create "$tag" --draft --target "$commit" --title "$tag" --generate-notes
  fi
  gh release upload "$tag" "$file" --clobber
  actual=$(gh release view "$tag" --json assets --jq '.assets[].name' | LC_ALL=C sort)
  [[ $actual == "$expected" ]] || fail 'Remote assets differ; release remains draft'
  gh release edit "$tag" --draft=false
}

version() {
  if [[ ! -d node_modules/semantic-release ]]; then npm ci >&2 || return $?; fi
  node scripts/semanticRelease.mjs "$@"
}

main() {
  local releaseVersion
  detect_arch >/dev/null
  gh auth status
  git fetch origin --tags
  releaseVersion=$(version)
  validate_version "$releaseVersion"
  build "$releaseVersion"
  publish "$releaseVersion"
}

if [[ $# == 0 ]]; then
  main
  exit
fi

case $1 in
  --help|-h) [[ $# == 1 ]] || fail 'help takes no arguments'; help ;;
  version) [[ $# == 1 || ( $# == 2 && $2 == --ci ) ]] || fail 'version accepts only --ci'; shift; version "$@" ;;
  status) [[ $# == 2 ]] || fail 'status requires a version'; validate_version "$2"; release_status "$2" ;;
  draft-version) [[ $# == 1 ]] || fail 'draft-version takes no arguments'; draft_version ;;
  build) [[ $# == 2 ]] || fail 'build requires a version'; validate_version "$2"; build "$2" ;;
  publish) [[ $# == 2 ]] || fail 'publish requires a version'; validate_version "$2"; publish "$2" ;;
  *) help >&2; exit 1 ;;
esac
