import "server-only";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { staffPhotosSchema, type StaffPhotos } from "@/lib/validation/staff-photos";

export type StaffPhotosResult =
  | { mode: "ready"; photos: StaffPhotos }
  | { mode: "setup"; photos: StaffPhotos }
  | { mode: "error"; photos: null };

const preview: StaffPhotos = {
  membershipId: "00000000-0000-4000-8000-000000000002",
  photoDocumentId: null,
  photoUploadStatus: null,
  publicName: "Alex R.",
  membersWithPhoto: [],
};

/** Your own photo's state and which colleagues have a photo to show, for the active workspace. */
export async function getStaffPhotos(organizationId: string): Promise<StaffPhotosResult> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", photos: preview };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_staff_photos", { p_organization_id: organizationId });
  // PGRST202: the photo migration has not reached this database yet; pages show initials instead.
  if (error?.code === "PGRST202") return { mode: "error", photos: null };
  const parsed = staffPhotosSchema.safeParse(data);
  if (error || !parsed.success) return { mode: "error", photos: null };
  return { mode: "ready", photos: parsed.data };
}
