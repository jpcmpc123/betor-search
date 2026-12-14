import {
  buildMagnetUri,
  cleanFallbackTitle,
  parseHumanSize,
} from '../catalog-utils.mjs';

export const DEFAULT_NYAA_URL = 'https://nyaa.si';
const CACHE_TTL_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 150;

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .trim();
}

function readXmlTag(block, tagName) {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, 'i'));
  return m ? decodeXmlEntities(m[1]) : '';
}

function extractNyaaLanguages(title, categoryId = '') {
  const langs = [];
  const add = (l) => {
    if (!langs.includes(l)) langs.push(l);
  };
  const upper = String(title || '').toUpperCase();
  if (
    upper.includes('PT-BR') ||
    upper.includes('PTBR') ||
    upper.includes('PORTUGUES') ||
    upper.includes('PORTUGUÊS') ||
    upper.includes('DUBLADO') ||
    upper.includes('BRAZILIAN') ||
    upper.includes('DUAL')
  ) {
    add('pt-BR');
  }
  if (upper.includes('DUAL') || upper.includes('[ENG]') || upper.includes('ENGLISH') || categoryId === '1_2') {
    add('en');
  }
  if (upper.includes('[JAP]') || upper.includes('JAPANESE') || categoryId === '1_4') {
    add('ja');
  }
  if (langs.length === 0) {
    add('en');
  }
  return langs;
}

function extractNyaaSeasonsAndEpisodes(title) {
  const seasons = new Set();
  const episodes = [];
  const seen = new Set();
  const text = String(title || '');

  for (const m of text.matchAll(/\bS(\d{1,2})E(\d{1,3})(?:-(\d{1,3}))?\b/gi)) {
    const s = Number(m[1]);
    const e1 = Number(m[2]);
    const e2 = m[3] ? Number(m[3]) : e1;
    if (s > 0) seasons.add(s);
    if (s > 0 && e1 > 0) {
      for (let ep = e1; ep <= Math.min(e2, e1 + 30); ep++) {
        const key = `${s}:${ep}`;
        if (!seen.has(key)) {
          seen.add(key);
          episodes.push({ season: s, episode: ep });
        }
      }
    }
  }

  if (episodes.length === 0) {
    const dashEp = text.match(/\s-\s(\d{1,3})(?:\s*(?:END|FINAL|v\d+)?\s*(?:\[|\(|$))/i);
    if (dashEp) {
      const ep = Number(dashEp[1]);
      if (ep > 0) {
        const sMatch = text.match(/\bS(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s*Season\b/i);
        const s = sMatch ? Number(sMatch[1] || sMatch[2]) : 1;
        seasons.add(s);
        episodes.push({ season: s, episode: ep });
      }
    }
  }

  return {
    seasons: Array.from(seasons).sort((a, b) => a - b),
    episodes,
  };
}

export function parseNyaaRss(xmlText, limit = 50) {
  const items = [];
  const rawXml = String(xmlText || '');
  const itemMatches = rawXml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    if (items.length >= limit) break;
    const block = match[1];
    const title = readXmlTag(block, 'title');
    const infoHash = readXmlTag(block, 'nyaa:infoHash').toLowerCase();
    const guid = readXmlTag(block, 'guid');
    const link = readXmlTag(block, 'link');
    const pubDate = readXmlTag(block, 'pubDate');
    const sizeStr = readXmlTag(block, 'nyaa:size');
    const seedsStr = readXmlTag(block, 'nyaa:seeders');
    const peersStr = readXmlTag(block, 'nyaa:leechers');
    const categoryId = readXmlTag(block, 'nyaa:categoryId');

    if (!title || !/^[0-9a-f]{40}$/i.test(infoHash)) continue;

    const magnetURI = buildMagnetUri(infoHash, title);
    const { seasons, episodes } = extractNyaaSeasonsAndEpisodes(title);
    const isMovie = /\b(?:movie|filme|gekijouban)\b/i.test(title) && seasons.length === 0 && episodes.length === 0;
    const insertedTs = Date.parse(pubDate);

    items.push({
      id: `nyaa:${infoHash}`,
      provider_slug: 'nyaa',
      provider_url: guid || link || `${DEFAULT_NYAA_URL}/?q=${encodeURIComponent(infoHash)}`,
      imdb_id: '',
      tmdb_id: '',
      item_type: isMovie ? 'movie' : 'tv',
      magnet_uri: magnetURI,
      magnet_xt: `urn:btih:${infoHash}`,
      magnet_dn: cleanFallbackTitle(title) || title,
      torrent_name: title,
      torrent_num_seeds: Number.parseInt(seedsStr, 10) || 0,
      torrent_num_peers: Number.parseInt(peersStr, 10) || 0,
      torrent_size: parseHumanSize(sizeStr),
      languages: extractNyaaLanguages(title, categoryId),
      episodes,
      seasons,
      inserted_at: Number.isNaN(insertedTs) ? '' : new Date(insertedTs).toISOString(),
      source: 'nyaa',
      _info_hash: infoHash,
    });
  }
  return items;
}

export function createNyaaClient(options = {}) {
  const baseUrl = String(options.baseUrl ?? process.env.NYAA_URL ?? DEFAULT_NYAA_URL).trim().replace(/\/+$/, '');
  const envEnabled = process.env.NYAA_ENABLED !== 'false' && process.env.NYAA_ENABLED !== '0';
  const enabledFlag = options.enabled !== undefined ? Boolean(options.enabled) : envEnabled;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs ?? 6000) || 6000);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const cache = new Map();
  let cooldownUntil = 0;

  function enabled() {
    return enabledFlag && Boolean(baseUrl) && typeof fetchImpl === 'function';
  }

  async function search(query, { category = '1_0', limit = 40 } = {}) {
    if (!enabled()) return [];
    const trimmed = String(query ?? '').trim();
    const cacheKey = `${category}::${trimmed.toLowerCase()}::${limit}`;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (Date.now() < cooldownUntil) return [];

    try {
      const url = new URL(`${baseUrl}/`);
      url.searchParams.set('page', 'rss');
      url.searchParams.set('c', category);
      if (trimmed) url.searchParams.set('q', trimmed);

      const resp = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/rss+xml, application/xml, text/xml',
          'User-Agent': 'betor-search/1.0',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status === 429 || resp.status === 403 || resp.status >= 500) {
        cooldownUntil = Date.now() + COOLDOWN_MS;
        return [];
      }
      if (!resp.ok) return [];

      const xml = await resp.text();
      const parsed = parseNyaaRss(xml, limit);
      if (cache.size >= MAX_CACHE_ENTRIES) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(cacheKey, { value: parsed, expiresAt: Date.now() + CACHE_TTL_MS });
      return parsed;
    } catch {
      return [];
    }
  }

  async function fetchRecentPTBR({ queries = ['PT-BR', 'Dublado'], limitPerQuery = 60, delayMs = 350 } = {}) {
    if (!enabled()) return [];
    const collected = [];
    const seen = new Set();

    for (let i = 0; i < queries.length; i++) {
      const items = await search(queries[i], { category: '1_0', limit: limitPerQuery });
      for (const item of items) {
        if (!item._info_hash || seen.has(item._info_hash)) continue;
        seen.add(item._info_hash);
        collected.push(item);
      }
      if (i < queries.length - 1 && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    return collected;
  }

  return {
    enabled,
    baseUrl: () => baseUrl,
    search,
    fetchRecentPTBR,
  };
}
