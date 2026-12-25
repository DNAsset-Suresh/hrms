import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");
const allowlistPath = path.resolve(frontendRoot, "..", "backend-fastapi", "scripts", "standards_allowlist.json");
const allowlist = JSON.parse(fs.readFileSync(allowlistPath, "utf8"));

const maxFileLines = Number(allowlist.max_frontend_file_lines ?? 400);
const legacyFiles = allowlist.legacy_frontend_files ?? {};
const legacyAny = allowlist.legacy_frontend_explicit_any ?? {};
const explicitAnyPattern = /:\s*any\b|\bas\s+any\b|<any>/g;

function walk(dir) {
  let results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist"].includes(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walk(fullPath));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

const violations = [];
for (const fullPath of walk(path.join(frontendRoot, "src")).sort()) {
  const rel = path.relative(frontendRoot, fullPath).replace(/\\/g, "/");
  const content = fs.readFileSync(fullPath, "utf8");
  const normalized = content.replace(/\r?\n$/, "");
  const lineCount = normalized ? normalized.split(/\r?\n/).length : 0;
  const maxLines = legacyFiles[rel] ?? maxFileLines;
  if (lineCount > maxLines) {
    violations.push(`${rel}: ${lineCount} lines exceeds cap (${maxLines}).`);
  }

  const anyCount = (content.match(explicitAnyPattern) ?? []).length;
  const maxAny = legacyAny[rel] ?? 0;
  if (anyCount > maxAny) {
    violations.push(`${rel}: ${anyCount} explicit 'any' uses exceed baseline (${maxAny}).`);
  }
}

if (violations.length > 0) {
  for (const v of violations) console.error(`FAIL: ${v}`);
  process.exit(1);
}
console.log("Frontend coding standards guardrail check passed (0 new violations).");
