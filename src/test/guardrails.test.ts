import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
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
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)\/\/.*$/, "$1"))
    .join("\n");
}

/** The same for files that comment with `#` (Python, YAML, shell, TOML) and with `--` (SQL). */
function stripHash(source: string): string {
  return source.split(/\r?\n/).map((line) => line.replace(/(^|\s)#.*$/, "$1")).join("\n");
}

function stripSql(source: string): string {
  return source.split(/\r?\n/).map((line) => line.replace(/--.*$/, "")).join("\n");
}

function offenders(files: string[], pattern: RegExp): string[] {
  return files.filter((file) => pattern.test(stripComments(readFileSync(file, "utf8")))).map(rel);
}

describe("project guardrails", () => {
  // A Windows checkout with `core.autocrlf` ends lines with `\r\n` (issue #52).
  it.each(["\n", "\r\n"])("strips comments from files with %j line endings", (eol) => {
    const text = (...lines: string[]) => lines.join(eol);
    expect(stripComments(text("a(); // secret", "b();"))).not.toContain("secret");
    expect(stripHash(text("a = 1  # secret", "b = 2"))).not.toContain("secret");
    expect(stripSql(text("select 1; -- secret", "select 2;"))).not.toContain("secret");
  });

  it("never mentions the Supabase service-role key in app code", () => {
    expect(offenders(appCode, /service[_-]?role/i)).toEqual([]);
  });

  it("reads process.env only in src/lib/env.ts", () => {
    const others = appCode.filter((file) => rel(file) !== "src/lib/env.ts");
    expect(offenders(others, /process\.env/)).toEqual([]);
  });

  it("writes to stderr or stdout only through src/lib/log.ts, which drops links and tokens", () => {
    const others = appCode.filter((file) => rel(file) !== "src/lib/log.ts");
    expect(offenders(others, /process\.(stderr|stdout)/)).toEqual([]);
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
  // Spec 004 T10: only the bridge talks to the agent service (ADR 0007).
  it("knows nothing of the agent service: no address, no secret, no call", () => {
    expect(offenders(appCode, /AGENT_SERVICE_|v1\/extract-invoice/)).toEqual([]);
    expect(offenders(appCode, /["']authorization["']\s*:\s*`?Bearer/i)).toEqual([]);
    expect(readFileSync(join(process.cwd(), ".env.example"), "utf8")).not.toMatch(/AGENT_SERVICE_/);
  });

  it("reads the server-only settings only for the limits store and to check them", () => {
    const others = appCode.filter((file) => !["src/lib/env.ts", "src/features/limits/store.ts", "src/app/healthz/route.ts"].includes(rel(file)));
    expect(offenders(others, /getServerEnv|REDIS_URL|CLIENT_ADDRESS_HEADER/)).toEqual([]);
  });

  it("keeps the interface quiet: no heavy headings, pulsing, bouncing or catch-all transitions (spec 010 rule 11)", () => {
    // The sheet that the landing page folds is a picture of a printed invoice.
    const screens = appCode.filter((file) => rel(file).startsWith("src/app/") && rel(file) !== "src/app/landing/fold-invoice.tsx");
    expect(offenders(screens, /font-(bold|extrabold|black)|animate-(pulse|ping|bounce)|transition-all|type: "spring"/)).toEqual([]);
  });

  it("lets no organization take the name of a page", () => {
    const pages = readdirSync(join(SRC, "app")).filter((name) => {
      const folder = join(SRC, "app", name);
      return !name.startsWith("[") && statSync(folder).isDirectory() && walk(folder).some((file) => /[\\/](page|route)\.tsx?$/.test(file));
    });
    const migrations = join(process.cwd(), "supabase", "migrations");
    const definitions = readdirSync(migrations).sort().map((name) => readFileSync(join(migrations, name), "utf8")).filter((sql) => sql.includes("function public.reserved_org_slugs()\nreturns") || sql.includes("function public.reserved_org_slugs()\r\nreturns"));
    expect(pages).toContain("healthz");
    expect(pages.filter((page) => !definitions.at(-1)!.includes(`'${page}'`))).toEqual([]);
  });

  it("keeps browser code away from the repo and the server environment", () => {
    const clientFiles = appCode.filter((file) => /^\s*["']use client["']/m.test(readFileSync(file, "utf8")));
    expect(clientFiles.length).toBeGreaterThan(0); // the rule must have something to check
    for (const file of clientFiles) {
      const imports = stripComments(readFileSync(file, "utf8")).split("\n").filter((line) => /^\s*import\b|\bfrom\s+["']/.test(line));
      for (const line of imports) {
        // A "use server" module (actions) is safe to import from the browser: only its call crosses over. Types are too.
        expect(line, rel(file)).not.toMatch(/extractions\/repo|lib\/env/);
        if (/extractions\/service/.test(line)) expect(line, rel(file)).toMatch(/^\s*import\s+type\b/);
      }
    }
  });

  // Spec 008: Redis backs request limits only. One file talks to it; browser code never reaches it.
  it("talks to Redis only from features/limits/store.ts, and never from browser code", () => {
    const others = appCode.filter((file) => rel(file) !== "src/features/limits/store.ts");
    expect(offenders(others, /from\s+["'](redis|@redis\/[^"']+)["']/)).toEqual([]);
    const clientFiles = appCode.filter((file) => /^\s*["']use client["']/m.test(readFileSync(file, "utf8")));
    expect(offenders(clientFiles, /features\/limits\/(store|service)/)).toEqual([]);
  });

  it("has no model provider SDK or key in the web app (they live only in the agent's environment)", () => {
    expect(offenders(appCode, /@anthropic-ai|openai|@google\/generative-ai|PROVIDER_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY/i)).toEqual([]);
    const manifest = readFileSync(join(process.cwd(), "package.json"), "utf8");
    expect(manifest).not.toMatch(/@anthropic-ai|"openai"|generative-ai/);
  });

  // Spec 003 T7: the review checklist, as checks that fail instead of waiting for a reviewer.
  describe("the provider key and the agent boundary (spec 003 T7)", () => {
    const ROOT = process.cwd();
    const SKIP = new Set(["node_modules", ".git", ".next", ".venv", "__pycache__", "test-results", "playwright-report", ".mypy_cache", ".ruff_cache", ".pytest_cache", "coverage", "dist", "build", "out", ".vercel", ".temp"]);
    function walkRepo(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        if (SKIP.has(name)) return [];
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walkRepo(path) : [path];
      });
    }
    // The files CI checks out: what git tracks. Local-only files (caches, `.env.local`, a stopped run's partial
    // recording) are not the repository and must not decide a check. Without git the walk above is the fallback.
    function trackedFiles(): string[] {
      try {
        const listed = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        return listed.split("\0").filter(Boolean).map((name) => join(ROOT, name)).filter((file) => existsSync(file));
      } catch {
        return walkRepo(ROOT);
      }
    }
    const isText = (file: string) => {
      const size = statSync(file).size;
      if (size > 2 * 1024 * 1024) return false;
      return !readFileSync(file).subarray(0, 8000).includes(0);
    };
    const tracked = trackedFiles().filter(isText);
    const insideAgent = (file: string) => rel(file).startsWith("services/agents/");
    const read = (file: string) => readFileSync(file, "utf8");
    const hashOffenders = (files: string[], pattern: RegExp) => files.filter((file) => pattern.test(stripHash(read(file)))).map(rel);
    const agentPython = tracked.filter((file) => insideAgent(file) && file.endsWith(".py") && !rel(file).includes("/tests/"));

    it("sees the files it is meant to scan", () => {
      expect(tracked.length).toBeGreaterThan(100);
      for (const name of ["CLAUDE.md", "docs/dev-setup.md", "services/agents/requirements.txt", ".github/workflows/ci.yml", "services/agents/agent_service/config.py"]) {
        expect(tracked.map(rel), name).toContain(name);
      }
    });

    it("keeps the provider key's name and the provider's address out of every code and config file outside the agent service", () => {
      // Documentation may explain them (ADR 0006, the plan, the README). The deployment hands the key to the agent by name
      // (spec 006 rule 11): these files, on purpose, and no others.
      const allowed = new Set(["src/test/guardrails.test.ts", "src/test/deployment.test.ts", "deploy/compose.yaml", "deploy/compose.local.yaml", "deploy/.env.example", "deploy/local.ts"]);
      const others = tracked.filter((file) => !insideAgent(file) && !file.endsWith(".md") && !allowed.has(rel(file)));
      expect(offenders(others, /PROVIDER_API_KEY|generativelanguage\.googleapis\.com|x-goog-api-key/i)).toEqual([]);
    });

    it("has nothing shaped like a Google API key in any tracked text file, documents included", () => {
      // The place a real key is most likely to be pasted is a command line in the docs.
      const shape = /(?<![A-Za-z0-9+/_-])(AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z_-]{30,})/; // the older and the newer kind
      const withKeys = tracked.filter((file) => !file.endsWith("package-lock.json") && shape.test(read(file)));
      expect(withKeys.map(rel)).toEqual([]);
    });

    it("keeps every settings file out of Git, except the empty examples", () => {
      const settings = trackedFiles().map(rel).filter((file) => /(^|\/)\.env|\.env$/.test(file));
      expect(settings.sort()).toEqual([".env.example", "deploy/.env.example"]);
    });

    it("reads the provider key only in the agent's config module", () => {
      expect(agentPython.length).toBeGreaterThan(5);
      expect(hashOffenders(agentPython, /PROVIDER_API_KEY/).sort()).toEqual(["services/agents/agent_service/config.py"]);
    });

    it("gives the agent no database client, no Supabase key and no storage access", () => {
      const agentFiles = tracked.filter((file) => insideAgent(file) && !rel(file).includes("/tests/") && !/README\.md$/.test(file));
      // Imports and environment names, not prose: the code's comments may say what the database constraints are.
      const dbUse = /^\s*(import|from)\s+(supabase|psycopg2?|asyncpg|sqlalchemy|postgrest|storage3|databases)\b|SUPABASE_[A-Z_]+|SERVICE_ROLE|DATABASE_URL/im;
      expect(offenders(agentFiles, dbUse)).toEqual([]);
      for (const name of ["requirements.in", "requirements.txt", "requirements-dev.in", "requirements-dev.txt", "pyproject.toml"]) {
        expect(read(join(ROOT, "services", "agents", name))).not.toMatch(/supabase|psycopg|asyncpg|sqlalchemy|storage3|postgrest/i);
      }
    });

    it("never logs or prints from the agent service or the evaluation tool (bodies, files and keys must not reach logs)", () => {
      // The evaluation command writes its table with sys.stdout.write on purpose; the service has no such output.
      const logging = /^\s*(import logging|from logging|import structlog|import loguru|from loguru)|\bprint\s*\(|traceback\.print|warnings\.warn|\blogger\b|\blogging\.|sys\.stderr/m;
      expect(hashOffenders(agentPython, logging)).toEqual([]);
      const service = agentPython.filter((file) => rel(file).startsWith("services/agents/agent_service/"));
      expect(hashOffenders(service, /sys\.stdout/)).toEqual([]);
    });

    it("has the provider adapter send no tools, keep the key out of the address and refuse redirects", () => {
      const adapter = stripHash(read(join(ROOT, "services", "agents", "agent_service", "providers", "gemini.py")));
      expect(adapter).not.toMatch(/"tools"|\btools\s*=|toolConfig|tool_config|function_declarations|functionDeclarations|googleSearch|google_search|codeExecution|code_execution|urlContext|url_context/);
      expect(adapter).toMatch(/x-goog-api-key/);
      expect(adapter).not.toMatch(/[?&]key=|params\s*=|"key"\s*:/);
      expect(adapter).toMatch(/follow_redirects=False/);
    });

    it("runs the evaluation floor in CI, so a regression in the answer checks fails the build", () => {
      const ci = stripHash(read(join(ROOT, ".github", "workflows", "ci.yml")));
      expect(ci).toMatch(/run:\s*python -m agent_eval\.run --check/);
    });

    it("does not call the spec implemented while the floor still comes from the fake provider", () => {
      const spec = read(join(ROOT, "docs", "specs", "003-invoice-extraction", "spec.md"));
      const floor = JSON.parse(read(join(ROOT, "services", "agents", "agent_eval", "floor.json"))) as { recording: string };
      const recorded = JSON.parse(read(join(ROOT, "services", "agents", "agent_eval", "recorded", `${floor.recording}.json`))) as { provider: string };
      expect(recorded.provider.length).toBeGreaterThan(0); // the file really names its provider
      if (/^\s*-?\s*Status:\s*(implemented|done|complete)/im.test(spec)) expect(recorded.provider).not.toBe("fake");
    });
  });
  // Spec 007: the cleanup job is the only code that holds the service-role key.
  describe("the cleanup job (spec 007)", () => {
    const ROOT = process.cwd();
    const listed = (() => {
      try {
        return execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
          .split("\0")
          .filter(Boolean)
          .filter((name) => existsSync(join(ROOT, name)));
      } catch {
        return [];
      }
    })();
    const source = (name: string) => readFileSync(join(ROOT, name), "utf8");
    const code = listed.filter((name) => /\.(ts|tsx|mts|mjs|js|py|yml|yaml|sh)$/.test(name));

    it("finds the repository's files (git is available)", () => {
      expect(code.length).toBeGreaterThan(50);
    });

    it("reads the service-role key only in the cleanup job, the demo seed, the bridge, their tests and the workflows that run them", () => {
      const allowed = new Set([
        "jobs/cleanup/env.ts",
        "jobs/cleanup/run.ts",
        "jobs/cleanup/core.test.ts",
        "jobs/cleanup/cleanup.int.test.ts",
        "jobs/demo/env.ts",
        "jobs/demo/env.test.ts",
        "services/bridge/src/config.ts",
        "services/bridge/test/config.test.ts",
        "services/bridge/test/local.ts",
        "services/bridge/test/flow.ts",
        "e2e/helpers/engine.ts",
        "src/test/guardrails.test.ts",
        // Spec 006 rule 11: the deployment hands it to the bridge, by name only.
        "src/test/deployment.test.ts",
        "deploy/compose.yaml",
        "deploy/local.ts",
        "deploy/check-images.sh",
        ".github/workflows/cleanup.yml",
        ".github/workflows/ci.yml",
      ]);
      const readers = code.filter((name) => /SERVICE_ROLE_KEY/.test(name.endsWith(".ts") ? stripComments(source(name)) : source(name)));
      expect(readers.filter((name) => !allowed.has(name))).toEqual([]);
    });

    it("reads the jobs' environment only in their env.ts", () => {
      const job = code.filter((name) => name.startsWith("jobs/") && name.endsWith(".ts") && !/\.(int\.)?test\.ts$/.test(name));
      expect(job.length).toBeGreaterThan(0);
      expect(job.filter((name) => !["jobs/cleanup/env.ts", "jobs/demo/env.ts"].includes(name) && /process\.env/.test(stripComments(source(name))))).toEqual([]);
    });

    it("never deletes from storage.objects in SQL (files go through the Storage API)", () => {
      const sql = listed.filter((name) => name.startsWith("supabase/migrations/") && name.endsWith(".sql"));
      expect(sql.filter((name) => /delete\s+from\s+storage\.objects/i.test(stripSql(source(name))))).toEqual([]);
    });

    it("gives the key only to the steps that need it, and installs without running install scripts", () => {
      const workflow = source(".github/workflows/cleanup.yml");
      expect(workflow.match(/secrets\.SUPABASE_SERVICE_ROLE_KEY/g)).toHaveLength(2);
      expect(workflow).toMatch(/run: npm ci --ignore-scripts/);
      expect(workflow).not.toMatch(/^ {4}env:/m); // no job-level env
    });

    it("removes debris on schedule only when CLEANUP_APPLY is true", () => {
      const workflow = source(".github/workflows/cleanup.yml");
      const applies = workflow.split("\n").filter((line) => line.includes("--apply") && !line.trim().startsWith("#"));
      expect(applies).toHaveLength(1);
      expect(workflow).toMatch(/if \[ "\$CLEANUP_APPLY" = "true" \]; then\s+node jobs\/cleanup\/run\.ts --apply/);
    });
  });

  // Spec 011: the backup holds every customer's data.
  describe("the backup (spec 011)", () => {
    const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
    const scripts = ["lib.sh", "backup.sh", "restore.sh"].map((name) => ({ name, text: stripHash(read("jobs", "backup", name)) }));

    it("never runs on real data in GitHub Actions, whose logs and artifacts are public", () => {
      const folder = join(process.cwd(), ".github", "workflows");
      for (const name of readdirSync(folder)) {
        const workflow = stripHash(readFileSync(join(folder, name), "utf8"));
        expect(workflow, name).not.toMatch(/secrets\.(BACKUP|PG|RCLONE|SUPABASE_S3)|pg_dump|supabase db dump/);
        for (const line of workflow.split(/\r?\n/).filter((text) => text.includes("jobs/backup"))) {
          expect(line.trim(), name).toMatch(/^run: (shellcheck -x -P SCRIPTDIR jobs\/backup\/|bash \.github\/say-why\.sh bash jobs\/backup\/test\/run\.sh$)|^docker build --tag backup:check jobs\/backup$|^for part in .* backup:jobs\/backup; do$/);
        }
      }
    });

    it("writes only through `say`, never traces, and shows what the tools say only for a database on this computer", () => {
      for (const { name, text } of scripts) {
        expect(text, name).not.toMatch(/\bset -[a-z]*x|\becho\b|xtrace/);
        expect(text.match(/\bprintf\b.*/g)?.filter((line) => !line.includes(">>")) ?? [], name).toEqual(name === "lib.sh" ? ["printf '%s: %s\\n' \"$program\" \"$*\"; }"] : []);
      }
      expect(scripts[0].text).toMatch(/BACKUP_SHOW_ERRORS:-\}" = 1 \] && \[\[ "\$\{PGHOST:-\}" =~ \^\(127/);
    });

    it("downloads its tools by version and checksum", () => {
      const image = read("jobs", "backup", "Dockerfile");
      expect(image.match(/^FROM \S+@sha256:[0-9a-f]{64}/gm)).toHaveLength(2);
      expect(image.match(/_sum=[0-9a-f]{64}/g)).toHaveLength(4);
      expect(image.match(/sha256sum --check/g)).toHaveLength(2);
    });
  });

  // Issue #27: the demo seed gets the local stack's key, for accounts only.
  describe("the demo seed (issue #27)", () => {
    const DEMO = join(process.cwd(), "jobs", "demo");
    const files = readdirSync(DEMO).filter((name) => name.endsWith(".ts") && !/\.test\.ts$/.test(name));
    const code = (name: string) => stripComments(readFileSync(join(DEMO, name), "utf8"));
    const using = (pattern: RegExp) => files.filter((name) => pattern.test(code(name))).sort();

    it("takes the key from env.ts and uses it only in people.ts, to create and sign in accounts", () => {
      expect(using(/serviceRoleKey/)).toEqual(["env.ts", "people.ts"]);
      expect(using(/createClient\(/)).toEqual(["people.ts"]);
      expect(code("people.ts").match(/serviceRoleKey/g)).toHaveLength(1);
      expect(code("people.ts")).toMatch(/const accounts = createClient\(stack\.url, stack\.serviceRoleKey, \{ auth \}\)\.auth\.admin;/);
      expect([...code("people.ts").matchAll(/\baccounts\.(\w+)/g)].map((match) => match[1])).toEqual(["createUser", "generateLink"]);
      expect(using(/\.rpc\(|\.from\(|\.storage\b/)).toEqual([]); // everything else goes through the features' services
    });

    it("checks that the address is local before it is used", () => {
      expect(code("people.ts").indexOf("requireLocal(stack.url")).toBeGreaterThan(0);
      expect(code("people.ts").indexOf("requireLocal(stack.url")).toBeLessThan(code("people.ts").indexOf("createClient(stack.url"));
      expect(code("env.ts")).toMatch(/new Set\(\["127\.0\.0\.1", "localhost"\]\)/);
    });

    it("prints only through command.ts, and writes only the web app's public settings to a file", () => {
      expect(using(/\bconsole\b|process\.(stdout|stderr)/)).toEqual(["command.ts"]);
      expect(using(/writeFile|appendFile|createWriteStream/)).toEqual(["write-env.ts"]);
    });

    it("is not imported by the web app", () => {
      expect(offenders(appCode, /jobs\/demo/)).toEqual([]);
    });
  });

  // Spec 004 T4: the bridge is the only long-running program with the service-role key (ADR 0007).
  describe("the bridge service (spec 004)", () => {
    const SRC = join(process.cwd(), "services", "bridge", "src");
    // Subfolders too: the workflow of task T5 goes into src/workflows/.
    const files = walk(SRC).map((file) => relative(SRC, file).split(sep).join("/")).filter((name) => name.endsWith(".ts"));
    const code = (name: string) => stripComments(readFileSync(join(SRC, name), "utf8"));
    const using = (pattern: RegExp) => files.filter((name) => pattern.test(code(name))).sort();

    it("reads its environment, and names its secrets, only in config.ts", () => {
      expect(files.length).toBeGreaterThan(5);
      expect(using(/process\.env/)).toEqual(["config.ts"]);
      expect(using(/SERVICE_ROLE|AGENT_SERVICE_/)).toEqual(["config.ts"]);
    });

    it("creates and holds the database client only in db.ts, and hands nobody the key", () => {
      expect(using(/supabase-js|createClient|\.rpc\(|\.storage\b/)).toEqual(["db.ts"]);
      expect(using(/serviceRoleKey/)).toEqual(["config.ts", "db.ts"]);
      expect(code("db.ts")).not.toMatch(/\.from\((?!BUCKET\))/); // no table, and no other bucket
      expect(code("db.ts")).not.toMatch(/\.(upload|remove|move|copy|update|list|createSignedUrl)\(/);
    });

    it("sends the database no SQL of its own: one call by an allowlisted name, and no database driver", () => {
      expect(code("db.ts").match(/\.rpc\(/g)).toHaveLength(1);
      expect(using(/\b(select|insert into|update|delete from)\s+[\w*(]+[^;\n]*\b(from|values|set|where)\b/i)).toEqual([]);
      const manifest = readFileSync(join(SRC, "..", "package.json"), "utf8");
      expect(manifest).not.toMatch(/"(pg|postgres|pg-promise|knex|kysely|drizzle-orm|prisma|@prisma\/client)"/);
    });

    it("refuses shorter deadlines in production, and names that setting nowhere else", () => {
      expect(code("config.ts")).toMatch(/env\.NODE_ENV !== "production" \|\| env\.WORKFLOW_TIME_SCALE === 1/);
      expect(using(/WORKFLOW_TIME_SCALE/)).toEqual(["config.ts"]);
    });

    it("calls the agent only in agent.ts", () => {
      expect(using(/authorization|extract-invoice/i)).toEqual(["agent.ts"]);
      expect(using(/\bfetch\b/)).toEqual(["agent.ts", "db.ts", "mail.ts", "ping.ts"]); // ping.ts sends nothing
    });

    it("knows the mail provider only in mail.ts, and gives an email nothing that was read from an invoice", () => {
      expect(using(/brevo\.com|api-key/)).toEqual(["mail.ts"]);
      const given = code("db.ts").split("wf_claim_reminders: z.array(")[1].split("}),")[0];
      expect([...given.matchAll(/^\s+(\w+): /gm)].map((match) => match[1])).toEqual(["email_id", "recipient", "organization_name", "organization_slug", "waiting", "overdue"]);
      expect(code("reminders.ts")).not.toMatch(/vendor|amount|total|file_?name|currency/i);
    });

    it("refuses redirects, caches nothing and bounds the call to the agent in time", () => {
      expect(code("agent.ts")).toMatch(/redirect:\s*"error"/);
      expect(code("agent.ts")).toMatch(/cache:\s*"no-store"/);
      expect(code("agent.ts")).toMatch(/AbortSignal\.timeout/);
    });

    it("logs nothing: only the start command writes, and it has fixed words and names of settings to print, never values", () => {
      expect(using(/\bconsole\b|process\.(stdout|stderr)/)).toEqual(["main.ts"]);
      expect(code("main.ts").match(/process\.stdout/g)).toHaveLength(1); // inside `say`
      expect(code("worker.ts").match(/\breport\([^)]*\)/g)).toEqual(['report("the workflow engine\'s client reported an error")']);
      const said = [...code("main.ts").matchAll(/\bsay\(([^)]*)\)/g)].map((match) => match[1]);
      expect(said.length).toBeGreaterThan(3);
      expect(said.flatMap((words) => [...words.matchAll(/\$\{([^}]*)/g)].map((match) => match[1]))).toEqual(['settings.problems.join(", "']);
      expect(said.filter((words) => !/^["`]/.test(words))).toEqual([]);
      expect(code("main.ts")).not.toMatch(/catch\s*\(/); // an error may hold an address, so it is not even looked at
    });

    it("keeps the workflow to order and waiting: its steps' and its own files, and the engine's sandbox", () => {
      const imports = files.filter((name) => name.startsWith("workflows/")).flatMap((name) => [...code(name).matchAll(/\b(?:import|export)\s+(?!type\b)[^;"]*?\bfrom\s*"([^"]+)"|\bimport\s*\(?\s*"([^"]+)"/g)].map((match) => match[1] ?? match[2]));
      expect(new Set(imports)).toEqual(new Set(["@temporalio/workflow", "./reading.ts"]));
    });

    it("tells the engine nothing but ids: no name, amount or address in what a workflow starts with or a signal carries", () => {
      const types = code("engine.ts").split("export interface Engine")[0].replace(/\/\*\*[^]*?\*\//g, "").replace(/\s+/g, " ").trim();
      expect(types).toBe(
        'export type WorkflowInput = { runId: string; orgId: string; invoiceId: string; timeScale?: number; }; ' +
          'export type Signal = | { name: "decision"; decisionId: string } | { name: "re_extract"; requestId: string };',
      );
      expect(code("temporal.ts")).toContain("args: [timeScale === 1 ? input : { ...input, timeScale }]");
    });

    it("opens no port", () => {
      expect(using(/node:(http|https|net)|createServer|\.listen\(/)).toEqual([]);
    });

    it("is not imported by the web app, which has no way to the workflow engine either", () => {
      expect(offenders(appCode, /services\/bridge|@temporalio|TEMPORAL_/)).toEqual([]);
      expect(readFileSync(join(process.cwd(), "package.json"), "utf8")).not.toMatch(/temporal/i);
    });

    it("names, for every acceptance criterion, tests that exist", () => {
      const root = process.cwd();
      const folder = join(root, "docs", "specs", "004-approval-workflow");
      const rows = [...readFileSync(join(folder, "tasks.md"), "utf8").matchAll(/^\| (\d+) \| [^|]+ \| (.+) \|\r?$/gm)];
      const criteria = readFileSync(join(folder, "spec.md"), "utf8").split("## Acceptance criteria")[1].split("\n## ")[0].match(/^\d+\. /gm);
      expect(rows.map((row) => row[1])).toEqual(criteria?.map((number) => number.slice(0, -2)));
      const missing: string[] = [];
      for (const [, number, tests] of rows) {
        const named = [...tests.matchAll(/`([^`]+)` ((?:"[^"]+"(?:, )?)+)/g)];
        if (named.length === 0) missing.push(`${number}: no test`);
        for (const [, file, names] of named) {
          const path = join(root, file);
          const text = existsSync(path) ? readFileSync(path, "utf8").replaceAll("''", "'") : "";
          for (const [, name] of names.matchAll(/"([^"]+)"/g)) if (!text.includes(name)) missing.push(`${number}: ${file} "${name}"`);
        }
      }
      expect(missing).toEqual([]);
    });
  });
});
