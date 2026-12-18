// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { apiRequest } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import router from '@/router';
import AutomationsView from '@/views/app/AutomationsView.vue';

vi.mock('@/services/api', async (original) => ({
  ...(await original<typeof import('@/services/api')>()),
  apiRequest: vi.fn()
}));

const request = vi.mocked(apiRequest);
let pinia: ReturnType<typeof createPinia>;

function makeWebhookStatus(overrides: Record<string, unknown> = {}) {
  return {
    flowsEnabled: true,
    instagramCallbackUrl: 'https://voution.com/api/v2/webhooks/instagram',
    facebookCallbackUrl: 'https://voution.com/api/v2/webhooks/facebook',
    verifyTokenConfigured: true,
    instagramSigningConfigured: true,
    facebookSigningConfigured: false,
    appSecretConfigured: false,
    connectedChannels: {
      instagram: {
        connected: true,
        handle: '@brandone',
        accountId: 'ig_1',
        signingConfigured: true,
        accountWebhookSubscribed: false,
        webhookSubscribedAt: null
      },
      facebook: {
        connected: false,
        handle: null,
        accountId: null,
        signingConfigured: false,
        accountWebhookSubscribed: false,
        webhookSubscribedAt: null
      }
    },
    requiredSubscriptions: {
      instagram: ['comments', 'messages', 'messaging_postbacks'],
      facebook: ['feed', 'messages', 'messaging_postbacks']
    },
    ...overrides
  };
}

function mountAutomations() {
  return mount(AutomationsView, {
    global: {
      plugins: [pinia, router],
      stubs: {
        AppShell: { template: '<div><slot /></div>' },
        NetworkBadge: true
      }
    }
  });
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  request.mockReset();
  window.scrollTo = vi.fn();
});

describe('AutomationsView setup, brand/channel isolation, and CTA behavior', () => {
  it('mounts cleanly without ReferenceError, loads /smart-links/links/lite, and labels unsubscribed webhook honestly', async () => {
    const store = useAppStore();
    store.$patch({
      activeBlogId: 10,
      brands: [{ blogId: 10, name: 'Brand Ten' } as never]
    });

    request.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v2/flows?blogId=10')) return { data: [] };
      if (url === '/api/v2/flows/templates') return { data: [] };
      if (url.startsWith('/api/v2/flows/webhook-status?blogId=10')) return { data: makeWebhookStatus() };
      if (url.startsWith('/api/v2/smart-links/links/lite?blogId=10')) {
        return { data: [{ id: 'sl_1', slug: 'brand-ten' }] };
      }
      if (url.startsWith('/api/v2/flows/posts')) return { data: [] };
      return { data: [] };
    });

    const wrapper = mountAutomations();
    await flushPromises();

    expect(request).toHaveBeenCalledWith('/api/v2/smart-links/links/lite?blogId=10');
    expect(wrapper.text()).toContain('Config OK (subscribe account)');
    expect(wrapper.text()).not.toContain('Signed & ready');
    wrapper.unmount();
  });

  it('clears stale brand flows on switch and ignores late responses from the previous brand', async () => {
    const store = useAppStore();
    store.$patch({
      activeBlogId: 1,
      brands: [
        { blogId: 1, name: 'Brand A' } as never,
        { blogId: 2, name: 'Brand B' } as never
      ]
    });

    let resolveBrandAFlows!: (value: unknown) => void;
    request.mockImplementation((url: string) => {
      if (url === '/api/v2/flows?blogId=1') {
        return new Promise((resolve) => {
          resolveBrandAFlows = resolve;
        });
      }
      if (url === '/api/v2/flows?blogId=2') {
        return Promise.resolve({
          data: [
            {
              id: 'fl_b',
              blogId: 2,
              name: 'Brand B Flow',
              network: 'instagram',
              status: 'ACTIVE',
              commentTrigger: 'withKeywords',
              keywords: ['INFO'],
              dmText: 'Hello B',
              dmButtons: [],
              executionsCount: 0,
              executions: []
            }
          ]
        });
      }
      if (url === '/api/v2/flows/templates') return Promise.resolve({ data: [] });
      if (url.startsWith('/api/v2/flows/webhook-status')) return Promise.resolve({ data: makeWebhookStatus() });
      if (url.startsWith('/api/v2/smart-links/links/lite')) return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    });

    const wrapper = mountAutomations();
    // Switch to Brand B before Brand A finishes loading
    store.activeBlogId = 2;
    await flushPromises();
    expect(wrapper.text()).toContain('Brand B Flow');

    // Now resolve the stale Brand A response
    resolveBrandAFlows({
      data: [
        {
          id: 'fl_a',
          blogId: 1,
          name: 'Brand A Stale Flow',
          network: 'instagram',
          status: 'ACTIVE',
          commentTrigger: 'withKeywords',
          keywords: ['OLD'],
          dmText: 'Hello A',
          executionsCount: 0,
          executions: []
        }
      ]
    });
    await flushPromises();

    expect(wrapper.text()).toContain('Brand B Flow');
    expect(wrapper.text()).not.toContain('Brand A Stale Flow');
    wrapper.unmount();
  });

  it('preserves explicit empty dmButtons on edit and clears targetPostIds when switching channel', async () => {
    const store = useAppStore();
    store.$patch({
      activeBlogId: 10,
      brands: [{ blogId: 10, name: 'Brand Ten' } as never]
    });

    request.mockImplementation(async (url: string) => {
      if (url === '/api/v2/flows?blogId=10') {
        return {
          data: [
            {
              id: 'fl_text_only',
              blogId: 10,
              name: 'Text Only Flow',
              network: 'instagram',
              triggerType: 'comment',
              postScope: 'specific',
              targetPostIds: ['ig_post_123'],
              status: 'ACTIVE',
              commentTrigger: 'withKeywords',
              keywords: ['INFO'],
              dmText: 'Plain text DM',
              dmButtons: [],
              buttonUrl: 'https://legacy.example.com/should-not-resurrect',
              executionsCount: 0,
              executions: []
            }
          ]
        };
      }
      if (url === '/api/v2/flows/templates') return { data: [] };
      if (url.startsWith('/api/v2/flows/webhook-status')) throw new Error('Status unavailable');
      if (url.startsWith('/api/v2/smart-links/links/lite')) return { data: [] };
      if (url.startsWith('/api/v2/flows/posts')) return { data: [] };
      return { data: [] };
    });

    const wrapper = mountAutomations();
    await flushPromises();

    await wrapper.findAll('button').find((b) => b.text() === 'Webhook Setup')!.trigger('click');
    expect(wrapper.text()).toContain('Status unavailable');
    const editBtn = wrapper.findAll('button').find((b) => b.text() === 'Edit');
    expect(editBtn).toBeDefined();
    await editBtn!.trigger('click');
    await flushPromises();

    // Explicit dmButtons: [] must NOT recreate a CTA row from legacy buttonUrl
    expect(wrapper.text()).toContain('No CTA buttons added.');
    expect(wrapper.text()).toContain('ig_post_123');

    // Switching channel to Facebook must clear selected IG post IDs
    const netSelect = wrapper.find('#auto-net');
    await netSelect.setValue('facebook');
    await netSelect.trigger('change');
    await flushPromises();

    expect(wrapper.text()).not.toContain('ig_post_123');
    wrapper.unmount();
  });
});

it.each(['resolve', 'reject'])('ignores stale log and simulator requests that %s after reopening', async (outcome) => {
  useAppStore().$patch({ activeBlogId: 10, brands: [{ blogId: 10, name: 'Ten' } as never] });
  const flows = ['A', 'B'].map((id) => ({
    id, name: id, blogId: 10, network: 'instagram', triggerType: 'comment', status: 'ACTIVE',
    keywords: ['INFO'], executionsCount: 1, executions: [{ id, actionTaken: 'Fallback ' + id }]
  }));
  const pending: Array<(data: unknown) => void> = [];
  request.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/v2/flows?')) return { data: flows };
    if (url.includes('webhook-status')) return { data: makeWebhookStatus() };
    if (url.endsWith('/timeline') || url.endsWith('/simulate')) {
      return new Promise((resolve, reject) => {
        pending.push((data) => outcome === 'reject' ? reject(new Error('Old failure')) : resolve({ data }));
      });
    }
    return { data: [] };
  });
  const wrapper = mountAutomations();
  await flushPromises();
  const button = (label: string, index = 0) => wrapper.findAll('button').filter((b) => b.text() === label)[index];
  await button('Logs').trigger('click');
  document.querySelector<HTMLButtonElement>('.bm-modal__close')!.click();
  await flushPromises();
  await button('Logs', 1).trigger('click');
  pending[0]([{ id: 'A', actionTaken: 'Old log' }]);
  await flushPromises();
  expect(document.body.textContent).toContain('Loading execution timeline');
  pending[1]([{ id: 'B', actionTaken: 'New log' }]);
  await flushPromises();
  expect(document.body.textContent).toContain(outcome === 'reject' ? 'Fallback B' : 'New log');
  document.querySelector<HTMLButtonElement>('.bm-modal__close')!.click();
  await button('Edit').trigger('click');
  await wrapper.get('#sim-text').setValue('INFO');
  await button('Run simulation').trigger('click');
  await button('Back to list').trigger('click');
  await button('Edit', 1).trigger('click');
  pending[2]({ matched: true, matches: [], skipped: [] });
  await flushPromises();
  expect(wrapper.text()).not.toContain('WOULD SEND DM');
  expect(wrapper.text()).not.toContain('Old failure');
  expect(button('Run simulation').attributes('disabled')).toBeUndefined();
  wrapper.unmount();
});
