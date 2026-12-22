import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Spec 001 T8 and spec 002 T7. The rules in CLAUDE.md that a grep can enforce, so a slip fails `npm test`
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
  // Spec 002 T7: invoice files are private. Storage is reached only through the repo layer, only with the signed-in
  // user's client, and never through a public address.
  it("calls Supabase Storage only from features/*/repo.ts", () => {
    const outside = appCode.filter((file) => !/\/features\/[^/]+\/repo\.ts$/.test(rel(file)));
    // The common spellings: `x.storage`, `x["storage"]`, `{ storage } = x`, and a raw call to the Storage REST path.
    expect(offenders(outside, /\.storage\b|\[\s*["']storage["']\s*\]|\{[^}]*\bstorage\b[^}]*\}\s*=|storage\/v1/)).toEqual([]);
    const repos = appCode.filter((file) => /\/features\/[^/]+\/repo\.ts$/.test(rel(file)));
    expect(offenders(repos, /\.storage\b/).length).toBeGreaterThan(0); // the check can see real storage calls
  });

  it("never builds public storage URLs", () => {
    expect(offenders(appCode, /getPublicUrl|\/object\/public\//)).toEqual([]);
  });

  it("never creates or changes a bucket from app code (buckets belong to migrations)", () => {
    expect(offenders(appCode, /\.storage\s*\.\s*(createBucket|updateBucket|deleteBucket|emptyBucket)\b/)).toEqual([]);
  });

  it("never makes a storage bucket public in a migration or in the local config", () => {
    const migrations = join(process.cwd(), "supabase", "migrations");
    const statements = readdirSync(migrations)
      .filter((name) => name.endsWith(".sql"))
      .flatMap((name) =>
        readFileSync(join(migrations, name), "utf8")
          .replace(/--.*$/gm, "")
          .split(";")
          .map((text) => ({ name, text })),
      )
      .filter(({ text }) => /["']?storage["']?\s*\.\s*["']?buckets\b/i.test(text) && /\b(insert|update)\b/i.test(text));
    expect(statements.length).toBeGreaterThan(0); // the invoices bucket, so the check is looking at something

    for (const { name, text } of statements) {
      // Deliberately blunt: a statement that touches buckets may not contain the word `true` at all, so `public = true`,
      // `public = 'true'` and a multi-row insert cannot slip past a cleverer pattern. An insert must also write
      // `public` out explicitly, because relying on a default is one change away from a public bucket.
      expect(text, `${name}: a bucket statement must not contain "true" (buckets are private)`).not.toMatch(/\btrue\b/i);
      if (/\binsert\b/i.test(text)) expect(text, `${name}: a bucket insert must set public explicitly`).toMatch(/\bpublic\b/i);
    }

    const config = readFileSync(join(process.cwd(), "supabase", "config.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(config).not.toMatch(/"public"\s*:\s*true/);
  });

  it("keeps the signed download link out of caches and referrers", () => {
    const route = readFileSync(join(SRC, "app", "[orgSlug]", "invoices", "[invoiceId]", "download", "route.ts"), "utf8");
    expect(route).toMatch(/"Cache-Control":\s*"no-store"/);
    expect(route).toMatch(/"Referrer-Policy":\s*"no-referrer"/);
    // ...and that the response carrying the signed address is the one that uses them.
    expect(route).toMatch(/NextResponse\.redirect\(link\.url,\s*\{\s*headers:\s*NO_STORE/);
  });
});
