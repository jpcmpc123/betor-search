// Pure frontend helper utilities shared by app.js and unit tests

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtNumber(n) {
  return new Intl.NumberFormat('pt-BR').format(Number(n || 0));
}

export function fmtBytes(bytes) {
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

export function fmtRuntime(mins) {
  const m = Number(mins || 0);
  if (!m) return '';
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return h > 0 ? `${h}h ${rem}min` : `${rem}min`;
}

export function fmtRelativeDate(iso, nowMs = Date.now()) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.round((nowMs - ts) / 60000));
  if (diffMin < 60) return `há ${diffMin || 1} min`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `há ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 30) return `há ${diffD}d`;
  return new Date(ts).toLocaleDateString('pt-BR');
}

export function mediaLabel(type) {
  return type === 'tv' ? 'Série' : 'Filme';
}

export function toThumb(url, size = 'w185') {
  if (!url) return '';
  return String(url).replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)[^/]+(\/.*)$/, `$1${size}$2`);
}

export function formatLanguageLabel(langs) {
  if (!Array.isArray(langs) || langs.length === 0) return '';
  const normalized = new Set();
  for (const raw of langs) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean) continue;
    if (clean === 'pt-br' || clean === 'pt') normalized.add('PT-BR');
    else if (clean === 'en' || clean === 'en-us') normalized.add('EN');
    else if (clean === 'es' || clean === 'es-es') normalized.add('ES');
    else if (clean === 'ja' || clean === 'jp') normalized.add('JA');
    else normalized.add(clean.toUpperCase());
  }
  return Array.from(normalized).slice(0, 3).join(' / ');
}

export function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Generates compact pagination items (numbers and 'ellipsis') with at most 7 slots.
 */
export function buildPaginationPages(currentPage, totalPages) {
  const total = Math.max(1, Math.floor(Number(totalPages) || 1));
  const current = Math.max(1, Math.min(total, Math.floor(Number(currentPage) || 1)));
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push('ellipsis');
  for (let p = start; p <= end; p++) {
    pages.push(p);
  }
  if (end < total - 1) pages.push('ellipsis');
  pages.push(total);
  return pages;
}

/**
 * Computes next active index for listbox keyboard navigation.
 */
export function stepPopoverIndex(currentIndex, key, totalItems) {
  if (!totalItems || totalItems <= 0) return -1;
  if (key === 'ArrowDown') {
    return currentIndex < totalItems - 1 ? currentIndex + 1 : 0;
  }
  if (key === 'ArrowUp') {
    return currentIndex > 0 ? currentIndex - 1 : totalItems - 1;
  }
  if (key === 'Home') return 0;
  if (key === 'End') return totalItems - 1;
  return currentIndex;
}

/**
 * Filters and sorts torrents on the Title Detail page.
 */
export function filterTitleTorrents(torrents, filters = {}) {
  const list = Array.isArray(torrents) ? torrents : [];
  const season = filters.season && filters.season !== 'all' ? Number(filters.season) : null;
  const quality = String(filters.quality || '').trim().toLowerCase();
  const provider = String(filters.provider || '').trim().toLowerCase();
  const language = String(filters.language || '').trim().toLowerCase();
  const query = String(filters.query || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const sort = filters.sort || 'recent';

  const filtered = list.filter((item) => {
    if (season !== null) {
      if (!Array.isArray(item.seasons) || !item.seasons.includes(season)) return false;
    }
    if (provider && String(item.provider_slug || '').toLowerCase() !== provider) {
      return false;
    }
    if (quality) {
      const tags = Array.isArray(item.quality_tags) ? item.quality_tags.map((t) => String(t).toLowerCase()) : [];
      const relLower = String(item.release_name || '').toLowerCase();
      if (!tags.includes(quality) && !relLower.includes(quality)) return false;
    }
    if (language) {
      const langs = Array.isArray(item.languages) ? item.languages.map((l) => String(l).toLowerCase()) : [];
      const matches = langs.some((l) => l === language || (language === 'pt' && l.startsWith('pt')));
      if (!matches) return false;
    }
    if (query) {
      const hay = `${item.release_name || ''} ${item.provider_label || ''} ${(item.quality_tags || []).join(' ')}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (sort === 'size_desc') {
    return [...filtered].sort((a, b) => Number(b.size_bytes || 0) - Number(a.size_bytes || 0));
  }
  if (sort === 'size_asc') {
    return [...filtered].sort((a, b) => {
      const sa = Number(a.size_bytes || 0) || Number.MAX_SAFE_INTEGER;
      const sb = Number(b.size_bytes || 0) || Number.MAX_SAFE_INTEGER;
      return sa - sb;
    });
  }
  return filtered;
}

/**
 * Counts torrents per season number for accurate season tab badges.
 */
export function countTorrentsBySeason(torrents, seasons) {
  const counts = new Map();
  const list = Array.isArray(torrents) ? torrents : [];
  for (const s of Array.isArray(seasons) ? seasons : []) {
    counts.set(Number(s), 0);
  }
  for (const item of list) {
    if (!Array.isArray(item.seasons)) continue;
    for (const s of item.seasons) {
      const num = Number(s);
      counts.set(num, (counts.get(num) || 0) + 1);
    }
  }
  return counts;
}

/**
 * Picks up to maxCount distinct spotlight items for the Home hero carousel.
 */
export function selectHeroSpotlights(data, maxCount = 4) {
  const pool = [];
  const seen = new Set();
  const push = (item) => {
    if (!item || !item.tmdb_id) return;
    const type = item.item_type === 'tv' ? 'tv' : 'movie';
    const key = `${type}:${item.tmdb_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    pool.push(item);
  };

  push(data?.featured);
  for (const list of [data?.trending, data?.recent_movies, data?.recent_series]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item?.backdrop_url && item?.poster_url && item?.overview) {
        push(item);
        if (pool.length >= maxCount) return pool;
      }
    }
  }
  if (pool.length < maxCount) {
    for (const list of [data?.trending, data?.recent_movies, data?.recent_series]) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (item?.backdrop_url || item?.poster_url) {
          push(item);
          if (pool.length >= maxCount) return pool;
        }
      }
    }
  }
  return pool;
}

/**
 * Returns a human-friendly Portuguese label for an in-app back navigation target.
 */
export function describeBackTarget(prevPath, fallbackType = 'movie') {
  if (!prevPath || typeof prevPath !== 'string') {
    return {
      href: fallbackType === 'tv' ? '/series' : '/filmes',
      label: fallbackType === 'tv' ? 'Voltar para Séries' : 'Voltar para Filmes',
    };
  }
  const cleanPath = prevPath.split('?')[0].replace(/\/+$/, '') || '/';
  if (cleanPath === '/') return { href: prevPath, label: 'Voltar para o Início' };
  if (cleanPath === '/filmes') return { href: prevPath, label: 'Voltar para Filmes' };
  if (cleanPath === '/series') return { href: prevPath, label: 'Voltar para Séries' };
  if (cleanPath === '/torrents') return { href: prevPath, label: 'Voltar para Torrents' };
  if (cleanPath === '/buscar') return { href: prevPath, label: 'Voltar para a busca' };
  return { href: prevPath, label: 'Voltar' };
}

/**
 * Extracts distinct resolution tags (4K/2160p, 1080p, 720p, etc.) present in a title's torrents.
 */
export function extractAvailableQualities(torrents) {
  const priority = ['2160p', '4K', '1080p', '720p', '480p', 'WEB-DL', 'BluRay', 'DUAL', 'DUB', 'LEG'];
  const found = new Set();
  for (const item of Array.isArray(torrents) ? torrents : []) {
    if (!Array.isArray(item.quality_tags)) continue;
    for (const tag of item.quality_tags) {
      if (tag) found.add(String(tag));
    }
  }
  return Array.from(found).sort((a, b) => {
    const ia = priority.indexOf(a);
    const ib = priority.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}
