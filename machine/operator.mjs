// 只能由运行环境的管理员在本机操作。MCP/HTTP 不接受签发密钥或注册文件路径。
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, need } from "./contract.mjs";
import {
  audit,
  install,
  issue,
  one,
  poolFor,
  revoke,
  transaction,
} from "./db.mjs";
import { sign, source } from "./pack.mjs";
import { settings } from "./settings.mjs";

const [cmd, a, b, c, d, e] = process.argv.slice(2);
const pool = poolFor(process.env.WVN_MACHINE_PG);
async function run() {
  if (cmd === "issue")
    return { id: await issue(pool, a, b, c.split(","), Number(d), e) };
  if (cmd === "revoke") {
    await revoke(pool, a);
    return { revoked: a };
  }
  if (cmd === "init") {
    const env = await settings();
    await install(pool);
    for (const dir of ["objects", "inputs", "drafts"])
      await mkdir(join(env.root, dir), { recursive: true, mode: 0o700 });
    if (!(await one(pool, "SELECT revision FROM catalog"))) {
      const keys = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
      );
      for (const type of ["private", "public"])
        await writeFile(
          join(env.root, `${type}.jwk`),
          JSON.stringify(
            await crypto.subtle.exportKey("jwk", keys[`${type}Key`]),
          ),
          { flag: "wx", mode: 0o600 },
        );
      await pool.query(
        "INSERT INTO catalog(revision,body,heads) VALUES (0,$1,'{}')",
        [await sign([], { ...env, key: keys.privateKey })],
      );
    }
    return { initialized: true };
  }
  need(cmd === "register", "UNKNOWN_OPERATION");
  const { root } = await settings();
  const { data, recipe } = await source(root, a);
  need(b === recipe, "RECIPE_DIGEST_REQUIRED");
  await transaction(pool, async (db) => {
    const { rowCount } = await db.query(
      `INSERT INTO sources(work,recipe,title,version) VALUES($1,$2,$3,$4)
      ON CONFLICT(work) DO UPDATE SET recipe=$2,title=$3,version=$4,claim=NULL,owner=NULL,until_at=NULL
      WHERE (sources.until_at IS NULL OR sources.until_at<=now()) AND NOT EXISTS
      (SELECT 1 FROM jobs WHERE work=$1 AND status IN ('queued','running','verifying'))`,
      [a, recipe, data.entry.title, data.entry.versionId],
    );
    need(rowCount, "BUSY");
    await audit(db, null, "register", { work: a, recipe });
  });
  return { registered: a, recipe };
}
try {
  console.log(JSON.stringify(await run()));
} catch (e) {
  console.error(errorCode(e));
  process.exitCode = 1;
} finally {
  await pool.end();
}
