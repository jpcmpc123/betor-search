export const POSTER_BASE_URL = 'https://image.tmdb.org/t/p/w500';
export const POSTER_CARD_BASE_URL = 'https://image.tmdb.org/t/p/w342';
export const POSTER_THUMB_BASE_URL = 'https://image.tmdb.org/t/p/w185';
export const BACKDROP_BASE_URL = 'https://image.tmdb.org/t/p/w1280';
export const PROFILE_BASE_URL = 'https://image.tmdb.org/t/p/w185';
export const LOGO_BASE_URL = 'https://image.tmdb.org/t/p/w92';

export function normalizeMediaType(mediaType) {
  const clean = String(mediaType ?? '').trim().toLowerCase();
  if (clean === 'movie' || clean === 'movies' || clean === 'filme' || clean === 'filmes') {
    return 'movie';
  }
  if (clean === 'tv' || clean === 'series' || clean === 'serie' || clean === 'séries' || clean === 'série' || clean === 'anime' || clean === 'show') {
    return 'tv';
  }
  return '';
}

export function inferMediaType(raw, displayName = '') {
  const direct = normalizeMediaType(raw?.item_type);
  if (direct) return direct;
  if (Array.isArray(raw?.seasons) && raw.seasons.length > 0) return 'tv';
  if (Array.isArray(raw?.episodes) && raw.episodes.length > 0) return 'tv';
  const name = String(displayName || raw?.torrent_name || raw?.magnet_dn || '');
  if (/\bS\d{1,2}(?:E\d{1,3}|\b)|\b\d{1,2}ª\s*Temporada|\bTemporada\s*\d+|\bEpis[oó]dio\s*\d+/i.test(name)) {
    return 'tv';
  }
  if (String(raw?.tmdb_id || '').trim()) {
    return 'movie';
  }
  return '';
}

export function isNumericId(id) {
  return typeof id === 'string' && /^[0-9]+$/.test(id.trim());
}

export function buildImageUrl(prefix, imagePath) {
  const trimmed = String(imagePath ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  return prefix + (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
}

export function toImageSize(url, size = 'w342') {
  const s = String(url ?? '').trim();
  if (!s) return '';
  return s.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/.*)$/, `$1${size}$2`);
}

export function extractYear(dateStr) {
  const s = String(dateStr ?? '').trim();
  return s.length >= 4 ? s.slice(0, 4) : '';
}

export function getTodayISODate(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function isReleasedDate(dateStr, now = new Date()) {
  const s = String(dateStr ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return s <= getTodayISODate(now);
}

export function isUnreleasedStatus(status) {
  const clean = String(status ?? '').trim().toLowerCase();
  return (
    clean === 'rumored' ||
    clean === 'planned' ||
    clean === 'in production' ||
    clean === 'post production'
  );
}

export function humanizeProvider(slug) {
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
    'vaca-torrent': 'Vaca Torrent',
    'filme-torrent': 'Filme Torrent',
    'torrent-indexer': 'Torrent Indexer',
    nyaa: 'Nyaa (Animes)',
    eztv: 'EZTV',
    yts: 'YTS',
    apibay: 'The Pirate Bay',
    dfindexer: 'DF Indexer',
    torrentclaw: 'TorrentClaw',
  };
  if (clean in known) return known[clean];
  return (
    clean
      .split(/[-_]+/)
      .filter(Boolean)
      .map((p) => p[0].toUpperCase() + p.slice(1))
      .join(' ') || slug
  );
}

export const DEFAULT_PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://exodus.desync.com:6969/announce',
];

export function buildMagnetUri(infoHash, displayName = '', trackers = DEFAULT_PUBLIC_TRACKERS) {
  const cleanHash = String(infoHash ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$|^[a-z2-7]{32}$/i.test(cleanHash)) return '';
  const parts = [`magnet:?xt=urn:btih:${cleanHash}`];
  const dn = String(displayName ?? '').trim();
  if (dn) parts.push(`dn=${encodeURIComponent(dn)}`);
  const seen = new Set();
  for (const tr of trackers || []) {
    const cleanTr = String(tr ?? '').trim();
    if (!cleanTr || seen.has(cleanTr)) continue;
    seen.add(cleanTr);
    parts.push(`tr=${encodeURIComponent(cleanTr)}`);
  }
  return parts.join('&');
}

export function extractImdbId(raw) {
  const match = String(raw ?? '').match(/tt\d{4,10}/i);
  return match ? match[0].toLowerCase() : '';
}

export function parseHumanSize(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  const str = String(raw ?? '').trim();
  if (!str) return 0;
  const match = str.match(/^(\d+(?:[.,]\d+)?)\s*(b|bytes?|kb|kib|mb|mib|gb|gib|tb|tib)$/i);
  if (!match) return 0;
  const value = Number.parseFloat(match[1].replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return 0;
  const unit = match[2].toLowerCase();
  let multiplier = 1;
  if (unit.startsWith('k')) multiplier = 1024;
  else if (unit.startsWith('m')) multiplier = 1024 ** 2;
  else if (unit.startsWith('g')) multiplier = 1024 ** 3;
  else if (unit.startsWith('t')) multiplier = 1024 ** 4;
  return Math.round(value * multiplier);
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32ToHex(b32) {
  const clean = String(b32 ?? '').trim().replace(/=+$/, '').toUpperCase();
  if (!/^[A-Z2-7]{32}$/.test(clean)) return '';
  let bits = 0;
  let value = 0;
  let hex = '';
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) return '';
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((value >>> bits) & 0xff).toString(16).padStart(2, '0');
    }
  }
  return hex.length === 40 ? hex.toLowerCase() : '';
}

function normalizeHashCandidate(candidate) {
  let clean = String(candidate ?? '').trim();
  if (!clean) return '';
  const urnIdx = clean.toLowerCase().lastIndexOf('urn:btih:');
  if (urnIdx !== -1) {
    clean = clean.slice(urnIdx + 'urn:btih:'.length);
  }
  clean = clean.split('&')[0].trim();
  if (/^[0-9a-fA-F]{40}$/.test(clean)) {
    return clean.toLowerCase();
  }
  if (/^[A-Za-z2-7]{32}$/.test(clean)) {
    return base32ToHex(clean);
  }
  return '';
}

export function extractInfoHash(magnetOrItem, fallbackHash = '') {
  if (magnetOrItem && typeof magnetOrItem === 'object') {
    const direct =
      normalizeHashCandidate(magnetOrItem.info_hash) ||
      normalizeHashCandidate(magnetOrItem._info_hash) ||
      normalizeHashCandidate(magnetOrItem.magnet_xt) ||
      normalizeHashCandidate(fallbackHash);
    if (direct) return direct;
    const magnet = String(magnetOrItem.magnet_uri || magnetOrItem.magnet_link || '');
    return extractInfoHash(magnet, '');
  }

  const fromFallback = normalizeHashCandidate(fallbackHash);
  if (fromFallback) return fromFallback;

  const str = String(magnetOrItem ?? '').trim();
  if (!str) return '';
  const direct = normalizeHashCandidate(str);
  if (direct) return direct;

  const btihMatch = str.match(/xt=urn:btih:([^&\s]+)/i);
  if (btihMatch) {
    return normalizeHashCandidate(decodeURIComponentSafe(btihMatch[1]));
  }
  return '';
}

function decodeURIComponentSafe(val) {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

export function extractProviderSlugFromUrl(detailsUrl) {
  const raw = String(detailsUrl ?? '').trim();
  if (!raw) return 'torrent-indexer';
  let host = '';
  try {
    host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    host = raw.toLowerCase();
  }
  if (!host) return 'torrent-indexer';
  if (host.includes('comando')) return 'comando-torrents';
  if (host.includes('bludv')) return 'bludv';
  if (host.includes('torrentdosfilmes') || host.includes('torrent-dos-filmes')) return 'torrent-dos-filmes';
  if (host.includes('redetorrent') || host.includes('rede-torrent')) return 'rede-torrent';
  if (host.includes('vacatorrent')) return 'vaca-torrent';
  if (host.includes('starckfilmes') || host.includes('starck-filmes')) return 'starck-filmes';
  if (host.includes('filmetorrent') || host.includes('filmestorrent') || host.includes('filme-torrent')) {
    return 'filme-torrent';
  }
  if (host.includes('lapumia')) return 'lapumia';
  if (host.includes('ondebaixa')) return 'onde-baixa';
  if (host.includes('hdrtorrent')) return 'hdrtorrents';
  if (host.includes('semtorrent')) return 'sem-torrent';
  return 'torrent-indexer';
}

const AUDIO_LANGUAGE_MAP = [
  ['portugues', 'pt-BR'],
  ['brazilian', 'pt-BR'],
  ['pt-br', 'pt-BR'],
  ['dublado', 'pt-BR'],
  ['nacional', 'pt-BR'],
  ['ingles', 'en'],
  ['english', 'en'],
  ['eng', 'en'],
  ['espanhol', 'es'],
  ['spanish', 'es'],
  ['spa', 'es'],
  ['frances', 'fr'],
  ['french', 'fr'],
  ['fra', 'fr'],
  ['alemao', 'de'],
  ['german', 'de'],
  ['deu', 'de'],
  ['italiano', 'it'],
  ['italian', 'it'],
  ['ita', 'it'],
  ['japones', 'ja'],
  ['japanese', 'ja'],
  ['jpn', 'ja'],
  ['coreano', 'ko'],
  ['korean', 'ko'],
  ['kor', 'ko'],
  ['mandarim', 'zh'],
  ['chines', 'zh'],
  ['chi', 'zh'],
  ['russo', 'ru'],
  ['russian', 'ru'],
  ['rus', 'ru'],
];

function foldAccentLower(val) {
  return String(val ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function mapAudioLabelsToLanguages(audioList, releaseName = '') {
  const seen = new Set();
  const add = (code) => {
    if (code && !seen.has(code)) seen.add(code);
  };

  if (Array.isArray(audioList)) {
    for (const raw of audioList) {
      const folded = foldAccentLower(raw);
      if (!folded) continue;
      let matched = false;
      for (const [needle, code] of AUDIO_LANGUAGE_MAP) {
        if (folded === needle || folded.includes(needle)) {
          add(code);
          matched = true;
          break;
        }
      }
      if (!matched && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(folded)) {
        add(folded);
      }
    }
  }

  const foldedName = foldAccentLower(releaseName);
  if (foldedName) {
    if (/\b(?:dual|dublado|nacional|brazilian|pt-br)\b/.test(foldedName)) {
      add('pt-BR');
    }
    if (/\b(?:dual|eng|english)\b|\([^)]*\beng\b[^)]*\)/.test(foldedName)) {
      add('en');
    }
  }

  return Array.from(seen);
}

export function resolveSizeBytes(item) {
  if (Number(item?.torrent_size) > 0) return Number(item.torrent_size);
  const parsedSize = parseHumanSize(item?.size);
  if (parsedSize > 0) return parsedSize;
  const magnet = String(item?.magnet_uri || item?.magnet_link || '');
  if (!magnet) return 0;
  try {
    const u = new URL(magnet);
    const xl = Number(u.searchParams.get('xl') || 0);
    return xl > 0 ? xl : 0;
  } catch {
    return 0;
  }
}

export function extractDNFromMagnet(magnetURI) {
  if (!magnetURI) return '';
  try {
    const u = new URL(magnetURI);
    return (u.searchParams.get('dn') || '').trim();
  } catch {
    return '';
  }
}

export function collectItemSeasons(item, mediaType, displayName) {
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

export function extractQualityTags(name) {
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

const HTML_ENTITIES = {
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  atilde: 'ã',
  auml: 'ä',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  iacute: 'í',
  oacute: 'ó',
  ocirc: 'ô',
  otilde: 'õ',
  uacute: 'ú',
  uuml: 'ü',
  ccedil: 'ç',
  ntilde: 'ñ',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeBasicEntities(input) {
  return String(input || '')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-z]+);/gi, (match, name) => {
      const lower = name.toLowerCase();
      if (!(lower in HTML_ENTITIES)) return match;
      const ch = HTML_ENTITIES[lower];
      return name[0] === name[0].toUpperCase() ? ch.toUpperCase() : ch;
    });
}

export function cleanFallbackTitle(name) {
  let s = decodeBasicEntities(String(name || '').trim());
  if (!s) return '';
  s = s.replace(/\s*\((?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por)(?:\s*,\s*(?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por))*\)\s*$/i, '');
  s = s.replace(/\.(mkv|mp4|avi)$/i, '');
  s = s.replace(/^(?:\[[^\]]*(?:acesse|www\.|\.(?:com|net|org|xyz|top|cc|tv|me|site|info))[^\]]*\][\s._-]*)+/i, '');
  s = s.replace(/^(?:(?:www\.)?[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]+)+/i, '');
  s = s.replace(/^[ ._-]+/, '');
  s = s.replace(
    /^(?:(?:WEB-DL|WEBRip|BluRay|CAMRip|1080P|2160P|720P|4K|MKV|MP4|5\.1|2\.0|DUAL|DUBLADO(?:-NAO-OFICIAL)?|DUAL-AUDIO|LEGENDADO|NACIONAL|EPISODIO-\d+)[\s._-]+)+/i,
    ''
  );
  s = s.replace(/^[ ._-]+/, '');
  const cut = s.search(
    /(?:\bS\d{1,2}(?:E\d{1,3}(?:-\d{1,3})?)?\b|\b(?:19|20)\d{2}\b|\b(?:2160p|1080p|720p|480p|4K|WEB-DL|WEBRip|BluRay|CAMRip|DUAL|DUBLADO|LEGENDADO|NACIONAL|x264|x265|HEVC|H264)\b)/i
  );
  if (cut > 2) s = s.slice(0, cut);
  s = s
    .replace(/[._]/g, ' ')
    .replace(/[\s\-–—(\[]+$/, '')
    .replace(/^[\s\-–—]+/, '')
    .replace(/\s+/g, ' ');
  return s || decodeBasicEntities(String(name || '').trim());
}
