import { z } from 'zod';
import { endpoint } from '../endpoint.ts';
import { libraryEntrySchema, catalogVersionSchema } from './account.ts';

const id=z.string().min(1).max(200), integer=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const kind=z.enum(['tag','group']);
const name=z.string().trim().min(1).refine(value=>[...value].length<=30&&!/[\p{Cc}\p{Cf}]/u.test(value));
const status=z.enum(['wanted','playing','completed','paused','dropped']);
export const readerCollectionSchema=z.object({id,name});
export const readerLibraryEntrySchema=libraryEntrySchema.extend({addedAt:integer.nullable(),pinned:z.boolean(),tagIds:z.array(id),groupIds:z.array(id),lastPlayedAt:integer.nullable(),lastOpenedAt:integer.nullable()});
export const readerOrganizeSchema=z.object({items:z.array(z.object({workId:id,revision:integer}).strict()).min(1).max(100),status:status.optional(),tagIds:z.array(id).max(100).optional(),groupIds:z.array(id).max(50).optional(),pinned:z.boolean().optional()}).strict().refine(value=>new Set(value.items.map(i=>i.workId)).size===value.items.length&&['status','tagIds','groupIds','pinned'].some(k=>Object.hasOwn(value,k)));
export const readerStatisticsSchema=z.object({timeZone:z.literal('Asia/Shanghai'),coverageStart:integer,totalSeconds:integer,historicalSeconds:integer,monthSeconds:integer,yearSeconds:integer,year:integer,workCount:integer,completedCount:integer,statuses:z.array(z.object({status:z.string(),count:integer})),works:z.array(z.object({workId:id,title:z.string(),url:z.string(),seconds:integer,status:z.string()})),days:z.array(z.object({day:z.string(),seconds:integer}))});
export const readerOverviewSchema=z.object({timeZone:z.literal('Asia/Shanghai'),coverageStart:integer,monthSeconds:integer,recent:z.array(z.object({workId:id,title:z.string(),url:z.string(),version:catalogVersionSchema.nullable(),lastPlayedAt:integer.nullable(),lastOpenedAt:integer.nullable(),lastBackupAt:integer.nullable(),activity:z.enum(['opened','played'])})).max(6)});
export const readerCollectionCreateSchema=z.object({kind,name}).strict();
const params=z.object({id}),empty=z.object({});
export const readerEnhancementContract={
 readerOverview:endpoint('GET','/api/me/reader-overview',empty,readerOverviewSchema),
 readerStatistics:endpoint('GET','/api/me/reader-statistics',z.object({query:z.object({year:z.string().optional()}).optional()}),readerStatisticsSchema),
 readerLibrary:endpoint('GET','/api/me/library-organization',empty,z.object({entries:z.array(readerLibraryEntrySchema),tags:z.array(readerCollectionSchema),groups:z.array(readerCollectionSchema)})),
 readerOrganize:endpoint('PATCH','/api/me/library-organization',z.object({body:readerOrganizeSchema}),z.array(readerLibraryEntrySchema)),
 readerCollectionCreate:endpoint('POST','/api/me/library-collections',z.object({body:readerCollectionCreateSchema}),readerCollectionSchema),
 readerCollectionRename:endpoint('PATCH','/api/me/library-collections/{id}',z.object({params,body:readerCollectionCreateSchema}),readerCollectionSchema),
 readerCollectionDelete:endpoint('DELETE','/api/me/library-collections/{id}',z.object({params,body:z.object({kind}).strict()}),z.object({ok:z.literal(true)})),
};
export type ReaderStatisticsData=z.infer<typeof readerStatisticsSchema>;
export type ReaderOverviewData=z.infer<typeof readerOverviewSchema>;
export type ReaderLibraryEntry=z.infer<typeof readerLibraryEntrySchema>;
