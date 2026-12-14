# Contributing to Voution

We welcome bug reports, documentation fixes, tests and pull requests. Voution uses the [MIT License](./LICENSE). By submitting a contribution, you agree to make it available under that license. Please only submit work you have the right to share.

## Before you start

- For a bug, [open an issue](https://github.com/wenn-id/voution/issues/new/choose) with steps to reproduce, expected and observed behavior, and the affected runtime or provider. Replace customer data with examples.
- For a larger feature, consider opening a discussion in an issue first so we can agree on scope.
- For vulnerabilities, follow the [private reporting instructions](./SECURITY.md#reporting-a-vulnerability). Keep sensitive details out of public issues and pull requests.

## Your first pull request

1. Fork the repository, clone your fork and create a branch from `main`.
2. Follow the [local setup guide](./README.md#local-development--verification). Use test workspaces and synthetic data.
3. Keep the change focused. For a bug fix, include a regression test that fails before the fix and passes afterwards.
4. Run the relevant checks below. In the PR, explain the change, link any issue, and list the checks you ran or skipped. Include redacted screenshots for UI changes.

```sh
npm test
npm run test:ui
npm run build
```

For faster iteration on MCP behavior, run a single suite with `npm test -- server/__tests__/hardening-and-mcp.test.ts`.

## Engineering Standards

- **Strict data honesty:** Never turn `null` or unavailable provider metrics into `0`. Separate organic and paid metrics.
- **Zero hardcoded secrets:** Never commit API keys, OAuth client secrets, webhook secrets, or `bm_live_*` tokens.
- **CSS & dark mode hygiene:** Use semantic `--bm-*` CSS variables; do not add `:global([data-theme='dark'])` overrides inside Vue views.
- **Boundary validation:** Validate auth, RBAC, tenant isolation, file magic bytes, and external URLs at every endpoint.
- **Backwards-compatible SQLite / D1 writes:** Keep existing bindings (`DB`, `AI`, `ASSETS`, optional `MEDIA_BUCKET`), `SQLITE_DB_PATH` parity, and workspace JSON shapes non-breaking for existing tenants.
- **Small, focused PRs:** One feature or fix per PR with matching Vitest coverage under `server/__tests__/` or `tests/ui/`.
