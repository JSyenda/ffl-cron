/**
 * Offline test harness for functions/ffl-stats.mjs (no credentials, no network).
 * Run: node tests/test-stats.mjs   (from the ffl-cron repo root)
 */
import {
  statsDates, buildStatsQuery, parseStatsResponse, buildStatsEmbed, buildDiscordPayload,
  runStats, formatDateEs, flagEmoji, formatInt, DEFAULT_SITE_TAG, DEFAULT_STATS_URL,
} from "../functions/ffl-stats.mjs";

let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log(`  PASS ${name}`);
  else { failures += 1; console.log(`  FAIL ${name} ${extra}`); }
}

const ACC = "843287f477ebc60deae1f7b3f2ca4083";
const TAG = "3946cc5b1a42425aa99006e584783cf6";
const WEBHOOK = "https://discord.com/api/webhooks/123456789/abcdef";

console.log("dates & formatting");
{
  const d = statsDates(Date.UTC(2026, 11, 29, 8, 0, 0));
  check("day = yesterday UTC", d.day === "2026-12-28", JSON.stringify(d));
  check("prev = two days ago UTC", d.prev === "2026-12-27", JSON.stringify(d));
  check("formatDateEs", formatDateEs("2026-12-28") === "lunes, 28 de diciembre de 2026", formatDateEs("2026-12-28"));
  check("flag ES", flagEmoji("ES") === "🇪🇸");
  check("flag T1 -> globe", flagEmoji("T1") === "🌐");
  check("formatInt", formatInt(1234567) === "1.234.567", formatInt(1234567));
}

console.log("query");
{
  const q = buildStatsQuery({ accountTag: ACC, siteTag: TAG, day: "2026-12-28", prev: "2026-12-27" });
  check("query has aliases", ["day:", "prev:", "pages:", "countries:", "referrers:"].every((k) => q.includes(k)));
  check("query has both dates", q.includes('date_geq: "2026-12-28"') && q.includes('date_geq: "2026-12-27"'));
  check("query has site tag", q.includes(TAG));
  check("pages ordered by count", /pages:[\s\S]*orderBy: \[count_DESC\]/.test(q));
  let threw = false;
  try { buildStatsQuery({ accountTag: ACC, siteTag: 'x"; drop', day: "2026-12-28", prev: "2026-12-27" }); } catch { threw = true; }
  check("rejects bad site tag", threw);
  threw = false;
  try { buildStatsQuery({ accountTag: ACC, siteTag: TAG, day: "28-12-2026", prev: "2026-12-27" }); } catch { threw = true; }
  check("rejects bad date", threw);
}

const sample = {
  data: { viewer: { accounts: [{
    day: [{ count: 120, sum: { visits: 50 } }],
    prev: [{ count: 80, sum: { visits: 40 } }],
    pages: [
      { count: 40, sum: { visits: 20 }, dimensions: { requestPath: "/" } },
      { count: 15, sum: { visits: 10 }, dimensions: { requestPath: "/matches/all" } },
    ],
    countries: [
      { count: 60, sum: { visits: 30 }, dimensions: { countryName: "ES" } },
      { count: 20, sum: { visits: 10 }, dimensions: { countryName: "AR" } },
    ],
    referrers: [
      { count: 20, sum: { visits: 15 }, dimensions: { refererHost: "discord.com" } },
      { count: 10, sum: { visits: 5 }, dimensions: { refererHost: "" } },
    ],
  }] } },
};
const emptyStats = parseStatsResponse({ data: { viewer: { accounts: [{}] } } });

console.log("parse");
{
  const s = parseStatsResponse(sample);
  check("day totals", s.day.pageviews === 120 && s.day.visits === 50);
  check("prev totals", s.prev.pageviews === 80 && s.prev.visits === 40);
  check("pages list", s.pages.length === 2 && s.pages[0].key === "/");
  check("countries list", s.countries[0].key === "ES");
  let threw = false;
  try { parseStatsResponse({ errors: [{ message: "boom" }] }); } catch (e) { threw = /boom/.test(e.message); }
  check("throws on GraphQL errors", threw);
  check("missing rows -> zeros", emptyStats.day.visits === 0 && emptyStats.day.pageviews === 0 && emptyStats.pages.length === 0);
}

console.log("embed");
{
  const s = parseStatsResponse(sample);
  const e = buildStatsEmbed(s, { day: "2026-12-28", serverPageviews: 160 });
  check("title", /Tráfico de ayer/.test(e.title));
  check("visits field + delta", e.fields[0].value.includes("50") && e.fields[0].value.includes("▲ 25 %"), e.fields[0].value);
  check("pageviews field + per visit + sin adblock", e.fields[1].value.includes("120") && e.fields[1].value.includes("2,4 por visita") && e.fields[1].value.includes("sin adblock"), e.fields[1].value);
  check("adblock field pct + server total", e.fields[2].name === "🛡️ Adblock (est.)" && e.fields[2].value.includes("25 %") && e.fields[2].value.includes("160 págs. en servidor"), e.fields[2].value);
  check("pages field", e.fields[3].value.includes("/") && e.fields[3].value.includes("40") && e.fields[3].value.includes("/matches/all"), e.fields[3].value);
  check("countries field with flag", e.fields[4].value.includes("🇪🇸 ES") && e.fields[4].value.includes("30"), e.fields[4].value);
  check("referrers exclude empty", e.fields[5].value.includes("discord.com") && !e.fields[5].value.includes("•  —"), e.fields[5].value);
  check("embed has 6 fields", e.fields.length === 6);

  const eNoServer = buildStatsEmbed(s, { day: "2026-12-28" });
  check("no server count -> dash", eNoServer.fields[2].value.includes("—") && eNoServer.fields[2].value.includes("no disponible"), eNoServer.fields[2].value);

  const eServerOnly = buildStatsEmbed(emptyStats, { day: "2026-12-28", serverPageviews: 9 });
  check("server-only day still renders", Array.isArray(eServerOnly.fields) && eServerOnly.fields[2].value.includes("100 %") && eServerOnly.fields[2].value.includes("9 págs. en servidor"), JSON.stringify(eServerOnly.fields?.[2]));
  check("server >= rum never negative", buildStatsEmbed(s, { day: "2026-12-28", serverPageviews: 100 }).fields[2].value.includes("**0 %**"));

  const noRef = parseStatsResponse({ data: { viewer: { accounts: [{
    day: [{ count: 5, sum: { visits: 3 } }], prev: [], pages: [], countries: [],
    referrers: [{ count: 5, sum: { visits: 3 }, dimensions: { refererHost: "futsalfusionleague.pages.dev" } }],
  }] } } });
  const e3 = buildStatsEmbed(noRef, { day: "2026-12-28" });
  check("self referrer hidden -> directo", e3.fields[5].value === "Directo / sin referencia", e3.fields[5].value);
  check("no prev data delta", e3.fields[0].value.includes("sin datos del día anterior"), e3.fields[0].value);

  const e4 = buildStatsEmbed(emptyStats, { day: "2026-12-28" });
  check("no data message", /Sin datos/.test(e4.description) && !e4.fields);
  check("no data when server is 0 too", !buildStatsEmbed(emptyStats, { day: "2026-12-28", serverPageviews: 0 }).fields);

  const payload = buildDiscordPayload(e);
  check("payload shape", payload.username === "FFL Stats" && payload.embeds.length === 1 && payload.allowed_mentions.parse.length === 0);
}

console.log("runStats (fake fetch)");
{
  const mkFetch = (overrides = {}) => {
    const calls = [];
    const fetchImpl = async (url, opts) => {
      const u = String(url);
      calls.push({ url: u, opts });
      if (u.includes("graphql")) {
        if (overrides.graphql) return overrides.graphql();
        return new Response(JSON.stringify(sample), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("/api/stats/daily")) {
        if (overrides.stats) return overrides.stats(u);
        return new Response(JSON.stringify({ day: "2026-12-28", pageviews: 160 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("discord.com")) return new Response(null, { status: 204 });
      return new Response("not found", { status: 404 });
    };
    return { calls, fetchImpl };
  };

  const baseEnv = { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok", CF_WA_SITE_TAG: TAG, GW_SECRET: "gwsecret" };

  const { calls, fetchImpl } = mkFetch();
  const logs = [];
  const res = await runStats({ env: baseEnv, nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl, log: (m) => logs.push(m) });
  check("ok result incl. server count", res.ok === true && res.date === "2026-12-28" && res.visits === 50 && res.pageviews === 120 && res.serverPageviews === 160 && res.discordStatus === 204, JSON.stringify(res));
  check("three calls: graphql, stats, discord", calls.length === 3, String(calls.length));
  check("graphql call auth", calls[0].url.includes("graphql") && calls[0].opts.headers.Authorization === "Bearer tok" && calls[0].opts.body.includes(TAG));
  check("stats call url + auth", calls[1].url.startsWith(DEFAULT_STATS_URL) && calls[1].url.includes("day=2026-12-28") && calls[1].opts.headers.Authorization === "Bearer gwsecret", calls[1].url + " | " + JSON.stringify(calls[1].opts.headers));
  check("discord call wait=true", calls[2].url.startsWith("https://discord.com/api/webhooks/123456789/abcdef") && calls[2].url.includes("wait=true"), calls[2].url);
  const sent = JSON.parse(calls[2].opts.body);
  check("discord payload embed with 6 fields", sent.embeds[0].fields.length === 6 && sent.embeds[0].fields[2].value.includes("25 %"));
  check("log line includes server", logs.length === 1 && /visits=50 pageviews=120 server=160/.test(logs[0]), JSON.stringify(logs));

  // fallback to CF_API_TOKEN + no GW_SECRET -> server count skipped
  {
    const t = mkFetch();
    const res2 = await runStats({ env: { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_API_TOKEN: "kvtok" }, nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl: t.fetchImpl });
    check("falls back to CF_API_TOKEN + default site tag", res2.ok && t.calls[0].opts.headers.Authorization === "Bearer kvtok" && t.calls[0].opts.body.includes(DEFAULT_SITE_TAG));
    check("no secret -> skips server call", t.calls.length === 2 && res2.serverPageviews === null, String(t.calls.length));
    const sent2 = JSON.parse(t.calls[1].opts.body);
    check("no secret -> adblock dash in embed", sent2.embeds[0].fields[2].value.includes("—"));
  }

  // STATS_SECRET overrides GW_SECRET, STATS_URL overrides endpoint
  {
    const t = mkFetch();
    const res3 = await runStats({
      env: { ...baseEnv, STATS_SECRET: "statsec", STATS_URL: "https://stats.example.test/daily" },
      nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl: t.fetchImpl,
    });
    check("STATS_SECRET/STATS_URL overrides", res3.ok && t.calls[1].url.startsWith("https://stats.example.test/daily?day=2026-12-28") && t.calls[1].opts.headers.Authorization === "Bearer statsec", t.calls[1].url + " | " + t.calls[1].opts.headers.Authorization);
  }

  // stats endpoint failure -> summary still sent without server count
  {
    const t = mkFetch({ stats: () => new Response("no auth", { status: 401 }) });
    const log2 = [];
    const res4 = await runStats({ env: baseEnv, nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl: t.fetchImpl, log: (m) => log2.push(m) });
    check("server count HTTP error tolerated", res4.ok && res4.serverPageviews === null && res4.discordStatus === 204, JSON.stringify(res4));
    check("server count error logged", log2.some((m) => /server count HTTP 401/.test(m)), JSON.stringify(log2));
    const sent4 = JSON.parse(t.calls[2].opts.body);
    check("server error -> adblock dash", sent4.embeds[0].fields[2].value.includes("—"));
  }

  let threw = "";
  try { await runStats({ env: { CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok" }, fetchImpl }); } catch (e) { threw = e.message; }
  check("missing webhook error", /DISCORD_STATS_WEBHOOK/.test(threw), threw);

  threw = "";
  try { await runStats({ env: { DISCORD_STATS_WEBHOOK: "https://example.com/hook", CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok" }, fetchImpl }); } catch (e) { threw = e.message; }
  check("non-discord webhook rejected", /Discord webhook/.test(threw), threw);

  threw = "";
  try {
    await runStats({
      env: { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok" },
      fetchImpl: async () => new Response(JSON.stringify({ errors: [{ message: "no auth" }] }), { status: 200 }),
    });
  } catch (e) { threw = e.message; }
  check("graphql error surfaced", /no auth/.test(threw), threw);

  threw = "";
  try {
    await runStats({
      env: { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok" },
      fetchImpl: async (url) => String(url).includes("graphql")
        ? new Response("nope", { status: 403 })
        : new Response(null, { status: 204 }),
    });
  } catch (e) { threw = e.message; }
  check("graphql HTTP error surfaced", /HTTP 403/.test(threw), threw);
}

console.log(failures ? `\n${failures} FAILURES` : "\nALL PASS");
process.exit(failures ? 1 : 0);
