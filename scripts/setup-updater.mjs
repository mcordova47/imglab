// One-time setup for automatic updates. Run it once, from the repo folder:
//
//   node scripts/setup-updater.mjs
//
// It
//   1. makes the update signing key pair in ~/.tauri/imglab-updater.key (outside the repo),
//   2. writes the public key into src-tauri/tauri.conf.json (commit that change),
//   3. stores the private key (and its password, if you give one) as GitHub Actions
//      secrets with `gh secret set`, so the release workflow can sign updates.
//
// It never overwrites an existing key: losing or replacing the key means apps already
// installed can't accept updates any more.
//
// Options (for testing the script itself):
//   --dry-run        don't call gh, and don't touch the config unless --config is given;
//                    print what would happen instead
//   --key-dir <dir>  where to write the key (default ~/.tauri)
//   --config <file>  which tauri.conf.json to update (default src-tauri/tauri.conf.json)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const dryRun = args.includes("--dry-run");
const keyDir = resolve(option("--key-dir", join(homedir(), ".tauri")));
const configPath = resolve(option("--config", join(repoRoot, "src-tauri", "tauri.conf.json")));
const keyPath = join(keyDir, "imglab-updater.key");
const pubPath = `${keyPath}.pub`;

const fail = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};

// ── Check everything before making anything ───────────────────────────────

if (existsSync(keyPath) || existsSync(pubPath)) {
  fail(
    `A key already exists at ${keyPath}.\n  Not overwriting it: apps already installed only accept updates signed with that key.\n` +
      `  If you really mean to start over, move it away first (and keep a backup).`,
  );
}

const configText = readFileSync(configPath, "utf8");
const pubkeyPattern = /("updater"\s*:\s*\{[^}]*?"pubkey"\s*:\s*)"([^"]*)"/;
const match = configText.match(pubkeyPattern);
if (!match) fail(`Couldn't find plugins.updater.pubkey in ${configPath}.`);
if (match[2].trim()) fail(`${configPath} already has an updater public key. The setup has run before.`);

const gh = (ghArgs, input) => {
  const r = spawnSync("gh", ghArgs, { input, encoding: "utf8", cwd: repoRoot });
  if (r.error) fail(`Couldn't run gh: ${r.error.message}. Install it with: brew install gh`);
  return r;
};
if (!dryRun) {
  if (gh(["auth", "status"]).status !== 0) fail("gh isn't signed in. Run: gh auth login");
  const repo = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  if (repo.status !== 0) fail(`gh can't find the GitHub repo here:\n${repo.stderr}`);
  console.log(`Secrets will go to ${repo.stdout.trim()}.`);
}

// ── Password (optional) ───────────────────────────────────────────────────

async function askPassword() {
  if (!process.stdin.isTTY) return "";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const ask = (q) =>
    new Promise((res) => {
      rl._writeToOutput = (s) => rl.output.write(s.startsWith(q) ? s : "");
      rl.question(q, (a) => res(a));
    });
  const first = await ask("Password for the key (press Return for none): ");
  process.stdout.write("\n");
  let second = first;
  if (first) {
    second = await ask("Same password again: ");
    process.stdout.write("\n");
  }
  rl.close();
  if (first !== second) fail("The passwords didn't match. Nothing was changed.");
  return first;
}
const password = await askPassword();

// ── 1. The key pair ───────────────────────────────────────────────────────

mkdirSync(keyDir, { recursive: true });
execFileSync("npx", ["tauri", "signer", "generate", "--ci", "-w", keyPath, "-p", password], {
  cwd: repoRoot,
  stdio: ["ignore", "ignore", "inherit"],
});
if (!existsSync(keyPath) || !existsSync(pubPath)) fail(`tauri signer didn't write ${keyPath}.`);
chmodSync(keyPath, 0o600);
const privateKey = readFileSync(keyPath, "utf8").trim();
const publicKey = readFileSync(pubPath, "utf8").trim();
console.log(`✓ Made the key pair: ${keyPath} (private) and ${pubPath} (public)`);

// ── 2. The public key, into the app's config ──────────────────────────────

if (dryRun && !args.includes("--config")) {
  console.log(`  (dry run) would write the public key into ${configPath}`);
} else {
  writeFileSync(configPath, configText.replace(pubkeyPattern, `$1"${publicKey}"`));
  console.log(`✓ Wrote the public key into ${configPath}`);
}

// ── 3. The private key, into GitHub secrets ───────────────────────────────

const secrets = [["TAURI_SIGNING_PRIVATE_KEY", privateKey]];
if (password) secrets.push(["TAURI_SIGNING_PRIVATE_KEY_PASSWORD", password]);
for (const [name, value] of secrets) {
  if (dryRun) {
    console.log(`  (dry run) would run: gh secret set ${name}   (${value.length} characters on stdin)`);
    continue;
  }
  const r = gh(["secret", "set", name], value);
  if (r.status !== 0) {
    fail(
      `Couldn't set the ${name} secret:\n${r.stderr}\n` +
        `  The key and the config are done. To retry this step: gh secret set ${name} < ${keyPath}` +
        (name.endsWith("PASSWORD") ? "  (paste the password instead)" : ""),
    );
  }
  console.log(`✓ Set the GitHub secret ${name}`);
}

console.log(`
Done. Next:
  • Commit src-tauri/tauri.conf.json (the public key isn't secret).
  • BACK UP ${keyPath}${password ? " and its password" : ""}, for example in your password manager.
    If it's lost, apps already installed can never be updated again: friends
    would have to download the app by hand.
  • Never commit the key or share it.
`);
