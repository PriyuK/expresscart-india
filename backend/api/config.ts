/**
 * GET /api/config?branch=<branch UUID | legacy store ID | store name>
 *
 * The resolved per-store config (platform defaults → organization → branch)
 * and the chain's branding. Public: the shopper app needs it before sign-in,
 * and it holds no secrets (only validated config keys are returned).
 */
import { dbGetBranchConfigSource } from '../db/database';
import { resolveConfig } from '../../shared/config';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const raw = req.query?.branch ?? req.query?.branchId ?? req.query?.store ?? '';
  const ref = String(Array.isArray(raw) ? raw[0] : raw).trim().slice(0, 200);

  let source;
  try {
    source = ref ? await dbGetBranchConfigSource(ref) : undefined;
  } catch (err: any) {
    console.error('[config] lookup failed:', err?.message || err);
    return res.status(500).json({ ok: false, error: 'Could not load store config' });
  }

  if (source === null) {
    return res.status(404).json({ ok: false, code: 'BRANCH_NOT_FOUND', error: 'Store not found' });
  }

  const resolved = resolveConfig(
    source
      ? {
          orgSettings: source.org.settings,
          orgBranding: source.org.branding,
          branchSettings: source.branch.settings,
        }
      : {}
  );
  if (resolved.problems.length > 0) {
    // Key names only; values are never logged.
    console.warn(
      `[config] ignored settings for branch ${source?.branch.id}:`,
      resolved.problems.map((p) => `${p.source}:${p.key} (${p.reason})`).join(', ')
    );
  }

  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=60');
  return res.status(200).json({
    ok: true,
    org: source ? { id: source.org.id, slug: source.org.slug, name: source.org.name } : null,
    branch: source
      ? { id: source.branch.id, code: source.branch.code, name: source.branch.name, shortName: source.branch.shortName }
      : null,
    config: resolved.config,
    branchEditable: resolved.branchEditable,
  });
}
