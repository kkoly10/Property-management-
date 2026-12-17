import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isCliEntrypoint(moduleUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    // Node may resolve the module URL while retaining a symlink in argv.
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    throw error;
  }
}
