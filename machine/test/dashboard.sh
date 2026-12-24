#!/bin/bash
# 仅创建两个临时测试库。执行器只认指定的合成作品，不接入真实游戏或网络节点。
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
export PATH="$(pg_config --bindir):$PATH"
d=$(mktemp -d /tmp/wvn-pub.XXXXXXXX)
worker=''
stop() {
  if [[ -n "$worker" ]]; then
    kill -TERM "$worker" 2>/dev/null || true
    wait "$worker" || true
  fi
  if [[ -f "$d/pg/postmaster.pid" ]]; then pg_ctl -D "$d/pg" -m fast stop || return 1; fi
  bun -e 'require("node:fs").rmSync(process.argv[1],{recursive:true})' "$d"
}
trap stop EXIT
mkdir "$d/sandbox"
export WVN_PUBLISHING_AUTH_SOCKET="$d/role.sock"
export WVN_MACHINE_ROOT="$d/sandbox" WVN_MACHINE_ASSETS=https://assets.qa.invalid
export WVN_MACHINE_ORIGIN=https://127.0.0.1:39493 WVN_MACHINE_VERIFIER="$d/fixture.sh"
export WVN_MACHINE_PG="postgresql://$(id -un)@localhost/wvn_machine_qa?host=$d"
export WVN_TEST_DATABASE_URL="postgresql://wvn_qa@localhost/wvn_qa?host=$d"
export WVN_QA_DESTRUCTIVE_FIXTURE=synthetic-only
cat >"$d/fixture.sh" <<'EOF'
#!/bin/sh
exec bun -e '
const {nonce,artifactDigest,manifestSha256,workId}=JSON.parse(process.argv[1]);
if(workId!=="v112233")process.exit(2);
console.log(JSON.stringify({nonce,artifactDigest,manifestSha256,loaded:true,advanced:true,saved:true,reentered:true,restored:true,errorFree:true,status:200}))' "$1"
EOF
chmod 700 "$d/fixture.sh"
initdb -D "$d/pg" -A trust --no-sync --locale=C --encoding=UTF8 >/dev/null
pg_ctl -D "$d/pg" -o "-k $d -c listen_addresses='' -c unix_socket_permissions=0700" -l "$d/pg.log" start
createuser -h "$d" wvn_qa
createdb -h "$d" -O wvn_qa wvn_qa
createdb -h "$d" wvn_machine_qa
bun machine/operator.mjs init
bun -e 'import {fixture} from "./machine/test/fixture.mjs"; await fixture(process.env.WVN_MACHINE_ROOT)'
recipe=$(sha256sum "$WVN_MACHINE_ROOT/inputs/v112233/source.json" | cut -d' ' -f1)
bun machine/operator.mjs register v112233 "$recipe"
bun machine/worker.mjs &
worker=$!
timeout 100 bun test --timeout 80000 ./tests/admin-publishing.integration.ts
if [[ ${WVN_PUBLISHING_BROWSER:-} != 1 ]]; then
  timeout 80 bun test --timeout 30000 --max-concurrency 1 tests/admin-roles.test.ts tests/dashboard.test.ts tests/orpc-admin.test.ts tests/cdn-dashboard.test.ts
fi
