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
} from '../catalog-utils.mjs';

const CACHE_TTL_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

function normalizeDFIndexerItem(raw, scraperHint = '') {
  if (!raw || typeof raw !== 'object') return null;
  const magnetURI = String(raw.magnet_link || raw.magnet_uri || '').trim();
  if (!magnetURI.toLowerCase().startsWith('magnet:')) return null;

  const infoHash = extractInfoHash(magnetURI, raw.info_hash || raw.magnet_xt);
  const magnetDN = extractDNFromMagnet(magnetURI);
  const displayName = String(raw.title || raw.torrent_name || magnetDN || '').trim();
  if (!displayName) return null;

  const detailsUrl = String(raw.details || raw.provider_url || '').trim();
  let providerSlug = '';
  if (scraperHint === 'torrentclaw' || detailsUrl.toLowerCase().includes('torrentclaw')) {
    providerSlug = 'torrentclaw';
  } else {
    providerSlug = detailsUrl ? extractProviderSlugFromUrl(detailsUrl) : 'dfindexer';
  }

  const imdbID = extractImdbId(raw.imdb || raw.imdb_id);
  const sizeBytes = parseHumanSize(raw.size) || Number(raw.torrent_size || 0);
  const numSeeds = Math.max(0, Number.parseInt(raw.seed_count ?? raw.torrent_num_seeds ?? 0, 10) || 0);
  const numPeers = Math.max(0, Number.parseInt(raw.leech_count ?? raw.torrent_num_peers ?? 0, 10) || 0);
  const languages = mapAudioLabelsToLanguages(raw.audio, `${displayName} ${raw.original_title || ''}`);

  const seasons = new Set();
  const episodes = [];
  for (const m of displayName.matchAll(/\bS(\d{1,2})E(\d{1,3})(?:-E?(\d{1,3}))?\b/gi)) {
    const s = Number(m[1]);
    const e1 = Number(m[2]);
    const e2 = m[3] ? Number(m[3]) : e1;
    if (s > 0) seasons.add(s);
    if (s > 0 && e1 > 0) {
      for (let ep = e1; ep <= Math.min(e2, e1 + 30); ep++) {
        episodes.push({ season: s, episode: ep });
      }
    }
  }
  for (const m of displayName.matchAll(/\bS(\d{1,2})\b/gi)) {
    const s = Number(m[1]);
    if (s > 0 && s < 60) seasons.add(s);
  }

  const inferredType =
    normalizeMediaType(raw.item_type) ||
    (seasons.size > 0 || episodes.length > 0 ? 'tv' : inferMediaType({ seasons: [...seasons], episodes }, displayName)) ||
    'movie';

  const parsedTs = Date.parse(String(raw.date || raw.inserted_at || ''));
  const id = infoHash
    ? `df:${infoHash}`
    : `df:${crypto.createHash('sha1').update(magnetURI).digest('hex').slice(0, 16)}`;

  return {
    id,
    provider_slug: providerSlug,
    provider_url: detailsUrl,
    imdb_id: imdbID,
    tmdb_id: String(raw.tmdb_id || '').trim(),
    item_type: inferredType,
    magnet_uri: magnetURI,
    magnet_xt: infoHash ? `urn:btih:${infoHash}` : String(raw.magnet_xt || '').trim(),
    magnet_dn: magnetDN || displayName,
    torrent_name: displayName,
    torrent_num_seeds: numSeeds,
    torrent_num_peers: numPeers,
    torrent_size: sizeBytes,
    languages,
    episodes,
    seasons: Array.from(seasons).sort((a, b) => a - b),
    inserted_at: Number.isNaN(parsedTs) ? '' : new Date(parsedTs).toISOString(),
    source: 'dfindexer',
    _original_title: cleanFallbackTitle(raw.original_title || '') || String(raw.original_title || ''),
    _info_hash: infoHash,
  };
}

export function createDFIndexerClient(options = {}) {
  const baseUrl = String(options.baseUrl ?? process.env.DFINDEXER_URL ?? '').trim().replace(/\/+$/, '');
  const scrapersRaw = String(options.scrapers ?? process.env.DFINDEXER_SCRAPERS ?? '').trim();
  const scrapers = scrapersRaw
    ? scrapersRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const useFlareSolverr =
    options.useFlareSolverr !== undefined
      ? Boolean(options.useFlareSolverr)
      : String(process.env.DFINDEXER_USE_FLARESOLVERR || 'false').toLowerCase() === 'true';
  const timeoutMs = Math.max(1000, Number(options.timeoutMs ?? process.env.DFINDEXER_TIMEOUT_MS ?? 10000) || 10000);
  const failureThreshold = Math.max(1, Number(options.failureThreshold ?? 3) || 3);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const cache = new Map();
  let consecutiveFailures = 0;
  let circuitOpenUntil = 0;

  function enabled() {
    return Boolean(baseUrl) && typeof fetchImpl === 'function';
  }

  async function queryEndpoint(endpointPath, scraperHint, query, limit) {
    const url = new URL(`${baseUrl}${endpointPath}`);
    if (query) url.searchParams.set('q', query);
    if (useFlareSolverr) url.searchParams.set('use_flaresolverr', 'true');
    if (limit > 0) url.searchParams.set('max_results', String(limit));

    const resp = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      throw new Error(`DFIndexer HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const list = Array.isArray(data?.results) ? data.results : [];
    return list.map((item) => normalizeDFIndexerItem(item, scraperHint)).filter(Boolean);
  }

  async function search(query, { limit = 40 } = {}) {
    if (!enabled()) return [];
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return [];

    const cacheKey = `${trimmed.toLowerCase()}::${scrapers.join(',')}::${limit}`;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (Date.now() < circuitOpenUntil) {
      return [];
    }

    try {
      const paths =
        scrapers.length > 0
          ? scrapers.map((s) => ({ path: `/indexers/${encodeURIComponent(s)}`, hint: s }))
          : [{ path: '/indexer', hint: '' }];

      const chunks = await Promise.all(
        paths.map(({ path, hint }) =>
          queryEndpoint(path, hint, trimmed, limit).catch(() => null)
        )
      );

      const allFailed = chunks.every((c) => c === null);
      if (allFailed) {
        consecutiveFailures++;
        if (consecutiveFailures >= failureThreshold) {
          circuitOpenUntil = Date.now() + COOLDOWN_MS;
        }
        return [];
      }

      consecutiveFailures = 0;
      const seen = new Set();
      const merged = [];
      for (const list of chunks) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const key = item._info_hash || item.magnet_uri;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          merged.push(item);
        }
      }

      if (cache.size >= MAX_CACHE_ENTRIES) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(cacheKey, { value: merged, expiresAt: Date.now() + CACHE_TTL_MS });
      return merged;
    } catch {
      consecutiveFailures++;
      if (consecutiveFailures >= 3) {
        circuitOpenUntil = Date.now() + COOLDOWN_MS;
      }
      return [];
    }
  }

  return {
    enabled,
    baseUrl: () => baseUrl,
    search,
  };
}
