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
  const hasTvSeasons = Array.isArray(raw?.seasons) && raw.seasons.length > 0;
  const hasTvEpisodes = Array.isArray(raw?.episodes) && raw.episodes.length > 0;
  const name = String(displayName || raw?.torrent_name || raw?.magnet_dn || '');
  const hasTvPattern =
    /\bS\d{1,2}(?:E\d{1,3}|\b)|\b\d{1,2}ª\s*Temporada|\bTemporada\s*\d+|\bEpis[oó]dio\s*\d+/i.test(name);
  if (hasTvSeasons || hasTvEpisodes || hasTvPattern) {
    return 'tv';
  }
  const direct = normalizeMediaType(raw?.item_type);
  if (direct) return direct;
  if (String(raw?.tmdb_id || '').trim()) {
    return 'movie';
  }
  return '';
}

export function extractYearFromReleaseName(name) {
  const s = String(name || '');
  const matches = s.match(/(?:^|[\s.(_\[-])((?:19|20)\d{2})(?=$|[\s.)_\]-])/g);
  if (!matches || matches.length === 0) return '';
  for (let i = matches.length - 1; i >= 0; i--) {
    const yearMatch = matches[i].match(/(19|20)\d{2}/);
    if (!yearMatch) continue;
    const yr = Number(yearMatch[0]);
    if (yr >= 1900 && yr <= 2035) return String(yr);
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

export function resolveSizeBytes(item) {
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
  s = s.replace(/\.(mkv|mp4|avi)$/i, '');
  s = s.replace(/^(?:\[[^\]]*(?:acesse|www\.|\.(?:com|net|org|xyz|top|cc|tv|me|site|info))[^\]]*\][\s._-]*)+/i, '');
  s = s.replace(/^(?:[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]*)+/i, '');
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
