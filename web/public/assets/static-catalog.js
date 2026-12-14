// Static Catalog Adapter for GitHub Pages (betor-mode="static")
// Serves all /v1/catalog/* client requests from pre-generated data/*.json files.

const POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
const POSTER_CARD_BASE = 'https://image.tmdb.org/t/p/w342';
const POSTER_THUMB_BASE = 'https://image.tmdb.org/t/p/w185';
const BACKDROP_BASE = 'https://image.tmdb.org/t/p/w1280';

const PROVIDER_NAMES = {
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

export function normalizeBasePath(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '/') return '';
  const cleaned = s.replace(/\/+$/, '');
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

export function withBasePath(appPath, basePath = '') {
  const base = normalizeBasePath(basePath);
  const target = String(appPath ?? '/');
  if (!target.startsWith('/')) return target;
  if (!base) return target;
  if (target === '/') return `${base}/`;
  if (target === base || target.startsWith(`${base}/`) || target.startsWith(`${base}?`)) {
    return target;
  }
  return `${base}${target}`;
}

export function stripBasePath(pathname, basePath = '') {
  const base = normalizeBasePath(basePath);
  let p = String(pathname ?? '/');
  if (base && (p === base || p.startsWith(`${base}/`))) {
    p = p.slice(base.length) || '/';
  }
  p = p.replace(/\/index\.html$/i, '') || '/';
  p = p.replace(/\/+$/, '') || '/';
  return p;
}

function buildImg(prefix, pathOrUrl) {
  const s = String(pathOrUrl ?? '').trim();
  if (!s) return '';
  if (s.startsWith('http://') || s.startsWith('https://')) {
    const sizeMatch = prefix.match(/\/t\/p\/([^/]+)$/);
    if (sizeMatch) {
      return s.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/.*)$/, `$1${sizeMatch[1]}$2`);
    }
    return s;
  }
  return `${prefix}${s.startsWith('/') ? s : `/${s}`}`;
}

function humanizeProvider(slug) {
  const clean = String(slug ?? '').trim().toLowerCase();
  if (clean in PROVIDER_NAMES) return PROVIDER_NAMES[clean];
  return (
    clean
      .split(/[-_]+/)
      .filter(Boolean)
      .map((p) => p[0].toUpperCase() + p.slice(1))
      .join(' ') || slug
  );
}

function normalizeText(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesLang(langs, target) {
  const clean = String(target || '').trim().toLowerCase();
  if (!clean) return true;
  if (!Array.isArray(langs)) return false;
  return langs.some((l) => {
    const low = String(l || '').trim().toLowerCase();
    if (low === clean) return true;
    if (clean === 'pt' && low.startsWith('pt')) return true;
    return false;
  });
}

function expandTitleRow(row, { cardSize = false } = {}) {
  const itemType = row[0] === 1 ? 'tv' : 'movie';
  const posterPath = row[5] || '';
  const backdropPath = row[6] || '';
  const posterUrl = buildImg(cardSize ? POSTER_CARD_BASE : POSTER_BASE, posterPath || backdropPath);
  return {
    item_type: itemType,
    tmdb_id: String(row[1] || ''),
    imdb_id: String(row[2] || ''),
    title: String(row[3] || ''),
    original_title: String(row[4] || ''),
    poster_url: posterUrl,
    backdrop_url: buildImg(BACKDROP_BASE, backdropPath),
    year: String(row[7] || ''),
    vote_average: Number(row[8] || 0),
    genres: Array.isArray(row[9]) ? row[9] : [],
    overview: String(row[10] || ''),
    runtime: Number(row[11] || 0),
    tagline: String(row[12] || ''),
    number_of_seasons: Number(row[13] || 0),
    number_of_episodes: Number(row[14] || 0),
    torrent_count: Number(row[15] || 0),
    latest_inserted_at: String(row[16] || ''),
    latest_release_name: String(row[17] || ''),
    providers: Array.isArray(row[18]) ? row[18] : [],
    languages: Array.isArray(row[19]) ? row[19] : [],
    seasons: Array.isArray(row[20]) ? row[20] : [],
  };
}

function expandTorrentRow(row, titleByKey, titleByImdb) {
  const itemType = row[1] === 1 ? 'tv' : 'movie';
  const tmdbID = String(row[2] || '');
  const imdbID = String(row[3] || '');
  const key = tmdbID ? `${itemType}:${tmdbID}` : '';
  const refTitle =
    (key && titleByKey.get(key)) ||
    (imdbID && titleByImdb.get(`${itemType}:${imdbID.toLowerCase()}`)) ||
    null;
  const providerSlug = String(row[4] || '');
  return {
    id: String(row[0] || ''),
    item_type: refTitle?.item_type || itemType,
    tmdb_id: refTitle?.tmdb_id || tmdbID,
    imdb_id: imdbID || refTitle?.imdb_id || '',
    title: refTitle?.title || String(row[5] || ''),
    poster_url: refTitle?.poster_thumb || '',
    year: refTitle?.year || '',
    provider_slug: providerSlug,
    provider_label: humanizeProvider(providerSlug),
    release_name: String(row[5] || ''),
    magnet_uri: String(row[6] || ''),
    languages: Array.isArray(row[7]) ? row[7] : [],
    seasons: Array.isArray(row[8]) ? row[8] : [],
    inserted_at: String(row[9] || ''),
    size_bytes: Number(row[10] || 0),
    quality_tags: Array.isArray(row[11]) ? row[11] : [],
    provider_url: String(row[12] || ''),
  };
}

export function createStaticCatalog({ basePath = '', fetcher = fetch } = {}) {
  const base = normalizeBasePath(basePath);
  let homePromise = null;
  let titlesPromise = null;
  let torrentsPromise = null;

  async function loadJson(relPath, signal) {
    const url = withBasePath(relPath, base);
    const resp = await fetcher(url, { headers: { Accept: 'application/json' }, signal });
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }

  function getHomeData(signal) {
    if (!homePromise) {
      homePromise = loadJson('/data/home.json', signal).catch((err) => {
        homePromise = null;
        throw err;
      });
    }
    return homePromise;
  }

  function getTitlesIndex(signal) {
    if (!titlesPromise) {
      titlesPromise = loadJson('/data/titles.json', signal)
        .then((raw) => {
          const all = [];
          const movies = [];
          const series = [];
          const byKey = new Map();
          const byImdb = new Map();
          const genresByType = { movie: new Set(), tv: new Set() };

          for (const row of raw.titles || []) {
            const expanded = expandTitleRow(row, { cardSize: true });
            expanded.full_poster_url = buildImg(POSTER_BASE, row[5] || row[6] || '');
            expanded.poster_thumb = buildImg(POSTER_THUMB_BASE, row[5] || row[6] || '');
            expanded.norm_search = normalizeText(
              `${expanded.title} ${expanded.original_title} ${expanded.latest_release_name} ${expanded.imdb_id} ${expanded.tmdb_id}`
            );
            expanded.norm_title = normalizeText(`${expanded.title} ${expanded.original_title}`);
            expanded.sort_ts = Date.parse(expanded.latest_inserted_at) || 0;
            all.push(expanded);
            if (expanded.item_type === 'tv') series.push(expanded);
            else movies.push(expanded);

            const key = `${expanded.item_type}:${expanded.tmdb_id}`;
            if (!byKey.has(key)) byKey.set(key, expanded);
            if (expanded.imdb_id) {
              const ik = `${expanded.item_type}:${expanded.imdb_id.toLowerCase()}`;
              if (!byImdb.has(ik)) byImdb.set(ik, expanded);
            }
            for (const g of expanded.genres) {
              genresByType[expanded.item_type]?.add(g);
            }
          }

          return {
            meta: raw,
            all,
            movies,
            series,
            byKey,
            byImdb,
            providers: Array.isArray(raw.providers) ? raw.providers : [],
            genres: {
              movie: Array.from(genresByType.movie)
                .sort((a, b) => a.localeCompare(b, 'pt-BR'))
                .map((name) => ({ id: name, name })),
              tv: Array.from(genresByType.tv)
                .sort((a, b) => a.localeCompare(b, 'pt-BR'))
                .map((name) => ({ id: name, name })),
            },
          };
        })
        .catch((err) => {
          titlesPromise = null;
          throw err;
        });
    }
    return titlesPromise;
  }

  function getAllTorrents(signal) {
    if (!torrentsPromise) {
      torrentsPromise = getTitlesIndex(signal)
        .then(async (idx) => {
          const chunkCount = Math.max(1, Number(idx.meta.chunk_count || 1));
          const chunks = await Promise.all(
            Array.from({ length: chunkCount }, (_, i) => loadJson(`/data/torrents-${i}.json`, signal))
          );
          const list = [];
          for (const chunk of chunks) {
            if (!Array.isArray(chunk)) continue;
            for (const row of chunk) {
              const t = expandTorrentRow(row, idx.byKey, idx.byImdb);
              t._normSearch = normalizeText(
                `${t.release_name} ${t.title} ${t.provider_slug} ${t.provider_label} ${t.imdb_id} ${t.tmdb_id}`
              );
              list.push(t);
            }
          }
          return list;
        })
        .catch((err) => {
          torrentsPromise = null;
          throw err;
        });
    }
    return torrentsPromise;
  }

  async function request(rawUrl, { signal } = {}) {
    const parsed = new URL(rawUrl, 'http://static.local');
    const p = parsed.pathname;
    const sp = parsed.searchParams;

    if (p === '/v1/catalog/home') {
      const home = await getHomeData(signal);
      const trending = Array.isArray(home.trending) && home.trending.length > 0
        ? home.trending
        : [...(home.recent_movies || []), ...(home.recent_series || [])]
            .filter((item) => item.poster_url)
            .sort((a, b) => Number(b.torrent_count || 0) - Number(a.torrent_count || 0))
            .slice(0, 12);
      return { ...home, trending, static_mode: true };
    }

    if (p === '/v1/catalog/providers') {
      const home = await getHomeData(signal);
      return { items: Array.isArray(home.providers) ? home.providers : [] };
    }

    if (p === '/v1/catalog/genres') {
      const itemType = sp.get('item_type') === 'tv' ? 'tv' : 'movie';
      const idx = await getTitlesIndex(signal);
      return { item_type: itemType, genres: idx.genres[itemType] || [] };
    }

    if (p === '/v1/catalog/titles') {
      const idx = await getTitlesIndex(signal);
      const itemType = sp.get('item_type') || '';
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const genre = (sp.get('genre') || '').trim();
      const year = (sp.get('year') || '').trim();
      const sort = (sp.get('sort') || 'recent').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
      const size = Math.min(48, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));

      const pool = itemType === 'movie' ? idx.movies : itemType === 'tv' ? idx.series : idx.all;
      const filtered = pool.filter((item) => {
        if (provider && !item.providers.includes(provider)) return false;
        if (language && !matchesLang(item.languages, language)) return false;
        if (genre && !item.genres.includes(genre)) return false;
        if (year && item.year !== year) return false;
        return true;
      });

      if (sort === 'popular') {
        filtered.sort((a, b) => b.torrent_count - a.torrent_count || b.sort_ts - a.sort_ts);
      } else if (sort === 'rating') {
        filtered.sort((a, b) => b.vote_average - a.vote_average || b.torrent_count - a.torrent_count);
      }

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / size));
      const start = (page - 1) * size;
      return {
        items: filtered.slice(start, start + size),
        total,
        page,
        size,
        total_pages: totalPages,
        source: 'torrents',
        tmdb_enabled: false,
        static_mode: true,
      };
    }

    if (p === '/v1/catalog/torrents') {
      const allTorrents = await getAllTorrents(signal);
      const q = (sp.get('q') || '').trim();
      const itemType = (sp.get('item_type') || '').trim().toLowerCase();
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const season = Number.parseInt(sp.get('season') || '0', 10) || 0;
      const tmdbID = (sp.get('tmdb_id') || '').trim();
      const imdbID = (sp.get('imdb_id') || '').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
      const size = Math.min(50, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));
      const tokens = normalizeText(q).split(' ').filter(Boolean);

      const matched = allTorrents.filter((t) => {
        if (itemType && t.item_type !== itemType) return false;
        if (provider && t.provider_slug.toLowerCase() !== provider) return false;
        if (language && !matchesLang(t.languages, language)) return false;
        if (season > 0 && !t.seasons.includes(season)) return false;
        if (tmdbID && t.tmdb_id !== tmdbID) return false;
        if (imdbID && t.imdb_id.toLowerCase() !== imdbID) return false;
        if (tokens.length > 0 && !tokens.every((tok) => t._normSearch.includes(tok))) return false;
        return true;
      });

      const total = matched.length;
      const start = (page - 1) * size;
      return {
        items: matched.slice(start, start + size),
        total,
        page,
        size,
      };
    }

    if (p === '/v1/catalog/search') {
      const idx = await getTitlesIndex(signal);
      const q = (sp.get('q') || '').trim();
      const itemType = (sp.get('item_type') || '').trim().toLowerCase();
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
      const size = Math.min(50, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));
      const tokens = normalizeText(q).split(' ').filter(Boolean);
      const isInstant = size <= 8;

      const pool = itemType === 'movie' ? idx.movies : itemType === 'tv' ? idx.series : idx.all;
      const matchedTitles = pool.filter((item) => {
        if (provider && !item.providers.includes(provider)) return false;
        if (language && !matchesLang(item.languages, language)) return false;
        if (tokens.length === 0) return true;
        return tokens.every((tok) => item.norm_search.includes(tok));
      });

      matchedTitles.sort((a, b) => {
        const aTitle = tokens.length > 0 && tokens.every((tok) => a.norm_title.includes(tok)) ? 0 : 1;
        const bTitle = tokens.length > 0 && tokens.every((tok) => b.norm_title.includes(tok)) ? 0 : 1;
        if (aTitle !== bTitle) return aTitle - bTitle;
        return b.torrent_count - a.torrent_count || b.sort_ts - a.sort_ts;
      });

      let torrents = [];
      let totalTorrents = 0;
      if (!isInstant) {
        const allTorrents = await getAllTorrents(signal);
        const matchedT = allTorrents.filter((t) => {
          if (itemType && t.item_type !== itemType) return false;
          if (provider && t.provider_slug.toLowerCase() !== provider) return false;
          if (language && !matchesLang(t.languages, language)) return false;
          if (tokens.length > 0 && !tokens.every((tok) => t._normSearch.includes(tok))) return false;
          return true;
        });
        totalTorrents = matchedT.length;
        const start = (page - 1) * size;
        torrents = matchedT.slice(start, start + size);
      }

      return {
        query: q,
        titles: matchedTitles.slice(0, size),
        torrents,
        total_titles: matchedTitles.length,
        total_title_pages: Math.max(1, Math.ceil(matchedTitles.length / 24)),
        total_torrents: totalTorrents,
        page,
        size,
        tmdb_only: [],
        tmdb_enabled: Boolean(idx.meta.tmdb_enabled),
        static_mode: true,
      };
    }

    const detailMatch = p.match(/^\/v1\/catalog\/title\/(movie|tv)\/([0-9]+)$/);
    if (detailMatch) {
      const [, rawType, rawId] = detailMatch;
      const idx = await getTitlesIndex(signal);
      let found = idx.byKey.get(`${rawType}:${rawId}`);
      if (!found) {
        const other = rawType === 'tv' ? 'movie' : 'tv';
        found = idx.byKey.get(`${other}:${rawId}`);
      }
      if (!found) {
        const err = new Error('HTTP 404');
        err.status = 404;
        throw err;
      }

      const allTorrents = await getAllTorrents(signal);
      const imdbLow = found.imdb_id ? found.imdb_id.toLowerCase() : '';
      const torrents = allTorrents.filter((t) => {
        if (t.item_type === found.item_type && t.tmdb_id === found.tmdb_id) return true;
        if (imdbLow && t.imdb_id && t.imdb_id.toLowerCase() === imdbLow) return true;
        return false;
      });

      const seasonSet = new Set();
      const langSet = new Set();
      const provSet = new Set();
      for (const t of torrents) {
        for (const s of t.seasons) seasonSet.add(s);
        for (const l of t.languages) langSet.add(l);
        if (t.provider_slug) provSet.add(t.provider_slug);
      }

      const genreSet = new Set(found.genres || []);
      const samePool = found.item_type === 'tv' ? idx.series : idx.movies;
      const recommendations =
        genreSet.size > 0
          ? samePool
              .filter(
                (cand) =>
                  cand.tmdb_id !== found.tmdb_id &&
                  cand.poster_url &&
                  cand.genres.some((g) => genreSet.has(g))
              )
              .slice(0, 12)
          : [];

      return {
        title: {
          ...found,
          poster_url: found.full_poster_url || found.poster_url,
          torrent_count: torrents.length,
          status: 'Released',
          vote_count: 0,
          directors: [],
          cast: [],
          watch_providers: null,
          seasons_info: [],
        },
        recommendations,
        available_seasons: Array.from(seasonSet).sort((a, b) => a - b),
        available_languages: Array.from(langSet).sort(),
        available_providers: Array.from(provSet).sort(),
        torrents,
        tmdb_enabled: Boolean(idx.meta.tmdb_enabled),
        static_mode: true,
      };
    }

    const err = new Error(`Unsupported static route: ${p}`);
    err.status = 404;
    throw err;
  }

  return { request };
}
