// BeTor Catálogo — Lightweight SPA Client (TMDB Complete Catalog + BeTor Torrents)

const modeMetaEls = document.querySelectorAll('meta[name="betor-mode"]');
const declaredMode = modeMetaEls.length > 0 ? modeMetaEls[modeMetaEls.length - 1].getAttribute('content') : '';
const isStaticMode = declaredMode === 'static' || window.location.hostname.endsWith('.github.io');

const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
const TMDB_BACKDROP_BASE = 'https://image.tmdb.org/t/p/w1280';

const CACHE_TTL_MS = 2 * 60 * 1000;
const apiCache = new Map();
const genreCache = new Map();
let providersCache = null;

const staticStore = {
  homePromise: null,
  titlesPromise: null,
  torrentsPromise: null,
};

const rootEl = document.getElementById('app-root');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const searchPopover = document.getElementById('search-popover');
const toastContainer = document.getElementById('toast-container');

let routeAbort = null;
let instantTimer = null;
let instantAbort = null;

function routeHref(route) {
  if (!route || typeof route !== 'string') return isStaticMode ? '#/' : '/';
  const normalized = route.startsWith('/') ? route : `/${route}`;
  return isStaticMode ? `#${normalized}` : normalized;
}

if (isStaticMode) {
  document.querySelectorAll('a[data-link]').forEach((a) => {
    const href = a.getAttribute('href');
    if (href && href.startsWith('/')) {
      a.setAttribute('href', routeHref(href));
    }
  });
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNumber(n) {
  return new Intl.NumberFormat('pt-BR').format(Number(n || 0));
}

function fmtBytes(bytes) {
  const b = Number(bytes || 0);
  if (!b || b <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = b;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function fmtRuntime(mins) {
  const m = Number(mins || 0);
  if (!m) return '';
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}min` : `${rem}min`;
}

function fmtRelativeDate(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 60) return `há ${diffMin || 1} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `há ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 30) return `há ${diffD}d`;
  return new Date(ts).toLocaleDateString('pt-BR');
}

function mediaLabel(type) {
  return type === 'tv' ? 'Série' : 'Filme';
}

function toThumb(url, size = 'w185') {
  if (!url) return '';
  return url.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/.*)$/, `$1${size}$2`);
}

const PUBLIC_TRACKERS_CLIENT = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
];

const liveStatsCache = new Map();
const liveFallbackCache = new Map();

function base32ToHexClient(b32) {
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

function extractHashFromMagnet(magnetUri) {
  const m = String(magnetUri || '').match(/btih:([a-zA-Z0-9]{32,40})/i);
  if (!m) return '';
  const raw = m[1];
  if (raw.length === 40 && /^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (raw.length === 32) return base32ToHexClient(raw);
  return '';
}

function buildClientMagnet(hash, title) {
  const cleanHash = String(hash || '').toLowerCase().trim();
  if (!cleanHash) return '';
  let uri = `magnet:?xt=urn:btih:${cleanHash}`;
  if (title) uri += `&dn=${encodeURIComponent(title)}`;
  for (const tr of PUBLIC_TRACKERS_CLIENT) {
    uri += `&tr=${encodeURIComponent(tr)}`;
  }
  return uri;
}

function isBrazilianLangItem(item) {
  const langs = Array.isArray(item?.languages) ? item.languages : [];
  for (const l of langs) {
    const lower = String(l || '').toLowerCase();
    if (lower.includes('pt-br') || lower === 'pt' || lower.includes('portug') || lower.includes('dual')) {
      return true;
    }
  }
  const name = String(item?.release_name || '').toLowerCase();
  return /\b(dual[\s._-]*audio|dublado|pt[\s._-]?br|legendado)\b/.test(name);
}

function isEnglishLangItem(item) {
  const langs = Array.isArray(item?.languages) ? item.languages : [];
  return langs.some((l) => String(l || '').toLowerCase().startsWith('en'));
}

function formatLanguageBadge(item) {
  const isBr = isBrazilianLangItem(item);
  const langs = Array.isArray(item?.languages) ? item.languages.map((l) => String(l).toLowerCase()) : [];
  const hasDual = langs.includes('en') && isBr || /dual/i.test(item?.release_name || '');
  if (hasDual) return { label: 'Dual Áudio / PT-BR', isBr: true };
  if (isBr) return { label: 'Português', isBr: true };
  if (langs.some((l) => l.startsWith('ja'))) return { label: 'Japonês', isBr: false };
  if (langs.some((l) => l.startsWith('es'))) return { label: 'Espanhol', isBr: false };
  if (langs.some((l) => l.startsWith('en'))) return { label: 'Inglês', isBr: false };
  return null;
}

function sortTitleTorrents(list, sortMode = 'best') {
  const copy = [...list];
  copy.sort((a, b) => {
    if (sortMode === 'seeds') {
      const ds = Number(b.num_seeds || 0) - Number(a.num_seeds || 0);
      if (ds !== 0) return ds;
      const dBr = (isBrazilianLangItem(b) ? 1 : 0) - (isBrazilianLangItem(a) ? 1 : 0);
      if (dBr !== 0) return dBr;
      return (Date.parse(b.inserted_at || '') || 0) - (Date.parse(a.inserted_at || '') || 0);
    }
    if (sortMode === 'recent') {
      const dt = (Date.parse(b.inserted_at || '') || 0) - (Date.parse(a.inserted_at || '') || 0);
      if (dt !== 0) return dt;
      return Number(b.num_seeds || 0) - Number(a.num_seeds || 0);
    }
    const dBr = (isBrazilianLangItem(b) ? 1 : 0) - (isBrazilianLangItem(a) ? 1 : 0);
    if (dBr !== 0) return dBr;
    const ds = Number(b.num_seeds || 0) - Number(a.num_seeds || 0);
    if (ds !== 0) return ds;
    return (Date.parse(b.inserted_at || '') || 0) - (Date.parse(a.inserted_at || '') || 0);
  });
  return copy;
}

async function fetchLiveStatsForHash(hash, signal) {
  if (!hash) return null;
  if (liveStatsCache.has(hash)) return liveStatsCache.get(hash);
  try {
    const res = await fetch(`https://torrent-stats.dgls.me/torrents/${encodeURIComponent(hash)}`, {
      signal: signal || AbortSignal.timeout(4500),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      liveStatsCache.set(hash, null);
      return null;
    }
    const payload = await res.json();
    const rows = Array.isArray(payload?.tracker_stats) ? payload.tracker_stats : [];
    let bestSeeds = Number(payload?.seeds || 0);
    let bestPeers = Number(payload?.peers || 0);
    for (const st of rows) {
      const s = Number(st?.seeds || 0);
      const p = Number(st?.peers || 0);
      if (s > bestSeeds) bestSeeds = s;
      if (p > bestPeers) bestPeers = p;
    }
    const result = { seeds: bestSeeds, peers: bestPeers };
    liveStatsCache.set(hash, result);
    return result;
  } catch {
    return null;
  }
}

async function enrichTorrentsWithLiveStats(torrents, signal, onUpdated) {
  const candidates = [];
  for (const item of torrents) {
    if (Number(item?.num_seeds || 0) > 0) continue;
    const hash = extractHashFromMagnet(item?.magnet_uri);
    if (!hash) continue;
    candidates.push({ item, hash });
    if (candidates.length >= 15) break;
  }
  if (candidates.length === 0) return;

  let cursor = 0;
  let updatedAny = false;
  const worker = async () => {
    while (cursor < candidates.length) {
      if (signal?.aborted) return;
      const current = candidates[cursor++];
      const stats = await fetchLiveStatsForHash(current.hash, signal);
      if (stats && (stats.seeds > 0 || stats.peers > 0)) {
        current.item.num_seeds = stats.seeds;
        current.item.num_peers = stats.peers;
        updatedAny = true;
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (updatedAny && !signal?.aborted && typeof onUpdated === 'function') {
    onUpdated();
  }
}

async function fetchClientFallbacks(titleObj, signal) {
  const imdb = String(titleObj?.imdb_id || '').trim().toLowerCase();
  if (!imdb) return [];
  const cacheKey = `${titleObj.item_type}:${imdb}`;
  if (liveFallbackCache.has(cacheKey)) return liveFallbackCache.get(cacheKey);

  const items = [];
  if (titleObj.item_type === 'tv') {
    const digits = imdb.replace(/^tt/i, '').replace(/\D/g, '');
    if (digits) {
      try {
        const res = await fetch(`https://eztvx.to/api/get-torrents?imdb_id=${encodeURIComponent(digits)}&limit=50`, {
          signal: signal || AbortSignal.timeout(6000),
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = await res.json();
          const rows = Array.isArray(data?.torrents) ? data.torrents : [];
          for (const row of rows) {
            const name = String(row.title || row.filename || '').trim();
            const magnet = String(row.magnet_url || '').trim() || buildClientMagnet(row.hash, name);
            if (!name || !magnet) continue;
            const s = Number.parseInt(row.season, 10);
            const seasons = Number.isFinite(s) && s > 0 ? [s] : [];
            items.push({
              id: `eztv:${row.hash || row.id || name}`,
              item_type: 'tv',
              tmdb_id: titleObj.tmdb_id || '',
              imdb_id: imdb,
              title: titleObj.title || name,
              year: titleObj.year || '',
              release_name: name,
              provider_slug: 'eztv',
              provider_label: 'EZTV',
              provider_url: row.torrent_url || '',
              magnet_uri: magnet,
              languages: ['en'],
              seasons,
              size_bytes: Number(row.size_bytes || 0),
              quality_tags: /\b(2160p|1080p|720p|4k)\b/i.test(name) ? [name.match(/\b(2160p|1080p|720p|4k)\b/i)[1]] : [],
              num_seeds: Number(row.seeds || 0),
              num_peers: Number(row.peers || 0),
              source: 'eztv',
              inserted_at: row.date_released_unix ? new Date(Number(row.date_released_unix) * 1000).toISOString() : '',
            });
          }
        }
      } catch {
        // Ignore CORS/network timeout quietly
      }
    }
  } else if (titleObj.item_type === 'movie') {
    try {
      const res = await fetch(`https://yts.pw/api/v2/list_movies.json?query_term=${encodeURIComponent(imdb)}`, {
        signal: signal || AbortSignal.timeout(6000),
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        const movies = Array.isArray(data?.data?.movies) ? data.data.movies : [];
        for (const m of movies) {
          for (const t of Array.isArray(m.torrents) ? m.torrents : []) {
            if (!t?.hash) continue;
            const rel = `${m.title || titleObj.title} ${m.year || ''} ${t.quality || ''} ${t.type || ''} YTS`.trim();
            items.push({
              id: `yts:${String(t.hash).toLowerCase()}`,
              item_type: 'movie',
              tmdb_id: titleObj.tmdb_id || '',
              imdb_id: imdb,
              title: titleObj.title || m.title || '',
              year: titleObj.year || String(m.year || ''),
              release_name: rel,
              provider_slug: 'yts',
              provider_label: 'YTS',
              provider_url: t.url || m.url || '',
              magnet_uri: buildClientMagnet(t.hash, rel),
              languages: ['en'],
              seasons: [],
              size_bytes: Number(t.size_bytes || 0),
              quality_tags: [t.quality, t.type].filter(Boolean),
              num_seeds: Number(t.seeds || 0),
              num_peers: Number(t.peers || 0),
              source: 'yts',
              inserted_at: t.date_uploaded || '',
            });
          }
        }
      }
    } catch {
      // Ignore CORS/network timeout quietly
    }
  }

  liveFallbackCache.set(cacheKey, items);
  return items;
}

const cinemetaSearchCache = new Map();
const cinemetaMetaCache = new Map();

function mapCinemetaSummary(meta, fallbackType = 'movie') {
  if (!meta) return null;
  const imdbID = String(meta.imdb_id || meta.id || '').trim();
  if (!imdbID) return null;
  const mediaType = meta.type === 'series' || fallbackType === 'tv' ? 'tv' : 'movie';
  const yearMatch = String(meta.releaseInfo || meta.year || '').match(/\d{4}/);
  const cast = Array.isArray(meta.cast)
    ? meta.cast.slice(0, 12).map((name) => ({ name: String(name), character: '', profile_url: '' }))
    : [];
  const directors = Array.isArray(meta.director) ? meta.director : [];
  const videos = Array.isArray(meta.videos) ? meta.videos : [];
  const seasonNums = new Set(videos.map((v) => Number(v.season || 0)).filter((s) => s > 0));
  const voteAvg = Number.parseFloat(meta.imdbRating || '0') || 0;

  return {
    tmdb_id: imdbID,
    imdb_id: imdbID,
    item_type: mediaType,
    title: String(meta.name || '').trim(),
    original_title: String(meta.name || '').trim(),
    poster_url: meta.poster || `https://images.metahub.space/poster/small/${encodeURIComponent(imdbID)}/img`,
    backdrop_url: meta.background || `https://images.metahub.space/background/medium/${encodeURIComponent(imdbID)}/img`,
    year: yearMatch ? yearMatch[0] : '',
    release_date: yearMatch ? `${yearMatch[0]}-01-01` : '',
    vote_average: voteAvg,
    genres: Array.isArray(meta.genres) ? meta.genres : [],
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
        episode_count: videos.filter((v) => Number(v.season) === num).length,
        poster_url: '',
        year: '',
      })),
    torrent_count: 0,
    providers: [],
    languages: [],
    seasons: [],
  };
}

async function searchCinemeta(query, itemType, signal) {
  const clean = String(query || '').trim();
  if (clean.length < 2) return [];
  const cacheKey = `${itemType || 'all'}:${clean.toLowerCase()}`;
  if (cinemetaSearchCache.has(cacheKey)) return cinemetaSearchCache.get(cacheKey);

  const types = itemType === 'movie' ? ['movie'] : itemType === 'tv' ? ['series'] : ['movie', 'series'];
  const batches = await Promise.all(
    types.map(async (cType) => {
      try {
        const res = await fetch(
          `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(clean)}.json`,
          { signal: signal || AbortSignal.timeout(4500), headers: { Accept: 'application/json' } }
        );
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data?.metas)
          ? data.metas.slice(0, 12).map((m) => mapCinemetaSummary(m, cType === 'series' ? 'tv' : 'movie')).filter(Boolean)
          : [];
      } catch {
        return [];
      }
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
  if (!/^tt\d+$/.test(cleanImdb)) return null;
  const cType = mediaType === 'tv' ? 'series' : 'movie';
  const cacheKey = `${cType}:${cleanImdb}`;
  if (cinemetaMetaCache.has(cacheKey)) return cinemetaMetaCache.get(cacheKey);

  try {
    const res = await fetch(`https://v3-cinemeta.strem.io/meta/${cType}/${encodeURIComponent(cleanImdb)}.json`, {
      signal: signal || AbortSignal.timeout(5500),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const mapped = mapCinemetaSummary(data?.meta, mediaType);
    if (mapped) cinemetaMetaCache.set(cacheKey, mapped);
    return mapped;
  } catch {
    return null;
  }
}

function normalizeSearchText(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function expandImageUrl(prefix, val) {
  if (!val) return '';
  if (val.startsWith('http://') || val.startsWith('https://')) return val;
  return prefix + (val.startsWith('/') ? val : `/${val}`);
}

function matchesLanguageList(langs, target) {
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

function classifyQueryId(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return {};
  if (/^tt\d+$/i.test(trimmed)) return { imdbID: trimmed.toLowerCase() };
  if (/^\d+$/.test(trimmed)) return { tmdbID: trimmed };
  return {};
}

async function fetchStaticData(relPath, signal) {
  const resp = await fetch(relPath, { headers: { Accept: 'application/json' }, signal });
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

async function getStaticHome(signal) {
  if (!staticStore.homePromise) {
    staticStore.homePromise = fetchStaticData('./data/home.json', signal).catch((err) => {
      staticStore.homePromise = null;
      throw err;
    });
  }
  return staticStore.homePromise;
}

async function getStaticTitlesIndex(signal) {
  if (!staticStore.titlesPromise) {
    staticStore.titlesPromise = fetchStaticData('./data/titles.json', signal)
      .then((raw) => {
        const providerMap = new Map();
        (raw.providers || []).forEach((p) => providerMap.set(p.slug, p.label));

        const byKey = new Map();
        const titles = (raw.titles || []).map((row) => {
          const itemType = row[0] === 'tv' || row[0] === 1 ? 'tv' : 'movie';
          const obj = {
            item_type: itemType,
            tmdb_id: row[1] || '',
            imdb_id: row[2] || '',
            title: row[3] || '',
            original_title: row[4] || '',
            poster_url: expandImageUrl(TMDB_POSTER_BASE, row[5] || ''),
            backdrop_url: expandImageUrl(TMDB_BACKDROP_BASE, row[6] || ''),
            year: row[7] || '',
            vote_average: Number(row[8] || 0),
            genres: Array.isArray(row[9]) ? row[9] : [],
            overview: row[10] || '',
            runtime: Number(row[11] || 0),
            tagline: row[12] || '',
            number_of_seasons: Number(row[13] || 0),
            number_of_episodes: Number(row[14] || 0),
            torrent_count: Number(row[15] || 0),
            latest_inserted_at: row[16] || '',
            latest_release_name: row[17] || '',
            providers: Array.isArray(row[18]) ? row[18] : [],
            languages: Array.isArray(row[19]) ? row[19] : [],
            seasons: Array.isArray(row[20]) ? row[20] : [],
            _sortTs: Date.parse(row[16] || '') || 0,
            _norm: normalizeSearchText(`${row[3] || ''} ${row[4] || ''} ${row[1] || ''} ${row[2] || ''} ${row[17] || ''}`),
          };
          if (obj.tmdb_id) {
            byKey.set(`${itemType}:${obj.tmdb_id}`, obj);
          }
          return obj;
        });

        return {
          meta: raw,
          providers: raw.providers || [],
          providerMap,
          titles,
          movies: titles.filter((t) => t.item_type === 'movie'),
          series: titles.filter((t) => t.item_type === 'tv'),
          byKey,
        };
      })
      .catch((err) => {
        staticStore.titlesPromise = null;
        throw err;
      });
  }
  return staticStore.titlesPromise;
}

async function getStaticTorrentsIndex(signal) {
  if (!staticStore.torrentsPromise) {
    staticStore.torrentsPromise = (async () => {
      const titlesIdx = await getStaticTitlesIndex(signal);
      const chunkCount = Number(titlesIdx.meta.chunk_count || 1);
      const chunks = await Promise.all(
        Array.from({ length: chunkCount }, (_, i) => fetchStaticData(`./data/torrents-${i}.json`, signal))
      );
      const all = [];
      for (const rows of chunks) {
        for (const r of rows) {
          const itemType = r[1] === 1 || r[1] === 'tv' ? 'tv' : 'movie';
          const tmdbID = r[2] || '';
          const key = tmdbID ? `${itemType}:${tmdbID}` : '';
          const titleEntry = key ? titlesIdx.byKey.get(key) : null;
          const slug = r[4] || '';
          const providerLabel = titlesIdx.providerMap.get(slug) || slug;
          const titleText = titleEntry?.title || r[5] || '';
          const originalTitle = titleEntry?.original_title || '';
          all.push({
            id: r[0] || '',
            item_type: itemType,
            tmdb_id: tmdbID,
            imdb_id: r[3] || '',
            title: titleText,
            poster_url: titleEntry?.poster_url || '',
            year: titleEntry?.year || '',
            release_name: r[5] || '',
            provider_slug: slug,
            provider_label: providerLabel,
            provider_url: r[12] || '',
            magnet_uri: r[6] || '',
            languages: Array.isArray(r[7]) ? r[7] : [],
            seasons: Array.isArray(r[8]) ? r[8] : [],
            inserted_at: r[9] || '',
            size_bytes: Number(r[10] || 0),
            quality_tags: Array.isArray(r[11]) ? r[11] : [],
            num_seeds: Number(r[13] || 0),
            num_peers: Number(r[14] || 0),
            source: r[15] || '',
            _key: key,
            _norm: normalizeSearchText(`${r[5] || ''} ${titleText} ${originalTitle} ${slug} ${providerLabel} ${r[3] || ''} ${tmdbID}`),
          });
        }
      }
      return { titlesIdx, torrents: all };
    })().catch((err) => {
      staticStore.torrentsPromise = null;
      throw err;
    });
  }
  return staticStore.torrentsPromise;
}

async function staticCatalogFetch(url, signal) {
  const parsed = new URL(url, 'http://localhost');
  const pathname = parsed.pathname;
  const sp = parsed.searchParams;

  if (pathname === '/v1/catalog/home') {
    return getStaticHome(signal);
  }

  if (pathname === '/v1/catalog/providers') {
    const home = await getStaticHome(signal);
    return { items: home.providers || [] };
  }

  if (pathname === '/v1/catalog/genres') {
    const idx = await getStaticTitlesIndex(signal);
    const itemType = sp.get('item_type') || '';
    const source = itemType === 'tv' ? idx.series : itemType === 'movie' ? idx.movies : idx.titles;
    const genreSet = new Set();
    for (const t of source) {
      for (const g of t.genres) {
        if (g) genreSet.add(g);
      }
    }
    return {
      genres: Array.from(genreSet)
        .sort((a, b) => a.localeCompare(b, 'pt-BR'))
        .map((name) => ({ id: name, name })),
    };
  }

  if (pathname === '/v1/catalog/titles') {
    const idx = await getStaticTitlesIndex(signal);
    const itemType = sp.get('item_type') || '';
    const sourceParam = sp.get('source') === 'all' ? 'all' : 'torrents';
    const genre = (sp.get('genre') || '').trim();
    const sort = sp.get('sort') || (sourceParam === 'all' ? 'popular' : 'recent');
    const provider = (sp.get('provider') || '').trim().toLowerCase();
    const language = (sp.get('language') || '').trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
    const size = Math.min(48, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));

    const source = itemType === 'tv' ? idx.series : itemType === 'movie' ? idx.movies : idx.titles;
    const filtered = source.filter((t) => {
      if (sourceParam === 'torrents') {
        if (provider && !t.providers.includes(provider)) return false;
        if (language && !matchesLanguageList(t.languages, language)) return false;
      } else if (genre) {
        if (!t.genres.includes(genre)) return false;
      }
      return true;
    });

    const sorted = [...filtered];
    if (sort === 'popular') {
      sorted.sort((a, b) => b.torrent_count - a.torrent_count || b.vote_average - a.vote_average || b._sortTs - a._sortTs);
    } else if (sort === 'rating') {
      sorted.sort((a, b) => b.vote_average - a.vote_average || b.torrent_count - a.torrent_count);
    } else {
      sorted.sort((a, b) => b._sortTs - a._sortTs);
    }

    const total = sorted.length;
    const totalPages = Math.max(1, Math.ceil(total / size));
    const start = (page - 1) * size;
    return {
      items: sorted.slice(start, start + size),
      total,
      page,
      size,
      total_pages: totalPages,
      source: sourceParam,
      tmdb_enabled: Boolean(idx.meta.tmdb_enabled),
    };
  }

  if (pathname === '/v1/catalog/torrents') {
    const { torrents } = await getStaticTorrentsIndex(signal);
    const q = (sp.get('q') || '').trim();
    const itemType = sp.get('item_type') || '';
    const provider = (sp.get('provider') || '').trim().toLowerCase();
    const language = (sp.get('language') || '').trim().toLowerCase();
    const season = Number.parseInt(sp.get('season') || '0', 10) || 0;
    const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
    const size = Math.min(50, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));

    const tokens = normalizeSearchText(q).split(' ').filter(Boolean);
    const exactId = classifyQueryId(q);

    const filtered = torrents.filter((t) => {
      if (itemType && t.item_type !== itemType) return false;
      if (provider && t.provider_slug.toLowerCase() !== provider) return false;
      if (language && !matchesLanguageList(t.languages, language)) return false;
      if (season > 0 && !t.seasons.includes(season)) return false;
      if (tokens.length > 0) {
        const idMatch =
          (exactId.imdbID && t.imdb_id.toLowerCase() === exactId.imdbID) ||
          (exactId.tmdbID && t.tmdb_id === exactId.tmdbID);
        if (!idMatch && !tokens.every((tok) => t._norm.includes(tok))) return false;
      }
      return true;
    });

    const start = (page - 1) * size;
    return {
      items: filtered.slice(start, start + size),
      total: filtered.length,
      page,
      size,
    };
  }

  if (pathname === '/v1/catalog/search') {
    const q = (sp.get('q') || '').trim();
    const itemType = sp.get('item_type') || '';
    const provider = (sp.get('provider') || '').trim().toLowerCase();
    const language = (sp.get('language') || '').trim().toLowerCase();
    const page = Math.max(1, Number.parseInt(sp.get('page') || '1', 10) || 1);
    const size = Math.min(50, Math.max(1, Number.parseInt(sp.get('size') || '24', 10) || 24));

    const tokens = normalizeSearchText(q).split(' ').filter(Boolean);
    const exactId = classifyQueryId(q);

    if (size <= 6 && tokens.length > 0) {
      const [idx, cinemetaHits] = await Promise.all([
        getStaticTitlesIndex(signal),
        !provider && !language && q.length >= 2 ? searchCinemeta(q, itemType, signal) : Promise.resolve([]),
      ]);
      const source = itemType === 'tv' ? idx.series : itemType === 'movie' ? idx.movies : idx.titles;
      const matchedTitles = source.filter((t) => {
        if (provider && !t.providers.includes(provider)) return false;
        if (language && !matchesLanguageList(t.languages, language)) return false;
        const idMatch =
          (exactId.imdbID && t.imdb_id.toLowerCase() === exactId.imdbID) ||
          (exactId.tmdbID && t.tmdb_id === exactId.tmdbID);
        return idMatch || tokens.every((tok) => t._norm.includes(tok));
      });
      const seenImdb = new Set(matchedTitles.map((t) => (t.imdb_id || '').toLowerCase()).filter(Boolean));
      const mergedTitles = [...matchedTitles];
      for (const hit of cinemetaHits) {
        if (itemType && hit.item_type !== itemType) continue;
        const im = (hit.imdb_id || '').toLowerCase();
        if (im && seenImdb.has(im)) continue;
        if (im) seenImdb.add(im);
        mergedTitles.push(hit);
      }
      const totalTorrents = mergedTitles.reduce((sum, t) => sum + (t.torrent_count || 0), 0);
      return {
        query: q,
        titles: mergedTitles.slice(0, size),
        torrents: [],
        total_titles: mergedTitles.length,
        total_torrents: totalTorrents,
        total_title_pages: Math.max(1, Math.ceil(mergedTitles.length / size)),
        page: 1,
        size,
        tmdb_enabled: Boolean(idx.meta.tmdb_enabled),
      };
    }

    const [{ titlesIdx, torrents }, cinemetaHits] = await Promise.all([
      getStaticTorrentsIndex(signal),
      !provider && !language && q.length >= 2 && page === 1 ? searchCinemeta(q, itemType, signal) : Promise.resolve([]),
    ]);
    const matchedTorrentKeys = new Set();
    const matchedTorrents = torrents.filter((t) => {
      if (itemType && t.item_type !== itemType) return false;
      if (provider && t.provider_slug.toLowerCase() !== provider) return false;
      if (language && !matchesLanguageList(t.languages, language)) return false;
      if (tokens.length > 0) {
        const idMatch =
          (exactId.imdbID && t.imdb_id.toLowerCase() === exactId.imdbID) ||
          (exactId.tmdbID && t.tmdb_id === exactId.tmdbID);
        if (!idMatch && !tokens.every((tok) => t._norm.includes(tok))) return false;
      }
      if (t._key) matchedTorrentKeys.add(t._key);
      return true;
    });

    const matchedTitles = titlesIdx.titles.filter((t) => {
      if (itemType && t.item_type !== itemType) return false;
      if (provider && !t.providers.includes(provider)) return false;
      if (language && !matchesLanguageList(t.languages, language)) return false;
      const key = `${t.item_type}:${t.tmdb_id}`;
      if (matchedTorrentKeys.has(key)) return true;
      if (tokens.length === 0) return true;
      const idMatch =
        (exactId.imdbID && t.imdb_id.toLowerCase() === exactId.imdbID) ||
        (exactId.tmdbID && t.tmdb_id === exactId.tmdbID);
      return idMatch || tokens.every((tok) => t._norm.includes(tok));
    });

    const seenImdb = new Set(matchedTitles.map((t) => (t.imdb_id || '').toLowerCase()).filter(Boolean));
    for (const hit of cinemetaHits) {
      if (itemType && hit.item_type !== itemType) continue;
      const im = (hit.imdb_id || '').toLowerCase();
      if (im && seenImdb.has(im)) continue;
      if (im) seenImdb.add(im);
      matchedTitles.push(hit);
    }

    const titleSize = 24;
    const totalTitlePages = Math.max(1, Math.ceil(matchedTitles.length / titleSize));
    const titleStart = (page - 1) * titleSize;
    const torrentStart = (page - 1) * size;

    return {
      query: q,
      titles: matchedTitles.slice(titleStart, titleStart + titleSize),
      torrents: matchedTorrents.slice(torrentStart, torrentStart + size),
      total_titles: matchedTitles.length,
      total_torrents: matchedTorrents.length,
      total_title_pages: totalTitlePages,
      page,
      size,
      tmdb_enabled: Boolean(titlesIdx.meta.tmdb_enabled),
    };
  }

  const detailMatch = pathname.match(/^\/v1\/catalog\/title\/(movie|tv)\/([0-9]+|tt[0-9]+)$/i);
  if (detailMatch) {
    const { titlesIdx, torrents } = await getStaticTorrentsIndex(signal);
    const reqType = detailMatch[1].toLowerCase();
    const reqId = detailMatch[2];
    const key = `${reqType}:${reqId}`;
    let titleObj = titlesIdx.byKey.get(key);
    if (!titleObj && /^tt\d+$/i.test(reqId)) {
      const cleanImdb = reqId.toLowerCase();
      titleObj = titlesIdx.titles.find((t) => t.item_type === reqType && (t.imdb_id || '').toLowerCase() === cleanImdb);
      if (!titleObj) {
        titleObj = await fetchCinemetaMeta(reqType, cleanImdb, signal);
      }
    }
    if (!titleObj) {
      const err = new Error('HTTP 404');
      err.status = 404;
      throw err;
    }
    const cleanImdb = (titleObj.imdb_id || '').toLowerCase();
    const localKey = titleObj.tmdb_id && /^\d+$/.test(titleObj.tmdb_id) ? `${reqType}:${titleObj.tmdb_id}` : '';
    const titleTorrents = torrents.filter(
      (t) => (localKey && t._key === localKey) || (cleanImdb && (t.imdb_id || '').toLowerCase() === cleanImdb)
    );
    const seasonsSet = new Set();
    const langSet = new Set();
    const provSet = new Set();
    for (const t of titleTorrents) {
      t.seasons.forEach((s) => seasonsSet.add(s));
      t.languages.forEach((l) => langSet.add(l));
      if (t.provider_slug) provSet.add(t.provider_slug);
    }
    const genresSet = new Set(titleObj.genres || []);
    const sameType = reqType === 'tv' ? titlesIdx.series : titlesIdx.movies;
    const recommendations = genresSet.size > 0
      ? sameType
          .filter((cand) => cand.tmdb_id !== titleObj.tmdb_id && cand.genres.some((g) => genresSet.has(g)))
          .slice(0, 6)
      : [];

    return {
      title: titleObj,
      available_seasons: Array.from(seasonsSet).sort((a, b) => a - b),
      available_languages: Array.from(langSet).sort(),
      available_providers: Array.from(provSet).sort(),
      torrents: titleTorrents,
      recommendations,
      tmdb_enabled: Boolean(titlesIdx.meta.tmdb_enabled),
    };
  }

  const err = new Error('HTTP 404');
  err.status = 404;
  throw err;
}

function showToast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      showToast('Magnet copiado para a área de transferência');
      return;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  showToast('Magnet copiado para a área de transferência');
}

async function fetchJSON(url, { signal, useCache = true } = {}) {
  if (useCache) {
    const cached = apiCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }
  let data;
  if (isStaticMode && url.startsWith('/v1/catalog/')) {
    data = await staticCatalogFetch(url, signal);
  } else {
    const resp = await fetch(url, { headers: { Accept: 'application/json' }, signal });
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    data = await resp.json();
  }
  if (useCache) {
    if (apiCache.size > 120) {
      const oldest = apiCache.keys().next().value;
      apiCache.delete(oldest);
    }
    apiCache.set(url, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return data;
}

async function loadProviders() {
  if (providersCache) return providersCache;
  try {
    const data = await fetchJSON('/v1/catalog/providers');
    providersCache = data.items || [];
    return providersCache;
  } catch {
    return [];
  }
}

async function loadGenres(itemType) {
  if (genreCache.has(itemType)) return genreCache.get(itemType);
  try {
    const data = await fetchJSON(`/v1/catalog/genres?item_type=${encodeURIComponent(itemType)}`);
    const list = data.genres || [];
    genreCache.set(itemType, list);
    return list;
  } catch {
    return [];
  }
}

function navigate(url, { replace = false } = {}) {
  hidePopover();
  if (isStaticMode) {
    const targetHash = routeHref(url);
    if (replace) {
      history.replaceState({}, '', targetHash);
    } else {
      window.location.hash = targetHash;
    }
  } else if (replace) {
    history.replaceState({}, '', url);
  } else {
    history.pushState({}, '', url);
  }
  window.scrollTo({ top: 0, behavior: 'auto' });
  renderRoute();
}

function setActiveNav(key) {
  document.querySelectorAll('.nav-link').forEach((link) => {
    link.classList.toggle('active', link.dataset.nav === key);
  });
}

// ===== Shared UI Renderers =====
function renderPosterCard(item) {
  const type = item.item_type === 'tv' ? 'tv' : 'movie';
  const route = `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}`;
  const poster = item.poster_url ? toThumb(item.poster_url, 'w342') : '';
  const rating = Number(item.vote_average || 0);
  const torrentCount = Number(item.torrent_count || 0);
  const metaParts = [];
  if (item.year) metaParts.push(esc(item.year));
  if (rating > 0) metaParts.push(`<span class="star-rating">★ ${rating.toFixed(1)}</span>`);
  if (metaParts.length === 0) metaParts.push(mediaLabel(type));

  const rightLabel =
    torrentCount > 0
      ? `<span class="poster-torrents has-magnet">${torrentCount} ${torrentCount === 1 ? 'torrent' : 'torrents'}</span>`
      : `<span class="poster-torrents">Sem torrent</span>`;

  return `
    <a href="${esc(routeHref(route))}" class="poster-card" data-route="${esc(route)}" data-link>
      <div class="poster-frame">
        ${
          poster
            ? `<img class="poster-img" src="${esc(poster)}" alt="${esc(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
            : `<div class="poster-placeholder">
                 <span class="poster-placeholder-type">${mediaLabel(type)}</span>
                 <span class="poster-placeholder-title">${esc(item.title)}</span>
               </div>`
        }
      </div>
      <div class="poster-body">
        <h3 class="poster-title">${esc(item.title)}</h3>
        <div class="poster-meta">
          <span class="poster-meta-left">${metaParts.join(' · ')}</span>
          ${rightLabel}
        </div>
      </div>
    </a>
  `;
}

function renderTorrentRow(item, { showThumb = true } = {}) {
  const type = item.item_type === 'tv' ? 'tv' : 'movie';
  const titleRoute = item.tmdb_id ? `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}` : '';
  const thumb = item.poster_url ? toThumb(item.poster_url, 'w185') : '';
  const sizeStr = fmtBytes(item.size_bytes);
  const timeStr = fmtRelativeDate(item.inserted_at);
  const tags = Array.isArray(item.quality_tags) ? item.quality_tags.slice(0, 4).join(' · ') : '';
  const seasonsStr =
    Array.isArray(item.seasons) && item.seasons.length > 0
      ? item.seasons.map((s) => `T${String(s).padStart(2, '0')}`).join(', ')
      : '';
  const seeds = Number(item.num_seeds || 0);
  const peers = Number(item.num_peers || 0);

  const metaItems = [];
  const langBadge = formatLanguageBadge(item);
  if (langBadge) {
    metaItems.push(`<span class="torrent-lang-badge ${langBadge.isBr ? 'is-br' : ''}">${esc(langBadge.label)}</span>`);
  }
  if (item.provider_label) metaItems.push(esc(item.provider_label));
  if (seasonsStr) metaItems.push(esc(seasonsStr));
  if (sizeStr) metaItems.push(esc(sizeStr));
  if (seeds > 0 || peers > 0) {
    metaItems.push(
      `<span class="torrent-seeds">↑ ${fmtNumber(seeds)}${peers > 0 ? ` · ↓ ${fmtNumber(peers)}` : ''}</span>`
    );
  }
  if (tags) metaItems.push(`<span class="torrent-quality">${esc(tags)}</span>`);
  if (timeStr) metaItems.push(esc(timeStr));

  const thumbHtml = showThumb
    ? thumb
      ? `<img class="torrent-thumb" src="${esc(thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      : `<div class="torrent-thumb-empty">${type === 'tv' ? 'TV' : 'FILME'}</div>`
    : '';

  return `
    <div class="torrent-row ${showThumb ? '' : 'no-thumb'}">
      ${thumbHtml}
      <div class="torrent-main">
        ${
          titleRoute
            ? `<a href="${esc(routeHref(titleRoute))}" class="torrent-title-link" data-route="${esc(titleRoute)}" data-link>${esc(item.title)}${item.year ? ` (${esc(item.year)})` : ''}</a>`
            : `<div class="torrent-title-link">${esc(item.title)}</div>`
        }
        <div class="torrent-release">${esc(item.release_name)}</div>
        <div class="torrent-meta">${metaItems.join(' <span class="meta-dot">·</span> ')}</div>
      </div>
      <div class="torrent-actions">
        ${
          item.magnet_uri
            ? `<a href="${esc(item.magnet_uri)}" class="btn btn-primary btn-sm">Magnet</a>
               <button type="button" class="btn btn-ghost btn-sm" data-copy-magnet="${esc(item.magnet_uri)}">Copiar</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function renderPagination({ page, totalPages, onPageHref }) {
  if (totalPages <= 1) return '';
  const prevRoute = page > 1 ? onPageHref(page - 1) : '';
  const nextRoute = page < totalPages ? onPageHref(page + 1) : '';
  return `
    <nav class="pagination" aria-label="Paginação">
      ${prevRoute ? `<a href="${esc(routeHref(prevRoute))}" class="btn btn-ghost btn-sm" data-route="${esc(prevRoute)}" data-link>← Anterior</a>` : `<button class="btn btn-ghost btn-sm" disabled>← Anterior</button>`}
      <span class="pagination-info">Página ${fmtNumber(page)} de ${fmtNumber(totalPages)}</span>
      ${nextRoute ? `<a href="${esc(routeHref(nextRoute))}" class="btn btn-ghost btn-sm" data-route="${esc(nextRoute)}" data-link>Próxima →</a>` : `<button class="btn btn-ghost btn-sm" disabled>Próxima →</button>`}
    </nav>
  `;
}

function renderLoadingGrid(count = 12) {
  return `
    <div class="container section">
      <div class="skeleton-grid">
        ${Array.from({ length: count }, () => '<div class="skeleton-card"></div>').join('')}
      </div>
    </div>
  `;
}

// ===== Views =====
async function renderHome(signal) {
  setActiveNav('home');
  document.title = 'BeTor Catálogo — Todos os Filmes, Séries e Torrents';
  rootEl.innerHTML = `<div class="skeleton-hero"></div>${renderLoadingGrid(12)}`;

  const data = await fetchJSON('/v1/catalog/home', { signal });
  const featured = data.featured;
  const stats = data.stats || {};
  const trending = Array.isArray(data.trending) ? data.trending : [];
  const recentMovies = Array.isArray(data.recent_movies) ? data.recent_movies : [];
  const recentSeries = Array.isArray(data.recent_series) ? data.recent_series : [];
  const recentTorrents = Array.isArray(data.recent_torrents) ? data.recent_torrents.slice(0, 8) : [];

  let heroHtml = '';
  if (featured) {
    const fType = featured.item_type === 'tv' ? 'tv' : 'movie';
    const fHref = `/titulo/${fType}/${encodeURIComponent(featured.tmdb_id)}`;
    const fMeta = [mediaLabel(fType)];
    if (featured.year) fMeta.push(esc(featured.year));
    if (featured.vote_average > 0) fMeta.push(`<span class="star-rating">★ ${Number(featured.vote_average).toFixed(1)}</span>`);
    if (featured.torrent_count > 0) fMeta.push(`${featured.torrent_count} ${featured.torrent_count === 1 ? 'torrent' : 'torrents'}`);

    heroHtml = `
      <section class="hero">
        ${featured.backdrop_url ? `<img class="hero-backdrop" src="${esc(featured.backdrop_url)}" alt="" fetchpriority="high" referrerpolicy="no-referrer">` : ''}
        <div class="hero-scrim" aria-hidden="true"></div>
        <div class="hero-inner">
          ${featured.poster_url ? `<img class="hero-poster" src="${esc(toThumb(featured.poster_url, 'w342'))}" alt="${esc(featured.title)}" fetchpriority="high" referrerpolicy="no-referrer">` : '<div></div>'}
          <div>
            <div class="hero-kicker">Em destaque</div>
            <h1 class="hero-title">${esc(featured.title)}</h1>
            <div class="hero-meta">${fMeta.join('<span class="meta-dot">·</span>')}</div>
            ${featured.overview ? `<p class="hero-overview">${esc(featured.overview)}</p>` : ''}
            <div class="hero-actions">
              <a href="${esc(routeHref(fHref))}" class="btn btn-primary" data-route="${esc(fHref)}" data-link>Ver detalhes</a>
              <a href="${esc(routeHref('/filmes'))}" class="btn btn-ghost" data-route="/filmes" data-link>Explorar catálogo</a>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  const statsHtml = `
    <div class="stats-strip">
      <div class="stats-strip-inner">
        <span class="stat-item"><strong class="stat-num">${fmtNumber(stats.total_torrents)}</strong> torrents indexados</span>
        <span class="meta-dot">·</span>
        <span class="stat-item"><strong class="stat-num">${fmtNumber(stats.unique_titles)}</strong> títulos com magnet</span>
        <span class="meta-dot">·</span>
        <span class="stat-item">${stats.tmdb_enabled ? '<strong>Catálogo completo</strong> TMDB' : 'Catálogo BeTor'}</span>
        <span class="meta-dot">·</span>
        <span class="stat-item"><strong class="stat-num">${fmtNumber((data.providers || []).length)}</strong> provedores</span>
      </div>
    </div>
  `;

  rootEl.innerHTML = `
    ${heroHtml}
    ${statsHtml}

    ${
      trending.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Em alta com torrent</h2>
              <p class="section-sub">Os filmes e séries mais populares já lançados e disponíveis para download</p>
            </div>
            <a href="${esc(routeHref('/filmes'))}" class="section-link" data-route="/filmes" data-link>Explorar todos →</a>
          </div>
          <div class="poster-grid">
            ${trending.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      recentMovies.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Filmes recentes com torrent</h2>
              <p class="section-sub">Lançamentos recém-indexados prontos para download via magnet</p>
            </div>
            <a href="${esc(routeHref('/filmes?source=torrents'))}" class="section-link" data-route="/filmes?source=torrents" data-link>Ver filmes com torrent →</a>
          </div>
          <div class="poster-grid">
            ${recentMovies.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      recentSeries.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Séries recentes com torrent</h2>
              <p class="section-sub">Episódios e temporadas completas atualizadas no índice BeTor</p>
            </div>
            <a href="${esc(routeHref('/series?source=torrents'))}" class="section-link" data-route="/series?source=torrents" data-link>Ver séries com torrent →</a>
          </div>
          <div class="poster-grid">
            ${recentSeries.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      recentTorrents.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Últimos releases indexados</h2>
              <p class="section-sub">Links magnet adicionados recentemente pelos provedores</p>
            </div>
            <a href="${esc(routeHref('/torrents'))}" class="section-link" data-route="/torrents" data-link>Ver todos os torrents →</a>
          </div>
          <div class="torrent-list">
            ${recentTorrents.map((t) => renderTorrentRow(t, { showThumb: true })).join('')}
          </div>
        </div>
      </section>`
        : ''
    }
  `;
}

async function renderBrowse(itemType, params, signal) {
  const isTV = itemType === 'tv';
  setActiveNav(isTV ? 'series' : 'movies');
  const basePath = isTV ? '/series' : '/filmes';
  const titleText = isTV ? 'Séries' : 'Filmes';
  document.title = `${titleText} — BeTor Catálogo`;

  const genre = params.get('genre') || '';
  const source = params.get('source') === 'all' || genre ? 'all' : 'torrents';
  const sort = params.get('sort') || (source === 'all' ? 'popular' : 'recent');
  const provider = params.get('provider') || '';
  const language = params.get('language') || '';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  rootEl.innerHTML = renderLoadingGrid(18);

  const qs = new URLSearchParams();
  qs.set('item_type', itemType);
  qs.set('page', String(page));
  qs.set('source', source);
  if (sort) qs.set('sort', sort);
  if (genre && source === 'all') qs.set('genre', genre);
  if (provider && source === 'torrents') qs.set('provider', provider);
  if (language && source === 'torrents') qs.set('language', language);

  const [data, genres, providers] = await Promise.all([
    fetchJSON(`/v1/catalog/titles?${qs.toString()}`, { signal }),
    loadGenres(itemType),
    loadProviders(),
  ]);

  const activeSource = data.source || source;
  const items = data.items || [];
  const total = Number(data.total || 0);
  const totalPages = Number(data.total_pages || Math.max(1, Math.ceil(total / (data.size || 24))));

  const buildUrl = (overrides = {}) => {
    const next = new URLSearchParams();
    const s = overrides.source ?? activeSource;
    const g = overrides.genre ?? (s === 'all' ? genre : '');
    const defaultSort = s === 'all' ? 'popular' : 'recent';
    const so = overrides.sort ?? (overrides.source && overrides.source !== activeSource ? defaultSort : sort);
    const pr = overrides.provider ?? provider;
    const la = overrides.language ?? language;
    const pg = overrides.page ?? 1;
    if (s === 'all') next.set('source', 'all');
    if (s === 'all') {
      if (g) next.set('genre', g);
      if (so && so !== 'popular') next.set('sort', so);
    } else {
      if (so && so !== 'recent') next.set('sort', so);
      if (pr) next.set('provider', pr);
      if (la) next.set('language', la);
    }
    if (pg > 1) next.set('page', String(pg));
    const qStr = next.toString();
    return qStr ? `${basePath}?${qStr}` : basePath;
  };

  rootEl.innerHTML = `
    <div class="page-header">
      <div class="container">
        <h1 class="page-title">${titleText}</h1>
        <p class="page-subtitle">
          ${
            activeSource === 'torrents'
              ? `${fmtNumber(total)} ${isTV ? 'séries lançadas' : 'filmes lançados'} disponíveis com links magnet no BeTor`
              : `Catálogo TMDB já lançado (${fmtNumber(total)} ${isTV ? 'séries' : 'filmes'}) com indicação de torrents disponíveis`
          }
        </p>

        <div class="filter-bar">
          <div class="segmented" role="tablist" aria-label="Fonte do catálogo">
            <button type="button" class="seg-btn ${activeSource === 'torrents' ? 'active' : ''}" data-browse-source="torrents">Com Torrents</button>
            ${
              data.tmdb_enabled
                ? `<button type="button" class="seg-btn ${activeSource === 'all' ? 'active' : ''}" data-browse-source="all">Explorar TMDB (Lançados)</button>`
                : ''
            }
          </div>

          <div class="filter-controls">
            ${
              activeSource === 'all'
                ? `
                  <select class="select-control" id="filter-genre" aria-label="Filtrar por gênero">
                    <option value="">Todos os gêneros</option>
                    ${genres.map((g) => `<option value="${esc(g.id)}" ${g.id === genre ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
                  </select>
                  <select class="select-control" id="filter-sort" aria-label="Ordenar por">
                    <option value="popular" ${sort === 'popular' ? 'selected' : ''}>Mais populares</option>
                    <option value="rating" ${sort === 'rating' ? 'selected' : ''}>Melhor avaliados</option>
                    <option value="recent" ${sort === 'recent' ? 'selected' : ''}>Mais recentes</option>
                  </select>
                `
                : `
                  <select class="select-control" id="filter-sort" aria-label="Ordenar por">
                    <option value="recent" ${sort === 'recent' ? 'selected' : ''}>Recém-adicionados</option>
                    <option value="popular" ${sort === 'popular' ? 'selected' : ''}>Mais torrents</option>
                  </select>
                  <select class="select-control" id="filter-provider" aria-label="Filtrar por provedor">
                    <option value="">Todos os provedores</option>
                    ${providers.map((p) => `<option value="${esc(p.slug)}" ${p.slug === provider ? 'selected' : ''}>${esc(p.label)} (${fmtNumber(p.count)})</option>`).join('')}
                  </select>
                  <select class="select-control" id="filter-lang" aria-label="Filtrar por idioma">
                    <option value="">Todos os idiomas</option>
                    <option value="pt" ${language === 'pt' ? 'selected' : ''}>Português / Dublado</option>
                    <option value="en" ${language === 'en' ? 'selected' : ''}>Inglês</option>
                  </select>
                `
            }
          </div>
        </div>
      </div>
    </div>

    <section class="section">
      <div class="container">
        ${
          items.length > 0
            ? `
              <div class="poster-grid">${items.map(renderPosterCard).join('')}</div>
              ${renderPagination({ page, totalPages, onPageHref: (p) => buildUrl({ page: p }) })}
            `
            : `
              <div class="empty-box">
                <h2 class="empty-title">Nenhum título encontrado</h2>
                <p class="empty-desc">Tente remover algum filtro ou explorar outros provedores.</p>
              </div>
            `
        }
      </div>
    </section>
  `;

  rootEl.querySelectorAll('[data-browse-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigate(buildUrl({ source: btn.dataset.browseSource, genre: '', page: 1 }));
    });
  });

  const genreSel = document.getElementById('filter-genre');
  if (genreSel) genreSel.addEventListener('change', () => navigate(buildUrl({ source: 'all', genre: genreSel.value, page: 1 })));

  const sortSel = document.getElementById('filter-sort');
  if (sortSel) sortSel.addEventListener('change', () => navigate(buildUrl({ sort: sortSel.value, page: 1 })));

  const provSel = document.getElementById('filter-provider');
  if (provSel) provSel.addEventListener('change', () => navigate(buildUrl({ source: 'torrents', provider: provSel.value, page: 1 })));

  const langSel = document.getElementById('filter-lang');
  if (langSel) langSel.addEventListener('change', () => navigate(buildUrl({ source: 'torrents', language: langSel.value, page: 1 })));
}

async function renderTorrents(params, signal) {
  setActiveNav('torrents');
  document.title = 'Torrents — BeTor Catálogo';

  const q = params.get('q') || '';
  const itemType = params.get('item_type') || '';
  const provider = params.get('provider') || '';
  const language = params.get('language') || '';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  rootEl.innerHTML = renderLoadingGrid(6);

  const qs = new URLSearchParams();
  qs.set('page', String(page));
  qs.set('size', '24');
  if (q) qs.set('q', q);
  if (itemType) qs.set('item_type', itemType);
  if (provider) qs.set('provider', provider);
  if (language) qs.set('language', language);

  const [data, providers] = await Promise.all([
    fetchJSON(`/v1/catalog/torrents?${qs.toString()}`, { signal }),
    loadProviders(),
  ]);

  const items = data.items || [];
  const total = Number(data.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / (data.size || 24)));

  const buildUrl = (overrides = {}) => {
    const next = new URLSearchParams();
    const nq = overrides.q ?? q;
    const nt = overrides.item_type ?? itemType;
    const np = overrides.provider ?? provider;
    const nl = overrides.language ?? language;
    const pg = overrides.page ?? 1;
    if (nq) next.set('q', nq);
    if (nt) next.set('item_type', nt);
    if (np) next.set('provider', np);
    if (nl) next.set('language', nl);
    if (pg > 1) next.set('page', String(pg));
    const s = next.toString();
    return s ? `/torrents?${s}` : '/torrents';
  };

  rootEl.innerHTML = `
    <div class="page-header">
      <div class="container">
        <h1 class="page-title">Torrents Indexados</h1>
        <p class="page-subtitle">${fmtNumber(total)} releases disponíveis com link magnet direto</p>

        <div class="filter-bar">
          <div class="segmented">
            <button type="button" class="seg-btn ${!itemType ? 'active' : ''}" data-t-type="">Todos</button>
            <button type="button" class="seg-btn ${itemType === 'movie' ? 'active' : ''}" data-t-type="movie">Filmes</button>
            <button type="button" class="seg-btn ${itemType === 'tv' ? 'active' : ''}" data-t-type="tv">Séries</button>
          </div>

          <div class="filter-controls">
            <input type="search" id="torrents-q" class="input-control" placeholder="Filtrar release, IMDb..." value="${esc(q)}">
            <select class="select-control" id="torrents-provider" aria-label="Provedor">
              <option value="">Todos os provedores</option>
              ${providers.map((p) => `<option value="${esc(p.slug)}" ${p.slug === provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
            <select class="select-control" id="torrents-lang" aria-label="Idioma">
              <option value="">Todos os idiomas</option>
              <option value="pt" ${language === 'pt' ? 'selected' : ''}>Português / Dublado</option>
              <option value="en" ${language === 'en' ? 'selected' : ''}>Inglês</option>
            </select>
          </div>
        </div>
      </div>
    </div>

    <section class="section">
      <div class="container">
        ${
          items.length > 0
            ? `
              <div class="torrent-list">${items.map((t) => renderTorrentRow(t, { showThumb: true })).join('')}</div>
              ${renderPagination({ page, totalPages, onPageHref: (p) => buildUrl({ page: p }) })}
            `
            : `
              <div class="empty-box">
                <h2 class="empty-title">Nenhum torrent encontrado</h2>
                <p class="empty-desc">Nenhum release corresponde aos filtros atuais.</p>
              </div>
            `
        }
      </div>
    </section>
  `;

  rootEl.querySelectorAll('[data-t-type]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(buildUrl({ item_type: btn.dataset.tType, page: 1 })));
  });

  const qInput = document.getElementById('torrents-q');
  if (qInput) {
    qInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        navigate(buildUrl({ q: qInput.value.trim(), page: 1 }));
      }
    });
  }
  const provSel = document.getElementById('torrents-provider');
  if (provSel) provSel.addEventListener('change', () => navigate(buildUrl({ provider: provSel.value, page: 1 })));
  const langSel = document.getElementById('torrents-lang');
  if (langSel) langSel.addEventListener('change', () => navigate(buildUrl({ language: langSel.value, page: 1 })));
}

async function renderSearch(params, signal) {
  setActiveNav('');
  const q = (params.get('q') || '').trim();
  const itemType = params.get('item_type') || '';
  const source = params.get('source') === 'torrents' ? 'torrents' : 'all';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  searchInput.value = q;
  document.title = q ? `Busca: ${q} — BeTor Catálogo` : 'Buscar — BeTor Catálogo';

  if (!q) {
    rootEl.innerHTML = `
      <div class="page-header">
        <div class="container">
          <h1 class="page-title">Buscar no catálogo</h1>
          <p class="page-subtitle">Digite o nome de qualquer filme, série, desenho, anime ou código IMDb/TMDB na barra acima.</p>
        </div>
      </div>
    `;
    return;
  }

  rootEl.innerHTML = renderLoadingGrid(12);

  const qs = new URLSearchParams();
  qs.set('q', q);
  qs.set('page', String(page));
  if (itemType) qs.set('item_type', itemType);
  if (source === 'torrents') qs.set('source', 'torrents');

  const data = await fetchJSON(`/v1/catalog/search?${qs.toString()}`, { signal });
  const titles = data.titles || [];
  const torrents = data.torrents || [];
  const totalTitles = Number(data.total_titles || titles.length);
  const totalTorrents = Number(data.total_torrents || torrents.length);
  const totalPages = Math.max(1, Number(data.total_title_pages || 1));

  const buildUrl = (overrides = {}) => {
    const next = new URLSearchParams();
    next.set('q', overrides.q ?? q);
    const nt = overrides.item_type ?? itemType;
    const ns = overrides.source ?? source;
    const pg = overrides.page ?? 1;
    if (nt) next.set('item_type', nt);
    if (ns === 'torrents') next.set('source', 'torrents');
    if (pg > 1) next.set('page', String(pg));
    return `/buscar?${next.toString()}`;
  };

  rootEl.innerHTML = `
    <div class="page-header">
      <div class="container">
        <h1 class="page-title">Resultados para "${esc(q)}"</h1>
        <p class="page-subtitle">
          ${fmtNumber(totalTitles)} ${totalTitles === 1 ? 'título encontrado' : 'títulos encontrados'} · ${fmtNumber(totalTorrents)} ${totalTorrents === 1 ? 'torrent indexado' : 'torrents indexados'}
        </p>

        <div class="filter-bar">
          <div class="segmented">
            <button type="button" class="seg-btn ${!itemType ? 'active' : ''}" data-s-type="">Todos</button>
            <button type="button" class="seg-btn ${itemType === 'movie' ? 'active' : ''}" data-s-type="movie">Filmes</button>
            <button type="button" class="seg-btn ${itemType === 'tv' ? 'active' : ''}" data-s-type="tv">Séries</button>
          </div>

          <div class="segmented">
            <button type="button" class="seg-btn ${source === 'all' ? 'active' : ''}" data-s-source="all">Catálogo Completo</button>
            <button type="button" class="seg-btn ${source === 'torrents' ? 'active' : ''}" data-s-source="torrents">Só com Torrents</button>
          </div>
        </div>
      </div>
    </div>

    ${
      titles.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <h2 class="section-title">Filmes e séries</h2>
          </div>
          <div class="poster-grid">
            ${titles.map(renderPosterCard).join('')}
          </div>
          ${renderPagination({ page, totalPages, onPageHref: (p) => buildUrl({ page: p }) })}
        </div>
      </section>`
        : ''
    }

    ${
      torrents.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <h2 class="section-title">Torrents encontrados (${fmtNumber(totalTorrents)})</h2>
          </div>
          <div class="torrent-list">
            ${torrents.map((t) => renderTorrentRow(t, { showThumb: true })).join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      titles.length === 0 && torrents.length === 0
        ? `
      <section class="section">
        <div class="container">
          <div class="empty-box">
            <h2 class="empty-title">Nenhum resultado para "${esc(q)}"</h2>
            <p class="empty-desc">Verifique a grafia ou tente buscar pelo título original ou código IMDb.</p>
            ${
              source === 'torrents'
                ? `<div class="empty-actions"><a href="${esc(routeHref(buildUrl({ source: 'all', page: 1 })))}" class="btn btn-primary" data-route="${esc(buildUrl({ source: 'all', page: 1 }))}" data-link>Buscar no Catálogo Completo</a></div>`
                : ''
            }
          </div>
        </div>
      </section>`
        : ''
    }
  `;

  rootEl.querySelectorAll('[data-s-type]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(buildUrl({ item_type: btn.dataset.sType, page: 1 })));
  });
  rootEl.querySelectorAll('[data-s-source]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(buildUrl({ source: btn.dataset.sSource, page: 1 })));
  });
}

async function renderDetail(mediaType, tmdbID, signal) {
  setActiveNav(mediaType === 'tv' ? 'series' : 'movies');
  rootEl.innerHTML = `<div class="skeleton-hero"></div>${renderLoadingGrid(6)}`;

  const data = await fetchJSON(`/v1/catalog/title/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbID)}`, { signal });
  const t = data.title;
  const allTorrents = sortTitleTorrents(Array.isArray(data.torrents) ? data.torrents : [], 'best');
  const recommendations = Array.isArray(data.recommendations) ? data.recommendations : [];
  const cast = Array.isArray(t.cast) ? t.cast : [];
  const seasonsInfo = Array.isArray(t.seasons_info) ? t.seasons_info : [];
  const watch = t.watch_providers || null;

  document.title = `${t.title}${t.year ? ` (${t.year})` : ''} — BeTor Catálogo`;

  const metaParts = [mediaLabel(t.item_type)];
  if (t.year) metaParts.push(esc(t.year));
  if (t.item_type === 'tv' && t.number_of_seasons > 0) {
    metaParts.push(`${t.number_of_seasons} ${t.number_of_seasons === 1 ? 'temporada' : 'temporadas'}`);
  }
  if (t.item_type === 'tv' && t.number_of_episodes > 0) {
    metaParts.push(`${t.number_of_episodes} episódios`);
  }
  const rt = fmtRuntime(t.runtime);
  if (rt) metaParts.push(rt);
  if (t.vote_average > 0) {
    metaParts.push(`<span class="star-rating">★ ${Number(t.vote_average).toFixed(1)}</span>`);
  }

  let watchHtml = '';
  if (watch) {
    const groups = [];
    if (watch.flatrate?.length) groups.push({ label: 'Streaming no Brasil', items: watch.flatrate });
    if (watch.free?.length) groups.push({ label: 'Grátis com anúncios', items: watch.free });
    if (!watch.flatrate?.length && watch.rent?.length) groups.push({ label: 'Aluguel digital', items: watch.rent });
    if (groups.length > 0) {
      watchHtml = `
        <div class="watch-box">
          ${groups
            .map(
              (g) => `
            <div class="watch-label">${esc(g.label)}</div>
            <div class="watch-list">
              ${g.items
                .map(
                  (p) => `
                <span class="watch-provider">
                  ${p.logo_url ? `<img class="watch-logo" src="${esc(p.logo_url)}" alt="${esc(p.name)}" loading="lazy" referrerpolicy="no-referrer">` : ''}
                  <span>${esc(p.name)}</span>
                </span>`
                )
                .join('')}
            </div>`
            )
            .join('')}
        </div>
      `;
    }
  }

  const backHref = t.item_type === 'tv' ? '/series' : '/filmes';

  rootEl.innerHTML = `
    <section class="detail-hero">
      ${t.backdrop_url ? `<img class="detail-backdrop" src="${esc(t.backdrop_url)}" alt="" fetchpriority="high" referrerpolicy="no-referrer">` : ''}
      <div class="detail-scrim" aria-hidden="true"></div>
      <div class="detail-hero-inner">
        <a href="${esc(routeHref(backHref))}" class="back-link" data-route="${esc(backHref)}" data-link>← Voltar para ${t.item_type === 'tv' ? 'Séries' : 'Filmes'}</a>
        <div class="detail-grid">
          ${
            t.poster_url
              ? `<img class="detail-poster" src="${esc(t.poster_url)}" alt="${esc(t.title)}" fetchpriority="high" referrerpolicy="no-referrer">`
              : `<div class="detail-poster poster-placeholder"><span class="poster-placeholder-type">${mediaLabel(t.item_type)}</span><span class="poster-placeholder-title">${esc(t.title)}</span></div>`
          }
          <div>
            <h1 class="detail-title">${esc(t.title)}</h1>
            ${t.original_title && t.original_title !== t.title ? `<p class="detail-original">${esc(t.original_title)}</p>` : ''}
            <div class="detail-meta-row">${metaParts.join('<span class="meta-dot">·</span>')}</div>
            ${t.genres?.length ? `<div class="detail-genres">${t.genres.map(esc).join(' · ')}</div>` : ''}
            ${t.tagline ? `<p class="detail-tagline">"${esc(t.tagline)}"</p>` : ''}
            <p class="detail-overview">${esc(t.overview || 'Sinopse ainda não disponível em português para este título.')}</p>
            ${
              t.directors?.length
                ? `<div class="detail-credits"><strong>${t.item_type === 'tv' ? 'Criação' : 'Direção'}:</strong> ${t.directors.map(esc).join(', ')}</div>`
                : ''
            }
            ${watchHtml}
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="container" id="detail-torrents-panel"></div>
    </section>

    ${
      seasonsInfo.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <h2 class="section-title">Temporadas (${seasonsInfo.length})</h2>
          </div>
          <div class="seasons-grid">
            ${seasonsInfo
              .map(
                (s) => `
              <div class="season-card">
                ${
                  s.poster_url
                    ? `<img class="season-poster" src="${esc(toThumb(s.poster_url, 'w185'))}" alt="${esc(s.name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
                    : `<div class="season-poster torrent-thumb-empty">T${s.season_number}</div>`
                }
                <div>
                  <div class="season-name">${esc(s.name)}</div>
                  <div class="season-meta">${s.episode_count > 0 ? `${s.episode_count} eps` : 'Em breve'}${s.year ? ` · ${esc(s.year)}` : ''}</div>
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      cast.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <h2 class="section-title">Elenco principal</h2>
          </div>
          <div class="cast-grid">
            ${cast
              .map(
                (p) => `
              <div class="cast-card">
                ${
                  p.profile_url
                    ? `<img class="cast-avatar" src="${esc(p.profile_url)}" alt="${esc(p.name)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
                    : `<div class="cast-avatar-empty">${esc(p.name.slice(0, 2).toUpperCase())}</div>`
                }
                <div style="min-width:0">
                  <div class="cast-name">${esc(p.name)}</div>
                  ${p.character ? `<div class="cast-role">${esc(p.character)}</div>` : ''}
                </div>
              </div>`
              )
              .join('')}
          </div>
        </div>
      </section>`
        : ''
    }

    ${
      recommendations.length > 0
        ? `
      <section class="section">
        <div class="container">
          <div class="section-header">
            <h2 class="section-title">Títulos relacionados</h2>
          </div>
          <div class="poster-grid">
            ${recommendations.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>`
        : ''
    }
  `;

  let activeSeason = 'all';
  let activeLang = 'all';
  let activeSort = 'best';
  let liveNote = '';

  const panelEl = document.getElementById('detail-torrents-panel');
  const renderPanel = () => {
    if (!panelEl || signal?.aborted) return;

    const seasonSet = new Set();
    let brCount = 0;
    let enCount = 0;
    for (const item of allTorrents) {
      if (Array.isArray(item.seasons)) {
        item.seasons.forEach((s) => seasonSet.add(s));
      }
      if (isBrazilianLangItem(item)) brCount++;
      else if (isEnglishLangItem(item)) enCount++;
    }
    const seasons = Array.from(seasonSet).sort((a, b) => a - b);

    let filtered = allTorrents;
    if (activeSeason !== 'all') {
      const selNum = Number(activeSeason);
      filtered = filtered.filter((item) => Array.isArray(item.seasons) && item.seasons.includes(selNum));
    }
    if (activeLang === 'br') {
      filtered = filtered.filter(isBrazilianLangItem);
    } else if (activeLang === 'intl') {
      filtered = filtered.filter((item) => !isBrazilianLangItem(item));
    }
    const ordered = sortTitleTorrents(filtered, activeSort);

    panelEl.innerHTML = `
      <div class="section-header">
        <div>
          <h2 class="section-title">Torrents disponíveis (${fmtNumber(allTorrents.length)})</h2>
          <p class="section-sub">${allTorrents.length > 0 ? 'Releases agregados de fontes brasileiras e internacionais, priorizando PT-BR e seeds ativos' : 'Índice multi-provedores BeTor, Nyaa, EZTV, YTS e Torrent Indexer'}</p>
          ${liveNote ? `<div class="live-enrich-note">${esc(liveNote)}</div>` : ''}
        </div>
      </div>

      ${
        allTorrents.length > 0
          ? `
            <div class="detail-toolbar">
              <div class="lang-pills" id="detail-lang-pills">
                <button type="button" class="lang-pill ${activeLang === 'all' ? 'active' : ''}" data-lang="all">Todos (${allTorrents.length})</button>
                ${brCount > 0 ? `<button type="button" class="lang-pill ${activeLang === 'br' ? 'active' : ''}" data-lang="br">Português / Dual (${brCount})</button>` : ''}
                ${enCount > 0 || (allTorrents.length - brCount > 0) ? `<button type="button" class="lang-pill ${activeLang === 'intl' ? 'active' : ''}" data-lang="intl">Inglês / Original (${allTorrents.length - brCount})</button>` : ''}
              </div>
              <label class="detail-sort-wrap">
                <span>Ordenar:</span>
                <select class="select-control" id="detail-sort-select" aria-label="Ordenar torrents">
                  <option value="best" ${activeSort === 'best' ? 'selected' : ''}>Melhor opção (PT-BR + Seeds)</option>
                  <option value="seeds" ${activeSort === 'seeds' ? 'selected' : ''}>Mais seeds</option>
                  <option value="recent" ${activeSort === 'recent' ? 'selected' : ''}>Mais recentes</option>
                </select>
              </label>
            </div>
            ${
              seasons.length > 1
                ? `
              <div class="season-tabs" id="detail-season-tabs">
                <button type="button" class="season-tab ${activeSeason === 'all' ? 'active' : ''}" data-season="all">Todas (${allTorrents.length})</button>
                ${seasons.map((s) => `<button type="button" class="season-tab ${activeSeason === String(s) ? 'active' : ''}" data-season="${s}">Temporada ${s}</button>`).join('')}
              </div>`
                : ''
            }
            ${
              ordered.length > 0
                ? `<div class="torrent-list" id="detail-torrent-list">${ordered.map((item) => renderTorrentRow(item, { showThumb: false })).join('')}</div>`
                : `<div class="empty-box"><h2 class="empty-title">Nenhum release neste filtro</h2><p class="empty-desc">Troque o filtro de idioma ou temporada para ver outras opções.</p></div>`
            }
          `
          : `
            <div class="empty-box">
              <h2 class="empty-title">Ainda sem torrents indexados para este título</h2>
              <p class="empty-desc">Nenhum provedor retornou links magnet para este título até o momento.</p>
              <div class="empty-actions">
                <a href="${esc(routeHref(`/torrents?q=${encodeURIComponent(t.title)}`))}" class="btn btn-ghost" data-route="/torrents?q=${encodeURIComponent(t.title)}" data-link>Buscar "${esc(t.title)}" nos releases</a>
              </div>
            </div>
          `
      }
    `;

    const langPillsEl = document.getElementById('detail-lang-pills');
    if (langPillsEl) {
      langPillsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lang]');
        if (!btn) return;
        activeLang = btn.dataset.lang;
        renderPanel();
      });
    }
    const sortSel = document.getElementById('detail-sort-select');
    if (sortSel) {
      sortSel.addEventListener('change', () => {
        activeSort = sortSel.value || 'best';
        renderPanel();
      });
    }
    const tabsEl = document.getElementById('detail-season-tabs');
    if (tabsEl) {
      tabsEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-season]');
        if (!btn) return;
        activeSeason = btn.dataset.season;
        renderPanel();
      });
    }
  };

  renderPanel();

  if (isStaticMode && t.imdb_id) {
    liveNote = 'Consultando provedores internacionais e seeds ao vivo...';
    renderPanel();
    fetchClientFallbacks(t, signal).then((extra) => {
      if (signal?.aborted) return;
      if (Array.isArray(extra) && extra.length > 0) {
        const seen = new Set(allTorrents.map((x) => extractHashFromMagnet(x.magnet_uri)).filter(Boolean));
        let added = 0;
        for (const item of extra) {
          const hash = extractHashFromMagnet(item.magnet_uri);
          if (hash && seen.has(hash)) continue;
          if (hash) seen.add(hash);
          allTorrents.push(item);
          added++;
        }
        liveNote = added > 0 ? `+${added} releases internacionais encontrados ao vivo` : '';
      } else {
        liveNote = '';
      }
      renderPanel();
      enrichTorrentsWithLiveStats(allTorrents, signal, () => {
        if (!liveNote) liveNote = 'Contagem de seeds atualizada ao vivo';
        renderPanel();
      });
    });
  } else if (allTorrents.length > 0) {
    enrichTorrentsWithLiveStats(allTorrents, signal, renderPanel);
  }
}

// ===== Instant Search Popover =====
function hidePopover() {
  searchPopover.hidden = true;
}

async function runInstantSearch(query) {
  const clean = query.trim();
  if (clean.length < 2) {
    hidePopover();
    return;
  }
  if (instantAbort) instantAbort.abort();
  instantAbort = new AbortController();

  try {
    const data = await fetchJSON(`/v1/catalog/search?q=${encodeURIComponent(clean)}&size=6`, {
      signal: instantAbort.signal,
    });
    const titles = (data.titles || []).slice(0, 6);
    if (document.activeElement !== searchInput) return;

    if (titles.length === 0) {
      searchPopover.innerHTML = `
        <div class="search-popover-empty">Nenhum título encontrado para "${esc(clean)}"</div>
      `;
    } else {
      searchPopover.innerHTML = `
        ${titles
          .map((item) => {
            const type = item.item_type === 'tv' ? 'tv' : 'movie';
            const route = `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}`;
            const thumb = item.poster_url ? toThumb(item.poster_url, 'w185') : '';
            const count = Number(item.torrent_count || 0);
            const meta = [mediaLabel(type), item.year, item.vote_average > 0 ? `★ ${Number(item.vote_average).toFixed(1)}` : '']
              .filter(Boolean)
              .join(' · ');
            return `
              <a href="${esc(routeHref(route))}" class="search-popover-item" data-route="${esc(route)}" data-link role="option">
                ${
                  thumb
                    ? `<img class="search-popover-thumb" src="${esc(thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
                    : `<div class="search-popover-thumb-empty">${type === 'tv' ? 'TV' : 'F'}</div>`
                }
                <div style="min-width:0">
                  <div class="search-popover-title">${esc(item.title)}</div>
                  <div class="search-popover-meta">${esc(meta)}</div>
                </div>
                <span class="search-popover-right ${count > 0 ? 'has-torrents' : ''}">
                  ${count > 0 ? `${count} ${count === 1 ? 'torrent' : 'torrents'}` : 'Detalhes'}
                </span>
              </a>
            `;
          })
          .join('')}
        <a href="${esc(routeHref(`/buscar?q=${encodeURIComponent(clean)}`))}" class="search-popover-footer" data-route="/buscar?q=${encodeURIComponent(clean)}" data-link>
          Ver todos os resultados para "${esc(clean)}" →
        </a>
      `;
    }
    searchPopover.hidden = false;
  } catch (err) {
    if (err.name !== 'AbortError') hidePopover();
  }
}

// ===== Router =====
function resolveRoute() {
  const hash = window.location.hash || '';
  if (hash.startsWith('#/')) {
    const parsed = new URL(hash.slice(1), 'http://localhost');
    return {
      pathname: parsed.pathname.replace(/\/+$/, '') || '/',
      searchParams: parsed.searchParams,
    };
  }
  const url = new URL(window.location.href);
  let pathname = url.pathname.replace(/\/+$/, '') || '/';
  if (isStaticMode) {
    const knownMatch = pathname.match(/(\/(?:filmes|series|torrents|buscar|titulo\/(?:movie|tv)\/(?:[0-9]+|tt[0-9]+)))$/i);
    pathname = knownMatch ? knownMatch[1] : '/';
  }
  return { pathname, searchParams: url.searchParams };
}

async function renderRoute() {
  if (routeAbort) routeAbort.abort();
  routeAbort = new AbortController();
  const { signal } = routeAbort;

  const { pathname, searchParams } = resolveRoute();

  try {
    if (pathname === '/') {
      await renderHome(signal);
      return;
    }
    if (pathname === '/filmes') {
      await renderBrowse('movie', searchParams, signal);
      return;
    }
    if (pathname === '/series') {
      await renderBrowse('tv', searchParams, signal);
      return;
    }
    if (pathname === '/torrents') {
      await renderTorrents(searchParams, signal);
      return;
    }
    if (pathname === '/buscar') {
      await renderSearch(searchParams, signal);
      return;
    }
    const detailMatch = pathname.match(/^\/titulo\/(movie|tv)\/([0-9]+|tt[0-9]+)$/i);
    if (detailMatch) {
      await renderDetail(detailMatch[1].toLowerCase(), detailMatch[2], signal);
      return;
    }

    setActiveNav('');
    rootEl.innerHTML = `
      <section class="section">
        <div class="container">
          <div class="empty-box">
            <h1 class="empty-title">Página não encontrada</h1>
            <p class="empty-desc">O endereço acessado não existe no catálogo.</p>
            <div class="empty-actions"><a href="${esc(routeHref('/'))}" class="btn btn-primary" data-route="/" data-link>Voltar para o início</a></div>
          </div>
        </div>
      </section>
    `;
  } catch (err) {
    if (err.name === 'AbortError') return;
    rootEl.innerHTML = `
      <section class="section">
        <div class="container">
          <div class="empty-box">
            <h1 class="empty-title">${err.status === 404 ? 'Título não encontrado' : 'Erro ao carregar o catálogo'}</h1>
            <p class="empty-desc">${err.status === 404 ? 'Não encontramos esse filme ou série no catálogo.' : 'Não foi possível carregar os dados agora. Tente novamente em instantes.'}</p>
            <div class="empty-actions"><a href="${esc(routeHref('/'))}" class="btn btn-primary" data-route="/" data-link>Ir para o início</a></div>
          </div>
        </div>
      </section>
    `;
  }
}

// ===== Global Event Delegation =====
document.addEventListener('click', (e) => {
  const copyBtn = e.target.closest('[data-copy-magnet]');
  if (copyBtn) {
    e.preventDefault();
    copyText(copyBtn.dataset.copyMagnet);
    return;
  }

  const link = e.target.closest('a[data-link]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
    const rawTarget = link.dataset.route || link.getAttribute('href');
    if (rawTarget) {
      const normalized = rawTarget.startsWith('#/') ? rawTarget.slice(1) : rawTarget;
      if (normalized.startsWith('/')) {
        e.preventDefault();
        navigate(normalized);
      }
    }
    return;
  }

  if (!searchForm.contains(e.target)) {
    hidePopover();
  }
});

searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (!q) return;
  navigate(`/buscar?q=${encodeURIComponent(q)}`);
});

searchInput.addEventListener('input', () => {
  clearTimeout(instantTimer);
  const val = searchInput.value;
  if (val.trim().length < 2) {
    hidePopover();
    return;
  }
  instantTimer = setTimeout(() => runInstantSearch(val), 220);
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    hidePopover();
    searchInput.blur();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
    e.preventDefault();
    searchInput.focus();
  }
});

window.addEventListener('popstate', () => renderRoute());
window.addEventListener('hashchange', () => renderRoute());

renderRoute();
