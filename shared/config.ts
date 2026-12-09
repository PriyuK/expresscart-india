/**
 * Per-store feature config (BUILD_PLAN §4), shared by the backend and the apps.
 *
 * Resolution: platform defaults → organization.settings → branch.settings.
 * A branch may only override keys the organization (or, by default, the
 * platform) marks as branch-editable. Unknown keys and invalid values are
 * dropped and reported, never applied.
 *
 * Defaults mirror how the pilot behaves today, so turning a feature on or off
 * by config later never changes a live store by surprise.
 */
import { z } from 'zod';

const percent01 = z.number().min(0).max(1);
const paise = z.number().int().min(0);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** Every configurable key, with its validator and platform default. */
export const CONFIG_KEYS = {
  'modules.familyMode': { schema: z.boolean(), default: true },
  'modules.counterHandoff': { schema: z.boolean(), default: true },
  'modules.weightCheck': { schema: z.boolean(), default: false },
  'modules.cartWatchHints': { schema: z.boolean(), default: true },
  'modules.trustScoring': { schema: z.boolean(), default: true },
  'modules.floorTasks': { schema: z.boolean(), default: true },
  'audit.randomRate': { schema: percent01, default: 0.1 },
  'audit.highValuePaise': { schema: paise, default: 30000 },
  'exitPass.expiryMinutes': { schema: z.number().int().min(5).max(240), default: 45 },
  // Products with tracked stock and no reorder level of their own get a restock task at or below this
  'floor.restockAtOrBelow': { schema: z.number().int().min(0).max(100000), default: 5 },
  'checkout.maxItemsSelfCheckout': { schema: z.number().int().min(1).max(1000), default: 200 },
  'checkout.minOrderPaise': { schema: z.number().int().min(100), default: 100 },
  'checkout.counterBelowTrust': { schema: z.number().int().min(0).max(100), default: 40 },
  'checkout.blockedCategories': { schema: z.array(z.string().trim().min(1).max(60)).max(50), default: [] as string[] },
  'payments.methods': {
    schema: z.array(z.enum(['UPI', 'CARD', 'NETBANKING', 'WALLET'])).min(1),
    default: ['UPI', 'CARD'] as ('UPI' | 'CARD' | 'NETBANKING' | 'WALLET')[],
  },
} as const;

export type ConfigKey = keyof typeof CONFIG_KEYS;

/** Keys a branch manager may change unless the organization says otherwise. */
export const DEFAULT_BRANCH_EDITABLE: ConfigKey[] = [
  'modules.weightCheck',
  'modules.floorTasks',
  'floor.restockAtOrBelow',
  'audit.randomRate',
  'audit.highValuePaise',
  'exitPass.expiryMinutes',
  'checkout.maxItemsSelfCheckout',
];

export const brandingSchema = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
  logoUrl: z.string().url().max(500).refine((u) => u.startsWith('https://'), 'must be https').optional(),
  primaryColor: hexColor.optional(),
  accentColor: hexColor.optional(),
});
export type Branding = z.infer<typeof brandingSchema>;

export interface StoreConfig {
  modules: {
    familyMode: boolean;
    counterHandoff: boolean;
    weightCheck: boolean;
    cartWatchHints: boolean;
    trustScoring: boolean;
    floorTasks: boolean;
  };
  audit: { randomRate: number; highValuePaise: number };
  exitPass: { expiryMinutes: number };
  floor: { restockAtOrBelow: number };
  checkout: {
    maxItemsSelfCheckout: number;
    minOrderPaise: number;
    counterBelowTrust: number;
    blockedCategories: string[];
  };
  payments: { methods: ('UPI' | 'CARD' | 'NETBANKING' | 'WALLET')[] };
  branding: Branding;
}

export type ModuleName = keyof StoreConfig['modules'];

export interface ConfigProblem {
  source: 'organization' | 'branch';
  key: string;
  reason: 'unknown key' | 'invalid value' | 'not branch-editable';
}

export interface ResolvedConfig {
  config: StoreConfig;
  /** Keys a branch may change, for the manager settings screen. */
  branchEditable: ConfigKey[];
  problems: ConfigProblem[];
}

/** { modules: { familyMode: true } } → { 'modules.familyMode': true }. Arrays are leaves. */
function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      flatten(v, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (prefix) {
    out[prefix] = value;
  }
  return out;
}

function setPath(target: Record<string, any>, path: string, value: unknown): void {
  const parts = path.split('.');
  let node = target;
  for (const p of parts.slice(0, -1)) node = node[p] ??= {};
  node[parts[parts.length - 1]] = value;
}

function isConfigKey(key: string): key is ConfigKey {
  return Object.prototype.hasOwnProperty.call(CONFIG_KEYS, key);
}

export function defaultConfig(): StoreConfig {
  const out: Record<string, any> = {};
  for (const [key, def] of Object.entries(CONFIG_KEYS)) {
    setPath(out, key, Array.isArray(def.default) ? [...def.default] : def.default);
  }
  out.branding = {};
  return out as StoreConfig;
}

export function resolveConfig(input: {
  orgSettings?: unknown;
  orgBranding?: unknown;
  branchSettings?: unknown;
} = {}): ResolvedConfig {
  const config = defaultConfig() as unknown as Record<string, any>;
  const problems: ConfigProblem[] = [];

  const orgSettings = { ...((input.orgSettings as Record<string, unknown>) || {}) };
  const rawEditable = orgSettings.branchEditable;
  delete orgSettings.branchEditable;

  let branchEditable: ConfigKey[] = DEFAULT_BRANCH_EDITABLE;
  if (rawEditable !== undefined) {
    if (Array.isArray(rawEditable)) {
      branchEditable = rawEditable.filter((k): k is ConfigKey => typeof k === 'string' && isConfigKey(k));
    } else {
      problems.push({ source: 'organization', key: 'branchEditable', reason: 'invalid value' });
    }
  }

  const apply = (source: ConfigProblem['source'], settings: unknown, allowed?: ConfigKey[]) => {
    for (const [key, value] of Object.entries(flatten(settings))) {
      if (!isConfigKey(key)) {
        problems.push({ source, key, reason: 'unknown key' });
      } else if (allowed && !allowed.includes(key)) {
        problems.push({ source, key, reason: 'not branch-editable' });
      } else {
        const parsed = CONFIG_KEYS[key].schema.safeParse(value);
        if (parsed.success) setPath(config, key, parsed.data);
        else problems.push({ source, key, reason: 'invalid value' });
      }
    }
  };
  apply('organization', orgSettings);
  apply('branch', input.branchSettings, branchEditable);

  const branding = brandingSchema.safeParse(input.orgBranding ?? {});
  if (branding.success) {
    config.branding = branding.data;
  } else {
    // Keep the valid fields; report the rest.
    const partial: Record<string, unknown> = {};
    for (const [k, v] of Object.entries((input.orgBranding as Record<string, unknown>) || {})) {
      const field = (brandingSchema.shape as Record<string, z.ZodTypeAny>)[k];
      if (field && field.safeParse(v).success) partial[k] = v;
      else problems.push({ source: 'organization', key: `branding.${k}`, reason: field ? 'invalid value' : 'unknown key' });
    }
    config.branding = partial;
  }

  return { config: config as StoreConfig, branchEditable: [...branchEditable], problems };
}
