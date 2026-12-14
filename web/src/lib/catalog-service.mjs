import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanFallbackTitle,
  collectItemSeasons,
  extractDNFromMagnet,
  extractImdbId,
  extractInfoHash,
  extractQualityTags,
  humanizeProvider,
  inferMediaType,
  isReleasedDate,
  isUnreleasedStatus,
  normalizeMediaType,
  resolveSizeBytes,
  toImageSize,
} from './catalog-utils.mjs';
import {
  DEFAULT_TORRENT_INDEXER_URL,
  createTorrentIndexerClient,
} from './torrent-indexer.mjs';
import { normalizeReleaseTitle } from './release-normalizer.mjs';
import { createExtraProvidersClient } from './providers/international.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_DOWNLOAD_ITEMS_URL = 'https://v1.betor.top/download-items/';
export const DEFAULT_SAMPLE_PATH = path.resolve(
  __dirname,
  '../../../docs/betor/samples/items_20260919T162532Z_a895e4c6-0221-4056-b3ee-546fa95b19a4.json'
);

export function normalizeTimestamp(raw) {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  let candidate = str;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(candidate)) {
    candidate = candidate.replace(' ', 'T');
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(candidate)) {
    candidate += 'Z';
  }
  const ts = Date.parse(candidate);
  if (Number.isNaN(ts)) return str;
  return new Date(ts).toISOString();
}

export function normalizeSearchText(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function classifyQueryIdentifier(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { imdbID: '', tmdbID: '' };
  const lower = trimmed.toLowerCase();
  if (/^tt\d+$/.test(lower)) {
    return { imdbID: lower, tmdbID: '' };
  }
  if (/^\d+$/.test(trimmed)) {
    return { imdbID: '', tmdbID: trimmed };
  }
  return { imdbID: '', tmdbID: '' };
}

export function matchesLanguageList(langs, target) {
  const cleanTarget = String(target || '').trim().toLowerCase();
  if (!cleanTarget) return true;
  if (!Array.isArray(langs)) return false;
  return langs.some((lang) => {
    const lower = String(lang || '').trim().toLowerCase();
    if (lower === cleanTarget) return true;
    if (cleanTarget === 'pt' && (lower === 'pt-br' || lower.startsWith('pt'))) return true;
    return false;
  });
}

function parseIntList(raw) {
  const str = String(raw || '').trim();
  if (!str) return [];
  const out = [];
  for (const part of str.split(',')) {
    const n = Number.parseInt(part.trim(), 10);
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

function indexSingleRawItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const displayName = String(
    raw.torrent_name || raw.magnet_dn || extractDNFromMagnet(raw.magnet_uri) || ''
  ).trim();
  const mediaType = inferMediaType(raw, displayName);
  const providerSlug = String(raw.provider_slug || '').trim();
  const providerLabel = humanizeProvider(providerSlug);
  const fallbackTitle = cleanFallbackTitle(displayName) || displayName;
  const tmdbID = String(raw.tmdb_id || '').trim();
  const imdbID = extractImdbId(raw.imdb_id) || String(raw.imdb_id || '').trim();
  const tmdbKey =
    tmdbID && (mediaType === 'movie' || mediaType === 'tv') ? `${mediaType}:${tmdbID}` : '';
  const seasons = collectItemSeasons(raw, mediaType, displayName);
  const episodes = Array.isArray(raw.episodes) ? raw.episodes : [];
  const languages = Array.isArray(raw.languages)
    ? raw.languages.map((l) => String(l || '').trim()).filter(Boolean)
    : [];

  const insertedIso = normalizeTimestamp(raw.inserted_at) || normalizeTimestamp(raw.updated_at);
  const updatedIso = normalizeTimestamp(raw.updated_at);
  const sortTs = Date.parse(insertedIso) || 0;
  const magnetURI = String(raw.magnet_uri || '');
  const magnetXT = String(raw.magnet_xt || '');
  const infoHash = extractInfoHash(magnetURI, magnetXT || raw._info_hash);

  let urlPathHint = '';
  const providerURL = String(raw.provider_url || '').trim();
  if (raw.source === 'torrent-indexer' && providerURL) {
    try {
      urlPathHint = new URL(providerURL).pathname;
    } catch {
      urlPathHint = '';
    }
  }

  const rawOrig = String(raw._raw_original_title || raw._original_title || '').trim();
  const searchSource = `${displayName} ${rawOrig} ${fallbackTitle} ${urlPathHint} ${providerSlug} ${providerLabel} ${imdbID} ${tmdbID}`;

  return {
    raw,
    id: String(raw.id || ''),
    mediaType,
    tmdbID,
    tmdbKey,
    imdbID,
    displayName,
    fallbackTitle,
    normalizedSearch: normalizeSearchText(searchSource),
    providerSlug,
    providerLabel,
    providerURL: String(raw.provider_url || '').trim(),
    magnetURI,
    magnetXT,
    infoHash,
    source: String(raw.source || 'betor'),
    languages,
    seasons,
    episodes,
    sizeBytes: resolveSizeBytes(raw),
    qualityTags: extractQualityTags(displayName),
    numSeeds: Number(raw.torrent_num_seeds || 0),
    numPeers: Number(raw.torrent_num_peers || 0),
    insertedAt: insertedIso,
    updatedAt: updatedIso,
    sortTs,
  };
}

function buildCatalogIndex(rawItems, metadata = {}) {
  const indexed = [];
  let totalMovies = 0;
  let totalSeries = 0;
  const providerCounts = new Map();

  for (const raw of rawItems) {
    const entry = indexSingleRawItem(raw);
    if (!entry) continue;
    if (entry.mediaType === 'movie') totalMovies++;
    else if (entry.mediaType === 'tv') totalSeries++;

    if (entry.providerSlug) {
      providerCounts.set(entry.providerSlug, (providerCounts.get(entry.providerSlug) || 0) + 1);
    }
    indexed.push(entry);
  }

  indexed.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    if (b.id !== a.id) return b.id.localeCompare(a.id);
    return b.displayName.localeCompare(a.displayName);
  });

  const byTMDBKey = new Map();
  const byTMDBAny = new Map();
  const byIMDB = new Map();
  const byTitleKey = new Map();
  const groupByKey = new Map();
  const uniqueAll = [];
  const uniqueMovies = [];
  const uniqueSeries = [];

  const pushMap = (map, key, val) => {
    if (!key) return;
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    arr.push(val);
  };

  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i];
    if (entry.imdbID) {
      pushMap(byIMDB, entry.imdbID.toLowerCase(), i);
    }
    if (entry.tmdbID) {
      pushMap(byTMDBAny, entry.tmdbID, i);
    }
    if (entry.fallbackTitle && (entry.mediaType === 'movie' || entry.mediaType === 'tv')) {
      const normTitle = normalizeSearchText(entry.fallbackTitle);
      if (normTitle.length >= 3) {
        pushMap(byTitleKey, `${entry.mediaType}:${normTitle}`, i);
      }
    }

    if (!entry.tmdbKey) continue;

    pushMap(byTMDBKey, entry.tmdbKey, i);

    let grp = groupByKey.get(entry.tmdbKey);
    if (!grp) {
      grp = {
        tmdbKey: entry.tmdbKey,
        tmdbID: entry.tmdbID,
        imdbID: entry.imdbID,
        itemType: entry.mediaType,
        fallbackTitle: entry.fallbackTitle,
        torrentIndices: [],
        latestInsertedAt: entry.insertedAt,
        latestSortTs: entry.sortTs,
        latestReleaseName: entry.displayName,
        providersSet: new Set(),
        langSet: new Set(),
        seasonSet: new Set(),
        providers: [],
        languages: [],
        seasons: [],
      };
      groupByKey.set(entry.tmdbKey, grp);
      uniqueAll.push(grp);
      if (grp.itemType === 'movie') uniqueMovies.push(grp);
      else if (grp.itemType === 'tv') uniqueSeries.push(grp);
    }

    grp.torrentIndices.push(i);
    if (!grp.imdbID && entry.imdbID) grp.imdbID = entry.imdbID;
    if (entry.providerSlug) grp.providersSet.add(entry.providerSlug.toLowerCase());
    for (const l of entry.languages) grp.langSet.add(l);
    for (const s of entry.seasons) grp.seasonSet.add(s);
  }

  for (const grp of uniqueAll) {
    grp.providers = Array.from(grp.providersSet);
    grp.languages = Array.from(grp.langSet).sort();
    grp.seasons = Array.from(grp.seasonSet).sort((a, b) => a - b);
  }

  const providers = Array.from(providerCounts.entries())
    .map(([slug, count]) => ({ slug, label: humanizeProvider(slug), count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)));

  return {
    itemsTotal: Number(metadata.items_total || indexed.length),
    generatedAt: normalizeTimestamp(metadata.generated_at) || new Date().toISOString(),
    sortedItems: indexed,
    byTMDBKey,
    byTMDBAny,
    byIMDB,
    byTitleKey,
    groupByKey,
    uniqueAll,
    uniqueMovies,
    uniqueSeries,
    providers,
    totalMovies,
    totalSeries,
  };
}

function mergeLiveEntries(baseEntries, liveRawItems, filterFn, currentIndex) {
  if (!Array.isArray(liveRawItems) || liveRawItems.length === 0) {
    return baseEntries;
  }

  const merged = baseEntries.map((entry) => ({ ...entry }));
  const keyToIdx = new Map();
  for (let i = 0; i < merged.length; i++) {
    const k = merged[i].infoHash
      ? `btih:${merged[i].infoHash}`
      : merged[i].magnetURI
        ? `magnet:${merged[i].magnetURI}`
        : '';
    if (k && !keyToIdx.has(k)) {
      keyToIdx.set(k, i);
    }
  }

  const extra = [];
  for (const raw of liveRawItems) {
    let prepared = raw;
    const imdb = extractImdbId(raw.imdb_id);
    if (!prepared.tmdb_id && imdb && currentIndex?.byIMDB) {
      const hitIndices = currentIndex.byIMDB.get(imdb);
      if (hitIndices && hitIndices.length > 0) {
        const linkedEntry = currentIndex.sortedItems[hitIndices[0]];
        if (linkedEntry?.tmdbID) {
          prepared = {
            ...raw,
            tmdb_id: linkedEntry.tmdbID,
            item_type: linkedEntry.mediaType || raw.item_type,
          };
        }
      }
    }

    const entry = indexSingleRawItem(prepared);
    if (!entry) continue;
    const key = entry.infoHash
      ? `btih:${entry.infoHash}`
      : entry.magnetURI
        ? `magnet:${entry.magnetURI}`
        : '';

    if (key && keyToIdx.has(key)) {
      const existing = merged[keyToIdx.get(key)];
      if (!(existing.sizeBytes > 0) && entry.sizeBytes > 0) existing.sizeBytes = entry.sizeBytes;
      if (!(existing.numSeeds > 0) && entry.numSeeds > 0) existing.numSeeds = entry.numSeeds;
      if (!(existing.numPeers > 0) && entry.numPeers > 0) existing.numPeers = entry.numPeers;
      if (!existing.imdbID && entry.imdbID) existing.imdbID = entry.imdbID;
      continue;
    }

    if (filterFn && !filterFn(entry)) {
      continue;
    }

    if (key) {
      keyToIdx.set(key, merged.length + extra.length);
    }
    extra.push(entry);
  }

  if (extra.length === 0) return merged;
  const combined = [...merged, ...extra];
  combined.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    if (b.numSeeds !== a.numSeeds) return b.numSeeds - a.numSeeds;
    return b.id.localeCompare(a.id);
  });
  return combined;
}

function findTorrentIndicesForTitle(index, { mediaType, tmdbID, imdbID, title, originalTitle, year }) {
  const seen = new Set();
  const addList = (list) => {
    if (!Array.isArray(list)) return;
    for (const idx of list) seen.add(idx);
  };

  if (mediaType && tmdbID) {
    addList(index.byTMDBKey.get(`${mediaType}:${tmdbID}`));
  }
  if (imdbID) {
    addList(index.byIMDB.get(String(imdbID).toLowerCase()));
  }
  if (seen.size === 0 && tmdbID) {
    addList(index.byTMDBAny.get(String(tmdbID)));
  }

  if (seen.size === 0 && mediaType) {
    const candidates = [title, originalTitle]
      .map((t) => normalizeSearchText(t))
      .filter((t) => t.length >= 4);
    for (const norm of new Set(candidates)) {
      const hits = index.byTitleKey.get(`${mediaType}:${norm}`);
      if (!hits) continue;
      for (const idx of hits) {
        const entry = index.sortedItems[idx];
        // Require year match for movies when year is known so remakes don't collide
        if (mediaType === 'movie' && year && entry.displayName) {
          const yearMatch = entry.displayName.match(/\b(19|20)\d{2}\b/);
          if (yearMatch && yearMatch[0] !== String(year)) continue;
        }
        seen.add(idx);
      }
    }
  }

  return Array.from(seen).sort((a, b) => a - b);
}

function isReleasedTitle(item) {
  if (!item) return false;
  if (isUnreleasedStatus(item.status)) return false;
  if (item.release_date && !isReleasedDate(item.release_date)) return false;
  return true;
}

function buildCatalogTitle(grp, tmdbMap, { cardSize = false } = {}) {
  const summary = tmdbMap?.get(grp.tmdbKey);
  const title = (summary?.title && summary.title.trim()) || grp.fallbackTitle;
  const imdbID = grp.imdbID || summary?.imdb_id || '';
  const posterRaw = summary?.poster_url || '';
  return {
    tmdb_id: grp.tmdbID,
    imdb_id: imdbID,
    item_type: grp.itemType,
    title,
    original_title: summary?.original_title || '',
    overview: summary?.overview || '',
    poster_url: cardSize ? toImageSize(posterRaw, 'w342') : posterRaw,
    backdrop_url: summary?.backdrop_url || '',
    release_date: summary?.release_date || '',
    year: summary?.year || '',
    vote_average: Number(summary?.vote_average || 0),
    genres: Array.isArray(summary?.genres) ? [...summary.genres] : [],
    runtime: Number(summary?.runtime || 0),
    tagline: summary?.tagline || '',
    number_of_seasons: Number(summary?.number_of_seasons || 0),
    number_of_episodes: Number(summary?.number_of_episodes || 0),
    torrent_count: grp.torrentIndices.length,
    latest_inserted_at: grp.latestInsertedAt,
    latest_release_name: grp.latestReleaseName,
    providers: [...grp.providers],
    languages: [...grp.languages],
    seasons: [...grp.seasons],
  };
}

function buildTitleFromTMDBHit(hit, index) {
  const mediaType = normalizeMediaType(hit?.media_type || hit?.item_type) || 'movie';
  const tmdbID = String(hit?.tmdb_id || '').trim();
  const key = `${mediaType}:${tmdbID}`;
  const grp = index.groupByKey.get(key);
  const matchedIndices = grp
    ? grp.torrentIndices
    : findTorrentIndicesForTitle(index, {
        mediaType,
        tmdbID,
        imdbID: hit?.imdb_id || '',
        title: hit?.title || '',
        originalTitle: hit?.original_title || '',
        year: hit?.year || '',
      });
  return {
    tmdb_id: tmdbID,
    imdb_id: grp?.imdbID || hit?.imdb_id || '',
    item_type: mediaType,
    title: String(hit?.title || hit?.original_title || '').trim(),
    original_title: String(hit?.original_title || '').trim(),
    overview: String(hit?.overview || '').trim(),
    poster_url: toImageSize(hit?.poster_url || '', 'w342'),
    backdrop_url: hit?.backdrop_url || '',
    release_date: hit?.release_date || '',
    year: hit?.year || '',
    vote_average: Number(hit?.vote_average || 0),
    genres: Array.isArray(hit?.genres) ? [...hit.genres] : [],
    runtime: Number(hit?.runtime || 0),
    tagline: hit?.tagline || '',
    number_of_seasons: Number(hit?.number_of_seasons || 0),
    number_of_episodes: Number(hit?.number_of_episodes || 0),
    torrent_count: matchedIndices.length,
    latest_inserted_at: grp?.latestInsertedAt || '',
    latest_release_name: grp?.latestReleaseName || '',
    providers: grp ? [...grp.providers] : [],
    languages: grp ? [...grp.languages] : [],
    seasons: grp ? [...grp.seasons] : [],
  };
}

function hasBrazilianLanguage(entry) {
  const langs = Array.isArray(entry?.languages) ? entry.languages : [];
  for (const l of langs) {
    const lower = String(l || '').toLowerCase();
    if (lower.includes('pt-br') || lower === 'pt' || lower.includes('portug') || lower.includes('dual')) {
      return true;
    }
  }
  const name = String(entry?.displayName || '').toLowerCase();
  return /\b(dual[\s._-]*audio|dublado|pt[\s._-]?br|legendado)\b/.test(name);
}

function compareTitleEntries(a, b) {
  const aBr = hasBrazilianLanguage(a) ? 1 : 0;
  const bBr = hasBrazilianLanguage(b) ? 1 : 0;
  if (aBr !== bBr) return bBr - aBr;
  const aSeeds = Number(a?.numSeeds || 0);
  const bSeeds = Number(b?.numSeeds || 0);
  if (aSeeds !== bSeeds) return bSeeds - aSeeds;
  return Number(b?.sortTs || 0) - Number(a?.sortTs || 0);
}

function buildEnrichedTorrent(entry, tmdbMap) {
  const summary = entry.tmdbKey ? tmdbMap?.get(entry.tmdbKey) : null;
  const title = (summary?.title && summary.title.trim()) || entry.fallbackTitle;
  const normalizedTitle = normalizeReleaseTitle(entry.displayName || title, {
    itemType: entry.mediaType,
    languages: entry.languages,
    seasons: entry.seasons,
    episodes: entry.episodes,
  });
  return {
    id: entry.id,
    item_type: entry.mediaType,
    tmdb_id: entry.tmdbID,
    imdb_id: entry.imdbID,
    title,
    poster_url: toImageSize(summary?.poster_url || '', 'w185'),
    year: summary?.year || '',
    release_name: entry.displayName,
    normalized_title: normalizedTitle,
    provider_slug: entry.providerSlug,
    provider_label: entry.providerLabel,
    provider_url: entry.providerURL,
    magnet_uri: entry.magnetURI,
    magnet_xt: entry.magnetXT,
    languages: [...entry.languages],
    seasons: [...entry.seasons],
    episodes: [...entry.episodes],
    size_bytes: entry.sizeBytes,
    quality_tags: [...entry.qualityTags],
    num_seeds: entry.numSeeds,
    num_peers: entry.numPeers,
    source: entry.source || 'betor',
    inserted_at: entry.insertedAt,
    updated_at: entry.updatedAt,
  };
}

function entryMatchesQuery(entry, tokens, exactId) {
  if (exactId.imdbID && entry.imdbID.toLowerCase() === exactId.imdbID) return true;
  if (exactId.tmdbID && entry.tmdbID === exactId.tmdbID) return true;
  for (const tok of tokens) {
    if (!entry.normalizedSearch.includes(tok)) return false;
  }
  return true;
}

async function fetchDumpFromSource(sourceUrl, fallbackSamplePath) {
  if (sourceUrl && !sourceUrl.startsWith('http://') && !sourceUrl.startsWith('https://')) {
    const raw = await fs.readFile(sourceUrl, 'utf8');
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : parsed.items || [];
    return {
      items,
      items_total: Number(parsed.items_total || items.length),
      generated_at: parsed.generated_at || new Date().toISOString(),
    };
  }

  const targetUrl = sourceUrl || DEFAULT_DOWNLOAD_ITEMS_URL;
  try {
    const metaResp = await fetch(targetUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(30000),
    });
    if (!metaResp.ok) {
      throw new Error(`BeTor metadata request failed with HTTP ${metaResp.status}`);
    }
    const payload = await metaResp.json();
    if (Array.isArray(payload)) {
      return { items: payload, items_total: payload.length, generated_at: new Date().toISOString() };
    }
    if (Array.isArray(payload.items)) {
      return {
        items: payload.items,
        items_total: Number(payload.items_total || payload.items.length),
        generated_at: payload.generated_at || new Date().toISOString(),
      };
    }
    if (payload.download_url) {
      const dumpResp = await fetch(payload.download_url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(60000),
      });
      if (!dumpResp.ok) {
        throw new Error(`BeTor dump download failed with HTTP ${dumpResp.status}`);
      }
      const dump = await dumpResp.json();
      const items = Array.isArray(dump) ? dump : dump.items || [];
      return {
        items,
        items_total: Number(payload.items_total || dump.items_total || items.length),
        generated_at: payload.generated_at || dump.generated_at || new Date().toISOString(),
      };
    }
    throw new Error('BeTor response contained neither items nor download_url');
  } catch (err) {
    if (fallbackSamplePath) {
      const raw = await fs.readFile(fallbackSamplePath, 'utf8');
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : parsed.items || [];
      if (items.length > 0) {
        return {
          items,
          items_total: items.length,
          generated_at: new Date().toISOString(),
          fallbackReason: err?.message || 'remote sync failed',
        };
      }
    }
    throw err;
  }
}

export function createCatalogService(options = {}) {
  const downloadItemsUrl = String(
    options.downloadItemsUrl ??
      process.env.BETOR_SEARCH_DOWNLOAD_ITEMS_URL ??
      DEFAULT_DOWNLOAD_ITEMS_URL
  ).trim();
  const intervalMinutes = parsePositiveInt(
    options.updateIntervalMinutes ?? process.env.BETOR_SEARCH_UPDATE_INTERVAL_MINUTES,
    30
  );
  const fallbackSamplePath =
    options.fallbackSamplePath === null ? '' : (options.fallbackSamplePath || DEFAULT_SAMPLE_PATH);
  const tmdb = options.tmdb || {
    enabled: () => false,
    getDetails: async () => null,
    getBatchDetails: async () => new Map(),
    search: async () => [],
    searchPaged: async () => ({ items: [], page: 1, total_pages: 1, total_results: 0 }),
    getTrending: async () => ({ items: [], page: 1, total_pages: 1, total_results: 0 }),
    discover: async () => ({ items: [], page: 1, total_pages: 1, total_results: 0 }),
    getGenres: async () => [],
  };

  const hasExplicitTorrentIndexerOption =
    options.torrentIndexer !== undefined ||
    options.torrentIndexerUrl !== undefined ||
    options.torrentIndexerEnabled !== undefined;
  const hasExplicitExtraProvidersOption =
    options.extraProviders !== undefined ||
    options.extraProvidersEnabled !== undefined;
  const hasInitialFixture = Array.isArray(options.initialItems);
  const torrentIndexer =
    options.torrentIndexer ||
    createTorrentIndexerClient({
      baseUrl: options.torrentIndexerUrl ?? process.env.TORRENT_INDEXER_URL ?? DEFAULT_TORRENT_INDEXER_URL,
      enabled: hasInitialFixture && !hasExplicitTorrentIndexerOption ? false : options.torrentIndexerEnabled,
      timeoutMs: options.torrentIndexerTimeoutMs,
    });
  const extraProviders =
    options.extraProviders ||
    createExtraProvidersClient({
      enabled: hasInitialFixture && !hasExplicitExtraProvidersOption ? false : options.extraProvidersEnabled,
      nyaaEnabled: options.nyaaEnabled,
      eztvEnabled: options.eztvEnabled,
      ytsEnabled: options.ytsEnabled,
      apibayEnabled: options.apibayEnabled,
      dfindexerUrl: options.dfindexerUrl,
      dfindexerScrapers: options.dfindexerScrapers,
      dfindexerUseFlareSolverr: options.dfindexerUseFlareSolverr,
      timeoutMs: options.extraProvidersTimeoutMs,
    });

  const startedAt = new Date().toISOString();
  let index = buildCatalogIndex([], { items_total: 0, generated_at: startedAt });
  let status = 'DOWN';
  let lastExecution = '';
  let lastSuccess = '';
  let lastError = '';
  let initialSyncPromise = null;
  let refreshTimer = null;

  if (Array.isArray(options.initialItems) && options.initialItems.length > 0) {
    const now = new Date().toISOString();
    index = buildCatalogIndex(options.initialItems, {
      items_total: options.initialItems.length,
      generated_at: options.generatedAt || now,
    });
    status = 'UP';
    lastExecution = now;
    lastSuccess = now;
  }

  async function sync() {
    const runAt = new Date().toISOString();
    lastExecution = runAt;
    try {
      const dump = await fetchDumpFromSource(downloadItemsUrl, fallbackSamplePath);
      if (!Array.isArray(dump.items) || dump.items.length === 0) {
        throw new Error('empty catalog returned by BeTor');
      }
      index = buildCatalogIndex(dump.items, dump);
      status = dump.fallbackReason ? 'DEGRADED' : 'UP';
      lastError = dump.fallbackReason || '';
      lastSuccess = new Date().toISOString();
      return { ok: true, items: index.sortedItems.length, status };
    } catch (err) {
      lastError = err?.message || 'catalog sync failed';
      status = index.sortedItems.length > 0 ? 'DEGRADED' : 'DOWN';
      return { ok: false, error: lastError, status };
    }
  }

  function startBackgroundSync() {
    if (!initialSyncPromise && index.sortedItems.length === 0) {
      initialSyncPromise = sync().finally(() => {
        initialSyncPromise = null;
      });
    }
    if (!refreshTimer) {
      refreshTimer = setInterval(() => {
        void sync();
      }, intervalMinutes * 60 * 1000);
      if (typeof refreshTimer.unref === 'function') {
        refreshTimer.unref();
      }
    }
    return initialSyncPromise;
  }

  function stopBackgroundSync() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  async function ensureReady() {
    if (index.sortedItems.length > 0) return;
    if (initialSyncPromise) {
      await initialSyncPromise;
      return;
    }
    initialSyncPromise = sync().finally(() => {
      initialSyncPromise = null;
    });
    await initialSyncPromise;
  }

  function getHealth() {
    const now = new Date().toISOString();
    const message =
      status === 'UP'
        ? 'catalog sync successful'
        : lastError || 'catalog sync in progress';
    return {
      status,
      components: [
        {
          name: 'betor-search-catalog',
          status,
          updated_at: lastSuccess || now,
          last_run_at: lastExecution || now,
          items_total: index.itemsTotal,
          generated_at: index.generatedAt,
          message,
        },
      ],
      started_at: startedAt,
      timestamp: now,
    };
  }

  async function searchProwlarr(searchParams) {
    await ensureReady();
    const q = String(searchParams.get('q') || '').trim().toLowerCase();
    const itemType = String(searchParams.get('item_type') || '').trim().toLowerCase();
    const imdbID = String(searchParams.get('imdb_id') || '').trim().toLowerCase();
    const tmdbID = String(searchParams.get('tmdb_id') || '').trim();
    const format = String(searchParams.get('format') || '').trim().toLowerCase();
    const seasons = parseIntList(searchParams.get('season'));
    const episodes = parseIntList(searchParams.get('episode'));
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const size = Math.min(100, parsePositiveInt(searchParams.get('size'), 50));

    const normQueryTokens = normalizeSearchText(q).split(' ').filter(Boolean);
    const exactId = classifyQueryIdentifier(q);
    const liveTiPromise =
      (q || imdbID) && torrentIndexer.enabled()
        ? torrentIndexer.search(imdbID || q, { limit: 100 })
        : Promise.resolve([]);
    const liveExtraPromise =
      (q || imdbID) && extraProviders.enabled()
        ? extraProviders.search({ query: imdbID || q, mediaType: itemType, limit: 80 })
        : Promise.resolve([]);

    const baseMatched = [];
    for (const entry of index.sortedItems) {
      const raw = entry.raw;
      if (q) {
        const hay = `${raw.torrent_name || ''} ${raw.magnet_dn || ''} ${raw.provider_slug || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      if (imdbID && entry.imdbID.toLowerCase() !== imdbID) continue;
      if (tmdbID && entry.tmdbID !== tmdbID) continue;
      if (itemType && String(raw.item_type || '').toLowerCase() !== itemType) continue;
      if (seasons.length > 0 && !seasons.some((s) => entry.seasons.includes(s))) continue;
      if (episodes.length > 0) {
        const ok = entry.episodes.some((ep) => episodes.includes(Number(ep?.episode || 0)));
        if (!ok) continue;
      }
      baseMatched.push(entry);
    }

    const [tiRawItems, extraRawItems] = await Promise.all([liveTiPromise, liveExtraPromise]);
    const liveRawItems = [...tiRawItems, ...extraRawItems];
    const mergedEntries = mergeLiveEntries(
      baseMatched,
      liveRawItems,
      (entry) => {
        if (imdbID && entry.imdbID.toLowerCase() !== imdbID) return false;
        if (tmdbID && entry.tmdbID !== tmdbID) return false;
        if (itemType && entry.mediaType !== itemType) return false;
        if (seasons.length > 0 && !seasons.some((s) => entry.seasons.includes(s))) return false;
        if (episodes.length > 0) {
          const ok = entry.episodes.some((ep) => episodes.includes(Number(ep?.episode || 0)));
          if (!ok) return false;
        }
        if (normQueryTokens.length > 0 && !entryMatchesQuery(entry, normQueryTokens, exactId)) {
          return false;
        }
        return true;
      },
      index
    );

    const start = (page - 1) * size;
    const slice = start < mergedEntries.length ? mergedEntries.slice(start, start + size) : [];
    const items = slice.map((entry) => {
      const normalizedTitle = normalizeReleaseTitle(entry.raw.torrent_name || entry.displayName, {
        itemType: entry.mediaType,
        languages: entry.languages,
        seasons: entry.seasons,
        episodes: entry.episodes,
      });
      return {
        ...entry.raw,
        ...(format === 'arr' && normalizedTitle ? { torrent_name: normalizedTitle } : {}),
        ...(normalizedTitle ? { normalized_title: normalizedTitle } : {}),
        ...(entry.sizeBytes > 0 ? { torrent_size: entry.sizeBytes } : {}),
        ...(entry.numSeeds > 0 ? { torrent_num_seeds: entry.numSeeds } : {}),
        ...(entry.numPeers > 0 ? { torrent_num_peers: entry.numPeers } : {}),
        ...(entry.imdbID ? { imdb_id: entry.imdbID } : {}),
        inserted_at: entry.insertedAt,
        ...(entry.updatedAt ? { updated_at: entry.updatedAt } : {}),
      };
    });

    return {
      items,
      total: mergedEntries.length,
      page,
      size,
      _catalog: {
        items_total: index.itemsTotal,
        generated_at: index.generatedAt,
      },
    };
  }

  async function getHome() {
    await ensureReady();
    const movieGroups = index.uniqueMovies.slice(0, 16);
    const seriesGroups = index.uniqueSeries.slice(0, 16);
    const recentItems = index.sortedItems.slice(0, 12);

    const refs = [];
    for (const g of movieGroups) refs.push({ mediaType: g.itemType, tmdbID: g.tmdbID });
    for (const g of seriesGroups) refs.push({ mediaType: g.itemType, tmdbID: g.tmdbID });
    for (const e of recentItems) {
      if (e.tmdbKey) refs.push({ mediaType: e.mediaType, tmdbID: e.tmdbID });
    }

    const canTrend = tmdb.enabled() && typeof tmdb.getTrending === 'function';
    const [tmdbMap, trend1, trend2, trend3] = await Promise.all([
      tmdb.getBatchDetails(refs),
      canTrend ? tmdb.getTrending('all', 1) : Promise.resolve({ items: [] }),
      canTrend ? tmdb.getTrending('all', 2) : Promise.resolve({ items: [] }),
      canTrend ? tmdb.getTrending('all', 3) : Promise.resolve({ items: [] }),
    ]);

    const movies = movieGroups
      .map((g) => buildCatalogTitle(g, tmdbMap, { cardSize: true }))
      .filter(isReleasedTitle)
      .slice(0, 12);
    const series = seriesGroups
      .map((g) => buildCatalogTitle(g, tmdbMap, { cardSize: true }))
      .filter(isReleasedTitle)
      .slice(0, 12);
    const torrents = recentItems.map((e) => buildEnrichedTorrent(e, tmdbMap));

    const seenTrend = new Set();
    const trending = [];
    for (const hit of [...(trend1.items || []), ...(trend2.items || []), ...(trend3.items || [])]) {
      const built = buildTitleFromTMDBHit(hit, index);
      const key = `${built.item_type}:${built.tmdb_id}`;
      if (seenTrend.has(key)) continue;
      if (!isReleasedTitle(built)) continue;
      if (built.torrent_count <= 0) continue;
      seenTrend.add(key);
      trending.push(built);
      if (trending.length >= 12) break;
    }

    // If fewer than 12 TMDB trending items have torrents, top off with highest-torrent released BeTor hits
    if (trending.length < 12) {
      const fallbackPool = [...movies, ...series].sort((a, b) => b.torrent_count - a.torrent_count);
      for (const item of fallbackPool) {
        const key = `${item.item_type}:${item.tmdb_id}`;
        if (seenTrend.has(key) || item.torrent_count <= 0) continue;
        seenTrend.add(key);
        trending.push(item);
        if (trending.length >= 12) break;
      }
    }

    const featuredCandidates = [
      ...trending.filter((c) => c.backdrop_url && c.poster_url && c.vote_average >= 7),
      ...trending.filter((c) => c.backdrop_url && c.poster_url),
      ...movies.filter((c) => c.backdrop_url && c.poster_url),
      ...series.filter((c) => c.backdrop_url && c.poster_url),
      ...movies,
      ...series,
    ];
    const featured = featuredCandidates[0] || null;

    return {
      featured,
      trending,
      recent_movies: movies,
      recent_series: series,
      recent_torrents: torrents,
      providers: [...index.providers],
      stats: {
        total_torrents: index.sortedItems.length,
        total_movies: index.totalMovies,
        total_series: index.totalSeries,
        unique_titles: index.uniqueAll.length,
        tmdb_enabled: tmdb.enabled(),
        torrent_indexer_enabled: torrentIndexer.enabled(),
        extra_providers: extraProviders.status(),
        catalog_generated_at: index.generatedAt,
        catalog_status: status,
      },
    };
  }

  async function getProviders() {
    await ensureReady();
    return { items: [...index.providers] };
  }

  async function getGenres(searchParams) {
    const itemType = normalizeMediaType(searchParams.get('item_type')) || 'movie';
    if (!tmdb.enabled() || typeof tmdb.getGenres !== 'function') {
      return { item_type: itemType, genres: [] };
    }
    const genres = await tmdb.getGenres(itemType);
    return { item_type: itemType, genres };
  }

  async function browseTitles(searchParams) {
    await ensureReady();
    const itemType = normalizeMediaType(searchParams.get('item_type'));
    const provider = String(searchParams.get('provider') || '').trim().toLowerCase();
    const language = String(searchParams.get('language') || '').trim().toLowerCase();
    const genre = String(searchParams.get('genre') || '').trim();
    const year = String(searchParams.get('year') || '').trim();
    const sort = String(searchParams.get('sort') || 'recent').trim().toLowerCase();
    const rawSource = String(searchParams.get('source') || '').trim().toLowerCase();
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const size = Math.min(48, parsePositiveInt(searchParams.get('size'), 24));

    const hasBetorOnlyFilters = Boolean(provider || language);
    // Default to 'torrents' so browse pages only display movies & series with real torrents;
    // users can explicitly switch to source=all (or filter by genre) to explore released TMDB titles.
    const useTMDBCatalog =
      tmdb.enabled() &&
      !hasBetorOnlyFilters &&
      typeof tmdb.discover === 'function' &&
      (rawSource === 'all' || Boolean(genre));

    if (useTMDBCatalog) {
      let data;
      if (itemType === 'movie' || itemType === 'tv') {
        const sortByMap = {
          popular: 'popularity.desc',
          rating: 'vote_average.desc',
          recent: itemType === 'tv' ? 'first_air_date.desc' : 'primary_release_date.desc',
        };
        data = await tmdb.discover(itemType, {
          genre,
          year,
          sortBy: sortByMap[sort] || 'popularity.desc',
          voteCountGte: sort === 'rating' ? 200 : itemType === 'tv' && !genre ? 40 : undefined,
          withoutGenres: itemType === 'tv' && !genre ? '10767,10763,10764' : '',
          page,
        });
      } else {
        data = await tmdb.getTrending('all', page);
      }

      const items = (data.items || [])
        .map((hit) => buildTitleFromTMDBHit(hit, index))
        .filter(isReleasedTitle);
      const totalPages = Math.min(500, Math.max(1, Number(data.total_pages || 1)));
      const total = Math.min(totalPages * 20, Number(data.total_results || items.length));

      return {
        items,
        total,
        page,
        size: 20,
        total_pages: totalPages,
        source: 'all',
        tmdb_enabled: true,
      };
    }

    const source =
      itemType === 'movie'
        ? index.uniqueMovies
        : itemType === 'tv'
          ? index.uniqueSeries
          : index.uniqueAll;

    const filtered = source.filter((grp) => {
      if (provider && !grp.providersSet.has(provider)) return false;
      if (language && !matchesLanguageList(grp.languages, language)) return false;
      return true;
    });

    if (sort === 'popular') {
      filtered.sort((a, b) => {
        if (b.torrentIndices.length !== a.torrentIndices.length) {
          return b.torrentIndices.length - a.torrentIndices.length;
        }
        return b.latestSortTs - a.latestSortTs;
      });
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / size));
    const start = (page - 1) * size;
    if (start >= total) {
      return { items: [], total, page, size, total_pages: totalPages, source: 'torrents', tmdb_enabled: tmdb.enabled() };
    }
    const pageGroups = filtered.slice(start, start + size);
    const refs = pageGroups.map((g) => ({ mediaType: g.itemType, tmdbID: g.tmdbID }));
    const tmdbMap = await tmdb.getBatchDetails(refs);

    const items = pageGroups
      .map((g) => buildCatalogTitle(g, tmdbMap, { cardSize: true }))
      .filter(isReleasedTitle);

    return {
      items,
      total,
      page,
      size,
      total_pages: totalPages,
      source: 'torrents',
      tmdb_enabled: tmdb.enabled(),
    };
  }

  async function browseTorrents(searchParams) {
    await ensureReady();
    const q = String(searchParams.get('q') || '').trim();
    const itemType = normalizeMediaType(searchParams.get('item_type'));
    const provider = String(searchParams.get('provider') || '').trim().toLowerCase();
    const language = String(searchParams.get('language') || '').trim().toLowerCase();
    const season = parsePositiveInt(searchParams.get('season'), 0);
    const tmdbID = String(searchParams.get('tmdb_id') || '').trim();
    const imdbID = String(searchParams.get('imdb_id') || '').trim().toLowerCase();
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const size = Math.min(50, parsePositiveInt(searchParams.get('size'), 24));

    const tokens = normalizeSearchText(q).split(' ').filter(Boolean);
    const exactId = classifyQueryIdentifier(q);

    const liveTiPromise =
      (q.length >= 2 || imdbID) && torrentIndexer.enabled()
        ? torrentIndexer.search(imdbID || q, { limit: 100 })
        : Promise.resolve([]);
    const liveExtraPromise =
      (q.length >= 2 || imdbID) && extraProviders.enabled()
        ? extraProviders.search({ query: imdbID || q, mediaType: itemType, limit: 80 })
        : Promise.resolve([]);

    const entryFilter = (entry) => {
      if (itemType && entry.mediaType !== itemType) return false;
      if (provider && entry.providerSlug.toLowerCase() !== provider) return false;
      if (language && !matchesLanguageList(entry.languages, language)) return false;
      if (season > 0 && !entry.seasons.includes(season)) return false;
      if (tmdbID && entry.tmdbID !== tmdbID) return false;
      if (imdbID && entry.imdbID.toLowerCase() !== imdbID) return false;
      if (tokens.length > 0 && !entryMatchesQuery(entry, tokens, exactId)) return false;
      return true;
    };

    const baseMatched = index.sortedItems.filter(entryFilter);
    const [tiRawItems, extraRawItems] = await Promise.all([liveTiPromise, liveExtraPromise]);
    const matched = mergeLiveEntries(baseMatched, [...tiRawItems, ...extraRawItems], entryFilter, index);

    const total = matched.length;
    const start = (page - 1) * size;
    if (start >= total) {
      return { items: [], total, page, size };
    }
    const pageItems = matched.slice(start, start + size);
    const refs = pageItems
      .filter((e) => e.tmdbKey)
      .map((e) => ({ mediaType: e.mediaType, tmdbID: e.tmdbID }));
    const tmdbMap = await tmdb.getBatchDetails(refs);

    return {
      items: pageItems.map((e) => buildEnrichedTorrent(e, tmdbMap)),
      total,
      page,
      size,
    };
  }

  async function searchCatalog(searchParams) {
    await ensureReady();
    const q = String(searchParams.get('q') || '').trim();
    const itemType = normalizeMediaType(searchParams.get('item_type'));
    const language = String(searchParams.get('language') || '').trim().toLowerCase();
    const provider = String(searchParams.get('provider') || '').trim().toLowerCase();
    const sourceFilter = String(searchParams.get('source') || '').trim().toLowerCase();
    const page = parsePositiveInt(searchParams.get('page'), 1);
    const size = Math.min(50, parsePositiveInt(searchParams.get('size'), 24));

    const tokens = normalizeSearchText(q).split(' ').filter(Boolean);
    const exactId = classifyQueryIdentifier(q);

    const liveTiPromise =
      q.length >= 2 && size > 6 && torrentIndexer.enabled()
        ? torrentIndexer.search(q, { limit: 60 })
        : Promise.resolve([]);
    const liveExtraPromise =
      q.length >= 2 && size > 6 && extraProviders.enabled()
        ? extraProviders.search({ query: q, mediaType: itemType, limit: 60 })
        : Promise.resolve([]);

    let tmdbHits = [];
    let tmdbTotalResults = 0;
    let tmdbTotalPages = 1;
    const tmdbRank = new Map();
    const tmdbPromise = (async () => {
      if (!q || !tmdb.enabled()) return;
      if (typeof tmdb.searchPaged === 'function') {
        const paged = await tmdb.searchPaged(q, itemType, page);
        tmdbHits = paged.items || [];
        tmdbTotalResults = Number(paged.total_results || tmdbHits.length);
        tmdbTotalPages = Number(paged.total_pages || 1);
      } else {
        tmdbHits = await tmdb.search(q, itemType);
        tmdbTotalResults = tmdbHits.length;
      }
      tmdbHits.forEach((hit, rank) => {
        const key = `${hit.media_type}:${hit.tmdb_id}`;
        if (!tmdbRank.has(key)) tmdbRank.set(key, rank);
      });
    })();

    const [tiRawItems, extraRawItems] = await Promise.all([liveTiPromise, liveExtraPromise, tmdbPromise]);
    const liveRawItems = [...tiRawItems, ...extraRawItems];

    const baseMatchedItems = [];
    const matchedGroupKeys = new Set();

    for (const entry of index.sortedItems) {
      if (itemType && entry.mediaType !== itemType) continue;
      if (provider && entry.providerSlug.toLowerCase() !== provider) continue;
      if (language && !matchesLanguageList(entry.languages, language)) continue;

      let isMatch = tokens.length === 0;
      if (!isMatch) {
        if (entry.tmdbKey && tmdbRank.has(entry.tmdbKey)) {
          isMatch = true;
        } else if (entryMatchesQuery(entry, tokens, exactId)) {
          isMatch = true;
        }
      }
      if (!isMatch) continue;

      baseMatchedItems.push(entry);
      if (entry.tmdbKey) matchedGroupKeys.add(entry.tmdbKey);
    }

    const baseCount = baseMatchedItems.length;
    const matchedItems = mergeLiveEntries(
      baseMatchedItems,
      liveRawItems,
      (entry) => {
        if (itemType && entry.mediaType !== itemType) return false;
        if (provider && entry.providerSlug.toLowerCase() !== provider) return false;
        if (language && !matchesLanguageList(entry.languages, language)) return false;
        if (tokens.length === 0) return true;
        if (entry.tmdbKey && tmdbRank.has(entry.tmdbKey)) return true;
        return entryMatchesQuery(entry, tokens, exactId);
      },
      index
    );

    const extraByTmdbKey = new Map();
    const extraByImdb = new Map();
    for (const entry of matchedItems) {
      if (entry.source !== 'betor') {
        if (entry.tmdbKey) {
          matchedGroupKeys.add(entry.tmdbKey);
          extraByTmdbKey.set(entry.tmdbKey, (extraByTmdbKey.get(entry.tmdbKey) || 0) + 1);
        }
        if (entry.imdbID) {
          const im = entry.imdbID.toLowerCase();
          extraByImdb.set(im, (extraByImdb.get(im) || 0) + 1);
        }
      }
    }

    const rankedGroups = [];
    for (const key of matchedGroupKeys) {
      const grp = index.groupByKey.get(key);
      if (!grp) continue;
      const rank = tmdbRank.has(key) ? tmdbRank.get(key) : 100000;
      rankedGroups.push({ grp, rank });
    }

    rankedGroups.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.grp.latestSortTs !== a.grp.latestSortTs) return b.grp.latestSortTs - a.grp.latestSortTs;
      return b.grp.tmdbKey.localeCompare(a.grp.tmdbKey);
    });

    const totalTorrents = matchedItems.length;
    const start = (page - 1) * size;
    const pageItems = start < totalTorrents ? matchedItems.slice(start, start + size) : [];

    const hasBetorOnlyFilter = Boolean(provider || language || sourceFilter === 'torrents');

    const boostTitleCount = (titleObj) => {
      const key = `${titleObj.item_type}:${titleObj.tmdb_id}`;
      const extraT = extraByTmdbKey.get(key) || 0;
      const extraI = titleObj.imdb_id ? (extraByImdb.get(titleObj.imdb_id.toLowerCase()) || 0) : 0;
      const boost = Math.max(extraT, extraI);
      if (boost > 0) {
        return { ...titleObj, torrent_count: (titleObj.torrent_count || 0) + boost };
      }
      return titleObj;
    };

    // Merge TMDB full catalog hits + BeTor matched titles so EVERY movie & series is directly searchable!
    const unifiedTitles = [];
    const seenTitleKeys = new Set();

    if (!hasBetorOnlyFilter && tmdbHits.length > 0) {
      for (const hit of tmdbHits) {
        if (!isReleasedDate(hit.release_date)) continue;
        const key = `${hit.media_type}:${hit.tmdb_id}`;
        if (seenTitleKeys.has(key)) continue;
        seenTitleKeys.add(key);
        unifiedTitles.push(boostTitleCount(buildTitleFromTMDBHit(hit, index)));
      }
    }

    const remainingBetorGroups = [];
    for (const rg of rankedGroups) {
      if (seenTitleKeys.has(rg.grp.tmdbKey)) continue;
      seenTitleKeys.add(rg.grp.tmdbKey);
      remainingBetorGroups.push(rg.grp);
      if (remainingBetorGroups.length >= 24) break;
    }

    const refs = [];
    for (const g of remainingBetorGroups) refs.push({ mediaType: g.itemType, tmdbID: g.tmdbID });
    for (const e of pageItems) {
      if (e.tmdbKey) refs.push({ mediaType: e.mediaType, tmdbID: e.tmdbID });
    }
    const tmdbMap = await tmdb.getBatchDetails(refs);

    for (const g of remainingBetorGroups) {
      const built = boostTitleCount(buildCatalogTitle(g, tmdbMap, { cardSize: true }));
      if (isReleasedTitle(built)) {
        unifiedTitles.push(built);
      }
    }

    // Prioritize titles that have torrents available while keeping relative TMDB relevance order
    unifiedTitles.sort((a, b) => {
      const aHas = a.torrent_count > 0 ? 1 : 0;
      const bHas = b.torrent_count > 0 ? 1 : 0;
      return bHas - aHas;
    });

    const torrents = pageItems.map((e) => buildEnrichedTorrent(e, tmdbMap));

    const tmdbOnly = [];
    if (tmdbHits.length > 0) {
      for (const hit of tmdbHits) {
        if (!isReleasedDate(hit.release_date)) continue;
        const key = `${hit.media_type}:${hit.tmdb_id}`;
        if (index.groupByKey.has(key)) continue;
        tmdbOnly.push(hit);
        if (tmdbOnly.length >= 10) break;
      }
    }

    const totalTitles = hasBetorOnlyFilter
      ? rankedGroups.length
      : Math.max(unifiedTitles.length, rankedGroups.length, baseCount > 0 ? rankedGroups.length : 0);

    return {
      query: q,
      titles: unifiedTitles.slice(0, 24),
      torrents,
      total_titles: totalTitles,
      total_title_pages: hasBetorOnlyFilter ? Math.max(1, Math.ceil(rankedGroups.length / 24)) : Math.min(500, Math.max(1, tmdbTotalPages)),
      total_torrents: totalTorrents,
      page,
      size,
      tmdb_only: tmdbOnly,
      tmdb_enabled: tmdb.enabled(),
    };
  }

  async function getTitleDetail(rawType, rawTmdbID) {
    await ensureReady();
    let normType = normalizeMediaType(rawType);
    const cleanID = String(rawTmdbID || '').trim();
    if (!normType || !cleanID) {
      return { status: 400, body: { error: 'invalid catalog request' } };
    }

    let key = `${normType}:${cleanID}`;
    let summary = tmdb.enabled() ? await tmdb.getDetails(normType, cleanID, { full: true }) : null;
    let indices = findTorrentIndicesForTitle(index, {
      mediaType: normType,
      tmdbID: cleanID,
      imdbID: summary?.imdb_id || '',
      title: summary?.title || '',
      originalTitle: summary?.original_title || '',
      year: summary?.year || '',
    });

    if (indices.length === 0 && !summary) {
      const otherType = normType === 'tv' ? 'movie' : 'tv';
      const otherKey = `${otherType}:${cleanID}`;
      const otherIndices = index.byTMDBKey.get(otherKey) || [];
      if (otherIndices.length > 0) {
        normType = otherType;
        key = otherKey;
        indices = otherIndices;
        if (tmdb.enabled()) {
          summary = await tmdb.getDetails(normType, cleanID, { full: true });
        }
      }
    }

    if (indices.length === 0 && !summary) {
      return { status: 404, body: { error: 'catalog title not found' } };
    }

    const tmdbMap = new Map();
    if (summary) tmdbMap.set(key, summary);

    const grp = index.groupByKey.get(key);
    const baseEntries = indices.map((i) => index.sortedItems[i]);

    let liveTitleRaw = [];
    const lookupImdb = summary?.imdb_id || grp?.imdbID || '';
    const lookupTitle = summary?.title || grp?.fallbackTitle || '';
    const lookupOrig = summary?.original_title || '';
    const lookupYear = summary?.year || '';
    if (lookupImdb || lookupTitle) {
      const titleQuery = {
        mediaType: normType,
        imdbID: lookupImdb,
        title: lookupTitle,
        originalTitle: lookupOrig,
        year: lookupYear,
        limit: 60,
      };
      const [tiMatches, extraMatches] = await Promise.all([
        torrentIndexer.enabled() ? torrentIndexer.searchForTitle(titleQuery) : Promise.resolve([]),
        extraProviders.enabled() ? extraProviders.searchForTitle(titleQuery) : Promise.resolve([]),
      ]);
      liveTitleRaw = [...tiMatches, ...extraMatches].map((item) => ({
        ...item,
        tmdb_id: cleanID,
        item_type: normType,
      }));
    }

    const mergedEntries = mergeLiveEntries(baseEntries, liveTitleRaw, null, index);
    mergedEntries.sort(compareTitleEntries);

    const baseTitle = grp
      ? buildCatalogTitle(grp, tmdbMap, { cardSize: false })
      : {
          tmdb_id: cleanID,
          imdb_id: summary?.imdb_id || '',
          item_type: normType,
          title: summary?.title || '',
          original_title: summary?.original_title || '',
          overview: summary?.overview || '',
          poster_url: summary?.poster_url || '',
          backdrop_url: summary?.backdrop_url || '',
          release_date: summary?.release_date || '',
          year: summary?.year || '',
          vote_average: Number(summary?.vote_average || 0),
          genres: Array.isArray(summary?.genres) ? [...summary.genres] : [],
          runtime: Number(summary?.runtime || 0),
          tagline: summary?.tagline || '',
          number_of_seasons: Number(summary?.number_of_seasons || 0),
          number_of_episodes: Number(summary?.number_of_episodes || 0),
          torrent_count: mergedEntries.length,
        };

    const catalogTitle = {
      ...baseTitle,
      torrent_count: mergedEntries.length,
      status: summary?.status || '',
      vote_count: Number(summary?.vote_count || 0),
      directors: Array.isArray(summary?.directors) ? summary.directors : [],
      cast: Array.isArray(summary?.cast) ? summary.cast : [],
      watch_providers: summary?.watch_providers || null,
      seasons_info: Array.isArray(summary?.seasons_info) ? summary.seasons_info : [],
    };

    const recommendations = Array.isArray(summary?.recommendations)
      ? summary.recommendations
          .map((rec) => buildTitleFromTMDBHit(rec, index))
          .filter(isReleasedTitle)
          .sort((a, b) => (b.torrent_count > 0 ? 1 : 0) - (a.torrent_count > 0 ? 1 : 0))
      : [];

    const seasonSet = new Set();
    const langSet = new Set();
    const provSet = new Set();
    const torrents = mergedEntries.map((entry) => {
      for (const s of entry.seasons) seasonSet.add(s);
      for (const l of entry.languages) langSet.add(l);
      if (entry.providerSlug) provSet.add(entry.providerSlug);
      return buildEnrichedTorrent(entry, tmdbMap);
    });

    return {
      status: 200,
      body: {
        title: catalogTitle,
        recommendations,
        available_seasons: Array.from(seasonSet).sort((a, b) => a - b),
        available_languages: Array.from(langSet).sort(),
        available_providers: Array.from(provSet).sort(),
        torrents,
        tmdb_enabled: tmdb.enabled(),
      },
    };
  }

  return {
    sync,
    startBackgroundSync,
    stopBackgroundSync,
    ensureReady,
    getHealth,
    searchProwlarr,
    getHome,
    getProviders,
    getGenres,
    browseTitles,
    browseTorrents,
    searchCatalog,
    getTitleDetail,
  };
}
