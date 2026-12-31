import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ensureWorktree, git, takeFile } from "../lib/git.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ek-git-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("takeFile brings a file of another commit into a worktree, byte for byte", () => {
  execFileSync("bash", ["-c", "git init -q -b main && git config user.email t@t && git config user.name t && git commit -q --allow-empty -m base"], { cwd: root });
  const base = git(["rev-parse", "HEAD"], root);
  const bytes = Buffer.from([0, 255, 13, 10, 128]);
  fs.mkdirSync(path.join(root, "new", "dir"), { recursive: true });
  for (const name of ["[id].bin", "i.bin"]) fs.writeFileSync(path.join(root, "new", "dir", name), bytes);
  execFileSync("bash", ["-c", "git add -A && git commit -q -m head"], { cwd: root });
  const head = git(["rev-parse", "HEAD"], root);
  const dir = ensureWorktree(base, root, "base");

  assert.equal(takeFile(head, "new/dir/[id].bin", dir), true);
  assert.deepEqual(fs.readFileSync(path.join(dir, "new", "dir", "[id].bin")), bytes);
  assert.ok(!fs.existsSync(path.join(dir, "new", "dir", "i.bin")), "a name is not a pattern");
  assert.equal(takeFile(head, "missing.txt", dir), false);
});
