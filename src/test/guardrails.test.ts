import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Spec 001 T8. The rules in CLAUDE.md that a grep can enforce, so a slip fails `npm test`
// instead of waiting for a reviewer to notice.

const SRC = join(process.cwd(), "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const isTest = (file: string) => /\.(test|int\.test)\.tsx?$/.test(file) || file.includes(`${sep}test${sep}`);
const code = walk(SRC).filter((file) => /\.tsx?$/.test(file));
const appCode = code.filter((file) => !isTest(file));
const rel = (file: string) => relative(process.cwd(), file).split(sep).join("/");

/** Source without comments, so a rule can be explained in a comment without tripping the check. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

function offenders(files: string[], pattern: RegExp): string[] {
  return files.filter((file) => pattern.test(stripComments(readFileSync(file, "utf8")))).map(rel);
}

describe("project guardrails", () => {
  it("never mentions the Supabase service-role key in app code", () => {
    expect(offenders(appCode, /service[_-]?role/i)).toEqual([]);
  });

  it("reads process.env only in src/lib/env.ts", () => {
    const others = appCode.filter((file) => rel(file) !== "src/lib/env.ts");
    expect(offenders(others, /process\.env/)).toEqual([]);
  });

  it("never logs from app code (tokens and links must not reach logs)", () => {
    expect(offenders(appCode, /\bconsole\.(log|info|warn|error|debug|trace)\b/)).toEqual([]);
  });

  it("keeps services free of next/* imports", () => {
    const services = appCode.filter((file) => /\/features\/[^/]+\/service\.ts$/.test(rel(file)));
    expect(services.length).toBeGreaterThan(0);
    expect(offenders(services, /from\s+["']next(\/|["'])/)).toEqual([]);
  });

  it("keeps services and schemas away from the database client", () => {
    const pure = appCode.filter((file) => /\/features\/[^/]+\/(service|schema|permissions)\.ts$/.test(rel(file)));
    expect(offenders(pure, /@supabase\/|@\/lib\/supabase/)).toEqual([]);
  });

  it("keeps pages and components thin: only features/*, never the database client directly", () => {
    // A route.ts handler may build the client and hand it to a repo, exactly as server actions do.
    const pages = appCode.filter((file) => rel(file).startsWith("src/app/") && !rel(file).endsWith("/route.ts"));
    expect(pages.length).toBeGreaterThan(0);
    expect(offenders(pages, /@supabase\/|@\/lib\/supabase/)).toEqual([]);
  });
});
