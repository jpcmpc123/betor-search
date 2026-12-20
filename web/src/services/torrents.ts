import { useEffect, useState } from 'react';

export interface TorrentProviderStat {
  slug: string;
  label: string;
  count: number;
}

export interface TorrentItem {
  id: string;
  item_type: 'movie' | 'tv';
  tmdb_id: string;
  imdb_id: string;
  provider_slug: string;
  provider_label: string;
  provider_url: string;
  release_name: string;
  magnet_uri: string;
  info_hash: string;
  languages: string[];
  seasons: number[];
  inserted_at: string;
  size_bytes: number;
  quality_tags: string[];
  num_seeds: number;
  num_peers: number;
  source: 'betor' | 'eztv' | 'yts';
}

export interface TorrentCountsIndex {
  generated_at: string;
  total_torrents: number;
  total_movies: number;
  total_series: number;
  unique_titles: number;
  providers: TorrentProviderStat[];
  byTmdb: Record<string, number>;
  byImdb: Record<string, number>;
}

export type TorrentSortMode = 'best' | 'seeds' | 'recent' | 'size_desc';

const PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
];

const PROVIDER_LABELS: Record<string, string> = {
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
  'vaca-torrent': 'Vaca Torrent',
  'filme-torrent': 'Filme Torrent',
  eztv: 'EZTV',
  yts: 'YTS',
};

function getBaseUrl(): string {
  const raw = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  if (!raw || raw === './') return './';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function base32ToHex(b32: string): string {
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

export function extractInfoHash(magnetUri?: string | null, fallbackHash = ''): string {
  const m = String(magnetUri || '').match(/btih:([a-zA-Z0-9]{32,40})/i);
  const raw = m ? m[1] : String(fallbackHash || '').replace(/^urn:btih:/i, '').trim();
  if (/^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) return base32ToHex(raw);
  return '';
}

export function buildMagnetUri(hash: string, name?: string): string {
  const cleanHash = extractInfoHash('', hash);
  if (!cleanHash) return '';
  let uri = `magnet:?xt=urn:btih:${cleanHash}`;
  if (name) uri += `&dn=${encodeURIComponent(name)}`;
  for (const tr of PUBLIC_TRACKERS) {
    uri += `&tr=${encodeURIComponent(tr)}`;
  }
  return uri;
}

export function humanizeProvider(slug: string): string {
  const clean = String(slug || '').trim().toLowerCase();
  if (clean in PROVIDER_LABELS) return PROVIDER_LABELS[clean];
  return (
    clean
      .split(/[-_]+/)
      .filter(Boolean)
      .map((p) => p[0].toUpperCase() + p.slice(1))
      .join(' ') || slug
  );
}

export function formatBytes(bytes: number): string {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = b;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function isBrazilianTorrent(item: Pick<TorrentItem, 'languages' | 'release_name'>): boolean {
  const langs = Array.isArray(item.languages) ? item.languages : [];
  for (const l of langs) {
    const low = String(l || '').toLowerCase();
    if (low.includes('pt-br') || low === 'pt' || low.startsWith('pt-') || low.includes('portug') || low.includes('dual')) {
      return true;
    }
  }
  return /\b(dual[\s._-]*audio|dublado|pt[\s._-]?br|legendado|nacional)\b/i.test(item.release_name || '');
}

export function dedupeTorrents(items: TorrentItem[]): TorrentItem[] {
  const out: TorrentItem[] = [];
  const byHash = new Map<string, TorrentItem>();

  for (const item of items) {
    const hash = item.info_hash || extractInfoHash(item.magnet_uri);
    if (!hash) {
      out.push(item);
      continue;
    }
    const existing = byHash.get(hash);
    if (!existing) {
      const normalized: TorrentItem = { ...item, info_hash: hash };
      byHash.set(hash, normalized);
      out.push(normalized);
      continue;
    }
    if (existing.size_bytes <= 0 && item.size_bytes > 0) existing.size_bytes = item.size_bytes;
    if (item.num_seeds > existing.num_seeds) existing.num_seeds = item.num_seeds;
    if (item.num_peers > existing.num_peers) existing.num_peers = item.num_peers;
    if (!existing.imdb_id && item.imdb_id) existing.imdb_id = item.imdb_id;
    if (!existing.tmdb_id && item.tmdb_id) existing.tmdb_id = item.tmdb_id;
    if (existing.seasons.length === 0 && item.seasons.length > 0) existing.seasons = [...item.seasons];
  }

  return out;
}

export function sortTorrents(items: TorrentItem[], mode: TorrentSortMode = 'best'): TorrentItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (mode === 'seeds') {
      if (b.num_seeds !== a.num_seeds) return b.num_seeds - a.num_seeds;
      const dBr = (isBrazilianTorrent(b) ? 1 : 0) - (isBrazilianTorrent(a) ? 1 : 0);
      if (dBr !== 0) return dBr;
      return (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
    }
    if (mode === 'recent') {
      const dt = (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
      if (dt !== 0) return dt;
      return b.num_seeds - a.num_seeds;
    }
    if (mode === 'size_desc') {
      if (b.size_bytes !== a.size_bytes) return b.size_bytes - a.size_bytes;
      return b.num_seeds - a.num_seeds;
    }
    // 'best': PT-BR / Dual primeiro, depois mais seeds, depois mais recente
    const dBr = (isBrazilianTorrent(b) ? 1 : 0) - (isBrazilianTorrent(a) ? 1 : 0);
    if (dBr !== 0) return dBr;
    if (b.num_seeds !== a.num_seeds) return b.num_seeds - a.num_seeds;
    return (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
  });
  return copy;
}

function extractQualityTagsFromName(name: string): string[] {
  const tags: string[] = [];
  const upper = String(name || '').toUpperCase();
  if (upper.includes('2160P') || /\b4K\b/.test(upper)) tags.push('4K');
  else if (upper.includes('1080P')) tags.push('1080p');
  else if (upper.includes('720P')) tags.push('720p');
  if (upper.includes('WEB-DL') || upper.includes('WEBDL')) tags.push('WEB-DL');
  else if (upper.includes('WEBRIP')) tags.push('WEBRip');
  else if (upper.includes('BLURAY') || upper.includes('BLU-RAY')) tags.push('BluRay');
  if (upper.includes('DUAL')) tags.push('DUAL');
  if (upper.includes('DUBLADO')) tags.push('DUBLADO');
  if (upper.includes('X265') || upper.includes('H265') || upper.includes('HEVC')) tags.push('x265');
  return tags;
}

// ===== In-Memory Singleton Stores =====
let cachedCounts: TorrentCountsIndex | null = null;
let countsPromise: Promise<TorrentCountsIndex | null> | null = null;
const countsListeners = new Set<() => void>();

let allTorrentsPromise: Promise<TorrentItem[]> | null = null;
const externalCache = new Map<string, TorrentItem[]>();
const liveStatsCache = new Map<string, { seeds: number; peers: number } | null>();

function notifyCountsListeners(): void {
  countsListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore subscriber errors
    }
  });
}

export function subscribeTorrentCounts(cb: () => void): () => void {
  countsListeners.add(cb);
  return () => {
    countsListeners.delete(cb);
  };
}

export async function loadTorrentCounts(fetcher: typeof fetch = fetch): Promise<TorrentCountsIndex | null> {
  if (cachedCounts) return cachedCounts;
  if (!countsPromise) {
    countsPromise = (async () => {
      try {
        const res = await fetcher(`${getBaseUrl()}data/torrent-counts.json`, {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) return null;
        const data = (await res.json()) as TorrentCountsIndex;
        cachedCounts = data;
        notifyCountsListeners();
        return data;
      } catch {
        countsPromise = null;
        return null;
      }
    })();
  }
  return countsPromise;
}

export function getTorrentCountSync(mediaType: 'movie' | 'tv', tmdbId: string | number, imdbId?: string | null): number {
  if (!cachedCounts) return 0;
  const key = `${mediaType}:${String(tmdbId || '').trim()}`;
  const byTmdbVal = cachedCounts.byTmdb?.[key] || 0;
  if (byTmdbVal > 0) return byTmdbVal;
  const cleanImdb = String(imdbId || '').trim().toLowerCase();
  if (cleanImdb && cachedCounts.byImdb?.[cleanImdb]) {
    return cachedCounts.byImdb[cleanImdb];
  }
  return 0;
}

export function useTorrentCount(mediaType: 'movie' | 'tv', tmdbId: string | number, imdbId?: string | null): number {
  const [count, setCount] = useState<number>(() => getTorrentCountSync(mediaType, tmdbId, imdbId));

  useEffect(() => {
    const sync = () => setCount(getTorrentCountSync(mediaType, tmdbId, imdbId));
    sync();
    const unsub = subscribeTorrentCounts(sync);
    if (!cachedCounts) {
      void loadTorrentCounts();
    }
    return unsub;
  }, [mediaType, tmdbId, imdbId]);

  return count;
}

export function useTorrentCountsReady(): boolean {
  const [ready, setReady] = useState<boolean>(Boolean(cachedCounts));
  useEffect(() => {
    if (cachedCounts) {
      setReady(true);
      return;
    }
    const unsub = subscribeTorrentCounts(() => setReady(Boolean(cachedCounts)));
    void loadTorrentCounts();
    return unsub;
  }, []);
  return ready;
}

type CompactTorrentRow = [
  string, // 0 id
  number, // 1 mediaType (1=tv, 0=movie)
  string, // 2 tmdbID
  string, // 3 imdbID
  string, // 4 providerSlug
  string, // 5 displayName
  string, // 6 magnetURI
  string[], // 7 languages
  number[], // 8 seasons
  string, // 9 insertedAt
  number, // 10 sizeBytes
  string[], // 11 qualityTags
  string, // 12 providerURL
  number?, // 13 numSeeds
  number?, // 14 numPeers
];

function expandRow(row: CompactTorrentRow): TorrentItem {
  const slug = String(row[4] || '').trim();
  const magnet = String(row[6] || '');
  return {
    id: String(row[0] || ''),
    item_type: row[1] === 1 ? 'tv' : 'movie',
    tmdb_id: String(row[2] || ''),
    imdb_id: String(row[3] || '').toLowerCase(),
    provider_slug: slug,
    provider_label: humanizeProvider(slug),
    provider_url: String(row[12] || ''),
    release_name: String(row[5] || ''),
    magnet_uri: magnet,
    info_hash: extractInfoHash(magnet),
    languages: Array.isArray(row[7]) ? row[7] : [],
    seasons: Array.isArray(row[8]) ? row[8] : [],
    inserted_at: String(row[9] || ''),
    size_bytes: Number(row[10] || 0),
    quality_tags: Array.isArray(row[11]) ? row[11] : [],
    num_seeds: Number(row[13] || 0),
    num_peers: Number(row[14] || 0),
    source: 'betor',
  };
}

export async function loadAllTorrents(fetcher: typeof fetch = fetch): Promise<TorrentItem[]> {
  if (!allTorrentsPromise) {
    allTorrentsPromise = (async () => {
      try {
        const base = getBaseUrl();
        const idxResp = await fetcher(`${base}data/torrents-index.json`, {
          headers: { Accept: 'application/json' },
        });
        if (!idxResp.ok) return [];
        const idx = (await idxResp.json()) as { chunk_count?: number };
        const chunkCount = Math.max(1, Number(idx.chunk_count || 1));
        const chunks = await Promise.all(
          Array.from({ length: chunkCount }, async (_, i) => {
            const resp = await fetcher(`${base}data/torrents-${i}.json`, {
              headers: { Accept: 'application/json' },
            });
            if (!resp.ok) return [] as CompactTorrentRow[];
            return (await resp.json()) as CompactTorrentRow[];
          }),
        );
        const out: TorrentItem[] = [];
        for (const chunk of chunks) {
          if (!Array.isArray(chunk)) continue;
          for (const row of chunk) {
            out.push(expandRow(row));
          }
        }
        return out;
      } catch {
        allTorrentsPromise = null;
        return [];
      }
    })();
  }
  return allTorrentsPromise;
}

export async function fetchExternalTorrentsByImdb(
  mediaType: 'movie' | 'tv',
  imdbId: string,
  title: string,
  fetcher: typeof fetch = fetch,
): Promise<TorrentItem[]> {
  const cleanImdb = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d+$/.test(cleanImdb)) return [];
  const cacheKey = `${mediaType}:${cleanImdb}`;
  if (fetcher === fetch && externalCache.has(cacheKey)) {
    return externalCache.get(cacheKey)!;
  }

  const items: TorrentItem[] = [];
  if (mediaType === 'tv') {
    const digits = cleanImdb.slice(2);
    try {
      const resp = await fetcher(`https://eztvx.to/api/get-torrents?imdb_id=${encodeURIComponent(digits)}&limit=50`, {
        headers: { Accept: 'application/json' },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { torrents?: Record<string, unknown>[] };
        for (const row of Array.isArray(data?.torrents) ? data.torrents : []) {
          const name = String(row.title || row.filename || '').trim();
          const magnet = String(row.magnet_url || '').trim() || buildMagnetUri(String(row.hash || ''), name);
          if (!name || !magnet) continue;
          const hash = extractInfoHash(magnet, String(row.hash || ''));
          const s = Number.parseInt(String(row.season || ''), 10);
          const seasons = Number.isFinite(s) && s > 0 ? [s] : [];
          const dateUnix = Number(row.date_released_unix || 0);
          items.push({
            id: `eztv:${hash || String(row.id || name)}`,
            item_type: 'tv',
            tmdb_id: '',
            imdb_id: cleanImdb,
            provider_slug: 'eztv',
            provider_label: 'EZTV',
            provider_url: String(row.torrent_url || '').trim(),
            release_name: name,
            magnet_uri: magnet,
            info_hash: hash,
            languages: ['en'],
            seasons,
            inserted_at: dateUnix > 0 ? new Date(dateUnix * 1000).toISOString() : '',
            size_bytes: Number(row.size_bytes || 0),
            quality_tags: extractQualityTagsFromName(name),
            num_seeds: Number(row.seeds || 0),
            num_peers: Number(row.peers || 0),
            source: 'eztv',
          });
        }
      }
    } catch {
      // Ignore CORS/network errors quietly
    }
  } else {
    try {
      const resp = await fetcher(`https://yts.pw/api/v2/list_movies.json?query_term=${encodeURIComponent(cleanImdb)}`, {
        headers: { Accept: 'application/json' },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { data?: { movies?: Record<string, unknown>[] } };
        const movies = Array.isArray(data?.data?.movies) ? data.data.movies : [];
        for (const m of movies) {
          const torrents = Array.isArray(m.torrents) ? (m.torrents as Record<string, unknown>[]) : [];
          for (const t of torrents) {
            const hash = extractInfoHash('', String(t.hash || ''));
            if (!hash) continue;
            const rel = [m.title || title, m.year || '', t.quality || '', t.type || '', 'YTS']
              .filter(Boolean)
              .join(' ');
            items.push({
              id: `yts:${hash}`,
              item_type: 'movie',
              tmdb_id: '',
              imdb_id: cleanImdb,
              provider_slug: 'yts',
              provider_label: 'YTS',
              provider_url: String(t.url || m.url || '').trim(),
              release_name: rel,
              magnet_uri: buildMagnetUri(hash, rel),
              info_hash: hash,
              languages: ['en'],
              seasons: [],
              inserted_at: String(t.date_uploaded || ''),
              size_bytes: Number(t.size_bytes || 0),
              quality_tags: [t.quality, t.type].filter(Boolean).map(String),
              num_seeds: Number(t.seeds || 0),
              num_peers: Number(t.peers || 0),
              source: 'yts',
            });
          }
        }
      }
    } catch {
      // Ignore CORS/network errors quietly
    }
  }

  if (fetcher === fetch) {
    externalCache.set(cacheKey, items);
  }
  return items;
}

export async function getTorrentsForTitle(params: {
  mediaType: 'movie' | 'tv';
  tmdbId: string;
  imdbId?: string | null;
  title: string;
  fetcher?: typeof fetch;
  enableExternalFallback?: boolean;
}): Promise<TorrentItem[]> {
  const { mediaType, tmdbId, imdbId, title, fetcher = fetch } = params;
  const externalEnabled = params.enableExternalFallback ?? (fetcher === fetch);
  const cleanTmdb = String(tmdbId || '').trim();
  const cleanImdb = String(imdbId || '').trim().toLowerCase();

  const [allLocal, extItems] = await Promise.all([
    loadAllTorrents(fetcher),
    externalEnabled && cleanImdb
      ? fetchExternalTorrentsByImdb(mediaType, cleanImdb, title, fetcher)
      : Promise.resolve([] as TorrentItem[]),
  ]);

  const localMatched = allLocal.filter((t) => {
    if (cleanTmdb && t.item_type === mediaType && t.tmdb_id === cleanTmdb) return true;
    if (cleanImdb && t.imdb_id === cleanImdb) return true;
    return false;
  });

  const merged = dedupeTorrents([...localMatched, ...extItems]);
  return sortTorrents(merged, 'best');
}

export async function enrichTorrentsWithLiveStats(
  torrents: TorrentItem[],
  signal: AbortSignal,
  onUpdated: (updated: TorrentItem[]) => void,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const targets = torrents
    .filter((t) => t.num_seeds === 0 && Boolean(t.info_hash))
    .slice(0, 12);
  if (targets.length === 0) return;

  let cursor = 0;
  let changed = false;

  const worker = async () => {
    while (cursor < targets.length) {
      if (signal.aborted) return;
      const item = targets[cursor++];
      const hash = item.info_hash;
      if (liveStatsCache.has(hash)) {
        const hit = liveStatsCache.get(hash);
        if (hit && (hit.seeds > 0 || hit.peers > 0)) {
          item.num_seeds = hit.seeds;
          item.num_peers = hit.peers;
          changed = true;
        }
        continue;
      }
      try {
        const resp = await fetcher(`https://torrent-stats.dgls.me/torrents/${encodeURIComponent(hash)}`, {
          signal,
          headers: { Accept: 'application/json' },
        });
        if (!resp.ok) {
          liveStatsCache.set(hash, null);
          continue;
        }
        const data = (await resp.json()) as {
          seeds?: number;
          peers?: number;
          tracker_stats?: Array<{ seeds?: number; peers?: number }>;
        };
        let bestSeeds = Number(data?.seeds || 0);
        let bestPeers = Number(data?.peers || 0);
        if (Array.isArray(data?.tracker_stats)) {
          for (const st of data.tracker_stats) {
            const s = Number(st?.seeds || 0);
            const p = Number(st?.peers || 0);
            if (s > bestSeeds) bestSeeds = s;
            if (p > bestPeers) bestPeers = p;
          }
        }
        liveStatsCache.set(hash, { seeds: bestSeeds, peers: bestPeers });
        if (bestSeeds > 0 || bestPeers > 0) {
          item.num_seeds = bestSeeds;
          item.num_peers = bestPeers;
          changed = true;
        }
      } catch {
        // Ignore network errors / abort
      }
    }
  };

  await Promise.all([worker(), worker(), worker()]);
  if (changed && !signal.aborted) {
    onUpdated([...torrents]);
  }
}

export async function browseTorrents(options: {
  q?: string;
  mediaType?: '' | 'movie' | 'tv';
  provider?: string;
  language?: '' | 'pt' | 'en';
  page?: number;
  size?: number;
  fetcher?: typeof fetch;
}): Promise<{ items: TorrentItem[]; total: number; providers: TorrentProviderStat[] }> {
  const {
    q = '',
    mediaType = '',
    provider = '',
    language = '',
    page = 1,
    size = 30,
    fetcher = fetch,
  } = options;

  const [all, counts] = await Promise.all([loadAllTorrents(fetcher), loadTorrentCounts(fetcher)]);
  const tokens = String(q || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const cleanProvider = provider.trim().toLowerCase();

  const filtered = all.filter((item) => {
    if (mediaType && item.item_type !== mediaType) return false;
    if (cleanProvider && item.provider_slug !== cleanProvider) return false;
    if (language === 'pt' && !isBrazilianTorrent(item)) return false;
    if (language === 'en' && isBrazilianTorrent(item)) return false;
    if (tokens.length > 0) {
      const hay = `${item.release_name} ${item.provider_label} ${item.imdb_id} ${item.tmdb_id}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (!tokens.every((tok) => hay.includes(tok))) return false;
    }
    return true;
  });

  const start = Math.max(0, (page - 1) * size);
  return {
    items: filtered.slice(start, start + size),
    total: filtered.length,
    providers: counts?.providers || [],
  };
}
