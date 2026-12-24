#!/usr/bin/env bash
# Run in the temporary bare repository prepared by the distribution workflow.
set -euo pipefail
export GIT_TERMINAL_PROMPT=0
die() { echo "$*" >&2; exit 1; }
main=refs/heads/main
src=$(git rev-parse refs/source/main)
tree=$(git rev-parse "$src^{tree}")
tag=
case "$EVENT_REF" in
  refs/heads/main) ;;
  refs/tags/v*)
    tag=${EVENT_REF#refs/tags/}
    [[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || die "Expected a stable vX.Y.Z tag"
    [[ $(git rev-parse "refs/source/tag^{commit}") == "$src" ]] || die "Tag must target current main"
    version=$(git show "$src:package.json" | node -p "JSON.parse(require('fs').readFileSync(0)).version")
    [[ $tag == "v$version" ]] || die "Tag does not match package.json"
    ;;
  *) die "Unexpected ref" ;;
esac

# Never export maintenance history. Only the reviewed current tree can enter a public snapshot.
for url in "$NAS_URL" "$COMPANY_URL"; do
  host=$(node -p 'new URL(process.argv[1]).hostname' "$url")
  [[ -n $host ]] || die "Missing repository host"
  if git grep -IqlF -e "$host" "$src" --; then die "Internal URL in source tree";
  else [[ $? == 1 ]] || die "Unable to check source tree"; fi
done
if git ls-tree -r --name-only "$src" | grep -Ei '(^|/)(\.env($|\.)|\.npmrc$|\.ssh/|.*\.(pem|key|p12)$)' >/dev/null; then
  die "Review sensitive paths before publishing"
fi

base=62728ac032243f5485106957eb5115df7698dabe
for remote in company github; do
  git fetch -q --no-tags "$remote" "$main:refs/targets/$remote"
  head=$(git rev-parse "refs/targets/$remote")
  git merge-base --is-ancestor "$base" "$head" || die "$remote baseline changed"
  [[ $(git rev-list --max-parents=0 "$head") == 88de953a6f81c7872a6ec555be9f92574599f74f ]] || die "Unexpected public history"
  if [[ $head != "$base" ]]; then
    tip_tree=$(git rev-parse "$head^{tree}")
    [[ $(git log -1 --format=%B "$head") == *"Distribution-Tree: $tip_tree" ]] || die "Review independent changes on $remote"
  fi
done

# Tolerate a previous partial delivery, never a fork or a non-fast-forward write.
left=$(git rev-parse refs/targets/company)
right=$(git rev-parse refs/targets/github)
if git merge-base --is-ancestor "$left" "$right"; then previous=$right
elif git merge-base --is-ancestor "$right" "$left"; then previous=$left
else die "Downstream histories diverged"; fi

next=$previous
if [[ $(git rev-parse "$previous^{tree}") != "$tree" ]]; then
  export GIT_AUTHOR_NAME=Shaba-Roverhu GIT_COMMITTER_NAME=Shaba-Roverhu
  export GIT_AUTHOR_EMAIL=68046478+Shaba-Roverhu@users.noreply.github.com GIT_COMMITTER_EMAIL=68046478+Shaba-Roverhu@users.noreply.github.com
  when=$(git show -s --format=%cI "$src")
  export GIT_AUTHOR_DATE=$when GIT_COMMITTER_DATE=$when
  next=$(git commit-tree "$tree" -p "$previous" -m "Update DSH Web Annotator" -m "Distribution-Tree: $tree")
fi
[[ $(git rev-list --max-parents=0 "$next") == 88de953a6f81c7872a6ec555be9f92574599f74f ]] || die "Maintenance parent rejected"

if [[ -n $tag ]]; then
  for remote in company github; do
    old=$(git ls-remote --refs "$remote" "$EVENT_REF")
    if [[ -n $old ]]; then
      git fetch -q --no-tags "$remote" "$EVENT_REF:refs/existing/$remote"
      [[ $(git rev-parse "refs/existing/$remote^{commit}") == "$next" ]] || die "Existing tag conflicts on $remote"
    fi
  done
fi

for remote in company github; do
  refs=("$next:$main")
  if [[ -n $tag ]] && ! git show-ref --verify --quiet "refs/existing/$remote"; then
    # The maintenance tag object points to private history. Tag the public commit instead.
    refs+=("$next:$EVENT_REF")
  fi
  git -c push.followTags=false push --atomic --quiet "$remote" "${refs[@]}"
  actual=$(git ls-remote --refs "$remote" "$main")
  [[ ${actual%%[[:space:]]*} == "$next" ]] || die "Remote moved during sync"
  echo "MAIN_SYNCED $remote $next"
done
echo "DISTRIBUTION_OK $tree"
