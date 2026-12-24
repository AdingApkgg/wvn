import { z } from "zod";
import { endpoint } from "../endpoint.ts";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative();
const source = { workId: id, versionId: id, recipe: digest };
const release = z
  .object({
    releaseId: z.uuid(),
    artifactDigest: digest,
    status: z.string(),
    baseRevision: revision,
  })
  .nullable();
const catalog = z.object({
  revision,
  busy: z.boolean(),
  items: z.array(
    z.object({
      ...source,
      title: z.string(),
      claimed: z.boolean(),
      myClaim: z.uuid().nullable(),
      head: z.uuid().nullable(),
      mine: z.boolean(),
      reservedByOther: z.boolean(),
      release,
      headRelease: release,
    }),
  ),
});
const grant = z.object({
  ...source,
  id: z.uuid(),
  scopes: z.array(z.string()),
  expires: z.string(),
  revoked: z.string().nullable(),
});
const input = z.strictObject({
  ...source,
  revision,
  mode: z.enum(["validate", "publish", "rollback"]),
  seconds: z.union([z.literal(3600), z.literal(86400), z.literal(604800)]),
});
const issued = z.strictObject({
  id: z.uuid(),
  token: z.string().regex(/^wvn_admin_[\w-]{43}$/),
  expires: z.string(),
});
const state = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  catalog.extend({
    enabled: z.literal(true),
    target: z.literal("staging"),
    grants: z.array(grant),
  }),
]);

export type PublishingState = z.infer<typeof state>;
export type RegisteredSources = z.infer<typeof catalog>;
export type GrantInput = z.infer<typeof input>;
export type GrantReceipt = z.infer<typeof issued>;
export type Grant = z.infer<typeof grant>;
const path = "/api/dash/publishing";
export const publishingContract = {
  dashPublishing: endpoint("GET", path, z.object({}), state),
  dashIssuePublishingToken: endpoint(
    "POST",
    `${path}/tokens`,
    z.object({ body: input }),
    issued,
  ),
  dashRevokePublishingToken: endpoint(
    "POST",
    `${path}/tokens/{id}/revoke`,
    z.object({ params: z.object({ id: z.uuid() }), body: z.strictObject({}) }),
    z.object({ revoked: z.literal(true) }),
  ),
};
