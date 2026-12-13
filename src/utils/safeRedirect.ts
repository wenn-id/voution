const OAUTH_ERROR_CODE_MAP: Record<string, string> = {
  unsupported_provider: 'This social sign-in provider is not supported.',
  provider_not_configured: 'This social sign-in provider is not configured yet.',
  access_denied: 'Social sign-in was cancelled or denied.',
  state_expired: 'Your sign-in session expired. Please try again.',
  email_unverified: 'Your social account does not have a verified email address.',
  account_suspended: 'This account is currently suspended.',
  exchange_failed: 'Unable to complete social sign-in with the provider. Please try again.',
  oauth_failed: 'Social sign-in could not be completed. Please try again.'
};

const KNOWN_OAUTH_MESSAGES = new Set<string>([
  'Unsupported sign-in provider.',
  'Google sign-in is not configured yet.',
  'Facebook sign-in is not configured yet.',
  'Github sign-in is not configured yet.',
  'GitHub sign-in is not configured yet.',
  'This account is currently suspended.'
]);

/**
 * Shared validator for post-auth `next` redirect paths (LOW-35).
 * Only permits same-origin relative paths beginning with a single `/`.
 */
export function sanitizeNextPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '';
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '';
  return trimmed;
}

/**
 * Maps an `oauthError` query parameter to a fixed safe UI message (LOW-35) so
 * attacker-crafted links cannot display arbitrary text on the sign-in screen.
 */
export function mapOAuthErrorMessage(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(OAUTH_ERROR_CODE_MAP, lower)) {
    return OAUTH_ERROR_CODE_MAP[lower];
  }
  if (KNOWN_OAUTH_MESSAGES.has(trimmed)) {
    return trimmed;
  }
  return 'Social sign-in could not be completed. Please try again or sign in with email and password.';
}
