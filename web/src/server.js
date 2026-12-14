import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BACKDROP_BASE_URL,
  LOGO_BASE_URL,
  POSTER_BASE_URL,
  POSTER_CARD_BASE_URL,
  PROFILE_BASE_URL,
  buildImageUrl,
  extractYear,
  extractYearFromReleaseName,
  getTodayISODate,
  isNumericId,
  isReleasedDate,
  normalizeMediaType,
} from './lib/catalog-utils.mjs';
import { createCatalogService, normalizeSearchText } from './lib/catalog-service.mjs';

const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

const DETAILS_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 15 * 60 * 1000;
const SEARCH_TTL_MS = 10 * 60 * 1000;
const DISCOVER_TTL_MS = 30 * 60 * 1000;
const GENRES_TTL_MS = 24 * 60 * 60 * 1000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function mapTMDBListEntry(entry, fallbackMediaType = '') {
  const mediaType = fallbackMediaType || normalizeMediaType(entry?.media_type);
  if (!mediaType || !entry?.id) return null;
  const isTV = mediaType === 'tv';
  const title = String(isTV ? (entry.name || entry.title || '') : (entry.title || entry.name || '')).trim();
  const originalTitle = String(
    isTV ? (entry.original_name || entry.original_title || '') : (entry.original_title || entry.original_name || '')
  ).trim();
  const releaseDate = String(
    isTV ? (entry.first_air_date || entry.release_date || '') : (entry.release_date || entry.first_air_date || '')
  ).trim();

  return {
    tmdb_id: String(entry.id),
    media_type: mediaType,
    item_type: mediaType,
    title: title || originalTitle,
    original_title: originalTitle,
    overview: String(entry.overview || '').trim(),
    poster_url: buildImageUrl(POSTER_CARD_BASE_URL, entry.poster_path),
    backdrop_url: buildImageUrl(BACKDROP_BASE_URL, entry.backdrop_path),
    release_date: releaseDate,
    year: extractYear(releaseDate),
    vote_average: Number(entry.vote_average || 0),
  };
}

function createTMDBClient({ readToken = '', apiKey = '', baseUrl = 'https://api.themoviedb.org/3', language = 'pt-BR' } = {}) {
  let cleanBase = String(baseUrl || 'https://api.themoviedb.org/3').replace(/\/+$/, '');
  let cleanToken = String(readToken || '').trim();
  let cleanKey = String(apiKey || '').trim();
  let cleanLang = String(language || 'pt-BR').trim() || 'pt-BR';

  const detailsCache = new Map();
  const detailsInflight = new Map();
  const findCache = new Map();
  const searchCache = new Map();
  const searchInflight = new Map();
  const listCache = new Map();
  const listInflight = new Map();
  const genresCache = new Map();

  function enabled() {
    return Boolean(cleanToken || cleanKey);
  }

  function configure(next = {}) {
    const nextBase = next.baseUrl !== undefined ? String(next.baseUrl || 'https://api.themoviedb.org/3').replace(/\/+$/, '') : cleanBase;
    const nextToken = next.readToken !== undefined ? String(next.readToken || '').trim() : cleanToken;
    const nextKey = next.apiKey !== undefined ? String(next.apiKey || '').trim() : cleanKey;
    const nextLang = next.language !== undefined ? (String(next.language || 'pt-BR').trim() || 'pt-BR') : cleanLang;
    const changed = nextBase !== cleanBase || nextToken !== cleanToken || nextKey !== cleanKey || nextLang !== cleanLang;
    cleanBase = nextBase;
    cleanToken = nextToken;
    cleanKey = nextKey;
    cleanLang = nextLang;
    if (changed) {
      detailsCache.clear();
      findCache.clear();
      searchCache.clear();
      listCache.clear();
      genresCache.clear();
    }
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

    return fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8000),
    });
  }

  async function findByImdb(imdbID, preferredMediaType = '') {
    if (!enabled()) return null;
    const cleanImdb = String(imdbID || '').trim().toLowerCase();
    if (!/^tt\d+$/.test(cleanImdb)) return null;
    const pref = normalizeMediaType(preferredMediaType);
    const cacheKey = `${cleanImdb}:${pref || 'any'}`;
    const cached = findCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    try {
      const resp = await requestTMDB(`/find/${encodeURIComponent(cleanImdb)}`, {
        external_source: 'imdb_id',
        language: cleanLang,
      });
      if (!resp.ok) {
        findCache.set(cacheKey, { value: null, expiresAt: Date.now() + NEGATIVE_TTL_MS });
        return null;
      }
      const payload = await resp.json();
      const movieHits = Array.isArray(payload.movie_results) ? payload.movie_results : [];
      const tvHits = Array.isArray(payload.tv_results) ? payload.tv_results : [];
      let chosen = null;
      let chosenType = '';
      if (pref === 'tv' && tvHits.length > 0) {
        chosen = tvHits[0];
        chosenType = 'tv';
      } else if (pref === 'movie' && movieHits.length > 0) {
        chosen = movieHits[0];
        chosenType = 'movie';
      } else if (movieHits.length > 0) {
        chosen = movieHits[0];
        chosenType = 'movie';
      } else if (tvHits.length > 0) {
        chosen = tvHits[0];
        chosenType = 'tv';
      }
      const result = chosen?.id ? { mediaType: chosenType, tmdbID: String(chosen.id) } : null;
      findCache.set(cacheKey, {
        value: result,
        expiresAt: Date.now() + (result ? DETAILS_TTL_MS : NEGATIVE_TTL_MS),
      });
      return result;
    } catch {
      return null;
    }
  }

  async function fetchFallbackImages(mediaType, tmdbID) {
    try {
      const resp = await requestTMDB(`/${mediaType}/${tmdbID}/images`, {
        include_image_language: 'pt,en,null',
      });
      if (!resp.ok) return { poster_url: '', backdrop_url: '' };
      const payload = await resp.json();
      const posters = Array.isArray(payload.posters) ? payload.posters : [];
      const backdrops = Array.isArray(payload.backdrops) ? payload.backdrops : [];
      const pickBest = (list) => {
        if (list.length === 0) return '';
        const scoreLang = (iso) => (iso === 'pt' ? 3 : iso === 'en' ? 2 : !iso ? 1 : 0);
        const sorted = [...list].sort((a, b) => {
          const ls = scoreLang(b.iso_639_1) - scoreLang(a.iso_639_1);
          if (ls !== 0) return ls;
          return Number(b.vote_average || 0) - Number(a.vote_average || 0);
        });
        return sorted[0]?.file_path || '';
      };
      return {
        poster_url: buildImageUrl(POSTER_BASE_URL, pickBest(posters)),
        backdrop_url: buildImageUrl(BACKDROP_BASE_URL, pickBest(backdrops)),
      };
    } catch {
      return { poster_url: '', backdrop_url: '' };
    }
  }

  async function resolveViaFallback(normType, cleanID, { full = false, imdbID = '', fallbackTitle = '', releaseName = '' } = {}) {
    if (imdbID) {
      const found = await findByImdb(imdbID, normType);
      if (found && (found.tmdbID !== cleanID || found.mediaType !== normType)) {
        const resolved = await getDetails(found.mediaType, found.tmdbID, { full, _isFallback: true });
        if (resolved && (resolved.poster_url || resolved.backdrop_url || resolved.overview)) {
          return resolved;
        }
      }
    }

    const cleanTitle = String(fallbackTitle || '').trim();
    const normQuery = normalizeSearchText(cleanTitle);
    if (normQuery.length >= 3) {
      const releaseYear = extractYearFromReleaseName(releaseName);
      const paged = await searchPaged(cleanTitle, normType, 1);
      const candidates = paged.items || [];
      const pickMatch = (list) =>
        list.find((hit) => {
          if (!hit.poster_url) return false;
          const normHitTitle = normalizeSearchText(hit.title);
          const normHitOrig = normalizeSearchText(hit.original_title);
          const exactTitle = normHitTitle === normQuery || normHitOrig === normQuery;
          if (!exactTitle) return false;
          if (releaseYear && hit.year && Math.abs(Number(hit.year) - Number(releaseYear)) > 1) {
            return false;
          }
          return true;
        });

      let hit = pickMatch(candidates);
      if (!hit) {
        const multi = await searchPaged(cleanTitle, '', 1);
        hit = pickMatch(multi.items || []);
      }
      if (hit && (hit.tmdb_id !== cleanID || hit.media_type !== normType)) {
        const resolved = await getDetails(hit.media_type, hit.tmdb_id, { full, _isFallback: true });
        if (resolved && resolved.poster_url) {
          return resolved;
        }
      }
    }

    return null;
  }

  async function getDetails(
    mediaType,
    tmdbID,
    { full = false, imdbID = '', fallbackTitle = '', releaseName = '', _isFallback = false } = {}
  ) {
    if (!enabled()) return null;
    const normType = normalizeMediaType(mediaType);
    const cleanID = String(tmdbID ?? '').trim();
    if (!normType || !isNumericId(cleanID)) return null;

    const key = `${normType}:${cleanID}:${full ? 'full' : 'lite'}`;
    const fullKey = `${normType}:${cleanID}:full`;
    const now = Date.now();
    const cached = detailsCache.get(key) || (!full ? detailsCache.get(fullKey) : null);
    if (cached && cached.expiresAt > now) {
      if (cached.notFound) return null;
      return cached.value;
    }

    if (detailsInflight.has(key)) {
      return detailsInflight.get(key);
    }

    const promise = (async () => {
      try {
        const params = { language: cleanLang };
        if (full) {
          params.append_to_response = 'credits,recommendations,watch/providers,external_ids';
        }
        const resp = await requestTMDB(`/${normType}/${cleanID}`, params);
        if (resp.status === 404) {
          if (!_isFallback && (imdbID || fallbackTitle)) {
            const rescued = await resolveViaFallback(normType, cleanID, { full, imdbID, fallbackTitle, releaseName });
            if (rescued) {
              detailsCache.set(key, { value: rescued, expiresAt: Date.now() + DETAILS_TTL_MS });
              return rescued;
            }
          }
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

        const imdbId = String(payload.imdb_id || payload.external_ids?.imdb_id || '').trim();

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
          vote_count: Number(payload.vote_count || 0),
          genres: Array.isArray(payload.genres) ? payload.genres.map((g) => String(g?.name || '').trim()).filter(Boolean) : [],
          runtime,
          tagline: String(payload.tagline || '').trim(),
          status: String(payload.status || '').trim(),
          imdb_id: imdbId,
          number_of_seasons: Number(payload.number_of_seasons || 0),
          number_of_episodes: Number(payload.number_of_episodes || 0),
        };

        if (full) {
          const castRaw = Array.isArray(payload.credits?.cast) ? payload.credits.cast : [];
          summary.cast = castRaw.slice(0, 10).map((person) => ({
            id: String(person.id || ''),
            name: String(person.name || '').trim(),
            character: String(person.character || '').trim(),
            profile_url: buildImageUrl(PROFILE_BASE_URL, person.profile_path),
          })).filter((p) => p.name);

          const directors = [];
          if (isTV && Array.isArray(payload.created_by)) {
            for (const c of payload.created_by) {
              if (c?.name && !directors.includes(c.name)) directors.push(c.name);
            }
          }
          if (Array.isArray(payload.credits?.crew)) {
            for (const member of payload.credits.crew) {
              if ((member.job === 'Director' || member.job === 'Creator') && member.name && !directors.includes(member.name)) {
                directors.push(member.name);
              }
            }
          }
          summary.directors = directors.slice(0, 4);

          const recsRaw = Array.isArray(payload.recommendations?.results) ? payload.recommendations.results : [];
          summary.recommendations = recsRaw
            .map((r) => mapTMDBListEntry(r, r.media_type ? '' : normType))
            .filter((r) => r && isReleasedDate(r.release_date))
            .slice(0, 12);

          const brProviders = payload['watch/providers']?.results?.BR || null;
          if (brProviders) {
            const seenProv = new Set();
            const mapList = (list, kind) =>
              (Array.isArray(list) ? list : [])
                .map((p) => ({
                  id: String(p.provider_id || ''),
                  name: String(p.provider_name || '').trim(),
                  logo_url: buildImageUrl(LOGO_BASE_URL, p.logo_path),
                  kind,
                }))
                .filter((p) => {
                  if (!p.name || seenProv.has(`${p.kind}:${p.name}`)) return false;
                  seenProv.add(`${p.kind}:${p.name}`);
                  return true;
                });

            const flatrate = mapList(brProviders.flatrate, 'streaming');
            const free = mapList([...(brProviders.free || []), ...(brProviders.ads || [])], 'gratis');
            const rent = mapList(brProviders.rent, 'aluguel');
            const buy = mapList(brProviders.buy, 'compra');
            if (flatrate.length || free.length || rent.length || buy.length) {
              summary.watch_providers = {
                link: String(brProviders.link || ''),
                flatrate: flatrate.slice(0, 8),
                free: free.slice(0, 6),
                rent: rent.slice(0, 6),
                buy: buy.slice(0, 6),
              };
            }
          }

          if (isTV && Array.isArray(payload.seasons)) {
            summary.seasons_info = payload.seasons
              .filter((s) => Number(s.season_number) > 0)
              .map((s) => ({
                season_number: Number(s.season_number),
                name: String(s.name || `Temporada ${s.season_number}`).trim(),
                episode_count: Number(s.episode_count || 0),
                year: extractYear(s.air_date),
                poster_url: buildImageUrl(POSTER_CARD_BASE_URL, s.poster_path),
              }));
          }
        }

        if (!summary.poster_url && !_isFallback) {
          const imgs = await fetchFallbackImages(normType, cleanID);
          if (imgs.poster_url) summary.poster_url = imgs.poster_url;
          if (!summary.backdrop_url && imgs.backdrop_url) summary.backdrop_url = imgs.backdrop_url;
        }

        if (!summary.poster_url && !_isFallback && (imdbID || fallbackTitle)) {
          const rescued = await resolveViaFallback(normType, cleanID, {
            full,
            imdbID: imdbID || summary.imdb_id,
            fallbackTitle: fallbackTitle || summary.title,
            releaseName,
          });
          if (rescued && rescued.poster_url) {
            detailsCache.set(key, { value: rescued, expiresAt: Date.now() + DETAILS_TTL_MS });
            return rescued;
          }
        }

        if (!summary.poster_url && summary.backdrop_url) {
          summary.poster_url = summary.backdrop_url;
        }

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
      unique.push({
        mediaType: normType,
        tmdbID: cleanID,
        imdbID: String(ref?.imdbID || ref?.imdb_id || '').trim(),
        fallbackTitle: String(ref?.fallbackTitle || ref?.title || '').trim(),
        releaseName: String(ref?.releaseName || ref?.latest_release_name || ref?.release_name || '').trim(),
        key,
      });
    }

    const concurrency = Math.min(8, unique.length);
    let idx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (idx < unique.length) {
        const current = unique[idx++];
        const summary = await getDetails(current.mediaType, current.tmdbID, {
          imdbID: current.imdbID,
          fallbackTitle: current.fallbackTitle,
          releaseName: current.releaseName,
        });
        if (summary) {
          out.set(current.key, summary);
        }
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function searchPaged(query, itemType = '', page = 1) {
    const empty = { items: [], page: 1, total_pages: 1, total_results: 0 };
    if (!enabled()) return empty;
    const trimmed = String(query ?? '').trim();
    if (!trimmed) return empty;

    const normType = normalizeMediaType(itemType);
    const scope = normType || 'multi';
    const safePage = Math.max(1, Math.min(500, Number(page) || 1));
    const cacheKey = `${scope}:${safePage}:${trimmed.toLowerCase()}`;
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
          page: String(safePage),
        });
        if (!resp.ok) {
          return empty;
        }
        const payload = await resp.json();
        const rawResults = Array.isArray(payload.results) ? payload.results : [];
        const items = [];
        for (const entry of rawResults) {
          const mapped = mapTMDBListEntry(entry, scope === 'multi' ? '' : scope);
          if (!mapped) continue;
          if (!isReleasedDate(mapped.release_date)) continue;
          items.push(mapped);
        }
        const result = {
          items,
          page: Number(payload.page || safePage),
          total_pages: Number(payload.total_pages || 1),
          total_results: Number(payload.total_results || items.length),
        };
        searchCache.set(cacheKey, { value: result, expiresAt: Date.now() + SEARCH_TTL_MS });
        return result;
      } catch {
        return empty;
      } finally {
        searchInflight.delete(cacheKey);
      }
    })();

    searchInflight.set(cacheKey, promise);
    return promise;
  }

  async function search(query, itemType = '') {
    const paged = await searchPaged(query, itemType, 1);
    return paged.items.slice(0, 15);
  }

  async function fetchCachedList(cacheKey, endpointPath, params, fallbackMediaType = '') {
    const empty = { items: [], page: 1, total_pages: 1, total_results: 0 };
    if (!enabled()) return empty;
    const cached = listCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    if (listInflight.has(cacheKey)) {
      return listInflight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        const resp = await requestTMDB(endpointPath, params);
        if (!resp.ok) return empty;
        const payload = await resp.json();
        const rawResults = Array.isArray(payload.results) ? payload.results : [];
        const items = rawResults
          .map((entry) => mapTMDBListEntry(entry, fallbackMediaType))
          .filter((entry) => entry && isReleasedDate(entry.release_date));
        const result = {
          items,
          page: Number(payload.page || params.page || 1),
          total_pages: Number(payload.total_pages || 1),
          total_results: Number(payload.total_results || items.length),
        };
        listCache.set(cacheKey, { value: result, expiresAt: Date.now() + DISCOVER_TTL_MS });
        return result;
      } catch {
        return empty;
      } finally {
        listInflight.delete(cacheKey);
      }
    })();

    listInflight.set(cacheKey, promise);
    return promise;
  }

  async function getTrending(mediaType = 'all', page = 1) {
    const safeType = mediaType === 'movie' || mediaType === 'tv' ? mediaType : 'all';
    const safePage = Math.max(1, Math.min(500, Number(page) || 1));
    const cacheKey = `trending:${safeType}:${safePage}:${cleanLang}`;
    return fetchCachedList(
      cacheKey,
      `/trending/${safeType}/week`,
      { language: cleanLang, page: String(safePage) },
      safeType === 'all' ? '' : safeType
    );
  }

  async function discover(mediaType, { genre = '', year = '', sortBy = 'popularity.desc', voteCountGte = '', withoutGenres = '', page = 1 } = {}) {
    const normType = normalizeMediaType(mediaType) || 'movie';
    const safePage = Math.max(1, Math.min(500, Number(page) || 1));
    const today = getTodayISODate();
    const params = {
      language: cleanLang,
      include_adult: 'false',
      sort_by: sortBy || 'popularity.desc',
      page: String(safePage),
    };
    if (normType === 'tv') {
      params['first_air_date.lte'] = today;
    } else {
      params['primary_release_date.lte'] = today;
    }
    if (genre && /^\d+$/.test(String(genre))) {
      params.with_genres = String(genre);
    } else if (withoutGenres) {
      params.without_genres = String(withoutGenres);
    }
    if (year && /^\d{4}$/.test(String(year))) {
      if (normType === 'tv') params.first_air_date_year = String(year);
      else params.primary_release_year = String(year);
    }
    if (voteCountGte) {
      params['vote_count.gte'] = String(voteCountGte);
    }
    if (sortBy === 'primary_release_date.desc' || sortBy === 'first_air_date.desc') {
      params['vote_count.gte'] = String(voteCountGte || 15);
    }

    const cacheKey = `discover:${normType}:${JSON.stringify(params)}`;
    return fetchCachedList(cacheKey, `/discover/${normType}`, params, normType);
  }

  async function getGenres(mediaType = 'movie') {
    if (!enabled()) return [];
    const normType = normalizeMediaType(mediaType) || 'movie';
    const cacheKey = `genres:${normType}:${cleanLang}`;
    const cached = genresCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    try {
      const resp = await requestTMDB(`/genre/${normType}/list`, { language: cleanLang });
      if (!resp.ok) return [];
      const payload = await resp.json();
      const genres = Array.isArray(payload.genres)
        ? payload.genres.map((g) => ({ id: String(g.id), name: String(g.name || '').trim() })).filter((g) => g.id && g.name)
        : [];
      genresCache.set(cacheKey, { value: genres, expiresAt: Date.now() + GENRES_TTL_MS });
      return genres;
    } catch {
      return [];
    }
  }

  return {
    enabled,
    configure,
    get language() {
      return cleanLang;
    },
    getDetails,
    getBatchDetails,
    search,
    searchPaged,
    getTrending,
    discover,
    getGenres,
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
      const summary = await tmdbClient.getDetails(titleObj.item_type, titleObj.tmdb_id, { full: true });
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

async function sendCompressed(req, res, status, baseHeaders, rawBuffer, method = 'GET') {
  const headers = { ...baseHeaders, Vary: 'Accept-Encoding' };
  const accept = String(req?.headers?.['accept-encoding'] || '');
  let body = rawBuffer;

  if (method !== 'HEAD' && rawBuffer.length >= 1024) {
    if (accept.includes('br')) {
      body = await brotliCompressAsync(rawBuffer, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      headers['Content-Encoding'] = 'br';
    } else if (accept.includes('gzip')) {
      body = await gzipAsync(rawBuffer, { level: 5 });
      headers['Content-Encoding'] = 'gzip';
    }
  }

  headers['Content-Length'] = String(body.length);
  res.writeHead(status, headers);
  if (method === 'HEAD') {
    res.end();
    return;
  }
  res.end(body);
}

async function sendJSON(req, res, status, data, method = 'GET', cacheControl = 'no-store') {
  const buf = Buffer.from(JSON.stringify(data), 'utf8');
  await sendCompressed(
    req,
    res,
    status,
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
    buf,
    method
  );
}

const staticFileCache = new Map();

async function serveFile(req, res, filePath, method = 'GET', cacheControl = 'public, max-age=300') {
  try {
    const stat = await fs.stat(filePath);
    const cached = staticFileCache.get(filePath);
    let content;
    let etag;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      content = cached.content;
      etag = cached.etag;
    } else {
      content = await fs.readFile(filePath);
      const hash = crypto.createHash('sha1').update(content).digest('hex').slice(0, 16);
      etag = `W/"${hash}"`;
      staticFileCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, content, etag });
    }

    if (req?.headers?.['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
      res.end();
      return true;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    await sendCompressed(
      req,
      res,
      200,
      {
        'Content-Type': contentType,
        'Cache-Control': cacheControl,
        ETag: etag,
      },
      content,
      method
    );
    return true;
  } catch {
    return false;
  }
}

export function createAppServer(options = {}) {
  const rawBetorApiUrl = options.betorApiUrl !== undefined ? options.betorApiUrl : (process.env.BETOR_API_URL || '');
  const betorApiUrl = String(rawBetorApiUrl).trim().replace(/\/+$/, '');
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const tmdb = createTMDBClient({
    readToken: options.tmdbReadAccessToken ?? process.env.TMDB_READ_ACCESS_TOKEN ?? '',
    apiKey: options.tmdbApiKey ?? process.env.TMDB_API_KEY ?? '',
    baseUrl: options.tmdbBaseUrl ?? process.env.TMDB_BASE_URL ?? 'https://api.themoviedb.org/3',
    language: options.tmdbLanguage ?? process.env.TMDB_LANGUAGE ?? 'pt-BR',
  });
  const catalogService = !betorApiUrl
    ? createCatalogService({
        tmdb,
        downloadItemsUrl: options.downloadItemsUrl,
        updateIntervalMinutes: options.updateIntervalMinutes,
        fallbackSamplePath: options.fallbackSamplePath,
        initialItems: options.initialItems,
        generatedAt: options.generatedAt,
      })
    : null;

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
      await sendJSON(req, res, 200, { enabled: tmdb.enabled(), language: tmdb.language }, method, 'no-store');
      return;
    }

    if (pathname === '/api/tmdb/search') {
      const q = parsedUrl.searchParams.get('q') || '';
      const type = parsedUrl.searchParams.get('type') || '';
      const items = await tmdb.search(q, type);
      await sendJSON(req, res, 200, { query: q, enabled: tmdb.enabled(), items }, method, 'public, max-age=60');
      return;
    }

    if (pathname.startsWith('/api/tmdb/details/')) {
      const rest = pathname.slice('/api/tmdb/details/'.length).replace(/\/+$/, '');
      const parts = rest.split('/');
      if (parts.length !== 2 || !normalizeMediaType(parts[0]) || !isNumericId(parts[1])) {
        await sendJSON(req, res, 400, { error: 'invalid tmdb details path; expected /api/tmdb/details/{movie|tv}/{id}' }, method);
        return;
      }
      if (!tmdb.enabled()) {
        await sendJSON(req, res, 503, { error: 'tmdb integration disabled' }, method);
        return;
      }
      const summary = await tmdb.getDetails(parts[0], parts[1]);
      if (!summary) {
        await sendJSON(req, res, 404, { error: 'tmdb resource not found' }, method);
        return;
      }
      await sendJSON(req, res, 200, summary, method, 'public, max-age=300');
      return;
    }

    // 2. BeTor API endpoints (built-in Node.js catalog engine or proxy to external Go backend)
    if (pathname === '/health' || pathname.startsWith('/v1/search/') || pathname === '/v1/search' || pathname.startsWith('/v1/catalog/')) {
      if (catalogService) {
        try {
          if (pathname === '/health') {
            await catalogService.ensureReady();
            const health = catalogService.getHealth();
            const code = health.status === 'DOWN' ? 503 : 200;
            await sendJSON(req, res, code, health, method, 'no-store');
            return;
          }

          if (pathname === '/v1/search' || pathname === '/v1/search/') {
            const results = await catalogService.searchProwlarr(parsedUrl.searchParams);
            await sendJSON(req, res, 200, results, method, 'no-store');
            return;
          }

          if (pathname.startsWith('/v1/catalog/')) {
            const sub = pathname.slice('/v1/catalog/'.length).replace(/\/+$/, '');
            if (sub === 'home') {
              await sendJSON(req, res, 200, await catalogService.getHome(), method, 'public, max-age=60, stale-while-revalidate=300');
              return;
            }
            if (sub === 'providers') {
              await sendJSON(req, res, 200, await catalogService.getProviders(), method, 'public, max-age=300');
              return;
            }
            if (sub === 'genres') {
              await sendJSON(req, res, 200, await catalogService.getGenres(parsedUrl.searchParams), method, 'public, max-age=3600');
              return;
            }
            if (sub === 'titles') {
              await sendJSON(req, res, 200, await catalogService.browseTitles(parsedUrl.searchParams), method, 'public, max-age=60');
              return;
            }
            if (sub === 'torrents') {
              await sendJSON(req, res, 200, await catalogService.browseTorrents(parsedUrl.searchParams), method, 'public, max-age=30');
              return;
            }
            if (sub === 'search') {
              await sendJSON(req, res, 200, await catalogService.searchCatalog(parsedUrl.searchParams), method, 'public, max-age=60');
              return;
            }
            if (sub === 'title') {
              await sendJSON(req, res, 400, { error: 'invalid title path; expected /v1/catalog/title/{type}/{tmdbID}' }, method);
              return;
            }
            if (sub.startsWith('title/')) {
              const parts = sub.slice('title/'.length).split('/');
              if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
                await sendJSON(req, res, 400, { error: 'invalid title path; expected /v1/catalog/title/{type}/{tmdbID}' }, method);
                return;
              }
              const detail = await catalogService.getTitleDetail(parts[0], parts[1]);
              await sendJSON(
                req,
                res,
                detail.status,
                detail.body,
                method,
                detail.status === 200 ? 'public, max-age=120' : 'no-store'
              );
              return;
            }
            await sendJSON(req, res, 404, { error: 'catalog route not found' }, method);
            return;
          }
        } catch (err) {
          await sendJSON(req, res, 500, { error: err?.message || 'internal catalog error' }, method);
          return;
        }
      }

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
            await sendJSON(req, res, upstreamResp.status, enriched, method);
            return;
          } catch {
            // Fall through and forward raw text if JSON parse failed
          }
        }
        await sendCompressed(
          req,
          res,
          upstreamResp.status,
          { 'Content-Type': contentType, 'Cache-Control': 'no-store' },
          Buffer.from(rawText, 'utf8'),
          method
        );
      } catch {
        await sendJSON(req, res, 502, { error: 'betor-search backend unavailable' }, method);
      }
      return;
    }

    // Reject unknown /api or /v1 routes
    if (pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/v1/') || pathname === '/v1') {
      await sendJSON(req, res, 404, { error: 'route not found' }, method);
      return;
    }

    // 3. Static assets & favicon
    const assetsDir = path.join(publicDir, 'assets');
    if (pathname === '/favicon.ico') {
      const ok = await serveFile(req, res, path.join(assetsDir, 'favicon.svg'), method, 'public, max-age=86400');
      if (!ok) {
        await sendJSON(req, res, 404, { error: 'favicon not found' }, method);
      }
      return;
    }

    const assetsMarker = pathname.indexOf('/assets/');
    if (assetsMarker !== -1 || pathname === '/styles.css' || pathname === '/app.js' || pathname === '/favicon.svg') {
      const rel = assetsMarker !== -1 ? pathname.slice(assetsMarker + '/assets/'.length) : pathname.slice(1);
      const safeTarget = path.resolve(assetsDir, rel);
      if (!safeTarget.startsWith(assetsDir + path.sep)) {
        await sendJSON(req, res, 404, { error: 'asset not found' }, method);
        return;
      }
      const ok = await serveFile(req, res, safeTarget, method, 'public, max-age=300');
      if (!ok) {
        await sendJSON(req, res, 404, { error: 'asset not found' }, method);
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
      const ok = await serveFile(req, res, path.join(publicDir, 'index.html'), method, 'no-cache');
      if (!ok) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('index.html not found');
      }
      return;
    }

    // Fallback for any other clean frontend route without file extension
    if (!path.extname(pathname)) {
      const ok = await serveFile(req, res, path.join(publicDir, 'index.html'), method, 'no-cache');
      if (ok) return;
    }

    await sendJSON(req, res, 404, { error: 'not found' }, method);
  });

  return {
    server,
    tmdb,
    betorApiUrl,
    catalogService,
  };
}

function parseEnvContent(raw) {
  const out = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

async function readLocalEnvVars() {
  const projectRoot = path.resolve(__dirname, '../..');
  const merged = {};
  for (const filename of ['.env', '.env.local']) {
    try {
      const content = await fs.readFile(path.join(projectRoot, filename), 'utf8');
      Object.assign(merged, parseEnvContent(content));
    } catch {
      // Ignore missing or unreadable local env files
    }
  }
  return merged;
}

function loadLocalEnvFiles() {
  if (typeof process.loadEnvFile !== 'function') return;
  const projectRoot = path.resolve(__dirname, '../..');
  for (const filename of ['.env.local', '.env']) {
    try {
      process.loadEnvFile(path.join(projectRoot, filename));
    } catch {
      // Ignore missing or unreadable local env files
    }
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  loadLocalEnvFiles();
  const port = Number(process.env.PORT || 3000) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const app = createAppServer();
  if (app.catalogService) {
    app.catalogService.startBackgroundSync();
  }
  const envTimer = setInterval(async () => {
    const fileVars = await readLocalEnvVars();
    app.tmdb.configure({
      readToken: process.env.TMDB_READ_ACCESS_TOKEN || fileVars.TMDB_READ_ACCESS_TOKEN || '',
      apiKey: process.env.TMDB_API_KEY || fileVars.TMDB_API_KEY || '',
      language: process.env.TMDB_LANGUAGE || fileVars.TMDB_LANGUAGE || 'pt-BR',
    });
  }, 5000);
  if (typeof envTimer.unref === 'function') {
    envTimer.unref();
  }
  app.server.listen(port, host, () => {
    const modeLabel = app.catalogService ? 'standalone-catalog' : `proxy=${app.betorApiUrl}`;
    console.log(
      `betor-catalog-web listening on http://${host}:${port} (mode=${modeLabel}, tmdb_enabled=${app.tmdb.enabled()})`
    );
  });
}
