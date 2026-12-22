// Tests of what the pipeline decides and says by itself, most of them in a scratch git repository.
// Run by `pnpm test:pipeline`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const TAG = "v2026.11.12-0e9cc22";

function scratchDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "mon22r-pipeline-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/**
 * A repository with one commit. Settings of the machine the test runs on, such as commit signing, do not apply.
 * `gh` is a stand-in that prints what it was asked for.
 */
function repository(t) {
  const directory = scratchDirectory(t);
  const standIns = scratchDirectory(t);
  writeFileSync(join(standIns, "gh"), '#!/bin/sh\necho "gh $*"\n', { mode: 0o755 });
  const env = {
    PATH: `${standIns}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (...args) => execFileSync("git", args, { cwd: directory, env, stdio: "pipe" });
  const write = (file, content = `${file}\n`) => {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), content);
    git("add", "--all");
  };
  const commit = (...files) => {
    for (const file of files) write(file, `${file} ${Math.random()}\n`);
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "--message", "change");
  };
  const run = (script) =>
    spawnSync("bash", [join(import.meta.dirname, script)], { cwd: directory, env, encoding: "utf8" });
  git("init", "--quiet");
  commit("apps/server/src/bot.ts", "README.md");
  return { directory, git, write, commit, run };
}

function decision(repo) {
  const { status, stdout } = repo.run("release-needed.sh");
  assert.equal(status, 0);
  return stdout.trim();
}

test("the first release goes out, and so does one after a tag that is not a release", (t) => {
  const repo = repository(t);
  assert.equal(decision(repo), "release=true");
  repo.git("tag", "v1.0.0");
  repo.commit("README.md");
  assert.equal(decision(repo), "release=true");
});

test("changes that stay out of the image and off the server are not released", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  assert.equal(decision(repo), "release=false");
  repo.commit("README.md", "docs/учёт.md", ".github/workflows/ci.yml", "deploy/ci/scenario.mjs");
  repo.commit("apps/server/test/bot.test.ts", "apps/server/scripts/preview.mjs", "biome.json", ".nvmrc");
  assert.equal(decision(repo), "release=false");
});

test("everything else is released, known or not", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  for (const file of [
    "apps/server/src/bot.ts",
    "apps/server/src/test/fixture.ts",
    "apps/miniapp/index.html",
    "packages/db/package.json",
    "package.json",
    "pnpm-lock.yaml",
    "Dockerfile",
    ".dockerignore",
    "deploy/compose.yml",
    "deploy/server/deploy.sh",
    "something/new.txt",
  ]) {
    repo.commit(file);
    repo.commit("README.md");
    assert.equal(decision(repo), "release=true", file);
    repo.git("reset", "--quiet", "--hard", TAG);
  }
});

test("a file moved from the application into the docs is released", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  mkdirSync(join(repo.directory, "docs"));
  renameSync(join(repo.directory, "apps/server/src/bot.ts"), join(repo.directory, "docs/bot.ts"));
  repo.commit();
  assert.equal(decision(repo), "release=true");
});

test("a change that was reverted is released, since it may have gone live without a tag", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  repo.commit("apps/server/src/bot.ts");
  repo.git("revert", "--no-edit", "HEAD");
  assert.equal(decision(repo), "release=true");
});

test("a checkout without history is released", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  repo.commit("README.md");
  const shallow = join(repo.directory, "shallow");
  repo.git("clone", "--quiet", "--depth", "1", "--no-tags", `file://${repo.directory}`, shallow);
  const { stdout } = spawnSync("bash", [join(import.meta.dirname, "release-needed.sh")], {
    cwd: shallow,
    encoding: "utf8",
  });
  assert.equal(stdout.trim(), "release=true");
});

function publication(repo) {
  const { status, stdout } = repo.run("publish-release.sh");
  assert.equal(status, 0);
  return stdout.trim();
}

test("the notes of a release start at the release before it", (t) => {
  const repo = repository(t);
  assert.match(publication(repo), /^gh release create v\d{4}\.\d\d\.\d\d-[0-9a-f]{7} --target [0-9a-f]{40} /);
  assert.doesNotMatch(publication(repo), /--notes-start-tag|--latest/);
  repo.git("tag", TAG);
  assert.equal(publication(repo), `This commit was already published as ${TAG}.`);
  repo.commit("apps/server/src/bot.ts");
  assert.match(publication(repo), new RegExp(` --notes-start-tag ${TAG}$`));
});

test("a release published after a newer one starts where it should and does not become the latest", (t) => {
  const repo = repository(t);
  repo.git("tag", TAG);
  repo.commit("apps/server/src/bot.ts");
  repo.commit("apps/server/src/bot.ts");
  repo.git("tag", "v2026.11.14-aaaaaaa");
  repo.git("checkout", "--quiet", "HEAD^");
  assert.match(publication(repo), new RegExp(` --notes-start-tag ${TAG} --latest=false$`));
});

test("a failed health check does not name the server in the public log", () => {
  const workflow = readFileSync(join(import.meta.dirname, "../../.github/workflows/monitor.yml"), "utf8");
  const [, script] = /healthy\n.*?run: \|\n((?: {10}.*\n)+)/s.exec(workflow);
  // Nothing listens on this port. curl reports that with the name of the host.
  const { status, stdout, stderr } = spawnSync("bash", ["-e", "-c", `sleep() { :; }\n${script}`], {
    env: { PATH: process.env.PATH, HEALTHCHECK_URL: "https://ledger.localhost:9/healthz" },
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stdout, /::error::The service did not report healthy/);
  assert.doesNotMatch(stdout + stderr, /ledger/);
});

test("made-up values pass the check of the public repository", (t) => {
  const repo = repository(t);
  repo.write("a.ts", 'const token = "1000000:made-up-token-that-opens-no-real-bot";\nconst host = "127.0.0.1";\n');
  repo.write("b.md", "ssh deploy@server.example.com, 203.0.113.7, owner@ledger.test, id: 42\n");
  repo.write("c.ts", "const OWNER = 42; new Set([42, 4343]); const DAY = 86_400_000; ({ amountMinor: 18_000_000 });\n");
  repo.write(".env.example", "ALLOWED_TELEGRAM_IDS=\n");
  const { status, stdout } = repo.run("check-public.sh");
  assert.equal(stdout, "Nothing private in the repository\n");
  assert.equal(status, 0);
});

test("the check of the public repository names the file and never prints what it found", (t) => {
  const repo = repository(t);
  // Put together here, so that this file passes the check itself.
  const id = `5${"123456789"}`;
  for (const [what, file, line] of [
    ["Telegram bot token", "a.ts", `token = "${"7123456789"}:${"AAH-x_".repeat(6)}"`],
    ["Private key", "a.txt", `-----BEGIN OPENSSH ${"PRIVATE KEY"}-----`],
    ["Access token", "a.yml", `token: ${"ghp"}_${"a1B2".repeat(9)}`],
    ["Network address", "docs/a.md", `ssh ${[10, 20, 30, 40].join(".")}`],
    ["Host name", "a.md", `https://ledger.${[10, 20, 30, 40].join("-")}.sslip.io`],
    ["Telegram ID", ".env.example", `ALLOWED_TELEGRAM_IDS=${id}`],
    ["Telegram ID", "a.yml", `ALLOWED_TELEGRAM_IDS: "42, ${id}"`],
    ["Telegram ID", "a.ts", `person({ id: ${id.replace(/(?=(...)+$)/g, "_")} })`],
    ["Telegram ID", "a.ts", `const OWNER = ${id};`],
    ["Telegram ID", "a.ts", `recordTransaction({ createdBy: ${id} })`],
    ["Telegram ID", "a.ts", `const allowed = new Set([OWNER, ${id}]);`],
    ["Mail address", "a.md", `write to someone${"@"}mail.com`],
    ["File that belongs outside", "statements/2026.csv", "a;b"],
    ["File that belongs outside", ".env", "PORT=3000"],
  ]) {
    repo.write(file, `first line\n${line}\n`);
    const { status, stdout } = repo.run("check-public.sh");
    assert.equal(status, 1, what);
    assert.ok(stdout.includes(what), `${what}: ${stdout}`);
    assert.ok(stdout.includes(file), `${what}: ${stdout}`);
    assert.ok(!stdout.includes(line), `${what} must not be printed`);
    repo.git("reset", "--quiet", "--hard");
  }
});
