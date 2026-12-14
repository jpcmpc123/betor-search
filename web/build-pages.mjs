import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SOURCE_URL = 'https://v1.betor.top/download-items/';
const DEFAULT_TMDB_BASE = 'https://api.themoviedb.org/3';
const POSTER_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const BACKDROP_BASE_URL = 'https://image.tmdb.org/t/p/w1280';
const TORRENT_CHUNK_SIZE = 8000;
const TMDB_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const TMDB_NEGATIVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function normalizeMediaType(mediaType) {
  const clean = String(mediaType ?? '').trim().toLowerCase();
  if (clean === 'movie' || clean === 'movies' || clean === 'filme' || clean === 'filmes') return 'movie';
  if (clean === 'tv' || clean === 'series' || clean === 'serie' || clean === 'séries' || clean === 'série') return 'tv';
  return '';
}

function isNumericId(id) {
  return typeof id === 'string' && /^[0-9]+$/.test(id.trim());
}

function humanizeProvider(slug) {
  const clean = String(slug ?? '').trim().toLowerCase();
  const known = {
    '': 'BeTor',
    'comando-torrents': 'Comando Torrents',
    hdrtorrents: 'HDR Torrents',
    'rede-torrent': 'Rede Torrent',
    'torrent-dos-filmes': 'Torrent Dos Filmes',
    'sem-torrent': 'Sem Torrent',
    bludv: 'BluDV',
    'onde-baixa': 'Onde Baixa',
    'starck-filmes': 'Starck Filmes',
    lapumia: 'Lapumia',
  };
  if (clean in known) return known[clean];
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ') || slug;
}

function resolveSizeBytes(item) {
  if (Number(item?.torrent_size) > 0) return Number(item.torrent_size);
  const magnet = String(item?.magnet_uri || '');
  if (!magnet) return 0;
  try {
    const u = new URL(magnet);
    const xl = Number(u.searchParams.get('xl') || 0);
    return xl > 0 ? xl : 0;
  } catch {
    return 0;
  }
}

function extractDNFromMagnet(magnetURI) {
  if (!magnetURI) return '';
  try {
    const u = new URL(magnetURI);
    return (u.searchParams.get('dn') || '').trim();
  } catch {
    return '';
  }
}

function collectItemSeasons(item, mediaType, displayName) {
  const seen = new Set();
  for (const s of item?.seasons || []) {
    if (Number(s) > 0) seen.add(Number(s));
  }
  for (const ep of item?.episodes || []) {
    if (Number(ep?.season) > 0) seen.add(Number(ep.season));
  }
  if (seen.size === 0 && mediaType === 'tv' && displayName) {
    const matches = displayName.matchAll(/\bS(\d{1,2})(?:E\d{1,3}|\b)/gi);
    for (const m of matches) {
      const n = Number(m[1]);
      if (n > 0) seen.add(n);
    }
  }
  return Array.from(seen).sort((a, b) => a - b);
}

function extractQualityTags(name) {
  const upper = String(name || '').toUpperCase();
  const joined = ` ${upper.replace(/[^A-Z0-9.-]+/g, ' ')} `;
  const tags = [];
  const add = (t) => {
    if (!tags.includes(t)) tags.push(t);
  };

  if (upper.includes('2160P') || joined.includes(' 4K ') || joined.includes('.4K.')) add('4K');
  else if (upper.includes('1080P')) add('1080p');
  else if (upper.includes('720P')) add('720p');

  if (upper.includes('WEB-DL') || upper.includes('WEBDL')) add('WEB-DL');
  else if (upper.includes('WEBRIP')) add('WEBRip');
  else if (upper.includes('BLURAY') || upper.includes('BLU-RAY')) add('BluRay');
  else if (upper.includes('CAMRIP') || upper.includes('HDCAM')) add('CAM');

  if (joined.includes(' HDR ') || upper.includes('.HDR.') || upper.includes('HDR10')) add('HDR');
  if (upper.includes('DUAL')) add('DUAL');
  if (upper.includes('NACIONAL')) add('NACIONAL');
  if (upper.includes('DUBLADO')) add('DUBLADO');
  if (upper.includes('LEGENDADO')) add('LEGENDADO');
  if (upper.includes('5.1')) add('5.1');
  if (upper.includes('X265') || upper.includes('H265') || upper.includes('HEVC')) add('x265');

  return tags;
}

function cleanFallbackTitle(name) {
  let s = String(name || '').trim();
  if (!s) return '';
  s = s.replace(/\.(mkv|mp4|avi)$/i, '');
  s = s.replace(/^(?:[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]*)+/i, '');
  s = s.replace(/^[ .-_]+/, '');
  s = s.replace(/^(?:(?:WEB-DL|WEBRip|BluRay|CAMRip|1080P|2160P|720P|4K|MKV|MP4|5\.1|2\.0|DUAL|DUBLADO(?:-NAO-OFICIAL)?|DUAL-AUDIO|LEGENDADO|NACIONAL|EPISODIO-\d+)[\s._-]+)+/i, '');
  s = s.replace(/^[ .-_]+/, '');
  const cut = s.search(/(?:\bS\d{1,2}(?:E\d{1,3}(?:-\d{1,3})?)?\b|\b(?:19|20)\d{2}\b|\b(?:2160p|1080p|720p|480p|4K|WEB-DL|WEBRip|BluRay|CAMRip|DUAL|DUBLADO|LEGENDADO|NACIONAL|x264|x265|HEVC|H264)\b)/i);
  if (cut > 2) s = s.slice(0, cut);
  s = s.replace(/[._]/g, ' ').replace(/^[\s\-–—]+|[\s\-–—]+$/g, '').replace(/\s+/g, ' ');
  return s || String(name || '').trim();
}

function extractYear(dateStr) {
  const s = String(dateStr || '').trim();
  return s.length >= 4 ? s.slice(0, 4) : '';
}

function buildImageUrl(prefix, imagePath) {
  const trimmed = String(imagePath || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  return prefix + (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
}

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

async function fetchTMDBDetail(mediaType, tmdbID, { baseUrl, readToken, apiKey, language }) {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/${mediaType}/${tmdbID}`);
  url.searchParams.set('language', language);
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
    if (resp.status === 404) {
      return { notFound: true };
    }
    if (resp.status >= 500 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      continue;
    }
    if (!resp.ok) {
      return null;
    }

    const payload = await resp.json();
    const isTV = mediaType === 'tv';
    return {
      t: String(isTV ? (payload.name || payload.title || '') : (payload.title || payload.name || '')).trim(),
      ot: String(isTV ? (payload.original_name || payload.original_title || '') : (payload.original_title || payload.original_name || '')).trim(),
      ov: String(payload.overview || '').trim(),
      pp: String(payload.poster_path || '').trim(),
      bp: String(payload.backdrop_path || '').trim(),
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
  return null;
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

export async function buildStaticSite(options = {}) {
  const outDir = path.resolve(options.outDir || path.join(__dirname, 'dist-pages'));
  const publicDir = path.resolve(options.publicDir || path.join(__dirname, 'public'));
  const cacheFile = options.cacheFile ? path.resolve(options.cacheFile) : '';
  const source = options.source ?? process.env.BETOR_SEARCH_DOWNLOAD_ITEMS_URL ?? DEFAULT_SOURCE_URL;
  const readToken = String(options.tmdbReadAccessToken ?? process.env.TMDB_READ_ACCESS_TOKEN ?? '').trim();
  const apiKey = String(options.tmdbApiKey ?? process.env.TMDB_API_KEY ?? '').trim();
  const baseUrl = String(options.tmdbBaseUrl ?? process.env.TMDB_BASE_URL ?? DEFAULT_TMDB_BASE).trim();
  const language = String(options.tmdbLanguage ?? process.env.TMDB_LANGUAGE ?? 'pt-BR').trim() || 'pt-BR';
  const maxTMDBFetch = Number(options.maxTMDBFetch ?? 0) || 0;
  const chunkSize = Number(options.chunkSize || TORRENT_CHUNK_SIZE);

  const { items: rawItems, generatedAt } = await fetchBeTorDump(source);

  const providerCounts = new Map();
  let totalMovies = 0;
  let totalSeries = 0;

  const indexed = rawItems.map((item) => {
    const mediaType = normalizeMediaType(item.item_type) || String(item.item_type || 'movie').toLowerCase();
    if (mediaType === 'movie') totalMovies++;
    else if (mediaType === 'tv') totalSeries++;

    const displayName = String(item.torrent_name || item.magnet_dn || extractDNFromMagnet(item.magnet_uri) || '').trim();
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

  for (const grp of groupOrder) {
    grp.providers = Array.from(grp.providersSet);
    grp.languages = Array.from(grp.langSet).sort();
    grp.seasons = Array.from(grp.seasonSet).sort((a, b) => a - b);
  }

  const providers = Array.from(providerCounts.entries())
    .map(([slug, count]) => ({ slug, label: humanizeProvider(slug), count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)));

  const tmdbEnabled = Boolean(readToken || apiKey);
  const cache = await loadCache(cacheFile);
  const tmdbStats = await enrichTitlesCache(groupOrder, cache, {
    readToken,
    apiKey,
    baseUrl,
    language,
    maxFetch: maxTMDBFetch,
  });
  await saveCache(cacheFile, cache);

  const movieGroups = groupOrder.filter((g) => g.itemType === 'movie');
  const seriesGroups = groupOrder.filter((g) => g.itemType === 'tv');

  const recentMovies = movieGroups.slice(0, 12).map((g) => buildExpandedTitle(g, cache[g.tmdbKey]));
  const recentSeries = seriesGroups.slice(0, 12).map((g) => buildExpandedTitle(g, cache[g.tmdbKey]));
  const recentTorrents = indexed.slice(0, 20).map((e) => buildExpandedTorrent(e, cache[e.tmdbKey]));

  const featured =
    [...recentMovies, ...recentSeries].find((item) => item.backdrop_url && item.poster_url) ||
    recentMovies[0] ||
    recentSeries[0] ||
    null;

  const chunkCount = Math.max(1, Math.ceil(indexed.length / chunkSize));

  const homePayload = {
    featured,
    recent_movies: recentMovies,
    recent_series: recentSeries,
    recent_torrents: recentTorrents,
    providers,
    chunk_count: chunkCount,
    stats: {
      total_torrents: indexed.length,
      total_movies: totalMovies,
      total_series: totalSeries,
      unique_titles: groupOrder.length,
      tmdb_enabled: tmdbEnabled,
      catalog_generated_at: generatedAt,
      catalog_status: 'UP',
    },
  };

  const compactTitles = groupOrder.map((grp) => {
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
  const staticIndexHtml = rawIndexHtml.replace(
    '</head>',
    '  <meta name="betor-mode" content="static">\n</head>'
  );
  await fs.writeFile(path.join(outDir, 'index.html'), staticIndexHtml);
  await fs.writeFile(path.join(outDir, '404.html'), staticIndexHtml);
  await fs.writeFile(path.join(outDir, '.nojekyll'), '');

  for (const file of ['styles.css', 'app.js', 'favicon.svg']) {
    await fs.copyFile(path.join(publicDir, file), path.join(outDir, 'assets', file));
  }
  await fs.copyFile(path.join(publicDir, 'favicon.svg'), path.join(outDir, 'favicon.ico'));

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
    totalTorrents: indexed.length,
    uniqueTitles: groupOrder.length,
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
