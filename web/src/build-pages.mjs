import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BACKDROP_BASE_URL,
  POSTER_BASE_URL,
  buildImageUrl,
  cleanFallbackTitle,
  collectItemSeasons,
  extractDNFromMagnet,
  extractQualityTags,
  extractYear,
  extractYearFromReleaseName,
  humanizeProvider,
  inferMediaType,
  isNumericId,
  normalizeMediaType,
  resolveSizeBytes,
} from './lib/catalog-utils.mjs';
import { normalizeSearchText } from './lib/catalog-service.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SOURCE_URL = 'https://v1.betor.top/download-items/';
const DEFAULT_TMDB_BASE = 'https://api.themoviedb.org/3';
const TORRENT_CHUNK_SIZE = 8000;
const TMDB_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const TMDB_NEGATIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

async function fetchBeTorDump(source) {
  if (source && !source.startsWith('http://') && !source.startsWith('https://')) {
    const raw = await fs.readFile(source, 'utf8');
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : parsed.items || [];
    return {
      items,
      generatedAt: parsed.generated_at || new Date().toISOString(),
    };
  }

  const url = source || DEFAULT_SOURCE_URL;
  const resp = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!resp.ok) {
    throw new Error(`BeTor source ${url} failed with HTTP ${resp.status}`);
  }
  const body = await resp.json();
  if (Array.isArray(body)) {
    return { items: body, generatedAt: new Date().toISOString() };
  }
  if (Array.isArray(body.items)) {
    return { items: body.items, generatedAt: body.generated_at || new Date().toISOString() };
  }
  if (body.download_url) {
    const dumpResp = await fetch(body.download_url, { signal: AbortSignal.timeout(60000) });
    if (!dumpResp.ok) {
      throw new Error(`BeTor download_url failed with HTTP ${dumpResp.status}`);
    }
    const dump = await dumpResp.json();
    const items = Array.isArray(dump) ? dump : dump.items || [];
    return {
      items,
      generatedAt: body.generated_at || dump.generated_at || new Date().toISOString(),
    };
  }
  throw new Error('BeTor response contained neither items nor download_url');
}

async function loadCache(cacheFile) {
  if (!cacheFile) return {};
  try {
    const raw = await fs.readFile(cacheFile, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveCache(cacheFile, cacheObj) {
  if (!cacheFile) return;
  await fs.mkdir(path.dirname(cacheFile), { recursive: true });
  const tmpFile = `${cacheFile}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(cacheObj));
  await fs.rename(tmpFile, cacheFile);
}

async function fetchTMDBJson(endpointPath, params, { baseUrl, readToken, apiKey }) {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${endpointPath}`);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const headers = { Accept: 'application/json' };
  if (readToken) {
    headers.Authorization = `Bearer ${readToken}`;
  } else if (apiKey) {
    url.searchParams.set('api_key', apiKey);
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    if (resp.status === 429) {
      const retryAfter = Number(resp.headers.get('retry-after') || '1') || 1;
      await new Promise((r) => setTimeout(r, Math.min(retryAfter, 5) * 1000));
      continue;
    }
    if (resp.status === 404) return { status: 404, payload: null };
    if (resp.status >= 500 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      continue;
    }
    if (!resp.ok) return { status: resp.status, payload: null };
    return { status: 200, payload: await resp.json() };
  }
  return { status: 500, payload: null };
}

async function fetchTMDBDetail(mediaType, tmdbID, { baseUrl, readToken, apiKey, language, imdbID = '', _isFallback = false }) {
  const { status, payload } = await fetchTMDBJson(`/${mediaType}/${tmdbID}`, { language }, { baseUrl, readToken, apiKey });
  if (status === 404) {
    if (!_isFallback && imdbID && /^tt\d+$/i.test(imdbID)) {
      const found = await fetchTMDBJson(
        `/find/${encodeURIComponent(imdbID)}`,
        { external_source: 'imdb_id', language },
        { baseUrl, readToken, apiKey }
      );
      if (found.status === 200 && found.payload) {
        const list =
          mediaType === 'tv'
            ? (found.payload.tv_results?.length ? found.payload.tv_results : found.payload.movie_results)
            : (found.payload.movie_results?.length ? found.payload.movie_results : found.payload.tv_results);
        const resolvedType =
          mediaType === 'tv'
            ? (found.payload.tv_results?.length ? 'tv' : 'movie')
            : (found.payload.movie_results?.length ? 'movie' : 'tv');
        const hit = Array.isArray(list) ? list[0] : null;
        if (hit?.id) {
          const rescued = await fetchTMDBDetail(resolvedType, String(hit.id), {
            baseUrl,
            readToken,
            apiKey,
            language,
            _isFallback: true,
          });
          if (rescued && !rescued.notFound) return rescued;
        }
      }
    }
    return { notFound: true };
  }
  if (status !== 200 || !payload) {
    return null;
  }

  const isTV = mediaType === 'tv';
  let posterPath = String(payload.poster_path || '').trim();
  let backdropPath = String(payload.backdrop_path || '').trim();

  if (!posterPath && !_isFallback) {
    const imgs = await fetchTMDBJson(
      `/${mediaType}/${tmdbID}/images`,
      { include_image_language: 'pt,en,null' },
      { baseUrl, readToken, apiKey }
    );
    if (imgs.status === 200 && imgs.payload) {
      const scoreLang = (iso) => (iso === 'pt' ? 3 : iso === 'en' ? 2 : !iso ? 1 : 0);
      const pick = (arr) => {
        if (!Array.isArray(arr) || arr.length === 0) return '';
        return [...arr].sort((a, b) => scoreLang(b.iso_639_1) - scoreLang(a.iso_639_1) || Number(b.vote_average || 0) - Number(a.vote_average || 0))[0]?.file_path || '';
      };
      posterPath = pick(imgs.payload.posters) || '';
      if (!backdropPath) backdropPath = pick(imgs.payload.backdrops) || '';
    }
  }

  return {
    id: String(payload.id || tmdbID),
    mt: mediaType,
    t: String(isTV ? (payload.name || payload.title || '') : (payload.title || payload.name || '')).trim(),
    ot: String(isTV ? (payload.original_name || payload.original_title || '') : (payload.original_title || payload.original_name || '')).trim(),
    ov: String(payload.overview || '').trim(),
    pp: posterPath || backdropPath,
    bp: backdropPath,
    yr: extractYear(isTV ? (payload.first_air_date || payload.release_date || '') : (payload.release_date || payload.first_air_date || '')),
    va: Number((Number(payload.vote_average || 0)).toFixed(1)),
    g: Array.isArray(payload.genres) ? payload.genres.map((x) => String(x?.name || '').trim()).filter(Boolean) : [],
    rt: Number(payload.runtime || (isTV && Array.isArray(payload.episode_run_time) ? payload.episode_run_time[0] : 0) || 0),
    tg: String(payload.tagline || '').trim(),
    im: String(payload.imdb_id || '').trim(),
    ns: Number(payload.number_of_seasons || 0),
    ne: Number(payload.number_of_episodes || 0),
    ts: Date.now(),
  };
}

async function enrichTitlesCache(groups, cache, opts) {
  const { readToken, apiKey, baseUrl, language, maxFetch = 0, concurrency = 12 } = opts;
  if (!readToken && !apiKey) {
    return { fetched: 0, errors: 0 };
  }

  const now = Date.now();
  const missing = [];
  for (const grp of groups) {
    if (!isNumericId(grp.tmdbID)) continue;
    const entry = cache[grp.tmdbKey];
    if (entry) {
      const age = now - Number(entry.ts || 0);
      if (entry.notFound && age < TMDB_NEGATIVE_MAX_AGE_MS) continue;
      if (!entry.notFound && age < TMDB_CACHE_MAX_AGE_MS) continue;
    }
    missing.push(grp);
    if (maxFetch > 0 && missing.length >= maxFetch) break;
  }

  if (missing.length === 0) {
    return { fetched: 0, errors: 0 };
  }

  let idx = 0;
  let fetched = 0;
  let errors = 0;
  const workerCount = Math.min(concurrency, missing.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (idx < missing.length) {
        const grp = missing[idx++];
        try {
          const result = await fetchTMDBDetail(grp.itemType, grp.tmdbID, {
            baseUrl,
            readToken,
            apiKey,
            language,
            imdbID: grp.imdbID,
          });
          if (result) {
            if (result.notFound) {
              cache[grp.tmdbKey] = { notFound: true, ts: Date.now() };
            } else {
              cache[grp.tmdbKey] = result;
              fetched++;
            }
          } else {
            errors++;
          }
        } catch {
          errors++;
        }
      }
    })
  );

  return { fetched, errors };
}

function buildExpandedTitle(grp, tmdb) {
  const hasTMDB = tmdb && !tmdb.notFound;
  return {
    tmdb_id: grp.tmdbID,
    imdb_id: grp.imdbID || (hasTMDB ? tmdb.im : '') || '',
    item_type: grp.itemType,
    title: (hasTMDB && tmdb.t) || grp.fallbackTitle,
    original_title: hasTMDB ? tmdb.ot : '',
    overview: hasTMDB ? tmdb.ov : '',
    poster_url: hasTMDB ? buildImageUrl(POSTER_BASE_URL, tmdb.pp) : '',
    backdrop_url: hasTMDB ? buildImageUrl(BACKDROP_BASE_URL, tmdb.bp) : '',
    year: hasTMDB ? tmdb.yr : '',
    vote_average: hasTMDB ? tmdb.va : 0,
    genres: hasTMDB ? tmdb.g || [] : [],
    runtime: hasTMDB ? tmdb.rt || 0 : 0,
    tagline: hasTMDB ? tmdb.tg || '' : '',
    number_of_seasons: hasTMDB ? tmdb.ns || 0 : 0,
    number_of_episodes: hasTMDB ? tmdb.ne || 0 : 0,
    torrent_count: grp.torrentCount,
    latest_inserted_at: grp.latestInsertedAt,
    latest_release_name: grp.latestReleaseName,
    providers: grp.providers,
    languages: grp.languages,
    seasons: grp.seasons,
  };
}

function buildExpandedTorrent(entry, tmdb) {
  const hasTMDB = tmdb && !tmdb.notFound;
  return {
    id: entry.id,
    item_type: entry.mediaType,
    tmdb_id: entry.tmdbID,
    imdb_id: entry.imdbID,
    title: (hasTMDB && tmdb.t) || entry.fallbackTitle,
    poster_url: hasTMDB ? buildImageUrl(POSTER_BASE_URL, tmdb.pp) : '',
    year: hasTMDB ? tmdb.yr : '',
    release_name: entry.displayName,
    provider_slug: entry.providerSlug,
    provider_label: entry.providerLabel,
    provider_url: entry.providerURL,
    magnet_uri: entry.magnetURI,
    languages: entry.languages,
    seasons: entry.seasons,
    size_bytes: entry.sizeBytes,
    quality_tags: entry.qualityTags,
    inserted_at: entry.insertedAt,
  };
}

function normalizeStaticBasePath(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '/') return '';
  const cleaned = s.replace(/\/+$/, '');
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export async function buildStaticSite(options = {}) {
  const outDir = path.resolve(options.outDir || path.resolve(__dirname, '../dist-pages'));
  const publicDir = path.resolve(options.publicDir || path.resolve(__dirname, '../public'));
  const assetsSrcDir = path.join(publicDir, 'assets');
  const cacheFile = options.cacheFile ? path.resolve(options.cacheFile) : '';
  const source = options.source ?? process.env.BETOR_SEARCH_DOWNLOAD_ITEMS_URL ?? DEFAULT_SOURCE_URL;
  const readToken = String(options.tmdbReadAccessToken ?? process.env.TMDB_READ_ACCESS_TOKEN ?? '').trim();
  const apiKey = String(options.tmdbApiKey ?? process.env.TMDB_API_KEY ?? '').trim();
  const baseUrl = String(options.tmdbBaseUrl ?? process.env.TMDB_BASE_URL ?? DEFAULT_TMDB_BASE).trim();
  const language = String(options.tmdbLanguage ?? process.env.TMDB_LANGUAGE ?? 'pt-BR').trim() || 'pt-BR';
  const basePath = normalizeStaticBasePath(options.basePath ?? process.env.GITHUB_PAGES_BASE_PATH ?? '');
  const maxTMDBFetch = Number(options.maxTMDBFetch ?? 0) || 0;
  const chunkSize = Number(options.chunkSize || TORRENT_CHUNK_SIZE);

  const { items: rawItems, generatedAt } = await fetchBeTorDump(source);

  const providerCounts = new Map();
  let totalMovies = 0;
  let totalSeries = 0;

  const indexed = rawItems.map((item) => {
    const displayName = String(item.torrent_name || item.magnet_dn || extractDNFromMagnet(item.magnet_uri) || '').trim();
    const mediaType = inferMediaType(item, displayName) || normalizeMediaType(item.item_type) || 'movie';
    if (mediaType === 'movie') totalMovies++;
    else if (mediaType === 'tv') totalSeries++;
    const providerSlug = String(item.provider_slug || '').trim();
    if (providerSlug) {
      providerCounts.set(providerSlug, (providerCounts.get(providerSlug) || 0) + 1);
    }

    const tmdbID = String(item.tmdb_id || '').trim();
    const tmdbKey = tmdbID && (mediaType === 'movie' || mediaType === 'tv') ? `${mediaType}:${tmdbID}` : '';
    const insertedAt = item.inserted_at || item.updated_at || '';

    return {
      id: String(item.id || ''),
      mediaType,
      tmdbID,
      tmdbKey,
      imdbID: String(item.imdb_id || '').trim(),
      displayName,
      fallbackTitle: cleanFallbackTitle(displayName) || displayName,
      providerSlug,
      providerLabel: humanizeProvider(providerSlug),
      providerURL: String(item.provider_url || '').trim(),
      magnetURI: String(item.magnet_uri || ''),
      languages: Array.isArray(item.languages) ? item.languages.filter(Boolean) : [],
      seasons: collectItemSeasons(item, mediaType, displayName),
      sizeBytes: resolveSizeBytes(item),
      qualityTags: extractQualityTags(displayName),
      insertedAt,
      sortTs: Date.parse(insertedAt) || 0,
    };
  });

  indexed.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    return b.id.localeCompare(a.id);
  });

  const groupMap = new Map();
  const groupOrder = [];

  for (const entry of indexed) {
    if (!entry.tmdbKey) continue;
    let grp = groupMap.get(entry.tmdbKey);
    if (!grp) {
      grp = {
        tmdbKey: entry.tmdbKey,
        tmdbID: entry.tmdbID,
        imdbID: entry.imdbID,
        itemType: entry.mediaType,
        fallbackTitle: entry.fallbackTitle,
        latestInsertedAt: entry.insertedAt,
        latestReleaseName: entry.displayName,
        torrentCount: 0,
        providersSet: new Set(),
        langSet: new Set(),
        seasonSet: new Set(),
      };
      groupMap.set(entry.tmdbKey, grp);
      groupOrder.push(grp);
    }
    grp.torrentCount++;
    if (!grp.imdbID && entry.imdbID) grp.imdbID = entry.imdbID;
    if (entry.providerSlug) grp.providersSet.add(entry.providerSlug);
    entry.languages.forEach((l) => grp.langSet.add(l));
    entry.seasons.forEach((s) => grp.seasonSet.add(s));
  }

  // Deduplicate ghost groups sharing the same (itemType, imdbID) or orphan single-torrent title duplicates
  const mergeStaticGroup = (target, donor) => {
    if (!target || !donor || target === donor) return;
    target.torrentCount += donor.torrentCount;
    if (!target.imdbID && donor.imdbID) target.imdbID = donor.imdbID;
    if (donor.latestSortTs > target.latestSortTs) {
      target.latestSortTs = donor.latestSortTs;
      target.latestInsertedAt = donor.latestInsertedAt;
      target.latestReleaseName = donor.latestReleaseName;
    }
    for (const p of donor.providersSet) target.providersSet.add(p);
    for (const l of donor.langSet) target.langSet.add(l);
    for (const s of donor.seasonSet) target.seasonSet.add(s);
    // Point donor entries to canonical tmdbID so static detail pages find all torrents
    for (const entry of indexed) {
      if (entry.tmdbKey === donor.tmdbKey) {
        entry.tmdbID = target.tmdbID;
        entry.tmdbKey = target.tmdbKey;
        if (!entry.imdbID && target.imdbID) entry.imdbID = target.imdbID;
      }
    }
  };

  for (const grp of groupOrder) {
    grp.latestSortTs = Date.parse(grp.latestInsertedAt) || 0;
  }

  const droppedKeys = new Set();
  const byImdb = new Map();
  for (const grp of groupOrder) {
    if (!grp.imdbID) continue;
    const key = `${grp.itemType}:${grp.imdbID.toLowerCase()}`;
    if (!byImdb.has(key)) byImdb.set(key, []);
    byImdb.get(key).push(grp);
  }
  for (const list of byImdb.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => b.torrentCount - a.torrentCount || (Number(a.tmdbID) || 0) - (Number(b.tmdbID) || 0));
    for (let i = 1; i < list.length; i++) {
      mergeStaticGroup(list[0], list[i]);
      droppedKeys.add(list[i].tmdbKey);
    }
  }

  const multiByTitle = new Map();
  for (const grp of groupOrder) {
    if (droppedKeys.has(grp.tmdbKey) || grp.torrentCount < 2) continue;
    const normTitle = normalizeSearchText(grp.fallbackTitle);
    if (normTitle.length < 4) continue;
    const key = `${grp.itemType}:${normTitle}`;
    if (!multiByTitle.has(key)) multiByTitle.set(key, []);
    multiByTitle.get(key).push(grp);
  }
  for (const grp of groupOrder) {
    if (droppedKeys.has(grp.tmdbKey) || grp.imdbID || grp.torrentCount !== 1) continue;
    const normTitle = normalizeSearchText(grp.fallbackTitle);
    if (normTitle.length < 4) continue;
    const candidates = multiByTitle.get(`${grp.itemType}:${normTitle}`);
    if (!candidates?.length) continue;
    const grpYear = extractYearFromReleaseName(grp.latestReleaseName);
    const match = candidates.find((c) => {
      if (grp.itemType === 'movie' && grpYear) {
        const cy = extractYearFromReleaseName(c.latestReleaseName);
        if (cy && cy !== grpYear) return false;
      }
      return true;
    });
    if (match) {
      mergeStaticGroup(match, grp);
      droppedKeys.add(grp.tmdbKey);
    }
  }

  const finalGroups = groupOrder
    .filter((g) => !droppedKeys.has(g.tmdbKey))
    .sort((a, b) => b.latestSortTs - a.latestSortTs || b.tmdbKey.localeCompare(a.tmdbKey));

  for (const grp of finalGroups) {
    grp.providers = Array.from(grp.providersSet);
    grp.languages = Array.from(grp.langSet).sort();
    grp.seasons = Array.from(grp.seasonSet).sort((a, b) => a - b);
  }

  const providers = Array.from(providerCounts.entries())
    .map(([slug, count]) => ({ slug, label: humanizeProvider(slug), count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)));

  const tmdbEnabled = Boolean(readToken || apiKey);
  const cache = await loadCache(cacheFile);
  const tmdbStats = await enrichTitlesCache(finalGroups, cache, {
    readToken,
    apiKey,
    baseUrl,
    language,
    maxFetch: maxTMDBFetch,
  });
  await saveCache(cacheFile, cache);

  const movieGroups = finalGroups.filter((g) => g.itemType === 'movie');
  const seriesGroups = finalGroups.filter((g) => g.itemType === 'tv');

  const recentMovies = movieGroups.slice(0, 12).map((g) => buildExpandedTitle(g, cache[g.tmdbKey]));
  const recentSeries = seriesGroups.slice(0, 12).map((g) => buildExpandedTitle(g, cache[g.tmdbKey]));
  const recentTorrents = indexed.slice(0, 20).map((e) => buildExpandedTorrent(e, cache[e.tmdbKey]));
  const trending = [...finalGroups]
    .sort((a, b) => (b.torrentCount !== a.torrentCount ? b.torrentCount - a.torrentCount : b.latestSortTs - a.latestSortTs))
    .slice(0, 36)
    .map((g) => buildExpandedTitle(g, cache[g.tmdbKey]))
    .filter((item) => item.poster_url || item.backdrop_url)
    .slice(0, 12);

  const featured =
    [...recentMovies, ...recentSeries].find((item) => item.backdrop_url && item.poster_url) ||
    recentMovies[0] ||
    recentSeries[0] ||
    null;

  const chunkCount = Math.max(1, Math.ceil(indexed.length / chunkSize));

  const homePayload = {
    featured,
    trending,
    recent_movies: recentMovies,
    recent_series: recentSeries,
    recent_torrents: recentTorrents,
    providers,
    chunk_count: chunkCount,
    stats: {
      total_torrents: indexed.length,
      total_movies: totalMovies,
      total_series: totalSeries,
      unique_titles: finalGroups.length,
      tmdb_enabled: tmdbEnabled,
      catalog_generated_at: generatedAt,
      catalog_status: 'UP',
    },
  };

  const compactTitles = finalGroups.map((grp) => {
    const tmdb = cache[grp.tmdbKey];
    const hasTMDB = tmdb && !tmdb.notFound;
    return [
      grp.itemType === 'tv' ? 1 : 0,
      grp.tmdbID,
      grp.imdbID || (hasTMDB ? tmdb.im : '') || '',
      (hasTMDB && tmdb.t) || grp.fallbackTitle,
      hasTMDB ? tmdb.ot || '' : '',
      hasTMDB ? tmdb.pp || '' : '',
      hasTMDB ? tmdb.bp || '' : '',
      hasTMDB ? tmdb.yr || '' : '',
      hasTMDB ? Number(tmdb.va || 0) : 0,
      hasTMDB ? tmdb.g || [] : [],
      hasTMDB ? tmdb.ov || '' : '',
      hasTMDB ? Number(tmdb.rt || 0) : 0,
      hasTMDB ? tmdb.tg || '' : '',
      hasTMDB ? Number(tmdb.ns || 0) : 0,
      hasTMDB ? Number(tmdb.ne || 0) : 0,
      grp.torrentCount,
      grp.latestInsertedAt,
      grp.latestReleaseName,
      grp.providers,
      grp.languages,
      grp.seasons,
    ];
  });

  const titlesPayload = {
    generated_at: generatedAt,
    total_torrents: indexed.length,
    total_movies: totalMovies,
    total_series: totalSeries,
    tmdb_enabled: tmdbEnabled,
    chunk_count: chunkCount,
    providers,
    titles: compactTitles,
  };

  // Write static site output
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(path.join(outDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(outDir, 'data'), { recursive: true });

  const rawIndexHtml = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');
  let staticIndexHtml = rawIndexHtml.replace(
    /<meta\s+name="betor-mode"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="betor-mode" content="static">\n  <meta name="betor-base" content="${basePath}">`
  );
  if (!/name="betor-mode"/i.test(staticIndexHtml)) {
    staticIndexHtml = staticIndexHtml.replace(
      '</head>',
      `  <meta name="betor-mode" content="static">\n  <meta name="betor-base" content="${basePath}">\n</head>`
    );
  }
  if (basePath) {
    staticIndexHtml = staticIndexHtml
      .replace(/(href|src)="\/assets\//g, `$1="${basePath}/assets/`)
      .replace(/href="\/"/g, `href="${basePath}/"`)
      .replace(/href="\/(filmes|series|torrents|buscar)"/g, `href="${basePath}/$1"`);
  }

  await fs.writeFile(path.join(outDir, 'index.html'), staticIndexHtml);
  await fs.writeFile(path.join(outDir, '404.html'), staticIndexHtml);
  for (const routeDir of ['filmes', 'series', 'torrents', 'buscar']) {
    await fs.mkdir(path.join(outDir, routeDir), { recursive: true });
    await fs.writeFile(path.join(outDir, routeDir, 'index.html'), staticIndexHtml);
  }
  await fs.writeFile(path.join(outDir, '.nojekyll'), '');

  for (const file of ['styles.css', 'ui-helpers.js', 'static-catalog.js', 'app.js', 'favicon.svg']) {
    await fs.copyFile(path.join(assetsSrcDir, file), path.join(outDir, 'assets', file));
  }
  await fs.copyFile(path.join(assetsSrcDir, 'favicon.svg'), path.join(outDir, 'favicon.ico'));

  await fs.writeFile(path.join(outDir, 'data', 'home.json'), JSON.stringify(homePayload));
  await fs.writeFile(path.join(outDir, 'data', 'titles.json'), JSON.stringify(titlesPayload));

  for (let c = 0; c < chunkCount; c++) {
    const slice = indexed.slice(c * chunkSize, (c + 1) * chunkSize).map((e) => [
      e.id,
      e.mediaType === 'tv' ? 1 : 0,
      e.tmdbID,
      e.imdbID,
      e.providerSlug,
      e.displayName,
      e.magnetURI,
      e.languages,
      e.seasons,
      e.insertedAt,
      e.sizeBytes,
      e.qualityTags,
      e.providerURL,
    ]);
    await fs.writeFile(path.join(outDir, 'data', `torrents-${c}.json`), JSON.stringify(slice));
  }

  return {
    outDir,
    basePath,
    totalTorrents: indexed.length,
    uniqueTitles: finalGroups.length,
    chunkCount,
    tmdbEnabled,
    tmdbFetched: tmdbStats.fetched,
    tmdbErrors: tmdbStats.errors,
  };
}

function parseCLIArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--cache' && argv[i + 1]) opts.cacheFile = argv[++i];
    else if (arg === '--source' && argv[i + 1]) opts.source = argv[++i];
    else if (arg === '--base-path' && argv[i + 1] !== undefined) opts.basePath = argv[++i];
    else if (arg === '--max-tmdb-fetch' && argv[i + 1]) opts.maxTMDBFetch = Number(argv[++i]);
  }
  return opts;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const cliOpts = parseCLIArgs(process.argv.slice(2));
  const result = await buildStaticSite(cliOpts);
  console.log(
    `Built GitHub Pages site in ${result.outDir}: ${result.totalTorrents} torrents, ${result.uniqueTitles} titles, ${result.chunkCount} chunks (tmdb_enabled=${result.tmdbEnabled}, tmdb_fetched=${result.tmdbFetched}, tmdb_errors=${result.tmdbErrors})`
  );
}
