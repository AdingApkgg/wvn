import {z} from 'zod';
import {endpoint} from '../endpoint.ts';
const empty=z.object({});
const ok=z.object({ok:z.literal(true)});
export const accountInsightsSchema=z.object({
 recovery:z.object({remaining:z.number(),group:z.string(),saved:z.boolean()}),
 devices:z.array(z.object({id:z.string(),name:z.string(),current:z.boolean(),createdAt:z.number(),lastActiveAt:z.number().nullable()})),
 saves:z.object({enabled:z.boolean(),usedBytes:z.number(),reservedBytes:z.number(),quotaBytes:z.number(),profiles:z.array(z.object({id:z.string(),versionId:z.string(),engineReleaseId:z.string().optional(),backedUpAt:z.number().nullable(),conflictCopies:z.number()}))}),
});
export const accountInsightsContract={
 accountInsights:endpoint('GET','/api/me/insights',empty,accountInsightsSchema),
 recoveryConfirm:endpoint('POST','/api/me/recovery-confirmation',z.object({body:z.object({group:z.string().max(100)}).strict()}),ok),
 revokeOtherDevices:endpoint('POST','/api/me/devices/revoke-others',z.object({body:z.object({}).strict()}),ok),
};
