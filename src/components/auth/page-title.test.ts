import { expect, it } from "vitest";
import { generateMetadata as loginMetadata } from "@/app/(auth)/login/page";
import { localizedTitle } from "./page-title";

const titles = { "en-US": "Sign in", "es-MX": "Iniciar sesión" } as const;

it.each([
  [{}, "Sign in"],
  [{ lang: "es-MX" }, "Iniciar sesión"],
  [{ lang: ["es-MX", "en-US"] }, "Sign in"],
])("titles the page in its language without repeating the product name (%o)", async (query, title) => {
  await expect(localizedTitle(titles, Promise.resolve(query))).resolves.toEqual({ title });
});

it("is what the sign-in page uses", async () => {
  await expect(loginMetadata({ searchParams: Promise.resolve({ lang: "es-MX" }) })).resolves.toEqual({ title: "Iniciar sesión" });
});
