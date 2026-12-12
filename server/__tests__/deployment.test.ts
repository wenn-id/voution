import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/deploy-cloudflare.yml', 'utf8');
const local = readFileSync('scripts/cloudflare-deploy.mjs', 'utf8');

it('limits privileged releases to reviewed main deployments (#216)', () => {
  const [verify, release] = workflow.split('  release:');
  expect(verify).not.toContain('secrets.');
  expect(verify).toContain('contents: read');
  expect(verify).toContain('npm run test:ui');
  expect(release).toContain("github.ref == 'refs/heads/main'");
  expect(release).toContain('environment: production');
  expect(release).toContain('required_reviewers');
  expect(release).toContain('group: deploy-production');
  expect(workflow).not.toMatch(/uses: .*@(?![a-f0-9]{40})/);
  expect(workflow).not.toMatch(/npm ci(?! --ignore-scripts)/);
});

it('uses tracked remote migrations only after verification (#222)', () => {
  expect(local).toContain('--confirm-remote');
  for (const script of [workflow, local]) {
    expect(script).not.toContain('d1 execute');
    expect(script).toMatch(/wrangler@\d+\.\d+\.\d+ d1 migrations apply beeloft-metric-db --remote/);
    expect(script.indexOf('npm test')).toBeGreaterThan(-1);
    expect(script.indexOf('npm run build')).toBeGreaterThan(script.indexOf('npm test'));
    expect(script.indexOf('d1 migrations apply')).toBeGreaterThan(script.indexOf('npm run build'));
  }
});
