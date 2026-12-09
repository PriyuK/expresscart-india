import { signSessionToken } from '../lib/auth';

export interface FakeResponse {
  statusCode: number;
  payload: any;
  headers: Record<string, string>;
}

/** Calls a Vercel-style handler with a fake request/response pair. */
export async function callHandler(
  handler: (req: any, res: any) => unknown,
  options: {
    method?: string;
    body?: Record<string, any>;
    query?: Record<string, any>;
    token?: string;
    ip?: string;
  } = {}
): Promise<FakeResponse> {
  const headers: Record<string, string> = { 'x-real-ip': options.ip || '203.0.113.10' };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const req: any = {
    method: options.method || 'POST',
    headers,
    query: options.query || {},
    body: options.body || {},
  };
  const res: any = {
    statusCode: 0,
    payload: undefined,
    headers: {} as Record<string, string>,
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.payload = payload;
      return res;
    },
    send(payload: unknown) {
      res.payload = payload;
      return res;
    },
    end: () => res,
  };
  await handler(req, res);
  return res;
}

export const shopperToken = (phone: string, name = 'Test Shopper') =>
  signSessionToken({ role: 'SHOPPER', phone, name });

export const staffToken = (options: { employeeId: string; isManager?: boolean; store?: string; phone?: string }) =>
  signSessionToken({
    role: 'STORE_STAFF',
    phone: options.phone || '9820099100',
    name: 'Staff',
    employeeId: options.employeeId,
    assignedStore: options.store || 'Reliance/DMart Express Pilot - Store #01',
    isManager: Boolean(options.isManager),
  });
