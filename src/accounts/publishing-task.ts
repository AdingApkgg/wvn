import type {
  GrantInput,
  RegisteredSources,
} from "../api/contracts/publishing.ts";
import type { PublishingPromptInput } from "./publishing-prompt.ts";

type Source = RegisteredSources["items"][number];
type Task = {
  blocked?: string;
  scopes: string[];
  receipt?: NonNullable<Source["release"]>;
  resume?: PublishingPromptInput["resume"];
};

// 后台签发和前端提示词共用一个决定，不能在旧验收失效时自动扩大权限。
export function planPublishingTask(
  catalog: RegisteredSources,
  source: Source,
  mode: GrantInput["mode"],
): Task {
  const block = (blocked: string) => ({ blocked, scopes: [] });
  const { release, headRelease, claimed, myClaim } = source;
  if (catalog.busy) return block("目录正在切换，请稍后刷新。");
  if (catalog.target === "production") {
    const { live } = source;
    if (!live) return block("缺少正式目录的已登记版本，请刷新核对。");
    if (mode === "rollback")
      return live.canRollback
        ? { scopes: ["release:read", "release:rollback"] }
        : block("此版本没有可用的正式回退快照或已不是当前发行。");
    if (mode === "publish" && live.isDefault)
      return block("此版本已是当前默认，无需再次发布。");
    return {
      scopes: [
        "release:read",
        "release:validate",
        ...(mode === "publish" ? ["release:publish"] : []),
      ],
    };
  }
  if (source.live) return block("目录目标不一致，请刷新核对。");
  if (mode === "rollback") {
    if (
      headRelease?.status !== "published" ||
      headRelease.releaseId !== source.head
    )
      return block("只能回退本人发布且仍在使用的版本。");
    return {
      scopes: ["release:read", "release:rollback"],
      receipt: headRelease,
    };
  }
  if (claimed && !myClaim) return block("其他管理员已认领，等待该任务完成。");
  if (headRelease || source.reservedByOther)
    return block("该版本已经发布或已有其他人的草稿，请核对版本。");
  const publish = mode === "publish" ? ["release:publish"] : [];
  if (
    release &&
    ["draft", "ready", "failed", "stopped"].includes(release.status)
  ) {
    const ready =
      release.status === "ready" && release.baseRevision === catalog.revision;
    if (ready && mode === "validate")
      return block("本次验收已通过。请核对回执，或选择发布已验收的版本。");
    const scopes = [
      "release:read",
      ...(!myClaim ? ["release:stage"] : []),
      ...(!ready ? ["release:validate"] : []),
      ...publish,
    ];
    const resume = ready
      ? myClaim
        ? undefined
        : "claim"
      : myClaim
        ? "validate"
        : "claim-and-validate";
    return { scopes, receipt: release, resume };
  }
  if (release && release.status !== "rolled-back")
    return block("原任务尚未结束或需要人工复核，请查看发行状态。");
  if (myClaim) return block("已认领，请继续原任务，勿重复转换。");
  return {
    scopes: [
      "release:read",
      "release:stage",
      "release:convert",
      "release:validate",
      ...publish,
    ],
  };
}
