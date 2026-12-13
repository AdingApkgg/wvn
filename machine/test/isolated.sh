#!/bin/bash
# 只给合成夹具使用。这里的假执行器专供协议测试，禁止接入真实环境。
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export PATH="$(pg_config --bindir):$PATH"
for mode in ok 429 503;do
 d=$(mktemp -d)
 echo "isolated $mode"
 stop(){
   if [[ -f "$d/pg/postmaster.pid" ]];then pg_ctl -D "$d/pg" -m fast stop;fi
 }
 trap stop EXIT
 mkdir "$d/sandbox"
 export WVN_MACHINE_ROOT="$d/sandbox" WVN_MACHINE_ASSETS='https://assets.qa.invalid'
 export WVN_MACHINE_ORIGIN="https://127.0.0.1:${WVN_TEST_PORT:-39493}"
 export WVN_TLS_CERT="$d/cert.pem" WVN_TLS_KEY="$d/tls.key" NODE_EXTRA_CA_CERTS="$d/cert.pem"
 export WVN_MACHINE_PG="postgresql://$(id -un)@localhost/wvn_machine_qa?host=$d"
 export WVN_QA_DESTRUCTIVE_FIXTURE=synthetic-only WVN_TEST_WORK=v112233 WVN_QA_CHECK_PUBLIC=no
 export WVN_MACHINE_VERIFIER="$d/fixture.sh"
 unset WVN_QA_EXPECT_STOP
 if [[ $mode != ok ]];then export WVN_QA_EXPECT_STOP=$mode;fi
 cat >"$d/fixture.sh" <<'EOF'
#!/bin/sh
exec node -e '
const {nonce,artifactDigest,manifestSha256,workId,step}=JSON.parse(process.argv[1]);
if (workId!=="v112233")process.exit(2);
const code=require("fs").readFileSync(process.argv[2],"utf8").trim();
console.log(JSON.stringify({nonce,artifactDigest,manifestSha256,loaded:true,advanced:true,saved:true,reentered:true,restored:true,errorFree:true,status:step==="published"&&code!=="ok"?Number(code):200}))' "$1" "$0.mode"
EOF
 echo "$mode" >"$d/fixture.sh.mode";chmod 700 "$d/fixture.sh"
 openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$WVN_TLS_KEY" -out "$WVN_TLS_CERT" -subj /CN=127.0.0.1 -addext "subjectAltName=IP:127.0.0.1" 2>/dev/null
 initdb -D "$d/pg" -A trust --no-sync --locale=C --encoding=UTF8 >/dev/null
 pg_ctl -D "$d/pg" -o "-k $d -c listen_addresses='' -c unix_socket_permissions=0700" -l "$d/pg.log" start
 createdb -h "$d" wvn_machine_qa
 node --input-type=module -e 'import {fixture} from "./test/fixture.mjs";await fixture(process.env.WVN_MACHINE_ROOT)'
 node test/flow.mjs
 stop
 trap - EXIT
 node -e "require('node:fs').rmSync(process.argv[1],{recursive:true})" "$d"
done
