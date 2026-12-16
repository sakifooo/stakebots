
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Handle new digital product orders
    if (url.pathname === "/api/notify" && request.method === "POST") {
      try {
        if (!env.BOT_TOKEN || !env.CHAT_ID) {
          return Response.json(
            { success: false, error: "Telegram configuration missing" },
            { status: 500 }
          );
        }

        const body = await request.json();
        const { plan, price, crypto } = body;

        if (!plan || !price || !crypto) {
          return Response.json(
            { success: false, error: "Missing order details" },
            { status: 400 }
          );
        }

        const message =
          `📦 NEW DIGITAL PRODUCT ORDER\n\n` +
          `Product: ${String(plan).slice(0, 200)}\n` +
          `Price: ${String(price).slice(0, 50)}\n` +
          `Payment method: ${String(crypto).slice(0, 50)}\n`;

        const telegramResponse = await fetch(
          `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: env.CHAT_ID,
              text: message
            })
          }
        );

        const telegramData = await telegramResponse.json();

        if (!telegramData.ok) {
          return Response.json(
            { success: false, error: "Telegram send failed" },
            { status: 502 }
          );
        }

        return Response.json({
          success: true,
          telegramSent: true
        });

      } catch {
        return Response.json(
          { success: false, error: "Invalid request or server error" },
          { status: 500 }
        );
      }
    }


    if (url.pathname === "/api/test-notify" && request.method === "POST") {
  if (request.headers.get("Authorization") !== `Bearer ${env.TEST_KEY}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!env.BOT_TOKEN || !env.CHAT_ID) {
    return Response.json({ error: "Missing Telegram settings" }, { status: 500 });
  }

  const telegram = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.CHAT_ID,
        text: "✅ Cloudflare Worker connected successfully to Telegram!"
      })
    }
  );

  const result = await telegram.json();
  return Response.json(result, { status: result.ok ? 200 : 502 });
}
    
    // Serve the website
    return env.ASSETS.fetch(request);
  }
};
