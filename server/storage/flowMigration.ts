import type { AutomationFlow } from '../types.js';

// Normalize on hydration so reads and webhook evaluation agree before the next workspace save.
export function migrateStoredFlows(flows: AutomationFlow[] = []): void {
  for (const flow of flows) {
    if (flow.triggerType === 'spam_guard' && flow.spamKeywords?.length) {
      flow.keywords = [...flow.spamKeywords];
    }
    if (flow.network === 'facebook' && flow.targetPostIds?.length) {
      flow.targetPostIds = [...new Set(flow.targetPostIds.map((id) => id.replace(/^reel-(\d+)$/, '$1')))];
    }
  }
}
