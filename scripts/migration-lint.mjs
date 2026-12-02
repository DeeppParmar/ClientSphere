import fs from 'node:fs';
import { execSync } from 'node:child_process';

const baseRef = process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'HEAD~1';
const labels = (process.env.PR_LABELS || '').split(',').map((s) => s.trim());

let diffOutput = '';
try {
  diffOutput = execSync(`git diff --name-status ${baseRef}...HEAD`, { encoding: 'utf8' });
} catch {
  console.log('No git base diff available; scanning migration files directly.');
}

const lines = diffOutput.split(/\r?\n/).filter(Boolean);
for (const line of lines) {
  const [status, file] = line.split(/\s+/);
  if (!file || !file.startsWith('db/migrations/')) continue;
  if (status === 'M' || status === 'D' || status.startsWith('R')) {
    console.error(`ERROR: Merged migration modified or deleted (${status} ${file}). Add a new forward migration instead.`);
    process.exit(1);
  }
}

const files = fs.readdirSync('db/migrations').filter((f) => f.endsWith('.sql'));
const destructivePattern = /\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE\s+TABLE)\b/i;
for (const f of files) {
  const content = fs.readFileSync(`db/migrations/${f}`, 'utf8');
  if (destructivePattern.test(content) && !labels.includes('reviewed-migration')) {
    console.error(`ERROR: Destructive SQL detected in db/migrations/${f} without 'reviewed-migration' label.`);
    process.exit(1);
  }
}

console.log('migration-lint: PASS');
