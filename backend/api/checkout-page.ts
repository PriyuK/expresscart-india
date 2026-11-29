function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildRazorpayCheckoutHtml(params: {
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefillName: string;
  prefillContact: string;
  internalOrderId: string;
  redirectUri: string;
}): string {
  const safeConfig = JSON.stringify({
    key: params.keyId,
    order_id: params.orderId,
    amount: params.amount,
    currency: params.currency,
    name: params.name,
    description: params.description,
    prefill: {
      name: params.prefillName,
      contact: params.prefillContact,
    },
    notes: {
      order_id: params.internalOrderId,
    },
    theme: {
      color: '#042F2E',
    },
  });
  const safeRedirect = JSON.stringify(params.redirectUri);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtmlAttr(params.name)} — Razorpay Checkout</title>
  <style>
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #042F2E;
      color: #FFFFFF;
      display: flex;
      min-height: 100vh;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 24px;
    }
    .box { max-width: 340px; }
    .title { font-size: 18px; font-weight: 700; margin-bottom: 8px; }
    .sub { font-size: 14px; opacity: 0.82; }
  </style>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
</head>
<body>
  <div class="box">
    <div class="title">Opening Razorpay Checkout…</div>
    <div class="sub">Complete your payment securely and wait to be redirected back to ExpressCart.</div>
  </div>
  <script>
    (function() {
      var redirectBase = ${safeRedirect};
      var options = ${safeConfig};
      function redirectWith(params) {
        var sep = redirectBase.indexOf('?') === -1 ? '?' : '&';
        var qs = Object.keys(params)
          .map(function(k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k] || ''); })
          .join('&');
        window.location.href = redirectBase + sep + qs;
      }
      options.handler = function(response) {
        redirectWith({
          status: 'success',
          razorpay_payment_id: response.razorpay_payment_id,
          razorpay_order_id: response.razorpay_order_id,
          razorpay_signature: response.razorpay_signature
        });
      };
      options.modal = {
        ondismiss: function() {
          redirectWith({ status: 'cancelled' });
        }
      };
      if (typeof window.Razorpay !== 'function') {
        redirectWith({ status: 'failed', error: 'Failed to load Razorpay Checkout' });
        return;
      }
      var rzp = new window.Razorpay(options);
      rzp.on('payment.failed', function(resp) {
        var desc = (resp && resp.error && resp.error.description) || 'Payment failed';
        redirectWith({ status: 'failed', error: desc });
      });
      rzp.open();
    })();
  </script>
</body>
</html>`;
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).send('Method not allowed');
  }

  const q = req.query || {};
  const keyId = String(q.key_id || '').trim();
  const orderId = String(q.order_id || '').trim();
  const amount = Number(q.amount) || 0;
  const currency = String(q.currency || 'INR').trim();
  const redirectUri = String(q.redirect_uri || '').trim();

  if (!keyId || !orderId || amount < 100 || !redirectUri) {
    return res.status(400).send('Missing required checkout parameters');
  }

  const html = buildRazorpayCheckoutHtml({
    keyId,
    orderId,
    amount,
    currency,
    name: String(q.name || 'ExpressCart India Retail'),
    description: String(q.description || 'ExpressCart Store Checkout'),
    prefillName: String(q.prefill_name || 'ExpressCart Shopper'),
    prefillContact: String(q.prefill_contact || ''),
    internalOrderId: String(q.internal_order_id || ''),
    redirectUri,
  });

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(html);
}
