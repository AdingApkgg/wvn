import type { Migration } from "./migrations.ts";

export const guideMigrations: Migration[] = [{id:"018-community-guides",sql:`
CREATE TABLE wg_guide_entries (
  id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('guide','aliases','language','tags')),
  work text NOT NULL, version text, CHECK((version IS NULL) = (kind='aliases')),
  author bigint REFERENCES wg_public_profiles(uid) ON DELETE SET NULL,
  revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
  published boolean NOT NULL DEFAULT false, updated timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX wg_guide_field ON wg_guide_entries(work,COALESCE(version,''),kind) WHERE kind<>'guide';
CREATE INDEX wg_guide_versions ON wg_guide_entries(work,version,updated DESC) WHERE published;

CREATE TABLE wg_guide_revisions (
  id uuid PRIMARY KEY, entry uuid NOT NULL REFERENCES wg_guide_entries(id) ON DELETE CASCADE,
  author bigint REFERENCES wg_public_profiles(uid) ON DELETE SET NULL,
  reviewer bigint REFERENCES wg_public_profiles(uid) ON DELETE SET NULL,
  base integer NOT NULL CHECK(base>=0), revision integer, data jsonb,
  note text NOT NULL, reason text NOT NULL DEFAULT '',
  status text NOT NULL CHECK(status IN ('pending','approved','rejected','rollback')),
  created timestamptz NOT NULL DEFAULT now(), decided timestamptz,
  UNIQUE(entry,revision),
  CHECK((status IN ('approved','rollback'))=(revision IS NOT NULL)),
  CHECK(revision IS NULL OR revision=base+1),
  CHECK((status='pending')=(decided IS NULL)),
  CHECK(status='rollback' OR data IS NOT NULL)
);
CREATE INDEX wg_guide_queue ON wg_guide_revisions(status,created DESC,id);
CREATE INDEX wg_guide_mine ON wg_guide_revisions(author,created DESC,id);
`}];
