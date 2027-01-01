import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const supabase = join(process.cwd(), "supabase");
const config = readFileSync(join(supabase, "config.jsonc"), "utf8");

describe.each(["confirmation", "magic-link"])("the %s email", (name) => {
  const html = readFileSync(join(supabase, "templates", `${name}.html`), "utf8");

  it("carries the code and a link to our own page", () => {
    expect(html).toContain("{{ .Token }}");
    expect(html).toContain("{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;redirect_to={{ .RedirectTo }}");
  });

  it("has no link that signs in when a mail scanner opens it", () => {
    expect(html).not.toContain(".ConfirmationURL");
  });

  it("is the one the local stack sends, and states its real expiry", () => {
    expect(config).toContain(`"content_path": "./supabase/templates/${name}.html"`);
    const seconds = Number(config.match(/"otp_expiry":\s*(\d+)/)?.[1]);
    expect(html).toContain(`for ${seconds / 60} minutes`);
  });
});
