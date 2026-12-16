export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Forward API requests to Railway
    if (url.pathname.startsWith("/api/")) {
      if (!env.RAILWAY_API_URL) {
        return Response.json(
          { error: "RAILWAY_API_URL is missing" },
          { status: 500 }
        );
      }

      try {
        const target = new URL(
          url.pathname + url.search,
          env.RAILWAY_API_URL
        );

        return await fetch(new Request(target, request));
      } catch (error) {
        return Response.json(
          { error: "Railway backend unavailable" },
          { status: 502 }
        );
      }
    }

    // Serve website files
    return env.ASSETS.fetch(request);
  }
};
