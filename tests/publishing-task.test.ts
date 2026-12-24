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
