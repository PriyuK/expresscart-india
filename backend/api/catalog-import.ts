/**
 * Catalogue file import for a manager's own store (Phase 3a).
 *
 * POST { action: 'preview', fileName, contentBase64 | csvText, mapping?, replaceAll? }
 *      → what would change; nothing is written to the catalogue
 * POST { action: 'apply', jobId }      → apply a preview (all-or-nothing)
 * POST { action: 'rollback', jobId }   → undo the store's most recent import
 * GET  ?jobId=…                        → one import, with its changes and errors
 * GET                                  → the store's recent imports
 */
import {
  dbApplyImportJob,
  dbGetImportJob,
  dbGetImportMapping,
  dbListImportJobs,
  dbResolveBranch,
  dbRollbackImportJob,
  dbSaveImportMapping,
  dbWriteAudit,
  ImportJobError,
  ImportJobRow,
} from '../db/database';
import { MANAGER_ROLES, requireRole } from '../lib/auth';
import { ImportInputError, previewImport } from '../lib/catalogImport';
import { clientIp } from '../lib/rateLimit';

const STATUS_FOR: Record<ImportJobError['code'], number> = {
  NOT_FOUND: 404,
  NOT_PREVIEW: 409,
  EXPIRED: 410,
  NOT_APPLIED: 409,
  NOT_LATEST: 409,
};

/** A job as the app sees it: no payload, no snapshot. */
function publicJob(job: ImportJobRow, withDetail = false) {
  const { diffSummary, errors, ...rest } = job;
  const { changes, ...counts } = diffSummary || {};
  return withDetail ? { ...rest, summary: counts, changes: changes || [], errors } : { ...rest, summary: counts };
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const session = requireRole(req, res, MANAGER_ROLES, 'Only a store manager can import the product list.');
  if (!session) return;
  const branch = await dbResolveBranch(session.branchId || session.assignedStore);
  if (branch === undefined) {
    return res.status(503).json({
      ok: false,
      code: 'MULTISTORE_REQUIRED',
      error: 'File imports need the multi-store database. Run "npm run db:migrate" first.',
    });
  }
  if (branch === null) {
    return res.status(409).json({ ok: false, code: 'NO_BRANCH', error: 'Your account is not linked to a store.' });
  }

  const loadOwnJob = async (id: unknown) => {
    const job = await dbGetImportJob(String(id || ''));
    return job && job.branchId === branch.id ? job : null;
  };

  if (req.method === 'GET') {
    if (req.query?.jobId) {
      const job = await loadOwnJob(req.query.jobId);
      if (!job) return res.status(404).json({ ok: false, error: 'Import not found.' });
      return res.status(200).json({ ok: true, job: publicJob(job, true) });
    }
    const [jobs, mapping] = await Promise.all([dbListImportJobs(branch.id), dbGetImportMapping(branch.orgId)]);
    return res.status(200).json({ ok: true, branch: branch.name, savedMapping: mapping, jobs: jobs.map((j) => publicJob(j)) });
  }

  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const audit = (action: string, entityId: string, after: unknown) =>
    dbWriteAudit({
      orgId: session.orgId,
      branchId: branch.id,
      actorType: 'STAFF',
      actorId: session.employeeId,
      action,
      entity: 'import_job',
      entityId,
      after,
      ip: clientIp(req),
    });

  try {
    if (body.action === 'preview') {
      const result = await previewImport({
        branch,
        createdBy: session.staffId ?? null,
        fileName: body.fileName,
        contentBase64: body.contentBase64,
        csvText: body.csvText,
        mapping: body.mapping,
        replaceAll: body.replaceAll,
      });
      return res.status(200).json({
        ok: true,
        jobId: result.job.id,
        branch: branch.name,
        headers: result.headers,
        mapping: result.mapping,
        summary: result.summary,
        changes: result.changes,
        errors: result.errors,
      });
    }

    if (body.action === 'apply') {
      const job = await loadOwnJob(body.jobId);
      if (!job) return res.status(404).json({ ok: false, error: 'Import not found.' });
      const result = await dbApplyImportJob(job.id);
      // A mapping the manager chose becomes the chain's default for next time
      if (job.mapping) await dbSaveImportMapping(branch.orgId, job.mapping);
      await audit('CATALOG_IMPORT_APPLY', job.id, {
        file: job.fileName,
        replaceAll: job.replaceAll,
        ...(job.diffSummary ? { ...job.diffSummary, changes: undefined } : {}),
        result,
      });
      return res.status(200).json({ ok: true, result });
    }

    if (body.action === 'rollback') {
      const job = await loadOwnJob(body.jobId);
      if (!job) return res.status(404).json({ ok: false, error: 'Import not found.' });
      const result = await dbRollbackImportJob(job.id);
      await audit('CATALOG_IMPORT_ROLLBACK', job.id, { file: job.fileName, result });
      return res.status(200).json({ ok: true, result });
    }
  } catch (err) {
    if (err instanceof ImportInputError) {
      return res.status(400).json({ ok: false, code: 'INVALID_FILE', error: err.message, ...err.extra });
    }
    if (err instanceof ImportJobError) {
      return res.status(STATUS_FOR[err.code]).json({ ok: false, code: err.code, error: err.message });
    }
    throw err;
  }

  return res.status(400).json({ ok: false, error: 'Unknown action' });
}
