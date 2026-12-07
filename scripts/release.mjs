#!/usr/bin/env node
// Cut a release: bump the version, commit, tag, and push both, after checking
// everything that could go wrong first. Usage:
//
//   npm run release -- 0.2.0          # or: patch, minor, major
//   npm run release -- 0.2.0 --dry-run   # check and show the plan, change nothing
//   npm run release -- 0.2.0 --yes       # don't ask before pushing
//
// The tag push starts .github/workflows/release.yml, which builds a draft release
// on GitHub. Review it, fill in "What's new", and publish.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const yes = args.includes("--yes");
const target = args.find((a) => !a.startsWith("--"));

const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const run = (cmd, a) => execFileSync(cmd, a, { stdio: "inherit" });
const fail = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};

// ── Which version ────────────────────────────────────────────────────────────
const current = JSON.parse(readFileSync("package.json", "utf8")).version;
const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split(".").map(Number) : null);
const cur = parse(current);
if (!cur) fail(`package.json has a version I don't understand: ${current}`);
if (!target) fail("Which version? For example: npm run release -- 0.2.0   (or patch, minor, major)");
const next =
  target === "patch"
    ? `${cur[0]}.${cur[1]}.${cur[2] + 1}`
    : target === "minor"
      ? `${cur[0]}.${cur[1] + 1}.0`
      : target === "major"
        ? `${cur[0] + 1}.0.0`
        : target.replace(/^v/, "");
const nv = parse(next);
if (!nv) fail(`"${target}" isn't a version like 0.2.0 (or patch, minor, major).`);
const newer = nv[0] - cur[0] || nv[1] - cur[1] || nv[2] - cur[2];
if (newer <= 0) fail(`${next} isn't newer than the current version, ${current}.`);
const tag = `v${next}`;

// ── Checks, before changing anything ─────────────────────────────────────────
const branch = git("branch", "--show-current");
if (branch !== "main") fail(`Releases are cut from main, but you're on "${branch}". Run: git switch main`);
if (git("status", "--porcelain")) {
  fail("You have uncommitted changes. Commit or discard them first (git status shows them).");
}
console.log("Checking GitHub…");
git("fetch", "--quiet", "--tags", "origin");
const local = git("rev-parse", "HEAD");
const remote = git("rev-parse", "origin/main");
if (local !== remote) {
  const behind = git("rev-list", "--count", `HEAD..origin/main`);
  const ahead = git("rev-list", "--count", `origin/main..HEAD`);
  fail(
    `Your main isn't the same as GitHub's (${ahead} ahead, ${behind} behind). ` +
      (Number(behind) ? "Run: git pull" : "Push or open a PR for those commits first."),
  );
}
// GitHub first: the fetch above copies its tags here, so a tag that only exists
// there would otherwise be reported (wrongly) as a local one.
if (git("ls-remote", "--tags", "origin", `refs/tags/${tag}`)) {
  fail(
    `The tag ${tag} already exists on GitHub. To remove it (only if it was never published as a release):\n` +
      `    git push origin :refs/tags/${tag} && git tag -d ${tag}`,
  );
}
if (git("tag", "--list", tag)) fail(`The tag ${tag} already exists here. To remove it: git tag -d ${tag}`);

// ── The plan ─────────────────────────────────────────────────────────────────
const repo = git("remote", "get-url", "origin")
  .replace(/^git@github\.com:/, "https://github.com/")
  .replace(/\.git$/, "");
console.log(`
Release ${tag}
  version:  ${current} → ${next}  (package.json, package-lock.json)
  commit:   "Release ${tag}" on main
  push:     main and the tag ${tag} to GitHub, together
  then:     GitHub builds a draft release (${repo}/actions)
`);
if (dryRun) {
  console.log("Dry run: everything checks out. Nothing was changed.\n");
  process.exit(0);
}
if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("Push this to GitHub? [y/N] ")).trim().toLowerCase();
  rl.close();
  if (answer !== "y" && answer !== "yes") {
    console.log("Cancelled. Nothing was changed.\n");
    process.exit(0);
  }
}

// ── Do it ────────────────────────────────────────────────────────────────────
run("npm", ["version", next, "--no-git-tag-version"]);
run("git", ["add", "package.json", "package-lock.json"]);
run("git", ["commit", "--quiet", "-m", `Release ${tag}`]);
run("git", ["tag", tag]);
try {
  // Atomic: GitHub gets both the commit and the tag, or neither.
  run("git", ["push", "--atomic", "origin", "main", tag]);
} catch {
  // Put this machine back the way it was, so the release can simply be run again.
  run("git", ["tag", "-d", tag]);
  run("git", ["reset", "--keep", "HEAD~1"]);
  fail("Pushing to GitHub failed, so nothing was released. Your copy is back as it was; try again.");
}

console.log(`
✓ Pushed ${tag}. GitHub is building the draft release now (about 6 minutes):
    ${repo}/actions/workflows/release.yml
  Then open ${repo}/releases, fill in "What's new", check the files, and publish.
`);
