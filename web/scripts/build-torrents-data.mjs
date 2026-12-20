import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_SOURCE_URL = 'https://v1.betor.top/download-items/';
export const DEFAULT_CHUNK_SIZE = 6000;

const PROVIDER_LABELS = {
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

export function extractInfoHash(magnetUri, fallbackHash = '') {
  const m = String(magnetUri || '').match(/btih:([a-zA-Z0-9]{32,40})/i);
  const raw = m ? m[1] : String(fallbackHash || '').replace(/^urn:btih:/i, '').trim();
  if (/^[a-f0-9]{40}$/i.test(raw)) return raw.toLowerCase();
  if (/^[a-z2-7]{32}$/i.test(raw)) return base32ToHex(raw);
  return '';
}

export function extractImdbId(raw) {
  const m = String(raw || '').trim().match(/\b(tt\d{6,10})\b/i);
  return m ? m[1].toLowerCase() : '';
}

export function humanizeProvider(slug) {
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

function normalizeMediaType(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'movie' || clean === 'filme' || clean === 'film') return 'movie';
  if (clean === 'tv' || clean === 'series' || clean === 'serie' || clean === 'série' || clean === 'show') {
    return 'tv';
  }
  return '';
}

function extractDNFromMagnet(magnetUri) {
  if (!magnetUri) return '';
  try {
    const parsed = new URL(magnetUri);
    return (parsed.searchParams.get('dn') || '').trim();
  } catch {
    return '';
  }
}

function resolveSizeBytes(item) {
  const num = Number(item?.torrent_size || 0);
  if (Number.isFinite(num) && num > 0) return Math.round(num);
  const magnet = String(item?.magnet_uri || '');
  if (!magnet) return 0;
  try {
    const xl = Number.parseInt(new URL(magnet).searchParams.get('xl') || '0', 10);
    return Number.isFinite(xl) && xl > 0 ? xl : 0;
  } catch {
    return 0;
  }
}

function collectSeasons(item, mediaType, displayName) {
  const set = new Set();
  if (Array.isArray(item?.seasons)) {
    for (const s of item.seasons) {
      const n = Number(s);
      if (Number.isInteger(n) && n > 0 && n < 100) set.add(n);
    }
  }
  if (Array.isArray(item?.episodes)) {
    for (const ep of item.episodes) {
      const n = Number(ep?.season);
      if (Number.isInteger(n) && n > 0 && n < 100) set.add(n);
    }
  }
  const text = String(displayName || '');
  for (const m of text.matchAll(/\bS(\d{1,2})(?:E\d{1,3}|\b)/gi)) {
    const n = Number(m[1]);
    if (n > 0 && n < 100) set.add(n);
  }
  for (const m of text.matchAll(/\b(\d{1,2})[ªºa]?\s*Temporada\b|\bTemporada\s*(\d{1,2})\b/gi)) {
    const n = Number(m[1] || m[2]);
    if (n > 0 && n < 100) set.add(n);
  }
  if (mediaType === 'movie' && set.size > 0 && !/\bS\d{1,2}E\d{1,3}\b/i.test(text)) {
    // Keep movie empty unless explicit episode code
  }
  return Array.from(set).sort((a, b) => a - b);
}

function extractQualityTags(name) {
  const upper = String(name || '').toUpperCase();
  const tags = [];
  const add = (t) => {
    if (!tags.includes(t)) tags.push(t);
  };
  if (upper.includes('2160P') || /\b4K\b/.test(upper)) add('4K');
  else if (upper.includes('1080P')) add('1080p');
  else if (upper.includes('720P')) add('720p');
  else if (upper.includes('480P')) add('480p');

  if (upper.includes('WEB-DL') || upper.includes('WEBDL')) add('WEB-DL');
  else if (upper.includes('WEBRIP')) add('WEBRip');
  else if (upper.includes('BLURAY') || upper.includes('BLU-RAY')) add('BluRay');
  else if (upper.includes('HDCAM') || upper.includes('CAMRIP')) add('CAM');

  if (/\bHDR\b|HDR10/.test(upper)) add('HDR');
  if (upper.includes('DUAL')) add('DUAL');
  if (upper.includes('DUBLADO')) add('DUBLADO');
  if (upper.includes('LEGENDADO')) add('LEGENDADO');
  if (upper.includes('5.1')) add('5.1');
  if (upper.includes('X265') || upper.includes('H265') || upper.includes('HEVC')) add('x265');
  return tags;
}

function normalizeTimestamp(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  let candidate = str;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(candidate)) {
    candidate = candidate.replace(' ', 'T');
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(candidate)) {
    candidate += 'Z';
  }
  const ts = Date.parse(candidate);
  return Number.isNaN(ts) ? str : new Date(ts).toISOString();
}

async function fetchBeTorDump(source) {
  if (source && !source.startsWith('http://') && !source.startsWith('https://')) {
    const raw = await fs.readFile(source, 'utf8');
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : parsed.items || [];
    return {
      items,
      generatedAt: normalizeTimestamp(parsed.generated_at) || new Date().toISOString(),
    };
  }

  const url = source || DEFAULT_SOURCE_URL;
  const resp = await fetch(url, { signal: AbortSignal.timeout(45000) });
  if (!resp.ok) {
    throw new Error(`BeTor source ${url} failed with HTTP ${resp.status}`);
  }
  const body = await resp.json();
  if (Array.isArray(body)) {
    return { items: body, generatedAt: new Date().toISOString() };
  }
  if (Array.isArray(body.items)) {
    return {
      items: body.items,
      generatedAt: normalizeTimestamp(body.generated_at) || new Date().toISOString(),
    };
  }
  if (body.download_url) {
    const dumpResp = await fetch(body.download_url, { signal: AbortSignal.timeout(90000) });
    if (!dumpResp.ok) {
      throw new Error(`BeTor download_url failed with HTTP ${dumpResp.status}`);
    }
    const dump = await dumpResp.json();
    const items = Array.isArray(dump) ? dump : dump.items || [];
    return {
      items,
      generatedAt: normalizeTimestamp(body.generated_at || dump.generated_at) || new Date().toISOString(),
    };
  }
  throw new Error('BeTor response contained neither items nor download_url');
}

export async function buildTorrentsData(options = {}) {
  const outDir = path.resolve(options.outDir || path.resolve(__dirname, '../public/data'));
  const source = options.source ?? process.env.BETOR_SEARCH_DOWNLOAD_ITEMS_URL ?? DEFAULT_SOURCE_URL;
  const chunkSize = Math.max(1, Number(options.chunkSize || DEFAULT_CHUNK_SIZE) || DEFAULT_CHUNK_SIZE);

  const { items: rawItems, generatedAt } = await fetchBeTorDump(source);

  const dedupedByHash = new Map();
  const entries = [];

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const magnetURI = String(item.magnet_uri || '').trim();
    const displayName = String(
      item.torrent_name || item.magnet_dn || extractDNFromMagnet(magnetURI) || ''
    ).trim();
    if (!magnetURI && !displayName) continue;

    const infoHash = extractInfoHash(magnetURI, item.magnet_xt);
    let mediaType = normalizeMediaType(item.item_type);
    const seasons = collectSeasons(item, mediaType || 'movie', displayName);
    if (!mediaType) {
      mediaType = seasons.length > 0 || /\bS\d{1,2}E\d{1,3}\b/i.test(displayName) ? 'tv' : 'movie';
    }
    const tmdbID = String(item.tmdb_id || '').trim().replace(/\D/g, '');
    const imdbID = extractImdbId(item.imdb_id);
    const providerSlug = String(item.provider_slug || '').trim().toLowerCase();
    const languages = Array.isArray(item.languages)
      ? item.languages.map((l) => String(l || '').trim()).filter(Boolean)
      : [];
    const sizeBytes = resolveSizeBytes(item);
    const qualityTags = extractQualityTags(displayName);
    const insertedAt = normalizeTimestamp(item.inserted_at || item.updated_at || '');
    const sortTs = Date.parse(insertedAt) || 0;
    const providerURL = String(item.provider_url || '').trim();
    const numSeeds = Math.max(0, Number(item.torrent_num_seeds || 0) || 0);
    const numPeers = Math.max(0, Number(item.torrent_num_peers || 0) || 0);

    const record = {
      id: String(item.id || infoHash || ''),
      mediaType,
      tmdbID,
      imdbID,
      providerSlug,
      displayName,
      magnetURI,
      infoHash,
      languages,
      seasons,
      insertedAt,
      sortTs,
      sizeBytes,
      qualityTags,
      providerURL,
      numSeeds,
      numPeers,
    };

    if (infoHash && dedupedByHash.has(infoHash)) {
      const existing = dedupedByHash.get(infoHash);
      if (!existing.tmdbID && record.tmdbID) existing.tmdbID = record.tmdbID;
      if (!existing.imdbID && record.imdbID) existing.imdbID = record.imdbID;
      if (!existing.sizeBytes && record.sizeBytes) existing.sizeBytes = record.sizeBytes;
      if (record.numSeeds > existing.numSeeds) existing.numSeeds = record.numSeeds;
      if (record.numPeers > existing.numPeers) existing.numPeers = record.numPeers;
      if (record.languages.length > existing.languages.length) existing.languages = record.languages;
      if (record.seasons.length > existing.seasons.length) existing.seasons = record.seasons;
      continue;
    }

    if (infoHash) dedupedByHash.set(infoHash, record);
    entries.push(record);
  }

  entries.sort((a, b) => {
    if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
    return b.id.localeCompare(a.id);
  });

  const byTmdb = {};
  const byImdb = {};
  const providerCounts = new Map();
  let totalMovies = 0;
  let totalSeries = 0;
  const uniqueTitleKeys = new Set();

  for (const e of entries) {
    if (e.mediaType === 'tv') totalSeries++;
    else totalMovies++;

    if (e.tmdbID) {
      const key = `${e.mediaType}:${e.tmdbID}`;
      byTmdb[key] = (byTmdb[key] || 0) + 1;
      uniqueTitleKeys.add(key);
    }
    if (e.imdbID) {
      byImdb[e.imdbID] = (byImdb[e.imdbID] || 0) + 1;
      if (!e.tmdbID) uniqueTitleKeys.add(`${e.mediaType}:${e.imdbID}`);
    }
    if (e.providerSlug) {
      providerCounts.set(e.providerSlug, (providerCounts.get(e.providerSlug) || 0) + 1);
    }
  }

  const providers = Array.from(providerCounts.entries())
    .map(([slug, count]) => ({ slug, label: humanizeProvider(slug), count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)));

  const chunkCount = Math.max(1, Math.ceil(entries.length / chunkSize));

  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const countsPayload = {
    generated_at: generatedAt,
    total_torrents: entries.length,
    total_movies: totalMovies,
    total_series: totalSeries,
    unique_titles: uniqueTitleKeys.size,
    providers,
    byTmdb,
    byImdb,
  };

  const indexPayload = {
    generated_at: generatedAt,
    total_torrents: entries.length,
    total_movies: totalMovies,
    total_series: totalSeries,
    unique_titles: uniqueTitleKeys.size,
    chunk_count: chunkCount,
    chunk_size: chunkSize,
    providers,
  };

  await fs.writeFile(path.join(outDir, 'torrent-counts.json'), JSON.stringify(countsPayload));
  await fs.writeFile(path.join(outDir, 'torrents-index.json'), JSON.stringify(indexPayload));

  for (let c = 0; c < chunkCount; c++) {
    const slice = entries.slice(c * chunkSize, (c + 1) * chunkSize).map((e) => [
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
      e.numSeeds,
      e.numPeers,
    ]);
    await fs.writeFile(path.join(outDir, `torrents-${c}.json`), JSON.stringify(slice));
  }

  return {
    outDir,
    totalTorrents: entries.length,
    totalMovies,
    totalSeries,
    uniqueTitles: uniqueTitleKeys.size,
    chunkCount,
    providersCount: providers.length,
    generatedAt,
  };
}

function parseCLIArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) opts.outDir = argv[++i];
    else if (arg === '--source' && argv[i + 1]) opts.source = argv[++i];
    else if (arg === '--chunk-size' && argv[i + 1]) opts.chunkSize = Number(argv[++i]);
  }
  return opts;
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const cliOpts = parseCLIArgs(process.argv.slice(2));
  const res = await buildTorrentsData(cliOpts);
  console.log(
    `Generated torrent data in ${res.outDir}: ${res.totalTorrents} torrents (${res.totalMovies} movies, ${res.totalSeries} series, ${res.uniqueTitles} unique titles, ${res.chunkCount} chunks, ${res.providersCount} providers)`
  );
}
