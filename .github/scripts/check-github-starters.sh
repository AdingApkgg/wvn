#!/usr/bin/env bash
# 测试本轮两份归档，禁用生命周期脚本，不使用 GitHub 写凭据或游戏源站。
set -euo pipefail
bundle=$(realpath "$1")
cd "$(mktemp -d)"
echo '{"private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund "$bundle/wvn.tgz" "$bundle/wvn-connect.tgz"
node --input-type=module -e '
  import {createPlayer} from "@adingapkgg/wvn";
  import {createCloudHandler} from "@adingapkgg/wvn-connect/server";
  if (typeof createPlayer !== "function" || typeof createCloudHandler !== "function") process.exit(1);
'
tool=./node_modules/.bin/wvn-init
test "$("$tool" --version)" = "$(jq -r .version node_modules/@adingapkgg/wvn-connect/package.json)"
sdk=$(jq -r .version node_modules/@adingapkgg/wvn/package.json)
for fw in vanilla react vue svelte; do
  "$tool" "$fw" --framework "$fw"
  (
    cd "$fw"
    jq -e --arg sdk "$sdk" '.dependencies["@adingapkgg/wvn"]==$sdk' package.json >/dev/null
    npm install --ignore-scripts --no-save --no-audit --no-fund "$bundle/wvn.tgz"
    bun run build
    test -d dist/player/runtime
    test -d dist/player/shell
    test ! -d node_modules/@web-visual-novel/player
    echo "Verified starter: $fw"
  )
done
