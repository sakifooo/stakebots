export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const tg = (method, payload) =>
      fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

    // 1) New order -> send to Telegram with Confirm / Refuse buttons
    if (url.pathname === "/api/notify" && request.method === "POST") {
      try {
        if (!env.BOT_TOKEN || !env.CHAT_ID) {
          return Response.json(
            { success: false, error: "Telegram configuration missing" },
            { status: 500 }
          );
        }

        const { plan, price, crypto } = await request.json();

        if (!plan || !price || !crypto) {
          return Response.json(
            { success: false, error: "Missing order details" },
            { status: 400 }
          );
        }

        const orderId = crypto_randomId();

        const message =
          `📦 NEW DIGITAL PRODUCT ORDER\n\n` +
          `Order ID: ${orderId}\n` +
          `Product: ${String(plan).slice(0, 200)}\n` +
          `Price: ${String(price).slice(0, 50)}\n` +
          `Payment method: ${String(crypto).slice(0, 50)}\n`;

        const res = await tg("sendMessage", {
          chat_id: env.CHAT_ID,
          text: message,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "✅ Confirm", callback_data: `confirm:${orderId}` },
                { text: "❌ Refuse", callback_data: `refuse:${orderId}` }
              ]
            ]
          }
        });

        const data = await res.json();

        if (!data.ok) {
          return Response.json(
            { success: false, error: "Telegram send failed" },
            { status: 502 }
          );
        }

        return Response.json({ success: true, orderId });
      } catch {
        return Response.json(
          { success: false, error: "Invalid request or server error" },
          { status: 500 }
        );
      }
    }

    // 2) Telegram webhook -> handle button clicks
    if (url.pathname === "/api/telegram-webhook" && request.method === "POST") {
      // Make sure the request really comes from Telegram
      if (
        request.headers.get("X-Telegram-Bot-Api-Secret-Token") !==
        env.WEBHOOK_SECRET
      ) {
        return new Response("Unauthorized", { status: 401 });
      }

      const update = await request.json();
      const cb = update.callback_query;

      if (!cb) return Response.json({ ok: true });

      // Only you (the owner chat) can press the buttons
      if (String(cb.message?.chat?.id) !== String(env.CHAT_ID)) {
        await tg("answerCallbackQuery", { callback_query_id: cb.id });
        return Response.json({ ok: true });
      }

      const [action, orderId] = String(cb.data).split(":");
      const confirmed = action === "confirm";

      // Stop the loading spinner on the button
      await tg("answerCallbackQuery", {
        callback_query_id: cb.id,
        text: confirmed ? "Order confirmed ✅" : "Order refused ❌"
      });

      // Update the message and remove the buttons so it can't be pressed twice
      await tg("editMessageText", {
        chat_id: cb.message.chat.id,
        message_id: cb.message.message_id,
        text:
          `${cb.message.text}\n\n` +
          (confirmed ? "✅ STATUS: CONFIRMED" : "❌ STATUS: REFUSED"),
        reply_markup: { inline_keyboard: [] }
      });

      return Response.json({ ok: true });
    }

    // 3) Test route
    if (url.pathname === "/api/test-notify" && request.method === "POST") {
      if (request.headers.get("Authorization") !== `Bearer ${env.TEST_KEY}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }

      if (!env.BOT_TOKEN || !env.CHAT_ID) {
        return Response.json({ error: "Missing Telegram settings" }, { status: 500 });
      }

      const res = await tg("sendMessage", {
        chat_id: env.CHAT_ID,
        text: "✅ Cloudflare Worker connected successfully to Telegram!"
      });

      const result = await res.json();
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }

    // Serve the website
    return env.ASSETS.fetch(request);
  }
};

function crypto_randomId() {
  return globalThis.crypto.randomUUID().slice(0, 8);
}
