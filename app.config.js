/**
 * One codebase, two apps. The shopper app is app.json as it is; building with
 * EXPO_PUBLIC_APP_VARIANT=staff makes "ExpressCart Staff" instead: its own
 * name, identifiers and screens (apps/staff/app), served on the web under
 * /staff. The two never share screens or a saved sign-in.
 */
module.exports = ({ config }) => {
  if (process.env.EXPO_PUBLIC_APP_VARIANT !== 'staff') return config;
  return {
    ...config,
    name: 'ExpressCart Staff',
    slug: 'expresscart-staff',
    scheme: 'expresscart-staff',
    ios: { ...config.ios, bundleIdentifier: 'in.expresscart.staff' },
    android: { ...config.android, package: 'in.expresscart.staff' },
    plugins: (config.plugins || []).map((p) =>
      p === 'expo-router' ? ['expo-router', { root: './apps/staff/app' }] : p
    ),
    experiments: { ...config.experiments, baseUrl: '/staff' },
  };
};
