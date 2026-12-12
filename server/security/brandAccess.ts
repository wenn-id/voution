import type {
  Brand,
  PlatformRepository,
  TeamMember,
  UserAccountRow,
  UserHydrationOptions
} from '../types.js';

export interface AccessibleBrandSummary {
  blogId: number;
  userId: number;
  ownerUserId: number;
  name: string;
  timezone: string;
  currency: string;
  isSample: false;
  trackingKey?: string;
  websiteDomain: string;
  connectionsCount: number;
  isShared: boolean;
  accessRole: TeamMember['role'];
}

export interface BrandAccessContext {
  ok: true;
  owner: UserAccountRow;
  brand: Brand;
  role: TeamMember['role'];
  isShared: boolean;
}

export interface BrandAccessError {
  ok: false;
  status: 403 | 404;
  error: string;
}

export function canMutateBrandRole(role: TeamMember['role']): boolean {
  return role === 'OWNER' || role === 'ADMIN' || role === 'EDITOR';
}

export function canAdminBrandRole(role: TeamMember['role']): boolean {
  return role === 'OWNER' || role === 'ADMIN';
}

function findAuthoritativeRosterMember(
  owner: UserAccountRow,
  user: UserAccountRow,
  blogId: number
): TeamMember | null {
  const emailLower = user.email.trim().toLowerCase();
  for (const m of owner.workspace.teamMembers ?? []) {
    if (m.role === 'OWNER' || m.status !== 'ACTIVE') continue;
    const assigned = Array.isArray(m.assignedBrands) ? m.assignedBrands : [];
    if (!assigned.includes(blogId)) continue;
    if (typeof m.collaboratorUserId === 'number') {
      if (m.collaboratorUserId === user.userId) return m;
      continue;
    }
    if (m.email.trim().toLowerCase() === emailLower) {
      return m;
    }
  }
  return null;
}

export async function listAccessibleBrands(
  repo: PlatformRepository,
  user: UserAccountRow
): Promise<AccessibleBrandSummary[]> {
  const results: AccessibleBrandSummary[] = [];
  const seenBlogIds = new Set<number>();

  for (const b of user.workspace.brands) {
    if (b.deleted) continue;
    seenBlogIds.add(b.blogId);
    results.push({
      blogId: b.blogId,
      userId: user.userId,
      ownerUserId: user.userId,
      name: b.name,
      timezone: b.timezone,
      currency: b.currency,
      isSample: false,
      trackingKey: b.trackingKey,
      websiteDomain: b.websiteDomain || '',
      connectionsCount: Object.values(b.connections).filter((c) => c.connected).length,
      isShared: false,
      accessRole: 'OWNER'
    });
  }

  const memberships = await repo.listBrandMembershipsForUser(user.userId);
  if (memberships.length === 0) return results;

  const ownerCache = new Map<number, UserAccountRow | null>();
  for (const mem of memberships) {
    if (seenBlogIds.has(mem.blogId)) continue;
    if (!ownerCache.has(mem.ownerUserId)) {
      ownerCache.set(mem.ownerUserId, await repo.getUserById(mem.ownerUserId, { chunks: 'none' }));
    }
    const owner = ownerCache.get(mem.ownerUserId);
    if (!owner || owner.status !== 'ACTIVE') continue;
    const brand = owner.workspace.brands.find((b) => b.blogId === mem.blogId && !b.deleted);
    if (!brand) continue;
    const rosterEntry = findAuthoritativeRosterMember(owner, user, mem.blogId);
    if (!rosterEntry) {
      await repo.revokeBrandMembership(user.userId, mem.blogId);
      continue;
    }

    seenBlogIds.add(brand.blogId);
    results.push({
      blogId: brand.blogId,
      userId: owner.userId,
      ownerUserId: owner.userId,
      name: brand.name,
      timezone: brand.timezone,
      currency: brand.currency,
      isSample: false,
      trackingKey: brand.trackingKey,
      websiteDomain: brand.websiteDomain || '',
      connectionsCount: Object.values(brand.connections).filter((c) => c.connected).length,
      isShared: true,
      accessRole: rosterEntry.role
    });
  }

  return results;
}

export async function listAccessibleBlogIds(
  repo: PlatformRepository,
  user: UserAccountRow
): Promise<number[]> {
  const list = await listAccessibleBrands(repo, user);
  return list.map((b) => b.blogId);
}

export async function resolveBrandAccess(
  repo: PlatformRepository,
  user: UserAccountRow,
  rawBlogId: unknown,
  options?: {
    requireWrite?: boolean;
    requireAdmin?: boolean;
    ownerChunks?: UserHydrationOptions['chunks'];
  }
): Promise<BrandAccessContext | BrandAccessError> {
  const ownerReadOpts: UserHydrationOptions | undefined = options?.ownerChunks
    ? { chunks: options.ownerChunks }
    : undefined;
  const hasExplicit =
    rawBlogId !== undefined && rawBlogId !== null && String(rawBlogId).trim() !== '';

  if (hasExplicit) {
    const requestedId = Number(rawBlogId);
    if (!Number.isFinite(requestedId) || requestedId <= 0) {
      return { ok: false, status: 404, error: 'Brand not found.' };
    }

    const ownBrand = user.workspace.brands.find((b) => b.blogId === requestedId && !b.deleted);
    if (ownBrand) {
      return { ok: true, owner: user, brand: ownBrand, role: 'OWNER', isShared: false };
    }

    const membership = await repo.getBrandMembership(user.userId, requestedId);
    if (!membership) {
      return { ok: false, status: 404, error: 'Brand not found.' };
    }

    const owner = await repo.getUserById(membership.ownerUserId, ownerReadOpts);
    const sharedBrand =
      owner && owner.status === 'ACTIVE'
        ? owner.workspace.brands.find((b) => b.blogId === requestedId && !b.deleted)
        : undefined;
    if (!owner || !sharedBrand) {
      return { ok: false, status: 404, error: 'Brand not found.' };
    }
    const rosterEntry = findAuthoritativeRosterMember(owner, user, requestedId);
    if (!rosterEntry) {
      await repo.revokeBrandMembership(user.userId, requestedId);
      return { ok: false, status: 404, error: 'Brand not found.' };
    }
    const effectiveRole = rosterEntry.role;

    if (options?.requireAdmin && !canAdminBrandRole(effectiveRole)) {
      return { ok: false, status: 403, error: 'Brand admin permissions are required for this action.' };
    }
    if (options?.requireWrite && !canMutateBrandRole(effectiveRole)) {
      return {
        ok: false,
        status: 403,
        error: `Your ${effectiveRole} role has read-only access to this brand.`
      };
    }

    return { ok: true, owner, brand: sharedBrand, role: effectiveRole, isShared: true };
  }

  const defaultOwn = user.workspace.brands.find((b) => !b.deleted);
  if (defaultOwn) {
    return { ok: true, owner: user, brand: defaultOwn, role: 'OWNER', isShared: false };
  }

  const memberships = await repo.listBrandMembershipsForUser(user.userId);
  for (const mem of memberships) {
    const owner = await repo.getUserById(mem.ownerUserId, ownerReadOpts);
    const sharedBrand =
      owner && owner.status === 'ACTIVE'
        ? owner.workspace.brands.find((b) => b.blogId === mem.blogId && !b.deleted)
        : undefined;
    if (!owner || !sharedBrand) continue;
    const rosterEntry = findAuthoritativeRosterMember(owner, user, mem.blogId);
    if (!rosterEntry) {
      await repo.revokeBrandMembership(user.userId, mem.blogId);
      continue;
    }
    const effectiveRole = rosterEntry.role;
    if (options?.requireAdmin && !canAdminBrandRole(effectiveRole)) {
      return { ok: false, status: 403, error: 'Brand admin permissions are required for this action.' };
    }
    if (options?.requireWrite && !canMutateBrandRole(effectiveRole)) {
      return {
        ok: false,
        status: 403,
        error: `Your ${effectiveRole} role has read-only access to this brand.`
      };
    }
    return { ok: true, owner, brand: sharedBrand, role: effectiveRole, isShared: true };
  }

  return { ok: false, status: 404, error: 'Brand not found.' };
}

export async function findWorkspaceOwnerForItem<T>(
  repo: PlatformRepository,
  user: UserAccountRow,
  finder: (owner: UserAccountRow) => { item: T; blogId: number } | null,
  options?: { requireWrite?: boolean; requireAdmin?: boolean }
): Promise<
  | { ok: true; owner: UserAccountRow; item: T; blogId: number; role: TeamMember['role']; isShared: boolean }
  | BrandAccessError
> {
  const ownHit = finder(user);
  if (ownHit) {
    return {
      ok: true,
      owner: user,
      item: ownHit.item,
      blogId: ownHit.blogId,
      role: 'OWNER',
      isShared: false
    };
  }

  const memberships = await repo.listBrandMembershipsForUser(user.userId);
  const byOwner = new Map<number, Map<number, TeamMember['role']>>();
  for (const mem of memberships) {
    if (!byOwner.has(mem.ownerUserId)) byOwner.set(mem.ownerUserId, new Map());
    byOwner.get(mem.ownerUserId)!.set(mem.blogId, mem.role);
  }

  for (const [ownerUserId, allowedBrands] of byOwner.entries()) {
    const owner = await repo.getUserById(ownerUserId);
    if (!owner || owner.status !== 'ACTIVE') continue;
    const hit = finder(owner);
    if (!hit) continue;
    const role = allowedBrands.get(hit.blogId);
    if (!role) continue;
    const rosterEntry = findAuthoritativeRosterMember(owner, user, hit.blogId);
    if (!rosterEntry) {
      await repo.revokeBrandMembership(user.userId, hit.blogId);
      continue;
    }
    const effectiveRole = rosterEntry.role;
    if (options?.requireAdmin && !canAdminBrandRole(effectiveRole)) {
      return { ok: false, status: 403, error: 'Brand admin permissions are required for this action.' };
    }
    if (options?.requireWrite && !canMutateBrandRole(effectiveRole)) {
      return {
        ok: false,
        status: 403,
        error: `Your ${effectiveRole} role has read-only access to this brand.`
      };
    }
    return {
      ok: true,
      owner,
      item: hit.item,
      blogId: hit.blogId,
      role: effectiveRole,
      isShared: true
    };
  }

  return { ok: false, status: 404, error: 'Resource not found.' };
}

export function validDailyBudget(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isFinite(amount) && amount > 0 && amount <= 10_000_000;
}
