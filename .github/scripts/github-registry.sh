#!/usr/bin/env bash
# 只有 sync 可以发布。核对两个目标后才动手，已存在版本必须与本次归档完全一致。
set -euo pipefail
mode=$1
bundle=$(realpath "$2")
case "$mode" in check|verify|sync) ;; *) exit 2 ;; esac
registry=https://npm.pkg.github.com
work=$(mktemp -d)
cd "$work"
export npm_config_ignore_scripts=true npm_config_fetch_retries=0 npm_config_fetch_timeout=20000
declare -a missing=()
declare -A versions

compare() {
  local base="$1" dest
  dest=$(mktemp -d)
  npm pack "@adingapkgg/$base@${versions[$base]}" --registry="$registry" --prefer-online \
    --cache="$dest/cache" --ignore-scripts --pack-destination="$dest" --silent
  cmp "$bundle/$base.tgz" "$dest/adingapkgg-$base-${versions[$base]}.tgz"
  echo "Verified @adingapkgg/$base@${versions[$base]} byte-for-byte"
}

for base in wvn wvn-connect; do
  name="@adingapkgg/$base"
  tar -xOzf "$bundle/$base.tgz" package/package.json > manifest.json
  version=$(jq -er --arg n "$name" --arg reg "$registry" '
    select(.name==$n and .publishConfig.registry==$reg and
      .repository.url=="git+https://github.com/AdingApkgg/wvn.git") | .version
  ' manifest.json)
  versions[$base]=$version
  if npm view "$name" --registry="$registry" --prefer-online --json > info.json 2>view.log; then
    jq -e --arg n "$name" '.name==$n and (.repository.url | test("^(git\\+)?https://github\\.com/AdingApkgg/wvn(\\.git)?$";"i"))' info.json >/dev/null
    if jq -e --arg v "${versions[$base]}" '.versions | index($v) != null' info.json >/dev/null; then
      compare "$base"
      continue
    fi
  elif ! jq -se 'length==1 and .[0].error.code=="E404"' info.json >/dev/null; then
    grep -E 'npm error code ' view.log >&2 || true
    echo "Cannot inspect $name" >&2
    exit 1
  fi
  echo "Missing: $name@${versions[$base]}"
  missing+=("$base")
done
if [[ "$mode" == verify ]]; then
  test "${#missing[@]}" = 0
  exit
fi
if [[ "$mode" == sync ]]; then
  for base in "${missing[@]}"; do
    echo "Publishing @adingapkgg/$base@${versions[$base]}"
    npm publish "$bundle/$base.tgz" --ignore-scripts --registry="$registry" --tag latest
  done
fi
