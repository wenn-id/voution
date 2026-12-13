<template>
  <div class="bm-public-page bm-auth-page">
    <a href="#auth-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic />

    <main id="auth-main" class="bm-auth-main" tabindex="-1">
      <!-- 1. Email Activation View (/activate-user?token=...) -->
      <div v-if="mode === 'verify'" class="bm-auth-card">
        <h1>Email Verification</h1>
        <p class="bm-auth-sub">{{ statusBanner || 'Confirming your email verification token...' }}</p>
        <p v-if="errorMsg" class="bm-auth-error" role="alert">{{ errorMsg }}</p>
        <BmButton variant="primary" @click="router.push('/evolution/brandSummary')">
          Continue to workspace
        </BmButton>
      </div>

      <!-- 2. Collaborator Invite Acceptance (/activate-collaborator?token=...) -->
      <div v-else-if="mode === 'invite'" class="bm-auth-card">
        <h1>Accept Workspace Invitation</h1>
        <p class="bm-auth-sub">
          {{
            inviteNeedsTwoFactor
              ? 'Enter the 6-digit authenticator code from your existing account to finish joining.'
              : 'Set a password (or enter your existing account password) to activate your collaborator access on Voution.'
          }}
        </p>
        <form class="bm-auth-form" @submit.prevent="submitAcceptInvite">
          <div v-if="!inviteNeedsTwoFactor">
            <label for="inv-pwd" class="bm-label">Account password</label>
            <input
              id="inv-pwd"
              v-model="newPassword"
              type="password"
              class="bm-input"
              placeholder="Minimum 6 characters"
              autocomplete="current-password"
              required
            />
          </div>
          <div v-else>
            <label for="inv-totp" class="bm-label">Authenticator 2FA code (6 digits)</label>
            <input
              id="inv-totp"
              ref="inviteTotpInput"
              v-model="inviteTotpCode"
              type="text"
              inputmode="numeric"
              maxlength="6"
              class="bm-input"
              placeholder="123456"
              autocomplete="one-time-code"
              required
            />
          </div>
          <TurnstileWidget
            ref="inviteTurnstileRef"
            v-model="inviteTurnstileToken"
            action="accept_invite"
          />
          <p v-if="errorMsg" class="bm-auth-error" role="alert">{{ errorMsg }}</p>
          <BmButton type="submit" variant="primary" :loading="submitting">
            {{ inviteNeedsTwoFactor ? 'Verify 2FA & join workspace' : 'Activate & join workspace' }}
          </BmButton>
        </form>
      </div>

      <!-- 3. Password Reset Confirmation (/new-password?token=...) -->
      <div v-else-if="mode === 'reset'" class="bm-auth-card">
        <h1>Set a New Password</h1>
        <p class="bm-auth-sub">Choose a new password for your Voution account.</p>
        <form class="bm-auth-form" @submit.prevent="submitResetPassword">
          <div>
            <label for="rst-pwd" class="bm-label">New password</label>
            <input
              id="rst-pwd"
              v-model="newPassword"
              type="password"
              class="bm-input"
              placeholder="Minimum 6 characters"
              autocomplete="new-password"
              required
            />
          </div>
          <p v-if="statusBanner" class="bm-auth-ok" role="status">{{ statusBanner }}</p>
          <p v-if="errorMsg" class="bm-auth-error" role="alert">{{ errorMsg }}</p>
          <BmButton type="submit" variant="primary" :loading="submitting">
            Update password
          </BmButton>
        </form>
        <p class="bm-auth-foot">
          <router-link to="/login">Return to sign in</router-link>
        </p>
      </div>

      <!-- 4. Forgot Password Request -->
      <div v-else-if="forgotOpen" class="bm-auth-card">
        <h1>Reset Your Password</h1>
        <p class="bm-auth-sub">
          Enter your registered work email and we will send a 60-minute password reset link.
        </p>
        <form class="bm-auth-form" @submit.prevent="submitForgotPassword">
          <div>
            <label for="fg-email" class="bm-label">Work email</label>
            <input
              id="fg-email"
              ref="forgotEmail"
              v-model="email"
              type="email"
              class="bm-input"
              placeholder="name@company.com"
              autocomplete="email"
              required
            />
          </div>
          <TurnstileWidget
            ref="forgotTurnstileRef"
            v-model="forgotTurnstileToken"
            action="forgot_password"
          />
          <p v-if="statusBanner" class="bm-auth-ok" role="status">{{ statusBanner }}</p>
          <p v-if="errorMsg" class="bm-auth-error" role="alert">{{ errorMsg }}</p>
          <BmButton type="submit" variant="primary" :loading="submitting">
            Send reset link
          </BmButton>
        </form>
        <p class="bm-auth-foot">
          <button type="button" class="bm-auth-link" @click="setForgotOpen(false)">
            Back to sign in
          </button>
        </p>
      </div>

      <!-- 5. Standard Sign-In + TOTP 2FA Challenge -->
      <div v-else class="bm-auth-card">
        <h1>Sign in to Voution</h1>
        <p class="bm-auth-sub">
          {{
            oauthTwoFactorToken
              ? `Enter your 6-digit authenticator code to finish signing in with ${oauthTwoFactorProviderLabel}.`
              : 'Access your brand analytics, publishing calendar, unified inbox, and SmartLinks.'
          }}
        </p>

        <form class="bm-auth-form" @submit.prevent="submitLogin">
          <template v-if="!needsTwoFactor && !oauthTwoFactorToken">
            <div>
              <label for="login-email" class="bm-label">Work email</label>
              <input
                id="login-email"
                ref="loginEmail"
                v-model="email"
                type="email"
                class="bm-input"
                placeholder="name@company.com"
                autocomplete="email"
                required
              />
            </div>

            <div>
              <div class="bm-auth-label-row">
                <label for="login-password" class="bm-label">Password</label>
                <button type="button" class="bm-auth-link" @click="setForgotOpen(true)">
                  Forgot password?
                </button>
              </div>
              <input
                id="login-password"
                v-model="password"
                type="password"
                class="bm-input"
                placeholder="Enter your password"
                autocomplete="current-password"
                required
              />
            </div>
          </template>

          <div v-else>
            <label for="login-totp" class="bm-label">Two-Factor Authentication Code (6 digits)</label>
            <input
              id="login-totp"
              v-model="totpCode"
              type="text"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              class="bm-input tabular-nums"
              placeholder="000000"
              autocomplete="one-time-code"
              required
            />
          </div>

          <TurnstileWidget
            v-if="!oauthTwoFactorToken"
            ref="loginTurnstileRef"
            v-model="loginTurnstileToken"
            action="login"
          />

          <p v-if="errorMsg" class="bm-auth-error" role="alert">{{ errorMsg }}</p>

          <BmButton type="submit" variant="primary" :loading="submitting">
            {{ needsTwoFactor || oauthTwoFactorToken ? 'Verify 2FA & sign in' : 'Sign in to workspace' }}
          </BmButton>
        </form>

        <SocialAuthButtons
          v-if="!needsTwoFactor && !oauthTwoFactorToken"
          mode="login"
          :next-path="nextRedirectPath"
        />

        <p class="bm-auth-foot">
          New to Voution?
          <router-link to="/register">Create a free workspace</router-link>
        </p>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import SocialAuthButtons from '@/components/common/SocialAuthButtons.vue';
import TurnstileWidget from '@/components/common/TurnstileWidget.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import { ApiError, apiRequest } from '@/services/api';
import { trackAttributionEvent } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';
import { mapOAuthErrorMessage, sanitizeNextPath } from '@/utils/safeRedirect';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const email = ref('');
const password = ref('');
const totpCode = ref('');
const newPassword = ref('');
const needsTwoFactor = ref(false);
const oauthTwoFactorToken = ref('');
const oauthTwoFactorProvider = ref('');
const inviteNeedsTwoFactor = ref(false);
const inviteTotpCode = ref('');
const inviteTotpInput = ref<HTMLInputElement | null>(null);
const forgotOpen = ref(false);
const forgotEmail = ref<HTMLInputElement | null>(null);
const loginEmail = ref<HTMLInputElement | null>(null);
const loginTurnstileToken = ref('');
const loginTurnstileRef = ref<{ reset: () => void; enabled: boolean } | null>(null);
const forgotTurnstileToken = ref('');
const forgotTurnstileRef = ref<{ reset: () => void; enabled: boolean } | null>(null);
const inviteTurnstileToken = ref('');
const inviteTurnstileRef = ref<{ reset: () => void; enabled: boolean } | null>(null);
const errorMsg = ref('');
const statusBanner = ref('');
const submitting = ref(false);

const mode = computed(() => {
  if (route.path === '/activate-user' || route.path === '/verify-email') return 'verify';
  if (route.path === '/activate-collaborator') return 'invite';
  if (route.path === '/new-password') return 'reset';
  return 'login';
});

const nextRedirectPath = computed(() => sanitizeNextPath(route.query.next));

const oauthTwoFactorProviderLabel = computed(() => {
  if (oauthTwoFactorProvider.value === 'google') return 'Google';
  if (oauthTwoFactorProvider.value === 'facebook') return 'Facebook';
  if (oauthTwoFactorProvider.value === 'github') return 'GitHub';
  return 'your social account';
});

async function setForgotOpen(open: boolean): Promise<void> {
  forgotOpen.value = open;
  errorMsg.value = '';
  statusBanner.value = '';
  await nextTick();
  (open ? forgotEmail.value : loginEmail.value)?.focus();
}

async function submitLogin(): Promise<void> {
  errorMsg.value = '';
  if (oauthTwoFactorToken.value) {
    submitting.value = true;
    try {
      const res = await apiRequest<{
        ok: boolean;
        primaryBlogId?: number;
        nextPath?: string | null;
      }>('/api/v2/auth/oauth/complete-2fa', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken: oauthTwoFactorToken.value,
          totpCode: totpCode.value
        })
      });
      await trackAttributionEvent('login_success', '/evolution/brandSummary');
      await store.bootstrap();
      const safeNext = sanitizeNextPath(res.nextPath);
      const target =
        safeNext
          ? safeNext
          : res.primaryBlogId || store.activeBlogId
            ? `/evolution/brandSummary?blogId=${res.primaryBlogId || store.activeBlogId}`
            : '/evolution/brandSummary';
      await router.push(target);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.data?.code === 'OAUTH_2FA_RESTART_REQUIRED' || err.data?.restartRequired === true)
      ) {
        oauthTwoFactorToken.value = '';
        oauthTwoFactorProvider.value = '';
        totpCode.value = '';
        needsTwoFactor.value = false;
        errorMsg.value =
          err.message ||
          'Too many two-factor verification attempts. Please wait for the cooldown to end and restart social sign-in.';
      } else {
        errorMsg.value = err instanceof Error ? err.message : 'Unable to verify two-factor code.';
      }
    } finally {
      submitting.value = false;
    }
    return;
  }

  if (loginTurnstileRef.value?.enabled && !loginTurnstileToken.value) {
    errorMsg.value = 'Please complete the human verification challenge before signing in.';
    return;
  }
  submitting.value = true;
  try {
    const res = await apiRequest<{
      ok: boolean;
      requiresTwoFactor?: boolean;
      primaryBlogId?: number;
    }>('/api/v2/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: email.value,
        password: password.value,
        totpCode: needsTwoFactor.value ? totpCode.value : undefined,
        'cf-turnstile-response': loginTurnstileToken.value || undefined
      })
    });

    if (res.requiresTwoFactor) {
      needsTwoFactor.value = true;
      loginTurnstileRef.value?.reset();
      return;
    }

    await trackAttributionEvent('login_success', '/evolution/brandSummary');
    await store.bootstrap();
    const nextPath = sanitizeNextPath(route.query.next);
    if (nextPath) {
      await router.push(nextPath);
    } else {
      const targetBlog = res.primaryBlogId || store.activeBlogId;
      await router.push(
        targetBlog ? `/evolution/brandSummary?blogId=${targetBlog}` : '/evolution/brandSummary'
      );
    }
  } catch (err) {
    loginTurnstileRef.value?.reset();
    errorMsg.value = err instanceof Error ? err.message : 'Unable to sign in.';
  } finally {
    submitting.value = false;
  }
}

async function submitForgotPassword(): Promise<void> {
  errorMsg.value = '';
  statusBanner.value = '';
  if (forgotTurnstileRef.value?.enabled && !forgotTurnstileToken.value) {
    errorMsg.value = 'Please complete the human verification challenge first.';
    return;
  }
  submitting.value = true;
  try {
    const res = await apiRequest<{ message: string; emailDelivered?: boolean }>('/api/v2/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({
        email: email.value,
        'cf-turnstile-response': forgotTurnstileToken.value || undefined
      })
    });
    if (res.emailDelivered === false) {
      errorMsg.value =
        'Unable to deliver the reset email right now. Please try again in a few minutes or verify mail provider settings.';
    } else {
      statusBanner.value = res.message;
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to process reset request.';
  } finally {
    forgotTurnstileRef.value?.reset();
    submitting.value = false;
  }
}

async function submitResetPassword(): Promise<void> {
  submitting.value = true;
  errorMsg.value = '';
  statusBanner.value = '';
  try {
    const token = String(route.query.token || '');
    await apiRequest('/api/v2/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword: newPassword.value })
    });
    statusBanner.value = 'Password updated. Redirecting to sign in...';
    setTimeout(() => router.push('/login'), 1000);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to reset password.';
  } finally {
    submitting.value = false;
  }
}

async function submitAcceptInvite(): Promise<void> {
  errorMsg.value = '';
  if (inviteTurnstileRef.value?.enabled && !inviteTurnstileToken.value) {
    errorMsg.value = 'Please complete the human verification challenge before joining.';
    return;
  }
  submitting.value = true;
  try {
    const token = String(route.query.token || '');
    const res = await apiRequest<{
      ok: boolean;
      requiresTwoFactor?: boolean;
      primaryBlogId?: number;
    }>('/api/v2/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify({
        token,
        password: newPassword.value,
        totpCode: inviteNeedsTwoFactor.value ? inviteTotpCode.value : undefined,
        'cf-turnstile-response': inviteTurnstileToken.value || undefined
      })
    });
    if (res.requiresTwoFactor) {
      inviteNeedsTwoFactor.value = true;
      inviteTurnstileRef.value?.reset();
      await nextTick();
      inviteTotpInput.value?.focus();
      return;
    }
    await store.bootstrap();
    await router.push(`/evolution/brandSummary?blogId=${res.primaryBlogId || store.activeBlogId}`);
  } catch (err) {
    inviteTurnstileRef.value?.reset();
    errorMsg.value = err instanceof Error ? err.message : 'Unable to accept invitation.';
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  if (typeof route.query.oauthError === 'string' && route.query.oauthError.trim()) {
    errorMsg.value = mapOAuthErrorMessage(route.query.oauthError);
    const cleanedQuery = { ...route.query };
    delete cleanedQuery.oauthError;
    router.replace({ query: cleanedQuery }).catch(() => undefined);
  }
  if (typeof route.query.oauth2fa === 'string' && route.query.oauth2fa.trim()) {
    oauthTwoFactorToken.value = route.query.oauth2fa.trim();
    oauthTwoFactorProvider.value =
      typeof route.query.provider === 'string' ? route.query.provider.trim().toLowerCase() : '';
    const cleanedQuery = { ...route.query };
    delete cleanedQuery.oauth2fa;
    delete cleanedQuery.provider;
    router.replace({ query: cleanedQuery }).catch(() => undefined);
  }
  if (mode.value === 'verify') {
    const token = String(route.query.token || '');
    if (!token) {
      errorMsg.value = 'Missing verification token.';
      return;
    }
    try {
      const res = await apiRequest<{ email: string }>('/api/v2/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token })
      });
      statusBanner.value = `Email verified for ${res.email}.`;
      await store.bootstrap();
    } catch (err) {
      errorMsg.value = err instanceof Error ? err.message : 'Verification failed.';
    }
  }
});
</script>
