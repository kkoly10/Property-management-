import { describe, expect, it } from "vitest";
import { evidencePacketSchema, evidenceTypes, offeredEvidenceTypes } from "./rental-evidence";

describe("offered evidence types", () => {
  it("no longer offers a credit report for new requirements or uploads", () => {
    expect(offeredEvidenceTypes(evidenceTypes)).toEqual(["identity", "income_evidence"]);
  });

  it("keeps a credit report available where an existing requirement already names it", () => {
    expect(offeredEvidenceTypes(evidenceTypes, ["credit_evidence"])).toEqual(["identity", "income_evidence", "credit_evidence"]);
  });

  it("still accepts packets that already contain credit evidence", () => {
    const digest = "a".repeat(64);
    const packet = evidencePacketSchema.safeParse({
      status: "draft", version: 1, bound: true,
      requirements: { requirementsVersion: "10000000-0000-4000-8000-000000000001", criteriaText: "", requiredDocumentTypes: ["credit_evidence"], acceptedAlternatives: null },
      currentRequirementsVersion: null, noticeVersion: "1", noticeText: "", noticeSha256: digest, consented: null,
      allowedDocumentTypes: ["credit_evidence"], allowScore: true, score: null, scoreSource: null, scoreObservedOn: null,
      alternativeDocumentTypes: [], requestedDocumentTypes: [],
      files: [{ id: "10000000-0000-4000-8000-000000000002", documentType: "credit_evidence", status: "clean", sizeBytes: 10 }],
    });
    expect(packet.success).toBe(true);
  });
});
