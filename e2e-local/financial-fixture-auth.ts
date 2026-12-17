import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";

export function syntheticPdf(title: string) {
  let file = `%PDF-1.4\n% Synthetic ${title}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(file);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n `;
  });
  const xref = Buffer.byteLength(file);
  return Buffer.from(`${file}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const value = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(value)) throw new Error("Invalid synthetic enrollment secret format.");
  const key = Buffer.alloc(Math.floor(value.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let position = 0;
  for (const char of value) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[position++] = pending >>> bits;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  return String((hmac.readUInt32BE(hmac[hmac.length - 1] & 0xf) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

export async function enrollLocalAuthenticator(page: Page, locale: "en-US" | "es-MX" = "en-US") {
  const copy = locale === "es-MX" ? {
    setup: "Configurar autenticador", scan: "Escanea este código QR", manual: "¿No puedes escanear el código?",
    code: "Código de seis dígitos", verify: "Verificar y continuar", verified: "Identidad verificada", next: "Continuar",
  } : {
    setup: "Set up authenticator", scan: "Scan this QR code", manual: "Can't scan?",
    code: "Six-digit code", verify: "Verify and continue", verified: "Identity verified", next: "Continue",
  };
  await page.getByRole("button", { name: copy.setup }).click();
  await expect(page.getByRole("heading", { name: copy.scan })).toBeVisible();
  const factor = await page.getByText(copy.manual, { exact: true }).locator("..").locator("p").last().textContent();
  if (!factor) throw new Error("The synthetic enrollment secret was not rendered.");
  await page.getByLabel(copy.code).fill(authenticatorCode(factor));
  await page.getByRole("button", { name: copy.verify }).click();
  await expect(page.getByRole("heading", { name: copy.verified })).toBeVisible();
  await page.getByRole("button", { name: copy.next, exact: true }).click();
}
