// BeTor Catálogo — Lightweight SPA Client (TMDB Complete Catalog + BeTor Torrents)
import {
  buildPaginationPages,
  countTorrentsBySeason,
  describeBackTarget,
  esc,
  extractAvailableQualities,
  filterTitleTorrents,
  fmtBytes,
  fmtNumber,
  fmtRelativeDate,
  fmtRuntime,
  formatLanguageLabel,
  mediaLabel,
  selectHeroSpotlights,
  stepPopoverIndex,
  toThumb,
} from './ui-helpers.js';

import {
  createStaticCatalog,
  normalizeBasePath,
  stripBasePath,
  withBasePath,
} from './static-catalog.js';

const APP_MODE = (document.querySelector('meta[name="betor-mode"]')?.getAttribute('content') || 'api').trim().toLowerCase();
const IS_STATIC_MODE = APP_MODE === 'static';
const META_BASE = document.querySelector('meta[name="betor-base"]')?.getAttribute('content');
const DERIVED_BASE = (() => {
  try {
    const p = new URL('./', import.meta.url).pathname;
    return p.replace(/\/assets\/?$/, '');
  } catch {
    return '';
  }
})();
const BASE_PATH = normalizeBasePath(META_BASE !== null && META_BASE !== undefined ? META_BASE : DERIVED_BASE);
const staticCatalog = IS_STATIC_MODE ? createStaticCatalog({ basePath: BASE_PATH }) : null;

const CACHE_TTL_MS = 2 * 60 * 1000;
const DETAIL_TORRENTS_INITIAL = 12;
const DETAIL_TORRENTS_STEP = 24;

const apiCache = new Map();
const genreCache = new Map();
let providersCache = null;

const rootEl = document.getElementById('app-root');
const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const searchClearBtn = document.getElementById('search-clear');
const searchPopover = document.getElementById('search-popover');
const scrollTopBtn = document.getElementById('scroll-top-btn');
const toastContainer = document.getElementById('toast-container');

let routeAbort = null;
let instantTimer = null;
let instantAbort = null;
let popoverActiveIndex = -1;
let currentRouteKey = '';
let currentFullPath = `${stripBasePath(window.location.pathname, BASE_PATH)}${window.location.search}`;
let previousAppPath = '';

// ===== Notifications & Clipboard =====
function showToast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

async function copyText(text, triggerBtn = null) {
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    // Fallback below
  }
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch {
      // Ignore execCommand failures in restricted environments
    }
    ta.remove();
  }

  if (triggerBtn) {
    const prevLabel = triggerBtn.dataset.originalLabel || triggerBtn.textContent;
    triggerBtn.dataset.originalLabel = prevLabel;
    triggerBtn.textContent = 'Copiado ✓';
    triggerBtn.classList.add('btn-copied');
    clearTimeout(triggerBtn._copyTimer);
    triggerBtn._copyTimer = setTimeout(() => {
      triggerBtn.textContent = prevLabel;
      triggerBtn.classList.remove('btn-copied');
    }, 1800);
  }
  showToast('Magnet copiado para a área de transferência');
}

// ===== Data Fetching =====
async function fetchJSON(url, { signal, useCache = true } = {}) {
  if (useCache) {
    const cached = apiCache.get(url);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }
  let data;
  if (IS_STATIC_MODE && staticCatalog && url.startsWith('/v1/catalog/')) {
    data = await staticCatalog.request(url, { signal });
  } else {
    const targetUrl = url.startsWith('/') ? withBasePath(url, BASE_PATH) : url;
    const resp = await fetch(targetUrl, { headers: { Accept: 'application/json' }, signal });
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

// ===== Navigation & Header Sync =====
function syncSearchInputUI() {
  const hasVal = searchInput.value.length > 0;
  searchForm.classList.toggle('has-value', hasVal);
  if (searchClearBtn) {
    searchClearBtn.hidden = !hasVal;
  }
}

function rewriteLinksWithBase(container) {
  if (!BASE_PATH || !container) return;
  container.querySelectorAll('a[data-link]').forEach((a) => {
    const raw = a.getAttribute('href');
    if (raw && raw.startsWith('/')) {
      a.setAttribute('href', withBasePath(raw, BASE_PATH));
    }
  });
}

function toAppPath(rawHref) {
  const parsed = new URL(rawHref, window.location.origin);
  return `${stripBasePath(parsed.pathname, BASE_PATH)}${parsed.search}${parsed.hash}`;
}

function navigate(url, { replace = false, preserveScroll = false } = {}) {
  hidePopover();
  const nextFullPath = toAppPath(url);
  if (nextFullPath !== currentFullPath && !replace) {
    previousAppPath = currentFullPath;
  }
  currentFullPath = nextFullPath;
  const browserUrl = withBasePath(nextFullPath, BASE_PATH);
  if (replace) {
    history.replaceState({}, '', browserUrl);
  } else {
    history.pushState({}, '', browserUrl);
  }
  if (!preserveScroll) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
  renderRoute();
}

function setActiveNav(key) {
  document.querySelectorAll('.nav-link').forEach((link) => {
    const isActive = link.dataset.nav === key;
    link.classList.toggle('active', isActive);
    if (isActive) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

// ===== Zero-Broken-Image Global Fallback =====
function createPosterPlaceholderEl(type, title, extraClass = '') {
  const div = document.createElement('div');
  div.className = `poster-placeholder${extraClass ? ` ${extraClass}` : ''}`;
  div.innerHTML = `<span class="poster-placeholder-type">${esc(mediaLabel(type))}</span><span class="poster-placeholder-title">${esc(title || 'Sem título')}</span>`;
  return div;
}

document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || img.dataset.fallbackApplied) return;
    img.dataset.fallbackApplied = '1';

    if (img.classList.contains('hero-backdrop') || img.classList.contains('detail-backdrop') || img.classList.contains('watch-logo')) {
      img.style.display = 'none';
      return;
    }

    if (img.classList.contains('poster-img') || img.classList.contains('detail-poster') || img.classList.contains('hero-poster')) {
      const extra = img.classList.contains('detail-poster')
        ? 'detail-poster'
        : img.classList.contains('hero-poster')
          ? 'hero-poster'
          : '';
      const ph = createPosterPlaceholderEl(img.dataset.fallbackType || 'movie', img.dataset.fallbackTitle || img.alt, extra);
      img.replaceWith(ph);
      return;
    }

    if (img.classList.contains('torrent-thumb') || img.classList.contains('season-poster')) {
      const div = document.createElement('div');
      div.className = img.classList.contains('season-poster') ? 'season-poster torrent-thumb-empty' : 'torrent-thumb-empty';
      div.textContent = img.dataset.fallbackBadge || (img.dataset.fallbackType === 'tv' ? 'TV' : 'Filme');
      img.replaceWith(div);
      return;
    }

    if (img.classList.contains('search-popover-thumb')) {
      const div = document.createElement('div');
      div.className = 'search-popover-thumb-empty';
      div.textContent = img.dataset.fallbackType === 'tv' ? 'TV' : 'F';
      img.replaceWith(div);
      return;
    }

    if (img.classList.contains('cast-avatar')) {
      const div = document.createElement('div');
      div.className = 'cast-avatar-empty';
      div.textContent = (img.alt || '?').slice(0, 2).toUpperCase();
      img.replaceWith(div);
    }
  },
  true
);

// ===== Shared UI Renderers =====
function renderPosterCard(item) {
  const type = item.item_type === 'tv' ? 'tv' : 'movie';
  const href = `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}`;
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
    <a href="${href}" class="poster-card" data-link>
      <div class="poster-frame">
        ${
          poster
            ? `<img class="poster-img" src="${esc(poster)}" alt="" data-fallback-type="${type}" data-fallback-title="${esc(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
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

function renderTorrentRow(item, { showThumb = true, showTitleLink = true } = {}) {
  const type = item.item_type === 'tv' ? 'tv' : 'movie';
  const titleHref = item.tmdb_id ? `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}` : '';
  const thumb = item.poster_url ? toThumb(item.poster_url, 'w185') : '';
  const sizeStr = fmtBytes(item.size_bytes);
  const timeStr = fmtRelativeDate(item.inserted_at);
  const langStr = formatLanguageLabel(item.languages);
  const tags = Array.isArray(item.quality_tags) ? item.quality_tags.slice(0, 4).join(' · ') : '';
  const seasonsStr =
    Array.isArray(item.seasons) && item.seasons.length > 0
      ? item.seasons.map((s) => `T${String(s).padStart(2, '0')}`).join(', ')
      : '';

  const metaItems = [];
  if (item.provider_label) metaItems.push(esc(item.provider_label));
  if (seasonsStr) metaItems.push(esc(seasonsStr));
  if (sizeStr) metaItems.push(`<span class="torrent-size">${esc(sizeStr)}</span>`);
  const seeds = Number(item.num_seeds || 0);
  if (seeds > 0) metaItems.push(`<span class="torrent-seeds">↑ ${fmtNumber(seeds)}</span>`);
  if (tags) metaItems.push(`<span class="torrent-quality">${esc(tags)}</span>`);
  if (langStr) metaItems.push(esc(langStr));
  if (timeStr) metaItems.push(esc(timeStr));

  let thumbHtml = '';
  if (showThumb) {
    const innerThumb = thumb
      ? `<img class="torrent-thumb" src="${esc(thumb)}" alt="" data-fallback-type="${type}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      : `<div class="torrent-thumb-empty">${type === 'tv' ? 'TV' : 'Filme'}</div>`;
    thumbHtml = titleHref
      ? `<a href="${titleHref}" class="torrent-thumb-link" data-link tabindex="-1" aria-hidden="true">${innerThumb}</a>`
      : innerThumb;
  }

  const releaseLabel = item.release_name || item.title || 'Release';
  const shortAria = releaseLabel.slice(0, 64);

  const headingHtml = showTitleLink
    ? titleHref
      ? `<a href="${titleHref}" class="torrent-title-link" data-link>${esc(item.title)}${item.year ? ` (${esc(item.year)})` : ''}</a>`
      : `<div class="torrent-title-link">${esc(item.title)}</div>`
    : '';

  return `
    <div class="torrent-row ${showThumb ? '' : 'no-thumb'}">
      ${thumbHtml}
      <div class="torrent-main">
        ${headingHtml}
        <div class="torrent-release ${showTitleLink ? '' : 'is-primary'}">${esc(releaseLabel)}</div>
        <div class="torrent-meta">${metaItems.join(' <span class="meta-dot" aria-hidden="true">·</span> ')}</div>
      </div>
      <div class="torrent-actions">
        ${
          item.magnet_uri
            ? `<a href="${esc(item.magnet_uri)}" class="btn btn-primary btn-sm" aria-label="Abrir magnet de ${esc(shortAria)}">Magnet</a>
               <button type="button" class="btn btn-ghost btn-sm" data-copy-magnet="${esc(item.magnet_uri)}" aria-label="Copiar magnet de ${esc(shortAria)}">Copiar</button>`
            : ''
        }
      </div>
    </div>
  `;
}

function renderPagination({ page, totalPages, onPageHref }) {
  if (totalPages <= 1) return '';
  const prevHref = page > 1 ? onPageHref(page - 1) : '';
  const nextHref = page < totalPages ? onPageHref(page + 1) : '';
  const pages = buildPaginationPages(page, totalPages);

  return `
    <nav class="pagination" aria-label="Paginação">
      ${prevHref ? `<a href="${esc(prevHref)}" class="btn btn-ghost btn-sm" data-link>← Anterior</a>` : `<button type="button" class="btn btn-ghost btn-sm" disabled>← Anterior</button>`}
      <div class="pagination-pages">
        ${pages
          .map((p) => {
            if (p === 'ellipsis') return `<span class="page-ellipsis" aria-hidden="true">…</span>`;
            if (p === page) return `<span class="page-btn active" aria-current="page">${fmtNumber(p)}</span>`;
            return `<a href="${esc(onPageHref(p))}" class="page-btn" data-link aria-label="Página ${p}">${fmtNumber(p)}</a>`;
          })
          .join('')}
      </div>
      ${nextHref ? `<a href="${esc(nextHref)}" class="btn btn-ghost btn-sm" data-link>Próxima →</a>` : `<button type="button" class="btn btn-ghost btn-sm" disabled>Próxima →</button>`}
    </nav>
  `;
}

function renderLoadingGrid(count = 12) {
  return `
    <div class="container section">
      <div class="skeleton-grid" aria-busy="true" aria-label="Carregando catálogo">
        ${Array.from({ length: count }, () => '<div class="skeleton-card"></div>').join('')}
      </div>
    </div>
  `;
}

function renderLoadingTorrentList(count = 8) {
  return `
    <div class="container section">
      <div class="skeleton-torrent-list" aria-busy="true" aria-label="Carregando torrents">
        ${Array.from({ length: count }, () => '<div class="skeleton-torrent-row"></div>').join('')}
      </div>
    </div>
  `;
}

function renderYearOptions(selectedYear) {
  const currentYear = new Date().getFullYear();
  const years = [];
  for (let y = currentYear; y >= 1980; y--) {
    years.push(String(y));
  }
  return years
    .map((y) => `<option value="${y}" ${y === selectedYear ? 'selected' : ''}>${y}</option>`)
    .join('');
}

// ===== Views =====
function renderHeroMarkup(item, spotlights, activeIdx) {
  if (!item) return '';
  const fType = item.item_type === 'tv' ? 'tv' : 'movie';
  const fHref = `/titulo/${fType}/${encodeURIComponent(item.tmdb_id)}`;
  const fMeta = [mediaLabel(fType)];
  if (item.year) fMeta.push(esc(item.year));
  if (item.vote_average > 0) fMeta.push(`<span class="star-rating">★ ${Number(item.vote_average).toFixed(1)}</span>`);
  if (item.torrent_count > 0) fMeta.push(`${item.torrent_count} ${item.torrent_count === 1 ? 'torrent' : 'torrents'}`);

  const switcherHtml =
    spotlights.length > 1
      ? `
        <div class="hero-switcher" role="group" aria-label="Alternar destaque">
          ${spotlights
            .map(
              (sp, i) => `
            <button
              type="button"
              class="hero-switch-btn ${i === activeIdx ? 'active' : ''}"
              data-hero-index="${i}"
              aria-label="Destaque ${i + 1}: ${esc(sp.title)}"
              aria-pressed="${i === activeIdx ? 'true' : 'false'}"
            >${i + 1}</button>`
            )
            .join('')}
        </div>`
      : '';

  return `
    ${item.backdrop_url ? `<img class="hero-backdrop" src="${esc(item.backdrop_url)}" alt="" fetchpriority="high" referrerpolicy="no-referrer">` : ''}
    <div class="hero-scrim" aria-hidden="true"></div>
    <div class="hero-inner">
      ${
        item.poster_url
          ? `<a href="${fHref}" class="hero-poster-link" data-link tabindex="-1" aria-hidden="true">
               <img class="hero-poster" src="${esc(toThumb(item.poster_url, 'w342'))}" alt="" data-fallback-type="${fType}" data-fallback-title="${esc(item.title)}" fetchpriority="high" referrerpolicy="no-referrer">
             </a>`
          : '<div></div>'
      }
      <div class="hero-content">
        <div class="hero-kicker">Em destaque</div>
        <h1 class="hero-title">${esc(item.title)}</h1>
        <div class="hero-meta">${fMeta.join('<span class="meta-dot" aria-hidden="true">·</span>')}</div>
        ${item.overview ? `<p class="hero-overview">${esc(item.overview)}</p>` : ''}
        <div class="hero-bottom-bar">
          <div class="hero-actions">
            <a href="${fHref}" class="btn btn-primary" data-link>${item.torrent_count > 0 ? `Ver ${item.torrent_count} ${item.torrent_count === 1 ? 'torrent' : 'torrents'}` : 'Ver detalhes'}</a>
            <a href="/filmes" class="btn btn-ghost" data-link>Explorar catálogo</a>
          </div>
          ${switcherHtml}
        </div>
      </div>
    </div>
  `;
}

async function renderHome(signal, { bypassCache = false } = {}) {
  setActiveNav('home');
  document.title = 'BeTor Catálogo — Todos os Filmes, Séries e Torrents';
  rootEl.innerHTML = `<div class="skeleton-hero"></div>${renderLoadingGrid(12)}`;

  const data = await fetchJSON('/v1/catalog/home', { signal, useCache: !bypassCache });
  const spotlights = selectHeroSpotlights(data, 4);
  let heroIndex = 0;

  const stats = data.stats || {};
  const trending = Array.isArray(data.trending) ? data.trending : [];
  const recentMovies = Array.isArray(data.recent_movies) ? data.recent_movies : [];
  const recentSeries = Array.isArray(data.recent_series) ? data.recent_series : [];
  const recentTorrents = Array.isArray(data.recent_torrents) ? data.recent_torrents.slice(0, 8) : [];

  const statsHtml = `
    <div class="stats-strip">
      <div class="stats-strip-inner">
        <span class="stat-item"><strong class="stat-num">${fmtNumber(stats.total_torrents)}</strong> torrents indexados</span>
        <span class="meta-dot" aria-hidden="true">·</span>
        <span class="stat-item"><strong class="stat-num">${fmtNumber(stats.unique_titles)}</strong> títulos com magnet</span>
        <span class="meta-dot" aria-hidden="true">·</span>
        <span class="stat-item">${stats.tmdb_enabled ? (IS_STATIC_MODE ? '<strong>Metadados</strong> TMDB' : '<strong>Catálogo completo</strong> TMDB') : 'Catálogo BeTor'}</span>
        <span class="meta-dot" aria-hidden="true">·</span>
        <span class="stat-item"><strong class="stat-num">${fmtNumber((data.providers || []).length)}</strong> provedores</span>
      </div>
    </div>
  `;

  rootEl.innerHTML = `
    ${spotlights.length > 0 ? `<section class="hero" id="home-hero">${renderHeroMarkup(spotlights[0], spotlights, 0)}</section>` : ''}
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
            <a href="/filmes" class="section-link" data-link>Explorar todos →</a>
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
            <a href="/filmes?source=torrents" class="section-link" data-link>Ver filmes com torrent →</a>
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
            <a href="/series?source=torrents" class="section-link" data-link>Ver séries com torrent →</a>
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
            <a href="/torrents" class="section-link" data-link>Ver todos os torrents →</a>
          </div>
          <div class="torrent-list">
            ${recentTorrents.map((t) => renderTorrentRow(t, { showThumb: true, showTitleLink: true })).join('')}
          </div>
        </div>
      </section>`
        : ''
    }
  `;

  const heroEl = document.getElementById('home-hero');
  if (heroEl && spotlights.length > 1) {
    heroEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-hero-index]');
      if (!btn) return;
      const nextIdx = Number(btn.dataset.heroIndex);
      if (Number.isNaN(nextIdx) || nextIdx === heroIndex || !spotlights[nextIdx]) return;
      heroIndex = nextIdx;
      heroEl.innerHTML = renderHeroMarkup(spotlights[heroIndex], spotlights, heroIndex);
    });
  }
}

async function renderBrowse(itemType, params, signal, { bypassCache = false, softTransition = false } = {}) {
  const isTV = itemType === 'tv';
  setActiveNav(isTV ? 'series' : 'movies');
  const basePath = isTV ? '/series' : '/filmes';
  const titleText = isTV ? 'Séries' : 'Filmes';
  document.title = `${titleText} — BeTor Catálogo`;

  const genre = params.get('genre') || '';
  const year = params.get('year') || '';
  const source = params.get('source') === 'all' || genre || year ? 'all' : 'torrents';
  const sort = params.get('sort') || (source === 'all' ? 'popular' : 'recent');
  const provider = params.get('provider') || '';
  const language = params.get('language') || '';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  const existingGrid = softTransition ? rootEl.querySelector('.poster-grid') : null;
  if (existingGrid) {
    existingGrid.classList.add('is-loading');
  } else {
    rootEl.innerHTML = renderLoadingGrid(18);
  }

  const qs = new URLSearchParams();
  qs.set('item_type', itemType);
  qs.set('page', String(page));
  qs.set('source', source);
  if (sort) qs.set('sort', sort);
  if (genre && source === 'all') qs.set('genre', genre);
  if (year && source === 'all') qs.set('year', year);
  if (provider && source === 'torrents') qs.set('provider', provider);
  if (language && source === 'torrents') qs.set('language', language);

  const [data, genres, providers] = await Promise.all([
    fetchJSON(`/v1/catalog/titles?${qs.toString()}`, { signal, useCache: !bypassCache }),
    loadGenres(itemType),
    loadProviders(),
  ]);

  const activeSource = data.source || source;
  const items = data.items || [];
  const total = Number(data.total || 0);
  const totalPages = Number(data.total_pages || Math.max(1, Math.ceil(total / (data.size || 24))));

  const hasActiveFilters =
    activeSource === 'all'
      ? Boolean(genre || year || (sort && sort !== 'popular'))
      : Boolean(provider || language || (sort && sort !== 'recent'));

  const buildUrl = (overrides = {}) => {
    const next = new URLSearchParams();
    const s = overrides.source ?? activeSource;
    const g = overrides.genre ?? (s === 'all' ? genre : '');
    const y = overrides.year ?? (s === 'all' ? year : '');
    const defaultSort = s === 'all' ? 'popular' : 'recent';
    const so = overrides.sort ?? (overrides.source && overrides.source !== activeSource ? defaultSort : sort);
    const pr = overrides.provider ?? provider;
    const la = overrides.language ?? language;
    const pg = overrides.page ?? 1;
    if (s === 'all') {
      next.set('source', 'all');
      if (g) next.set('genre', g);
      if (y) next.set('year', y);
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

  const resetHref = activeSource === 'all' ? `${basePath}?source=all` : basePath;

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
            <button type="button" role="tab" aria-selected="${activeSource === 'torrents' ? 'true' : 'false'}" class="seg-btn ${activeSource === 'torrents' ? 'active' : ''}" data-browse-source="torrents">Com Torrents</button>
            ${
              !IS_STATIC_MODE && data.tmdb_enabled
                ? `<button type="button" role="tab" aria-selected="${activeSource === 'all' ? 'true' : 'false'}" class="seg-btn ${activeSource === 'all' ? 'active' : ''}" data-browse-source="all">Explorar TMDB (Lançados)</button>`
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
                  <select class="select-control" id="filter-year" aria-label="Filtrar por ano">
                    <option value="">Todos os anos</option>
                    ${renderYearOptions(year)}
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
            ${
              hasActiveFilters
                ? `<a href="${esc(resetHref)}" class="btn btn-subtle btn-sm" data-link>Limpar filtros</a>`
                : ''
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
                <p class="empty-desc">Tente remover algum filtro ou explorar outros provedores e categorias.</p>
                ${
                  hasActiveFilters
                    ? `<div class="empty-actions"><a href="${esc(resetHref)}" class="btn btn-primary" data-link>Limpar filtros</a></div>`
                    : ''
                }
              </div>
            `
        }
      </div>
    </section>
  `;

  rootEl.querySelectorAll('[data-browse-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigate(buildUrl({ source: btn.dataset.browseSource, genre: '', year: '', page: 1 }));
    });
  });

  const genreSel = document.getElementById('filter-genre');
  if (genreSel) genreSel.addEventListener('change', () => navigate(buildUrl({ source: 'all', genre: genreSel.value, page: 1 })));

  const yearSel = document.getElementById('filter-year');
  if (yearSel) yearSel.addEventListener('change', () => navigate(buildUrl({ source: 'all', year: yearSel.value, page: 1 })));

  const sortSel = document.getElementById('filter-sort');
  if (sortSel) sortSel.addEventListener('change', () => navigate(buildUrl({ sort: sortSel.value, page: 1 })));

  const provSel = document.getElementById('filter-provider');
  if (provSel) provSel.addEventListener('change', () => navigate(buildUrl({ source: 'torrents', provider: provSel.value, page: 1 })));

  const langSel = document.getElementById('filter-lang');
  if (langSel) langSel.addEventListener('change', () => navigate(buildUrl({ source: 'torrents', language: langSel.value, page: 1 })));
}

async function renderTorrents(params, signal, { bypassCache = false, softTransition = false } = {}) {
  setActiveNav('torrents');
  document.title = 'Torrents — BeTor Catálogo';

  const q = params.get('q') || '';
  const itemType = params.get('item_type') || '';
  const provider = params.get('provider') || '';
  const language = params.get('language') || '';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  const existingList = softTransition ? rootEl.querySelector('.torrent-list') : null;
  if (existingList) {
    existingList.classList.add('is-loading');
  } else {
    rootEl.innerHTML = renderLoadingTorrentList(8);
  }

  const qs = new URLSearchParams();
  qs.set('page', String(page));
  qs.set('size', '24');
  if (q) qs.set('q', q);
  if (itemType) qs.set('item_type', itemType);
  if (provider) qs.set('provider', provider);
  if (language) qs.set('language', language);

  const [data, providers] = await Promise.all([
    fetchJSON(`/v1/catalog/torrents?${qs.toString()}`, { signal, useCache: !bypassCache }),
    loadProviders(),
  ]);

  const items = data.items || [];
  const total = Number(data.total || 0);
  const totalPages = Math.max(1, Math.ceil(total / (data.size || 24)));
  const hasFilters = Boolean(q || itemType || provider || language);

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
        <p class="page-subtitle">${fmtNumber(total)} ${total === 1 ? 'release disponível' : 'releases disponíveis'} com link magnet direto</p>

        <div class="filter-bar">
          <div class="segmented" role="tablist" aria-label="Tipo de mídia">
            <button type="button" role="tab" aria-selected="${!itemType ? 'true' : 'false'}" class="seg-btn ${!itemType ? 'active' : ''}" data-t-type="">Todos</button>
            <button type="button" role="tab" aria-selected="${itemType === 'movie' ? 'true' : 'false'}" class="seg-btn ${itemType === 'movie' ? 'active' : ''}" data-t-type="movie">Filmes</button>
            <button type="button" role="tab" aria-selected="${itemType === 'tv' ? 'true' : 'false'}" class="seg-btn ${itemType === 'tv' ? 'active' : ''}" data-t-type="tv">Séries</button>
          </div>

          <div class="filter-controls">
            <form class="inline-search-group" id="torrents-q-form" role="search">
              <input type="text" inputmode="search" id="torrents-q" class="input-control" placeholder="Filtrar release, IMDb..." aria-label="Filtrar releases por nome ou IMDb" value="${esc(q)}">
              <button type="submit" class="btn btn-ghost btn-sm">Filtrar</button>
            </form>
            <select class="select-control" id="torrents-provider" aria-label="Filtrar por provedor">
              <option value="">Todos os provedores</option>
              ${providers.map((p) => `<option value="${esc(p.slug)}" ${p.slug === provider ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
            </select>
            <select class="select-control" id="torrents-lang" aria-label="Filtrar por idioma">
              <option value="">Todos os idiomas</option>
              <option value="pt" ${language === 'pt' ? 'selected' : ''}>Português / Dublado</option>
              <option value="en" ${language === 'en' ? 'selected' : ''}>Inglês</option>
            </select>
            ${
              hasFilters
                ? `<a href="/torrents" class="btn btn-subtle btn-sm" data-link>Limpar filtros</a>`
                : ''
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
              <div class="torrent-list">${items.map((t) => renderTorrentRow(t, { showThumb: true, showTitleLink: true })).join('')}</div>
              ${renderPagination({ page, totalPages, onPageHref: (p) => buildUrl({ page: p }) })}
            `
            : `
              <div class="empty-box">
                <h2 class="empty-title">Nenhum torrent encontrado</h2>
                <p class="empty-desc">Nenhum release corresponde aos filtros atuais.</p>
                ${
                  hasFilters
                    ? `<div class="empty-actions"><a href="/torrents" class="btn btn-primary" data-link>Limpar filtros</a></div>`
                    : ''
                }
              </div>
            `
        }
      </div>
    </section>
  `;

  rootEl.querySelectorAll('[data-t-type]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(buildUrl({ item_type: btn.dataset.tType, page: 1 })));
  });

  const qForm = document.getElementById('torrents-q-form');
  const qInput = document.getElementById('torrents-q');
  if (qForm && qInput) {
    qForm.addEventListener('submit', (e) => {
      e.preventDefault();
      navigate(buildUrl({ q: qInput.value.trim(), page: 1 }));
    });
  }
  const provSel = document.getElementById('torrents-provider');
  if (provSel) provSel.addEventListener('change', () => navigate(buildUrl({ provider: provSel.value, page: 1 })));
  const langSel = document.getElementById('torrents-lang');
  if (langSel) langSel.addEventListener('change', () => navigate(buildUrl({ language: langSel.value, page: 1 })));
}

async function renderSearch(params, signal, { bypassCache = false, softTransition = false } = {}) {
  setActiveNav('');
  const q = (params.get('q') || '').trim();
  const itemType = params.get('item_type') || '';
  const source = params.get('source') === 'torrents' ? 'torrents' : 'all';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);

  searchInput.value = q;
  syncSearchInputUI();
  document.title = q ? `Busca: ${q} — BeTor Catálogo` : 'Buscar — BeTor Catálogo';

  if (!q) {
    rootEl.innerHTML = `
      <div class="page-header">
        <div class="container">
          <h1 class="page-title">Buscar no catálogo</h1>
          <p class="page-subtitle">Digite o nome de qualquer filme, série, anime ou código IMDb/TMDB para pesquisar.</p>
          <form class="search-hero-form" id="search-page-form" role="search">
            <input type="text" inputmode="search" id="search-page-input" class="input-control" placeholder="Ex: Duna, Dexter, tt15239678..." aria-label="Termo de busca">
            <button type="submit" class="btn btn-primary">Buscar</button>
          </form>
        </div>
      </div>
    `;
    const form = document.getElementById('search-page-form');
    const inp = document.getElementById('search-page-input');
    if (form && inp) {
      inp.focus();
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const term = inp.value.trim();
        if (term) navigate(`/buscar?q=${encodeURIComponent(term)}`);
      });
    }
    return;
  }

  const existingGrid = softTransition ? rootEl.querySelector('.poster-grid') : null;
  if (existingGrid) {
    existingGrid.classList.add('is-loading');
  } else {
    rootEl.innerHTML = renderLoadingGrid(12);
  }

  const qs = new URLSearchParams();
  qs.set('q', q);
  qs.set('page', String(page));
  if (itemType) qs.set('item_type', itemType);
  if (source === 'torrents') qs.set('source', 'torrents');

  const data = await fetchJSON(`/v1/catalog/search?${qs.toString()}`, { signal, useCache: !bypassCache });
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
          <div class="segmented" role="tablist" aria-label="Filtrar por tipo">
            <button type="button" role="tab" aria-selected="${!itemType ? 'true' : 'false'}" class="seg-btn ${!itemType ? 'active' : ''}" data-s-type="">Todos</button>
            <button type="button" role="tab" aria-selected="${itemType === 'movie' ? 'true' : 'false'}" class="seg-btn ${itemType === 'movie' ? 'active' : ''}" data-s-type="movie">Filmes</button>
            <button type="button" role="tab" aria-selected="${itemType === 'tv' ? 'true' : 'false'}" class="seg-btn ${itemType === 'tv' ? 'active' : ''}" data-s-type="tv">Séries</button>
          </div>

          <div class="segmented" role="tablist" aria-label="Filtrar por disponibilidade">
            <button type="button" role="tab" aria-selected="${source === 'all' ? 'true' : 'false'}" class="seg-btn ${source === 'all' ? 'active' : ''}" data-s-source="all">Catálogo Completo</button>
            <button type="button" role="tab" aria-selected="${source === 'torrents' ? 'true' : 'false'}" class="seg-btn ${source === 'torrents' ? 'active' : ''}" data-s-source="torrents">Só com Torrents</button>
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
            ${
              totalTorrents > torrents.length
                ? `<a href="/torrents?q=${encodeURIComponent(q)}${itemType ? `&item_type=${encodeURIComponent(itemType)}` : ''}" class="section-link" data-link>Ver todos os ${fmtNumber(totalTorrents)} torrents →</a>`
                : ''
            }
          </div>
          <div class="torrent-list">
            ${torrents.map((t) => renderTorrentRow(t, { showThumb: true, showTitleLink: true })).join('')}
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
            <div class="empty-actions">
              ${
                source === 'torrents'
                  ? `<a href="${esc(buildUrl({ source: 'all', page: 1 }))}" class="btn btn-primary" data-link>Buscar no Catálogo Completo</a>`
                  : `<a href="/filmes" class="btn btn-ghost" data-link>Explorar filmes</a>`
              }
            </div>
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

async function renderDetail(mediaType, tmdbID, signal, { bypassCache = false } = {}) {
  setActiveNav(mediaType === 'tv' ? 'series' : 'movies');
  rootEl.innerHTML = `<div class="skeleton-hero"></div>${renderLoadingTorrentList(5)}`;

  const data = await fetchJSON(`/v1/catalog/title/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbID)}`, {
    signal,
    useCache: !bypassCache,
  });
  const t = data.title;
  const torrents = Array.isArray(data.torrents) ? data.torrents : [];
  const seasons = Array.isArray(data.available_seasons) ? data.available_seasons : [];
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
                  ${p.logo_url ? `<img class="watch-logo" src="${esc(p.logo_url)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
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

  const backTarget = describeBackTarget(previousAppPath, t.item_type);
  const seasonCounts = countTorrentsBySeason(torrents, seasons);
  const availableQualities = extractAvailableQualities(torrents);
  const availableProviders = [];
  const provSeen = new Set();
  for (const item of torrents) {
    if (item.provider_slug && !provSeen.has(item.provider_slug)) {
      provSeen.add(item.provider_slug);
      availableProviders.push({ slug: item.provider_slug, label: item.provider_label || item.provider_slug });
    }
  }
  availableProviders.sort((a, b) => a.label.localeCompare(b.label));

  const detailState = {
    season: 'all',
    quality: '',
    provider: '',
    language: '',
    query: '',
    sort: 'recent',
    visibleLimit: DETAIL_TORRENTS_INITIAL,
  };

  rootEl.innerHTML = `
    <section class="detail-hero">
      ${t.backdrop_url ? `<img class="detail-backdrop" src="${esc(t.backdrop_url)}" alt="" fetchpriority="high" referrerpolicy="no-referrer">` : ''}
      <div class="detail-scrim" aria-hidden="true"></div>
      <div class="detail-hero-inner">
        <a href="${esc(backTarget.href)}" class="back-link" data-link>← ${esc(backTarget.label)}</a>
        <div class="detail-grid">
          ${
            t.poster_url
              ? `<img class="detail-poster" src="${esc(t.poster_url)}" alt="${esc(t.title)}" data-fallback-type="${t.item_type}" data-fallback-title="${esc(t.title)}" fetchpriority="high" referrerpolicy="no-referrer">`
              : `<div class="detail-poster poster-placeholder"><span class="poster-placeholder-type">${mediaLabel(t.item_type)}</span><span class="poster-placeholder-title">${esc(t.title)}</span></div>`
          }
          <div>
            <h1 class="detail-title">${esc(t.title)}</h1>
            ${t.original_title && t.original_title !== t.title ? `<p class="detail-original">${esc(t.original_title)}</p>` : ''}
            <div class="detail-meta-row">${metaParts.join('<span class="meta-dot" aria-hidden="true">·</span>')}</div>
            ${t.genres?.length ? `<div class="detail-genres">${t.genres.map(esc).join(' · ')}</div>` : ''}
            ${t.tagline ? `<p class="detail-tagline">"${esc(t.tagline)}"</p>` : ''}
            <p class="detail-overview">${esc(t.overview || 'Sinopse ainda não disponível em português para este título.')}</p>
            ${
              t.directors?.length
                ? `<div class="detail-credits"><strong>${t.item_type === 'tv' ? 'Criação' : 'Direção'}:</strong> ${t.directors.map(esc).join(', ')}</div>`
                : ''
            }
            ${
              torrents.length > 0
                ? `<div class="detail-quick-actions">
                     <a href="#detail-torrents" class="btn btn-primary btn-sm" id="jump-to-torrents">Ver ${fmtNumber(torrents.length)} ${torrents.length === 1 ? 'torrent' : 'torrents'}</a>
                   </div>`
                : ''
            }
            ${watchHtml}
          </div>
        </div>
      </div>
    </section>

    <section class="section" id="detail-torrents">
      <div class="container">
        <div class="section-header">
          <div>
            <h2 class="section-title">Torrents no BeTor (${fmtNumber(torrents.length)})</h2>
            <p class="section-sub">${torrents.length > 0 ? 'Filtre por temporada, qualidade ou provedor e abra ou copie o link magnet' : 'Índice atualizado automaticamente a partir dos provedores BeTor'}</p>
          </div>
        </div>

        ${
          torrents.length > 0
            ? `
              ${
                seasons.length > 1
                  ? `
                <div class="season-tabs" id="detail-season-tabs" role="tablist" aria-label="Filtrar torrents por temporada">
                  <button type="button" role="tab" aria-selected="true" class="season-tab active" data-season="all">Todas (${fmtNumber(torrents.length)})</button>
                  ${seasons
                    .map(
                      (s) =>
                        `<button type="button" role="tab" aria-selected="false" class="season-tab" data-season="${s}">Temporada ${s} (${fmtNumber(seasonCounts.get(Number(s)) || 0)})</button>`
                    )
                    .join('')}
                </div>`
                  : ''
              }
              ${
                torrents.length > 4
                  ? `
                <div class="detail-torrent-toolbar">
                  <div class="detail-torrent-filters">
                    <input type="text" inputmode="search" id="detail-t-search" class="input-control" placeholder="Filtrar episódio, grupo..." aria-label="Filtrar torrents deste título">
                    ${
                      availableQualities.length > 1
                        ? `<select class="select-control" id="detail-t-quality" aria-label="Filtrar por qualidade">
                             <option value="">Qualidade</option>
                             ${availableQualities.map((qTag) => `<option value="${esc(qTag)}">${esc(qTag)}</option>`).join('')}
                           </select>`
                        : ''
                    }
                    ${
                      availableProviders.length > 1
                        ? `<select class="select-control" id="detail-t-provider" aria-label="Filtrar por provedor">
                             <option value="">Provedor</option>
                             ${availableProviders.map((p) => `<option value="${esc(p.slug)}">${esc(p.label)}</option>`).join('')}
                           </select>`
                        : ''
                    }
                    <select class="select-control" id="detail-t-sort" aria-label="Ordenar torrents">
                      <option value="recent">Mais recentes</option>
                      <option value="size_desc">Maior tamanho</option>
                      <option value="size_asc">Menor tamanho</option>
                    </select>
                    <button type="button" class="btn btn-subtle btn-sm" id="detail-t-reset" hidden>Limpar</button>
                  </div>
                  <div class="detail-torrent-summary" id="detail-t-summary"></div>
                </div>`
                  : ''
              }
              <div id="detail-torrent-list-wrap"></div>
            `
            : `
              <div class="empty-box">
                <h2 class="empty-title">Ainda sem torrents indexados para este título</h2>
                <p class="empty-desc">Este título faz parte do catálogo completo TMDB, mas nenhum provedor indexado pelo BeTor publicou links magnet vinculados ao ID ${esc(t.tmdb_id)} até o momento.</p>
                <div class="empty-actions">
                  <a href="/torrents?q=${encodeURIComponent(t.title)}" class="btn btn-ghost" data-link>Buscar "${esc(t.title)}" nos releases</a>
                </div>
              </div>
            `
        }
      </div>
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
              .map((s) => {
                const count = seasonCounts.get(Number(s.season_number)) || 0;
                const interactive = count > 0 && seasons.length > 1;
                const tag = interactive ? 'button' : 'div';
                const attrs = interactive
                  ? `type="button" class="season-card is-interactive" data-jump-season="${s.season_number}"`
                  : `class="season-card"`;
                return `
                  <${tag} ${attrs}>
                    ${
                      s.poster_url
                        ? `<img class="season-poster" src="${esc(toThumb(s.poster_url, 'w185'))}" alt="" data-fallback-badge="T${s.season_number}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
                        : `<div class="season-poster torrent-thumb-empty">T${s.season_number}</div>`
                    }
                    <div>
                      <div class="season-name">${esc(s.name)}</div>
                      <div class="season-meta">${s.episode_count > 0 ? `${s.episode_count} eps` : 'Em breve'}${s.year ? ` · ${esc(s.year)}` : ''}</div>
                      ${count > 0 ? `<div class="season-torrents-note">${count} ${count === 1 ? 'torrent' : 'torrents'}</div>` : ''}
                    </div>
                  </${tag}>`;
              })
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
                <div class="cast-info">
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

  // Smooth jump to torrents section
  const jumpBtn = document.getElementById('jump-to-torrents');
  if (jumpBtn) {
    jumpBtn.addEventListener('click', (e) => {
      e.preventDefault();
      document.getElementById('detail-torrents')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // Interactive Detail Torrents List (filter, sort, season tabs, progressive show-more)
  const listWrap = document.getElementById('detail-torrent-list-wrap');
  const summaryEl = document.getElementById('detail-t-summary');
  const resetBtn = document.getElementById('detail-t-reset');
  const tabsEl = document.getElementById('detail-season-tabs');

  const renderDetailTorrents = () => {
    if (!listWrap) return;
    const filtered = filterTitleTorrents(torrents, detailState);
    const hasFilter = Boolean(
      detailState.season !== 'all' ||
        detailState.quality ||
        detailState.provider ||
        detailState.language ||
        detailState.query ||
        detailState.sort !== 'recent'
    );
    if (resetBtn) resetBtn.hidden = !hasFilter;

    const showing = filtered.slice(0, detailState.visibleLimit);
    if (summaryEl) {
      summaryEl.textContent =
        filtered.length === torrents.length
          ? `Exibindo ${fmtNumber(showing.length)} de ${fmtNumber(filtered.length)}`
          : `${fmtNumber(filtered.length)} de ${fmtNumber(torrents.length)} releases`;
    }

    if (filtered.length === 0) {
      listWrap.innerHTML = `
        <div class="empty-box">
          <h3 class="empty-title">Nenhum release encontrado com esses filtros</h3>
          <p class="empty-desc">Tente remover um filtro para ver todos os ${fmtNumber(torrents.length)} torrents disponíveis.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary btn-sm" data-detail-clear-all>Mostrar todos os torrents</button>
          </div>
        </div>
      `;
      return;
    }

    const remaining = filtered.length - showing.length;
    listWrap.innerHTML = `
      <div class="torrent-list" id="detail-torrent-list">
        ${showing.map((item) => renderTorrentRow(item, { showThumb: false, showTitleLink: false })).join('')}
      </div>
      ${
        remaining > 0
          ? `
        <div class="torrent-list-footer">
          <button type="button" class="btn btn-ghost btn-sm" data-show-more-torrents>Mostrar mais (+${Math.min(DETAIL_TORRENTS_STEP, remaining)})</button>
          ${
            remaining > DETAIL_TORRENTS_STEP
              ? `<button type="button" class="btn btn-subtle btn-sm" data-show-all-torrents>Ver todos (${fmtNumber(filtered.length)})</button>`
              : ''
          }
        </div>`
          : ''
      }
    `;
  };

  const resetDetailFilters = () => {
    detailState.season = 'all';
    detailState.quality = '';
    detailState.provider = '';
    detailState.language = '';
    detailState.query = '';
    detailState.sort = 'recent';
    detailState.visibleLimit = DETAIL_TORRENTS_INITIAL;
    const sInp = document.getElementById('detail-t-search');
    if (sInp) sInp.value = '';
    const qSel = document.getElementById('detail-t-quality');
    if (qSel) qSel.value = '';
    const pSel = document.getElementById('detail-t-provider');
    if (pSel) pSel.value = '';
    const sortSel = document.getElementById('detail-t-sort');
    if (sortSel) sortSel.value = 'recent';
    if (tabsEl) {
      tabsEl.querySelectorAll('.season-tab').forEach((b) => {
        const isAll = b.dataset.season === 'all';
        b.classList.toggle('active', isAll);
        b.setAttribute('aria-selected', isAll ? 'true' : 'false');
      });
    }
    renderDetailTorrents();
  };

  const selectSeason = (seasonVal) => {
    detailState.season = String(seasonVal);
    detailState.visibleLimit = DETAIL_TORRENTS_INITIAL;
    if (tabsEl) {
      tabsEl.querySelectorAll('.season-tab').forEach((b) => {
        const active = b.dataset.season === String(seasonVal);
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
    renderDetailTorrents();
  };

  if (torrents.length > 0) {
    renderDetailTorrents();
  }

  if (tabsEl) {
    tabsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-season]');
      if (!btn) return;
      selectSeason(btn.dataset.season);
    });
  }

  const dSearch = document.getElementById('detail-t-search');
  if (dSearch) {
    dSearch.addEventListener('input', () => {
      detailState.query = dSearch.value;
      detailState.visibleLimit = DETAIL_TORRENTS_INITIAL;
      renderDetailTorrents();
    });
  }
  const dQuality = document.getElementById('detail-t-quality');
  if (dQuality) {
    dQuality.addEventListener('change', () => {
      detailState.quality = dQuality.value;
      detailState.visibleLimit = DETAIL_TORRENTS_INITIAL;
      renderDetailTorrents();
    });
  }
  const dProvider = document.getElementById('detail-t-provider');
  if (dProvider) {
    dProvider.addEventListener('change', () => {
      detailState.provider = dProvider.value;
      detailState.visibleLimit = DETAIL_TORRENTS_INITIAL;
      renderDetailTorrents();
    });
  }
  const dSort = document.getElementById('detail-t-sort');
  if (dSort) {
    dSort.addEventListener('change', () => {
      detailState.sort = dSort.value;
      renderDetailTorrents();
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', resetDetailFilters);
  }
  if (listWrap) {
    listWrap.addEventListener('click', (e) => {
      if (e.target.closest('[data-show-more-torrents]')) {
        detailState.visibleLimit += DETAIL_TORRENTS_STEP;
        renderDetailTorrents();
        return;
      }
      if (e.target.closest('[data-show-all-torrents]')) {
        detailState.visibleLimit = torrents.length;
        renderDetailTorrents();
        return;
      }
      if (e.target.closest('[data-detail-clear-all]')) {
        resetDetailFilters();
      }
    });
  }

  rootEl.querySelectorAll('[data-jump-season]').forEach((cardBtn) => {
    cardBtn.addEventListener('click', () => {
      selectSeason(cardBtn.dataset.jumpSeason);
      document.getElementById('detail-torrents')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

// ===== Instant Search Popover =====
function hidePopover() {
  searchPopover.hidden = true;
  searchPopover.innerHTML = '';
  popoverActiveIndex = -1;
  searchInput.setAttribute('aria-expanded', 'false');
  searchInput.removeAttribute('aria-activedescendant');
}

function getPopoverOptions() {
  return Array.from(searchPopover.querySelectorAll('.search-popover-item, .search-popover-footer'));
}

function setPopoverActive(nextIdx) {
  const options = getPopoverOptions();
  options.forEach((el, i) => {
    const active = i === nextIdx;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  popoverActiveIndex = nextIdx;
  if (nextIdx >= 0 && options[nextIdx]) {
    const activeEl = options[nextIdx];
    searchInput.setAttribute('aria-activedescendant', activeEl.id);
    activeEl.scrollIntoView({ block: 'nearest' });
  } else {
    searchInput.removeAttribute('aria-activedescendant');
  }
}

async function runInstantSearch(query) {
  const clean = query.trim();
  if (clean.length < 2) {
    hidePopover();
    return;
  }
  if (instantAbort) instantAbort.abort();
  instantAbort = new AbortController();

  searchPopover.innerHTML = `<div class="search-popover-loading">Buscando "${esc(clean)}"...</div>`;
  searchPopover.hidden = false;
  popoverActiveIndex = -1;
  searchInput.setAttribute('aria-expanded', 'true');

  try {
    const data = await fetchJSON(`/v1/catalog/search?q=${encodeURIComponent(clean)}&size=6`, {
      signal: instantAbort.signal,
    });
    const titles = (data.titles || []).slice(0, 6);
    if (document.activeElement !== searchInput) {
      hidePopover();
      return;
    }

    if (titles.length === 0) {
      searchPopover.innerHTML = `
        <div class="search-popover-empty">Nenhum título encontrado para "${esc(clean)}"</div>
      `;
    } else {
      searchPopover.innerHTML = `
        ${titles
          .map((item, idx) => {
            const type = item.item_type === 'tv' ? 'tv' : 'movie';
            const href = `/titulo/${type}/${encodeURIComponent(item.tmdb_id)}`;
            const thumb = item.poster_url ? toThumb(item.poster_url, 'w185') : '';
            const count = Number(item.torrent_count || 0);
            const meta = [mediaLabel(type), item.year, item.vote_average > 0 ? `★ ${Number(item.vote_average).toFixed(1)}` : '']
              .filter(Boolean)
              .join(' · ');
            return `
              <a href="${href}" id="sp-opt-${idx}" class="search-popover-item" data-link role="option" aria-selected="false">
                ${
                  thumb
                    ? `<img class="search-popover-thumb" src="${esc(thumb)}" alt="" data-fallback-type="${type}" loading="lazy" referrerpolicy="no-referrer">`
                    : `<div class="search-popover-thumb-empty">${type === 'tv' ? 'TV' : 'F'}</div>`
                }
                <div class="search-popover-text">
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
        <a href="/buscar?q=${encodeURIComponent(clean)}" id="sp-opt-all" class="search-popover-footer" data-link role="option" aria-selected="false">
          Ver todos os resultados para "${esc(clean)}" →
        </a>
      `;
    }
    searchPopover.hidden = false;
    rewriteLinksWithBase(searchPopover);
    searchInput.setAttribute('aria-expanded', 'true');
  } catch (err) {
    if (err.name !== 'AbortError') hidePopover();
  }
}

// ===== Router =====
async function renderRoute({ bypassCache = false } = {}) {
  if (routeAbort) routeAbort.abort();
  routeAbort = new AbortController();
  const { signal } = routeAbort;

  let url = new URL(window.location.href);
  if (url.hash && url.hash.startsWith('#/')) {
    const hashTarget = new URL(url.hash.slice(1), window.location.origin);
    const cleanTarget = `${stripBasePath(hashTarget.pathname, BASE_PATH)}${hashTarget.search}`;
    history.replaceState({}, '', withBasePath(cleanTarget, BASE_PATH));
    url = new URL(window.location.href);
  }
  const pathname = stripBasePath(url.pathname, BASE_PATH);
  const nextRouteKey = pathname;
  const softTransition = nextRouteKey === currentRouteKey && !bypassCache;
  currentRouteKey = nextRouteKey;
  currentFullPath = `${pathname}${url.search}`;

  // Clear header search input when leaving /buscar so stale queries don't linger
  if (pathname !== '/buscar' && searchInput.value) {
    searchInput.value = '';
    syncSearchInputUI();
  }

  try {
    if (pathname === '/') {
      await renderHome(signal, { bypassCache });
      rewriteLinksWithBase(rootEl);
      return;
    }
    if (pathname === '/filmes') {
      await renderBrowse('movie', url.searchParams, signal, { bypassCache, softTransition });
      rewriteLinksWithBase(rootEl);
      return;
    }
    if (pathname === '/series') {
      await renderBrowse('tv', url.searchParams, signal, { bypassCache, softTransition });
      rewriteLinksWithBase(rootEl);
      return;
    }
    if (pathname === '/torrents') {
      await renderTorrents(url.searchParams, signal, { bypassCache, softTransition });
      rewriteLinksWithBase(rootEl);
      return;
    }
    if (pathname === '/buscar') {
      await renderSearch(url.searchParams, signal, { bypassCache, softTransition });
      rewriteLinksWithBase(rootEl);
      return;
    }
    const detailMatch = pathname.match(/^\/titulo\/(movie|tv)\/([0-9]+|tt[0-9]+)$/i);
    if (detailMatch) {
      await renderDetail(detailMatch[1].toLowerCase(), detailMatch[2], signal, { bypassCache });
      rewriteLinksWithBase(rootEl);
      return;
    }

    setActiveNav('');
    rootEl.innerHTML = `
      <section class="section">
        <div class="container">
          <div class="empty-box">
            <h1 class="empty-title">Página não encontrada</h1>
            <p class="empty-desc">O endereço acessado não existe no catálogo.</p>
            <div class="empty-actions"><a href="/" class="btn btn-primary" data-link>Voltar para o início</a></div>
          </div>
        </div>
      </section>
    `;
    rewriteLinksWithBase(rootEl);
  } catch (err) {
    if (err.name === 'AbortError') return;
    rootEl.innerHTML = `
      <section class="section">
        <div class="container">
          <div class="empty-box">
            <h1 class="empty-title">${err.status === 404 ? 'Título não encontrado' : 'Erro ao carregar o catálogo'}</h1>
            <p class="empty-desc">${err.status === 404 ? 'Não encontramos esse filme ou série no catálogo.' : 'Não foi possível carregar os dados agora. Tente novamente em instantes.'}</p>
            <div class="empty-actions">
              ${err.status !== 404 ? `<button type="button" class="btn btn-primary" data-retry-route>Tentar novamente</button>` : ''}
              <a href="/" class="btn ${err.status === 404 ? 'btn-primary' : 'btn-ghost'}" data-link>Ir para o início</a>
            </div>
          </div>
        </div>
      </section>
    `;
    rewriteLinksWithBase(rootEl);
  }
}

// ===== Global Event Delegation =====
document.addEventListener('click', (e) => {
  const retryBtn = e.target.closest('[data-retry-route]');
  if (retryBtn) {
    e.preventDefault();
    renderRoute({ bypassCache: true });
    return;
  }

  const copyBtn = e.target.closest('[data-copy-magnet]');
  if (copyBtn) {
    e.preventDefault();
    copyText(copyBtn.dataset.copyMagnet, copyBtn);
    return;
  }

  const link = e.target.closest('a[data-link]');
  if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
    const href = link.getAttribute('href');
    if (href && href.startsWith('/')) {
      e.preventDefault();
      navigate(href);
    }
    return;
  }

  if (!searchForm.contains(e.target)) {
    hidePopover();
  }
});

searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const options = getPopoverOptions();
  if (!searchPopover.hidden && popoverActiveIndex >= 0 && options[popoverActiveIndex]) {
    const href = options[popoverActiveIndex].getAttribute('href');
    if (href) {
      navigate(href);
      return;
    }
  }
  const q = searchInput.value.trim();
  if (!q) {
    navigate('/buscar');
    return;
  }
  navigate(`/buscar?q=${encodeURIComponent(q)}`);
});

searchInput.addEventListener('input', () => {
  syncSearchInputUI();
  clearTimeout(instantTimer);
  const val = searchInput.value;
  if (val.trim().length < 2) {
    hidePopover();
    return;
  }
  instantTimer = setTimeout(() => runInstantSearch(val), 200);
});

searchInput.addEventListener('focus', () => {
  if (searchInput.value.trim().length >= 2 && searchPopover.hidden) {
    runInstantSearch(searchInput.value);
  }
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    hidePopover();
    searchInput.blur();
    return;
  }
  if (searchPopover.hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
    const options = getPopoverOptions();
    if (options.length === 0) return;
    e.preventDefault();
    const nextIdx = stepPopoverIndex(popoverActiveIndex, e.key, options.length);
    setPopoverActive(nextIdx);
  }
});

if (searchClearBtn) {
  searchClearBtn.addEventListener('click', () => {
    searchInput.value = '';
    syncSearchInputUI();
    hidePopover();
    searchInput.focus();
  });
}

document.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  const tag = active?.tagName;
  const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable;
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
    e.preventDefault();
    searchInput.focus();
  }
});

if (scrollTopBtn) {
  let scrollTicking = false;
  window.addEventListener(
    'scroll',
    () => {
      if (scrollTicking) return;
      scrollTicking = true;
      requestAnimationFrame(() => {
        scrollTopBtn.hidden = window.scrollY < 560;
        scrollTicking = false;
      });
    },
    { passive: true }
  );
  scrollTopBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

window.addEventListener('popstate', () => renderRoute());

rewriteLinksWithBase(document.getElementById('site-header'));
syncSearchInputUI();
renderRoute();
