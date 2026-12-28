/**
 * Offline test harness for functions/ffl-stats.mjs (no credentials, no network).
 * Run: node tests/test-stats.mjs   (from the ffl-cron repo root)
 */
import {
  statsDates, buildStatsQuery, parseStatsResponse, buildStatsEmbed, buildDiscordPayload,
  runStats, formatDateEs, flagEmoji, formatInt, DEFAULT_SITE_TAG,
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
  const empty = parseStatsResponse({ data: { viewer: { accounts: [{}] } } });
  check("missing rows -> zeros", empty.day.visits === 0 && empty.day.pageviews === 0 && empty.pages.length === 0);
}

console.log("embed");
{
  const s = parseStatsResponse(sample);
  const e = buildStatsEmbed(s, { day: "2026-12-28" });
  check("title", /Tráfico de ayer/.test(e.title));
  check("visits field + delta", e.fields[0].value.includes("50") && e.fields[0].value.includes("▲ 25 %"), e.fields[0].value);
  check("pageviews field + per visit", e.fields[1].value.includes("120") && e.fields[1].value.includes("2,4 por visita"), e.fields[1].value);
  check("pages field", e.fields[2].value.includes("/") && e.fields[2].value.includes("40") && e.fields[2].value.includes("/matches/all"));
  check("countries field with flag", e.fields[3].value.includes("🇪🇸 ES") && e.fields[3].value.includes("30"), e.fields[3].value);
  check("referrers exclude empty", e.fields[4].value.includes("discord.com") && !e.fields[4].value.includes("•  —"), e.fields[4].value);

  const noRef = parseStatsResponse({ data: { viewer: { accounts: [{
    day: [{ count: 5, sum: { visits: 3 } }], prev: [], pages: [], countries: [],
    referrers: [{ count: 5, sum: { visits: 3 }, dimensions: { refererHost: "futsalfusionleague.pages.dev" } }],
  }] } } });
  const e3 = buildStatsEmbed(noRef, { day: "2026-12-28" });
  check("self referrer hidden -> directo", e3.fields[4].value === "Directo / sin referencia", e3.fields[4].value);
  check("no prev data delta", e3.fields[0].value.includes("sin datos del día anterior"), e3.fields[0].value);

  const e4 = buildStatsEmbed(parseStatsResponse({ data: { viewer: { accounts: [{}] } } }), { day: "2026-12-28" });
  check("no data message", /Sin datos/.test(e4.description) && !e4.fields);

  const payload = buildDiscordPayload(e);
  check("payload shape", payload.username === "FFL Stats" && payload.embeds.length === 1 && payload.allowed_mentions.parse.length === 0);
}

console.log("runStats (fake fetch)");
{
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes("graphql")) return new Response(JSON.stringify(sample), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response(null, { status: 204 });
  };
  const logs = [];
  const res = await runStats({
    env: { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_ANALYTICS_TOKEN: "tok", CF_WA_SITE_TAG: TAG },
    nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl, log: (m) => logs.push(m),
  });
  check("ok result", res.ok === true && res.date === "2026-12-28" && res.visits === 50 && res.pageviews === 120 && res.discordStatus === 204, JSON.stringify(res));
  check("graphql call auth", calls[0].url.includes("graphql") && calls[0].opts.headers.Authorization === "Bearer tok" && calls[0].opts.body.includes(TAG));
  check("discord call wait=true", calls[1].url.startsWith("https://discord.com/api/webhooks/123456789/abcdef") && calls[1].url.includes("wait=true"), calls[1].url);
  const sent = JSON.parse(calls[1].opts.body);
  check("discord payload embed", sent.embeds[0].fields.length === 5);
  check("log line", logs.length === 1 && /visits=50 pageviews=120/.test(logs[0]), JSON.stringify(logs));

  calls.length = 0;
  const res2 = await runStats({ env: { DISCORD_STATS_WEBHOOK: WEBHOOK, CF_ACCOUNT_ID: ACC, CF_API_TOKEN: "kvtok" }, nowMs: Date.UTC(2026, 11, 29, 8), fetchImpl });
  check("falls back to CF_API_TOKEN + default site tag", res2.ok && calls[0].opts.headers.Authorization === "Bearer kvtok" && calls[0].opts.body.includes(DEFAULT_SITE_TAG));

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
