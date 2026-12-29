/**
 * FFL stats - Netlify Scheduled Function (free tier), runs once a day.
 *
 * Sends a simple daily Discord summary of the website traffic:
 *  - total page views counted on the server (includes adblock users)
 *  - page views seen by Cloudflare Web Analytics (only visitors without adblock)
 *  - estimated page views from visitors with an adblocker
 *  - top pages, countries and referrers
 *
 * Env vars (Netlify site settings, browser UI only):
 *   DISCORD_STATS_WEBHOOK  Discord channel webhook URL (required)
 *   CF_ACCOUNT_ID          Cloudflare account ID (already set for ffl-refresh)
 *   CF_ANALYTICS_TOKEN     Cloudflare API token with "Account Analytics: Read"
 *                          (falls back to CF_API_TOKEN if that token has it)
 *   CF_WA_SITE_TAG         Optional: Web Analytics site tag
 *                          (default: futsalfusionleague.pages.dev)
 *   GW_SECRET              Shared secret to read the server-side pageview
 *                          counter (/api/stats/daily). STATS_SECRET overrides it.
 *   STATS_URL              Optional: override the counter endpoint URL.
 */
export const config = { schedule: "0 8 * * *" }; // UTC: 09:00 Spain (winter) / 10:00 (summer)

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
export const DEFAULT_SITE_TAG = "3946cc5b1a42425aa99006e584783cf6";
export const SITE_HOST = "futsalfusionleague.pages.dev";
export const DEFAULT_STATS_URL = `https://${SITE_HOST}/api/stats/daily`;
const DAY_MS = 86400000;
const HEX32 = /^[a-f0-9]{32}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const WEBHOOK_HOSTS = ["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"];

const MONTHS_ES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];
const WEEKDAYS_ES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

let regionNames = null;
try {
  regionNames = new Intl.DisplayNames(["es"], { type: "region" });
} catch {
  regionNames = null;
}

function isoDateUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function statsDates(nowMs) {
  return { day: isoDateUtc(nowMs - DAY_MS), prev: isoDateUtc(nowMs - 2 * DAY_MS) };
}

function assertSafe(name, value, re) {
  const s = String(value ?? "").trim();
  if (!re.test(s)) throw new Error(`Invalid ${name}`);
  return s;
}

export function buildStatsQuery({ accountTag, siteTag, day, prev }) {
  const acc = assertSafe("account tag", accountTag, HEX32);
  const site = assertSafe("site tag", siteTag, HEX32);
  const d = assertSafe("day", day, ISO_DATE);
  const p = assertSafe("previous day", prev, ISO_DATE);
  const range = (date) => `filter: { siteTag: "${site}", date_geq: "${date}", date_leq: "${date}" }`;
  return `query {
  viewer {
    accounts(filter: { accountTag: "${acc}" }) {
      day: rumPageloadEventsAdaptiveGroups(limit: 1, ${range(d)}) {
        count
        sum { visits }
      }
      prev: rumPageloadEventsAdaptiveGroups(limit: 1, ${range(p)}) {
        count
        sum { visits }
      }
      pages: rumPageloadEventsAdaptiveGroups(limit: 5, ${range(d)}, orderBy: [count_DESC]) {
        count
        sum { visits }
        dimensions { requestPath }
      }
      countries: rumPageloadEventsAdaptiveGroups(limit: 5, ${range(d)}, orderBy: [count_DESC]) {
        count
        sum { visits }
        dimensions { countryName }
      }
      referrers: rumPageloadEventsAdaptiveGroups(limit: 5, ${range(d)}, orderBy: [count_DESC]) {
        count
        sum { visits }
        dimensions { refererHost }
      }
    }
  }
}`;
}

export function parseStatsResponse(json) {
  if (json?.errors?.length) {
    throw new Error(`Cloudflare GraphQL: ${json.errors.map((e) => e.message || String(e)).join("; ")}`);
  }
  const acc = json?.data?.viewer?.accounts?.[0];
  if (!acc) throw new Error("Cloudflare GraphQL: empty response");
  const total = (rows) => {
    const row = Array.isArray(rows) ? rows[0] : null;
    return {
      pageviews: Number(row?.count) || 0,
      visits: Number(row?.sum?.visits) || 0,
    };
  };
  const list = (rows, key) =>
    (Array.isArray(rows) ? rows : []).map((r) => ({
      key: String(r?.dimensions?.[key] ?? ""),
      pageviews: Number(r?.count) || 0,
      visits: Number(r?.sum?.visits) || 0,
    }));
  return {
    day: total(acc.day),
    prev: total(acc.prev),
    pages: list(acc.pages, "requestPath"),
    countries: list(acc.countries, "countryName"),
    referrers: list(acc.referrers, "refererHost"),
  };
}

export function formatDateEs(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${WEEKDAYS_ES[dt.getUTCDay()]}, ${d} de ${MONTHS_ES[m - 1]} de ${y}`;
}

export function flagEmoji(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "ZZ" || c === "T1") return "🌐";
  return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65);
}

export function countryLabel(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || c === "XX" || c === "ZZ") return c || "—";
  try {
    const name = regionNames?.of(c);
    if (name && name !== c) return name;
  } catch {
    // fall through to the code
  }
  return c;
}

export function formatInt(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function truncate(str, max) {
  const s = String(str ?? "").replace(/`/g, "'");
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function deltaText(current, previous) {
  if (!Number.isFinite(previous) || previous <= 0) return "Sin datos del día anterior";
  const pct = Math.round(((current - previous) / previous) * 100);
  if (pct === 0) return "Igual que el día anterior";
  return pct > 0
    ? `▲ ${pct} % más que el día anterior`
    : `▼ ${Math.abs(pct)} % menos que el día anterior`;
}

export function buildStatsEmbed(stats, { day, host = SITE_HOST, serverPageviews = null, prevServerPageviews = null } = {}) {
  const dateLabel = day ? formatDateEs(day) : "";
  const rum = stats.day;
  const serverKnown = typeof serverPageviews === "number";
  const prevServerKnown = typeof prevServerPageviews === "number";

  const total = serverKnown ? serverPageviews : rum.pageviews;
  const withoutAdblock = serverKnown ? Math.max(0, Math.min(rum.pageviews, total)) : rum.pageviews;
  const withAdblock = serverKnown ? Math.max(0, total - withoutAdblock) : null;
  const withAdblockPct = serverKnown && total > 0 ? Math.round(((withAdblock ?? 0) / total) * 100) : 0;
  const previousTotal = prevServerKnown ? prevServerPageviews : stats.prev.pageviews;
  const hasData = total > 0 || rum.visits > 0;

  if (!hasData) {
    return {
      title: "📊 Visitas de la web · ayer",
      description:
        `**${dateLabel}**\n` +
        "Ayer no hay visitas registradas. Si la web acaba de empezar a medir, aparecerán en el próximo resumen.",
      color: 0x14b8a6,
      footer: { text: "Futsal Fusion League · resumen diario de la web" },
    };
  }

  const pages = stats.pages
    .filter((p) => p.key)
    .slice(0, 5)
    .map((p) => `\`${truncate(p.key, 48)}\` — ${formatInt(p.pageviews)}`)
    .join("\n");
  const countries = stats.countries
    .filter((c) => c.key)
    .slice(0, 5)
    .map((c) => `${flagEmoji(c.key)} ${countryLabel(c.key)} — ${formatInt(c.visits || c.pageviews)}`)
    .join("\n");
  const referrers = stats.referrers
    .filter((r) => r.key && r.key.toLowerCase() !== host.toLowerCase())
    .slice(0, 4)
    .map((r) => `• ${truncate(r.key, 40)} — ${formatInt(r.visits || r.pageviews)}`)
    .join("\n");

  const totalValue = serverKnown
    ? `**${formatInt(total)}**\n${deltaText(total, previousTotal)}\nContador del servidor`
    : `**${formatInt(total)}**\n${deltaText(total, previousTotal)}\nSolo Cloudflare (servidor no disponible)`;
  const withoutValue = `**${formatInt(withoutAdblock)}**\n${
    serverKnown ? "Cloudflare solo ve a estos" : "Detectadas por Cloudflare"
  }`;
  const withValue = serverKnown
    ? `**${formatInt(withAdblock ?? 0)}**\n${withAdblockPct} % del total\nDiferencia entre las dos cifras`
    : "**—**\nNo se pudo medir";

  return {
    title: "📊 Visitas de la web · ayer",
    description:
      `**${dateLabel}**\n` +
      "Un resumen fácil: el **total** son todas las páginas que se abrieron (lo cuenta nuestro servidor). " +
      "**Sin bloqueador** son las que ve Cloudflare, que solo detecta a quien no usa bloqueador de anuncios.",
    color: 0x14b8a6,
    fields: [
      { name: "👀 Páginas vistas en total", value: totalValue, inline: true },
      { name: "✅ Sin bloqueador de anuncios", value: withoutValue, inline: true },
      { name: "🚫 Con bloqueador (aprox.)", value: withValue, inline: true },
      { name: "🔥 Páginas más visitadas", value: pages || "Sin detalle", inline: false },
      { name: "🌍 Países desde donde entran", value: countries || "Sin detalle", inline: true },
      { name: "↪️ De dónde llegan", value: referrers || "Entran directamente (sin web de origen)", inline: true },
    ],
    footer: { text: "Futsal Fusion League · resumen diario de la web" },
  };
}

export function buildDiscordPayload(embed) {
  return {
    username: "FFL Stats",
    avatar_url: `https://${SITE_HOST}/ffl-logo.png`,
    embeds: [embed],
    allowed_mentions: { parse: [] },
  };
}

export async function postToDiscord(webhookUrl, payload, fetchImpl = fetch) {
  let url;
  try {
    url = new URL(String(webhookUrl).trim());
  } catch {
    throw new Error("DISCORD_STATS_WEBHOOK is not a valid URL");
  }
  if (url.protocol !== "https:" || !WEBHOOK_HOSTS.includes(url.hostname.toLowerCase())) {
    throw new Error("DISCORD_STATS_WEBHOOK must be a Discord webhook URL (https://discord.com/api/webhooks/...)");
  }
  url.searchParams.set("wait", "true");
  const res = await fetchImpl(url.toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Discord webhook failed (${res.status}): ${text.slice(0, 200)}`);
  }
  return res.status;
}

async function fetchServerPageviews({ env, day, fetchImpl = fetch, log = () => {} }) {
  const secret = String(env.STATS_SECRET || env.GW_SECRET || "").trim();
  if (!secret) {
    log(`ffl-stats: no GW_SECRET/STATS_SECRET, server count for ${day} skipped`);
    return null;
  }
  let url;
  try {
    url = new URL(String(env.STATS_URL || DEFAULT_STATS_URL).trim());
    url.searchParams.set("day", day);
  } catch {
    log("ffl-stats: invalid STATS_URL, server count skipped");
    return null;
  }
  try {
    const res = await fetchImpl(url.toString(), { headers: { Authorization: `Bearer ${secret}` } });
    if (!res.ok) {
      log(`ffl-stats: server count for ${day} HTTP ${res.status}`);
      return null;
    }
    const data = await res.json();
    const n = Number(data?.pageviews);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch (err) {
    log(`ffl-stats: server count for ${day} failed: ${String(err?.message || err).slice(0, 120)}`);
    return null;
  }
}

export async function runStats({ env, nowMs = Date.now(), fetchImpl = fetch, log = () => {} }) {
  const webhook = String(env.DISCORD_STATS_WEBHOOK || "").trim();
  const accountId = String(env.CF_ACCOUNT_ID || "").trim();
  const token = String(env.CF_ANALYTICS_TOKEN || env.CF_API_TOKEN || "").trim();
  const siteTag = String(env.CF_WA_SITE_TAG || DEFAULT_SITE_TAG).trim();
  if (!webhook) throw new Error("Missing DISCORD_STATS_WEBHOOK env var (check site env vars + redeploy)");
  if (!accountId) throw new Error("Missing CF_ACCOUNT_ID env var (check site env vars + redeploy)");
  if (!token) throw new Error("Missing CF_ANALYTICS_TOKEN env var (Account Analytics: Read)");

  const { day, prev } = statsDates(nowMs);
  const query = buildStatsQuery({ accountTag: accountId, siteTag, day, prev });
  const res = await fetchImpl(GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Cloudflare GraphQL HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const stats = parseStatsResponse(await res.json());
  const [serverPageviews, prevServerPageviews] = await Promise.all([
    fetchServerPageviews({ env, day, fetchImpl, log }),
    fetchServerPageviews({ env, day: prev, fetchImpl, log }),
  ]);
  const embed = buildStatsEmbed(stats, { day, host: SITE_HOST, serverPageviews, prevServerPageviews });
  const discordStatus = await postToDiscord(webhook, buildDiscordPayload(embed), fetchImpl);
  const withAdblock =
    typeof serverPageviews === "number" ? Math.max(0, serverPageviews - Math.min(stats.day.pageviews, serverPageviews)) : null;
  log(
    `ffl-stats ${day}: total=${serverPageviews ?? "n/a"} sin_bloqueador=${stats.day.pageviews} con_bloqueador=${
      withAdblock ?? "n/a"
    } discord=${discordStatus}`
  );
  return {
    ok: true,
    date: day,
    visits: stats.day.visits,
    pageviews: stats.day.pageviews,
    serverPageviews,
    prevServerPageviews,
    discordStatus,
  };
}

export default async () => {
  const env = Netlify.env.toObject();
  const started = Date.now();
  try {
    const result = await runStats({ env, log: (...args) => console.log(...args) });
    return new Response(JSON.stringify({ ...result, elapsedMs: Date.now() - started }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error(err?.stack || err);
    return new Response(JSON.stringify({ ok: false, error: String(err?.message || err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
};
