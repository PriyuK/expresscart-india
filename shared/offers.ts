/**
 * Offers engine, shared by the backend (the real bill) and the apps (live
 * preview). All amounts are in paise. The server result always wins.
 *
 * Item offers (PERCENT_OFF, FLAT_OFF, BUY_X_GET_Y, BUY_N_PERCENT_OFF) apply to
 * one cart line. COMBO and BASKET apply to the whole cart, after item offers.
 *
 * Stacking: offers are tried in priority order (highest first). The first one
 * that gives a discount always applies; a later one is added only if it and
 * every offer already applied are `stackable`. A line or cart never goes below
 * zero.
 */
import { formatINR, type Paise } from './money';

export type OfferRule =
  /** `percentOff`% off every unit. */
  | { type: 'PERCENT_OFF'; percentOff: number }
  /** Fixed amount off every unit (capped at the unit price). */
  | { type: 'FLAT_OFF'; amountPaise: Paise }
  /** For every `buyQty` bought, `getQty` more at `getPercentOff`% off (100 = free). */
  | { type: 'BUY_X_GET_Y'; buyQty: number; getQty: number; getPercentOff: number }
  /** `percentOff`% off the whole line once at least `minQty` units are in the cart. */
  | { type: 'BUY_N_PERCENT_OFF'; minQty: number; percentOff: number }
  /** A set of items (each with a quantity) sold together for `comboPricePaise`. */
  | { type: 'COMBO'; items: { barcode: string; qty: number }[]; comboPricePaise: Paise }
  /** Once the basket reaches `minBasketPaise`, a percentage or fixed amount off it. */
  | {
      type: 'BASKET';
      minBasketPaise: Paise;
      percentOff?: number;
      amountOffPaise?: Paise;
      maxDiscountPaise?: Paise;
    };

export type OfferType = OfferRule['type'];

export interface OfferDefinition {
  id: string;
  name: string;
  rule: OfferRule;
  /** Barcodes an item offer applies to. Ignored by COMBO and BASKET. */
  barcodes?: string[];
  priority?: number;
  stackable?: boolean;
  isActive?: boolean;
  /** ISO timestamps; the offer is live from `startsAt` until before `endsAt`. */
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface OfferCartLine {
  barcode: string;
  unitPricePaise: Paise;
  quantity: number;
}

export interface AppliedOffer {
  offerId: string;
  name: string;
  discountPaise: Paise;
  /** Shopper-facing text, e.g. "10% deal applied (-₹12)". */
  text: string;
}

export interface LineResult {
  barcode: string;
  grossPaise: Paise;
  discountPaise: Paise;
  netPaise: Paise;
  applied: AppliedOffer[];
  /** e.g. "Add 1 more to get it free". At most one per line. */
  upsellHint: string | null;
}

export interface CartOffersResult {
  lines: LineResult[];
  /** COMBO and BASKET discounts. */
  cartOffers: AppliedOffer[];
  grossPaise: Paise;
  itemDiscountPaise: Paise;
  cartDiscountPaise: Paise;
  totalDiscountPaise: Paise;
  netPaise: Paise;
}

/**
 * RUPEE: every discount is rounded to the nearest whole rupee. This matches
 * the bills issued so far, so it is the default until prices move to paise.
 * PAISE: rounded to the nearest paisa.
 */
export type DiscountRounding = 'RUPEE' | 'PAISE';

export interface OfferOptions {
  now?: Date;
  rounding?: DiscountRounding;
}

const ITEM_TYPES: ReadonlySet<OfferType> = new Set([
  'PERCENT_OFF',
  'FLAT_OFF',
  'BUY_X_GET_Y',
  'BUY_N_PERCENT_OFF',
]);

export function isItemOffer(offer: OfferDefinition): boolean {
  return ITEM_TYPES.has(offer.rule.type);
}

export function isOfferLive(offer: OfferDefinition, now: Date = new Date()): boolean {
  if (offer.isActive === false) return false;
  const t = now.getTime();
  if (offer.startsAt && t < Date.parse(offer.startsAt)) return false;
  if (offer.endsAt && t >= Date.parse(offer.endsAt)) return false;
  return true;
}

/** Rounds an exact discount, given as `numerator / denominator` paise, without float drift. */
function roundDiscount(numerator: number, denominator: number, rounding: DiscountRounding): Paise {
  const unit = rounding === 'RUPEE' ? 100 : 1;
  const d = denominator * unit;
  // Half rounds up, as Math.round does for the positive values used here.
  return Math.floor((2 * numerator + d) / (2 * d)) * unit;
}

function validQty(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function clampPercent(p: unknown): number {
  return typeof p === 'number' && Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : 0;
}

/** Discount (before stacking caps) that one item offer gives one line. */
function itemDiscount(rule: OfferRule, line: OfferCartLine, rounding: DiscountRounding): Paise {
  const qty = validQty(line.quantity);
  const price = Math.max(0, Math.round(line.unitPricePaise));
  if (!qty || !price) return 0;
  switch (rule.type) {
    case 'PERCENT_OFF':
      return roundDiscount(price * qty * clampPercent(rule.percentOff), 100, rounding);
    case 'FLAT_OFF':
      return Math.min(price, Math.max(0, Math.round(rule.amountPaise))) * qty;
    case 'BUY_X_GET_Y': {
      const buy = validQty(rule.buyQty);
      const get = validQty(rule.getQty);
      if (!buy || !get) return 0;
      const group = buy + get;
      const discountedUnits =
        Math.floor(qty / group) * get + Math.max(0, (qty % group) - buy);
      const pct = clampPercent(rule.getPercentOff);
      // Free units are discounted at their exact price, never rounded.
      if (pct === 100) return price * discountedUnits;
      return roundDiscount(price * discountedUnits * pct, 100, rounding);
    }
    case 'BUY_N_PERCENT_OFF':
      if (qty < validQty(rule.minQty)) return 0;
      return roundDiscount(price * qty * clampPercent(rule.percentOff), 100, rounding);
    default:
      return 0;
  }
}

function appliedText(rule: OfferRule, discountPaise: Paise, fallbackName: string): string {
  const amount = `(-${formatINR(discountPaise)})`;
  switch (rule.type) {
    case 'BUY_X_GET_Y':
      if (rule.getPercentOff >= 100) {
        return `Buy ${rule.buyQty} get ${rule.getQty} free applied ${amount}`;
      }
      return `Buy ${rule.buyQty} get ${rule.getQty} at ${rule.getPercentOff}% off applied ${amount}`;
    case 'BUY_N_PERCENT_OFF':
    case 'PERCENT_OFF':
      return `${rule.percentOff}% deal applied ${amount}`;
    default:
      return `${fallbackName} applied ${amount}`;
  }
}

function upsellFor(rule: OfferRule, quantity: number): string | null {
  const qty = validQty(quantity);
  if (!qty) return null;
  if (rule.type === 'BUY_X_GET_Y') {
    const buy = validQty(rule.buyQty);
    const get = validQty(rule.getQty);
    if (!buy || !get) return null;
    const remainder = qty % (buy + get);
    if (remainder < buy) return null;
    const missing = buy + get - remainder;
    const reward = rule.getPercentOff >= 100 ? 'free' : `${rule.getPercentOff}% off`;
    return `Add ${missing} more to get ${get === 1 ? 'it' : get} ${reward}`;
  }
  if (rule.type === 'BUY_N_PERCENT_OFF') {
    const min = validQty(rule.minQty);
    if (qty >= min) return null;
    return `Add ${min - qty} more to save ${rule.percentOff}%`;
  }
  return null;
}

function byPriority(a: OfferDefinition, b: OfferDefinition): number {
  return (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id);
}

/** Applies the given item offers to one line. Offers are assumed to cover this line. */
export function evaluateLineOffers(
  line: OfferCartLine,
  offers: OfferDefinition[],
  options: OfferOptions = {}
): LineResult {
  const rounding = options.rounding ?? 'RUPEE';
  const now = options.now ?? new Date();
  const grossPaise = Math.max(0, Math.round(line.unitPricePaise)) * validQty(line.quantity);
  const candidates = offers.filter((o) => isItemOffer(o) && isOfferLive(o, now)).sort(byPriority);

  const applied: OfferDefinition[] = [];
  const appliedOffers: AppliedOffer[] = [];
  let discountPaise = 0;

  for (const offer of candidates) {
    const raw = itemDiscount(offer.rule, line, rounding);
    if (raw <= 0) continue;
    const canStack = applied.length === 0 || (offer.stackable === true && applied.every((a) => a.stackable === true));
    if (!canStack) continue;
    const take = Math.min(raw, grossPaise - discountPaise);
    if (take <= 0) break;
    discountPaise += take;
    applied.push(offer);
    appliedOffers.push({ offerId: offer.id, name: offer.name, discountPaise: take, text: appliedText(offer.rule, take, offer.name) });
  }
  // Hint from the main applied offer (e.g. odd BOGO count), else the top candidate.
  const hintOffer = applied[0] ?? candidates[0];
  const upsellHint = hintOffer ? upsellFor(hintOffer.rule, line.quantity) : null;

  return { barcode: line.barcode, grossPaise, discountPaise, netPaise: grossPaise - discountPaise, applied: appliedOffers, upsellHint };
}


/**
 * Prices a whole cart: item offers per line (matched by `barcodes`), then
 * COMBO, then BASKET on what is left.
 */
export function evaluateCartOffers(
  lines: OfferCartLine[],
  offers: OfferDefinition[],
  options: OfferOptions = {}
): CartOffersResult {
  const rounding = options.rounding ?? 'RUPEE';
  const now = options.now ?? new Date();
  const live = offers.filter((o) => isOfferLive(o, now));
  const itemOffers = live.filter(isItemOffer);

  const lineResults = lines.map((line) =>
    evaluateLineOffers(
      line,
      itemOffers.filter((o) => o.barcodes?.includes(line.barcode)),
      { now, rounding }
    )
  );
  const grossPaise = lineResults.reduce((s, l) => s + l.grossPaise, 0);
  const itemDiscountPaise = lineResults.reduce((s, l) => s + l.discountPaise, 0);

  const cartOffers: AppliedOffer[] = [];
  let remaining = grossPaise - itemDiscountPaise;

  // COMBO: only lines with no item discount (or stackable combos) take part.
  for (const offer of live.filter((o) => o.rule.type === 'COMBO').sort(byPriority)) {
    const rule = offer.rule as Extract<OfferRule, { type: 'COMBO' }>;
    if (!rule.items?.length) continue;
    let sets = Infinity;
    let setPrice = 0;
    for (const item of rule.items) {
      const need = validQty(item.qty);
      const line = lineResults.find((l) => l.barcode === item.barcode);
      const source = lines.find((l) => l.barcode === item.barcode);
      if (!need || !line || !source || (line.discountPaise > 0 && !offer.stackable)) {
        sets = 0;
        break;
      }
      sets = Math.min(sets, Math.floor(validQty(source.quantity) / need));
      setPrice += Math.round(source.unitPricePaise) * need;
    }
    const perSet = setPrice - Math.max(0, Math.round(rule.comboPricePaise));
    if (!sets || sets === Infinity || perSet <= 0) continue;
    const take = Math.min(sets * perSet, remaining);
    if (take <= 0) continue;
    remaining -= take;
    cartOffers.push({ offerId: offer.id, name: offer.name, discountPaise: take, text: `${offer.name} applied (-${formatINR(take)})` });
  }

  // BASKET: best single basket offer on the remaining amount.
  let bestBasket: AppliedOffer | null = null;
  for (const offer of live.filter((o) => o.rule.type === 'BASKET').sort(byPriority)) {
    const rule = offer.rule as Extract<OfferRule, { type: 'BASKET' }>;
    if (remaining < Math.max(0, rule.minBasketPaise || 0)) continue;
    let d = 0;
    if (rule.percentOff) d = roundDiscount(remaining * clampPercent(rule.percentOff), 100, rounding);
    else if (rule.amountOffPaise) d = Math.max(0, Math.round(rule.amountOffPaise));
    if (rule.maxDiscountPaise != null) d = Math.min(d, Math.max(0, rule.maxDiscountPaise));
    d = Math.min(d, remaining);
    if (d > 0 && (!bestBasket || d > bestBasket.discountPaise)) {
      bestBasket = { offerId: offer.id, name: offer.name, discountPaise: d, text: `${offer.name} applied (-${formatINR(d)})` };
    }
  }
  if (bestBasket) {
    remaining -= bestBasket.discountPaise;
    cartOffers.push(bestBasket);
  }

  const cartDiscountPaise = cartOffers.reduce((s, o) => s + o.discountPaise, 0);
  return {
    lines: lineResults,
    cartOffers,
    grossPaise,
    itemDiscountPaise,
    cartDiscountPaise,
    totalDiscountPaise: itemDiscountPaise + cartDiscountPaise,
    netPaise: grossPaise - itemDiscountPaise - cartDiscountPaise,
  };
}

// ---------------------------------------------------------------------------
// Legacy adapter: the per-product `offerType` used by the current catalogue.
// Same rules as migration 003 (LEGACY-* offers).
// ---------------------------------------------------------------------------

export type LegacyOfferType = 'NONE' | 'BOGO' | 'BUY_2_EXTRA_10_OFF' | 'BUY_3_GET_15_OFF';

const LEGACY_OFFERS: Record<Exclude<LegacyOfferType, 'NONE'>, OfferDefinition> = {
  BOGO: {
    id: 'LEGACY-BOGO',
    name: 'Buy 1 get 1 free',
    rule: { type: 'BUY_X_GET_Y', buyQty: 1, getQty: 1, getPercentOff: 100 },
  },
  BUY_2_EXTRA_10_OFF: {
    id: 'LEGACY-BUY_2_EXTRA_10_OFF',
    name: 'Buy 2+ get 10% off',
    rule: { type: 'BUY_N_PERCENT_OFF', minQty: 2, percentOff: 10 },
  },
  BUY_3_GET_15_OFF: {
    id: 'LEGACY-BUY_3_GET_15_OFF',
    name: 'Buy 3+ get 15% off',
    rule: { type: 'BUY_N_PERCENT_OFF', minQty: 3, percentOff: 15 },
  },
};

export function legacyOfferDefinition(offerType: string | null | undefined): OfferDefinition | null {
  if (!offerType || offerType === 'NONE') return null;
  return LEGACY_OFFERS[offerType as Exclude<LegacyOfferType, 'NONE'>] ?? null;
}

/** One line priced with its legacy `offerType`. */
export function evaluateLegacyLine(
  unitPricePaise: Paise,
  quantity: number,
  offerType: string | null | undefined,
  options: OfferOptions = {}
): LineResult {
  const offer = legacyOfferDefinition(offerType);
  return evaluateLineOffers({ barcode: '', unitPricePaise, quantity }, offer ? [offer] : [], options);
}
