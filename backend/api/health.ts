import { getDatabaseHealth } from '../db/database';
import { readEnvFileVar } from '../lib/auth';
import { checkRequiredConfig, isDeployedEnv } from '../lib/runtimeConfig';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  // Report only which settings are missing or weak, never their values
  const configChecks = checkRequiredConfig((key) =>
    String(process.env[key] || readEnvFileVar(key) || '').trim()
  );
  const configProblems = configChecks
    .filter((c) => !c.ok)
    .map((c) => ({ key: c.key, problem: c.problem }));
  const deployed = isDeployedEnv();

  let dbStatus: unknown;
  let dbError: string | undefined;
  try {
    dbStatus = await getDatabaseHealth();
  } catch (err: any) {
    dbError = err?.message || 'Database unavailable';
  }

  const ok = !dbError && (!deployed || configProblems.length === 0);
  return res.status(ok ? 200 : 503).json({
    ok,
    service: 'ExpressCart India Backend API',
    environment: deployed ? 'deployed' : 'local',
    timestamp: new Date().toISOString(),
    config: { ok: configProblems.length === 0, problems: configProblems },
    database: dbError ? { connected: false, error: dbError } : dbStatus,
  });
}
