import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { ownerApprovalExpectedActorHeader, ownerApprovalOperationReceiptHeader } from "../src/lib/validation/owner-approval-recovery";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { localSql, prepareLocalMaintenance, signIn } from "./maintenance-fixture";

test("owners reapprove a revised estimate while scoped staff hand off the repair", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3127");
  const { command, admin, predecessor, successor, previousStaff, nextStaff, primaryProperty, separateProperty, ownerA, ownerB, owners,
    createOrder, episode, today, org, read, password, nonce, identities, databaseUrl } = await prepareLocalMaintenance({
    successorRole: "maintenance_coordinator",
  });
  expect(predecessor.id).toBe(identities[1].id);
  expect(ownerA.id).toBe(identities[3].id);
  expect(ownerB.id).toBe(identities[4].id);
  // Explicit owner review still applies below the fixture's high-value MFA threshold.
  localSql(databaseUrl, `update public.organizations set settings=settings||'{"work_order_owner_approval_threshold_minor":"500000"}' where id=${org};`);
  const seeded = createOrder(predecessor, "browser estimate", 140000);
  const requestPath = `/app/maintenance/${seeded.requestId}`;
  const order = quote(seeded.workOrderId);
  const organizationId = read<string>(`select to_json(organization_id) from public.work_orders where id=${order};`);
  const recentRent = read<{ generatedCount: number }>(`set role service_role; select public.generate_recurring_charges(${quote(today)},
    array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(`browser-estimate-rent-${nonce}`)});`);
  expect(recentRent.generatedCount).toBe(1);
  const journal = () => read<{ transactions: { id: string }[]; lines: { debit_minor: number; credit_minor: number }[] }>(`
    select jsonb_build_object(
      'transactions',(select jsonb_agg(to_jsonb(t) order by t.id) from public.journal_transactions t where t.organization_id=${org}),
      'lines',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}));`);
  const before = journal();
  expect(before.transactions).toHaveLength(1);
  expect(before.lines).toHaveLength(2);
  expect(before.lines.reduce((total, line) => total + line.debit_minor - line.credit_minor, 0)).toBe(0);
  const sideEffects = () => read<Record<string, number>>(`begin read only;
    select jsonb_build_object(
      'invitations',(select count(*) from public.invitations where organization_id=${org}),
      'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${org}),
      'stripeConnections',(select count(*) from public.provider_connections),
      'paymentWebhooks',(select count(*) from private.provider_webhook_events),
      'billingWebhooks',(select count(*) from private.platform_billing_events),
      'mailEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));
    commit;`);
  const membershipIds = `${quote(previousStaff.membershipId)},${quote(nextStaff.membershipId)}`;
  const accessEvidence = () => read<{ members: Record<string, unknown>; audits: unknown[] }>(`begin read only;
    select jsonb_build_object('members',(select jsonb_object_agg(m.id,jsonb_build_object('status',m.status,
      'role',m.role_code,'version',m.version,'propertyIds',(select jsonb_agg(s.property_id order by s.property_id)
        from public.membership_property_scopes s where s.organization_id=m.organization_id and s.membership_id=m.id)))
      from public.organization_memberships m where m.organization_id=${org} and m.id in (${membershipIds})),
      'audits',coalesce((select jsonb_agg(jsonb_build_object('membershipId',a.resource_id,'action',a.action_code,
        'actorId',a.actor_user_id,'reason',a.reason,'before',a.before_data,'after',a.after_data,'outboxCount',(
          select count(*) from private.outbox_events o where o.organization_id=a.organization_id and o.event_type=a.action_code
            and o.aggregate_id=a.resource_id and o.correlation_id=a.correlation_id)) order by a.action_code)
        from audit.audit_events a where a.organization_id=${org} and a.resource_id in (${membershipIds})
          and a.action_code in ('membership.scopes_changed','membership.revoked')),'[]'::jsonb));
    commit;`);

  type Approval = { id: string; owner: string; round: number; amount: number; version: number; status: string; requestedAt: string; decidedAt: string | null; reason: string | null };
  const approvals = () => read<Approval[]>(`select jsonb_agg(jsonb_build_object('id',a.id,'owner',a.owner_entity_id,
    'round',a.approval_round,'amount',a.amount_minor,'version',a.version,'status',a.status,'requestedAt',a.requested_at,'decidedAt',a.decided_at,'reason',d.reason)
    order by a.approval_round,a.owner_entity_id) from public.owner_approval_requests a
    left join public.owner_approval_decisions d on d.approval_request_id=a.id where a.work_order_id=${order};`);
  const exactApproval = (owner: string, round: number) => {
    const row = approvals().find((approval) => approval.owner === owner && approval.round === round);
    if (!row) throw new Error(`The exact local request for approval round ${round} is missing.`);
    return row;
  };
  const initialA = exactApproval(owners[0].ownerEntityId, 1);
  const initialB = exactApproval(owners[1].ownerEntityId, 1);
  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 414, height: 896 } }),
    browser.newContext({ baseURL, viewport: { width: 768, height: 920 } }),
    browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } }),
    browser.newContext({ baseURL, viewport: { width: 414, height: 896 } }),
    browser.newContext({ baseURL, viewport: { width: 414, height: 896 } }),
  ]);
  const [operatorPage, ownerAPage, ownerBPage, successorPage, teamPage] = await Promise.all(contexts.map((context) => context.newPage()));
  const waitForWrite = (page: Page, path: string, method = "POST") => page.waitForResponse((response) =>
    response.request().method() === method && new URL(response.url()).pathname === path);

  try {
    await test.step("the first owner rejects their original estimate", async () => {
      await signIn(ownerAPage, ownerA.email, password, `/owner/approvals/${initialA.id}`);
      await expect(ownerAPage.getByText("$1,400.00", { exact: true }).first()).toBeVisible();
      await ownerAPage.getByLabel("Comment").fill("Choose the permitted replacement valve");
      const receipt = waitForWrite(ownerAPage, `/api/v1/owner-approvals/${initialA.id}/decision`);
      await ownerAPage.getByRole("button", { name: "Reject", exact: true }).click();
      const result = await receipt;
      expect(result.status(), await result.text()).toBe(200);
      expect(await result.json()).toMatchObject({ decision: "rejected" });
      expect(exactApproval(owners[0].ownerEntityId, 1)).toMatchObject({ status: "rejected", reason: "Choose the permitted replacement valve" });
      expect(exactApproval(owners[1].ownerEntityId, 1)).toMatchObject({ id: initialB.id, status: "canceled" });
    });

    const rejected = exactApproval(owners[0].ownerEntityId, 1);
    await test.step("a scoped operator sends the revised quote to the active owners", async () => {
      await signIn(operatorPage, predecessor.email, password, requestPath);
      const estimate = operatorPage.getByLabel("New estimate");
      await expect(estimate).toHaveValue("1400.00");
      await estimate.fill("1250.00");
      await operatorPage.getByLabel("Reason for revision").fill("Confirmed vendor price for the replacement valve");
      const receipt = waitForWrite(operatorPage, `/api/v1/work-orders/${seeded.workOrderId}/estimate-approval`);
      await operatorPage.getByRole("button", { name: "Request estimate approval" }).click();
      const result = await receipt;
      expect(result.status(), await result.text()).toBe(200);
      expect(await result.json()).toMatchObject({ workOrderId: seeded.workOrderId, approvalStatus: "pending", approvalRound: 2, amountMinor: 125000 });
      await expect(operatorPage.getByText(/Owner approval pending/i).first()).toBeVisible();
      await expect(operatorPage.getByRole("button", { name: /post cost to ledger/i })).toHaveCount(0);
      await expect.poll(() => operatorPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
      await operatorPage.screenshot({ path: testInfo.outputPath("414px-estimate-in-review.png"), fullPage: true });
      expect(journal()).toEqual(before);
    });

    const revisedA = exactApproval(owners[0].ownerEntityId, 2);
    const revisedB = exactApproval(owners[1].ownerEntityId, 2);
    const exactPending = `/app/owner-approvals/${revisedB.id}`;
    const exactRejected = `/app/owner-approvals/${initialA.id}`;
    await test.step("the first owner approves their revised request independently", async () => {
      expect(revisedA.id).not.toBe(initialA.id);
      expect(revisedB.id).not.toBe(initialB.id);
      expect(revisedA.amount).toBe(125000);
      expect(revisedB.amount).toBe(125000);
      const locale = "es-MX";
      const approvalsPath = "/owner/approvals";
      const inboxHref = `${approvalsPath}?lang=${locale}`;
      const historyHref = `${approvalsPath}?view=history&lang=${locale}`;
      const revisionHref = `${approvalsPath}/${revisedA.id}?lang=${locale}`;
      const originalHref = `${approvalsPath}/${initialA.id}?view=history&lang=${locale}`;
      const main = ownerAPage.getByRole("main");
      const approve = main.getByRole("button", { name: "Aprobar", exact: true });

      await ownerAPage.goto(`${approvalsPath}/${revisedB.id}?lang=${locale}`);
      await expect(approve).toHaveCount(0);
      await ownerAPage.goto(inboxHref);
      await expect(main.getByRole("heading", { name: "Aprobaciones", exact: true })).toBeVisible();
      const approvalsList = main.getByRole("list", { name: "Aprobaciones del propietario" });
      await expect(approvalsList.locator(`a[href="${approvalsPath}/${revisedB.id}?lang=${locale}"]`)).toHaveCount(0);
      await approvalsList.locator(`a[href="${revisionHref}"]`).click();
      await expect(main.getByRole("heading", { name: "Decisión sobre la orden de trabajo" })).toBeVisible();
      await expect(main.getByRole("button", { name: "Rechazar", exact: true })).toBeDisabled();
      const comment = "Acepto el presupuesto revisado.";
      const commentBox = main.getByLabel("Comentario", { exact: true });
      await commentBox.fill(comment);
      const decisionPath = `/api/v1/owner-approvals/${revisedA.id}/decision`;
      const decisionRoute = `**${decisionPath}`;
      const attempts: { actor: string | undefined; key: string | undefined; body: unknown; status: number;
        echoedKey: string | undefined; receipt: unknown }[] = [];
      const approvalId = quote(revisedA.id);
      const decisionEffects = () => read<{ decisionCount: number; receiptCount: number; auditCount: number; outboxCount: number }>(`
        begin read only;
        select jsonb_build_object(
          'decisionCount',(select count(*) from public.owner_approval_decisions d
            where d.organization_id=${org} and d.approval_request_id=${approvalId}),
          'receiptCount',(select count(*) from private.idempotency_records r
            where r.organization_id=${org} and r.route='RespondToOwnerApproval' and r.resource_id=${approvalId} and r.state='completed'),
          'auditCount',(select count(*) from audit.audit_events a
            where a.organization_id=${org} and a.resource_id=${approvalId} and a.action_code='owner_approval.responded'),
          'outboxCount',(select count(*) from private.outbox_events o
            where o.organization_id=${org} and o.aggregate_id=${approvalId} and o.event_type='owner_approval.responded'));
        commit;`);
      expect(decisionEffects()).toEqual({ decisionCount: 0, receiptCount: 0, auditCount: 0, outboxCount: 0 });
      await ownerAPage.route(decisionRoute, async (route) => {
        const request = route.request();
        const response = await route.fetch();
        attempts.push({
          actor: request.headers()[ownerApprovalExpectedActorHeader], key: request.headers()["idempotency-key"],
          body: request.postDataJSON(), status: response.status(),
          echoedKey: response.headers()[ownerApprovalOperationReceiptHeader], receipt: await response.json(),
        });
        if (attempts.length === 1) await route.fulfill({ status: 502, json: { error: "Synthetic response lost after commit." } });
        else await route.fulfill({ response });
      });

      try {
        await approve.click();
        await expect(main.getByRole("alert").filter({ hasText: "No pudimos confirmar la decisión." })).toBeVisible();
        await expect(commentBox).toHaveValue(comment);
        await expect(commentBox).toHaveAttribute("readonly", "");
        await expect(approve).toHaveCount(0);
        await expect(main.getByRole("button", { name: "Rechazar", exact: true })).toHaveCount(0);
        await expect(main.getByRole("link", { name: "Consultar la solicitud de aprobación" })).toHaveAttribute("href", revisionHref);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({
          actor: ownerA.id, key: expect.stringMatching(/^[0-9a-f-]{36}$/),
          body: { decision: "approved", reason: comment, expectedVersion: revisedA.version },
          status: 200, receipt: { approvalRequestId: revisedA.id, approvalRequestVersion: revisedA.version + 1,
            decision: "approved", workOrderId: seeded.workOrderId, workOrderApprovalStatus: "pending", workOrderStatus: "assigned" },
        });
        expect(attempts[0].echoedKey).toBe(attempts[0].key);
        const committedEffects = decisionEffects();
        expect(committedEffects).toEqual({ decisionCount: 1, receiptCount: 1, auditCount: 1, outboxCount: 1 });
        const committed = exactApproval(owners[0].ownerEntityId, 2);

        const replay = waitForWrite(ownerAPage, decisionPath);
        await main.getByRole("button", { name: "Reintentar la misma decisión", exact: true }).click();
        const response = await replay;
        expect(response.status(), await response.text()).toBe(200);
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        await expect(main.getByRole("heading", { name: "Decisión registrada", exact: true })).toBeVisible();
        expect(exactApproval(owners[0].ownerEntityId, 2)).toEqual(committed);
        expect(decisionEffects()).toEqual(committedEffects);
        expect(journal()).toEqual(before);
        const replayedReceipt = await response.json() as { approvalRequestVersion: number };
        await testInfo.attach("owner-approval-exact-decision-recovery", { contentType: "application/json", body: JSON.stringify({
          approvalRequestId: revisedA.id, workOrderId: seeded.workOrderId, expectedVersion: revisedA.version,
          originalVersion: committed.version, replayedVersion: replayedReceipt.approvalRequestVersion, decision: committed.status,
          ...committedEffects, sameActor: true, sameBody: true, sameKey: true,
        }) });
      } finally {
        await ownerAPage.unroute(decisionRoute);
      }
      const recorded = exactApproval(owners[0].ownerEntityId, 2);
      expect(recorded).toMatchObject({ id: revisedA.id, version: revisedA.version + 1, status: "approved", reason: comment });

      const existingApprovals = approvals();
      const existingEffects = sideEffects();
      await main.getByRole("link", { name: "Aprobaciones", exact: true }).click();
      const staleCursorHref = `${approvalsPath}?view=pending&lang=${locale}&after=pending.${revisedA.id}`;
      const firstPendingHref = `${approvalsPath}?view=pending&lang=${locale}`;
      await ownerAPage.goto(staleCursorHref);
      const cursorRecovery = main.getByRole("alert").filter({ hasText: "Esta página de aprobaciones no está disponible" });
      const restart = cursorRecovery.getByRole("link", { name: "Volver a la primera página", exact: true });
      await expect(restart).toHaveAttribute("href", firstPendingHref);
      await expect(approvalsList).toHaveCount(0);
      await expect(main.getByText("No hay aprobaciones pendientes", { exact: true })).toHaveCount(0);
      await restart.click();
      await expect(main.getByText("No hay aprobaciones pendientes", { exact: true })).toBeVisible();
      const historyLink = main.getByRole("link", { name: "Historial", exact: true });
      await expect(historyLink).toHaveAttribute("href", historyHref);
      await historyLink.click();
      await approvalsList.locator(`a[href="${originalHref}"]`).click();
      await expect(main.getByRole("heading", { name: "Historial de la solicitud" })).toBeVisible();
      await expect(main.getByText(rejected.reason!, { exact: true })).toBeVisible();
      await expect(approve).toHaveCount(0);
      const backToHistory = main.getByRole("link", { name: "Aprobaciones", exact: true });
      await expect(backToHistory).toHaveAttribute("href", historyHref);
      await backToHistory.click();
      await expect(main.getByRole("link", { name: "Historial", exact: true })).toHaveAttribute("aria-current", "page");
      expect(approvals()).toEqual(existingApprovals);
      expect(sideEffects()).toEqual(existingEffects);
      expect(journal()).toEqual(before);
      await testInfo.attach("owner-approval-cursor-recovery", { contentType: "application/json", body: JSON.stringify({
        locale, approvalRequestId: revisedA.id, staleCursorHref, firstPendingHref,
        earlierApprovalId: initialA.id, exactHistoryRead: true, readSideEffects: false,
      }) });
      await testInfo.attach("owner-approval-locale-continuity", { contentType: "application/json", body: JSON.stringify({
        locale, organizationId, workOrderId: seeded.workOrderId, originalApprovalId: initialA.id, revisedApprovalId: revisedA.id,
        foreignApprovalId: revisedB.id, originalHref, revisionHref, historyHref, expectedVersion: revisedA.version,
        recordedVersion: recorded.version, decision: recorded.status, foreignDecisionUnavailable: true,
        earlierReasonRetained: true, noHistoryReadWrites: true,
      }) });
    });

    await test.step("the workspace owner verifies MFA and hands off exact property access in Team settings", async () => {
      await signIn(successorPage, successor.email, password, "/app/owner-approvals");
      await expect(successorPage.locator(`a[href="${exactPending}"]`)).toHaveCount(0);
      expect((await successorPage.goto(exactPending))?.status()).toBe(404);
      await operatorPage.goto(exactPending);
      await expect(operatorPage.getByText("Round 2 · Latest", { exact: true })).toBeVisible();
      const beforeHandoff = approvals();
      const effectsBefore = sideEffects();
      const accessBefore = accessEvidence();
      expect(accessBefore).toMatchObject({ members: {
        [nextStaff.membershipId]: { status: "active", role: "maintenance_coordinator", version: nextStaff.version, propertyIds: [separateProperty] },
        [previousStaff.membershipId]: { status: "active", role: "property_manager", version: previousStaff.version, propertyIds: [primaryProperty] },
      }, audits: [] });

      const allowedOrigins = new Set([baseURL, new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin]);
      await teamPage.route("**/*", (route) => allowedOrigins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      await signIn(teamPage, admin.email, password, "/settings/team");
      await expect(teamPage.getByRole("heading", { name: "Team and property access" })).toBeVisible();
      const memberCard = (membershipId: string) => teamPage.locator('[data-slot="card"]')
        .filter({ has: teamPage.locator(`#role-${membershipId}`) });
      const successorCard = memberCard(nextStaff.membershipId);
      const formerCard = memberCard(previousStaff.membershipId);
      const addPrimary = successorCard.getByRole("checkbox", { name: "Handoff fixture primary", exact: true });
      const removeSeparate = successorCard.getByRole("checkbox", { name: "Handoff fixture separate", exact: true });
      const scopeButton = successorCard.getByRole("button", { name: "Save property access", exact: true });
      const revokeButton = formerCard.getByRole("button", { name: "Revoke access", exact: true });
      const scopePath = `/api/v1/staff/${nextStaff.membershipId}/property-scopes`;
      const revokePath = `/api/v1/staff/${previousStaff.membershipId}/revoke`;
      const scopeReason = "Cover the open estimate review";
      const revokeReason = "Fixture property authority ended";

      async function saveScope() {
        await expect(addPrimary).not.toBeChecked();
        await expect(removeSeparate).toBeChecked();
        await addPrimary.check();
        await removeSeparate.uncheck();
        await successorCard.getByLabel("Audit reason").fill(scopeReason);
        const pending = waitForWrite(teamPage, scopePath, "PUT");
        await scopeButton.click();
        return pending;
      }
      async function revokeAccess() {
        await formerCard.getByLabel("Audit reason").fill(revokeReason);
        const pending = waitForWrite(teamPage, revokePath);
        await revokeButton.click();
        return pending;
      }

      for (const change of [saveScope, revokeAccess]) {
        const response = await change();
        expect(response.status()).toBe(403);
        expect(await response.json()).toMatchObject({ code: "MFA_REQUIRED" });
      }
      expect(accessEvidence()).toEqual(accessBefore);
      await successorCard.getByRole("link", { name: "Verify now", exact: true }).click();
      await enrollLocalAuthenticator(teamPage);
      await expect(teamPage).toHaveURL("/settings/team");
      await expect(successorCard.getByRole("link", { name: "Verify now", exact: true })).toHaveCount(0);

      const scoped = await saveScope();
      expect(scoped.status(), await scoped.text()).toBe(200);
      expect(await scoped.json()).toMatchObject({ membershipId: nextStaff.membershipId, organizationId,
        propertyIds: [primaryProperty], version: nextStaff.version + 1 });
      await expect(successorCard.getByText(`${successor.email} · v${nextStaff.version + 1}`, { exact: true })).toBeVisible();
      const revoked = await revokeAccess();
      expect(revoked.status(), await revoked.text()).toBe(200);
      expect(await revoked.json()).toMatchObject({ membershipId: previousStaff.membershipId, organizationId,
        status: "revoked", version: previousStaff.version + 1 });
      await expect(formerCard.getByText("revoked", { exact: true })).toBeVisible();
      await expect(revokeButton).toBeDisabled();

      const accessAfter = accessEvidence();
      const effectsAfter = sideEffects();
      expect(accessAfter).toMatchObject({ members: {
        [nextStaff.membershipId]: { status: "active", role: "maintenance_coordinator", version: nextStaff.version + 1, propertyIds: [primaryProperty] },
        [previousStaff.membershipId]: { status: "revoked", role: "property_manager", version: previousStaff.version + 1, propertyIds: [primaryProperty] },
      }, audits: [
        { membershipId: previousStaff.membershipId, action: "membership.revoked", actorId: admin.id, reason: revokeReason,
          before: { status: "active", version: previousStaff.version }, after: { status: "revoked", version: previousStaff.version + 1 }, outboxCount: 1 },
        { membershipId: nextStaff.membershipId, action: "membership.scopes_changed", actorId: admin.id, reason: scopeReason,
          before: { propertyIds: [separateProperty] }, after: { propertyIds: [primaryProperty], version: nextStaff.version + 1 }, outboxCount: 1 },
      ] });
      expect(effectsAfter).toEqual(effectsBefore);
      expect(read(`select to_json(role_code) from public.organization_memberships where id=${quote(nextStaff.membershipId)};`))
        .toBe("maintenance_coordinator");
      await operatorPage.reload();
      await expect(operatorPage.getByText("Round 2 · Latest", { exact: true })).toHaveCount(0);
      await successorPage.goto("/app/owner-approvals");
      await successorPage.locator(`a[href="${exactPending}"]`).click();
      await expect(successorPage.getByText("Round 2 · Latest", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("$1,250.00", { exact: true })).toBeVisible();
      await expect(successorPage.getByRole("button", { name: /approve|reject/i })).toHaveCount(0);
      await successorPage.getByRole("link", { name: "Open maintenance request" }).click();
      await expect(successorPage.getByRole("heading", { name: "Latest review · Round 2" })).toBeVisible();
      await expect(successorPage.getByText("1 awaiting decision · 1 approved", { exact: true })).toBeVisible();
      await successorPage.locator(`a[href="${exactRejected}"]`).click();
      await expect(successorPage.getByText("Round 1 · Earlier round", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("Choose the permitted replacement valve", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("$1,400.00", { exact: true })).toBeVisible();
      expect(approvals()).toEqual(beforeHandoff);
      expect(journal()).toEqual(before);
      await testInfo.attach("team-access-handoff-native-readback", { contentType: "application/json",
        body: JSON.stringify({ organizationId, workOrderId: seeded.workOrderId, exactPendingApprovalId: revisedB.id,
          primaryProperty, separateProperty, ownerMfaVerified: true, lowAssuranceChangesDenied: true,
          previousAccessDenied: true, originalApprovalsAndJournalRetained: true, accessBefore, accessAfter,
          effectsBefore, effectsAfter }, null, 2) });
    });

    await test.step("the second owner approves and the successor sees a resolved pre-work review", async () => {
      await signIn(ownerBPage, ownerB.email, password, `/owner/approvals/${revisedB.id}`);
      await expect(ownerBPage.getByText("$1,250.00", { exact: true }).first()).toBeVisible();
      const responseB = waitForWrite(ownerBPage, `/api/v1/owner-approvals/${revisedB.id}/decision`);
      await ownerBPage.getByRole("button", { name: "Approve", exact: true }).click();
      expect(await (await responseB).json()).toMatchObject({ decision: "approved", workOrderApprovalStatus: "approved", workOrderStatus: "assigned" });
      await successorPage.getByRole("link", { name: "Open maintenance request" }).click();
      await expect(successorPage.getByText(/Owner approval approved/i).first()).toBeVisible();
      await expect(successorPage.getByText("2 approved", { exact: true })).toBeVisible();
      expect(exactApproval(owners[0].ownerEntityId, 1)).toEqual(rejected);
      expect(approvals().map(({ status }) => status).sort()).toEqual(["approved", "approved", "canceled", "rejected"]);
      expect(read(`select jsonb_build_object('status',status,'estimate',estimated_cost_minor,'actual',actual_cost_minor,
        'approval',owner_approval_status,'started',started_at) from public.work_orders where id=${order};`)).toEqual({
        status: "assigned", estimate: 125000, actual: null, approval: "approved", started: null,
      });
      expect(journal()).toEqual(before);
      expect(command(successor, `get_operator_maintenance_detail(${org},${quote(seeded.requestId)})`).items[0].workOrder.cost).toBeNull();
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
