import {
  buildMagnetUri,
  cleanFallbackTitle,
  extractImdbId,
  normalizeMediaType,
  parseHumanSize,
} from '../catalog-utils.mjs';
import { matchesTitleDetail } from '../torrent-indexer.mjs';
import { createNyaaClient } from './nyaa.mjs';
import { createDFIndexerClient } from './dfindexer.mjs';

export const DEFAULT_EZTV_URL = 'https://eztvx.to';
export const DEFAULT_YTS_URL = 'https://yts.pw';
export const DEFAULT_APIBAY_URL = 'https://apibay.org';

const CACHE_TTL_MS = 15 * 60 * 1000;
const COOLDOWN_MS = 30 * 1000;
const MAX_CACHE_ENTRIES = 250;

function extractSEFromTitle(name) {
  const seasons = new Set();
  const episodes = [];
  const seen = new Set();
  for (const m of String(name || '').matchAll(/\bS(\d{1,2})E(\d{1,3})(?:-E?(\d{1,3}))?\b/gi)) {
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
  for (const m of String(name || '').matchAll(/\bS(\d{1,2})\b/gi)) {
    const s = Number(m[1]);
    if (s > 0 && s < 60) seasons.add(s);
  }
  return {
    seasons: Array.from(seasons).sort((a, b) => a - b),
    episodes,
  };
}

export function normalizeEztvTorrent(raw, fallbackImdb = '') {
  if (!raw || typeof raw !== 'object') return null;
  const hash = String(raw.hash || '').trim().toLowerCase();
  let magnet = String(raw.magnet_url || '').trim();
  if (!magnet && /^[0-9a-f]{40}$/i.test(hash)) {
    magnet = buildMagnetUri(hash, raw.title || raw.filename || '');
  }
  if (!magnet.toLowerCase().startsWith('magnet:')) return null;

  const title = String(raw.title || raw.filename || '').trim();
  if (!title) return null;

  const seasonNum = Number.parseInt(raw.season, 10) || 0;
  const epNum = Number.parseInt(raw.episode, 10) || 0;
  const parsedSE = extractSEFromTitle(title);
  const seasons = seasonNum > 0 && !parsedSE.seasons.includes(seasonNum)
    ? [...parsedSE.seasons, seasonNum].sort((a, b) => a - b)
    : parsedSE.seasons;
  const episodes = parsedSE.episodes.length > 0
    ? parsedSE.episodes
    : (seasonNum > 0 && epNum > 0 ? [{ season: seasonNum, episode: epNum }] : []);

  const imdbDigits = String(raw.imdb_id || '').replace(/\D/g, '');
  const imdbID = extractImdbId(fallbackImdb) || (imdbDigits ? `tt${imdbDigits}` : '');
  const dateSec = Number(raw.date_released_unix || 0);

  return {
    id: hash ? `eztv:${hash}` : `eztv:${raw.id || title}`,
    provider_slug: 'eztv',
    provider_url: String(raw.torrent_url || raw.episode_url || '').trim(),
    imdb_id: imdbID,
    tmdb_id: '',
    item_type: 'tv',
    magnet_uri: magnet,
    magnet_xt: hash ? `urn:btih:${hash}` : '',
    magnet_dn: title,
    torrent_name: title,
    torrent_num_seeds: Math.max(0, Number(raw.seeds || 0)),
    torrent_num_peers: Math.max(0, Number(raw.peers || 0)),
    torrent_size: Number(raw.size_bytes || 0) || 0,
    languages: ['en'],
    episodes,
    seasons,
    inserted_at: dateSec > 0 ? new Date(dateSec * 1000).toISOString() : '',
    source: 'eztv',
    _info_hash: hash,
  };
}

export function normalizeYtsMovie(movie) {
  if (!movie || !Array.isArray(movie.torrents)) return [];
  const baseTitle = String(movie.title_long || movie.title || '').trim();
  const imdbID = extractImdbId(movie.imdb_code || movie.imdb_id || '');
  const year = String(movie.year || '').trim();
  const out = [];

  for (const t of movie.torrents) {
    const hash = String(t?.hash || '').trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/i.test(hash)) continue;
    const quality = String(t.quality || '').trim();
    const typeLabel = String(t.type || '').trim();
    const codec = String(t.video_codec || '').trim();
    const audioCh = String(t.audio_channels || '').trim();
    const releaseName = [movie.title || baseTitle, year, quality, typeLabel, codec, audioCh, 'YTS']
      .filter(Boolean)
      .join(' ');
    const magnetURI = buildMagnetUri(hash, releaseName);
    const sizeBytes = Number(t.size_bytes || 0) || parseHumanSize(t.size || '');
    const ts = Number(t.date_uploaded_unix || 0);

    out.push({
      id: `yts:${hash}`,
      provider_slug: 'yts',
      provider_url: String(movie.url || '').trim(),
      imdb_id: imdbID,
      tmdb_id: '',
      item_type: 'movie',
      magnet_uri: magnetURI,
      magnet_xt: `urn:btih:${hash}`,
      magnet_dn: releaseName,
      torrent_name: releaseName,
      torrent_num_seeds: Math.max(0, Number(t.seeds || 0)),
      torrent_num_peers: Math.max(0, Number(t.peers || 0)),
      torrent_size: sizeBytes,
      languages: [String(movie.language || 'en').trim() || 'en'],
      episodes: [],
      seasons: [],
      inserted_at: ts > 0 ? new Date(ts * 1000).toISOString() : '',
      source: 'yts',
      _original_title: String(movie.title_english || movie.title || ''),
      _year: year,
      _info_hash: hash,
    });
  }
  return out;
}

export function normalizeApibayItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const hash = String(raw.info_hash || '').trim().toLowerCase();
  const name = String(raw.name || '').trim();
  if (!name || name === 'No results returned' || !/^[0-9a-f]{40}$/i.test(hash) || /^0{40}$/.test(hash)) {
    return null;
  }

  const cat = String(raw.category || '').trim();
  if (cat && !cat.startsWith('2')) {
    return null;
  }
  const { seasons, episodes } = extractSEFromTitle(name);
  const itemType =
    seasons.length > 0 || episodes.length > 0 || cat === '205' || cat === '208'
      ? 'tv'
      : 'movie';

  const imdbID = extractImdbId(raw.imdb || '');
  const addedSec = Number.parseInt(raw.added || 0, 10) || 0;
  const upper = name.toUpperCase();
  const langs = [];
  if (upper.includes('DUAL') || upper.includes('DUBLADO') || upper.includes('PT-BR') || upper.includes('PORTUGUES')) {
    langs.push('pt-BR');
  }
  if (!langs.includes('en') && (!langs.length || upper.includes('DUAL') || upper.includes('ENG'))) {
    langs.push('en');
  }

  return {
    id: `apibay:${hash}`,
    provider_slug: 'apibay',
    provider_url: `https://thepiratebay.org/description.php?id=${encodeURIComponent(String(raw.id || ''))}`,
    imdb_id: imdbID,
    tmdb_id: '',
    item_type: itemType,
    magnet_uri: buildMagnetUri(hash, name),
    magnet_xt: `urn:btih:${hash}`,
    magnet_dn: cleanFallbackTitle(name) || name,
    torrent_name: name,
    torrent_num_seeds: Math.max(0, Number.parseInt(raw.seeders || 0, 10) || 0),
    torrent_num_peers: Math.max(0, Number.parseInt(raw.leechers || 0, 10) || 0),
    torrent_size: Math.max(0, Number(raw.size || 0) || 0),
    languages: langs,
    episodes,
    seasons,
    inserted_at: addedSec > 0 ? new Date(addedSec * 1000).toISOString() : '',
    source: 'apibay',
    _info_hash: hash,
  };
}

export function createExtraProvidersClient(options = {}) {
  const globalEnvEnabled =
    process.env.EXTRA_PROVIDERS_ENABLED !== 'false' && process.env.EXTRA_PROVIDERS_ENABLED !== '0';
  const globalEnabled = options.enabled !== undefined ? Boolean(options.enabled) : globalEnvEnabled;

  const eztvBase = String(options.eztvUrl ?? process.env.EZTV_URL ?? DEFAULT_EZTV_URL).trim().replace(/\/+$/, '');
  const ytsBase = String(options.ytsUrl ?? process.env.YTS_URL ?? DEFAULT_YTS_URL).trim().replace(/\/+$/, '');
  const apibayBase = String(options.apibayUrl ?? process.env.APIBAY_URL ?? DEFAULT_APIBAY_URL).trim().replace(/\/+$/, '');

  const eztvEnabled = globalEnabled && (options.eztvEnabled ?? (process.env.EZTV_ENABLED !== 'false' && process.env.EZTV_ENABLED !== '0')) && Boolean(eztvBase);
  const ytsEnabled = globalEnabled && (options.ytsEnabled ?? (process.env.YTS_ENABLED !== 'false' && process.env.YTS_ENABLED !== '0')) && Boolean(ytsBase);
  const apibayEnabled = globalEnabled && (options.apibayEnabled ?? (process.env.APIBAY_ENABLED !== 'false' && process.env.APIBAY_ENABLED !== '0')) && Boolean(apibayBase);

  const timeoutMs = Math.max(1000, Number(options.timeoutMs ?? 6000) || 6000);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const nyaa =
    options.nyaa ||
    createNyaaClient({
      baseUrl: options.nyaaUrl,
      enabled: globalEnabled ? options.nyaaEnabled : false,
      timeoutMs,
      fetchImpl,
    });

  const dfindexer =
    options.dfindexer ||
    createDFIndexerClient({
      baseUrl: options.dfindexerUrl,
      scrapers: options.dfindexerScrapers,
      timeoutMs: options.dfindexerTimeoutMs,
      fetchImpl,
    });

  const cache = new Map();
  const cooldowns = new Map();

  function setCache(key, value) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  async function fetchJsonCached(providerKey, cacheKey, url) {
    if (typeof fetchImpl !== 'function') return null;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const cd = cooldowns.get(providerKey) || 0;
    if (Date.now() < cd) return null;

    try {
      const resp = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'betor-search/1.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status === 429 || resp.status === 403 || resp.status >= 500) {
        cooldowns.set(providerKey, Date.now() + COOLDOWN_MS);
        return null;
      }
      if (!resp.ok) return null;
      const data = await resp.json();
      setCache(cacheKey, data);
      return data;
    } catch {
      return null;
    }
  }

  async function searchEZTVByImdb(imdbID, limit = 60) {
    if (!eztvEnabled) return [];
    const clean = extractImdbId(imdbID);
    if (!clean) return [];
    const digits = clean.slice(2);
    const data = await fetchJsonCached(
      'eztv',
      `eztv:${digits}:${limit}`,
      `${eztvBase}/api/get-torrents?imdb_id=${encodeURIComponent(digits)}&limit=${Math.min(100, limit)}`
    );
    const rows = Array.isArray(data?.torrents) ? data.torrents : [];
    return rows.map((r) => normalizeEztvTorrent(r, clean)).filter(Boolean);
  }

  async function searchYTS(queryOrImdb, limit = 20) {
    if (!ytsEnabled) return [];
    const trimmed = String(queryOrImdb ?? '').trim();
    if (!trimmed) return [];
    const data = await fetchJsonCached(
      'yts',
      `yts:${trimmed.toLowerCase()}:${limit}`,
      `${ytsBase}/api/v2/list_movies.json?query_term=${encodeURIComponent(trimmed)}&limit=${Math.min(50, limit)}`
    );
    const movies = Array.isArray(data?.data?.movies) ? data.data.movies : [];
    return movies.flatMap((m) => normalizeYtsMovie(m));
  }

  async function searchAPIBay(query, limit = 40) {
    if (!apibayEnabled) return [];
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return [];
    const data = await fetchJsonCached(
      'apibay',
      `apibay:${trimmed.toLowerCase()}`,
      `${apibayBase}/q.php?q=${encodeURIComponent(trimmed)}&cat=200`
    );
    const rows = Array.isArray(data) ? data : [];
    return rows.map(normalizeApibayItem).filter(Boolean).slice(0, limit);
  }

  async function search({ query = '', mediaType = '', limit = 30 } = {}) {
    const trimmed = String(query ?? '').trim();
    if (!trimmed || trimmed.length < 2) return [];
    const normType = normalizeMediaType(mediaType);
    const cleanImdb = extractImdbId(trimmed);

    const tasks = [];
    if (cleanImdb && eztvEnabled && (!normType || normType === 'tv')) {
      tasks.push(searchEZTVByImdb(cleanImdb, limit));
    }
    if (ytsEnabled && (!normType || normType === 'movie')) {
      tasks.push(searchYTS(cleanImdb || trimmed, 15));
    }
    if (apibayEnabled && !cleanImdb) {
      tasks.push(searchAPIBay(trimmed, limit));
    }
    if (nyaa.enabled() && (!normType || normType === 'tv') && !cleanImdb) {
      tasks.push(nyaa.search(trimmed, { limit: Math.min(25, limit) }));
    }
    if (dfindexer.enabled()) {
      tasks.push(dfindexer.search(cleanImdb || trimmed, { limit }));
    }

    const results = await Promise.all(tasks);
    return results.flat();
  }

  async function searchForTitle({ mediaType = '', imdbID = '', title = '', originalTitle = '', year = '', limit = 50 } = {}) {
    const normType = normalizeMediaType(mediaType);
    const cleanImdb = extractImdbId(imdbID);
    const searchQuery = String(originalTitle || title || '').trim();

    const tasks = [];
    if (normType === 'tv' && cleanImdb && eztvEnabled) {
      tasks.push(searchEZTVByImdb(cleanImdb, limit));
    }
    if (normType === 'movie' && ytsEnabled && (cleanImdb || searchQuery)) {
      tasks.push(searchYTS(cleanImdb || searchQuery, 20));
    }
    if (apibayEnabled && searchQuery.length >= 3) {
      tasks.push(searchAPIBay(searchQuery, limit));
    }
    if (nyaa.enabled() && normType === 'tv' && searchQuery.length >= 3) {
      tasks.push(nyaa.search(searchQuery, { limit: 25 }));
    }
    if (dfindexer.enabled() && (cleanImdb || searchQuery.length >= 2)) {
      tasks.push(dfindexer.search(cleanImdb || searchQuery, { limit }));
    }

    const rawGroups = await Promise.all(tasks);
    const filtered = [];
    const seen = new Set();

    for (const group of rawGroups) {
      for (const item of group) {
        if (!matchesTitleDetail(item, { mediaType: normType, imdbID: cleanImdb, title, originalTitle, year })) {
          continue;
        }
        const key = item._info_hash || item.magnet_uri;
        if (!key || seen.has(key)) continue;
        seen.add(key);
        filtered.push(item);
      }
    }

    return filtered;
  }

  async function fetchBatchForStaticBuild() {
    if (!nyaa.enabled()) return [];
    return nyaa.fetchRecentPTBR({ queries: ['PT-BR', 'Dublado'], limitPerQuery: 60 });
  }

  function enabled() {
    return eztvEnabled || ytsEnabled || apibayEnabled || nyaa.enabled() || dfindexer.enabled();
  }

  function status() {
    return {
      enabled: enabled(),
      nyaa: nyaa.enabled(),
      eztv: eztvEnabled,
      yts: ytsEnabled,
      apibay: apibayEnabled,
      dfindexer: dfindexer.enabled(),
    };
  }

  return {
    enabled,
    status,
    search,
    searchForTitle,
    fetchBatchForStaticBuild,
  };
}
