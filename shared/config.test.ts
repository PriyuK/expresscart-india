import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS, DEFAULT_BRANCH_EDITABLE, defaultConfig, resolveConfig } from './config';

describe('store config', () => {
  it('defaults match how the pilot behaves today', () => {
    const c = defaultConfig();
    expect(c.exitPass.expiryMinutes).toBe(45);
    expect(c.checkout.counterBelowTrust).toBe(40);
    expect(c.audit.highValuePaise).toBe(30000);
    expect(c.modules.familyMode).toBe(true);
    expect(c.modules.counterHandoff).toBe(true);
    expect(c.payments.methods).toEqual(['UPI', 'CARD']);
    expect(c.branding).toEqual({});
  });

  it('every default passes its own validator', () => {
    for (const [key, def] of Object.entries(CONFIG_KEYS)) {
      expect(def.schema.safeParse(def.default).success, key).toBe(true);
    }
    for (const key of DEFAULT_BRANCH_EDITABLE) expect(CONFIG_KEYS).toHaveProperty([key]);
  });

  it('applies organization then branch settings', () => {
    const r = resolveConfig({
      orgSettings: { modules: { familyMode: false }, exitPass: { expiryMinutes: 30 } },
      branchSettings: { exitPass: { expiryMinutes: 20 } },
    });
    expect(r.config.modules.familyMode).toBe(false);
    expect(r.config.exitPass.expiryMinutes).toBe(20);
    expect(r.problems).toEqual([]);
  });

  it('accepts flat dotted keys too', () => {
    const r = resolveConfig({ orgSettings: { 'audit.randomRate': 0.25 } });
    expect(r.config.audit.randomRate).toBe(0.25);
  });

  it('ignores branch changes to keys that are not branch-editable', () => {
    const r = resolveConfig({ branchSettings: { modules: { familyMode: false }, checkout: { counterBelowTrust: 0 } } });
    expect(r.config.modules.familyMode).toBe(true);
    expect(r.config.checkout.counterBelowTrust).toBe(40);
    expect(r.problems.map((p) => p.key).sort()).toEqual(['checkout.counterBelowTrust', 'modules.familyMode']);
    expect(r.problems.every((p) => p.reason === 'not branch-editable')).toBe(true);
  });

  it('lets the organization choose what branches may edit', () => {
    const r = resolveConfig({
      orgSettings: { branchEditable: ['modules.familyMode', 'not.a.key'] },
      branchSettings: { modules: { familyMode: false }, exitPass: { expiryMinutes: 20 } },
    });
    expect(r.branchEditable).toEqual(['modules.familyMode']);
    expect(r.config.modules.familyMode).toBe(false);
    expect(r.config.exitPass.expiryMinutes).toBe(45);
  });

  it('drops invalid values and unknown keys instead of applying them', () => {
    const r = resolveConfig({
      orgSettings: {
        exitPass: { expiryMinutes: 0 },
        audit: { randomRate: 2 },
        payments: { methods: ['BITCOIN'] },
        modules: { familyMode: 'yes' },
        surprise: true,
      },
    });
    expect(r.config).toEqual(defaultConfig());
    expect(r.problems.map((p) => `${p.key}:${p.reason}`).sort()).toEqual([
      'audit.randomRate:invalid value',
      'exitPass.expiryMinutes:invalid value',
      'modules.familyMode:invalid value',
      'payments.methods:invalid value',
      'surprise:unknown key',
    ]);
  });

  it('keeps valid branding fields and drops the rest', () => {
    const r = resolveConfig({
      orgBranding: { displayName: 'DMart', primaryColor: '#1A7F3C', logoUrl: 'http://insecure.example/logo.png', x: 1 },
    });
    expect(r.config.branding).toEqual({ displayName: 'DMart', primaryColor: '#1A7F3C' });
    expect(r.problems.map((p) => p.key).sort()).toEqual(['branding.logoUrl', 'branding.x']);
  });

  it('does not share default arrays between results', () => {
    const a = resolveConfig();
    a.config.payments.methods.push('WALLET');
    expect(resolveConfig().config.payments.methods).toEqual(['UPI', 'CARD']);
  });
});
