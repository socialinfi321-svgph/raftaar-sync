/*
 * Local API proxy for the Vite dev and preview servers (npm run dev / npm run preview).
 * The browser calls /api/…; this adds the API key from .env and forwards the request. The key never reaches the browser.
 *
 *   GET  /api/status                       → which keys the server has (never the keys themselves)
 *   POST /api/gemini/v1beta/models/<m>:generateContent → Google Gemini
 *   POST /api/learniq                      → your Vercel site's /api/learniq (saves to the real Supabase).
 *                                            Supabase URL/key stay in Vercel; this computer only knows the site address.
 *
 * If .env has no key, a key typed in the app (header x-user-key) is used instead — for local testing only.
 * Only requests from this computer are served, unless ALLOW_LAN_API=1 (anyone on the network could use your key).
 * For a public deployment, put the same forwarding in a serverless function with the keys in its environment.
 */
const GEMINI_BASE = "https://generativelanguage.googleapis.com";
const MAX_BODY = 60 * 1024 * 1024;

const isLocal = req => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress || "");
const send = (res, status, message) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(typeof message === "string" ? { error: { message } } : message));
};
const readBody = req => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on("data", c => { n += c.length; if (n > MAX_BODY) { reject(new Error("Request bahut badi hai")); req.destroy(); } else chunks.push(c); });
  req.on("end", () => resolve(Buffer.concat(chunks)));
  req.on("error", reject);
});

export function apiProxy(env) {
  const geminiKey = (env.GEMINI_API_KEY || "").trim();
  const allowLan = env.ALLOW_LAN_API === "1";
  const site = (env.LEARNIQ_SERVER_URL || "").trim().replace(/\/+$/, "");

  async function handle(req, res, next) {
    if (!req.url?.startsWith("/api/")) return next();
    if (!allowLan && !isLocal(req)) return send(res, 403, "API proxy sirf isi computer se chalta hai (doosre device se chalana ho to .env mein ALLOW_LAN_API=1).");
    try {
      if (req.method === "GET" && req.url === "/api/status") {
        return send(res, 200, { gemini: !!geminiKey, supabase: /^https:\/\//.test(site) });
      }
      if (req.method !== "POST") return send(res, 405, "Method not allowed");

      let url;
      const headers = { "Content-Type": "application/json" };
      if (req.url.startsWith("/api/gemini/")) {
        const path = req.url.slice("/api/gemini".length);
        if (!/^\/v1beta\/models\/[\w.%-]+:generateContent$/.test(path)) return send(res, 400, "Unknown Gemini path");
        const key = geminiKey || String(req.headers["x-user-key"] || "");
        if (!key) return send(res, 401, "Gemini API key missing: .env mein GEMINI_API_KEY daalo (ya app mein key paste karo).");
        url = GEMINI_BASE + path;
        headers["x-goog-api-key"] = key;
      } else if (req.url === "/api/learniq") {
        if (!/^https:\/\//.test(site)) return send(res, 400, { error: "learniq/.env mein LEARNIQ_SERVER_URL=https://TUMHARI-SITE.vercel.app daalo, phir npm run dev dobara chalao." });
        url = `${site}/api/learniq`;
      } else return send(res, 404, "Unknown API route");

      const body = await readBody(req);
      const up = await fetch(url, { method: "POST", headers, body });
      res.statusCode = up.status;
      res.setHeader("Content-Type", up.headers.get("content-type") || "application/json");
      res.end(Buffer.from(await up.arrayBuffer()));
    } catch (e) {
      const why = e.cause?.code || e.cause?.message || "";
      send(res, 502, `Proxy error: ${e.message}${why ? ` (${why})` : ""} — request Gemini/server tak nahi pahunchi (internet slow ya toot gaya). Dobara try karo.`);
    }
  }

  return {
    name: "learniq-api-proxy",
    configureServer(server) { server.middlewares.use(handle); },
    configurePreviewServer(server) { server.middlewares.use(handle); }
  };
}
