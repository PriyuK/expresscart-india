import { beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.fn();
vi.mock('../db/database', () => ({ dbGetBranchConfigSource: (ref: string) => lookup(ref) }));

import configHandler from '../api/config';
import { callHandler } from './helpers';

const SOURCE = {
  org: {
    id: 'org-1',
    slug: 'dmart',
    name: 'DMart',
    branding: { displayName: 'DMart', primaryColor: '#1A7F3C' },
    settings: { modules: { familyMode: false }, secretThing: 'x' },
  },
  branch: { id: 'br-1', code: 'PAREL', name: 'DMart Parel', shortName: 'Parel', settings: { exitPass: { expiryMinutes: 30 } } },
};

describe('GET /api/config', () => {
  beforeEach(() => lookup.mockReset());

  it('returns the resolved config and branding for a branch', async () => {
    lookup.mockResolvedValue(SOURCE);
    const r = await callHandler(configHandler, { method: 'GET', query: { branch: 'store-01' } });
    expect(lookup).toHaveBeenCalledWith('store-01');
    expect(r.statusCode).toBe(200);
    expect(r.payload.branch).toEqual({ id: 'br-1', code: 'PAREL', name: 'DMart Parel', shortName: 'Parel' });
    expect(r.payload.org).toEqual({ id: 'org-1', slug: 'dmart', name: 'DMart' });
    expect(r.payload.config.modules.familyMode).toBe(false);
    expect(r.payload.config.exitPass.expiryMinutes).toBe(30);
    expect(r.payload.config.branding).toEqual({ displayName: 'DMart', primaryColor: '#1A7F3C' });
    // Unknown keys are never echoed back
    expect(JSON.stringify(r.payload)).not.toContain('secretThing');
  });

  it('returns platform defaults without a branch, or when the tables are not there', async () => {
    let r = await callHandler(configHandler, { method: 'GET' });
    expect(r.statusCode).toBe(200);
    expect(r.payload.branch).toBeNull();
    expect(r.payload.config.exitPass.expiryMinutes).toBe(45);
    expect(lookup).not.toHaveBeenCalled();

    lookup.mockResolvedValue(undefined);
    r = await callHandler(configHandler, { method: 'GET', query: { branch: 'store-01' } });
    expect(r.statusCode).toBe(200);
    expect(r.payload.branch).toBeNull();
  });

  it('404s for an unknown branch', async () => {
    lookup.mockResolvedValue(null);
    const r = await callHandler(configHandler, { method: 'GET', query: { branch: 'nope' } });
    expect(r.statusCode).toBe(404);
    expect(r.payload.code).toBe('BRANCH_NOT_FOUND');
  });

  it('only allows GET', async () => {
    const r = await callHandler(configHandler, { method: 'POST' });
    expect(r.statusCode).toBe(405);
  });
});
