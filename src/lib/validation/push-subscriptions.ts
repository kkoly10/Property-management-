import { z } from "zod";

const base64url = (bytes: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}=*$`));

/** What PushSubscription.toJSON() gives, plus a short device name the person will recognize. */
export const registerPushSubscriptionSchema = z.object({
  endpoint: z.url().max(1024),
  keys: z.object({ p256dh: base64url(65), auth: base64url(16) }),
  deviceLabel: z.string().trim().max(80).optional(),
});

export const pushEndpointSchema = z.object({ endpoint: z.url().max(1024) });

export const pushDeviceStatusSchema = z.object({ activeDevices: z.number().int().min(0), thisDevice: z.boolean() });
export type PushDeviceStatus = z.infer<typeof pushDeviceStatusSchema>;

/** The cookie that lets sign-out turn this browser's push off on the server. It holds only an id. */
export const PUSH_SUBSCRIPTION_COOKIE = "crecy-push-device";
