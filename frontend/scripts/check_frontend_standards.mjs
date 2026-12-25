import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_MAX_FILE_LINES = 400;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "..");
const allowlistPath = path.resolve(
  frontendRoot,
  "..",
  "backend-fastapi",
  "scripts",
  "standards_allowlist.json",
);

function loadAllowlist(configPath) {
  try {
    return JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    console.error(`FAIL: Cannot read allowlist at ${configPath}:`, error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

function walkTsFiles(dir) {
  let results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist"].includes(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walkTsFiles(fullPath));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

const allowlist = loadAllowlist(allowlistPath);
const maxFileLines = Number(allowlist.max_frontend_file_lines ?? DEFAULT_MAX_FILE_LINES);
const legacyFiles = allowlist.legacy_frontend_files ?? {};
const legacyAny = allowlist.legacy_frontend_explicit_any ?? {};
const explicitAnyPattern = /:\s*any\b|\bas\s+any\b|<any>/g;

const violations = [];
for (const fullPath of walkTsFiles(path.join(frontendRoot, "src")).sort()) {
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
