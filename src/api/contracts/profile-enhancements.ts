import { z } from 'zod';
import { endpoint } from '../endpoint.ts';
import { shareViewSchema } from './shares.ts';

export const avatarPresetSchema = z.enum(['indigo', 'jade', 'sunset', 'rose']);
export const profileAvatarSchema = z.object({
  preset: avatarPresetSchema,
  version: z.string().uuid().nullable(),
  animated: z.boolean(),
  fallback: z.enum(['png', 'jpeg']).nullable(),
});
const ids = (max: number) => z.array(z.string().min(1).max(200)).max(max).refine(items => new Set(items).size === items.length);
export const profileEnhancementInputSchema = z.object({
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  preset: avatarPresetSchema,
  featuredWorkIds: ids(6),
  featuredShareIds: ids(3),
  libraryPublic: z.boolean(),
  statisticsPublic: z.boolean(),
}).strict();
export const ownProfileEnhancementSchema = profileEnhancementInputSchema.omit({preset:true}).extend({avatar:profileAvatarSchema});
export const publicWorkSummarySchema = z.object({id:z.string(),title:z.string(),url:z.string()});
/** 公共资料独立建模，禁止复用含 revision、私有备注或主人身份的响应。 */
export const publicProfileShowcaseSchema = z.object({
  uid:z.string(), name:z.string(), bio:z.string(), joinedAt:z.string(),
  avatar: profileAvatarSchema,
  featuredWorks: z.array(publicWorkSummarySchema),
  featuredShares: z.array(shareViewSchema),
  library: z.array(z.object({work:publicWorkSummarySchema,status:z.string()})).nullable(),
  statistics: z.object({seconds:z.number().nonnegative(),completed:z.number().int().nonnegative(),workCount:z.number().int().nonnegative()}).nullable(),
});
export const profileEnhancementContract = {
  profileEnhancementGet: endpoint('GET','/api/me/profile/enhancements',z.object({}),ownProfileEnhancementSchema),
  profileEnhancementUpdate: endpoint('PATCH','/api/me/profile/enhancements',z.object({body:profileEnhancementInputSchema}),ownProfileEnhancementSchema),
  profileEnhancementChoices: endpoint('GET','/api/me/profile/enhancement-choices',z.object({}),z.object({works:z.array(publicWorkSummarySchema),shares:z.array(z.object({id:z.string(),title:z.string()}))})),
  profileVisitorPreview: endpoint('GET','/api/me/profile/preview',z.object({}),publicProfileShowcaseSchema),
  publicProfileShowcase: endpoint('GET','/api/public/users/{uid}/showcase',z.object({params:z.object({uid:z.string()})}),publicProfileShowcaseSchema),
  profileAvatarRemove: endpoint('DELETE','/api/me/profile/avatar',z.object({}),ownProfileEnhancementSchema),
};
export type ProfileAvatarValue = z.infer<typeof profileAvatarSchema>;
export type OwnProfileEnhancement = z.infer<typeof ownProfileEnhancementSchema>;
export type PublicProfileShowcase = z.infer<typeof publicProfileShowcaseSchema>;
