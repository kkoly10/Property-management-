import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ownerApprovalCopy } from "@/app/owner/approvals/approval-copy";
import { ownerDocumentCopy } from "@/app/owner/documents/document-copy";
import { ownerStatementCopy } from "@/app/owner/statements/statement-copy";

const source = (path: string) => readFileSync(resolve(__dirname, path), "utf8");

const statement = source("../../app/owner/statements/[statementId]/page.tsx");
const approval = source("../../app/owner/approvals/[approvalId]/page.tsx");
const approvalForm = source("../../app/owner/approvals/[approvalId]/owner-approval-form.tsx");
const documents = source("../../app/owner/documents/page.tsx");
const messages = source("../../app/owner/messages/page.tsx");
const conversation = source("../../app/owner/messages/[conversationId]/page.tsx");
const preferences = source("../../app/owner/preferences/page.tsx");
const conversationList = source("../../components/messaging/conversation-list.tsx");
const conversationThread = source("../../components/messaging/conversation-thread.tsx");
const preferenceForm = source("../../components/notifications/notification-preferences-form.tsx");
const shell = source("../../components/owner/owner-shell.tsx");

describe("Crecy Owner secondary workspaces", () => {
  it("keeps every secondary route inside the canonical Owner shell", () => {
    for (const route of [statement, approval, documents, messages, conversation, preferences]) {
      expect(route).toContain("<OwnerShell");
      expect(route).not.toContain('bg-[#f6f8fb]');
      expect(route).not.toContain('<header className="border-b bg-white"');
      expect(route).not.toContain("@/components/ui/card");
    }
    expect(shell).toContain('surface="owner"');
    expect(shell).toContain("chromeTitle");
  });

  it("renders statement detail as an immutable financial record, not a KPI card wall", () => {
    const sections = {
      financialSummary: "Statement financial summary", accountSummary: "Account summary ledger",
      remittances: "Recorded remittances", integrity: "Record integrity",
    };
    expect(ownerStatementCopy["en-US"]).toMatchObject(sections);
    for (const key of Object.keys(sections)) expect(statement).toContain(`{copy.${key}}`);
    expect(statement).toContain("item.sha256Hex");
    expect(statement).toContain("getOwnerStatementDetail(statementId)");
    expect(statement).toContain("/api/v1/owner-statements/${statementId}/export");
    expect(statement).not.toContain("sm:grid-cols-2 lg:grid-cols-5");
  });

  it("renders approvals as a decision dossier while retaining concurrency controls", () => {
    const sections = {
      detailTitle: "Work-order decision dossier", scope: "Requested scope",
      chronology: "Request chronology", recordDecision: "Record your decision",
    };
    expect(ownerApprovalCopy["en-US"]).toMatchObject(sections);
    for (const key of Object.keys(sections)) expect(approval).toContain(`copy.${key}`);
    expect(approval).not.toContain("uppercase tracking-wide");
    expect(approvalForm).toContain("expectedVersion: version");
    expect(approvalForm).toContain('"idempotency-key": idempotencyKey.current');
    expect(approvalForm).toContain("/api/v1/owner-approvals/${approvalRequestId}/decision");
  });

  it("uses continuous Owner registers for documents and messages", () => {
    expect(ownerDocumentCopy["en-US"].register).toBe("Owner document register");
    expect(documents).toContain("aria-label={copy.register}");
    expect(documents).toContain('getRecipientDocumentDeliveries("owner_entity",');
    expect(documents).toContain("/api/v1/document-deliveries/${item.deliveryId}/download");
    expect(documents).toContain("<DocumentAcknowledgeForm");
    expect(messages).toContain('presentation="owner"');
    expect(conversationList).toContain('aria-label="Owner correspondence register"');
  });

  it("turns the owner thread into correspondence without changing its send contract", () => {
    expect(conversation).toContain('presentation="owner"');
    expect(conversationThread).toContain('aria-label="Owner correspondence"');
    expect(conversationThread).toContain("Correspondence record");
    expect(conversationThread).toMatch(/`\/api\/v1\/conversations\/\$\{[^}]+\}\/messages`/);
    expect(conversationThread).toContain('"Idempotency-Key":');
  });

  it("uses an Owner report layout for the shared user-bound preferences contract", () => {
    expect(preferences).toContain('presentation="owner"');
    expect(preferences).toContain("getNotificationPreferencesWorkspace()");
    expect(preferenceForm).toContain('presentation?: "default" | "owner"');
    expect(preferenceForm).toContain("divide-y overflow-hidden border-y bg-card");
    expect(preferenceForm).toContain('fetch("/api/v1/notification-preferences"');
    expect(preferenceForm).toContain("expectedVersion: profile.version");
  });
});
