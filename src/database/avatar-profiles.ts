import type { Migration } from './migrations.ts';

export const avatarProfileMigrations: Migration[] = [{ id: '013-avatar-profile-enhancements', sql: `
CREATE TABLE wg_avatar_versions (
  id uuid PRIMARY KEY,
  owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  animated boolean NOT NULL,
  fallback text NOT NULL CHECK(fallback IN ('png','jpeg')),
  total_bytes integer NOT NULL CHECK(total_bytes BETWEEN 1 AND 1048576),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(id,owner)
);
CREATE INDEX wg_avatar_versions_owner ON wg_avatar_versions(owner);
CREATE TABLE wg_avatar_variants (
  version uuid NOT NULL,
  owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  format text NOT NULL CHECK(format IN ('avif','webp','png','jpeg')),
  bytes bytea NOT NULL CHECK(octet_length(bytes) BETWEEN 1 AND 1048576),
  PRIMARY KEY(version,format),
  FOREIGN KEY(version,owner) REFERENCES wg_avatar_versions(id,owner) ON DELETE CASCADE
);
CREATE INDEX wg_avatar_variants_owner ON wg_avatar_variants(owner);
CREATE TABLE wg_profile_preferences (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  preset text NOT NULL DEFAULT 'indigo' CHECK(preset IN ('indigo','jade','sunset','rose')),
  avatar_version uuid REFERENCES wg_avatar_versions(id) ON DELETE SET NULL,
  featured_work_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(featured_work_ids)='array' AND jsonb_array_length(featured_work_ids)<=6),
  featured_share_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(featured_share_ids)='array' AND jsonb_array_length(featured_share_ids)<=3),
  library_public boolean NOT NULL DEFAULT false,
  statistics_public boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0)
);
` }];
