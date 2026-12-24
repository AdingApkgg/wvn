import { z } from 'zod';
import { endpoint } from '../endpoint.ts';
import { catalogVersionSchema } from './account.ts';

export const notificationCategorySchema = z.enum(['updates', 'moderation', 'saves', 'quota']);
export const notificationPreferencesSchema = z.object({ updates: z.boolean(), moderation: z.boolean(), saves: z.boolean(), quota: z.boolean() });
export const notificationItemSchema = z.object({
  id: z.string(), category: notificationCategorySchema, eventType: z.string(), createdAt: z.number(), readAt: z.number().nullable(),
  work: z.object({ id: z.string(), title: z.string(), url: z.string() }).nullable(), versions: z.array(catalogVersionSchema), href: z.string().nullable(),
});
export const notificationPageSchema = z.object({ items: z.array(notificationItemSchema), unread: z.number().int().nonnegative(), next: z.string().nullable(), catalogAvailable: z.boolean() });
export const notificationContract = {
  notificationList: endpoint('GET', '/api/me/notifications', z.object({ query: z.object({ cursor: z.string().regex(/^[1-9]\d{0,18}$/).optional(), limit: z.coerce.number().int().min(1).max(50).optional() }).optional() }), notificationPageSchema),
  notificationRead: endpoint('PATCH', '/api/me/notifications/read', z.object({ body: z.object({ id: z.string().regex(/^[1-9]\d{0,18}$/).optional() }).strict() }), z.object({ ok: z.literal(true) })),
  notificationPreferences: endpoint('GET', '/api/me/notifications/preferences', z.object({}), notificationPreferencesSchema),
  notificationPreferenceSet: endpoint('PATCH', '/api/me/notifications/preferences', z.object({ body: z.object({ category: notificationCategorySchema, enabled: z.boolean() }).strict() }), notificationPreferencesSchema),
};
