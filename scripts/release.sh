#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

fail() { echo "$*" >&2; exit 1; }

help() {
  cat <<'HELP'
Usage: bash scripts/release.sh

Build and publish a matched server image and Desktop installer for Linux x64.
The main release requires a clean checkout, authenticated gh and a Docker login
to ghcr.io. On CI, it skips published releases at HEAD and resumes drafts.

Read-only or local-build commands:
       bash scripts/release.sh version [--ci]
       bash scripts/release.sh status <version>
       bash scripts/release.sh draft-version
       bash scripts/release.sh build <version>

Build requires Node 24+, npm ci, Docker and dpkg-deb. It does not publish.
Output: artifacts/matato-pi-desktop_<version>_<arch>.deb and the local image
ghcr.io/matato-labs/matato-pi:v<version>. Use the application menu to start
Desktop. Run the server with Docker Compose, not the desktop executable.
HELP
}

validate_version() {
  [[ $1 =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail 'Expected stable major.minor.patch version'
}

image=ghcr.io/matato-labs/matato-pi

build() {
  local version=$1 revision
  revision=$(git rev-parse --verify HEAD)
  MATATO_DESKTOP_VERSION="$version" npm run package
  docker build --build-arg "MATATO_PI_VERSION=$version" \
    --label org.opencontainers.image.source=https://github.com/matato-labs/matato-pi \
    --label "org.opencontainers.image.revision=$revision" \
    --label "org.opencontainers.image.version=$version" \
    --tag "$image:v$version" .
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
  local version=$1 tag="v$1" file state expected actual commit
  file="artifacts/matato-pi-desktop_${version}_amd64.deb"
  [[ -s $file && ! -L $file ]] || fail "Missing installer: $file"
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
  docker push "$image:$tag"
  gh release edit "$tag" --draft=false
}

version() {
  if [[ ! -d node_modules/semantic-release ]]; then
    if [[ ${GITHUB_ACTIONS:-} == true ]]; then npm ci --ignore-scripts >&2 || return $?;
    else npm ci >&2 || return $?; fi
  fi
  node scripts/semanticRelease.mjs "$@"
}

main() {
  local releaseVersion state draft
  [[ $(uname -sm) == 'Linux x86_64' ]] || fail 'Publish releases on Linux x64'
  [[ -z $(git status --porcelain) ]] || fail 'Publish from a clean checkout'
  gh auth status
  git fetch origin --tags
  if [[ ${GITHUB_ACTIONS:-} == true ]]; then releaseVersion=$(version --ci);
  else releaseVersion=$(version); fi
  validate_version "$releaseVersion"
  state=$(release_status "$releaseVersion")
  if [[ $state == published ]]; then
    echo "v$releaseVersion is already published at HEAD; skipping"
    return
  fi
  if [[ $state == missing ]]; then
    draft=$(draft_version)
    if [[ -n $draft ]]; then releaseVersion=$draft; fi
  fi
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
  *) help >&2; exit 1 ;;
esac
