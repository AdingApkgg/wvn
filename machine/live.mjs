// 只有站点内建的正式目录能加载该适配器。签名、控制文件、资源和存档均只读。
// 不导入隔离任务的 operator、私钥、外部验证器或任意上传接口。
import { randomBytes, randomUUID } from "node:crypto";
import { adminTransport } from "./site-admin.mjs";
import { need } from "./contract.mjs";
import { sha } from "./db.mjs";
import { loadLiveInventory } from "./live-inventory.mjs";

const target = "production";
const digest = (values) => sha(JSON.stringify(values));
const scopes = {
  validate: ["release:read", "release:validate"],
  publish: ["release:read", "release:validate", "release:publish"],
  rollback: ["release:read", "release:rollback"],
};
function candidateId(hex) {
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "4" + hex.slice(13, 16),
    "8" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}

// 锁定主站作品、版本和原默认版本的修订。管理员手工编辑后旧提示词与旧授权同时失效。
const selection = `SELECT w.id AS work,v.id AS version,w.title,v.title AS edition,v.status,
  v.engine,v.revision AS vr,w.revision AS wr,w.default_id AS current,original.revision AS dr,
  original.status AS ds,v.number,vc.revision AS content_revision,wc.revision AS work_review,
  r.id AS head,r.account_id AS owner,r.previous_default,r.after_recipe,r.artifact
  FROM versions v JOIN works w ON w.id=v.work_id
  JOIN routes link ON link.work_id=w.id AND link.number=v.number AND link.version_id=v.id
  JOIN content_classifications vc ON vc.kind='version' AND vc.id=v.id
  JOIN content_classifications wc ON wc.kind='work' AND wc.id=w.id
  LEFT JOIN versions original ON original.id=w.default_id AND original.work_id=w.id
  LEFT JOIN LATERAL (SELECT * FROM wvn_live_releases WHERE work_id=w.id
     AND rolled_back_at IS NULL ORDER BY revision DESC LIMIT 1) r ON true
  WHERE v.status IN ('published','hidden')`;

function describe(row, item, uid, revision) {
  if (
    !item ||
    row.work !== item.workId ||
    row.engine !== item.engine ||
    row.version !== item.versionId ||
    row.number !== item.slot ||
    (row.current && row.ds !== "published")
  )
    return;
  const recipe = digest([
    target,
    item.workId,
    item.versionId,
    item.artifactDigest,
    row.status,
    row.vr,
    row.wr,
    row.current,
    row.dr,
    row.number,
    row.content_revision,
    row.work_review,
  ]);
  const isDefault = row.current === row.version;
  const canRollback =
    !!row.head &&
    isDefault &&
    row.owner === uid &&
    row.after_recipe === recipe &&
    row.artifact === item.artifactDigest;
  const releaseId = canRollback ? row.head : candidateId(recipe);
  return {
    workId: row.work,
    versionId: row.version,
    title: row.title + " · " + row.edition,
    recipe,
    claimed: false,
    myClaim: null,
    head: canRollback ? row.head : null,
    mine: canRollback,
    reservedByOther: false,
    release: null,
    headRelease: null,
    live: {
      status: row.status,
      isDefault,
      previousDefault: canRollback ? row.previous_default : row.current,
      releaseId,
      artifactDigest: item.artifactDigest,
      revision,
      canRollback,
      engine: row.engine,
    },
  };
}

async function verifyBinding(db, item) {
  const binding = await db
    .prepare(
      `SELECT r.namespace,r.inventory_sha256,r.path_prefix FROM wvn_version_resources r
    JOIN wvn_resource_snapshots s USING(namespace,inventory_sha256)
    WHERE version_id=$1 AND s.published FOR SHARE OF r,s`,
    )
    .get(item.versionId);
  need(
    binding &&
      binding.namespace === item.namespace &&
      binding.inventory_sha256 === item.inventorySha256 &&
      (!item.converted || binding.path_prefix === "game/"),
    "RESOURCE_BINDING_MISMATCH",
  );
  let expected;
  try {
    expected = await item.verify();
  } catch {
    need(false, "INVENTORY_CHECK_FAILED");
  }
  if (!item.converted) {
    const pack = await db
      .prepare(
        `SELECT p.manifest_sha256,p.manifest_bytes,p.page_bytes,
      p.small_file_max_bytes,p.pack_count,p.entry_count,d.body
      FROM wvn_version_pack_bindings p JOIN wvn_pack_manifest_documents d USING(manifest_sha256)
      JOIN wvn_version_resources r USING(version_id,namespace,inventory_sha256)
      WHERE p.version_id=$1 AND p.enabled AND d.bytes=p.manifest_bytes FOR SHARE OF p,d,r`,
      )
      .get(item.versionId);
    need(
      pack &&
        expected &&
        pack.page_bytes === expected.pageBytes &&
        pack.small_file_max_bytes === expected.smallFileMaxBytes &&
        pack.pack_count === expected.packCount &&
        pack.entry_count === expected.entryCount &&
        pack.manifest_sha256 === item.manifestSha256 &&
        Number(pack.manifest_bytes) === item.manifestBytes &&
        sha(pack.body) === item.manifestSha256,
      "PACK_BINDING_MISMATCH",
    );
  }
}

// 生产入口没有可替换的密钥或远程输入。测试直接构造隔离库和内存登记表。
export async function livePublishing({ service, store, resources }) {
  return bindLivePublishing(
    { service, store, resources },
    await loadLiveInventory(),
  );
}

export async function bindLivePublishing(
  { service, store, resources },
  inventory,
) {
  await store.ready;
  const db = store.database;
  const get = (q, ...p) => db.prepare(q).get(...p);
  const all = (q, ...p) => db.prepare(q).all(...p);
  const run = (q, ...p) => db.prepare(q).run(...p);
  // 仅部署阶段创建空表。启动时核对表和正式登记，避免把错误的库当成空目录。
  await get("SELECT id FROM wvn_live_grants LIMIT 0");
  await get("SELECT principal FROM wvn_live_operations LIMIT 0");
  const revision = async () =>
    (
      await get(`SELECT greatest(coalesce(max(revision),0),
    coalesce(max(rolled_back_at),0)) AS n FROM wvn_live_releases`)
    ).n;
  async function selected(version, uid, n) {
    const row = await get(
      selection + " AND v.id=$1 FOR UPDATE OF w,v",
      version,
    );
    const source = row && describe(row, inventory.get(version), uid, n);
    need(source, "SOURCE_CHANGED");
    return source;
  }
  const sources = (uid) =>
    store.tx(async () => {
      const n = await revision();
      const items = (
        await all(selection + " ORDER BY w.catalog_order,v.number")
      )
        .map((r) => describe(r, inventory.get(r.version), uid, n))
        .filter(Boolean);
      return { target, revision: n, busy: false, items };
    });
  need(
    inventory.size && (await sources(null)).items.length,
    "NO_REGISTERED_RELEASES",
  );
  async function issue({
    accountId,
    workId,
    versionId,
    recipe,
    mode,
    seconds,
    confirmation,
    revision: expected,
    target: requested,
  }) {
    return store.tx(async () => {
      const n = await revision(),
        src = await selected(versionId, accountId, n);
      const { releaseId, canRollback, isDefault } = src.live;
      need(
        requested === target &&
          src.recipe === recipe &&
          workId === src.workId &&
          n === expected,
        "SOURCE_CHANGED",
      );
      need(
        Object.hasOwn(scopes, mode) && [3600, 86400, 604800].includes(seconds),
        "INVALID_GRANT",
      );
      if (mode !== "validate")
        need(
          confirmation === mode + ":" + releaseId &&
            (mode === "publish" ? !isDefault : canRollback),
          "CONFIRMATION_REQUIRED",
        );
      const token = "wvn_admin_" + randomBytes(32).toString("base64url"),
        id = randomUUID();
      const issued = await get(
        `INSERT INTO wvn_live_grants
        (id,secret_hash,account_id,work_id,version_id,release_id,recipe,revision,scopes,expires)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp()+$10*interval '1 second') RETURNING expires`,
        id,
        sha(token),
        accountId,
        workId,
        versionId,
        releaseId,
        recipe,
        n,
        scopes[mode],
        seconds,
      );
      return { id, token, expires: issued.expires.toISOString() };
    });
  }
  async function authority(secret, scope, lock = false) {
    need(/^wvn_admin_[\w-]{43}$/.test(secret), "UNAUTHENTICATED", 401);
    const u = await get(
      `SELECT id,account_id AS "accountId",work_id AS "workId",
      version_id AS "versionId",release_id AS "releaseId",recipe,revision,scopes
      FROM wvn_live_grants WHERE secret_hash=$1 AND revoked IS NULL AND expires>clock_timestamp()` +
        (lock ? " FOR UPDATE" : ""),
      sha(secret),
    );
    need(u, "UNAUTHENTICATED", 401);
    need(!scope || u.scopes.includes(scope), "FORBIDDEN", 403);
    need(
      !service.deletions.entries.has(u.accountId) &&
        (await service.admins.isAdmin(u.accountId)) &&
        (await service.db
          .prepare("SELECT 1 FROM wg_account WHERE user_id=$1")
          .get(u.accountId)),
      "ADMIN_REQUIRED",
      403,
    );
    return { ...u, target };
  }
  async function command(secret, op, args) {
    need(op.role === "admin", "FORBIDDEN", 403);
    const user = await authority(secret, op.scope, op.mutates);
    const { workId, versionId, releaseId, accountId, recipe } = user;
    if (args.id) need(args.id === releaseId, "NOT_FOUND", 404);
    const fp = digest([op.tool, args]);
    if (op.mutates) {
      const done = await get(
        "SELECT fingerprint,result FROM wvn_live_operations WHERE principal=$1 AND request_key=$2",
        user.id,
        args.idempotencyKey,
      );
      if (done) {
        need(done.fingerprint === fp, "IDEMPOTENCY_CONFLICT");
        return done.result;
      }
    }
    const n = await revision();
    const src = await selected(versionId, accountId, n);
    const live = src.live,
      item = inventory.get(versionId);
    const info = {
      target,
      workId,
      versionId,
      releaseId,
      revision: n,
      artifactDigest: live.artifactDigest,
    };
    if (op.tool === "wvn_list_works")
      return {
        target,
        revision: n,
        busy: false,
        items: args.offset
          ? []
          : [
              {
                work: workId,
                version: versionId,
                releaseId: live.releaseId,
                recipe: src.recipe,
                status: live.status,
                defaultVersionId: live.isDefault
                  ? versionId
                  : live.previousDefault,
              },
            ],
      };
    if (op.tool === "wvn_get_release") {
      const last = await get(
        `SELECT result FROM wvn_live_operations WHERE principal=$1
        ORDER BY created_at DESC LIMIT 1`,
        user.id,
      );
      const current = await get(
        "SELECT default_id FROM works WHERE id=$1",
        workId,
      );
      return {
        ...info,
        status: last?.result.status ?? "pending",
        receipt: last?.result ?? null,
        defaultVersionId: current.default_id,
        versionStatus: live.status,
        isDefault: live.isDefault,
        changed:
          n !== (last?.result.revision ?? user.revision) ||
          src.recipe !== (last?.result.recipe ?? recipe),
      };
    }
    need(op.mutates, "NOT_FOUND", 404);
    need(
      user.revision === n &&
        src.workId === workId &&
        src.recipe === recipe &&
        live.releaseId === releaseId,
      "SOURCE_CHANGED",
    );
    const validate = op.tool === "wvn_validate_release",
      publish = op.tool === "wvn_publish_release";
    need(
      validate || publish || op.tool === "wvn_rollback_release",
      "FORBIDDEN",
      403,
    );
    let result = { ...info, status: "ready", recipe };
    if (!validate) {
      need(
        args.expectedRevision === n &&
          args.artifactDigest === live.artifactDigest &&
          args.confirm === (publish ? "publish:" : "rollback:") + releaseId,
        "CONFIRMATION_REQUIRED",
      );
    }
    if (validate || publish) await verifyBinding(resources.db, item);
    if (!validate) {
      const work = await get(
        "SELECT revision,default_id FROM works WHERE id=$1",
        workId,
      );
      const version = await store.raw(versionId);
      if (publish) {
        need(!live.isDefault, "ALREADY_DEFAULT");
        need(
          await get(
            `SELECT 1 FROM wvn_live_operations WHERE principal=$1 AND action='wvn_validate_release'
          AND created_at>clock_timestamp()-interval '15 minutes' AND result->>'recipe'=$2`,
            user.id,
            recipe,
          ),
          "VALIDATION_REQUIRED",
        );
        if (work.default_id) {
          const prior = inventory.get(work.default_id);
          need(prior?.workId === workId, "PREVIOUS_UNAVAILABLE");
          await selected(work.default_id, accountId, n);
          await verifyBinding(resources.db, prior);
        }
        if (version.status === "hidden")
          await store.editVersion(versionId, version.revision, {
            status: "published",
          });
        await store.editWork(workId, work.revision, {
          defaultVersionId: versionId,
        });
        const after = await selected(versionId, accountId, n + 1);
        need(
          after.live.isDefault && after.live.status === "published",
          "VERIFY_FAILED",
        );
        // 切换后再记录原默认版本。此后若管理员单独编辑旧版，拒绝覆盖新的决策。
        const priorRecipe = work.default_id
          ? (await selected(work.default_id, accountId, n + 1)).recipe
          : null;
        await run(
          `INSERT INTO wvn_live_releases(id,account_id,work_id,version_id,artifact,
          previous_default,previous_recipe,previous_status,before_recipe,after_recipe,revision)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          releaseId,
          accountId,
          workId,
          versionId,
          live.artifactDigest,
          work.default_id,
          priorRecipe,
          version.status,
          recipe,
          after.recipe,
          n + 1,
        );
        result = {
          ...info,
          revision: n + 1,
          status: "published",
          recipe: after.recipe,
          defaultVersionId: versionId,
          versionStatus: "published",
        };
      } else {
        need(
          live.canRollback && work.default_id === versionId,
          "REVISION_CONFLICT",
        );
        const snapshot = await get(
          `SELECT * FROM wvn_live_releases WHERE id=$1 AND account_id=$2
          AND work_id=$3 AND version_id=$4 AND after_recipe=$5 AND rolled_back_at IS NULL FOR UPDATE`,
          releaseId,
          accountId,
          workId,
          versionId,
          recipe,
        );
        need(snapshot, "REVISION_CONFLICT");
        if (snapshot.previous_default) {
          const prior = inventory.get(snapshot.previous_default);
          need(prior?.workId === workId, "PREVIOUS_UNAVAILABLE");
          const previous = await selected(
            snapshot.previous_default,
            accountId,
            n,
          );
          need(
            previous.recipe === snapshot.previous_recipe,
            "REVISION_CONFLICT",
          );
          await verifyBinding(resources.db, prior);
        }
        await store.editWork(workId, work.revision, {
          defaultVersionId: snapshot.previous_default,
        });
        if (snapshot.previous_status === "hidden")
          await store.editVersion(versionId, version.revision, {
            status: "hidden",
          });
        const restored = await selected(versionId, accountId, n + 1);
        need(
          restored.live.status === snapshot.previous_status &&
            restored.live.previousDefault === snapshot.previous_default,
          "VERIFY_FAILED",
        );
        await run(
          "UPDATE wvn_live_releases SET rolled_back_at=$1 WHERE id=$2",
          n + 1,
          releaseId,
        );
        result = {
          ...info,
          revision: n + 1,
          recipe: restored.recipe,
          status: "rolled-back",
          defaultVersionId: snapshot.previous_default,
          versionStatus: snapshot.previous_status,
        };
      }
    }
    await authority(secret, op.scope);
    await run(
      `INSERT INTO wvn_live_operations(principal,request_key,fingerprint,action,result)
      VALUES($1,$2,$3,$4,$5)`,
      user.id,
      args.idempotencyKey,
      fp,
      op.tool,
      result,
    );
    return result;
  }
  const revoke = async (uid, id) =>
    (
      await run(
        `UPDATE wvn_live_grants SET revoked=clock_timestamp()
    WHERE account_id=$1 AND ($2::uuid IS NULL OR id=$2) AND revoked IS NULL`,
        uid,
        id,
      )
    ).changes;
  return {
    target,
    sources,
    issue,
    ...adminTransport({
      origin: service.config.origin,
      target,
      identity: (secret) => authority(secret),
      execute: (secret, op, args) =>
        service.db.transaction(
          () =>
            resources.db.transaction(() =>
              store.tx(() => command(secret, op, args)),
            ),
          { lock: "wvn:admin-roles" },
        ),
    }),
    grants: async (uid) =>
      (
        await all(
          `SELECT id,work_id AS "workId",version_id AS "versionId",recipe,scopes,expires,revoked
      FROM wvn_live_grants WHERE account_id=$1 ORDER BY expires DESC`,
          uid,
        )
      ).map((g) => ({
        ...g,
        expires: g.expires.toISOString(),
        revoked: g.revoked?.toISOString() ?? null,
      })),
    revoke: async (uid, id) => {
      need(await revoke(uid, id), "NO_SUCH_KEY", 404);
      return { revoked: true };
    },
    revokeAccount: (uid) => revoke(uid, null),
    close: async () => {},
  };
}
