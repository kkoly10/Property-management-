import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AUTH_ENTRY_COPY } from "../auth/entry-copy";

const authLayout = readFileSync(resolve(__dirname, "../../app/(auth)/layout.tsx"), "utf8");
const login = readFileSync(resolve(__dirname, "../../app/(auth)/login/page.tsx"), "utf8");
const stage = readFileSync(resolve(__dirname, "../../components/auth/auth-surface-stage.tsx"), "utf8");
const home = readFileSync(resolve(__dirname, "../../app/home/page.tsx"), "utf8");
const communityData = readFileSync(resolve(__dirname, "../data/living-community.ts"), "utf8");
const migration = readFileSync(resolve(__dirname, "../../../supabase/migrations/20260905040000_phase_8_living_community_presentation.sql"), "utf8");
const packageJson = JSON.parse(readFileSync(resolve(__dirname, "../../../package.json"), "utf8")) as { scripts?: Record<string,string> };

const media = [
  "../../../public/media/maple-court/exterior.jpg",
  "../../../public/media/maple-court/lobby.webp",
  "../../../public/media/maple-court/model-home.webp",
];

describe("Crecy Living community presentation", () => {
  it("ships decodable Maple Court media instead of truncated assets", () => {
    for (const relative of media) {
      const path = resolve(__dirname, relative);
      expect(existsSync(path)).toBe(true);
      expect(statSync(path).size).toBeGreaterThan(6_000);
      const bytes = readFileSync(path);

      if (relative.endsWith(".jpg")) {
        expect(bytes[0]).toBe(0xff);
        expect(bytes[1]).toBe(0xd8);
        expect(bytes[bytes.length - 2]).toBe(0xff);
        expect(bytes[bytes.length - 1]).toBe(0xd9);
      } else {
        expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
        expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
        expect(bytes.readUInt32LE(4) + 8).toBe(bytes.length);
      }
    }
  });

  it("serves the broken hero and courtyard sources as direct JPEGs with no build-time conversion", () => {
    expect(communityData).toContain('/media/maple-court/exterior.jpg');
    expect(communityData).toContain('courtyardImageUrl: null');
    expect(communityData).toContain('/media/maple-court/lobby.webp');
    expect(communityData).toContain('/media/maple-court/model-home.webp');
    expect(packageJson.scripts?.build).toBe("next build");
  });

  it("resolves explicit community hosts without making host classification an authorization grant", () => {
    expect(authLayout).toContain('classification.kind === "living-community"');
    expect(authLayout).toContain("getPublicLivingCommunityPresentation");
    expect(stage).toContain("community?.heroImageUrl");
    expect(stage).toContain('"Crecy Living · Demo"');
    expect(login).toContain("text.communitySignIn(community.displayName)");
    expect(AUTH_ENTRY_COPY["en-US"].communitySignIn("Maple Court")).toBe("Sign in to Maple Court");
    expect(AUTH_ENTRY_COPY["es-MX"].communitySignIn("Maple Court")).toBe("Inicia sesión en Maple Court");
  });

  it("uses authenticated resident scope for community media on the Living home", () => {
    expect(home).toContain("getResidentLivingCommunityPresentations");
    expect(home).toContain("item.tenancyId === home.tenancyId");
    expect(home).toContain("community?.heroImageUrl");
    expect(home).toContain("<LivingCommunityGallery");
  });

  it("keeps the migration structurally singular and additive", () => {
    expect((migration.match(/\bbegin;/g) ?? []).length).toBe(1);
    expect((migration.match(/\bcommit;/g) ?? []).length).toBe(1);
    expect((migration.match(/create table public\.living_community_profiles/g) ?? []).length).toBe(1);
    expect(migration).toContain("status <> 'published' or published_at is not null");
    expect(migration).not.toContain("drop table");
    expect(migration).not.toContain("drop column");
  });

  it("keeps the anonymous RPC limited to public-safe presentation fields", () => {
    const publicFunction = migration.slice(
      migration.indexOf("create or replace function public.get_public_living_community_profile"),
      migration.indexOf("create or replace function public.get_resident_living_community_profiles"),
    );
    expect(publicFunction).not.toContain("'organizationId'");
    expect(publicFunction).not.toContain("'propertyId'");
    expect(publicFunction).not.toContain("tenancyId");
    expect(publicFunction).not.toContain("household");
    expect(publicFunction).not.toContain("balance");
  });

  it("does not fabricate arbitrary community profiles", () => {
    expect(communityData).toContain('normalizedSubdomain === MAPLE_COURT_DEMO_PRESENTATION.subdomain');
    expect(communityData).not.toContain("propertyName ===");
  });

  it("keeps resident community media same-origin", () => {
    expect(migration).toContain("hero_image_url ~ '^/media/");
    expect(migration).toContain("'maplecourt'");
    expect(migration).not.toContain("hero_image_url ~ '^https://'");
    expect(communityData).toContain('url?.startsWith("/media/")');
    expect(communityData).toContain('url.includes("..")');
    expect(communityData).toContain("isDemo: true");
  });
});
