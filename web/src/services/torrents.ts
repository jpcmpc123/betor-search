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
  source: 'betor' | 'torrentio' | 'micoleao' | 'eztv' | 'yts';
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

export type TorrentSortMode = 'best' | 'popularity_size' | 'seeds' | 'recent' | 'size_desc';

export interface SubtitleItem {
  id: string;
  url: string;
  lang: 'pt-BR' | 'pt';
  lang_label: string;
  filename: string;
  release_name: string;
  release_group: string;
  release_format: string;
  fps: string;
  season?: number;
  episode?: number;
}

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
  torrentio: 'Torrentio',
  micoleao: 'Mico-Leão Dublado',
  thepiratebay: 'ThePirateBay',
  '1337x': '1337x',
  torrentgalaxy: 'TorrentGalaxy',
  rarbg: 'RARBG',
  magnetdl: 'MagnetDL',
  ext: 'EXT',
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

function normalizeText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const BRAZILIAN_PROVIDERS = new Set([
  'comando-torrents',
  'bludv',
  'micoleao',
  'rede-torrent',
  'hdrtorrents',
  'starck-filmes',
  'lapumia',
  'vaca-torrent',
  'filme-torrent',
  'onde-baixa',
  'sem-torrent',
  'torrent-dos-filmes',
]);

const ANIME_TRACKERS = new Set(['nyaasi', 'nekobt', 'animetosho', 'subsplease', 'tokyotosho', 'tokyo-tosho']);

function isBrazilianProviderItem(item: Partial<Pick<TorrentItem, 'provider_slug' | 'source'>>): boolean {
  if (item.source === 'betor' || item.source === 'micoleao') return true;
  return BRAZILIAN_PROVIDERS.has((item.provider_slug || '').toLowerCase());
}

export function isExplicitBrazilianText(text: string): boolean {
  const raw = String(text || '');
  if (/🇧🇷/u.test(raw)) return true;
  // Accented "Dual Áudio" is distinctively Portuguese, unlike English "Dual Audio"
  if (/\bdual[\s._-]*áudio\b/i.test(raw)) return true;
  const norm = normalizeText(raw);
  return /\b(dublado|nacional|pt[\s._-]?br|ptbr|portugues|portuguese|brazil|brasil)\b/i.test(norm);
}

function hasSpanishLatinoOnly(text: string): boolean {
  if (isExplicitBrazilianText(text)) return false;
  return /\b(espanol|spanish|latino|castellano)\b/i.test(normalizeText(text));
}

function isForeignReleaseNoise(releaseName: string): boolean {
  const s = String(releaseName || '');
  if (/[\u0400-\u04FF]/.test(s)) return true; // Cyrillic (Russian/Ukrainian)
  if (isExplicitBrazilianText(s)) return false; // Keep multi-audio packs that explicitly include Portuguese/PT-BR
  return /\b(vostfr|truefrench|french|lektor\s*pl|polish|italian|ita|german|ger|hindi|tamil|telugu)\b/i.test(
    normalizeText(s),
  );
}

export function isBrazilianTorrent(
  item: Pick<TorrentItem, 'languages' | 'release_name'> & Partial<Pick<TorrentItem, 'provider_slug' | 'source'>>,
): boolean {
  if (isForeignReleaseNoise(item.release_name) || hasSpanishLatinoOnly(item.release_name)) return false;
  const langs = Array.isArray(item.languages) ? item.languages : [];
  for (const l of langs) {
    const low = normalizeText(String(l || ''));
    if (
      low === 'pt-sub' ||
      low === 'pt-multi' ||
      low.includes('pt-br') ||
      low === 'pt' ||
      low.startsWith('pt-') ||
      low.includes('portug')
    ) {
      return true;
    }
  }
  if (isBrazilianProviderItem(item)) return true;
  if (isExplicitBrazilianText(item.release_name)) return true;
  return /\blegendado\b/i.test(normalizeText(item.release_name || ''));
}

export function isDubbedOrDualTorrent(
  item: Pick<TorrentItem, 'languages' | 'release_name'> & Partial<Pick<TorrentItem, 'provider_slug' | 'source'>>,
): boolean {
  if (isForeignReleaseNoise(item.release_name) || hasSpanishLatinoOnly(item.release_name)) return false;
  const langs = (Array.isArray(item.languages) ? item.languages : []).map((l) => normalizeText(String(l || '')));
  const rawName = String(item.release_name || '');
  const normName = normalizeText(rawName);
  const hasExplicitBr = isExplicitBrazilianText(rawName);
  const hasLegOnly = /\blegendado\b/i.test(normName) && !/\b(dublado|nacional)\b/i.test(normName) && !/\bdual[\s._-]*áudio\b/i.test(rawName);
  if (hasLegOnly) return false;
  if (hasExplicitBr) return true;
  if (isBrazilianProviderItem(item)) return true;
  if (langs.some((l) => l === 'pt-br' || l === 'pt' || l.includes('portug'))) return true;
  return false;
}

function languageRankTier(item: Pick<TorrentItem, 'languages' | 'release_name' | 'provider_slug' | 'source'>): number {
  if (isForeignReleaseNoise(item.release_name) || hasSpanishLatinoOnly(item.release_name)) return 0;
  const langs = (Array.isArray(item.languages) ? item.languages : []).map((l) => normalizeText(String(l || '')));
  const isBrProv = isBrazilianProviderItem(item);
  if (isDubbedOrDualTorrent(item) && (isBrProv || isExplicitBrazilianText(item.release_name))) return 4;
  if (isDubbedOrDualTorrent(item)) return 3;
  if (langs.includes('pt-multi')) return 2;
  if (isBrazilianTorrent(item)) return 1;
  return 0;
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
      const normalized: TorrentItem = {
        ...item,
        info_hash: hash,
        languages: [...item.languages],
        quality_tags: [...item.quality_tags],
        seasons: [...item.seasons],
      };
      byHash.set(hash, normalized);
      out.push(normalized);
      continue;
    }
    if (existing.size_bytes <= 0 && item.size_bytes > 0) existing.size_bytes = item.size_bytes;
    if (item.num_seeds > existing.num_seeds) existing.num_seeds = item.num_seeds;
    if (item.num_peers > existing.num_peers) existing.num_peers = item.num_peers;
    if (!existing.imdb_id && item.imdb_id) existing.imdb_id = item.imdb_id;
    if (!existing.tmdb_id && item.tmdb_id) existing.tmdb_id = item.tmdb_id;
    if (!existing.inserted_at && item.inserted_at) existing.inserted_at = item.inserted_at;

    // Merge languages, quality tags, and seasons
    const langSet = new Set([...existing.languages, ...item.languages]);
    // Drop weaker tags when confirmed PT-BR audio is present from another source
    if (langSet.has('pt-BR')) {
      langSet.delete('pt-sub');
      langSet.delete('pt-multi');
    }
    existing.languages = Array.from(langSet);
    existing.quality_tags = Array.from(new Set([...existing.quality_tags, ...item.quality_tags]));
    existing.seasons = Array.from(new Set([...existing.seasons, ...item.seasons])).sort((a, b) => a - b);

    // Prefer richer metadata over sparse Mico-Leão entries
    const incomingRicher =
      existing.source === 'micoleao' &&
      item.source !== 'micoleao' &&
      (item.num_seeds > 0 || item.size_bytes > 0 || item.release_name.length > existing.release_name.length);
    if (incomingRicher) {
      existing.release_name = item.release_name;
      existing.provider_slug = item.provider_slug;
      existing.provider_label = item.provider_label;
      existing.source = item.source;
    }
  }

  return out;
}

export function computePopularitySizeScore(
  item: Pick<TorrentItem, 'num_seeds' | 'size_bytes'>,
): number {
  const seeds = Math.max(0, Number(item.num_seeds || 0));
  const sizeMB = Math.max(0, Number(item.size_bytes || 0)) / (1024 * 1024);
  // Log-scale blend of popularity (seeds) and file size; slightly favors larger files when seeded.
  return Math.log10(seeds + 1) * 1.0 + Math.log10(sizeMB + 1) * 1.2;
}

function compareByPopularityAndSize(a: TorrentItem, b: TorrentItem): number {
  const aLive = a.num_seeds > 0 ? 1 : 0;
  const bLive = b.num_seeds > 0 ? 1 : 0;
  if (bLive !== aLive) return bLive - aLive;
  const dScore = computePopularitySizeScore(b) - computePopularitySizeScore(a);
  if (Math.abs(dScore) > 1e-6) return dScore;
  if (b.num_seeds !== a.num_seeds) return b.num_seeds - a.num_seeds;
  return b.size_bytes - a.size_bytes;
}

export function sortTorrents(items: TorrentItem[], mode: TorrentSortMode = 'best'): TorrentItem[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (mode === 'popularity_size') {
      const cmp = compareByPopularityAndSize(a, b);
      if (cmp !== 0) return cmp;
      const dTier = languageRankTier(b) - languageRankTier(a);
      if (dTier !== 0) return dTier;
      return (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
    }
    if (mode === 'seeds') {
      if (b.num_seeds !== a.num_seeds) return b.num_seeds - a.num_seeds;
      if (b.size_bytes !== a.size_bytes) return b.size_bytes - a.size_bytes;
      const dTier = languageRankTier(b) - languageRankTier(a);
      if (dTier !== 0) return dTier;
      return (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
    }
    if (mode === 'recent') {
      const dt = (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
      if (dt !== 0) return dt;
      return compareByPopularityAndSize(a, b);
    }
    if (mode === 'size_desc') {
      if (b.size_bytes !== a.size_bytes) return b.size_bytes - a.size_bytes;
      if (b.num_seeds !== a.num_seeds) return b.num_seeds - a.num_seeds;
      return languageRankTier(b) - languageRankTier(a);
    }
    // 'best': Dublado/Dual PT-BR > Legendado PT-BR > Internacional; dentro de cada faixa, maior população + maior tamanho
    const dTier = languageRankTier(b) - languageRankTier(a);
    if (dTier !== 0) return dTier;
    const cmp = compareByPopularityAndSize(a, b);
    if (cmp !== 0) return cmp;
    return (Date.parse(b.inserted_at) || 0) - (Date.parse(a.inserted_at) || 0);
  });
  return copy;
}

export function parseSizeToBytes(raw: string): number {
  const m = String(raw || '').trim().match(/([\d.,]+)\s*(TB|GB|MB|KB|B)\b/i);
  if (!m) return 0;
  const num = Number.parseFloat(m[1].replace(',', '.'));
  if (!Number.isFinite(num) || num <= 0) return 0;
  const unit = m[2].toUpperCase();
  const mult: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
  };
  return Math.round(num * (mult[unit] || 1));
}

export function normalizeTrackerSlug(raw: string): string {
  const norm = normalizeText(raw).trim();
  if (norm.includes('comando')) return 'comando-torrents';
  if (norm.includes('bludv')) return 'bludv';
  if (norm.includes('mico')) return 'micoleao';
  if (norm.includes('rede')) return 'rede-torrent';
  if (norm.includes('hdr')) return 'hdrtorrents';
  if (norm.includes('starck')) return 'starck-filmes';
  if (norm.includes('lapumia')) return 'lapumia';
  if (norm.includes('vaca')) return 'vaca-torrent';
  if (norm.includes('piratebay') || norm === 'tpb') return 'thepiratebay';
  if (norm.includes('1337')) return '1337x';
  if (norm.includes('galaxy')) return 'torrentgalaxy';
  if (norm.includes('rarbg')) return 'rarbg';
  if (norm.includes('magnetdl')) return 'magnetdl';
  if (norm.includes('eztv')) return 'eztv';
  if (norm.includes('yts')) return 'yts';
  if (norm === 'ext') return 'ext';
  return norm.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'torrentio';
}

function extractSeasonsFromText(text: string): number[] {
  const set = new Set<number>();
  const sMatches = String(text || '').matchAll(/\bS(\d{1,2})(?:E\d{1,3})?\b/gi);
  for (const m of sMatches) {
    const n = Number.parseInt(m[1], 10);
    if (n > 0 && n < 100) set.add(n);
  }
  const ptMatches = normalizeText(text).matchAll(/\b(\d{1,2})\s*(?:a|o|ª|°)?\s*(?:temporada|season)\b/gi);
  for (const m of ptMatches) {
    const n = Number.parseInt(m[1], 10);
    if (n > 0 && n < 100) set.add(n);
  }
  const enMatches = normalizeText(text).matchAll(/\bseason\s*(\d{1,2})\b/gi);
  for (const m of enMatches) {
    const n = Number.parseInt(m[1], 10);
    if (n > 0 && n < 100) set.add(n);
  }
  return Array.from(set).sort((a, b) => a - b);
}

function extractQualityTagsFromName(name: string): string[] {
  const tags: string[] = [];
  const upper = normalizeText(name).toUpperCase();
  if (upper.includes('2160P') || /\b4K\b/.test(upper)) tags.push('4K');
  else if (upper.includes('1080P')) tags.push('1080p');
  else if (upper.includes('720P')) tags.push('720p');
  if (/\b(HDR|DV|DOLBY\s*VISION)\b/.test(upper)) tags.push('HDR');
  if (upper.includes('WEB-DL') || upper.includes('WEBDL')) tags.push('WEB-DL');
  else if (upper.includes('WEBRIP')) tags.push('WEBRip');
  else if (upper.includes('BLURAY') || upper.includes('BLU-RAY') || upper.includes('BDRIP')) tags.push('BluRay');
  if (upper.includes('DUAL')) tags.push('DUAL');
  if (upper.includes('DUBLADO')) tags.push('DUBLADO');
  if (upper.includes('X265') || upper.includes('H265') || upper.includes('HEVC')) tags.push('x265');
  return tags;
}

export function parseTorrentioStream(
  stream: Record<string, unknown>,
  mediaType: 'movie' | 'tv',
  imdbId: string,
  defaultSeason?: number,
): TorrentItem | null {
  const hash = extractInfoHash('', String(stream.infoHash || ''));
  if (!hash) return null;

  const rawTitle = String(stream.title || '').trim();
  const rawName = String(stream.name || '').trim();
  const lines = rawTitle
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const metaIdx = lines.findIndex((l) => /[👤💾⚙]/u.test(l));
  const titleLines = metaIdx >= 0 ? lines.slice(0, metaIdx) : lines;
  const metaLine = metaIdx >= 0 ? lines[metaIdx] : '';

  const seedMatch = metaLine.match(/👤\s*(\d+)/u);
  const sizeMatch = metaLine.match(/💾\s*([\d.,]+\s*(?:TB|GB|MB|KB|B))/iu);
  const providerMatch = metaLine.match(/⚙️?\s*([^\n|]+)/u);

  const packName = titleLines[0] || '';
  const fileName = titleLines[1] || '';
  let releaseName = packName || rawName || hash;
  if (mediaType === 'movie' && fileName && fileName.length >= 15) {
    releaseName = fileName;
  }

  const rawProvider = providerMatch ? providerMatch[1].trim() : 'Torrentio';
  const providerSlug = normalizeTrackerSlug(rawProvider);
  const providerLabel = PROVIDER_LABELS[providerSlug] || rawProvider;

  const fullNorm = normalizeText(`${rawName} ${rawTitle}`);
  const isForeignNoise = isForeignReleaseNoise(rawTitle);
  const hasSpanishLatino = hasSpanishLatinoOnly(rawTitle);
  const hasExplicitBrFlag = /🇧🇷/u.test(rawTitle);
  const hasPtFlag = /🇵🇹/u.test(rawTitle);
  const hasEnFlag = /(?:🇬🇧|🇺🇸)/u.test(rawTitle);
  const hasEsFlag = /🇪🇸/u.test(rawTitle);
  const hasJaFlag = /🇯🇵/u.test(rawTitle);
  const flagCount = (rawTitle.match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) || []).length;
  const hasMultiSubs = /\bmulti[\s._-]*subs?\b/i.test(fullNorm);
  const hasMultiAudio = /\bmulti[\s._-]*audio\b|\bmulti\b(?![\s._-]*subs?\b)/i.test(fullNorm);
  const hasExplicitBrWords = isExplicitBrazilianText(rawTitle);
  const hasLegOnly =
    /\blegendado\b/i.test(fullNorm) &&
    !/\b(dublado|nacional)\b/i.test(fullNorm) &&
    !/\bdual[\s._-]*áudio\b/i.test(rawTitle);
  const isBrProvider = BRAZILIAN_PROVIDERS.has(providerSlug);
  const isAnimeTracker = ANIME_TRACKERS.has(providerSlug);

  const languages: string[] = [];
  if (isBrProvider && !isForeignNoise) {
    languages.push(hasLegOnly ? 'pt-sub' : 'pt-BR');
  } else if ((hasExplicitBrWords || hasExplicitBrFlag) && !isForeignNoise && !hasSpanishLatino) {
    languages.push(hasLegOnly ? 'pt-sub' : 'pt-BR');
  } else if (hasLegOnly && !isForeignNoise) {
    languages.push('pt-sub');
  } else if (hasPtFlag && !isForeignNoise && !hasSpanishLatino) {
    if (hasMultiAudio) {
      languages.push('pt-multi');
    } else if (hasMultiSubs || isAnimeTracker) {
      languages.push('pt-sub');
    } else if (flagCount >= 2) {
      languages.push('pt-multi');
    } else {
      languages.push('pt-sub');
    }
  }
  if (hasEnFlag || /\b(dual|multi)\b/i.test(fullNorm)) {
    languages.push('en');
  }
  if (hasEsFlag || hasSpanishLatino) languages.push('es');
  if (hasJaFlag || (isAnimeTracker && /\bdual\b/i.test(fullNorm))) languages.push('ja');
  if (languages.length === 0) languages.push('en');

  const seasonSet = new Set(extractSeasonsFromText(`${packName} ${fileName}`));
  if (mediaType === 'tv' && defaultSeason && defaultSeason > 0) {
    seasonSet.add(defaultSeason);
  }

  let magnet = buildMagnetUri(hash, releaseName);
  if (Array.isArray(stream.sources)) {
    for (const s of stream.sources) {
      const str = String(s || '').trim();
      if (str.startsWith('tracker:')) {
        const tr = str.slice('tracker:'.length).trim();
        if (tr && !magnet.includes(encodeURIComponent(tr))) {
          magnet += `&tr=${encodeURIComponent(tr)}`;
        }
      }
    }
  }

  return {
    id: `torrentio:${hash}`,
    item_type: mediaType,
    tmdb_id: '',
    imdb_id: String(imdbId || '').toLowerCase(),
    provider_slug: providerSlug,
    provider_label: providerLabel,
    provider_url: '',
    release_name: releaseName,
    magnet_uri: magnet,
    info_hash: hash,
    languages: Array.from(new Set(languages)),
    seasons: Array.from(seasonSet).sort((a, b) => a - b),
    inserted_at: '',
    size_bytes: sizeMatch ? parseSizeToBytes(sizeMatch[1]) : 0,
    quality_tags: extractQualityTagsFromName(`${rawName} ${rawTitle}`),
    num_seeds: seedMatch ? Number.parseInt(seedMatch[1], 10) : 0,
    num_peers: 0,
    source: 'torrentio',
  };
}

export function parseMicoLeaoStream(
  stream: Record<string, unknown>,
  mediaType: 'movie' | 'tv',
  imdbId: string,
  title: string,
): TorrentItem | null {
  const hash = extractInfoHash('', String(stream.infoHash || ''));
  if (!hash) return null;

  const streamTitle = String(stream.title || '').trim();
  const normStream = normalizeText(streamTitle);
  const normMovieTitle = normalizeText(title);
  const releaseName =
    streamTitle && (!normMovieTitle || !normStream.includes(normMovieTitle))
      ? `${title} — ${streamTitle}`
      : streamTitle || title || hash;

  const languages = normStream.includes('dual') ? ['pt-BR', 'en'] : ['pt-BR'];
  let magnet = buildMagnetUri(hash, releaseName);
  if (Array.isArray(stream.sources)) {
    for (const s of stream.sources) {
      const str = String(s || '').trim();
      const tr = str.startsWith('tracker:') ? str.slice('tracker:'.length).trim() : str;
      if ((tr.startsWith('udp://') || tr.startsWith('http://') || tr.startsWith('https://')) && !magnet.includes(encodeURIComponent(tr))) {
        magnet += `&tr=${encodeURIComponent(tr)}`;
      }
    }
  }

  return {
    id: `micoleao:${hash}`,
    item_type: mediaType,
    tmdb_id: '',
    imdb_id: String(imdbId || '').toLowerCase(),
    provider_slug: 'micoleao',
    provider_label: 'Mico-Leão Dublado',
    provider_url: '',
    release_name: releaseName,
    magnet_uri: magnet,
    info_hash: hash,
    languages,
    seasons: extractSeasonsFromText(releaseName),
    inserted_at: '',
    size_bytes: 0,
    quality_tags: extractQualityTagsFromName(releaseName),
    num_seeds: 0,
    num_peers: 0,
    source: 'micoleao',
  };
}

// ===== In-Memory Singleton Stores =====
let cachedCounts: TorrentCountsIndex | null = null;
let countsPromise: Promise<TorrentCountsIndex | null> | null = null;
const countsListeners = new Set<() => void>();

let allTorrentsPromise: Promise<TorrentItem[]> | null = null;
const externalCache = new Map<string, TorrentItem[]>();
const subtitleCache = new Map<string, SubtitleItem[]>();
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

async function fetchJsonWithTimeout<T>(
  url: string,
  fetcher: typeof fetch,
  timeoutMs = 7000,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetcher(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export async function fetchExternalTorrentsByImdb(
  mediaType: 'movie' | 'tv',
  imdbId: string,
  title: string,
  fetcher: typeof fetch = fetch,
  numberOfSeasons?: number,
): Promise<TorrentItem[]> {
  const cleanImdb = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d+$/.test(cleanImdb)) return [];
  const seasonCount = mediaType === 'tv' ? Math.min(Math.max(Number(numberOfSeasons || 1), 1), 8) : 0;
  const cacheKey = `${mediaType}:${cleanImdb}:${seasonCount}`;
  if (fetcher === fetch && externalCache.has(cacheKey)) {
    return externalCache.get(cacheKey)!;
  }

  const collected: TorrentItem[] = [];

  if (mediaType === 'tv') {
    const digits = cleanImdb.slice(2);
    const seasonNumbers = Array.from({ length: seasonCount }, (_, i) => i + 1);

    const torrentioBrPromises = seasonNumbers.map(async (s) => {
      const data = await fetchJsonWithTimeout<{ streams?: Record<string, unknown>[] }>(
        `https://torrentio.strem.fun/providers=comando,bludv,micoleaodublado/stream/series/${encodeURIComponent(cleanImdb)}:${s}:1.json`,
        fetcher,
      );
      const rawStreams = Array.isArray(data?.streams) ? data.streams : [];
      return rawStreams
        .map((st) => parseTorrentioStream(st, 'tv', cleanImdb, s))
        .filter((x): x is TorrentItem => x !== null);
    });

    const torrentioPromises = seasonNumbers.map(async (s) => {
      const data = await fetchJsonWithTimeout<{ streams?: Record<string, unknown>[] }>(
        `https://torrentio.strem.fun/language=portuguese/stream/series/${encodeURIComponent(cleanImdb)}:${s}:1.json`,
        fetcher,
      );
      const rawStreams = Array.isArray(data?.streams) ? data.streams : [];
      const parsed = rawStreams
        .map((st) => parseTorrentioStream(st, 'tv', cleanImdb, s))
        .filter((x): x is TorrentItem => x !== null);
      const br = parsed
        .filter((x) => isBrazilianTorrent(x))
        .sort((a, b) => languageRankTier(b) - languageRankTier(a) || compareByPopularityAndSize(a, b))
        .slice(0, 15);
      const intl = parsed.filter((x) => !isBrazilianTorrent(x)).sort(compareByPopularityAndSize).slice(0, 8);
      return [...br, ...intl];
    });

    const eztvPromise = (async () => {
      const data = await fetchJsonWithTimeout<{ torrents?: Record<string, unknown>[] }>(
        `https://eztvx.to/api/get-torrents?imdb_id=${encodeURIComponent(digits)}&limit=50`,
        fetcher,
      );
      const out: TorrentItem[] = [];
      for (const row of Array.isArray(data?.torrents) ? data.torrents : []) {
        const name = String(row.title || row.filename || '').trim();
        const magnet = String(row.magnet_url || '').trim() || buildMagnetUri(String(row.hash || ''), name);
        if (!name || !magnet) continue;
        const hash = extractInfoHash(magnet, String(row.hash || ''));
        const s = Number.parseInt(String(row.season || ''), 10);
        const seasons = Number.isFinite(s) && s > 0 ? [s] : [];
        const dateUnix = Number(row.date_released_unix || 0);
        out.push({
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
      return out;
    })();

    const results = await Promise.allSettled([...torrentioBrPromises, ...torrentioPromises, eztvPromise]);
    for (const res of results) {
      if (res.status === 'fulfilled') collected.push(...res.value);
    }
  } else {
    const torrentioBrPromise = (async () => {
      const data = await fetchJsonWithTimeout<{ streams?: Record<string, unknown>[] }>(
        `https://torrentio.strem.fun/providers=comando,bludv,micoleaodublado/stream/movie/${encodeURIComponent(cleanImdb)}.json`,
        fetcher,
      );
      const rawStreams = Array.isArray(data?.streams) ? data.streams : [];
      return rawStreams
        .map((st) => parseTorrentioStream(st, 'movie', cleanImdb))
        .filter((x): x is TorrentItem => x !== null);
    })();

    const torrentioPromise = (async () => {
      const data = await fetchJsonWithTimeout<{ streams?: Record<string, unknown>[] }>(
        `https://torrentio.strem.fun/language=portuguese/stream/movie/${encodeURIComponent(cleanImdb)}.json`,
        fetcher,
      );
      const rawStreams = Array.isArray(data?.streams) ? data.streams : [];
      const parsed = rawStreams
        .map((st) => parseTorrentioStream(st, 'movie', cleanImdb))
        .filter((x): x is TorrentItem => x !== null);
      const br = parsed
        .filter((x) => isBrazilianTorrent(x))
        .sort((a, b) => languageRankTier(b) - languageRankTier(a) || compareByPopularityAndSize(a, b))
        .slice(0, 30);
      const intl = parsed.filter((x) => !isBrazilianTorrent(x)).sort(compareByPopularityAndSize).slice(0, 15);
      return [...br, ...intl];
    })();

    const micoPromise = (async () => {
      const data = await fetchJsonWithTimeout<{ streams?: Record<string, unknown>[] }>(
        `https://27a5b2bfe3c0-stremio-brazilian-addon.baby-beamup.club/stream/movie/${encodeURIComponent(cleanImdb)}.json`,
        fetcher,
      );
      const rawStreams = Array.isArray(data?.streams) ? data.streams : [];
      return rawStreams
        .map((st) => parseMicoLeaoStream(st, 'movie', cleanImdb, title))
        .filter((x): x is TorrentItem => x !== null);
    })();

    const ytsPromise = (async () => {
      const data = await fetchJsonWithTimeout<{ data?: { movies?: Record<string, unknown>[] } }>(
        `https://yts.pw/api/v2/list_movies.json?query_term=${encodeURIComponent(cleanImdb)}`,
        fetcher,
      );
      const out: TorrentItem[] = [];
      const movies = Array.isArray(data?.data?.movies) ? data.data.movies : [];
      for (const m of movies) {
        const torrents = Array.isArray(m.torrents) ? (m.torrents as Record<string, unknown>[]) : [];
        for (const t of torrents) {
          const hash = extractInfoHash('', String(t.hash || ''));
          if (!hash) continue;
          const rel = [m.title || title, m.year || '', t.quality || '', t.type || '', 'YTS']
            .filter(Boolean)
            .join(' ');
          out.push({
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
      return out;
    })();

    const results = await Promise.allSettled([torrentioBrPromise, torrentioPromise, micoPromise, ytsPromise]);
    for (const res of results) {
      if (res.status === 'fulfilled') collected.push(...res.value);
    }
  }

  const deduped = dedupeTorrents(collected);
  if (fetcher === fetch) {
    externalCache.set(cacheKey, deduped);
  }
  return deduped;
}

export async function getTorrentsForTitle(params: {
  mediaType: 'movie' | 'tv';
  tmdbId: string;
  imdbId?: string | null;
  title: string;
  numberOfSeasons?: number;
  fetcher?: typeof fetch;
  enableExternalFallback?: boolean;
}): Promise<TorrentItem[]> {
  const { mediaType, tmdbId, imdbId, title, numberOfSeasons, fetcher = fetch } = params;
  const externalEnabled = params.enableExternalFallback ?? (fetcher === fetch);
  const cleanTmdb = String(tmdbId || '').trim();
  const cleanImdb = String(imdbId || '').trim().toLowerCase();

  const [allLocal, extItems] = await Promise.all([
    loadAllTorrents(fetcher),
    externalEnabled && cleanImdb
      ? fetchExternalTorrentsByImdb(mediaType, cleanImdb, title, fetcher, numberOfSeasons)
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

export function parseOpenSubtitlesResponse(rawSubs: unknown[]): SubtitleItem[] {
  if (!Array.isArray(rawSubs)) return [];
  const seenUrls = new Set<string>();
  const out: SubtitleItem[] = [];

  for (const row of rawSubs) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const rawLang = String(r.lang || '').trim().toLowerCase();
    const isPtBr = rawLang === 'pob' || rawLang === 'pt-br' || rawLang === 'pb';
    const isPt = rawLang === 'por' || rawLang === 'pt' || rawLang === 'pt-pt';
    if (!isPtBr && !isPt) continue;

    const url = String(r.url || '').trim();
    if (!url.startsWith('https://') || seenUrls.has(url)) continue;
    seenUrls.add(url);

    const filename = String(r.subtitleFileName || r.movieReleaseName || 'legenda.srt').trim();
    const releaseName = String(r.movieReleaseName || filename).trim();
    const releaseGroup = String(r.releaseGroup || '').trim();
    const releaseFormat = String(r.releaseFormat || '').trim();
    const fpsMilli = Number(r.fpsMilli || 0);
    const fps = fpsMilli > 0 ? (fpsMilli / 1000).toFixed(3).replace(/\.?0+$/, '') : '';
    const season = Number(r.season || 0);
    const episode = Number(r.episode || 0);

    out.push({
      id: String(r.id || url),
      url,
      lang: isPtBr ? 'pt-BR' : 'pt',
      lang_label: isPtBr ? 'PT-BR' : 'PT-PT',
      filename,
      release_name: releaseName,
      release_group: releaseGroup,
      release_format: releaseFormat,
      fps,
      season: season > 0 ? season : undefined,
      episode: episode > 0 ? episode : undefined,
    });
  }

  // Prioritize PT-BR (pob) over PT-PT (por), keeping releases with group info first
  out.sort((a, b) => {
    const dLang = (b.lang === 'pt-BR' ? 1 : 0) - (a.lang === 'pt-BR' ? 1 : 0);
    if (dLang !== 0) return dLang;
    const dGrp = (b.release_group ? 1 : 0) - (a.release_group ? 1 : 0);
    if (dGrp !== 0) return dGrp;
    return a.release_name.localeCompare(b.release_name);
  });

  return out;
}

export async function fetchPortugueseSubtitles(params: {
  mediaType: 'movie' | 'tv';
  imdbId?: string | null;
  season?: number;
  episode?: number;
  fetcher?: typeof fetch;
}): Promise<SubtitleItem[]> {
  const { mediaType, imdbId, season = 1, episode = 1, fetcher = fetch } = params;
  const cleanImdb = String(imdbId || '').trim().toLowerCase();
  if (!/^tt\d+$/.test(cleanImdb)) return [];

  const s = Math.max(1, Math.floor(Number(season || 1)));
  const e = Math.max(1, Math.floor(Number(episode || 1)));
  const cacheKey = mediaType === 'tv' ? `tv:${cleanImdb}:${s}:${e}` : `movie:${cleanImdb}`;
  if (fetcher === fetch && subtitleCache.has(cacheKey)) {
    return subtitleCache.get(cacheKey)!;
  }

  const endpoint =
    mediaType === 'tv'
      ? `https://opensubtitles-v3.strem.io/subtitles/series/${encodeURIComponent(cleanImdb)}:${s}:${e}.json`
      : `https://opensubtitles-v3.strem.io/subtitles/movie/${encodeURIComponent(cleanImdb)}.json`;

  const data = await fetchJsonWithTimeout<{ subtitles?: unknown[] }>(endpoint, fetcher, 7000);
  const parsed = parseOpenSubtitlesResponse(Array.isArray(data?.subtitles) ? data.subtitles : []);
  if (fetcher === fetch) {
    subtitleCache.set(cacheKey, parsed);
  }
  return parsed;
}

