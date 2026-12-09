/**
 * Which app this bundle is: the shopper app ("customer", default) or the
 * staff app. Set at build time with EXPO_PUBLIC_APP_VARIANT=staff
 * (see app.config.js and scripts/build-web.mjs); Expo inlines it.
 */
export type AppVariant = 'customer' | 'staff';

export const APP_VARIANT: AppVariant = process.env.EXPO_PUBLIC_APP_VARIANT === 'staff' ? 'staff' : 'customer';
export const IS_STAFF_APP = APP_VARIANT === 'staff';
