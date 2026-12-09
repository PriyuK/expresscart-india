/** Runs the staff app locally (works on Windows too): npm run web:staff */
import { spawnSync } from 'node:child_process';

const r = spawnSync('npx', ['expo', 'start', '--web', '--clear', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, EXPO_PUBLIC_APP_VARIANT: 'staff' },
});
process.exit(r.status ?? 1);
