import { createRouter, createWebHistory } from 'vue-router';
import { setUnauthorizedHandler } from '@/services/api';
import { trackAttributionEvent } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';

import { BRAND_NAME, resolveLiveOrigin } from '@/config/brand';

const LandingView = () => import('@/views/LandingView.vue');

const PricingView = () => import('@/views/PricingView.vue');
const DocsView = () => import('@/views/DocsView.vue');
const ChangelogView = () => import('@/views/ChangelogView.vue');
const LoginView = () => import('@/views/LoginView.vue');
const OAuthConsentView = () => import('@/views/OAuthConsentView.vue');
const RegisterView = () => import('@/views/RegisterView.vue');
const PublicBioView = () => import('@/views/PublicBioView.vue');
const LegalView = () => import('@/views/LegalView.vue');
const StudioPublicView = () => import('@/views/StudioPublicView.vue');

const EvolutionView = () => import('@/views/app/EvolutionView.vue');
const ReportingView = () => import('@/views/app/ReportingView.vue');
const InboxView = () => import('@/views/app/InboxView.vue');
const AutomationsView = () => import('@/views/app/AutomationsView.vue');
const PlannerView = () => import('@/views/app/PlannerView.vue');
const SmartLinkView = () => import('@/views/app/SmartLinkView.vue');
const AdvertisingView = () => import('@/views/app/AdvertisingView.vue');
const ConnectionsView = () => import('@/views/app/ConnectionsView.vue');
const UserSettingsView = () => import('@/views/app/UserSettingsView.vue');
const TasksView = () => import('@/views/app/TasksView.vue');
const TeamOrgView = () => import('@/views/app/TeamOrgView.vue');
const AffiliationView = () => import('@/views/app/AffiliationView.vue');
const BackofficeView = () => import('@/views/app/BackofficeView.vue');

const editorialPublic = { public: true, editorial: true };

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;
    if (to.hash) return { el: to.hash, top: 96, behavior: 'smooth' };
    if (to.meta.editorial && to.path !== from.path) return { top: 0 };
    return false;
  },
  routes: [
    // Public & Auth
    {
      path: '/',
      component: LandingView,
      meta: { ...editorialPublic, title: 'Voution | AI-Ready Social Analytics, Publishing & Human-Approved MCP' }
    },
    {
      path: '/pricing',
      component: PricingView,
      meta: { ...editorialPublic, title: 'Pricing & 14-Day Free Trial | Voution' }
    },
    {
      path: '/docs',
      component: DocsView,
      meta: { ...editorialPublic, title: 'API & MCP Docs | Voution' }
    },
    {
      path: '/changelog',
      component: ChangelogView,
      meta: { ...editorialPublic, title: 'Changelog | Voution' }
    },
    { path: '/login', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | Voution' } },
    { path: '/login/:variant', component: LoginView, meta: { ...editorialPublic, title: 'Sign In | Voution' } },
    {
      path: '/register',
      component: RegisterView,
      meta: { ...editorialPublic, title: 'Start 14-Day Free Trial | Voution' }
    },
    {
      path: '/activate-user',
      alias: '/verify-email',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Verify Email | Voution' }
    },
    {
      path: '/activate-collaborator',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Accept Invitation | Voution' }
    },
    {
      path: '/new-password',
      component: LoginView,
      meta: { ...editorialPublic, title: 'Reset Password | Voution' }
    },
    { path: '/logout', redirect: '/login' },
    {
      path: '/oauth/consent',
      component: OAuthConsentView,
      meta: { ...editorialPublic, title: 'Authorize AI Connector | Voution' }
    },
    { path: '/oauth/:action', component: LoginView, meta: { ...editorialPublic, title: 'Connect Account | Voution' } },
    { path: '/legal', component: LegalView, meta: { ...editorialPublic, title: 'Privacy & Terms | Voution' } },
    {
      path: '/legal/data-deletion',
      component: LegalView,
      meta: { ...editorialPublic, title: 'Data Deletion Status | Voution' }
    },
    { path: '/privacy', component: LegalView, meta: { ...editorialPublic, title: 'Privacy Policy | Voution' } },
    { path: '/terms', component: LegalView, meta: { ...editorialPublic, title: 'Terms of Service | Voution' } },
    { path: '/bio/:slug', component: PublicBioView, meta: { public: true, title: 'SmartLink Bio | Voution' } },
    {
      path: '/public/smartlink/:slug',
      component: PublicBioView,
      meta: { public: true, title: 'SmartLink Bio | Voution' }
    },
    {
      path: '/reporting/studio/public/:id',
      component: StudioPublicView,
      meta: { ...editorialPublic, title: 'Shared Studio Report | Voution' }
    },

    // Analytics / Evolution
    { path: '/evolution', redirect: '/evolution/brandSummary' },
    {
      path: '/evolution/web/real-time',
      component: EvolutionView,
      meta: { title: 'Real-Time 3D Web Analytics | Voution' }
    },
    {
      path: '/evolution/competitors',
      component: EvolutionView,
      meta: { title: 'Competitor Benchmark | Voution' }
    },
    {
      path: '/evolution/hashtag-tracker',
      component: EvolutionView,
      meta: { title: 'Hashtag Tracker | Voution' }
    },
    {
      path: '/evolution/hashtag-tracker/analytics',
      component: EvolutionView,
      meta: { title: 'Hashtag Analytics | Voution' }
    },
    { path: '/evolution/settings/:tab?', redirect: (to) => `/brands/${to.params.tab || 'connections'}` },
    { path: '/evolution/reports', redirect: '/reporting' },
    { path: '/evolution/:network', component: EvolutionView, meta: { title: 'Channel Analytics | Voution' } },

    // Reporting, Studio & Campaigns Dashboard
    { path: '/reporting', component: ReportingView, meta: { title: 'Reports & Studio | Voution' } },
    { path: '/reporting/:section', component: ReportingView, meta: { title: 'Reports & Studio | Voution' } },
    {
      path: '/reporting/:section/:sub',
      component: ReportingView,
      meta: { title: 'Reports & Studio | Voution' }
    },
    { path: '/metrifacts', redirect: '/reporting/studio' },
    { path: '/metrifacts/:pathMatch(.*)*', redirect: '/reporting/studio' },

    // Inbox
    { path: '/inbox', component: InboxView, meta: { title: 'Unified Inbox | Voution' } },

    // Automations (ManyChat-style Comment-to-DM & DM Flows)
    { path: '/automations', component: AutomationsView, meta: { title: 'Automations & Comment-to-DM | Voution' } },

    // Planner, AutoLists, Library, Trash (/planner/flows redirects to dedicated Automations studio)
    { path: '/planner/flows', redirect: '/automations' },
    { path: '/planner', component: PlannerView, meta: { title: 'Planning Calendar & AutoLists | Voution' } },
    { path: '/planner/:section', component: PlannerView, meta: { title: 'Planning Calendar & AutoLists | Voution' } },

    // SmartLinks
    { path: '/smartlink', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | Voution' } },
    { path: '/smartlink/:section', component: SmartLinkView, meta: { title: 'SmartLinks 3D Studio | Voution' } },

    // Advertising 5-Tab Suite
    { path: '/advertising', redirect: '/advertising/campaigns' },
    { path: '/advertising/:section', component: AdvertisingView, meta: { title: 'Paid Ads & ROAS | Voution' } },

    // Brand Settings 6-Tab Suite
    { path: '/brands', redirect: '/brands/connections' },
    { path: '/brands/brandSettings', redirect: '/brands/configuration' },
    { path: '/brands/connections-all', redirect: '/brands/connections' },
    { path: '/brands/networks', redirect: '/brands/connections' },
    { path: '/brand-connections', redirect: '/brands/connections' },
    {
      path: '/brands/:section',
      component: ConnectionsView,
      meta: { title: 'Brand Connections & Settings | Voution' }
    },

    // User Settings
    { path: '/user-settings', redirect: '/user-settings/account' },
    {
      path: '/user-settings/:section',
      component: UserSettingsView,
      meta: { title: 'Account, Billing & Security | Voution' }
    },

    // My Tasks & Review Portals
    { path: '/my-tasks', component: TasksView, meta: { title: 'My Tasks & Approvals | Voution' } },
    { path: '/my-tasks/:filter', component: TasksView, meta: { title: 'My Tasks & Approvals | Voution' } },
    { path: '/review/post', component: TasksView, meta: { title: 'Post Review | Voution' } },
    { path: '/review-portals', component: TasksView, meta: { title: 'Review Portals | Voution' } },

    // Team, Users & Organization Settings
    { path: '/user-management', component: TeamOrgView, meta: { title: 'Team & Users | Voution' } },
    { path: '/user-management/:section', component: TeamOrgView, meta: { title: 'Team & Users | Voution' } },
    { path: '/organization-settings', component: TeamOrgView, meta: { title: 'Organization Settings | Voution' } },
    {
      path: '/organization-settings/:section',
      component: TeamOrgView,
      meta: { title: 'Organization Settings | Voution' }
    },
    { path: '/agencies-management/:section?', redirect: '/organization-settings' },

    // Affiliation
    { path: '/affiliation', component: AffiliationView, meta: { title: 'Affiliation Program | Voution' } },
    {
      path: '/affiliation/:section',
      component: AffiliationView,
      meta: { title: 'Affiliation Program | Voution' }
    },

    // Operator Backoffice (Admin only)
    {
      path: '/backoffice',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | Voution' }
    },
    {
      path: '/backoffice/:section',
      component: BackofficeView,
      meta: { requiresAdmin: true, title: 'Operator Backoffice | Voution' }
    },
    { path: '/notifications', redirect: '/user-settings/notifications' },

    { path: '/:pathMatch(.*)*', redirect: '/' }
  ]
});

router.beforeEach(async (to) => {
  const store = useAppStore();

  if (!to.meta.public) {
    const authed = await store.ensureBootstrapped();
    if (!authed) {
      return { path: '/login', query: { next: to.fullPath } };
    }
    if (to.meta.requiresAdmin && store.user?.role !== 'ADMIN') {
      return { path: '/evolution/brandSummary' };
    }
  }

  const qBlog = Number(to.query.blogId);
  if (
    store.isAuthenticated &&
    Number.isFinite(qBlog) &&
    qBlog > 0 &&
    store.brands.some((b) => b.blogId === qBlog) &&
    store.activeBlogId !== qBlog
  ) {
    store.setActiveBrand(qBlog).catch(() => undefined);
  }

  return true;
});

const SENSITIVE_TELEMETRY_PREFIXES = [
  '/new-password',
  '/activate-user',
  '/activate-collaborator',
  '/oauth'
];

router.afterEach((to, _from, failure) => {
  if (!failure) {
    useAppStore().applyPageTheme(to.meta.public ? 'light' : 'dark');
    if (typeof document !== 'undefined') {
      const nextTitle = typeof to.meta.title === 'string' ? to.meta.title : BRAND_NAME;
      document.title = nextTitle;
      const canonicalEl = document.querySelector('link[rel="canonical"]');
      if (canonicalEl && to.meta.public) {
        const cleanPath = to.path === '/' ? '/' : to.path.replace(/\/+$/, '');
        canonicalEl.setAttribute('href', `${resolveLiveOrigin()}${cleanPath}`);
      }
    }
  }
  if (!SENSITIVE_TELEMETRY_PREFIXES.some((prefix) => to.path.startsWith(prefix))) {
    trackAttributionEvent('route_view', to.path);
  }
});

let unauthorizedRedirectInFlight = false;
setUnauthorizedHandler((url, err) => {
  if (
    url.startsWith('/api/v2/auth/') ||
    url === '/api/admin/userstatus' ||
    err.data?.code === 'STEP_UP_AUTH_REQUIRED'
  ) {
    return;
  }
  const store = useAppStore();
  if (!store.isAuthenticated) return;
  const currentRoute = router.currentRoute.value;
  if (currentRoute.meta.public || unauthorizedRedirectInFlight) return;
  unauthorizedRedirectInFlight = true;
  store.clearLocalSession();
  router
    .push({ path: '/login', query: { next: currentRoute.fullPath } })
    .finally(() => {
      unauthorizedRedirectInFlight = false;
    });
});

export default router;
