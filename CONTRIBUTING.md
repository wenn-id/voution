# Contributing to Voution

Voution is proprietary software licensed under **All Rights Reserved** (see [LICENSE](./LICENSE)).

## External Contributions & Licensing Policy

This repository is source-available for transparency and security auditing, not open-source licensed for general redistribution. **Unsolicited external pull requests are not accepted** unless you have prior written maintainer approval and execute a Contributor License Agreement (CLA) assigning rights to the copyright holder. Non-security bug reports are welcome via GitHub Issues. Security vulnerabilities must be reported privately via the channels in [SECURITY.md](./SECURITY.md) (never open a public GitHub issue for security reports).

## Maintainer Development Workflow

1. Install dependencies (Node.js 22 recommended):
   ```bash
   npm ci
   ```
2. Start local Fastify API + Vite dev server:
   ```bash
   npm run dev
   ```
3. Run verification checks before opening any pull request:
   ```bash
   npm run build
   npm test
   npm run test:ui
   ```

## Engineering Standards

- **Strict data honesty:** Never turn `null` or unavailable provider metrics into `0`. Separate organic and paid metrics.
- **Zero hardcoded secrets:** Never commit API keys, OAuth client secrets, webhook secrets, or `bm_live_*` tokens.
- **CSS & dark mode hygiene:** Use semantic `--bm-*` CSS variables; do not add `:global([data-theme='dark'])` overrides inside Vue views.
- **Boundary validation:** Validate auth, RBAC, tenant isolation, file magic bytes, and external URLs at every endpoint.
- **Backwards-compatible SQLite / D1 writes:** Keep existing bindings (`DB`, `AI`, `ASSETS`, optional `MEDIA_BUCKET`), `SQLITE_DB_PATH` parity, and workspace JSON shapes non-breaking for existing tenants.
- **Small, focused PRs:** One feature or fix per PR with matching Vitest coverage under `server/__tests__/` or `tests/ui/`.
