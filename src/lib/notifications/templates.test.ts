import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMPLATE_CODES, hasTemplate, renderNotification, resolveLanguage } from "./templates";

afterEach(() => {
  vi.unstubAllEnvs();
});

/** The production-shaped origins. Without them every absolute link collapses to a bare path. */
function stubOrigins() {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_MARKETING_ORIGIN", "https://crecyos.com");
  vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
}

describe("resolveLanguage", () => {
  it("maps every supported locale to a base language with an English fallback", () => {
    expect(resolveLanguage("en-US")).toBe("en");
    expect(resolveLanguage("en-CA")).toBe("en");
    expect(resolveLanguage("es-MX")).toBe("es");
    expect(resolveLanguage("fr-CA")).toBe("fr");
    // An unknown locale must still produce a message rather than dropping it.
    expect(resolveLanguage("de-DE")).toBe("en");
  });
});

describe("hasTemplate", () => {
  it("knows the templates commands actually enqueue", () => {
    for (const code of ["staff_invitation", "resident_invitation", "owner_invitation", "document_delivered", "announcement_published", "conversation_message_received"]) {
      expect(hasTemplate(code)).toBe(true);
    }
  });
  it("rejects an unknown code and inherited Object properties", () => {
    expect(hasTemplate("not_a_template")).toBe(false);
    expect(hasTemplate("constructor")).toBe(false);
    expect(hasTemplate("toString")).toBe(false);
  });
});

describe("renderNotification", () => {
  it("gives a renter the exact tour conversation for changes", () => {
    stubOrigins();
    vi.stubEnv("NEXT_PUBLIC_RENTALS_ORIGIN", "https://rent.crecyos.com");
    for (const templateCode of ["rental_tour_confirmed", "rental_tour_rescheduled"]) {
      const message = renderNotification({ templateCode, locale: "en-US", payload: {
        tourReference: "TOUR-1234ABCDEF90", confirmedStartAt: "2026-12-03T22:00:00Z", timeZone: "America/New_York",
      } });
      expect(message?.ctaUrl).toBe("https://rent.crecyos.com/inquiries/conversation?ref=TOUR-1234ABCDEF90");
      expect(message?.details?.some(({ value }) => value.includes("5:00 PM"))).toBe(true);
    }
  });

  it("shows the actual signature deadline and keeps the invitation secret in the link fragment", () => {
    stubOrigins();
    const agreementId = "18ded40e-f52a-44e9-ade2-022e3fadbb0a";
    const token = "a".repeat(64);
    const message = renderNotification({ templateCode: "rental_agreement_signing_requested", locale: "en-US", payload: {
      agreementId, signingInvitationToken: token, expiresAt: "2026-12-03T22:00:00Z",
    } });
    const secureLink = `https://crecyliving.com/documents/agreements/claim#token=${token}`;
    expect(message?.ctaUrl).toBe(secureLink);
    expect(message?.details?.find(({ label }) => label === "Sign by")?.value).toContain("10:00 PM UTC");
    expect(message?.body).toContain(secureLink);
    expect(message?.body.replace(secureLink, "")).not.toContain(token);
  });

  it("binds a rental recovery credential to the recovery fragment, not the initial verification link", () => {
    stubOrigins();
    vi.stubEnv("NEXT_PUBLIC_RENTALS_ORIGIN", "https://rent.crecyos.com");
    const token = "a".repeat(64);
    const reference = "APP-1234ABCDEF90";
    for (const locale of ["en-US", "es-MX", "fr-CA"]) {
      const recovery = renderNotification({ templateCode: "rental_application_recovery", locale,
        payload: { verificationToken: token, applicationReference: reference } });
      expect(recovery?.ctaUrl).toBe(`https://rent.crecyos.com/applications/verify#recovery=${token}`);
      expect(recovery?.details?.[0]?.value).toBe(reference);
    }
  });

  it("returns null for an unknown template so the worker can dead-letter it", () => {
    expect(renderNotification({ templateCode: "nope", locale: "en-US", payload: {} })).toBeNull();
  });

  it("keeps payload values inert: single line, no markup, bounded", () => {
    const rendered = renderNotification({
      templateCode: "document_delivered",
      locale: "en-US",
      payload: { documentTitle: "<script>alert(1)</script>\nsecond line", organizationName: "Acme" },
    })!;
    expect(rendered.subject).not.toContain("<");
    expect(rendered.subject).not.toContain(">");
    expect(rendered.subject).not.toContain("\n");
  });

  it("uses an absolute secure link when one is supplied", () => {
    const rendered = renderNotification({
      templateCode: "document_delivered",
      locale: "en-US",
      payload: { documentTitle: "Lease", secureLinkUrl: "https://app.example.com/documents/secure/tok", expiresAt: "2026-09-01T00:00:00Z" },
    })!;
    expect(rendered.body).toContain("https://app.example.com/documents/secure/tok");
    expect(rendered.body).toContain("2026-09-01");
  });

  it("REFUSES a relative secure link and falls back to the recipient's own portal", () => {
    // A bare path is a dead link in an email; emitting it would look fine and silently fail.
    stubOrigins();
    const rendered = renderNotification({
      templateCode: "document_delivered",
      locale: "en-US",
      payload: { documentTitle: "Lease", secureLinkUrl: "/documents/secure/tok" },
      audience: "resident",
    })!;
    expect(rendered.body).not.toContain("/documents/secure/tok");
    expect(rendered.ctaUrl).toBe("https://crecyliving.com/documents");
  });

  it("sends each document recipient to the portal THEY can open", () => {
    stubOrigins();
    // This template reaches residents, owners and vendor contacts under one code, and it used to send
    // all three to `link("/documents", "operator")` — the RESIDENT path on the OPERATOR origin, a page
    // that exists for nobody who receives this message. An owner landed on a resident route of a
    // console they have no account on.
    const payload = { documentTitle: "Lease renewal" };
    const resident = renderNotification({ templateCode: "document_delivered", locale: "en-US", payload, audience: "resident" })!;
    const owner = renderNotification({ templateCode: "document_delivered", locale: "en-US", payload, audience: "owner" })!;

    expect(resident.ctaUrl, "resident").toBe("https://crecyliving.com/documents");
    expect(owner.ctaUrl, "owner").toBe("https://owner.crecyos.com/owner/documents");
    expect(owner.ctaUrl, "owner sent to the resident path").not.toContain("crecyliving.com");
  });

  it("offers no button to a recipient with no portal", () => {
    stubOrigins();
    // A vendor contact has no Crecy surface (FD-037), and an unresolved audience is not a guess worth
    // making. A link that fails one click later is not an improvement on failing zero clicks later.
    for (const audience of [null, "operator"] as const) {
      const rendered = renderNotification({
        templateCode: "document_delivered",
        locale: "en-US",
        payload: { documentTitle: "Lease renewal" },
        audience,
      })!;
      expect(rendered.ctaUrl, `${audience}`).toBeUndefined();
      expect(rendered.body, `${audience}`).not.toContain("/documents");
      // And the COPY must not imply one either. "Confirm you have read them" describes an action in a
      // portal, which is a product a vendor contact cannot open.
      expect(rendered.body, `${audience}: copy implies a portal`).not.toContain("confirm you have read");
      expect(rendered.body, `${audience}`).toContain("can send you a copy or a secure link");
    }
  });

  it("keeps the portal wording for a recipient who has one", () => {
    stubOrigins();
    for (const audience of ["resident", "owner"] as const) {
      const rendered = renderNotification({
        templateCode: "document_delivered",
        locale: "en-US",
        payload: { documentTitle: "Lease renewal" },
        audience,
      })!;
      expect(rendered.body, audience).toContain("confirm you have read");
    }
  });

  it("renders the secure link in each supported language", () => {
    const payload = { documentTitle: "Lease", secureLinkUrl: "https://app.example.com/s/tok" };
    for (const locale of ["en-US", "es-MX", "fr-CA"]) {
      const rendered = renderNotification({ templateCode: "document_delivered", locale, payload })!;
      expect(rendered.subject.length).toBeGreaterThan(0);
      expect(rendered.body).toContain("https://app.example.com/s/tok");
    }
  });

  it("builds portal links from the configured site origin", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com/");
    const rendered = renderNotification({ templateCode: "staff_invitation", locale: "en-US", payload: { organizationName: "Acme" } })!;
    expect(rendered.body).toContain("https://app.example.com/settings/team/accept");
  });

  it("sends each audience to its own origin, derived from the template code", () => {
    // NEXT_PUBLIC_SITE_URL is the OPERATOR origin. Before this split every recipient got it, so a
    // resident invitation and an owner invitation both pointed into Crecy OS.
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.crecyos.com");
    vi.stubEnv("NEXT_PUBLIC_MARKETING_ORIGIN", "https://crecyos.com");
    vi.stubEnv("NEXT_PUBLIC_LIVING_ROOT_DOMAIN", "crecyliving.com");
    const render = (templateCode: string) =>
      renderNotification({ templateCode, locale: "en-US", payload: { organizationName: "Acme", title: "T" } })!.body;

    expect(render("staff_invitation")).toContain("https://app.crecyos.com/settings/team/accept");
    expect(render("resident_invitation")).toContain("https://crecyliving.com/invitations/accept");
    expect(render("owner_invitation")).toContain("https://owner.crecyos.com/invitations/accept");
    expect(render("announcement_published")).toContain("https://crecyliving.com/home");

    // No resident or owner mail may point into the operator application.
    expect(render("resident_invitation")).not.toContain("app.crecyos.com");
    expect(render("owner_invitation")).not.toContain("app.crecyos.com");
  });

  it("keeps every audience on one origin in development", () => {
    // Otherwise a dev inbox receives production URLs and Playwright has nothing reachable to click.
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
    const rendered = renderNotification({ templateCode: "resident_invitation", locale: "en-US", payload: {} })!;
    expect(rendered.body).toContain("http://localhost:3000/invitations/accept");
  });
});

describe("invitation activation links", () => {
  it("carries the activation token so the accept page is reachable", () => {
    // Without it every invitation email linked to a bare /invitations/accept, and the page answered
    // "The invitation link is incomplete." — the invitation was undeliverable by its own email.
    const rendered = renderNotification({
      templateCode: "resident_invitation",
      locale: "en-US",
      payload: { organizationName: "Northstar", invitationToken: "abc-DEF_123" },
    });
    expect(rendered?.body).toContain("/invitations/accept?token=abc-DEF_123");
  });

  it("carries Spanish through direct activation links on each recipient's host", () => {
    stubOrigins();
    const payload = { invitationToken: "abc-DEF_123" };
    const render = (templateCode: string, locale: string) => renderNotification({ templateCode, locale, payload })?.ctaUrl;
    expect(render("resident_invitation", "es-MX")).toBe("https://crecyliving.com/invitations/accept?token=abc-DEF_123&lang=es-MX");
    expect(render("resident_invitation", "en-US")).toBe("https://crecyliving.com/invitations/accept?token=abc-DEF_123");
    expect(render("owner_invitation", "es-MX")).toBe("https://owner.crecyos.com/invitations/accept?token=abc-DEF_123&lang=es-MX");
    expect(render("staff_invitation", "es-MX")).toBe("https://app.crecyos.com/settings/team/accept?token=abc-DEF_123&lang=es-MX");
  });

  it("carries the token for owner and staff invitations too", () => {
    const owner = renderNotification({
      templateCode: "owner_invitation", locale: "en-US", payload: { invitationToken: "tok_owner-1" },
    });
    const staff = renderNotification({
      templateCode: "staff_invitation", locale: "en-US", payload: { roleCode: "org_owner", invitationToken: "tok_staff-1" },
    });
    expect(owner?.body).toContain("/invitations/accept?token=tok_owner-1");
    expect(staff?.body).toContain("/settings/team/accept?token=tok_staff-1");
    // And the role reads as a role, not as a database identifier. It is now a labelled detail row
    // rather than a clause, so the assertion is on the row rather than on the sentence wording.
    expect(staff?.details).toContainEqual({ label: "Role", value: "Owner" });
    expect(staff?.body).toContain("Role: Owner");
    expect(staff?.body).not.toContain("org_owner");
  });

  it("falls back to the bare path when no token is present, so older queued jobs still render", () => {
    const rendered = renderNotification({
      templateCode: "resident_invitation", locale: "en-US", payload: { organizationName: "Northstar" },
    });
    expect(rendered?.body).toContain("/invitations/accept");
    expect(rendered?.body).not.toContain("?token=");
  });

  it("refuses a malformed token rather than emitting a broken query string", () => {
    const rendered = renderNotification({
      templateCode: "resident_invitation",
      locale: "en-US",
      payload: { invitationToken: "not a token&injected=1" },
    });
    expect(rendered?.body).not.toContain("?token=");
    expect(rendered?.body).not.toContain("injected");
  });
});

/**
 * The template matrix.
 *
 * Every template, in every language, with the properties that make a transactional message safe to
 * send: it names the sender, it has exactly one thing to do, it says what happens if you ignore it,
 * and it does not promise a capability the pilot has not switched on.
 */
describe("the transactional template matrix", () => {
  const LANGUAGES = [["en", "en-US"], ["es", "es-MX"], ["fr", "fr-CA"]] as const;
  const INVITATIONS = ["staff_invitation", "resident_invitation", "owner_invitation"] as const;

  const payloadFor = () => ({
    organizationName: "Northstar Property Group",
    roleCode: "property_manager",
    expiresAt: "2026-09-21T10:00:00Z",
    mfaRequired: false,
    documentTitle: "Lease renewal",
    title: "Water shutoff on Tuesday",
    invitationToken: "tok-abc_123",
    agreementId: "18ded40e-f52a-44e9-ade2-022e3fadbb0a",
    signingInvitationToken: "a".repeat(64),
    conversationToken: "b".repeat(64),
  });

  it("renders every template in every language with a subject, a body and a heading", () => {
    for (const templateCode of TEMPLATE_CODES) {
      for (const [language, locale] of LANGUAGES) {
        const rendered = renderNotification({ templateCode, locale, payload: payloadFor() });
        expect(rendered, `${templateCode}/${language}`).not.toBeNull();
        expect(rendered!.subject.length, `${templateCode}/${language}: subject`).toBeGreaterThan(8);
        expect(rendered!.body.length, `${templateCode}/${language}: body`).toBeGreaterThan(40);
        expect(rendered!.heading, `${templateCode}/${language}: heading`).toBeTruthy();
        expect(rendered!.language, `${templateCode}/${language}: language`).toBe(language);
        // The plain-text part is composed from the structured fields, so it must carry the link.
        if (rendered!.ctaUrl) {
          expect(rendered!.body, `${templateCode}/${language}: text part lost the link`).toContain(rendered!.ctaUrl);
        }
      }
    }
  });

  it("names the inviting organization in every invitation, in every language", () => {
    for (const templateCode of INVITATIONS) {
      for (const [language, locale] of LANGUAGES) {
        const rendered = renderNotification({ templateCode, locale, payload: payloadFor() });
        expect(rendered!.body, `${templateCode}/${language}`).toContain("Northstar Property Group");
        expect(rendered!.details, `${templateCode}/${language}: organization row`)
          .toContainEqual(expect.objectContaining({ value: "Northstar Property Group" }));
      }
    }
  });

  it("states the 24-hour sign-in link expiry and what to do if the invitation was unexpected", () => {
    const expectations = {
      en: ["24 hours", "not expecting"],
      es: ["24 horas", "no esperabas"],
      fr: ["24 heures", "n'attendiez pas"],
    } as const;
    for (const templateCode of INVITATIONS) {
      for (const [language, locale] of LANGUAGES) {
        const rendered = renderNotification({ templateCode, locale, payload: payloadFor() });
        for (const phrase of expectations[language]) {
          expect(rendered!.securityNote ?? "", `${templateCode}/${language}: ${phrase}`).toContain(phrase);
        }
      }
    }
  });

  it("never leaks a raw role code, in any language, even for an unknown role", () => {
    for (const roleCode of ["org_owner", "maintenance_coordinator", "read_only_auditor", "some_future_role"]) {
      for (const [language, locale] of LANGUAGES) {
        const rendered = renderNotification({ templateCode: "staff_invitation", locale, payload: { ...payloadFor(), roleCode } });
        expect(rendered!.body, `${roleCode}/${language}`).not.toContain(roleCode);
        expect(rendered!.body, `${roleCode}/${language}: underscore identifier`).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
      }
    }
  });

  it("promises no capability the pilot has not switched on", () => {
    // Online payment is not activated for the pilot, and no uploaded file is inspected for malware.
    // An invitation that opens onto a missing feature is a broken promise on the first visit.
    const forbidden = [
      /\bpay (?:your )?rent\b/i, /\bmake a payment\b/i, /\bmake payments\b/i, /\bpagar\b/i, /\bpayer\b/i,
      /\bscan(?:ned|ning)?\b/i, /\bmalware\b/i, /\bvirus\b/i,
    ];
    for (const templateCode of TEMPLATE_CODES) {
      for (const [language, locale] of LANGUAGES) {
        const rendered = renderNotification({ templateCode, locale, payload: payloadFor() });
        for (const pattern of forbidden) {
          expect(rendered!.body, `${templateCode}/${language} matched ${pattern}`).not.toMatch(pattern);
        }
      }
    }
  });

  it("builds the sign-in link itself, from a token hash, on a Crecy origin", () => {
    stubOrigins();
    // One click both signs the recipient in and accepts the invitation. The credential in the payload
    // is an OPAQUE HASH, never a URL: a URL supplied by a caller is a URL this worker would then send
    // under Crecy's From domain and branding, which is a phishing primitive in our own envelope. The
    // destination is assembled here from an origin only this deployment supplies.
    const hash = "abcdef0123456789abcdef0123456789";
    for (const templateCode of INVITATIONS) {
      const rendered = renderNotification({ templateCode, locale: "en-US", payload: { ...payloadFor(), authTokenHash: hash } })!;
      const url = new URL(rendered.ctaUrl!);

      expect(url.pathname, templateCode).toBe("/auth/confirm");
      expect(url.searchParams.get("token_hash"), templateCode).toBe(hash);
      expect(url.searchParams.get("type"), templateCode).toBe("magiclink");
      // `next` stays RELATIVE: /auth/confirm re-validates it and builds the final redirect from its
      // own origin, so nothing in a payload can steer a just-signed-in user off-site.
      expect(url.searchParams.get("next"), templateCode).toMatch(/^\/[^/]/);
      expect(url.searchParams.get("next"), templateCode).toContain("token=tok-abc_123");

      const withoutHash = renderNotification({ templateCode, locale: "en-US", payload: payloadFor() });
      expect(withoutHash!.ctaUrl, `${templateCode}: fallback`).toContain("token=tok-abc_123");
      expect(withoutHash!.ctaUrl, `${templateCode}: fallback`).not.toContain("/auth/confirm");
    }
  });

  it("cannot be made to point an invitation anywhere but Crecy", () => {
    stubOrigins();
    // The whole point of carrying a hash rather than a URL. Anything that is not a plausible token
    // hash is simply not a credential, and the message falls back to the bare acceptance link — it
    // never becomes a destination.
    for (const hostile of [
      "https://evil.example/steal",
      "javascript:alert(1)",
      "//evil.example",
      "abc",
      "has spaces 0123456789abcdef",
    ]) {
      const rendered = renderNotification({
        templateCode: "staff_invitation",
        locale: "en-US",
        payload: { ...payloadFor(), authTokenHash: hostile },
      })!;
      expect(rendered.ctaUrl, hostile).toContain("/settings/team/accept");
      expect(rendered.ctaUrl, hostile).not.toContain("evil.example");
      expect(rendered.ctaUrl, hostile).not.toContain("javascript:");
    }
  });

  it("ignores an auth action URL, which is no longer a thing a payload can carry", () => {
    // The previous design put `properties.action_link` here. It is now inert: only `authTokenHash` is
    // read, so a stale job carrying the old key renders the fallback rather than an unusable link.
    const rendered = renderNotification({
      templateCode: "staff_invitation",
      locale: "en-US",
      payload: { ...payloadFor(), authActionUrl: "https://project.supabase.co/auth/v1/verify?token=x" },
    });
    expect(rendered!.ctaUrl).not.toContain("/auth/v1/verify");
    expect(rendered!.ctaUrl).toContain("/settings/team/accept");
  });

  it("mentions two-factor only when the role actually requires it", () => {
    const required = renderNotification({ templateCode: "staff_invitation", locale: "en-US", payload: { ...payloadFor(), mfaRequired: true } });
    const not = renderNotification({ templateCode: "staff_invitation", locale: "en-US", payload: { ...payloadFor(), mfaRequired: false } });
    expect(required!.body).toContain("two-factor");
    expect(not!.body).not.toContain("two-factor");
  });
});

describe("operational mail", () => {
  it("hands an outside vendor the whole job, with no link and nothing about the resident", () => {
    const payload = {
      organizationName: "Maple Property Group", publicReference: "WO-1A2B3C4D5E6F",
      scope: "Find and stop the leak\nabove the <b>hallway</b>.", propertyName: "Maple Court", unitCode: "2B",
      address: "12 Maple St, Atlanta, GA, 30301",
      scheduledStart: "2026-12-28T15:00:00Z", scheduledEnd: "2026-12-28T17:00:00Z", timeZone: "America/New_York",
    };
    const message = renderNotification({ templateCode: "work_order_vendor_assigned", locale: "en-US", payload })!;
    expect(message.subject).toBe("New job from Maple Property Group: WO-1A2B3C4D5E6F");
    expect(message.ctaUrl).toBeUndefined();
    expect(message.body).toContain("What needs doing: Find and stop the leak above the bhallway/b.");
    // In the property's own zone. The spaces around the dash are whatever Intl chooses for the range.
    expect(message.body).toMatch(/Planned visit: Mon, Dec 28, 10:00\sAM\s–\s12:00\sPM EST\./u);
    expect(message.body).toContain("contact Maple Property Group directly");
    expect(message.details).toEqual([
      { label: "Reference", value: "WO-1A2B3C4D5E6F" },
      { label: "Property", value: "Maple Court, unit 2B" },
      { label: "Address", value: "12 Maple St, Atlanta, GA, 30301" },
    ]);
    // No time booked yet is said plainly, and the other languages exist.
    const unbooked = renderNotification({ templateCode: "work_order_vendor_assigned", locale: "es-MX",
      payload: { ...payload, scheduledStart: null, scheduledEnd: null } })!;
    expect(unbooked.heading).toBe("Tienes un nuevo trabajo");
    expect(unbooked.body).toContain("Aún no hay hora de visita.");
    expect(renderNotification({ templateCode: "work_order_vendor_assigned", locale: "fr-CA", payload })!.heading).toBe("Vous avez un nouveau travail");
  });

  it("sends staff, residents and owners to their own portal pages", () => {
    stubOrigins();
    const id = "18ded40e-f52a-44e9-ade2-022e3fadbb0a";
    const cta = (templateCode: string, payload: Record<string, unknown>) =>
      renderNotification({ templateCode, locale: "en-US", payload })!.ctaUrl;
    expect(cta("maintenance_request_submitted_operator", { requestId: id })).toBe(`https://app.crecyos.com/app/maintenance/${id}`);
    expect(cta("maintenance_request_update", { requestId: id, stage: "completed" })).toBe(`https://crecyliving.com/maintenance/${id}`);
    expect(cta("payment_receipt", { documentId: id })).toBe(`https://crecyliving.com/receipts/${id}`);
    expect(cta("owner_approval_requested", { approvalId: id })).toBe(`https://owner.crecyos.com/owner/approvals/${id}`);
    expect(cta("owner_statement_ready", { snapshotId: id })).toBe(`https://owner.crecyos.com/owner/statements/${id}`);
    // A payload id that is not a UUID never becomes part of a path.
    expect(cta("payment_receipt", { documentId: "../../evil" })).toBe("https://crecyliving.com/home");
  });

  it("formats rent in the recipient's language and currency", () => {
    const render = (locale: string) => renderNotification({ templateCode: "payment_due", locale,
      payload: { amountMinor: 145000, currencyCode: "USD", dueDate: "2027-01-18" } })!;
    expect(render("en-US").subject).toBe("Rent of $1,450.00 is due January 18, 2027");
    expect(render("es-MX").body).toContain("18 de enero de 2027");
    expect(render("fr-CA").body).toMatch(/1\s450,00\s\$/);
  });

  it("tells the resident what stage their maintenance request reached", () => {
    const subject = (stage: string) => renderNotification({ templateCode: "maintenance_request_update", locale: "en-US",
      payload: { publicReference: "MR-ABC", stage } })!.subject;
    expect(subject("arranged")).toBe("Work is arranged for your maintenance request");
    expect(subject("completed")).toBe("Your maintenance request is complete");
    expect(subject("closed")).toBe("Your maintenance request was closed");
  });
});

describe("one-off charge mail", () => {
  it("names the charge in the operator's words, and keeps it inert", () => {
    const render = (locale: string, description: string) => renderNotification({ templateCode: "payment_charge_added", locale,
      payload: { amountMinor: 5000, currencyCode: "USD", dueDate: "2027-01-05", description, chargeType: "late_fee" } })!;
    const en = render("en-US", "Late fee for December");
    expect(en.subject).toBe("A new charge of $50.00 was added to your account");
    expect(en.body).toContain("Late fee for December");
    expect(render("es-MX", "Cargo por agua").subject).toContain("Se agregó un cargo");
    expect(render("en-US", "<script>x</script>\nInjected").body).not.toMatch(/<script>|\n\s*Injected/);
  });
});

describe("move-out mail", () => {
  it("tells the resident their final statement is ready and links to it", () => {
    const en = renderNotification({ templateCode: "deposit_final_statement", locale: "en-US",
      payload: { tenancyId: "10000000-0000-4000-8000-000000000001", propertyName: "Maple Court", unitCode: "101", movedOutOn: "2027-01-31", version: 1 } })!;
    expect(en.subject).toBe("Your final statement for Maple Court, unit 101");
    expect(en.body).toContain("anything kept from it and why");
    const es = renderNotification({ templateCode: "deposit_final_statement", locale: "es-MX", payload: { propertyName: "Maple Court" } })!;
    expect(es.subject).toBe("Tu estado de cuenta final de Maple Court");
  });

  it("reminds staff of the deadline and links to the move-out", () => {
    const tenancyId = "10000000-0000-4000-8000-000000000001";
    const ahead = renderNotification({ templateCode: "deposit_return_due", locale: "en-US",
      payload: { tenancyId, propertyName: "Maple Court", unitCode: "101", householdName: "Rivera household", dueOn: "2027-02-21", stage: "ahead" } })!;
    expect(ahead.subject).toContain("Deposit statement due");
    expect(ahead.subject).toContain("Rivera household, Maple Court, unit 101");
    expect(ahead.body).toContain(`/app/tenancies/${tenancyId}/closeout`);
    const due = renderNotification({ templateCode: "deposit_return_due", locale: "fr-CA", payload: { tenancyId, propertyName: "Maple Court", dueOn: "2027-02-21", stage: "due" } })!;
    expect(due.subject).toContain("dû maintenant");
  });
});

describe("visit mail", () => {
  const requestId = "10000000-0000-4000-8000-000000000002";
  const window = { scheduledStart: "2027-01-12T15:00:00Z", scheduledEnd: "2027-01-12T18:00:00Z", timeZone: "America/Chicago" };

  it("gives the resident the booked window in the property's local time", () => {
    const en = renderNotification({ templateCode: "maintenance_request_update", locale: "en-US",
      payload: { requestId, publicReference: "MR-ABC123", stage: "scheduled", ...window } })!;
    expect(en.subject).toBe("A repair visit is booked");
    expect(en.body).toMatch(/A visit for MR-ABC123 is booked for Tue, Jan 12, 9:00\s?(AM)?\s?–\s?12:00\s?PM CST\./);
    const es = renderNotification({ templateCode: "maintenance_request_update", locale: "es-MX",
      payload: { requestId, publicReference: "MR-ABC123", stage: "rescheduled", ...window } })!;
    expect(es.subject).toBe("Tu visita de reparación cambió de horario");
    expect(es.body).toContain("La visita para MR-ABC123 se movió a");
  });

  it("falls back to 'open the request' when the window is unusable, and mentions a window on arranged work", () => {
    const fallback = renderNotification({ templateCode: "maintenance_request_update", locale: "fr-CA",
      payload: { requestId, publicReference: "MR-ABC123", stage: "scheduled", scheduledStart: "soon", scheduledEnd: null } })!;
    expect(fallback.body).toContain("Ouvrez la demande pour voir quand.");
    const arranged = renderNotification({ templateCode: "maintenance_request_update", locale: "en-US",
      payload: { requestId, publicReference: "MR-ABC123", stage: "arranged", ...window, timeZone: "Not/AZone" } })!;
    expect(arranged.body).toMatch(/The first visit is booked for Tue, Jan 12, 3:00\s?(AM)?\s?–\s?6:00\s?PM UTC\./);
  });
});

describe("resident note mail", () => {
  const requestId = "10000000-0000-4000-8000-000000000003";
  const note = "We replaced the leaking valve.\nThe shutoff is now labeled <under> the heater.";

  it("adds the note to the completion email, flattened and without markup", () => {
    const en = renderNotification({ templateCode: "maintenance_request_update", locale: "en-US",
      payload: { requestId, publicReference: "MR-ABC123", stage: "completed", residentNote: note } })!;
    expect(en.subject).toBe("Your maintenance request is complete");
    expect(en.body).toContain("Your property team wrote:");
    expect(en.body).toContain("We replaced the leaking valve. The shutoff is now labeled under the heater.");
    expect(JSON.stringify(en.paragraphs)).not.toContain("<under>");
    const plain = renderNotification({ templateCode: "maintenance_request_update", locale: "en-US",
      payload: { requestId, publicReference: "MR-ABC123", stage: "completed" } })!;
    expect(plain.body).not.toContain("Your property team wrote:");
  });

  it("sends a note added after completion on its own, in the resident's language, and keeps it whole", () => {
    const long = "a".repeat(990) + " end.";
    const es = renderNotification({ templateCode: "maintenance_request_update", locale: "es-MX",
      payload: { requestId, publicReference: "MR-ABC123", stage: "note", residentNote: long } })!;
    expect(es.subject).toBe("Una nota de tu administrador sobre tu reparación");
    expect(es.body).toContain("Tu administrador agregó una nota a MR-ABC123:");
    expect(es.body).toContain(long);
    const fr = renderNotification({ templateCode: "maintenance_request_update", locale: "fr-CA",
      payload: { requestId, publicReference: "MR-ABC123", stage: "note", residentNote: "Le plombier revient vendredi." } })!;
    expect(fr.heading).toBe("Note sur votre réparation");
    expect(fr.body).toContain("Le plombier revient vendredi.");
  });
});
