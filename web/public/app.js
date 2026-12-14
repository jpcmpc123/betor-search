(() => {
  const mainEl = document.getElementById('app-main');
  const headerCounterEl = document.getElementById('header-catalog-count');
  const headerSearchFocusBtn = document.getElementById('header-search-focus');
  const toastRegionEl = document.getElementById('toast-region');

  const isStaticMode =
    document.querySelector('meta[name="betor-mode"]')?.getAttribute('content') === 'static' ||
    window.location.hostname.endsWith('.github.io');

  if (isStaticMode) {
    document.querySelectorAll('[data-server-only]').forEach((el) => {
      el.hidden = true;
    });
  }

  const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';
  const TMDB_BACKDROP_BASE = 'https://image.tmdb.org/t/p/w1280';

  const state = {
    providers: [],
    providersLoaded: false,
    activeController: null,
    suggestController: null,
    suggestTimer: null,
    detailData: null,
    detailSeasonFilter: 0,
    detailProviderFilter: '',
  };

  const staticCache = {
    homePromise: null,
    titlesPromise: null,
    torrentsPromise: null,
    providerLabelMap: new Map(),
  };

  function routeHref(route) {
    if (!route || !route.startsWith('/')) return '#/';
    return isStaticMode ? `#${route}` : route;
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

  async function fetchStaticJson(relPath) {
    const resp = await fetch(relPath);
    if (!resp.ok) {
      const err = new Error(`Erro HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }

  async function getStaticHome() {
    if (!staticCache.homePromise) {
      staticCache.homePromise = fetchStaticJson('./data/home.json').then((data) => {
        if (Array.isArray(data.providers)) {
          data.providers.forEach((p) => staticCache.providerLabelMap.set(p.slug, p.label));
        }
        return data;
      });
    }
    return staticCache.homePromise;
  }

  async function getStaticTitlesIndex() {
    if (!staticCache.titlesPromise) {
      staticCache.titlesPromise = fetchStaticJson('./data/titles.json').then((raw) => {
        const providerMap = new Map();
        (raw.providers || []).forEach((p) => {
          providerMap.set(p.slug, p.label);
          staticCache.providerLabelMap.set(p.slug, p.label);
        });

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
      });
    }
    return staticCache.titlesPromise;
  }

  async function getStaticTorrentsIndex() {
    if (!staticCache.torrentsPromise) {
      staticCache.torrentsPromise = (async () => {
        const titlesIdx = await getStaticTitlesIndex();
        const chunkCount = Number(titlesIdx.meta.chunk_count || 1);
        const chunks = await Promise.all(
          Array.from({ length: chunkCount }, (_, i) => fetchStaticJson(`./data/torrents-${i}.json`))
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
              _key: key,
              _norm: normalizeSearchText(`${r[5] || ''} ${titleText} ${originalTitle} ${slug} ${providerLabel} ${r[3] || ''} ${tmdbID}`),
            });
          }
        }
        return { titlesIdx, torrents: all };
      })();
    }
    return staticCache.torrentsPromise;
  }

  async function staticApiGet(pathWithQuery) {
    const parsed = new URL(pathWithQuery, 'http://localhost');
    const pathname = parsed.pathname;
    const sp = parsed.searchParams;

    if (pathname === '/v1/catalog/home') {
      return getStaticHome();
    }

    if (pathname === '/v1/catalog/providers') {
      const home = await getStaticHome();
      return { items: home.providers || [] };
    }

    if (pathname === '/v1/catalog/titles') {
      const idx = await getStaticTitlesIndex();
      const itemType = sp.get('item_type') || '';
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const page = Math.max(1, Number(sp.get('page') || '1') || 1);
      const size = Math.min(48, Math.max(1, Number(sp.get('size') || '24') || 24));

      const source = itemType === 'movie' ? idx.movies : itemType === 'tv' ? idx.series : idx.titles;
      const filtered = source.filter((t) => {
        if (provider && !t.providers.includes(provider)) return false;
        if (language && !matchesLanguageList(t.languages, language)) return false;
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

    if (pathname === '/v1/catalog/torrents') {
      const { torrents } = await getStaticTorrentsIndex();
      const q = sp.get('q') || '';
      const itemType = sp.get('item_type') || '';
      const provider = (sp.get('provider') || '').trim().toLowerCase();
      const language = (sp.get('language') || '').trim().toLowerCase();
      const season = Number(sp.get('season') || '0') || 0;
      const page = Math.max(1, Number(sp.get('page') || '1') || 1);
      const size = Math.min(50, Math.max(1, Number(sp.get('size') || '24') || 24));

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
      const page = Math.max(1, Number(sp.get('page') || '1') || 1);
      const size = Math.min(50, Math.max(1, Number(sp.get('size') || '24') || 24));

      const tokens = normalizeSearchText(q).split(' ').filter(Boolean);
      const exactId = classifyQueryId(q);

      // Fast path for live search suggestions (size <= 6): query only titles.json!
      if (size <= 6 && tokens.length > 0) {
        const idx = await getStaticTitlesIndex();
        const source = itemType === 'movie' ? idx.movies : itemType === 'tv' ? idx.series : idx.titles;
        const matchedTitles = source.filter((t) => {
          if (provider && !t.providers.includes(provider)) return false;
          if (language && !matchesLanguageList(t.languages, language)) return false;
          const idMatch =
            (exactId.imdbID && t.imdb_id.toLowerCase() === exactId.imdbID) ||
            (exactId.tmdbID && t.tmdb_id === exactId.tmdbID);
          return idMatch || tokens.every((tok) => t._norm.includes(tok));
        });
        const totalTorrents = matchedTitles.reduce((sum, t) => sum + (t.torrent_count || 0), 0);
        return {
          query: q,
          titles: matchedTitles.slice(0, size),
          torrents: [],
          total_titles: matchedTitles.length,
          total_torrents: totalTorrents,
          page: 1,
          size,
          tmdb_only: [],
          tmdb_enabled: Boolean(idx.meta.tmdb_enabled),
        };
      }

      const { titlesIdx, torrents } = await getStaticTorrentsIndex();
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
        return tokens.every((tok) => t._norm.includes(tok));
      });

      const start = (page - 1) * size;
      return {
        query: q,
        titles: matchedTitles.slice(0, 24),
        torrents: matchedTorrents.slice(start, start + size),
        total_titles: matchedTitles.length,
        total_torrents: matchedTorrents.length,
        page,
        size,
        tmdb_only: [],
        tmdb_enabled: Boolean(titlesIdx.meta.tmdb_enabled),
      };
    }

    const detailMatch = pathname.match(/^\/v1\/catalog\/title\/(movie|tv)\/([0-9]+)$/);
    if (detailMatch) {
      const { titlesIdx, torrents } = await getStaticTorrentsIndex();
      const key = `${detailMatch[1]}:${detailMatch[2]}`;
      const titleObj = titlesIdx.byKey.get(key);
      if (!titleObj) {
        const err = new Error('Título não encontrado');
        err.status = 404;
        throw err;
      }
      const titleTorrents = torrents.filter((t) => t._key === key);
      const seasonsSet = new Set();
      const langSet = new Set();
      const provSet = new Set();
      for (const t of titleTorrents) {
        t.seasons.forEach((s) => seasonsSet.add(s));
        t.languages.forEach((l) => langSet.add(l));
        if (t.provider_slug) provSet.add(t.provider_slug);
      }
      return {
        title: titleObj,
        available_seasons: Array.from(seasonsSet).sort((a, b) => a - b),
        available_languages: Array.from(langSet).sort(),
        available_providers: Array.from(provSet).sort(),
        torrents: titleTorrents,
        tmdb_enabled: Boolean(titlesIdx.meta.tmdb_enabled),
      };
    }

    const err = new Error('Rota estática não encontrada');
    err.status = 404;
    throw err;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(raw, allowMagnet = false) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (trimmed.startsWith('/')) return trimmed;
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
      if (allowMagnet && parsed.protocol === 'magnet:') {
        return trimmed;
      }
    } catch {
      return '';
    }
    return '';
  }

  function formatNumber(n) {
    const num = Number(n || 0);
    return num.toLocaleString('pt-BR');
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (!b || b <= 0) return '';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let idx = 0;
    let val = b;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(idx >= 3 ? 2 : 1)} ${units[idx]}`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'agora mesmo';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `há ${diffMin} min`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `há ${diffHour} ${diffHour === 1 ? 'hora' : 'horas'}`;
    const diffDays = Math.floor(diffHour / 24);
    if (diffDays < 30) return `há ${diffDays} ${diffDays === 1 ? 'dia' : 'dias'}`;
    return new Date(ts).toLocaleDateString('pt-BR');
  }

  function mediaTypeLabel(type) {
    return type === 'tv' ? 'Série' : 'Filme';
  }

  function showToast(message) {
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    toastRegionEl.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 2600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('Link magnet copiado para a área de transferência.');
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        showToast('Link magnet copiado para a área de transferência.');
      } catch {
        showToast('Não foi possível copiar o link magnet.');
      }
      textarea.remove();
    }
  }

  function renderLoading() {
    mainEl.innerHTML = `
      <div class="container loading-shell">
        <div class="skeleton-hero"></div>
        <div class="skeleton-grid">
          ${Array.from({ length: 12 }, () => '<div class="skeleton-card"></div>').join('')}
        </div>
      </div>
    `;
  }

  async function ensureProviders(initialProviders) {
    if (Array.isArray(initialProviders) && initialProviders.length > 0) {
      state.providers = initialProviders;
      state.providersLoaded = true;
      return;
    }
    if (state.providersLoaded) return;
    try {
      const data = await apiGet('/v1/catalog/providers');
      state.providers = Array.isArray(data.items) ? data.items : [];
      state.providersLoaded = true;
      if (state.providers.length > 0 && headerCounterEl && headerCounterEl.textContent.includes('Carregando')) {
        const total = state.providers.reduce((sum, p) => sum + Number(p.count || 0), 0);
        if (total > 0) {
          headerCounterEl.textContent = `${formatNumber(total)} torrents indexados`;
        }
      }
    } catch {
      // Ignore provider dropdown preload failures gracefully
    }
  }

  async function apiGet(path, signal) {
    if (isStaticMode) {
      return staticApiGet(path);
    }
    const resp = await fetch(path, { signal });
    if (!resp.ok) {
      const err = new Error(`Erro HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }

  function updateNavHighlight(pathname) {
    const links = document.querySelectorAll('.nav-link');
    links.forEach((link) => {
      const route = link.getAttribute('data-route');
      const active = route === pathname;
      link.classList.toggle('is-active', active);
    });
  }

  function navigate(pathWithQuery, replace = false) {
    if (isStaticMode) {
      const targetHash = `#${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
      if (replace) {
        window.history.replaceState({}, '', targetHash);
      } else {
        window.location.hash = targetHash;
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
      renderCurrentRoute();
      return;
    }
    if (replace) {
      window.history.replaceState({}, '', pathWithQuery);
    } else {
      window.history.pushState({}, '', pathWithQuery);
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
    renderCurrentRoute();
  }

  function renderSearchControls({
    query = '',
    itemType = '',
    language = '',
    provider = '',
    season = '',
    showSeason = false,
    placeholder = 'Buscar filmes, séries, títulos em português, IMDb ou TMDb...'
  } = {}) {
    const providerOptions = state.providers
      .map((p) => {
        const selected = provider === p.slug ? 'selected' : '';
        return `<option value="${escapeHtml(p.slug)}" ${selected}>${escapeHtml(p.label)} (${formatNumber(p.count)})</option>`;
      })
      .join('');

    return `
      <div class="search-module">
        <div class="search-bar-anchor">
          <form class="search-form" id="search-form" role="search" autocomplete="off">
            <svg class="search-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              type="search"
              id="search-input"
              name="q"
              class="search-input"
              value="${escapeHtml(query)}"
              placeholder="${escapeHtml(placeholder)}"
              aria-label="Buscar filmes, séries ou torrents"
            >
            <button type="button" class="search-clear-btn" id="search-clear" title="Limpar busca" ${query ? '' : 'hidden'}>&times;</button>
            <button type="submit" class="search-submit-btn" id="search-submit">Buscar</button>
          </form>

          <div class="search-suggestions" id="search-suggestions" hidden></div>
        </div>

        <div class="filter-row">
          <div class="segmented-group" id="filter-type" role="group" aria-label="Filtrar por tipo">
            <button type="button" class="segmented-btn ${itemType === '' ? 'is-active' : ''}" data-type="">Todos</button>
            <button type="button" class="segmented-btn ${itemType === 'movie' ? 'is-active' : ''}" data-type="movie">Filmes</button>
            <button type="button" class="segmented-btn ${itemType === 'tv' ? 'is-active' : ''}" data-type="tv">Séries</button>
          </div>

          <select id="filter-language" class="filter-select" aria-label="Filtrar por idioma">
            <option value="" ${language === '' ? 'selected' : ''}>Todos os idiomas</option>
            <option value="pt-br" ${language === 'pt-br' ? 'selected' : ''}>Português (PT-BR)</option>
            <option value="pt" ${language === 'pt' ? 'selected' : ''}>Português / Dual</option>
            <option value="en" ${language === 'en' ? 'selected' : ''}>Inglês (EN)</option>
          </select>

          <select id="filter-provider" class="filter-select" aria-label="Filtrar por provedor">
            <option value="">Todos os provedores</option>
            ${providerOptions}
          </select>

          ${showSeason ? `
            <input
              type="number"
              min="1"
              max="99"
              id="filter-season"
              class="filter-season-input"
              placeholder="Temporada"
              value="${escapeHtml(season)}"
              aria-label="Filtrar por temporada"
            >
          ` : ''}
        </div>
      </div>
    `;
  }

  function renderPosterCard(item) {
    const title = item.title || 'Título sem nome';
    const typeLabel = mediaTypeLabel(item.item_type);
    const posterUrl = safeUrl(item.poster_url);
    const detailHref = item.tmdb_id
      ? `/titulo/${encodeURIComponent(item.item_type || 'movie')}/${encodeURIComponent(item.tmdb_id)}`
      : '#';
    const rating = Number(item.vote_average || 0);

    const posterMarkup = posterUrl
      ? `<img src="${escapeHtml(posterUrl)}" alt="${escapeHtml(title)}" class="poster-img" loading="lazy" data-fallback-title="${escapeHtml(title)}" data-fallback-type="${escapeHtml(typeLabel)}" data-fallback-year="${escapeHtml(item.year || '')}">`
      : renderPosterFallbackMarkup(title, typeLabel, item.year || '');

    return `
      <a href="${escapeHtml(routeHref(detailHref))}" class="title-card" data-route="${escapeHtml(detailHref)}">
        <div class="poster-frame">
          ${posterMarkup}
          ${rating > 0 ? `<span class="poster-rating"><span class="star-icon">&#9733;</span> ${rating.toFixed(1)}</span>` : ''}
          ${item.torrent_count ? `<span class="poster-count">${formatNumber(item.torrent_count)} ${item.torrent_count === 1 ? 'torrent' : 'torrents'}</span>` : ''}
        </div>
        <div class="title-card-meta">
          <h3 class="title-card-name">${escapeHtml(title)}</h3>
          <div class="title-card-sub">
            <span>${escapeHtml(typeLabel)}</span>
            ${item.year ? `<span>&bull; ${escapeHtml(item.year)}</span>` : ''}
          </div>
        </div>
      </a>
    `;
  }

  function renderPosterFallbackMarkup(title, typeLabel, year) {
    return `
      <div class="poster-fallback">
        <span class="poster-fallback-type">${escapeHtml(typeLabel)}</span>
        <span class="poster-fallback-title">${escapeHtml(title)}</span>
        <span class="poster-fallback-year">${escapeHtml(year || 'Catálogo BeTor')}</span>
      </div>
    `;
  }

  function renderTorrentRow(torrent, options = {}) {
    const showThumb = options.showThumb !== false;
    const posterUrl = safeUrl(torrent.poster_url);
    const magnetHref = safeUrl(torrent.magnet_uri, true);
    const providerHref = safeUrl(torrent.provider_url);
    const hasDetail = Boolean(torrent.tmdb_id);
    const detailHref = hasDetail
      ? `/titulo/${encodeURIComponent(torrent.item_type || 'movie')}/${encodeURIComponent(torrent.tmdb_id)}`
      : '';
    const sizeText = formatBytes(torrent.size_bytes);
    const relTime = formatRelativeTime(torrent.inserted_at);
    const typeLabel = mediaTypeLabel(torrent.item_type);

    const tags = Array.isArray(torrent.quality_tags) ? torrent.quality_tags : [];
    const langs = Array.isArray(torrent.languages) ? torrent.languages : [];
    const seasons = Array.isArray(torrent.seasons) ? torrent.seasons : [];

    const imdbHref = torrent.imdb_id ? `https://www.imdb.com/title/${encodeURIComponent(torrent.imdb_id)}/` : '';
    const tmdbHref = torrent.tmdb_id
      ? `https://www.themoviedb.org/${torrent.item_type === 'tv' ? 'tv' : 'movie'}/${encodeURIComponent(torrent.tmdb_id)}`
      : '';

    const thumbMarkup = showThumb ? `
      <a href="${escapeHtml(detailHref ? routeHref(detailHref) : '#')}" class="torrent-thumb-link" ${detailHref ? `data-route="${escapeHtml(detailHref)}"` : ''} aria-label="${escapeHtml(torrent.title)}">
        ${posterUrl
          ? `<img src="${escapeHtml(posterUrl)}" alt="" class="torrent-thumb-img" loading="lazy" data-thumb-fallback="${escapeHtml(typeLabel)}">`
          : `<div class="torrent-thumb-fallback">${escapeHtml(typeLabel)}</div>`
        }
      </a>
    ` : '';

    const titleMarkup = detailHref
      ? `<a href="${escapeHtml(routeHref(detailHref))}" class="torrent-title-link" data-route="${escapeHtml(detailHref)}">${escapeHtml(torrent.title || torrent.release_name)}</a>`
      : `<span class="torrent-title-link">${escapeHtml(torrent.title || torrent.release_name)}</span>`;

    return `
      <article class="torrent-row ${showThumb ? '' : 'no-thumb'}">
        ${thumbMarkup}
        <div class="torrent-main">
          <div class="torrent-top-meta">
            ${titleMarkup}
            <span class="type-badge">${escapeHtml(typeLabel)}</span>
            ${torrent.year ? `<span class="meta-chip">${escapeHtml(torrent.year)}</span>` : ''}
          </div>
          <div class="torrent-release">${escapeHtml(torrent.release_name)}</div>
          <div class="torrent-badges">
            <button type="button" class="meta-chip provider-chip" data-filter-provider="${escapeHtml(torrent.provider_slug)}">
              ${escapeHtml(torrent.provider_label || torrent.provider_slug)}
            </button>
            ${seasons.length > 0 ? `<span class="meta-chip">Temp. ${seasons.map((s) => escapeHtml(s)).join(', ')}</span>` : ''}
            ${sizeText ? `<span class="meta-chip">${escapeHtml(sizeText)}</span>` : ''}
            ${tags.map((tag) => `<span class="meta-chip tag-chip">${escapeHtml(tag)}</span>`).join('')}
            ${langs.map((lang) => `<span class="meta-chip lang-chip">${escapeHtml(lang)}</span>`).join('')}
            ${relTime ? `<span class="meta-chip">${escapeHtml(relTime)}</span>` : ''}
          </div>
        </div>

        <div class="torrent-actions">
          <div class="action-btn-row">
            ${magnetHref ? `
              <a href="${escapeHtml(magnetHref)}" class="btn btn-primary btn-sm">Abrir Magnet</a>
              <button type="button" class="btn btn-secondary btn-sm" data-copy-magnet="${escapeHtml(magnetHref)}">Copiar</button>
            ` : ''}
          </div>
          <div class="ext-links">
            ${providerHref ? `<a href="${escapeHtml(providerHref)}" target="_blank" rel="noopener noreferrer">Fonte</a>` : ''}
            ${imdbHref ? `<a href="${escapeHtml(imdbHref)}" target="_blank" rel="noopener noreferrer">IMDb</a>` : ''}
            ${tmdbHref ? `<a href="${escapeHtml(tmdbHref)}" target="_blank" rel="noopener noreferrer">TMDb</a>` : ''}
          </div>
        </div>
      </article>
    `;
  }

  function renderPagination(currentPage, totalItems, pageSize, onPageHrefBuilder) {
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    if (totalPages <= 1) return '';

    const pages = [];
    const start = Math.max(1, currentPage - 2);
    const end = Math.min(totalPages, currentPage + 2);
    if (start > 1) pages.push(1);
    if (start > 2) pages.push('...');
    for (let p = start; p <= end; p++) pages.push(p);
    if (end < totalPages - 1) pages.push('...');
    if (end < totalPages) pages.push(totalPages);

    return `
      <nav class="pagination" aria-label="Paginação">
        <button type="button" class="page-btn" ${currentPage <= 1 ? 'disabled' : ''} data-page="${currentPage - 1}">&laquo; Anterior</button>
        ${pages.map((p) => {
          if (p === '...') return '<span class="catalog-counter">...</span>';
          const active = p === currentPage ? 'is-active' : '';
          return `<button type="button" class="page-btn ${active}" data-page="${p}" aria-label="Página ${p}">${p}</button>`;
        }).join('')}
        <button type="button" class="page-btn" ${currentPage >= totalPages ? 'disabled' : ''} data-page="${currentPage + 1}">Próxima &raquo;</button>
      </nav>
    `;
  }

  function attachFallbackListeners(root) {
    root.querySelectorAll('img[data-fallback-title]').forEach((img) => {
      img.addEventListener('error', () => {
        const frame = img.parentElement;
        if (!frame) return;
        const markup = renderPosterFallbackMarkup(
          img.getAttribute('data-fallback-title') || '',
          img.getAttribute('data-fallback-type') || 'Filme',
          img.getAttribute('data-fallback-year') || ''
        );
        img.outerHTML = markup;
      }, { once: true });
    });

    root.querySelectorAll('img[data-thumb-fallback]').forEach((img) => {
      img.addEventListener('error', () => {
        const label = img.getAttribute('data-thumb-fallback') || 'BeTor';
        img.outerHTML = `<div class="torrent-thumb-fallback">${escapeHtml(label)}</div>`;
      }, { once: true });
    });
  }

  function wireSearchModule(contextMode, currentParams = {}) {
    const form = document.getElementById('search-form');
    const input = document.getElementById('search-input');
    const clearBtn = document.getElementById('search-clear');
    const suggestionsEl = document.getElementById('search-suggestions');
    const typeGroup = document.getElementById('filter-type');
    const langSelect = document.getElementById('filter-language');
    const provSelect = document.getElementById('filter-provider');
    const seasonInput = document.getElementById('filter-season');

    if (!form || !input) return;

    function currentFilters() {
      const activeTypeBtn = typeGroup ? typeGroup.querySelector('.segmented-btn.is-active') : null;
      return {
        q: input.value.trim(),
        item_type: activeTypeBtn ? (activeTypeBtn.getAttribute('data-type') || '') : (currentParams.item_type || ''),
        language: langSelect ? langSelect.value : '',
        provider: provSelect ? provSelect.value : '',
        season: seasonInput ? seasonInput.value.trim() : '',
      };
    }

    function buildQueryString(filters, page = 1) {
      const p = new URLSearchParams();
      if (filters.q) p.set('q', filters.q);
      if (filters.item_type) p.set('item_type', filters.item_type);
      if (filters.language) p.set('language', filters.language);
      if (filters.provider) p.set('provider', filters.provider);
      if (filters.season) p.set('season', filters.season);
      if (page > 1) p.set('page', String(page));
      return p.toString();
    }

    function submitSearch() {
      const filters = currentFilters();
      if (suggestionsEl) suggestionsEl.hidden = true;
      if (contextMode === 'torrents') {
        const qs = buildQueryString(filters, 1);
        navigate('/torrents' + (qs ? `?${qs}` : ''));
        return;
      }
      if (!filters.q && contextMode === 'movies') {
        const qs = buildQueryString({ ...filters, item_type: '' }, 1);
        navigate('/filmes' + (qs ? `?${qs}` : ''));
        return;
      }
      if (!filters.q && contextMode === 'series') {
        const qs = buildQueryString({ ...filters, item_type: '' }, 1);
        navigate('/series' + (qs ? `?${qs}` : ''));
        return;
      }
      const qs = buildQueryString(filters, 1);
      navigate('/buscar' + (qs ? `?${qs}` : ''));
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitSearch();
    });

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        clearBtn.hidden = true;
        if (suggestionsEl) suggestionsEl.hidden = true;
        input.focus();
        if (contextMode === 'buscar' || contextMode === 'torrents') {
          submitSearch();
        }
      });
    }

    if (typeGroup) {
      typeGroup.querySelectorAll('.segmented-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          typeGroup.querySelectorAll('.segmented-btn').forEach((b) => b.classList.remove('is-active'));
          btn.classList.add('is-active');
          const nextType = btn.getAttribute('data-type') || '';
          const filters = currentFilters();
          if (contextMode === 'movies' || contextMode === 'series') {
            if (!filters.q) {
              const p = new URLSearchParams();
              if (filters.language) p.set('language', filters.language);
              if (filters.provider) p.set('provider', filters.provider);
              const qs = p.toString();
              if (nextType === 'movie') return navigate('/filmes' + (qs ? `?${qs}` : ''));
              if (nextType === 'tv') return navigate('/series' + (qs ? `?${qs}` : ''));
              return navigate('/torrents' + (qs ? `?${qs}` : ''));
            }
          }
          if (contextMode === 'buscar' || contextMode === 'torrents') {
            submitSearch();
          } else if (input.value.trim().length >= 2) {
            triggerInstantSearch();
          }
        });
      });
    }

    [langSelect, provSelect].forEach((sel) => {
      if (!sel) return;
      sel.addEventListener('change', () => {
        if (contextMode === 'home' && !input.value.trim()) return;
        submitSearch();
      });
    });

    if (seasonInput) {
      seasonInput.addEventListener('change', () => submitSearch());
    }

    async function triggerInstantSearch() {
      const filters = currentFilters();
      if (!suggestionsEl) return;
      if (filters.q.length < 2) {
        suggestionsEl.hidden = true;
        suggestionsEl.innerHTML = '';
        return;
      }

      if (state.suggestController) state.suggestController.abort();
      state.suggestController = new AbortController();

      const params = new URLSearchParams({ q: filters.q, size: '6' });
      if (filters.item_type) params.set('item_type', filters.item_type);
      if (filters.language) params.set('language', filters.language);
      if (filters.provider) params.set('provider', filters.provider);

      try {
        const data = await apiGet(`/v1/catalog/search?${params.toString()}`, state.suggestController.signal);
        if (input.value.trim() !== filters.q) return;

        const titles = Array.isArray(data.titles) ? data.titles.slice(0, 6) : [];
        if (titles.length === 0) {
          suggestionsEl.innerHTML = `
            <div class="suggestion-empty">Nenhum título encontrado no catálogo para "${escapeHtml(filters.q)}".</div>
            <div class="suggestion-footer">
              <span>Tente buscar por todos os torrents</span>
              <button type="button" class="suggestion-footer-btn" id="suggestion-see-all">Ver busca completa &rarr;</button>
            </div>
          `;
        } else {
          suggestionsEl.innerHTML = `
            <ul class="suggestion-list">
              ${titles.map((t) => {
                const detailHref = `/titulo/${encodeURIComponent(t.item_type)}/${encodeURIComponent(t.tmdb_id)}`;
                const poster = safeUrl(t.poster_url);
                return `
                  <li>
                    <a href="${escapeHtml(routeHref(detailHref))}" class="suggestion-item" data-route="${escapeHtml(detailHref)}">
                      ${poster
                        ? `<img src="${escapeHtml(poster)}" alt="" class="suggestion-thumb">`
                        : `<div class="suggestion-thumb-fallback">${escapeHtml(mediaTypeLabel(t.item_type))}</div>`
                      }
                      <div class="suggestion-info">
                        <div class="suggestion-title">${escapeHtml(t.title)}</div>
                        <div class="suggestion-meta">
                          <span>${escapeHtml(mediaTypeLabel(t.item_type))}</span>
                          ${t.year ? `<span>&bull; ${escapeHtml(t.year)}</span>` : ''}
                          <span>&bull; ${formatNumber(t.torrent_count)} ${t.torrent_count === 1 ? 'torrent' : 'torrents'}</span>
                        </div>
                      </div>
                    </a>
                  </li>
                `;
              }).join('')}
            </ul>
            <div class="suggestion-footer">
              <span>${formatNumber(data.total_torrents)} ${data.total_torrents === 1 ? 'torrent encontrado' : 'torrents encontrados'}</span>
              <button type="button" class="suggestion-footer-btn" id="suggestion-see-all">Ver todos os resultados &rarr;</button>
            </div>
          `;
        }
        suggestionsEl.hidden = false;
        const seeAllBtn = document.getElementById('suggestion-see-all');
        if (seeAllBtn) {
          seeAllBtn.addEventListener('click', () => submitSearch());
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          suggestionsEl.hidden = true;
        }
      }
    }

    input.addEventListener('input', () => {
      if (clearBtn) clearBtn.hidden = input.value.trim() === '';
      clearTimeout(state.suggestTimer);
      if (input.value.trim().length < 2) {
        if (suggestionsEl) suggestionsEl.hidden = true;
        return;
      }
      state.suggestTimer = setTimeout(triggerInstantSearch, 300);
    });

    document.addEventListener('click', (e) => {
      if (suggestionsEl && !form.parentElement.contains(e.target)) {
        suggestionsEl.hidden = true;
      }
    });
  }

  async function renderHomeView(signal) {
    document.title = 'BeTor Catálogo — Filmes, Séries e Torrents com TMDB';
    renderLoading();

    const data = await apiGet('/v1/catalog/home', signal);
    await ensureProviders(data.providers);

    const stats = data.stats || {};
    headerCounterEl.textContent = `${formatNumber(stats.total_torrents)} torrents indexados`;

    const featured = data.featured;
    const heroBackdrop = featured ? safeUrl(featured.backdrop_url) : '';
    const spotlightPoster = featured ? safeUrl(featured.backdrop_url || featured.poster_url) : '';
    const spotlightHref = featured && featured.tmdb_id
      ? `/titulo/${encodeURIComponent(featured.item_type)}/${encodeURIComponent(featured.tmdb_id)}`
      : '#';

    const spotlightHtml = featured ? `
      <a href="${escapeHtml(routeHref(spotlightHref))}" class="spotlight-card" data-route="${escapeHtml(spotlightHref)}">
        <div class="spotlight-media">
          ${spotlightPoster
            ? `<img src="${escapeHtml(spotlightPoster)}" alt="${escapeHtml(featured.title)}">`
            : renderPosterFallbackMarkup(featured.title, mediaTypeLabel(featured.item_type), featured.year)
          }
          <span class="spotlight-badge">Em destaque</span>
        </div>
        <div class="spotlight-body">
          <h2 class="spotlight-title">${escapeHtml(featured.title)}</h2>
          <div class="spotlight-meta">
            <span>${escapeHtml(mediaTypeLabel(featured.item_type))}</span>
            ${featured.year ? `<span>&bull; ${escapeHtml(featured.year)}</span>` : ''}
            ${featured.vote_average ? `<span>&bull; <span class="star-icon">&#9733;</span> ${Number(featured.vote_average).toFixed(1)}</span>` : ''}
          </div>
          <span class="spotlight-cta">Ver ${formatNumber(featured.torrent_count)} ${featured.torrent_count === 1 ? 'torrent' : 'torrents'} &rarr;</span>
        </div>
      </a>
    ` : '';

    const movies = Array.isArray(data.recent_movies) ? data.recent_movies : [];
    const series = Array.isArray(data.recent_series) ? data.recent_series : [];
    const torrents = Array.isArray(data.recent_torrents) ? data.recent_torrents : [];

    mainEl.innerHTML = `
      <section class="hero-section">
        <div class="hero-bg-layer">
          ${heroBackdrop ? `<div class="hero-backdrop" style="background-image: url('${escapeHtml(heroBackdrop)}')"></div>` : ''}
          <div class="hero-scrim"></div>
        </div>
        <div class="container hero-inner ${featured ? '' : 'no-spotlight'}">
          <div>
            <span class="hero-eyebrow">Catálogo integrado com TMDB</span>
            <h1 class="page-title">Catálogo BeTor</h1>
            <p class="hero-subtitle">
              Pesquise por títulos em português, nome original, IMDb ID ou release. Metadados, pôsteres e sinopses enriquecidos em tempo real pelo TMDB.
            </p>
            ${renderSearchControls()}
            <div class="stats-strip">
              <span><strong>${formatNumber(stats.unique_titles)}</strong> títulos catalogados</span>
              <span><strong>${formatNumber(stats.total_movies)}</strong> torrents de filmes</span>
              <span><strong>${formatNumber(stats.total_series)}</strong> torrents de séries</span>
              <span><strong>${stats.tmdb_enabled ? 'TMDB ativo (pt-BR)' : 'Modo catálogo local'}</strong></span>
            </div>
          </div>
          ${spotlightHtml}
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Lançamentos — Filmes</h2>
              <p class="section-subtitle">Adicionados recentemente ao catálogo com links diretos</p>
            </div>
            <a href="${escapeHtml(routeHref('/filmes'))}" class="section-link" data-route="/filmes">Ver todos os filmes &rarr;</a>
          </div>
          <div class="poster-grid">
            ${movies.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Lançamentos — Séries</h2>
              <p class="section-subtitle">Temporadas e episódios mais recentes</p>
            </div>
            <a href="${escapeHtml(routeHref('/series'))}" class="section-link" data-route="/series">Ver todas as séries &rarr;</a>
          </div>
          <div class="poster-grid">
            ${series.map(renderPosterCard).join('')}
          </div>
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Torrents Recentes</h2>
              <p class="section-subtitle">Últimos lançamentos sincronizados de todos os provedores</p>
            </div>
            <a href="${escapeHtml(routeHref('/torrents'))}" class="section-link" data-route="/torrents">Explorar todos os torrents &rarr;</a>
          </div>
          <div class="torrent-list">
            ${torrents.map((t) => renderTorrentRow(t)).join('')}
          </div>
        </div>
      </section>
    `;

    attachFallbackListeners(mainEl);
    wireSearchModule('home');
  }

  async function renderTitlesBrowseView(itemType, params, signal) {
    const isMovie = itemType === 'movie';
    const pageTitle = isMovie ? 'Filmes no Catálogo' : 'Séries no Catálogo';
    const routeBase = isMovie ? '/filmes' : '/series';
    document.title = `${pageTitle} — BeTor Catálogo`;

    renderLoading();
    await ensureProviders();

    const page = Number(params.get('page') || '1') || 1;
    const language = params.get('language') || '';
    const provider = params.get('provider') || '';

    const apiParams = new URLSearchParams({
      item_type: itemType,
      page: String(page),
      size: '24',
    });
    if (language) apiParams.set('language', language);
    if (provider) apiParams.set('provider', provider);

    const data = await apiGet(`/v1/catalog/titles?${apiParams.toString()}`, signal);
    const items = Array.isArray(data.items) ? data.items : [];

    mainEl.innerHTML = `
      <section class="search-band">
        <div class="container">
          <div class="search-band-header">
            <div>
              <h1 class="page-title">${escapeHtml(pageTitle)}</h1>
              <p class="search-band-desc">${formatNumber(data.total)} títulos encontrados no catálogo</p>
            </div>
          </div>
          ${renderSearchControls({ itemType, language, provider })}
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          ${items.length > 0 ? `
            <div class="poster-grid">
              ${items.map(renderPosterCard).join('')}
            </div>
            ${renderPagination(data.page, data.total, data.size)}
          ` : `
            <div class="empty-state">
              <h2>Nenhum título encontrado com esses filtros</h2>
              <p>Tente remover o filtro de idioma ou provedor para ver todo o catálogo disponível.</p>
              <a href="${escapeHtml(routeHref(routeBase))}" class="btn btn-primary" data-route="${escapeHtml(routeBase)}">Limpar filtros</a>
            </div>
          `}
        </div>
      </section>
    `;

    attachFallbackListeners(mainEl);
    wireSearchModule(isMovie ? 'movies' : 'series', { item_type: itemType });
    mainEl.querySelectorAll('.page-btn[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextParams = new URLSearchParams(params);
        nextParams.set('page', btn.getAttribute('data-page'));
        navigate(`${routeBase}?${nextParams.toString()}`);
      });
    });
  }

  async function renderTorrentsView(params, signal) {
    document.title = 'Todos os Torrents — BeTor Catálogo';
    renderLoading();
    await ensureProviders();

    const q = params.get('q') || '';
    const itemType = params.get('item_type') || '';
    const language = params.get('language') || '';
    const provider = params.get('provider') || '';
    const season = params.get('season') || '';
    const page = Number(params.get('page') || '1') || 1;

    const apiParams = new URLSearchParams({
      page: String(page),
      size: '24',
    });
    if (q) apiParams.set('q', q);
    if (itemType) apiParams.set('item_type', itemType);
    if (language) apiParams.set('language', language);
    if (provider) apiParams.set('provider', provider);
    if (season) apiParams.set('season', season);

    const data = await apiGet(`/v1/catalog/torrents?${apiParams.toString()}`, signal);
    const items = Array.isArray(data.items) ? data.items : [];

    mainEl.innerHTML = `
      <section class="search-band">
        <div class="container">
          <div class="search-band-header">
            <div>
              <h1 class="page-title">Explorador de Torrents</h1>
              <p class="search-band-desc">${formatNumber(data.total)} releases correspondentes aos filtros atuais</p>
            </div>
          </div>
          ${renderSearchControls({
            query: q,
            itemType,
            language,
            provider,
            season,
            showSeason: true,
            placeholder: 'Filtrar releases por nome, provedor, IMDb ou TMDb...'
          })}
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          ${items.length > 0 ? `
            <div class="torrent-list">
              ${items.map((t) => renderTorrentRow(t)).join('')}
            </div>
            ${renderPagination(data.page, data.total, data.size)}
          ` : `
            <div class="empty-state">
              <h2>Nenhum torrent encontrado</h2>
              <p>Tente buscar com termos mais curtos ou limpar os filtros de idioma, provedor e temporada.</p>
              <a href="${escapeHtml(routeHref('/torrents'))}" class="btn btn-primary" data-route="/torrents">Mostrar todos os torrents</a>
            </div>
          `}
        </div>
      </section>
    `;

    attachFallbackListeners(mainEl);
    wireSearchModule('torrents', { item_type: itemType });
    mainEl.querySelectorAll('.page-btn[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextParams = new URLSearchParams(params);
        nextParams.set('page', btn.getAttribute('data-page'));
        navigate(`/torrents?${nextParams.toString()}`);
      });
    });
  }

  async function renderSearchView(params, signal) {
    const q = params.get('q') || '';
    const itemType = params.get('item_type') || '';
    const language = params.get('language') || '';
    const provider = params.get('provider') || '';
    const page = Number(params.get('page') || '1') || 1;

    document.title = q ? `Busca: ${q} — BeTor Catálogo` : 'Buscar — BeTor Catálogo';
    renderLoading();
    await ensureProviders();

    const apiParams = new URLSearchParams({
      page: String(page),
      size: '24',
    });
    if (q) apiParams.set('q', q);
    if (itemType) apiParams.set('item_type', itemType);
    if (language) apiParams.set('language', language);
    if (provider) apiParams.set('provider', provider);

    const data = await apiGet(`/v1/catalog/search?${apiParams.toString()}`, signal);
    const titles = Array.isArray(data.titles) ? data.titles : [];
    const torrents = Array.isArray(data.torrents) ? data.torrents : [];
    const tmdbOnly = Array.isArray(data.tmdb_only) ? data.tmdb_only : [];

    mainEl.innerHTML = `
      <section class="search-band">
        <div class="container">
          <div class="search-band-header">
            <div>
              <h1 class="page-title">${q ? `Resultados para "${escapeHtml(q)}"` : 'Buscar no Catálogo'}</h1>
              <p class="search-band-desc">
                ${formatNumber(data.total_titles)} ${data.total_titles === 1 ? 'título' : 'títulos'} e ${formatNumber(data.total_torrents)} ${data.total_torrents === 1 ? 'torrent' : 'torrents'} encontrados
              </p>
            </div>
          </div>
          ${renderSearchControls({ query: q, itemType, language, provider })}
        </div>
      </section>

      ${titles.length > 0 ? `
        <section class="catalog-section">
          <div class="container">
            <div class="section-header">
              <div>
                <h2 class="section-title">Títulos no Catálogo</h2>
                <p class="section-subtitle">Clique em um pôster para ver sinopse e todos os torrents disponíveis</p>
              </div>
            </div>
            <div class="poster-grid">
              ${titles.map(renderPosterCard).join('')}
            </div>
          </div>
        </section>
      ` : ''}

      <section class="catalog-section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Torrents Encontrados</h2>
              <p class="section-subtitle">${formatNumber(data.total_torrents)} releases correspondentes</p>
            </div>
          </div>
          ${torrents.length > 0 ? `
            <div class="torrent-list">
              ${torrents.map((t) => renderTorrentRow(t)).join('')}
            </div>
            ${renderPagination(data.page, data.total_torrents, data.size)}
          ` : `
            <div class="empty-state">
              <h3>Nenhum torrent encontrado no catálogo BeTor</h3>
              <p>Não há releases indexados para esta busca com os filtros atuais.</p>
              <a href="${escapeHtml(routeHref('/'))}" class="btn btn-secondary" data-route="/">Voltar ao início</a>
            </div>
          `}
        </div>
      </section>

      ${tmdbOnly.length > 0 ? `
        <section class="catalog-section">
          <div class="container">
            <div class="section-header">
              <div>
                <h2 class="section-title">No TMDB (ainda sem torrents no catálogo)</h2>
                <p class="section-subtitle">Títulos encontrados na API do TMDB que ainda não possuem releases indexados</p>
              </div>
            </div>
            <div class="tmdb-only-grid">
              ${tmdbOnly.map((hit) => {
                const poster = safeUrl(hit.poster_url);
                const tmdbHref = `https://www.themoviedb.org/${hit.media_type === 'tv' ? 'tv' : 'movie'}/${encodeURIComponent(hit.tmdb_id)}`;
                return `
                  <a href="${escapeHtml(tmdbHref)}" target="_blank" rel="noopener noreferrer" class="tmdb-only-card">
                    <div class="tmdb-only-poster">
                      ${poster
                        ? `<img src="${escapeHtml(poster)}" alt="${escapeHtml(hit.title)}" loading="lazy">`
                        : renderPosterFallbackMarkup(hit.title, mediaTypeLabel(hit.media_type), hit.year)
                      }
                    </div>
                    <div class="tmdb-only-body">
                      <h3 class="tmdb-only-title">${escapeHtml(hit.title)}</h3>
                      <div class="tmdb-only-status">
                        ${escapeHtml(mediaTypeLabel(hit.media_type))}${hit.year ? ` &bull; ${escapeHtml(hit.year)}` : ''} &bull; Sem torrents
                      </div>
                    </div>
                  </a>
                `;
              }).join('')}
            </div>
          </div>
        </section>
      ` : ''}
    `;

    attachFallbackListeners(mainEl);
    wireSearchModule('buscar', { item_type: itemType });
    mainEl.querySelectorAll('.page-btn[data-page]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextParams = new URLSearchParams(params);
        nextParams.set('page', btn.getAttribute('data-page'));
        navigate(`/buscar?${nextParams.toString()}`);
      });
    });
  }

  function renderDetailTorrentsSection() {
    const container = document.getElementById('detail-torrents-container');
    if (!container || !state.detailData) return;

    const allTorrents = Array.isArray(state.detailData.torrents) ? state.detailData.torrents : [];
    const filtered = allTorrents.filter((t) => {
      if (state.detailSeasonFilter > 0) {
        const seasons = Array.isArray(t.seasons) ? t.seasons : [];
        if (!seasons.includes(state.detailSeasonFilter)) return false;
      }
      if (state.detailProviderFilter && t.provider_slug !== state.detailProviderFilter) {
        return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>Nenhum torrent encontrado para este filtro</h3>
          <p>Selecione "Todas" ou outro provedor para visualizar os torrents disponíveis.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = `
      <div class="torrent-list">
        ${filtered.map((t) => renderTorrentRow(t, { showThumb: false })).join('')}
      </div>
    `;
  }

  function resolveProviderLabel(slug) {
    const found = state.providers.find((p) => p.slug === slug);
    if (found && found.label) return found.label;
    const fromTorrent = (state.detailData?.torrents || []).find((t) => t.provider_slug === slug && t.provider_label);
    if (fromTorrent) return fromTorrent.provider_label;
    return slug;
  }

  async function renderDetailView(itemType, tmdbID, signal) {
    renderLoading();
    const [data] = await Promise.all([
      apiGet(`/v1/catalog/title/${encodeURIComponent(itemType)}/${encodeURIComponent(tmdbID)}`, signal),
      ensureProviders(),
    ]);
    state.detailData = data;
    state.detailSeasonFilter = 0;
    state.detailProviderFilter = '';

    const titleObj = data.title || {};
    const titleName = titleObj.title || 'Título';
    document.title = `${titleName} — BeTor Catálogo`;

    const backdrop = safeUrl(titleObj.backdrop_url);
    const poster = safeUrl(titleObj.poster_url);
    const typeLabel = mediaTypeLabel(titleObj.item_type);
    const genres = Array.isArray(titleObj.genres) ? titleObj.genres : [];
    const seasons = Array.isArray(data.available_seasons) ? data.available_seasons : [];
    const providers = Array.isArray(data.available_providers) ? data.available_providers : [];

    const imdbHref = titleObj.imdb_id ? `https://www.imdb.com/title/${encodeURIComponent(titleObj.imdb_id)}/` : '';
    const tmdbHref = titleObj.tmdb_id
      ? `https://www.themoviedb.org/${titleObj.item_type === 'tv' ? 'tv' : 'movie'}/${encodeURIComponent(titleObj.tmdb_id)}`
      : '';

    const factItems = [
      `<span>${escapeHtml(typeLabel)}</span>`,
      titleObj.year ? `<span>${escapeHtml(titleObj.year)}</span>` : '',
      titleObj.runtime ? `<span>${escapeHtml(titleObj.runtime)} min</span>` : '',
      titleObj.number_of_seasons ? `<span>${escapeHtml(titleObj.number_of_seasons)} ${titleObj.number_of_seasons === 1 ? 'temporada' : 'temporadas'}</span>` : '',
      titleObj.number_of_episodes ? `<span>${escapeHtml(titleObj.number_of_episodes)} episódios</span>` : '',
      titleObj.vote_average ? `<span class="detail-rating"><span class="star-icon">&#9733;</span> ${Number(titleObj.vote_average).toFixed(1)} TMDB</span>` : '',
    ].filter(Boolean);

    mainEl.innerHTML = `
      <section class="detail-hero">
        ${backdrop ? `<div class="hero-backdrop" style="background-image: url('${escapeHtml(backdrop)}')"></div>` : ''}
        <div class="hero-scrim"></div>
        <div class="container detail-layout">
          <div class="detail-poster-wrap">
            ${poster
              ? `<img src="${escapeHtml(poster)}" alt="${escapeHtml(titleName)}" data-fallback-title="${escapeHtml(titleName)}" data-fallback-type="${escapeHtml(typeLabel)}" data-fallback-year="${escapeHtml(titleObj.year || '')}">`
              : renderPosterFallbackMarkup(titleName, typeLabel, titleObj.year || '')
            }
          </div>

          <div>
            <div class="detail-breadcrumb">
              <a href="${escapeHtml(routeHref('/'))}" data-route="/">Início</a>
              <span>/</span>
              <a href="${escapeHtml(routeHref(titleObj.item_type === 'tv' ? '/series' : '/filmes'))}" data-route="${titleObj.item_type === 'tv' ? '/series' : '/filmes'}">${titleObj.item_type === 'tv' ? 'Séries' : 'Filmes'}</a>
            </div>
            <h1 class="page-title">${escapeHtml(titleName)}</h1>
            ${titleObj.original_title && titleObj.original_title !== titleName
              ? `<p class="detail-original">Título original: ${escapeHtml(titleObj.original_title)}</p>`
              : ''
            }
            <div class="detail-facts">${factItems.join('<span>&bull;</span>')}</div>
            ${genres.length > 0 ? `
              <div class="genre-list">
                ${genres.map((g) => `<span class="genre-chip">${escapeHtml(g)}</span>`).join('')}
              </div>
            ` : ''}
            ${titleObj.tagline ? `<p class="detail-tagline">"${escapeHtml(titleObj.tagline)}"</p>` : ''}
            <p class="detail-overview">${escapeHtml(titleObj.overview || 'Sinopse ainda não disponível no TMDB para este título.')}</p>
            <div class="detail-ext-actions">
              ${tmdbHref ? `<a href="${escapeHtml(tmdbHref)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Ver no TMDB</a>` : ''}
              ${imdbHref ? `<a href="${escapeHtml(imdbHref)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm">Ver no IMDb</a>` : ''}
              <a href="${escapeHtml(routeHref(`/buscar?q=${encodeURIComponent(titleName)}`))}" class="btn btn-ghost btn-sm" data-route="/buscar?q=${encodeURIComponent(titleName)}">Buscar relacionados</a>
            </div>
          </div>
        </div>
      </section>

      <section class="catalog-section">
        <div class="container">
          <div class="section-header">
            <div>
              <h2 class="section-title">Torrents Disponíveis (${formatNumber((data.torrents || []).length)})</h2>
              <p class="section-subtitle">Escolha a qualidade, idioma e provedor desejado</p>
            </div>
            ${providers.length > 1 ? `
              <select id="detail-provider-filter" class="filter-select" aria-label="Filtrar torrents por provedor">
                <option value="">Todos os provedores</option>
                ${providers.map((slug) => `<option value="${escapeHtml(slug)}">${escapeHtml(resolveProviderLabel(slug))}</option>`).join('')}
              </select>
            ` : ''}
          </div>

          ${seasons.length > 0 ? `
            <div class="season-tabs" id="detail-season-tabs" role="tablist" aria-label="Filtrar por temporada">
              <button type="button" class="season-tab is-active" data-season="0">Todas</button>
              ${seasons.map((s) => `<button type="button" class="season-tab" data-season="${s}">Temporada ${s}</button>`).join('')}
            </div>
          ` : ''}

          <div id="detail-torrents-container"></div>
        </div>
      </section>
    `;

    attachFallbackListeners(mainEl);
    renderDetailTorrentsSection();

    const seasonTabs = document.getElementById('detail-season-tabs');
    if (seasonTabs) {
      seasonTabs.querySelectorAll('.season-tab').forEach((tab) => {
        tab.addEventListener('click', () => {
          seasonTabs.querySelectorAll('.season-tab').forEach((t) => t.classList.remove('is-active'));
          tab.classList.add('is-active');
          state.detailSeasonFilter = Number(tab.getAttribute('data-season') || '0');
          renderDetailTorrentsSection();
        });
      });
    }

    const detailProvSelect = document.getElementById('detail-provider-filter');
    if (detailProvSelect) {
      detailProvSelect.addEventListener('change', () => {
        state.detailProviderFilter = detailProvSelect.value;
        renderDetailTorrentsSection();
      });
    }
  }

  function renderErrorState(status) {
    const is404 = status === 404;
    mainEl.innerHTML = `
      <section class="catalog-section">
        <div class="container">
          <div class="empty-state">
            <h1>${is404 ? 'Título não encontrado' : 'Não foi possível carregar o catálogo'}</h1>
            <p>${is404 ? 'O título ou página solicitada não existe no catálogo.' : 'Verifique se o serviço está ativo e tente novamente.'}</p>
            <a href="${escapeHtml(routeHref('/'))}" class="btn btn-primary" data-route="/">Voltar para o início</a>
          </div>
        </div>
      </section>
    `;
  }

  function resolveAppRoute() {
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
      const knownMatch = pathname.match(/(\/(?:filmes|series|torrents|buscar|titulo\/(?:movie|tv)\/[0-9]+))$/);
      if (knownMatch) {
        pathname = knownMatch[1];
      } else {
        pathname = '/';
      }
    }
    return { pathname, searchParams: url.searchParams };
  }

  async function renderCurrentRoute() {
    if (state.activeController) {
      state.activeController.abort();
    }
    const controller = new AbortController();
    state.activeController = controller;

    const { pathname, searchParams } = resolveAppRoute();
    updateNavHighlight(pathname);

    try {
      if (pathname === '/') {
        await renderHomeView(controller.signal);
        return;
      }
      if (pathname === '/filmes') {
        await renderTitlesBrowseView('movie', searchParams, controller.signal);
        return;
      }
      if (pathname === '/series') {
        await renderTitlesBrowseView('tv', searchParams, controller.signal);
        return;
      }
      if (pathname === '/torrents') {
        await renderTorrentsView(searchParams, controller.signal);
        return;
      }
      if (pathname === '/buscar') {
        await renderSearchView(searchParams, controller.signal);
        return;
      }
      const detailMatch = pathname.match(/^\/titulo\/(movie|tv)\/([0-9]+)$/);
      if (detailMatch) {
        await renderDetailView(detailMatch[1], detailMatch[2], controller.signal);
        return;
      }
      renderErrorState(404);
    } catch (err) {
      if (err.name === 'AbortError') return;
      renderErrorState(err.status || 500);
    }
  }

  // Global delegated click handling for SPA routes, copy magnet, and provider filter chips
  document.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-copy-magnet]');
    if (copyBtn) {
      e.preventDefault();
      copyText(copyBtn.getAttribute('data-copy-magnet') || '');
      return;
    }

    const provChip = e.target.closest('[data-filter-provider]');
    if (provChip) {
      e.preventDefault();
      const slug = provChip.getAttribute('data-filter-provider') || '';
      if (slug) navigate(`/torrents?provider=${encodeURIComponent(slug)}`);
      return;
    }

    const link = e.target.closest('a[data-route]');
    if (link) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target === '_blank') return;
      const route = link.getAttribute('data-route');
      if (route && route.startsWith('/')) {
        e.preventDefault();
        navigate(route);
      }
    }
  });

  if (headerSearchFocusBtn) {
    headerSearchFocusBtn.addEventListener('click', () => {
      const input = document.getElementById('search-input');
      if (input) {
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input.focus();
      } else {
        navigate('/buscar');
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
        const input = document.getElementById('search-input');
        if (input) {
          e.preventDefault();
          input.scrollIntoView({ behavior: 'smooth', block: 'center' });
          input.focus();
        }
      }
    } else if (e.key === 'Escape') {
      const suggestions = document.getElementById('search-suggestions');
      if (suggestions) suggestions.hidden = true;
    }
  });

  window.addEventListener('popstate', () => {
    renderCurrentRoute();
  });

  window.addEventListener('hashchange', () => {
    renderCurrentRoute();
  });

  renderCurrentRoute();
})();
