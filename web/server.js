import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public');

const POSTER_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const BACKDROP_BASE_URL = 'https://image.tmdb.org/t/p/w1280';
const DETAILS_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 15 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function normalizeMediaType(mediaType) {
  const clean = String(mediaType ?? '').trim().toLowerCase();
  if (clean === 'movie' || clean === 'movies' || clean === 'filme' || clean === 'filmes') {
    return 'movie';
  }
  if (clean === 'tv' || clean === 'series' || clean === 'serie' || clean === 'séries' || clean === 'série') {
    return 'tv';
  }
  return '';
}

function isNumericId(id) {
  return typeof id === 'string' && /^[0-9]+$/.test(id.trim());
}

function buildImageUrl(prefix, imagePath) {
  const trimmed = String(imagePath ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  return prefix + (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
}

function extractYear(dateStr) {
  const s = String(dateStr ?? '').trim();
  return s.length >= 4 ? s.slice(0, 4) : '';
}

function createTMDBClient({ readToken = '', apiKey = '', baseUrl = 'https://api.themoviedb.org/3', language = 'pt-BR' } = {}) {
  const cleanBase = String(baseUrl || 'https://api.themoviedb.org/3').replace(/\/+$/, '');
  const cleanToken = String(readToken || '').trim();
  const cleanKey = String(apiKey || '').trim();
  const cleanLang = String(language || 'pt-BR').trim() || 'pt-BR';

  const detailsCache = new Map();
  const detailsInflight = new Map();
  const searchCache = new Map();
  const searchInflight = new Map();

  function enabled() {
    return Boolean(cleanToken || cleanKey);
  }

  async function requestTMDB(endpointPath, params = {}) {
    const url = new URL(`${cleanBase}${endpointPath}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
    const headers = { Accept: 'application/json' };
    if (cleanToken) {
      headers.Authorization = `Bearer ${cleanToken}`;
    } else if (cleanKey) {
      url.searchParams.set('api_key', cleanKey);
    }

    const resp = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
    return resp;
  }

  async function getDetails(mediaType, tmdbID) {
    if (!enabled()) return null;
    const normType = normalizeMediaType(mediaType);
    const cleanID = String(tmdbID ?? '').trim();
    if (!normType || !isNumericId(cleanID)) return null;

    const key = `${normType}:${cleanID}`;
    const now = Date.now();
    const cached = detailsCache.get(key);
    if (cached && cached.expiresAt > now) {
      if (cached.notFound) return null;
      return cached.value;
    }

    if (detailsInflight.has(key)) {
      return detailsInflight.get(key);
    }

    const promise = (async () => {
      try {
        const resp = await requestTMDB(`/${normType}/${cleanID}`, { language: cleanLang });
        if (resp.status === 404) {
          detailsCache.set(key, { notFound: true, expiresAt: Date.now() + NEGATIVE_TTL_MS });
          return null;
        }
        if (!resp.ok) {
          return null;
        }
        const payload = await resp.json();
        const isTV = normType === 'tv';
        const title = String(isTV ? (payload.name || payload.title || '') : (payload.title || payload.name || '')).trim();
        const originalTitle = String(
          isTV ? (payload.original_name || payload.original_title || '') : (payload.original_title || payload.original_name || '')
        ).trim();
        const releaseDate = String(
          isTV ? (payload.first_air_date || payload.release_date || '') : (payload.release_date || payload.first_air_date || '')
        ).trim();
        let runtime = Number(payload.runtime || 0);
        if (!runtime && isTV && Array.isArray(payload.episode_run_time) && payload.episode_run_time.length > 0) {
          runtime = Number(payload.episode_run_time[0] || 0);
        }

        const summary = {
          tmdb_id: String(payload.id || cleanID),
          media_type: normType,
          title,
          original_title: originalTitle,
          overview: String(payload.overview || '').trim(),
          poster_url: buildImageUrl(POSTER_BASE_URL, payload.poster_path),
          backdrop_url: buildImageUrl(BACKDROP_BASE_URL, payload.backdrop_path),
          release_date: releaseDate,
          year: extractYear(releaseDate),
          vote_average: Number(payload.vote_average || 0),
          genres: Array.isArray(payload.genres) ? payload.genres.map((g) => String(g?.name || '').trim()).filter(Boolean) : [],
          runtime,
          tagline: String(payload.tagline || '').trim(),
          imdb_id: String(payload.imdb_id || '').trim(),
          number_of_seasons: Number(payload.number_of_seasons || 0),
          number_of_episodes: Number(payload.number_of_episodes || 0),
        };
        detailsCache.set(key, { value: summary, expiresAt: Date.now() + DETAILS_TTL_MS });
        return summary;
      } catch {
        return null;
      } finally {
        detailsInflight.delete(key);
      }
    })();

    detailsInflight.set(key, promise);
    return promise;
  }

  async function getBatchDetails(refs) {
    const out = new Map();
    if (!enabled() || !Array.isArray(refs) || refs.length === 0) return out;

    const unique = [];
    const seen = new Set();
    for (const ref of refs) {
      const normType = normalizeMediaType(ref?.mediaType || ref?.item_type || ref?.media_type);
      const cleanID = String(ref?.tmdbID || ref?.tmdb_id || '').trim();
      if (!normType || !isNumericId(cleanID)) continue;
      const key = `${normType}:${cleanID}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ mediaType: normType, tmdbID: cleanID, key });
    }

    const concurrency = Math.min(6, unique.length);
    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < unique.length) {
        const current = unique[idx++];
        const summary = await getDetails(current.mediaType, current.tmdbID);
        if (summary) {
          out.set(current.key, summary);
        }
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function search(query, itemType = '') {
    if (!enabled()) return [];
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return [];

    const normType = normalizeMediaType(itemType);
    const scope = normType || 'multi';
    const cacheKey = `${scope}:${trimmed.toLowerCase()}`;
    const cached = searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (searchInflight.has(cacheKey)) {
      return searchInflight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        const resp = await requestTMDB(`/search/${scope}`, {
          query: trimmed,
          language: cleanLang,
          include_adult: 'false',
          page: '1',
        });
        if (!resp.ok) {
          return [];
        }
        const payload = await resp.json();
        const rawResults = Array.isArray(payload.results) ? payload.results : [];
        const hits = [];
        for (const entry of rawResults) {
          const mediaType = scope === 'multi' ? normalizeMediaType(entry.media_type) : scope;
          if (!mediaType || !entry.id) continue;
          const isTV = mediaType === 'tv';
          const title = String(isTV ? (entry.name || entry.title || '') : (entry.title || entry.name || '')).trim();
          const originalTitle = String(
            isTV ? (entry.original_name || entry.original_title || '') : (entry.original_title || entry.original_name || '')
          ).trim();
          const releaseDate = String(
            isTV ? (entry.first_air_date || entry.release_date || '') : (entry.release_date || entry.first_air_date || '')
          ).trim();

          hits.push({
            tmdb_id: String(entry.id),
            media_type: mediaType,
            title: title || originalTitle,
            original_title: originalTitle,
            overview: String(entry.overview || '').trim(),
            poster_url: buildImageUrl(POSTER_BASE_URL, entry.poster_path),
            backdrop_url: buildImageUrl(BACKDROP_BASE_URL, entry.backdrop_path),
            year: extractYear(releaseDate),
            vote_average: Number(entry.vote_average || 0),
          });
          if (hits.length >= 15) break;
        }
        searchCache.set(cacheKey, { value: hits, expiresAt: Date.now() + SEARCH_TTL_MS });
        return hits;
      } catch {
        return [];
      } finally {
        searchInflight.delete(cacheKey);
      }
    })();

    searchInflight.set(cacheKey, promise);
    return promise;
  }

  return {
    enabled,
    language: cleanLang,
    getDetails,
    getBatchDetails,
    search,
  };
}

function applyTMDBToTitle(item, summary) {
  if (!item || !summary) return item;
  return {
    ...item,
    title: summary.title || item.title,
    original_title: summary.original_title || item.original_title,
    overview: summary.overview || item.overview,
    poster_url: summary.poster_url || item.poster_url,
    backdrop_url: summary.backdrop_url || item.backdrop_url,
    release_date: summary.release_date || item.release_date,
    year: summary.year || item.year,
    vote_average: summary.vote_average || item.vote_average,
    genres: summary.genres?.length ? summary.genres : item.genres,
    runtime: summary.runtime || item.runtime,
    tagline: summary.tagline || item.tagline,
    imdb_id: item.imdb_id || summary.imdb_id,
    number_of_seasons: summary.number_of_seasons || item.number_of_seasons,
    number_of_episodes: summary.number_of_episodes || item.number_of_episodes,
  };
}

function applyTMDBToTorrent(torrent, summary) {
  if (!torrent || !summary) return torrent;
  return {
    ...torrent,
    title: summary.title || torrent.title,
    poster_url: summary.poster_url || torrent.poster_url,
    year: summary.year || torrent.year,
  };
}

async function enrichCatalogPayload(pathname, payload, tmdbClient) {
  if (!payload || typeof payload !== 'object' || !tmdbClient.enabled()) {
    return payload;
  }

  const refs = [];
  const collect = (entry) => {
    if (entry && entry.tmdb_id && !entry.poster_url) {
      refs.push({ mediaType: entry.item_type, tmdbID: entry.tmdb_id });
    }
  };

  if (pathname === '/v1/catalog/home') {
    const alreadyEnabled = Boolean(payload.stats?.tmdb_enabled);
    if (alreadyEnabled) return payload;

    collect(payload.featured);
    (payload.recent_movies || []).forEach(collect);
    (payload.recent_series || []).forEach(collect);
    (payload.recent_torrents || []).forEach(collect);

    const tmdbMap = await tmdbClient.getBatchDetails(refs);
    const enrichTitle = (t) => applyTMDBToTitle(t, tmdbMap.get(`${normalizeMediaType(t.item_type)}:${t.tmdb_id}`));
    const enrichTorrent = (t) => applyTMDBToTorrent(t, tmdbMap.get(`${normalizeMediaType(t.item_type)}:${t.tmdb_id}`));

    const movies = (payload.recent_movies || []).map(enrichTitle);
    const series = (payload.recent_series || []).map(enrichTitle);
    const torrents = (payload.recent_torrents || []).map(enrichTorrent);

    let featured = payload.featured ? enrichTitle(payload.featured) : null;
    if (!featured?.backdrop_url || !featured?.poster_url) {
      const better = [...movies, ...series].find((item) => item.backdrop_url && item.poster_url);
      if (better) featured = better;
    }

    return {
      ...payload,
      featured,
      recent_movies: movies,
      recent_series: series,
      recent_torrents: torrents,
      stats: {
        ...(payload.stats || {}),
        tmdb_enabled: true,
      },
    };
  }

  if (pathname === '/v1/catalog/titles' || pathname === '/v1/catalog/torrents') {
    const items = Array.isArray(payload.items) ? payload.items : [];
    items.forEach(collect);
    if (refs.length === 0) return payload;
    const tmdbMap = await tmdbClient.getBatchDetails(refs);
    const isTitles = pathname === '/v1/catalog/titles';
    return {
      ...payload,
      items: items.map((entry) => {
        const summary = tmdbMap.get(`${normalizeMediaType(entry.item_type)}:${entry.tmdb_id}`);
        return isTitles ? applyTMDBToTitle(entry, summary) : applyTMDBToTorrent(entry, summary);
      }),
    };
  }

  if (pathname === '/v1/catalog/search') {
    if (payload.tmdb_enabled) return payload;
    (payload.titles || []).forEach(collect);
    (payload.torrents || []).forEach(collect);
    const tmdbMap = await tmdbClient.getBatchDetails(refs);
    return {
      ...payload,
      titles: (payload.titles || []).map((t) => applyTMDBToTitle(t, tmdbMap.get(`${normalizeMediaType(t.item_type)}:${t.tmdb_id}`))),
      torrents: (payload.torrents || []).map((t) => applyTMDBToTorrent(t, tmdbMap.get(`${normalizeMediaType(t.item_type)}:${t.tmdb_id}`))),
      tmdb_enabled: true,
    };
  }

  if (pathname.startsWith('/v1/catalog/title/')) {
    if (payload.tmdb_enabled) return payload;
    const titleObj = payload.title;
    if (titleObj?.tmdb_id) {
      const summary = await tmdbClient.getDetails(titleObj.item_type, titleObj.tmdb_id);
      if (summary) {
        return {
          ...payload,
          title: applyTMDBToTitle(titleObj, summary),
          torrents: (payload.torrents || []).map((t) => applyTMDBToTorrent(t, summary)),
          tmdb_enabled: true,
        };
      }
    }
    return { ...payload, tmdb_enabled: true };
  }

  return payload;
}

function sendJSON(res, status, data, method = 'GET') {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

async function serveFile(res, filePath, method = 'GET', cacheControl = 'public, max-age=300') {
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

export function createAppServer(options = {}) {
  const betorApiUrl = String(options.betorApiUrl || process.env.BETOR_API_URL || 'http://localhost:8080').replace(/\/+$/, '');
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const tmdb = createTMDBClient({
    readToken: options.tmdbReadAccessToken ?? process.env.TMDB_READ_ACCESS_TOKEN ?? '',
    apiKey: options.tmdbApiKey ?? process.env.TMDB_API_KEY ?? '',
    baseUrl: options.tmdbBaseUrl ?? process.env.TMDB_BASE_URL ?? 'https://api.themoviedb.org/3',
    language: options.tmdbLanguage ?? process.env.TMDB_LANGUAGE ?? 'pt-BR',
  });

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, {
        Allow: 'GET, HEAD',
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(JSON.stringify({ error: 'method not allowed' }));
      return;
    }

    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    // 1. Direct Node.js TMDB endpoints
    if (pathname === '/api/tmdb/status') {
      sendJSON(res, 200, { enabled: tmdb.enabled(), language: tmdb.language }, method);
      return;
    }

    if (pathname === '/api/tmdb/search') {
      const q = parsedUrl.searchParams.get('q') || '';
      const type = parsedUrl.searchParams.get('type') || '';
      const items = await tmdb.search(q, type);
      sendJSON(res, 200, { query: q, enabled: tmdb.enabled(), items }, method);
      return;
    }

    if (pathname.startsWith('/api/tmdb/details/')) {
      const rest = pathname.slice('/api/tmdb/details/'.length).replace(/\/+$/, '');
      const parts = rest.split('/');
      if (parts.length !== 2 || !normalizeMediaType(parts[0]) || !isNumericId(parts[1])) {
        sendJSON(res, 400, { error: 'invalid tmdb details path; expected /api/tmdb/details/{movie|tv}/{id}' }, method);
        return;
      }
      if (!tmdb.enabled()) {
        sendJSON(res, 503, { error: 'tmdb integration disabled' }, method);
        return;
      }
      const summary = await tmdb.getDetails(parts[0], parts[1]);
      if (!summary) {
        sendJSON(res, 404, { error: 'tmdb resource not found' }, method);
        return;
      }
      sendJSON(res, 200, summary, method);
      return;
    }

    // 2. Proxy BeTor Go backend endpoints
    if (pathname === '/health' || pathname.startsWith('/v1/search/') || pathname === '/v1/search' || pathname.startsWith('/v1/catalog/')) {
      const upstreamUrl = `${betorApiUrl}${pathname}${parsedUrl.search}`;
      try {
        const upstreamResp = await fetch(upstreamUrl, {
          method,
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(15000),
        });
        const contentType = upstreamResp.headers.get('content-type') || 'application/json; charset=utf-8';
        if (method === 'HEAD') {
          res.writeHead(upstreamResp.status, { 'Content-Type': contentType });
          res.end();
          return;
        }
        const rawText = await upstreamResp.text();
        if (upstreamResp.ok && pathname.startsWith('/v1/catalog/') && contentType.includes('application/json')) {
          try {
            const parsed = JSON.parse(rawText);
            const enriched = await enrichCatalogPayload(pathname, parsed, tmdb);
            sendJSON(res, upstreamResp.status, enriched, method);
            return;
          } catch {
            // Fall through and forward raw text if JSON parse failed
          }
        }
        res.writeHead(upstreamResp.status, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        });
        res.end(rawText);
      } catch {
        sendJSON(res, 502, { error: 'betor-search backend unavailable' }, method);
      }
      return;
    }

    // Reject unknown /api or /v1 routes
    if (pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/v1/') || pathname === '/v1') {
      sendJSON(res, 404, { error: 'route not found' }, method);
      return;
    }

    // 3. Static assets & favicon
    if (pathname === '/favicon.ico') {
      const ok = await serveFile(res, path.join(publicDir, 'favicon.svg'), method, 'public, max-age=86400');
      if (!ok) {
        sendJSON(res, 404, { error: 'favicon not found' }, method);
      }
      return;
    }

    const assetsMarker = pathname.indexOf('/assets/');
    if (assetsMarker !== -1 || pathname === '/styles.css' || pathname === '/app.js' || pathname === '/favicon.svg') {
      const rel = assetsMarker !== -1 ? pathname.slice(assetsMarker + '/assets/'.length) : pathname.slice(1);
      const safeTarget = path.resolve(publicDir, rel);
      if (!safeTarget.startsWith(publicDir + path.sep)) {
        sendJSON(res, 404, { error: 'asset not found' }, method);
        return;
      }
      const ok = await serveFile(res, safeTarget, method, 'no-cache');
      if (!ok) {
        sendJSON(res, 404, { error: 'asset not found' }, method);
      }
      return;
    }

    // 4. SPA routes -> index.html
    const isSPARoute =
      pathname === '/' ||
      pathname === '/filmes' ||
      pathname === '/series' ||
      pathname === '/torrents' ||
      pathname === '/buscar' ||
      /^\/titulo\/(movie|tv)\/[0-9]+\/?$/.test(pathname);

    if (isSPARoute) {
      const ok = await serveFile(res, path.join(publicDir, 'index.html'), method, 'no-cache');
      if (!ok) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html not found');
      }
      return;
    }

    // Fallback for any other clean frontend route without file extension
    if (!path.extname(pathname)) {
      const ok = await serveFile(res, path.join(publicDir, 'index.html'), method, 'no-cache');
      if (ok) return;
    }

    sendJSON(res, 404, { error: 'not found' }, method);
  });

  return {
    server,
    tmdb,
    betorApiUrl,
  };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT || 3000) || 3000;
  const app = createAppServer();
  app.server.listen(port, () => {
    console.log(
      `betor-catalog-web listening on http://localhost:${port} (betor_api=${app.betorApiUrl}, tmdb_enabled=${app.tmdb.enabled()})`
    );
  });
}
