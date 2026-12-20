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
  eztv: 'EZTV',
  yts: 'YTS',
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

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
];

function base32ToHex(b32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(b32 || '').toUpperCase().replace(/=+$/, '');
  let bits = '';
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) return '';
    bits += idx.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) {
    hex += Number.parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex.length === 40 ? hex.toLowerCase() : '';
}

function extractInfoHash(magnetUri, fallbackHash = '') {
  const m = String(magnetUri || '').match(/btih:([a-zA-Z0-9]{32,40})/i);
  const raw = m ? m[1] : String(fallbackHash || '').replace(/^urn:btih:/i, '').trim();
  if (/^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) return base32ToHex(raw);
  return '';
}

function buildMagnetUri(hash, name) {
  const cleanHash = extractInfoHash('', hash);
  if (!cleanHash) return '';
  let uri = `magnet:?xt=urn:btih:${cleanHash}`;
  if (name) uri += `&dn=${encodeURIComponent(name)}`;
  for (const tr of PUBLIC_TRACKERS) {
    uri += `&tr=${encodeURIComponent(tr)}`;
  }
  return uri;
}

function mapCinemetaItem(meta, fallbackType = 'movie') {
  if (!meta) return null;
  const imdbID = String(meta.imdb_id || meta.id || '').trim();
  if (!/^tt\d+$/i.test(imdbID)) return null;
  const cleanImdb = imdbID.toLowerCase();
  const itemType = meta.type === 'series' || fallbackType === 'tv' ? 'tv' : 'movie';
  const yearMatch = String(meta.releaseInfo || meta.year || '').match(/\d{4}/);
  const videos = Array.isArray(meta.videos) ? meta.videos : [];
  const seasonNums = new Set(videos.map((v) => Number(v?.season || 0)).filter((s) => s > 0));
  const cast = Array.isArray(meta.cast)
    ? meta.cast.slice(0, 12).map((name) => ({ name: String(name), character: '', profile_url: '' }))
    : [];
  const directors = Array.isArray(meta.director) ? meta.director.map(String) : [];
  const poster = String(meta.poster || `https://images.metahub.space/poster/small/${encodeURIComponent(cleanImdb)}/img`).trim();
  const backdrop = String(meta.background || `https://images.metahub.space/background/medium/${encodeURIComponent(cleanImdb)}/img`).trim();

  return {
    item_type: itemType,
    tmdb_id: cleanImdb,
    imdb_id: cleanImdb,
    title: String(meta.name || '').trim(),
    original_title: String(meta.name || '').trim(),
    poster_url: poster,
    full_poster_url: poster,
    poster_thumb: poster,
    backdrop_url: backdrop,
    year: yearMatch ? yearMatch[0] : '',
    release_date: yearMatch ? `${yearMatch[0]}-01-01` : '',
    vote_average: Number.parseFloat(meta.imdbRating || '0') || 0,
    genres: Array.isArray(meta.genres) ? meta.genres.map(String) : [],
    overview: String(meta.description || '').trim(),
    runtime: Number.parseInt(meta.runtime || '0', 10) || 0,
    tagline: '',
    number_of_seasons: seasonNums.size,
    number_of_episodes: videos.length,
    directors,
    cast,
    seasons_info: Array.from(seasonNums)
      .sort((a, b) => a - b)
      .map((num) => ({
        season_number: num,
        name: `Temporada ${num}`,
        episode_count: videos.filter((v) => Number(v?.season) === num).length,
        poster_url: '',
        year: '',
      })),
    torrent_count: 0,
    latest_inserted_at: '',
    latest_release_name: '',
    providers: [],
    languages: [],
    seasons: [],
  };
}

function extractQualityTagsFromName(name) {
  const tags = [];
  const upper = String(name || '').toUpperCase();
  if (upper.includes('2160P') || /\b4K\b/.test(upper)) tags.push('4K');
  else if (upper.includes('1080P')) tags.push('1080p');
  else if (upper.includes('720P')) tags.push('720p');
  if (upper.includes('WEB-DL') || upper.includes('WEBDL')) tags.push('WEB-DL');
  else if (upper.includes('WEBRIP')) tags.push('WEBRip');
  else if (upper.includes('BLURAY') || upper.includes('BLU-RAY')) tags.push('BluRay');
  if (upper.includes('X265') || upper.includes('H265') || upper.includes('HEVC')) tags.push('x265');
  return tags;
}

export function createStaticCatalog({ basePath = '', fetcher = fetch, enableExternalFallback } = {}) {
  const base = normalizeBasePath(basePath);
  const externalEnabled = enableExternalFallback ?? (fetcher === fetch);
  let homePromise = null;
  let titlesPromise = null;
  let torrentsPromise = null;
  const cinemetaSearchCache = new Map();
  const cinemetaMetaCache = new Map();
  const externalTorrentsCache = new Map();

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

  async function fetchExternalJson(url, signal) {
    try {
      const resp = await fetcher(url, { headers: { Accept: 'application/json' }, signal });
      if (!resp || !resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  async function searchCinemeta(query, itemType, signal) {
    const clean = String(query || '').trim();
    if (!externalEnabled || clean.length < 2) return [];
    const cacheKey = `${itemType || 'all'}:${clean.toLowerCase()}`;
    if (cinemetaSearchCache.has(cacheKey)) return cinemetaSearchCache.get(cacheKey);

    const types = itemType === 'movie' ? ['movie'] : itemType === 'tv' ? ['series'] : ['movie', 'series'];
    const batches = await Promise.all(
      types.map(async (cType) => {
        const data = await fetchExternalJson(
          `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(clean)}.json`,
          signal
        );
        if (!Array.isArray(data?.metas)) return [];
        return data.metas
          .slice(0, 12)
          .map((m) => mapCinemetaItem(m, cType === 'series' ? 'tv' : 'movie'))
          .filter(Boolean);
      })
    );

    const merged = [];
    const seen = new Set();
    for (const list of batches) {
      for (const item of list) {
        if (seen.has(item.imdb_id)) continue;
        seen.add(item.imdb_id);
        merged.push(item);
      }
    }
    cinemetaSearchCache.set(cacheKey, merged);
    return merged;
  }

  async function fetchCinemetaMeta(mediaType, imdbID, signal) {
    const cleanImdb = String(imdbID || '').trim().toLowerCase();
    if (!externalEnabled || !/^tt\d+$/.test(cleanImdb)) return null;
    const cType = mediaType === 'tv' ? 'series' : 'movie';
    const cacheKey = `${cType}:${cleanImdb}`;
    if (cinemetaMetaCache.has(cacheKey)) return cinemetaMetaCache.get(cacheKey);

    const data = await fetchExternalJson(
      `https://v3-cinemeta.strem.io/meta/${cType}/${encodeURIComponent(cleanImdb)}.json`,
      signal
    );
    const mapped = mapCinemetaItem(data?.meta, mediaType);
    if (mapped) cinemetaMetaCache.set(cacheKey, mapped);
    return mapped;
  }

  async function fetchExternalTorrentsByImdb(mediaType, imdbID, titleObj, signal) {
    const cleanImdb = String(imdbID || '').trim().toLowerCase();
    if (!externalEnabled || !/^tt\d+$/.test(cleanImdb)) return [];
    const cacheKey = `${mediaType}:${cleanImdb}`;
    if (externalTorrentsCache.has(cacheKey)) return externalTorrentsCache.get(cacheKey);

    const items = [];
    if (mediaType === 'tv') {
      const digits = cleanImdb.slice(2);
      const data = await fetchExternalJson(
        `https://eztvx.to/api/get-torrents?imdb_id=${encodeURIComponent(digits)}&limit=50`,
        signal
      );
      const rows = Array.isArray(data?.torrents) ? data.torrents : [];
      for (const row of rows) {
        const name = String(row?.title || row?.filename || '').trim();
        const magnet = String(row?.magnet_url || '').trim() || buildMagnetUri(row?.hash, name);
        if (!name || !magnet) continue;
        const hash = extractInfoHash(magnet, row?.hash);
        const s = Number.parseInt(row?.season, 10);
        const seasons = Number.isFinite(s) && s > 0 ? [s] : [];
        items.push({
          id: `eztv:${hash || row?.id || name}`,
          item_type: 'tv',
          tmdb_id: titleObj?.tmdb_id || cleanImdb,
          imdb_id: cleanImdb,
          title: titleObj?.title || name,
          poster_url: titleObj?.poster_thumb || titleObj?.poster_url || '',
          year: titleObj?.year || '',
          provider_slug: 'eztv',
          provider_label: 'EZTV',
          provider_url: String(row?.torrent_url || '').trim(),
          release_name: name,
          magnet_uri: magnet,
          languages: ['en'],
          seasons,
          inserted_at: row?.date_released_unix ? new Date(Number(row.date_released_unix) * 1000).toISOString() : '',
          size_bytes: Number(row?.size_bytes || 0),
          quality_tags: extractQualityTagsFromName(name),
          num_seeds: Number(row?.seeds || 0),
          num_peers: Number(row?.peers || 0),
        });
      }
    } else if (mediaType === 'movie') {
      const data = await fetchExternalJson(
        `https://yts.pw/api/v2/list_movies.json?query_term=${encodeURIComponent(cleanImdb)}`,
        signal
      );
      const movies = Array.isArray(data?.data?.movies) ? data.data.movies : [];
      for (const m of movies) {
        for (const t of Array.isArray(m?.torrents) ? m.torrents : []) {
          const hash = extractInfoHash('', t?.hash);
          if (!hash) continue;
          const rel = [m?.title || titleObj?.title, m?.year || '', t?.quality || '', t?.type || '', 'YTS']
            .filter(Boolean)
            .join(' ');
          items.push({
            id: `yts:${hash}`,
            item_type: 'movie',
            tmdb_id: titleObj?.tmdb_id || cleanImdb,
            imdb_id: cleanImdb,
            title: titleObj?.title || m?.title || '',
            poster_url: titleObj?.poster_thumb || titleObj?.poster_url || '',
            year: titleObj?.year || String(m?.year || ''),
            provider_slug: 'yts',
            provider_label: 'YTS',
            provider_url: String(t?.url || m?.url || '').trim(),
            release_name: rel,
            magnet_uri: buildMagnetUri(hash, rel),
            languages: ['en'],
            seasons: [],
            inserted_at: String(t?.date_uploaded || ''),
            size_bytes: Number(t?.size_bytes || 0),
            quality_tags: [t?.quality, t?.type].filter(Boolean),
            num_seeds: Number(t?.seeds || 0),
            num_peers: Number(t?.peers || 0),
          });
        }
      }
    }

    externalTorrentsCache.set(cacheKey, items);
    return items;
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
      const q = (sp.get('q') || '').trim();
      const itemType = (sp.get('item_type') || '').trim().toLowerCase();
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const sourceFilter = (sp.get('source') || 'all').trim().toLowerCase();
      const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
      const size = Math.min(50, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));
      const tokens = normalizeText(q).split(' ').filter(Boolean);
      const isInstant = size <= 8;
      const shouldQueryCinemeta =
        externalEnabled &&
        sourceFilter !== 'torrents' &&
        !provider &&
        !language &&
        q.length >= 2 &&
        (isInstant || page === 1);

      const [idx, cinemetaHits] = await Promise.all([
        getTitlesIndex(signal),
        shouldQueryCinemeta ? searchCinemeta(q, itemType, signal) : Promise.resolve([]),
      ]);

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

      if (cinemetaHits.length > 0) {
        const seenImdb = new Set(
          matchedTitles.map((t) => String(t.imdb_id || '').toLowerCase()).filter(Boolean)
        );
        for (const hit of cinemetaHits) {
          if (itemType && hit.item_type !== itemType) continue;
          const im = String(hit.imdb_id || '').toLowerCase();
          if (im && seenImdb.has(im)) continue;
          if (im) seenImdb.add(im);
          matchedTitles.push(hit);
        }
      }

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

      const titleSlice = isInstant
        ? matchedTitles.slice(0, size)
        : matchedTitles.slice((page - 1) * 24, page * 24);

      return {
        query: q,
        titles: titleSlice,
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

    const detailMatch = p.match(/^\/v1\/catalog\/title\/(movie|tv)\/([0-9]+|tt[0-9]+)$/i);
    if (detailMatch) {
      const [, rawTypeRaw, rawId] = detailMatch;
      const rawType = rawTypeRaw.toLowerCase();
      const idx = await getTitlesIndex(signal);
      let found = idx.byKey.get(`${rawType}:${rawId}`);
      if (!found && /^tt\d+$/i.test(rawId)) {
        const cleanImdb = rawId.toLowerCase();
        const other = rawType === 'tv' ? 'movie' : 'tv';
        found = idx.byImdb.get(`${rawType}:${cleanImdb}`) || idx.byImdb.get(`${other}:${cleanImdb}`);
        if (!found && externalEnabled) {
          found = await fetchCinemetaMeta(rawType, cleanImdb, signal);
        }
      }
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
      const localTorrents = allTorrents.filter((t) => {
        if (t.item_type === found.item_type && t.tmdb_id === found.tmdb_id) return true;
        if (imdbLow && t.imdb_id && t.imdb_id.toLowerCase() === imdbLow) return true;
        return false;
      });

      const torrents = [...localTorrents];
      if (externalEnabled && imdbLow) {
        const extTorrents = await fetchExternalTorrentsByImdb(found.item_type, imdbLow, found, signal);
        if (extTorrents.length > 0) {
          const seenHashes = new Set(
            torrents.map((t) => extractInfoHash(t.magnet_uri)).filter(Boolean)
          );
          for (const ext of extTorrents) {
            const hash = extractInfoHash(ext.magnet_uri);
            if (hash && seenHashes.has(hash)) continue;
            if (hash) seenHashes.add(hash);
            torrents.push(ext);
          }
        }
      }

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
          directors: Array.isArray(found.directors) ? found.directors : [],
          cast: Array.isArray(found.cast) ? found.cast : [],
          watch_providers: null,
          seasons_info: Array.isArray(found.seasons_info) ? found.seasons_info : [],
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
