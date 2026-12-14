import { cleanFallbackTitle, extractQualityTags, normalizeMediaType } from './catalog-utils.mjs';

const AUDIO_STOP_STRIP = /\s*\((?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por)(?:\s*,\s*(?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por))*\)\s*$/i;

function foldLower(input) {
  return String(input || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function toDotTokens(text) {
  return String(text || '')
    .replace(/[._:]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok && tok !== '-')
    .join('.');
}

function formatPad2(num) {
  return String(num).padStart(2, '0');
}

function extractEpisodeRangeToken(name, seasons = [], episodes = []) {
  const s = String(name || '');
  const seRange = s.match(/\bS(\d{1,2})\s*E(\d{1,3})(?:\s*[-–]\s*E?(\d{1,3})(?:\s*[-–]\s*E?(\d{1,3}))*)?\b/i);
  if (seRange) {
    const season = Number(seRange[1]);
    const epNums = [];
    const multiTail = seRange[0].match(/\d+/g);
    if (multiTail && multiTail.length >= 2) {
      const startEp = Number(multiTail[1]);
      for (let i = 1; i < multiTail.length; i++) {
        epNums.push(Number(multiTail[i]));
      }
      if (epNums.length > 1) {
        const endEp = epNums[epNums.length - 1];
        return `S${formatPad2(season)}E${formatPad2(startEp)}-E${formatPad2(endEp)}`;
      }
      return `S${formatPad2(season)}E${formatPad2(startEp)}`;
    }
  }

  const xMatch = s.match(/\b(\d{1,2})x(\d{1,3})\b/i);
  if (xMatch) {
    return `S${formatPad2(Number(xMatch[1]))}E${formatPad2(Number(xMatch[2]))}`;
  }

  const ptSeason =
    s.match(/\b(\d{1,2})[ªºa]?[\s._-]*Temporada\b/i) ||
    s.match(/\bTemporada[\s._-]*(\d{1,2})\b/i);
  const seasonOnly = s.match(/\bS(\d{1,2})\b/i) || ptSeason;
  const epOnly = s.match(/\b(?:Epis[oó]dio|Ep\.?)[\s._-]*(\d{1,3})\b/i) || s.match(/\s-\s(\d{2,3})(?:\s|\[|$)/);

  if (seasonOnly && epOnly) {
    const sec = Number(seasonOnly[1]);
    const ep = Number(epOnly[1]);
    if (sec > 0 && sec < 60 && ep > 0) {
      return `S${formatPad2(sec)}E${formatPad2(ep)}`;
    }
  }

  if (seasonOnly) {
    const sec = Number(seasonOnly[1]);
    if (sec > 0 && sec < 60) {
      return `S${formatPad2(sec)}`;
    }
  }

  if (epOnly) {
    const season = Array.isArray(seasons) && seasons[0] > 0 ? Number(seasons[0]) : 1;
    return `S${formatPad2(season)}E${formatPad2(Number(epOnly[1]))}`;
  }

  if (Array.isArray(episodes) && episodes.length > 0) {
    const first = episodes[0];
    if (first?.season > 0 && first?.episode > 0) {
      const last = episodes[episodes.length - 1];
      if (episodes.length > 1 && last?.season === first.season && last?.episode > first.episode) {
        return `S${formatPad2(first.season)}E${formatPad2(first.episode)}-E${formatPad2(last.episode)}`;
      }
      return `S${formatPad2(first.season)}E${formatPad2(first.episode)}`;
    }
  }

  if (Array.isArray(seasons) && seasons.length > 0 && Number(seasons[0]) > 0) {
    return `S${formatPad2(Number(seasons[0]))}`;
  }

  return '';
}

export function formatLanguageTags(languages = [], releaseName = '') {
  const tags = [];
  const add = (tag) => {
    if (!tags.includes(tag)) tags.push(tag);
  };

  const joinedLangs = (Array.isArray(languages) ? languages : []).map(foldLower);
  const foldedName = foldLower(releaseName);

  const hasPT =
    joinedLangs.some((l) => l === 'pt' || l === 'pt-br' || l.startsWith('pt') || l.includes('portugues') || l.includes('brazilian')) ||
    /\b(?:dual|dublado|nacional|pt-br|ptbr|brazilian)\b/.test(foldedName);
  const hasEN =
    joinedLangs.some((l) => l === 'en' || l === 'eng' || l.includes('english') || l.includes('ingles')) ||
    /\b(?:dual|eng|english)\b|\([^)]*\beng\b[^)]*\)/.test(foldedName);
  const hasJA =
    joinedLangs.some((l) => l === 'ja' || l === 'jpn' || l.includes('japon') || l.includes('japanese')) ||
    /\b(?:jap|jpn|japanese|japones)\b|\([^)]*\bjpn\b[^)]*\)/.test(foldedName);
  const hasES =
    joinedLangs.some((l) => l === 'es' || l === 'spa' || l.includes('espanhol') || l.includes('spanish'));

  if (hasPT) add('[Brazilian]');
  if (hasEN) add('[Eng]');
  if (hasJA) add('[Jap]');
  if (hasES) add('[Esp]');

  return tags;
}

export function normalizeReleaseTitle(rawName, options = {}) {
  const input = String(rawName || '')
    .replace(AUDIO_STOP_STRIP, '')
    .replace(/^(?:[a-z0-9-]+\.(?:to|bz|sx|tw|vip|club|com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]+)+/i, '')
    .trim();
  if (!input) return '';

  const itemType = normalizeMediaType(options.itemType);
  const seasons = Array.isArray(options.seasons) ? options.seasons : [];
  const episodes = Array.isArray(options.episodes) ? options.episodes : [];
  const languages = Array.isArray(options.languages) ? options.languages : [];

  const seToken = extractEpisodeRangeToken(input, seasons, episodes);
  const isTV = itemType === 'tv' || Boolean(seToken);

  let baseTitle = cleanFallbackTitle(input);
  baseTitle = baseTitle
    .replace(/\b(?:\d{1,2}[ªºa]?\s*)?Temporada\b.*$/i, '')
    .replace(/\b(?:Epis[oó]dio|Ep\.?)\s*\d{1,3}\b.*$/i, '')
    .replace(/\s*-\s*\d{1,3}$/, '')
    .trim();
  const titleDots = toDotTokens(baseTitle) || toDotTokens(input);

  const yearMatch = input.match(/\b(19\d{2}|20\d{2})\b/);
  const yearToken = yearMatch ? yearMatch[1] : '';

  const qualityTags = extractQualityTags(input);
  const upper = input.toUpperCase();

  let sourceToken = '';
  if (qualityTags.includes('WEB-DL')) sourceToken = 'WEB-DL';
  else if (qualityTags.includes('WEBRip')) sourceToken = 'WEBRip';
  else if (qualityTags.includes('BluRay')) sourceToken = 'BluRay';
  else if (qualityTags.includes('CAM')) sourceToken = 'CAMRip';
  else if (/\bHDTV\b/.test(upper)) sourceToken = 'HDTV';

  let resToken = '';
  if (qualityTags.includes('4K')) resToken = '2160p';
  else if (qualityTags.includes('1080p')) resToken = '1080p';
  else if (qualityTags.includes('720p')) resToken = '720p';
  else if (/\b480P\b/.test(upper)) resToken = '480p';

  let codecToken = '';
  if (qualityTags.includes('x265')) codecToken = 'x265';
  else if (upper.includes('X264') || upper.includes('H264') || upper.includes('H.264')) codecToken = 'x264';

  let chanToken = '';
  if (upper.includes('7.1')) chanToken = '7.1';
  else if (qualityTags.includes('5.1')) chanToken = '5.1';
  else if (upper.includes('2.0')) chanToken = '2.0';

  const parts = [];
  if (titleDots) parts.push(titleDots);
  if (isTV && seToken) parts.push(seToken);
  if (yearToken && !titleDots.includes(yearToken)) parts.push(yearToken);
  if (sourceToken) parts.push(sourceToken);
  if (resToken) parts.push(resToken);
  if (codecToken) parts.push(codecToken);
  if (chanToken) parts.push(chanToken);

  const stem = parts.filter(Boolean).join('.');
  const langTags = formatLanguageTags(languages, rawName);

  if (!stem) return String(rawName || '').trim();
  return langTags.length > 0 ? `${stem} ${langTags.join(' ')}` : stem;
}
