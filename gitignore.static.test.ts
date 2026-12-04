import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = dirname(fileURLToPath(import.meta.url));

function git(...args: string[]) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

describe("gitignore static checks", () => {
  // Validates: Requirements 10.1, 10.2
  it.each([".env", ".pmh/x", "apps/agent/.pmh/x", "apps/web/.pmh/x", "a/b/c/.pmh/x"])(
    "ignores %s",
    (p) => {
      expect(git("check-ignore", "-q", p).status).toBe(0);
    },
  );

  // Validates: Requirements 10.1
  it("does not ignore .env.example", () => {
    expect(git("check-ignore", "-q", ".env.example").status).toBe(1);
  });

  // Validates: Requirements 10.4
  it("tracks no .pmh files and no .env other than .env.example", () => {
    const res = git("ls-files");
    expect(res.status).toBe(0);
    const files = res.stdout.split("\n").filter(Boolean);
    expect(files.filter((f) => /(^|\/)\.pmh\//.test(f))).toEqual([]);
    const envs = files.filter((f) => /(^|\/)\.env(\..*)?$/.test(f) && !/(^|\/)\.env\.example$/.test(f));
    expect(envs).toEqual([]);
  });
});
