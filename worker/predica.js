// Predica: el panel convierte el PDF en imagenes y las sube aqui; la tele solo
// las lee. Todo vive bajo "predica/" en el bucket de los videos y nada de este
// archivo escribe ni borra fuera de ese prefijo.
const PREFIX = "predica/";
const CURRENT = PREFIX + "actual.json";
const MAX_PAGES = 200;
const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const COOKIE = "panel_sesion";
const SESSION_DAYS = 90;

const ID = /^[0-9a-f]{32}$/;

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
const fail = (message, status) => json({ error: message }, status);

const pageKey = (id, n) => `${PREFIX}${id}/${String(n).padStart(3, "0")}.jpg`;

async function readCurrent(env) {
  const object = await env.VIDEOS.get(CURRENT);
  return object ? object.json() : null;
}

// Borra todas las paginas guardadas, excepto las de la predica `keepId`.
async function deletePages(env, keepId) {
  let cursor;
  do {
    const list = await env.VIDEOS.list({ prefix: PREFIX, cursor });
    const keys = list.objects
      .map((object) => object.key)
      .filter((key) => key.startsWith(PREFIX) && key !== CURRENT)
      .filter((key) => !keepId || !key.startsWith(`${PREFIX}${keepId}/`));
    if (keys.length) await env.VIDEOS.delete(keys);
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
}

function gate(env, data) {
  const stub = env.PANEL.get(env.PANEL.idFromName("panel"));
  return stub.fetch("https://panel/", { method: "POST", body: JSON.stringify(data) }).then((r) => r.json());
}

function sessionToken(request) {
  const match = /(?:^|;\s*)panel_sesion=([0-9a-f]{64})(?:;|$)/.exec(request.headers.get("Cookie") || "");
  return match ? match[1] : null;
}

// Una casa con IPv6 tiene millones de direcciones: se cuenta por red (/64).
function clientNetwork(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  return ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
}

async function login(request, env) {
  const body = await request.json().catch(() => null);
  const pin = typeof body?.pin === "string" ? body.pin : "";
  if (!/^\d{4}$/.test(pin)) return fail("Escribe los 4 dígitos de la clave.", 400);
  const result = await gate(env, { op: "login", pin, ip: clientNetwork(request) });
  if (result.wait) {
    const minutes = Math.ceil(result.wait / 60000);
    return fail(`Demasiados intentos. Espera ${minutes} ${minutes === 1 ? "minuto" : "minutos"} y vuelve a probar.`, 429);
  }
  if (!result.token) return fail("Esa clave no coincide. Revísala e intenta otra vez.", 401);
  return json({ ok: true }, 200, {
    "Set-Cookie": `${COOKIE}=${result.token}; Path=/api/panel; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`
  });
}

async function uploadPage(request, env, url) {
  const id = url.searchParams.get("id") || "";
  const n = Number(url.searchParams.get("n"));
  if (!ID.test(id) || !Number.isInteger(n) || n < 1 || n > MAX_PAGES) return fail("Página no válida.", 400);
  if (Number(request.headers.get("Content-Length")) > MAX_PAGE_BYTES) return fail("La página pesa demasiado.", 413);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_PAGE_BYTES) return fail("La página pesa demasiado.", 413);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return fail("La página no es una imagen válida.", 415);
  await env.VIDEOS.put(pageKey(id, n), bytes, { httpMetadata: { contentType: "image/jpeg" } });
  return json({ ok: true });
}

// La predica nueva solo reemplaza a la anterior cuando ya subieron todas sus
// paginas: si la subida se corta a la mitad, la tele conserva la que tenia.
async function publish(request, env) {
  const body = await request.json().catch(() => null);
  const id = body?.id;
  const pages = body?.paginas;
  const title = typeof body?.titulo === "string" ? body.titulo.trim().slice(0, 120) : "";
  const validSize = (p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isInteger(v) && v > 0 && v < 20000);
  if (!ID.test(id || "") || !Array.isArray(pages) || !pages.length || pages.length > MAX_PAGES || !pages.every(validSize)) {
    return fail("Los datos de la prédica no son válidos.", 400);
  }
  const stored = new Set((await env.VIDEOS.list({ prefix: `${PREFIX}${id}/` })).objects.map((object) => object.key));
  if (!pages.every((_, i) => stored.has(pageKey(id, i + 1)))) {
    return fail("Faltan páginas por subir. Intenta subir el PDF otra vez.", 409);
  }
  const predica = { id, titulo: title || "Prédica", paginas: pages, fecha: new Date().toISOString() };
  await env.VIDEOS.put(CURRENT, JSON.stringify(predica), { httpMetadata: { contentType: "application/json" } });
  await deletePages(env, id);
  return json({ predica });
}

async function panel(request, env, url) {
  if (!env.PANEL_PIN || !env.PANEL) return fail("Falta configurar la clave del panel en Cloudflare (PANEL_PIN).", 503);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return fail("Entra desde el panel de Alabanzas.", 403);
  }
  const route = `${request.method} ${url.pathname.slice("/api/panel/".length)}`;
  if (route === "POST entrar") return login(request, env);

  const token = sessionToken(request);
  const session = token && (await gate(env, { op: "check", token }));
  if (!session?.ok) return fail("Escribe la clave para entrar.", 401);

  if (route === "GET sesion") return json({ ok: true });
  if (route === "POST salir") {
    await gate(env, { op: "logout", token });
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/api/panel; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
  }
  if (route === "PUT pagina") return uploadPage(request, env, url);
  if (route === "POST publicar") return publish(request, env);
  if (route === "DELETE predica") {
    await env.VIDEOS.delete(CURRENT);
    await deletePages(env);
    return json({ ok: true });
  }
  return fail("Ruta no disponible.", 404);
}

async function pageImage(env, id, n) {
  const object = await env.VIDEOS.get(pageKey(id, n));
  if (!object) return fail("Esa página ya no está disponible.", 404);
  return new Response(object.body, { headers: {
    "Content-Type": "image/jpeg",
    // Cada predica estrena id, asi que sus imagenes nunca cambian.
    "Cache-Control": "public, max-age=604800, immutable",
    "X-Content-Type-Options": "nosniff"
  } });
}

/** Atiende /api/predica y /api/panel; devuelve null si la ruta es de alguien mas. */
export async function handlePredica(request, env, url) {
  const isPanel = url.pathname.startsWith("/api/panel/");
  const image = /^\/api\/predica\/([0-9a-f]{32})\/(\d{1,3})\.jpg$/.exec(url.pathname);
  if (!isPanel && !image && url.pathname !== "/api/predica") return null;
  if (!env.VIDEOS) return fail("Falta conectar el almacenamiento R2 con el nombre VIDEOS.", 503);
  try {
    if (isPanel) return await panel(request, env, url);
    if (request.method !== "GET") return fail("Método no disponible.", 405);
    if (image) return await pageImage(env, image[1], Number(image[2]));
    return json({ predica: await readCurrent(env) });
  } catch (cause) {
    console.error("predica", cause);
    return fail("Cloudflare no respondió. Intenta otra vez en unos momentos.", 502);
  }
}

const IP_TRIES = 5;
const IP_LOCK = 15 * 60000;
const GLOBAL_TRIES = 30;
const GLOBAL_WINDOW = 60 * 60000;

/**
 * Guarda sesiones e intentos fallidos. Es un Durable Object porque 4 digitos
 * solo aguantan si el conteo es exacto: aqui los intentos pasan de uno en uno,
 * aunque lleguen muchos al mismo tiempo. Un celular que ya entro conserva su
 * sesion aunque alguien mas provoque el bloqueo.
 */
export class PanelGate {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const data = await request.json();
    const result = await this.state.blockConcurrencyWhile(() => this[data.op](data));
    return Response.json(result);
  }

  async login({ pin, ip }) {
    const { storage } = this.state;
    const now = Date.now();
    let local = (await storage.get("ip:" + ip)) || { count: 0, until: 0 };
    let global = (await storage.get("global")) || { count: 0, until: 0 };
    if (local.until <= now) local = { count: 0, until: 0 };
    if (global.until <= now) global = { count: 0, until: 0 };
    if (local.count >= IP_TRIES) return { wait: local.until - now };
    if (global.count >= GLOBAL_TRIES) return { wait: global.until - now };

    if (pin !== this.env.PANEL_PIN) {
      await storage.put({
        ["ip:" + ip]: { count: local.count + 1, until: now + IP_LOCK },
        global: { count: global.count + 1, until: global.until || now + GLOBAL_WINDOW }
      });
      return {};
    }

    await this.cleanup(now);
    await storage.delete("ip:" + ip);
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    // Se guarda la clave usada: si la cambian, las sesiones viejas dejan de servir.
    await storage.put("sesion:" + token, { pin, until: now + SESSION_DAYS * 86400000 });
    return { token };
  }

  async check({ token }) {
    const session = await this.state.storage.get("sesion:" + token);
    return { ok: !!session && session.until > Date.now() && session.pin === this.env.PANEL_PIN };
  }

  async logout({ token }) {
    await this.state.storage.delete("sesion:" + token);
    return {};
  }

  async cleanup(now) {
    for (const [key, value] of await this.state.storage.list()) {
      if (key !== "global" && value.until <= now) await this.state.storage.delete(key);
    }
  }
}
