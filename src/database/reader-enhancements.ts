import type { Migration } from './migrations.ts';

export const readerEnhancementMigrations: Migration[] = [{ id: '010-reader-enhancements', sql: `
ALTER TABLE wg_library ADD COLUMN added_at bigint;
ALTER TABLE wg_library ADD COLUMN pinned boolean NOT NULL DEFAULT false;
ALTER TABLE wg_plays ADD COLUMN last_activity_at bigint;
CREATE TABLE wg_reader_collections (
 owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 id text NOT NULL, kind text NOT NULL CHECK(kind IN ('tag','group')), name text NOT NULL,
 PRIMARY KEY(owner,id), UNIQUE(owner,kind,name)
);
CREATE TABLE wg_reader_memberships (
 owner text NOT NULL, work_id text NOT NULL, collection_id text NOT NULL,
 PRIMARY KEY(owner,work_id,collection_id),
 FOREIGN KEY(owner,work_id) REFERENCES wg_library(user_id,work_id) ON DELETE CASCADE,
 FOREIGN KEY(owner,collection_id) REFERENCES wg_reader_collections(owner,id) ON DELETE CASCADE
);
CREATE TABLE wg_reading_days (
 owner text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 work_id text NOT NULL, version_id text NOT NULL, day text NOT NULL CHECK(day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
 seconds bigint NOT NULL CHECK(seconds>=0), PRIMARY KEY(owner,work_id,version_id,day)
);
CREATE TABLE wg_reader_metadata(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),coverage_start bigint NOT NULL);
INSERT INTO wg_reader_metadata(singleton,coverage_start) VALUES(true,floor(extract(epoch FROM clock_timestamp())*1000)::bigint);
` }];

const dayMs = 86_400_000, shanghaiOffset = 8 * 3_600_000;
export function readingDay(timestamp: number) { return new Date(timestamp + shanghaiOffset).toISOString().slice(0,10); }
/** 按实际区间的累计整数秒分配，尾段承接舍入余数，绝不凭会话开始日期补历史。 */
export function readingDayCredits(start: number, end: number, delta: number) {
 const result: {day:string;seconds:number}[] = [];
 let cursor=start,assigned=0;
 while(cursor<end && assigned<delta){
  const boundary=(Math.floor((cursor+shanghaiOffset)/dayMs)+1)*dayMs-shanghaiOffset;
  const next=Math.min(end,boundary),cumulative=next===end?delta:Math.min(delta,Math.floor((next-start)/1000));
  if(cumulative>assigned)result.push({day:readingDay(cursor),seconds:cumulative-assigned});
  assigned=cumulative;cursor=next;
 }
 return result;
}
