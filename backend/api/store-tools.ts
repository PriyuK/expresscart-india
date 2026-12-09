/**
 * One Vercel function for the store tools, because the Hobby plan allows
 * at most 12 functions per deployment. vercel.json rewrites
 *   /api/catalog-import → /api/store-tools?tool=catalog-import
 *   /api/sales-export   → /api/store-tools?tool=sales-export
 *   /api/floor-tasks    → /api/store-tools?tool=floor-tasks
 * so the public URLs stay the same. Add later manager endpoints here too.
 */
import catalogImport from './catalog-import';
import salesExport from './sales-export';
import floorTasks from './floor-tasks';

const TOOLS: Record<string, (req: any, res: any) => unknown> = {
  'catalog-import': catalogImport,
  'sales-export': salesExport,
  'floor-tasks': floorTasks,
};

export default async function handler(req: any, res: any) {
  const tool = TOOLS[String(req.query?.tool || '')];
  if (!tool) return res.status(404).json({ ok: false, error: 'Not found' });
  return tool(req, res);
}
