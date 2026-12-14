import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { verifyRestrictedEvidenceBytes } from "./validate-restricted-evidence-restore-postgres.mjs";

test("checks the exact restored restricted object, bytes and scope", (testContext) => {
  const storage = realpathSync(mkdtempSync(join(tmpdir(), "crecy-restricted-restore-test-")));
  testContext.after(() => rmSync(storage, { recursive: true, force: true }));
  const [organizationId, applicationId, fileId] = Array.from({ length: 3 }, randomUUID);
  const objectKey = [organizationId, applicationId, fileId].join("/");
  const bytes = Buffer.from("Synthetic restricted evidence restore bytes.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const evidence = { organizationId, applicationId, fileId, objectKey, sizeBytes: bytes.length, sha256 };
  const file = join(storage, "private-rental-evidence", objectKey);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);

  assert.deepEqual(verifyRestrictedEvidenceBytes(storage, evidence),
    { bucket: "private-rental-evidence", sizeBytes: bytes.length, sha256 });
  assert.throws(() => verifyRestrictedEvidenceBytes(storage, { ...evidence, objectKey: "../unrelated" }));
  assert.throws(() => verifyRestrictedEvidenceBytes(storage, { ...evidence, applicationId: randomUUID() }));
  assert.throws(() => verifyRestrictedEvidenceBytes(storage, { ...evidence, sizeBytes: bytes.length + 1 }));
  assert.throws(() => verifyRestrictedEvidenceBytes(storage, { ...evidence, sha256: "0".repeat(64) }));

  const other = join(storage, "different-evidence");
  writeFileSync(other, bytes);
  rmSync(file);
  symlinkSync(other, file);
  assert.throws(() => verifyRestrictedEvidenceBytes(storage, evidence), /regular file/);
});
