import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config({ override: true });

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.use(express.json());

// Enable CORS so external frontends (e.g., hosted on Netlify) can access API routes
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// ─────────────────────────────────────────────
// STATE & STORAGE
// ─────────────────────────────────────────────
interface PaymentRecord {
  status: 'pending' | 'approved' | 'rejected';
  plan: string;
  price: number;
  crypto: string;
  exactAmount: string;
  createdAt: Date;
}

const payments: Record<string, PaymentRecord> = {};
let lastUpdateId = 0;

const BOT_TOKEN = process.env.BOT_TOKEN?.trim();
const CHAT_ID = process.env.CHAT_ID?.trim();

// ─────────────────────────────────────────────
// TELEGRAM POLLING
// ─────────────────────────────────────────────
async function sendTelegramMessage(
  chatId: string,
  text: string,
  extra: Record<string, any> = {}
): Promise<{ ok: boolean; error?: string }> {
  if (!BOT_TOKEN) return { ok: false, error: 'Missing BOT_TOKEN' };
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        ...extra,
      }),
    });
    const data: any = await res.json();
    if (!data?.ok) {
      const errMsg = data?.description || JSON.stringify(data);
      console.error('❌ Telegram sendMessage failed:', errMsg);
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  } catch (err: any) {
    const errMsg = err?.cause?.message || err?.message || String(err);
    console.error('❌ Telegram sendMessage error:', errMsg);
    return { ok: false, error: errMsg };
  }
}

async function pollTelegram() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('ℹ️ BOT_TOKEN or CHAT_ID not set. Telegram polling skipped.');
    return;
  }

  // Ensure any stale webhook is removed so getUpdates long-polling works
  try {
    const whRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/deleteWebhook?drop_pending_updates=false`);
    const whData: any = await whRes.json();
    if (whData?.ok) {
      console.log('🧹 Cleared any active Telegram webhook for polling mode.');
    } else {
      console.warn('⚠️ deleteWebhook warning:', whData);
    }
  } catch (err: any) {
    console.warn('⚠️ Failed to check/clear webhook:', err?.message || err);
  }

  console.log('🔄 Telegram Bot polling started...');

  while (true) {
    try {
      const res = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=25`
      );
      const data: any = await res.json();

      if (!data?.ok) {
        console.error('⚠️ Telegram getUpdates error:', data);
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }

      if (data.result?.length > 0) {
        for (const update of data.result) {
          lastUpdateId = update.update_id;

          // 1) Handle inline button clicks (callback_query)
          if (update.callback_query) {
            const cb = update.callback_query;
            const cbData: string = cb.data || '';
            const cbChatId = String(cb.message?.chat?.id || CHAT_ID);

            fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ callback_query_id: cb.id }),
            }).catch(() => {});

            if (cbData.startsWith('approve:')) {
              const paymentId = cbData.slice('approve:'.length).trim().toUpperCase();
              if (payments[paymentId]) {
                payments[paymentId].status = 'approved';
                console.log(`✅ Payment ${paymentId} APPROVED via Telegram button`);
                await sendTelegramMessage(cbChatId, `✅ Payment ${paymentId} APPROVED! User can now download.`);
              } else {
                await sendTelegramMessage(cbChatId, `⚠️ Payment ${paymentId} not found in active memory.`);
              }
            } else if (cbData.startsWith('reject:')) {
              const paymentId = cbData.slice('reject:'.length).trim().toUpperCase();
              if (payments[paymentId]) {
                payments[paymentId].status = 'rejected';
                console.log(`❌ Payment ${paymentId} REJECTED via Telegram button`);
                await sendTelegramMessage(cbChatId, `❌ Payment ${paymentId} REJECTED.`);
              } else {
                await sendTelegramMessage(cbChatId, `⚠️ Payment ${paymentId} not found in active memory.`);
              }
            }
          }

          // 2) Handle text commands (/approve PAY-XXX, /reject PAY-XXX)
          if (update.message?.text) {
            const text = update.message.text.trim();
            const replyChatId = String(update.message.chat?.id || CHAT_ID);
            console.log(`📨 Telegram message: ${text}`);

            const parts = text.split(/\s+/);
            const cmd = parts[0]?.split('@')[0]?.toLowerCase();
            const paymentId = parts[1]?.trim().toUpperCase();

            if (cmd === '/approve' && paymentId) {
              if (payments[paymentId]) {
                payments[paymentId].status = 'approved';
                console.log(`✅ Payment ${paymentId} APPROVED via Telegram`);
                await sendTelegramMessage(replyChatId, `✅ Payment ${paymentId} APPROVED! User can now download.`);
              } else {
                await sendTelegramMessage(replyChatId, `⚠️ Payment ${paymentId} not found in active memory.`);
              }
            } else if (cmd === '/reject' && paymentId) {
              if (payments[paymentId]) {
                payments[paymentId].status = 'rejected';
                console.log(`❌ Payment ${paymentId} REJECTED via Telegram`);
                await sendTelegramMessage(replyChatId, `❌ Payment ${paymentId} REJECTED.`);
              } else {
                await sendTelegramMessage(replyChatId, `⚠️ Payment ${paymentId} not found in active memory.`);
              }
            }
          }
        }
      }
    } catch (err: any) {
      console.error('Telegram polling error:', err?.message || err);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

// ─────────────────────────────────────────────
// CRYPTO PRICING
// ─────────────────────────────────────────────
const fallbackCoinPrices: Record<string, number> = {
  btc: 96500,
  eth: 3100,
  ltc: 98,
  'usdt-trc20': 1,
  'usdt-erc20': 1,
  'usdt-bep20': 1,
};

async function getCryptoPrice(coin: string): Promise<number | null> {
  const norm = coin.toLowerCase();
  if (norm.includes('usdt')) return 1;

  const coinMap: Record<string, string> = {
    btc: 'bitcoin',
    eth: 'ethereum',
    ltc: 'litecoin',
  };

  const id = coinMap[norm];
  if (!id) return fallbackCoinPrices[norm] || 1;

  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`, {
      headers: { 'Accept': 'application/json' }
    });
    const data: any = await res.json();
    if (data && data[id]?.usd) {
      return Number(data[id].usd);
    }
  } catch (err) {
    console.warn(`Price API fallback used for ${coin}`);
  }

  return fallbackCoinPrices[norm] || 1;
}

function formatCryptoAmount(amount: number, coin: string): string {
  const norm = coin.toLowerCase();
  const decimals: Record<string, number> = {
    btc: 6,
    eth: 5,
    ltc: 4,
    'usdt-trc20': 2,
    'usdt-erc20': 2,
    'usdt-bep20': 2,
  };
  const dec = decimals[norm] ?? 4;
  return amount.toFixed(dec);
}

// ─────────────────────────────────────────────
// API ENDPOINTS
// ─────────────────────────────────────────────
app.get('/api/price/:crypto/:usd', async (req, res) => {
  try {
    const { crypto: coin, usd } = req.params;
    const priceUSD = parseFloat(usd);
    const rate = await getCryptoPrice(coin);

    if (rate) {
      const exactAmount = formatCryptoAmount(priceUSD / rate, coin);
      res.json({
        success: true,
        exactAmount,
        rate,
        crypto: coin.toUpperCase(),
      });
    } else {
      res.status(500).json({ success: false, error: 'Could not calculate price' });
    }
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Server error' });
  }
});

app.post('/api/notify', async (req, res) => {
  try {
    const { plan, price, crypto: coin } = req.body;

    if (!plan || !price || !coin) {
      return res.status(400).json({ success: false, error: 'Missing required parameters' });
    }

    const priceUSD = parseFloat(price);
    const rate = await getCryptoPrice(coin) || 1;
    const exactAmount = formatCryptoAmount(priceUSD / rate, coin);
    const cryptoSymbol = coin.toUpperCase().replace('-', ' ');
    const paymentId = 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase();

    payments[paymentId] = {
      status: 'pending',
      plan,
      price: priceUSD,
      crypto: coin,
      exactAmount,
      createdAt: new Date(),
    };

    console.log(`📩 Payment request created: ${paymentId} (${plan} - $${priceUSD} via ${coin})`);

    // If Telegram is configured, notify admin
    let telegramSent = false;
    let telegramError: string | undefined;
    if (BOT_TOKEN && CHAT_ID) {
      const message = `🔔 *NEW PAYMENT REQUEST*

📦 *Plan:* ${plan}
💰 *Price:* $${priceUSD}
🪙 *Crypto:* ${cryptoSymbol}
🔢 *Amount:* ${exactAmount} ${cryptoSymbol}
🆔 *ID:* \`${paymentId}\`
⏰ *Time:* ${new Date().toLocaleString()}

_Reply with:_
✅ \`/approve ${paymentId}\`
❌ \`/reject ${paymentId}\``;

      const tgResult = await sendTelegramMessage(CHAT_ID, message, {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [
              { text: `✅ Approve ${paymentId}`, callback_data: `approve:${paymentId}` },
              { text: `❌ Reject`, callback_data: `reject:${paymentId}` },
            ],
          ],
        },
      });
      telegramSent = tgResult.ok;
      telegramError = tgResult.error;
    } else {
      telegramError = 'BOT_TOKEN or CHAT_ID missing';
      console.warn('⚠️ Telegram skipped: BOT_TOKEN or CHAT_ID is missing in environment variables.');
    }

    res.json({
      success: true,
      paymentId,
      exactAmount,
      cryptoSymbol,
      status: 'pending',
      telegramSent,
      ...(telegramError ? { telegramError } : {}),
    });
  } catch (err: any) {
    console.error('Notify route error:', err);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

app.get('/api/status/:id', (req, res) => {
  const payment = payments[req.params.id];
  if (!payment) {
    return res.json({ status: 'unknown' });
  }
  res.json({
    status: payment.status,
    plan: payment.plan,
    price: payment.price,
    exactAmount: payment.exactAmount,
  });
});

app.post('/api/approve/:id', (req, res) => {
  const payment = payments[req.params.id];
  if (!payment) {
    // create and approve if test ID
    payments[req.params.id] = {
      status: 'approved',
      plan: 'Lifetime Access',
      price: 99,
      crypto: 'btc',
      exactAmount: '0.00099',
      createdAt: new Date(),
    };
    return res.json({ success: true, status: 'approved' });
  }
  payment.status = 'approved';
  console.log(`✅ Payment ${req.params.id} manually approved via API`);
  res.json({ success: true, status: 'approved' });
});

app.post('/api/reject/:id', (req, res) => {
  const payment = payments[req.params.id];
  if (payment) {
    payment.status = 'rejected';
  }
  res.json({ success: true, status: 'rejected' });
});

app.get('/api/payments', (req, res) => {
  res.json({ version: 'v2', payments, telegramConfigured: Boolean(BOT_TOKEN && CHAT_ID) });
});

app.get('/api/debug-env', (req, res) => {
  res.json({
    hasBotToken: Boolean(process.env.BOT_TOKEN),
    hasChatId: Boolean(process.env.CHAT_ID),
    similarKeys: Object.keys(process.env).filter(
      (k) => k.toUpperCase().includes('BOT') || k.toUpperCase().includes('CHAT')
    ),
  });
});

// ─────────────────────────────────────────────
// SERVE FRONTEND (Vite Middleware in dev / static in prod)
// ─────────────────────────────────────────────
async function startServer() {
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distIndex = path.resolve('dist', 'index.html');
    if (fs.existsSync(distIndex)) {
      app.use(express.static(path.resolve('dist')));
      app.get('*', (req, res) => {
        res.sendFile(distIndex);
      });
    } else {
      app.get('/', (req, res) => {
        res.json({
          status: 'online',
          service: 'Stake Bot Predictor API',
          telegramActive: Boolean(BOT_TOKEN && CHAT_ID),
          message: 'Backend server is running smoothly.'
        });
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Stake Bot Predictor running on http://localhost:${PORT}`);
    pollTelegram().catch(console.error);
  });
}

startServer().catch(console.error);
