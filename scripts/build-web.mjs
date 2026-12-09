/**
 * Builds both web apps into dist/:
 *   dist/        the shopper app (ExpressCart)
 *   dist/staff/  the staff app (ExpressCart Staff), served under /staff
 * The staff build clears Metro's cache so nothing from the shopper build
 * (screens, settings) carries over into it.
 */
import { spawnSync } from 'node:child_process';

function run(args, env = {}) {
  console.log(`\n> expo ${args.join(' ')}${env.EXPO_PUBLIC_APP_VARIANT ? '  (staff app)' : ''}`);
  const r = spawnSync('npx', ['expo', ...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run(['export', '--platform', 'web', '--output-dir', 'dist'], { EXPO_PUBLIC_APP_VARIANT: '' });
run(['export', '--platform', 'web', '--output-dir', 'dist/staff', '--clear'], { EXPO_PUBLIC_APP_VARIANT: 'staff' });

const patch = spawnSync(process.execPath, ['scripts/patch-web-html.mjs', 'dist', 'dist/staff'], { stdio: 'inherit' });
if (patch.status !== 0) process.exit(patch.status ?? 1);
