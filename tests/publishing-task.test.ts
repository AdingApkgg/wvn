import assert from "node:assert/strict";
import { test } from "node:test";
import { planPublishingTask } from "../src/accounts/publishing-task.ts";
import type { RegisteredSources } from "../src/api/contracts/publishing.ts";

const catalog: RegisteredSources = { revision: 5, busy: false, items: [] };
const release = {
  releaseId: "a",
  artifactDigest: "a".repeat(64),
  status: "ready",
  baseRevision: 5,
};
const source = {
  workId: "v1",
  versionId: "abc",
  recipe: "1".repeat(64),
  title: "测试",
  claimed: false,
  myClaim: null,
  head: null,
  mine: false,
  reservedByOther: false,
  release,
  headRelease: null,
};
test("过期认领可原地续接，修订未变不重新转换和验收", () => {
  const expired = planPublishingTask(catalog, source, "publish");
  assert.equal(expired.resume, "claim");
  assert.deepEqual(expired.scopes, [
    "release:read",
    "release:stage",
    "release:publish",
  ]);
  const active = planPublishingTask(
    catalog,
    { ...source, claimed: true, myClaim: "my" },
    "publish",
  );
  assert.deepEqual(active.scopes, ["release:read", "release:publish"]);
  assert.equal(active.receipt, release);
});
test("旧修订重新验收同一草稿，按需认领，不重新转换", () => {
  const now = { ...catalog, revision: 6 };
  const task = planPublishingTask(now, source, "validate");
  assert.equal(task.resume, "claim-and-validate");
  assert.equal(task.receipt, release);
  assert.deepEqual(task.scopes, [
    "release:read",
    "release:stage",
    "release:validate",
  ]);
  assert.equal(
    planPublishingTask(
      now,
      { ...source, claimed: true, myClaim: "my" },
      "publish",
    ).resume,
    "validate",
  );
});
test("冲突、未完结和他人发行不授权", () => {
  for (const input of [
    { reservedByOther: true },
    { claimed: true },
    { release: { ...release, status: "validating" } },
  ]) {
    assert.ok(
      planPublishingTask(catalog, { ...source, ...input }, "publish").blocked,
    );
  }
  assert.ok(
    planPublishingTask({ ...catalog, busy: true }, source, "publish").blocked,
  );
  assert.ok(planPublishingTask(catalog, source, "rollback").blocked);
  const headRelease = { ...release, status: "published" };
  assert.deepEqual(
    planPublishingTask(
      catalog,
      { ...source, headRelease, head: "a" },
      "rollback",
    ).scopes,
    ["release:read", "release:rollback"],
  );
});

const official = { ...catalog, target: "production" } as const;
const live = {
  status: "hidden",
  isDefault: false,
  previousDefault: "old",
  releaseId: "621a5356-f8cc-4b40-83ea-6b6220dbb228",
  artifactDigest: "c".repeat(64),
  revision: 2,
  canRollback: false,
  engine: "Tyrano",
} as const;

test("正式目录只授予同步验收和选定操作，不复用隔离目录的草稿或认领", () => {
  const item = { ...source, live };
  assert.deepEqual(planPublishingTask(official, item, "validate"), {
    scopes: ["release:read", "release:validate"],
  });
  assert.deepEqual(planPublishingTask(official, item, "publish"), {
    scopes: ["release:read", "release:validate", "release:publish"],
  });
  assert.ok(planPublishingTask(official, item, "rollback").blocked);
  const current = {
    ...item,
    live: { ...live, status: "published", isDefault: true, canRollback: true },
  } as const;
  assert.ok(planPublishingTask(official, current, "publish").blocked);
  assert.deepEqual(planPublishingTask(official, current, "rollback"), {
    scopes: ["release:read", "release:rollback"],
  });
  assert.equal(
    planPublishingTask(official, current, "validate").blocked,
    undefined,
  );
  const available = { ...current, live: { ...current.live, isDefault: false } };
  assert.ok(
    planPublishingTask(official, available, "publish").scopes.includes(
      "release:publish",
    ),
  );
});

test("正式目录缺少签名版本、目录忙或目标不一致时不签发令牌", () => {
  for (const mode of ["validate", "publish", "rollback"] as const) {
    assert.ok(planPublishingTask(official, source, mode).blocked);
    assert.ok(
      planPublishingTask({ ...official, busy: true }, { ...source, live }, mode)
        .blocked,
    );
    assert.ok(planPublishingTask(catalog, { ...source, live }, mode).blocked);
  }
});
