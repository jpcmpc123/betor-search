import crypto from 'node:crypto';
import {
  cleanFallbackTitle,
  extractDNFromMagnet,
  extractImdbId,
  extractInfoHash,
  extractProviderSlugFromUrl,
  inferMediaType,
  mapAudioLabelsToLanguages,
  normalizeMediaType,
  parseHumanSize,
} from './catalog-utils.mjs';

export const DEFAULT_TORRENT_INDEXER_URL = 'https://torrent-indexer.darklyn.org';
const SEARCH_TTL_MS = 10 * 60 * 1000;
const STATS_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_COOLDOWN_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 300;

function foldSearchText(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeIsoTimestamp(raw) {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  const ts = Date.parse(str);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toISOString();
}

export function buildDefaultSeedQueries(now = new Date()) {
  const year = now.getUTCFullYear();
  const prev = year - 1;
  return [
    '',
    String(year),
    String(prev),
    `1080p ${year}`,
    `2160p ${year}`,
    `WEB-DL ${year}`,
    `BluRay ${prev}`,
    `Temporada ${year}`,
    `S01 ${year}`,
    `S02 ${year}`,
    `DUAL ${year}`,
    `Dublado ${year}`,
    'vacatorrent',
    'bludv',
  ];
}

function extractSeasonsAndEpisodes(releaseTitle, originalTitle, detailsUrl) {
  const seasons = new Set();
  const episodes = [];
  const episodeSeen = new Set();

  const textInputs = [releaseTitle, originalTitle];
  for (const text of textInputs) {
    if (!text) continue;
    for (const m of String(text).matchAll(/\bS(\d{1,2})E(\d{1,3})(?:-(\d{1,3}))?\b/gi)) {
      const season = Number(m[1]);
      const epStart = Number(m[2]);
      const epEnd = m[3] ? Number(m[3]) : epStart;
      if (season > 0) seasons.add(season);
      if (season > 0 && epStart > 0) {
        const limit = Math.min(epEnd, epStart + 30);
        for (let ep = epStart; ep <= limit; ep++) {
          const key = `${season}:${ep}`;
          if (!episodeSeen.has(key)) {
            episodeSeen.add(key);
            episodes.push({ season, episode: ep });
          }
        }
      }
    }
    for (const m of String(text).matchAll(/\bS(\d{1,2})\b/gi)) {
      const s = Number(m[1]);
      if (s > 0 && s < 60) seasons.add(s);
    }
    for (const m of String(text).matchAll(/\b(\d{1,2})[ªºa]?\s*Temporada\b|\bTemporada\s*(\d{1,2})\b/gi)) {
      const s = Number(m[1] || m[2]);
      if (s > 0 && s < 60) seasons.add(s);
    }
  }

  if (detailsUrl) {
    for (const m of String(detailsUrl).matchAll(/(?:^|[-_/])(\d{1,2})a?-temporada(?:[-_/]|$)|temporada-(\d{1,2})(?:[-_/]|$)/gi)) {
      const s = Number(m[1] || m[2]);
      if (s > 0 && s < 60) seasons.add(s);
    }
  }

  return {
    seasons: Array.from(seasons).sort((a, b) => a - b),
    episodes,
  };
}

export function normalizeTorrentIndexerItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const magnetURI = String(raw.magnet_link || raw.magnet_uri || '').trim();
  if (!magnetURI.toLowerCase().startsWith('magnet:')) {
    return null;
  }

  const infoHash = extractInfoHash(magnetURI, raw.info_hash || raw.magnet_xt);
  const magnetDN = extractDNFromMagnet(magnetURI);
  const releaseTitle = String(raw.title || raw.torrent_name || magnetDN || '').trim();
  const originalTitle = String(raw.original_title || '').trim();
  if (!releaseTitle && !originalTitle) return null;

  const displayName = releaseTitle || originalTitle;
  const detailsUrl = String(raw.details || raw.provider_url || '').trim();
  const providerSlug = String(raw.provider_slug || '').trim() || extractProviderSlugFromUrl(detailsUrl);
  const imdbID = extractImdbId(raw.imdb || raw.imdb_id);
  const sizeBytes = parseHumanSize(raw.size) || Number(raw.torrent_size || 0);
  const numSeeds = Math.max(0, Number.parseInt(raw.seed_count ?? raw.torrent_num_seeds ?? 0, 10) || 0);
  const numPeers = Math.max(0, Number.parseInt(raw.leech_count ?? raw.torrent_num_peers ?? 0, 10) || 0);

  const torrentFiles = Array.isArray(raw.files)
    ? raw.files
        .map((f) => (typeof f === 'string' ? f.trim() : String(f?.path || '').trim()))
        .filter(Boolean)
    : [];

  const languages = mapAudioLabelsToLanguages(raw.audio, `${releaseTitle} ${originalTitle}`);
  const { seasons, episodes } = extractSeasonsAndEpisodes(releaseTitle, originalTitle, detailsUrl);
  const combinedHint = `${releaseTitle} ${originalTitle} ${detailsUrl}`;

  let itemType = normalizeMediaType(raw.item_type);
  if (!itemType) {
    if (
      seasons.length > 0 ||
      episodes.length > 0 ||
      /\/tv-shows\/|-temporada\b|\btemporada\b|\bEpis[oó]dio\b/i.test(combinedHint)
    ) {
      itemType = 'tv';
    } else {
      itemType = inferMediaType({ seasons, episodes }, displayName) || 'movie';
    }
  }

  const insertedAt = normalizeIsoTimestamp(raw.date || raw.inserted_at);
  const yearMatch = String(raw.year || '').trim().match(/^(19|20)\d{2}$/);
  const yearStr = yearMatch ? yearMatch[0] : '';

  const id = infoHash
    ? `ti:${infoHash}`
    : `ti:${crypto.createHash('sha1').update(magnetURI).digest('hex').slice(0, 16)}`;

  return {
    id,
    provider_slug: providerSlug,
    provider_url: detailsUrl,
    imdb_id: imdbID,
    tmdb_id: String(raw.tmdb_id || '').trim(),
    item_type: itemType,
    magnet_uri: magnetURI,
    magnet_xt: infoHash ? `urn:btih:${infoHash}` : String(raw.magnet_xt || '').trim(),
    magnet_dn: magnetDN || displayName,
    torrent_name: displayName,
    torrent_num_seeds: numSeeds,
    torrent_num_peers: numPeers,
    torrent_files: torrentFiles,
    torrent_size: sizeBytes,
    languages,
    episodes,
    seasons,
    inserted_at: insertedAt,
    source: 'torrent-indexer',
    _original_title: cleanFallbackTitle(originalTitle) || originalTitle,
    _raw_original_title: originalTitle,
    _year: yearStr,
    _info_hash: infoHash,
  };
}

function canonicalItemKey(item) {
  const hash = extractInfoHash(item);
  if (hash) return `btih:${hash}`;
  const magnet = String(item?.magnet_uri || '').trim();
  return magnet ? `magnet:${magnet}` : '';
}

function mergeLanguages(existing, incoming) {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing;
  const out = Array.isArray(existing) ? [...existing] : [];
  for (const lang of incoming) {
    if (lang && !out.includes(lang)) out.push(lang);
  }
  return out;
}

export function dedupeAndMergeRawItems(primaryItems = [], secondaryItems = []) {
  const result = [];
  const keyToIdx = new Map();
  const imdbToTitleInfo = new Map();

  for (const item of primaryItems) {
    if (!item || typeof item !== 'object') continue;
    const copy = { ...item };
    const idx = result.length;
    result.push(copy);

    const key = canonicalItemKey(copy);
    if (key && !keyToIdx.has(key)) {
      keyToIdx.set(key, idx);
    }

    const imdb = extractImdbId(copy.imdb_id);
    const tmdb = String(copy.tmdb_id || '').trim();
    const type = normalizeMediaType(copy.item_type);
    if (imdb && tmdb && !imdbToTitleInfo.has(imdb)) {
      imdbToTitleInfo.set(imdb, { tmdb_id: tmdb, item_type: type });
    }
  }

  let addedCount = 0;
  let enrichedCount = 0;

  for (const rawSec of secondaryItems) {
    if (!rawSec || typeof rawSec !== 'object') continue;
    const key = canonicalItemKey(rawSec);
    if (!key) continue;

    if (keyToIdx.has(key)) {
      const idx = keyToIdx.get(key);
      const target = result[idx];
      let touched = false;
      if (!(Number(target.torrent_size) > 0) && Number(rawSec.torrent_size) > 0) {
        target.torrent_size = Number(rawSec.torrent_size);
        touched = true;
      }
      if (!(Number(target.torrent_num_seeds) > 0) && Number(rawSec.torrent_num_seeds) > 0) {
        target.torrent_num_seeds = Number(rawSec.torrent_num_seeds);
        touched = true;
      }
      if (!(Number(target.torrent_num_peers) > 0) && Number(rawSec.torrent_num_peers) > 0) {
        target.torrent_num_peers = Number(rawSec.torrent_num_peers);
        touched = true;
      }
      if (!target.imdb_id && rawSec.imdb_id) {
        target.imdb_id = rawSec.imdb_id;
        touched = true;
      }
      if ((!Array.isArray(target.languages) || target.languages.length === 0) && rawSec.languages?.length) {
        target.languages = mergeLanguages(target.languages, rawSec.languages);
        touched = true;
      }
      if (touched) enrichedCount++;
      continue;
    }

    const secCopy = { ...rawSec };
    const imdb = extractImdbId(secCopy.imdb_id);
    if (!secCopy.tmdb_id && imdb && imdbToTitleInfo.has(imdb)) {
      const linked = imdbToTitleInfo.get(imdb);
      secCopy.tmdb_id = linked.tmdb_id;
      if (linked.item_type) secCopy.item_type = linked.item_type;
    }

    keyToIdx.set(key, result.length);
    result.push(secCopy);
    addedCount++;
  }

  return {
    items: result,
    addedCount,
    enrichedCount,
  };
}

const STOPWORDS = new Set(['o', 'a', 'os', 'as', 'um', 'uma', 'de', 'da', 'do', 'dos', 'das', 'the', 'of', 'and', 'in', 'to']);

function significantTokens(normalizedTitle) {
  const tokens = normalizedTitle.split(' ').filter(Boolean);
  const meaningful = tokens.filter((t) => !STOPWORDS.has(t) && (t.length >= 2 || /^\d+$/.test(t)));
  return meaningful.length > 0 ? meaningful : tokens;
}

export function matchesTitleDetail(rawItem, { mediaType = '', imdbID = '', title = '', originalTitle = '', year = '' } = {}) {
  if (!rawItem) return false;
  const targetImdb = extractImdbId(imdbID);
  const itemImdb = extractImdbId(rawItem.imdb_id);

  if (targetImdb && itemImdb) {
    return targetImdb === itemImdb;
  }

  const normType = normalizeMediaType(mediaType);
  const itemType = normalizeMediaType(rawItem.item_type);
  if (normType && itemType && normType !== itemType) {
    return false;
  }

  const itemNames = [
    cleanFallbackTitle(rawItem.torrent_name || ''),
    rawItem._original_title || '',
    rawItem.torrent_name || '',
    rawItem.magnet_dn || '',
  ]
    .map(foldSearchText)
    .filter((s) => s.length >= 3);

  const releaseHay = foldSearchText(`${rawItem.torrent_name || ''} ${rawItem._raw_original_title || ''} ${rawItem.magnet_dn || ''}`);
  const targetTitles = [title, originalTitle].map(foldSearchText).filter((t) => t.length >= 3);

  if (targetTitles.length === 0) {
    return Boolean(targetImdb && targetImdb === itemImdb);
  }

  let titleMatched = false;
  for (const target of targetTitles) {
    const cleanHits = itemNames.slice(0, 2);
    if (cleanHits.some((cand) => cand === target)) {
      titleMatched = true;
      break;
    }
    const tokens = significantTokens(target);
    if (tokens.length === 0) continue;
    const hayWords = new Set(releaseHay.split(' ').filter(Boolean));
    if (tokens.every((tok) => hayWords.has(tok))) {
      titleMatched = true;
      break;
    }
  }

  if (!titleMatched) return false;

  if (normType === 'movie' && year && /^\d{4}$/.test(String(year))) {
    const targetYear = Number(year);
    const releaseYearMatch = `${rawItem.torrent_name || ''} ${rawItem._year || ''}`.match(/\b(19\d{2}|20\d{2})\b/);
    if (releaseYearMatch) {
      const releaseYear = Number(releaseYearMatch[1]);
      if (Math.abs(releaseYear - targetYear) > 1) {
        return false;
      }
    }
  }

  return true;
}

export function createTorrentIndexerClient(options = {}) {
  const baseUrlRaw = options.baseUrl ?? process.env.TORRENT_INDEXER_URL ?? DEFAULT_TORRENT_INDEXER_URL;
  const cleanBase = String(baseUrlRaw || '').trim().replace(/\/+$/, '');
  const envEnabled =
    process.env.TORRENT_INDEXER_ENABLED !== 'false' && process.env.TORRENT_INDEXER_ENABLED !== '0';
  const enabledFlag = options.enabled !== undefined ? Boolean(options.enabled) : envEnabled;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs ?? process.env.TORRENT_INDEXER_TIMEOUT_MS ?? 7000) || 7000);
  const defaultDelayMs = Math.max(0, Number(options.delayMs ?? 450));
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const searchCache = new Map();
  const searchInflight = new Map();
  let statsCache = null;
  let rateLimitedUntil = 0;

  function enabled() {
    return enabledFlag && Boolean(cleanBase) && typeof fetchImpl === 'function';
  }

  function baseUrl() {
    return cleanBase;
  }

  function setSearchCache(key, value) {
    if (searchCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = searchCache.keys().next().value;
      searchCache.delete(oldestKey);
    }
    searchCache.set(key, { value, expiresAt: Date.now() + SEARCH_TTL_MS });
  }

  async function search(query, { limit = 50, bypassRateLimitWait = false } = {}) {
    if (!enabled()) return [];
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
    const trimmedQuery = String(query ?? '').trim();
    const cacheKey = `${trimmedQuery.toLowerCase()}::${safeLimit}`;

    const cached = searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    if (!bypassRateLimitWait && Date.now() < rateLimitedUntil) {
      return [];
    }

    if (searchInflight.has(cacheKey)) {
      return searchInflight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        const url = new URL(`${cleanBase}/search`);
        if (trimmedQuery) {
          url.searchParams.set('q', trimmedQuery);
        }
        url.searchParams.set('limit', String(safeLimit));

        const resp = await fetchImpl(url.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (resp.status === 429) {
          rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          const err = new Error('HTTP 429');
          err.status = 429;
          throw err;
        }
        if (!resp.ok) {
          return [];
        }

        const payload = await resp.json();
        const rawResults = Array.isArray(payload?.results)
          ? payload.results
          : Array.isArray(payload)
            ? payload
            : [];
        const normalized = rawResults.map(normalizeTorrentIndexerItem).filter(Boolean);
        setSearchCache(cacheKey, normalized);
        return normalized;
      } catch (err) {
        if (err?.status === 429 && bypassRateLimitWait) {
          throw err;
        }
        return [];
      } finally {
        searchInflight.delete(cacheKey);
      }
    })();

    searchInflight.set(cacheKey, promise);
    return promise;
  }

  async function searchForTitle({ mediaType = '', imdbID = '', title = '', originalTitle = '', year = '', limit = 60 } = {}) {
    if (!enabled()) return [];

    const cleanImdb = extractImdbId(imdbID);
    const collected = [];
    const seenHashes = new Set();

    const addMatches = (items) => {
      for (const item of items) {
        if (!matchesTitleDetail(item, { mediaType, imdbID: cleanImdb, title, originalTitle, year })) {
          continue;
        }
        const key = canonicalItemKey(item);
        if (!key || seenHashes.has(key)) continue;
        seenHashes.add(key);
        collected.push(item);
      }
    };

    if (cleanImdb) {
      const imdbItems = await search(cleanImdb, { limit });
      addMatches(imdbItems);
    }

    if (collected.length < 3) {
      const queryTitle = String(title || originalTitle || '').trim();
      if (queryTitle.length >= 2) {
        const titleItems = await search(queryTitle, { limit });
        addMatches(titleItems);
      }
    }

    return collected;
  }

  async function fetchRecentBatch({
    queries = buildDefaultSeedQueries(),
    limit = 100,
    delayMs = defaultDelayMs,
    maxItems = 1400,
  } = {}) {
    if (!enabled()) return [];
    const results = [];
    const seenHashes = new Set();

    for (let i = 0; i < queries.length; i++) {
      if (results.length >= maxItems) break;
      const q = queries[i];
      let items = [];
      try {
        items = await search(q, { limit, bypassRateLimitWait: true });
      } catch (err) {
        if (err?.status === 429) {
          await new Promise((r) => setTimeout(r, Math.max(1500, delayMs * 3)));
          try {
            items = await search(q, { limit, bypassRateLimitWait: true });
          } catch {
            break;
          }
        }
      }

      for (const item of items) {
        const key = canonicalItemKey(item);
        if (!key || seenHashes.has(key)) continue;
        seenHashes.add(key);
        results.push(item);
        if (results.length >= maxItems) break;
      }

      if (i < queries.length - 1 && delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    return results;
  }

  async function getStats() {
    if (!enabled()) return null;
    if (statsCache && statsCache.expiresAt > Date.now()) {
      return statsCache.value;
    }
    try {
      const resp = await fetchImpl(`${cleanBase}/search/stats`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      statsCache = { value: data, expiresAt: Date.now() + STATS_TTL_MS };
      return data;
    } catch {
      return null;
    }
  }

  return {
    enabled,
    baseUrl,
    search,
    searchForTitle,
    fetchRecentBatch,
    getStats,
  };
}
