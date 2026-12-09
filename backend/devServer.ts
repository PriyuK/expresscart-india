/**
 * Local development server.
 *
 * Runs the SAME handlers that Vercel deploys (backend/api/*), behind a small
 * Vercel-style req/res adapter, so there is only one backend implementation.
 *
 *   npm run api            -> http://localhost:4000
 */
import http from 'node:http';
import { URL } from 'node:url';

import auth from './api/auth';
import catalog from './api/catalog';
import checkoutPage from './api/checkout-page';
import createOrder from './api/create-order';
import family from './api/family';
import health from './api/health';
import orderStatus from './api/order-status/[order_id]';
import orders from './api/orders';
import razorpayWebhook from './api/razorpay-webhook';
import verifyPayment from './api/verify-payment';

type Handler = (req: any, res: any) => unknown;

const ROUTES: Record<string, Handler> = {
  '/api/auth': auth,
  '/api/catalog': catalog,
  '/api/checkout-page': checkoutPage,
  '/api/create-order': createOrder,
  '/api/family': family,
  '/api/health': health,
  '/api/orders': orders,
  '/api/razorpay-webhook': razorpayWebhook,
  '/api/verify-payment': verifyPayment,
};

/** Routes that verify signatures over the exact raw body. */
const RAW_BODY_ROUTES = new Set(['/api/razorpay-webhook']);

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function resolveRoute(pathname: string): { handler: Handler; params: Record<string, string> } | null {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/') return { handler: health, params: {} };
  if (ROUTES[clean]) return { handler: ROUTES[clean], params: {} };
  const statusMatch = clean.match(/^\/api\/order-status\/([^/]+)$/);
  if (statusMatch) {
    return { handler: orderStatus, params: { order_id: decodeURIComponent(statusMatch[1]) } };
  }
  return null;
}

/** Adds the Vercel response helpers the handlers use: status(), json(), send(). */
function adaptResponse(res: http.ServerResponse) {
  const vres = res as http.ServerResponse & {
    status: (code: number) => typeof vres;
    json: (body: unknown) => typeof vres;
    send: (body: unknown) => typeof vres;
  };
  vres.status = (code: number) => {
    res.statusCode = code;
    return vres;
  };
  vres.json = (body: unknown) => {
    if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
    return vres;
  };
  vres.send = (body: unknown) => {
    if (typeof body === 'object' && body !== null && !Buffer.isBuffer(body)) return vres.json(body);
    res.end(body as any);
    return vres;
  };
  return vres;
}

const port = Number(process.env.PORT || 4000);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${port}`);
  const route = resolveRoute(url.pathname);
  const vres = adaptResponse(res);

  if (!route) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return vres.status(404).json({ ok: false, error: `No route for ${url.pathname}` });
  }

  try {
    const raw = req.method === 'GET' || req.method === 'HEAD' ? '' : await readBody(req);
    let body: unknown = undefined;
    if (raw) {
      if (RAW_BODY_ROUTES.has(url.pathname)) {
        body = raw;
      } else {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
    }

    const vreq = req as any;
    vreq.query = { ...Object.fromEntries(url.searchParams), ...route.params };
    vreq.body = body;

    await route.handler(vreq, vres);
  } catch (err: any) {
    console.error(`[dev-server] ${req.method} ${url.pathname} failed:`, err);
    if (!res.headersSent) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      vres.status(500).json({ ok: false, error: err?.message || 'Internal server error' });
    } else {
      res.end();
    }
  }
});

server.listen(port, () => {
  console.log(`ExpressCart API (dev) listening on http://localhost:${port}`);
});
