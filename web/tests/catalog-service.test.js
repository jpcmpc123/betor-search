import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from '../src/server.js';
import {
  classifyQueryIdentifier,
  matchesLanguageList,
  normalizeSearchText,
  normalizeTimestamp,
} from '../src/lib/catalog-service.mjs';
import {
  cleanFallbackTitle,
  extractYearFromReleaseName,
  inferMediaType,
  isReleasedDate,
  isUnreleasedStatus,
  toImageSize,
} from '../src/lib/catalog-utils.mjs';

function startServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('catalog-service pure helpers normalize timestamps, text, IDs, languages, media types, and image sizes', () => {
  assert.equal(normalizeTimestamp('2025-08-22 01:58:03.605000'), '2025-08-22T01:58:03.605Z');
  assert.equal(normalizeSearchText('Séries & Ação: Duna!'), 'series acao duna');
  assert.deepEqual(classifyQueryIdentifier('TT15239678'), { imdbID: 'tt15239678', tmdbID: '' });
  assert.deepEqual(classifyQueryIdentifier('693134'), { imdbID: '', tmdbID: '693134' });
  assert.equal(matchesLanguageList(['pt-BR', 'en'], 'pt'), true);
  assert.equal(matchesLanguageList(['en'], 'pt'), false);
  assert.equal(cleanFallbackTitle('A Mulher de Rosa.2024.1080p.WEB-DL.x264.DUAL.2.0'), 'A Mulher de Rosa');
  assert.equal(cleanFallbackTitle('Dragon Ball Super - Beerus S01E04 WEB-DL 1080p'), 'Dragon Ball Super - Beerus');
  assert.equal(cleanFallbackTitle('[ACESSE...HD-ELITE.ME] Náufrago 2000 1080p Bluray'), 'Náufrago');
  assert.equal(cleanFallbackTitle('Capit&atilde;o Phillips (2013) BDRip Blu Ray 720p Legendado'), 'Capitão Phillips');
  assert.equal(inferMediaType({ item_type: null, tmdb_id: '293647' }, 'Serie.Exemplo.S01E03.1080p'), 'tv');
  assert.equal(inferMediaType({ item_type: null, tmdb_id: '555' }, 'Filme.Exemplo.2024.1080p'), 'movie');
  assert.equal(
    toImageSize('https://image.tmdb.org/t/p/w500/abc.jpg', 'w342'),
    'https://image.tmdb.org/t/p/w342/abc.jpg'
  );
  const fixedNow = new Date('2026-12-14T12:00:00Z');
  assert.equal(isReleasedDate('2026-12-14', fixedNow), true);
  assert.equal(isReleasedDate('2026-12-11', fixedNow), true);
  assert.equal(isReleasedDate('2026-12-15', fixedNow), false);
  assert.equal(isReleasedDate('', fixedNow), false);
  assert.equal(isUnreleasedStatus('In Production'), true);
  assert.equal(isUnreleasedStatus('Released'), false);
});

test('standalone Node.js server serves health, Prowlarr search, and all catalog endpoints', async () => {
  const sampleItems = [
    {
      id: 'm1',
      item_type: 'movie',
      tmdb_id: '693134',
      imdb_id: 'tt15239678',
      provider_slug: 'rede-torrent',
      provider_url: 'https://example.com/duna',
      magnet_uri: 'magnet:?xt=urn:btih:abc123&xl=4294967296',
      magnet_xt: 'urn:btih:abc123',
      torrent_name: 'Duna.Parte.Dois.2024.1080p.BluRay.DUAL.5.1',
      languages: ['pt-BR', 'en'],
      seasons: [],
      episodes: [],
      inserted_at: '2026-12-14 01:00:00.000000',
    },
    {
      id: 't1',
      item_type: 'tv',
      tmdb_id: '253372',
      imdb_id: 'tt999999',
      provider_slug: 'comando-torrents',
      provider_url: 'https://example.com/instituto',
      magnet_uri: 'magnet:?xt=urn:btih:def456&xl=1073741824',
      magnet_xt: 'urn:btih:def456',
      torrent_name: 'O.Instituto.S02E06.1080p.WEB-DL.DUAL',
      languages: ['pt', 'en'],
      seasons: [2],
      episodes: [{ season: 2, episode: 6 }],
      inserted_at: '2026-12-14 02:00:00.000000',
    },
  ];

  const { server } = createAppServer({
    betorApiUrl: '',
    tmdbReadAccessToken: '',
    tmdbApiKey: '',
    initialItems: sampleItems,
    generatedAt: '2026-12-14T02:00:00Z',
  });
  const appUrl = await startServer(server);

  try {
    const healthResp = await fetch(`${appUrl}/health`);
    assert.equal(healthResp.status, 200);
    const health = await healthResp.json();
    assert.equal(health.status, 'UP');
    assert.equal(health.components[0].items_total, 2);

    const homeResp = await fetch(`${appUrl}/v1/catalog/home`);
    assert.equal(homeResp.status, 200);
    const home = await homeResp.json();
    assert.equal(home.stats.total_torrents, 2);
    assert.equal(home.stats.unique_titles, 2);
    assert.equal(home.recent_movies.length, 1);
    assert.equal(home.recent_series.length, 1);
    assert.equal(home.providers.length, 2);

    const titlesResp = await fetch(`${appUrl}/v1/catalog/titles?item_type=movie`);
    assert.equal(titlesResp.status, 200);
    const titles = await titlesResp.json();
    assert.equal(titles.total, 1);
    assert.equal(titles.items[0].tmdb_id, '693134');

    const torrentsResp = await fetch(`${appUrl}/v1/catalog/torrents?season=2`);
    assert.equal(torrentsResp.status, 200);
    const torrents = await torrentsResp.json();
    assert.equal(torrents.total, 1);
    assert.equal(torrents.items[0].id, 't1');

    const searchResp = await fetch(`${appUrl}/v1/catalog/search?q=duna`);
    assert.equal(searchResp.status, 200);
    const search = await searchResp.json();
    assert.equal(search.total_titles, 1);
    assert.equal(search.total_torrents, 1);

    const detailResp = await fetch(`${appUrl}/v1/catalog/title/tv/253372`);
    assert.equal(detailResp.status, 200);
    const detail = await detailResp.json();
    assert.equal(detail.title.tmdb_id, '253372');
    assert.deepEqual(detail.available_seasons, [2]);
    assert.equal(detail.torrents.length, 1);

    const prowlarrResp = await fetch(`${appUrl}/v1/search/?item_type=tv&season=2&episode=6`);
    assert.equal(prowlarrResp.status, 200);
    const prowlarr = await prowlarrResp.json();
    assert.equal(prowlarr.total, 1);
    assert.equal(prowlarr.items[0].id, 't1');

    const providersResp = await fetch(`${appUrl}/v1/catalog/providers`);
    assert.equal(providersResp.status, 200);
    const providers = await providersResp.json();
    assert.equal(providers.items.length, 2);
  } finally {
    await closeServer(server);
  }
});

test('unified TMDB + BeTor engine searches and opens TMDB-only titles like Irmão do Jorel and discovers all series', async () => {
  const mockTMDB = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/search/multi') {
      res.end(
        JSON.stringify({
          page: 1,
          total_pages: 1,
          total_results: 1,
          results: [
            {
              id: 74606,
              media_type: 'tv',
              name: 'Irmão do Jorel',
              original_name: 'Irmão do Jorel',
              first_air_date: '2014-09-22',
              poster_path: '/jorel.jpg',
              backdrop_path: '/jorel-bg.jpg',
              vote_average: 8.9,
              overview: 'A vida do filho caçula de uma família excêntrica.',
            },
            {
              id: 999999,
              media_type: 'movie',
              title: 'Filme Futuro Não Lançado',
              release_date: '2099-12-25',
              poster_path: '/future.jpg',
              vote_average: 0,
            },
          ],
        })
      );
      return;
    }

    if (url.pathname === '/tv/74606') {
      res.end(
        JSON.stringify({
          id: 74606,
          name: 'Irmão do Jorel',
          original_name: 'Irmão do Jorel',
          first_air_date: '2014-09-22',
          poster_path: '/jorel.jpg',
          backdrop_path: '/jorel-bg.jpg',
          vote_average: 8.9,
          number_of_seasons: 5,
          number_of_episodes: 130,
          genres: [{ id: 16, name: 'Animação' }],
          overview: 'A vida do filho caçula de uma família excêntrica.',
          created_by: [{ name: 'Juliano Enrico' }],
          external_ids: { imdb_id: 'tt4050462' },
          credits: { cast: [{ id: 1, name: 'Andrei Duarte', character: 'Irmão do Jorel', profile_path: null }] },
          seasons: [{ season_number: 1, name: 'Temporada 1', episode_count: 26, air_date: '2014-09-22' }],
          recommendations: {
            results: [
              { id: 253372, media_type: 'tv', name: 'O Instituto', first_air_date: '2024-07-13', vote_average: 7.5 },
              { id: 888888, media_type: 'tv', name: 'Série Futura', first_air_date: '2099-01-01', vote_average: 0 },
            ],
          },
          'watch/providers': {
            results: { BR: { flatrate: [{ provider_id: 1899, provider_name: 'Max', logo_path: '/max.jpg' }] } },
          },
        })
      );
      return;
    }

    if (url.pathname === '/tv/84958') {
      res.end(
        JSON.stringify({
          id: 84958,
          name: 'Loki',
          original_name: 'Loki',
          first_air_date: '2021-06-09',
          poster_path: '/loki.jpg',
          vote_average: 8.2,
          external_ids: { imdb_id: 'tt9140554' },
        })
      );
      return;
    }

    if (url.pathname === '/discover/tv') {
      res.end(
        JSON.stringify({
          page: 1,
          total_pages: 50,
          total_results: 1000,
          results: [
            { id: 74606, name: 'Irmão do Jorel', first_air_date: '2014-09-22', poster_path: '/jorel.jpg', vote_average: 8.9 },
            { id: 253372, name: 'O Instituto', first_air_date: '2024-07-13', poster_path: '/inst.jpg', vote_average: 7.5 },
            { id: 999998, name: 'Futura 2099', first_air_date: '2099-05-01', poster_path: '/f.jpg', vote_average: 0 },
          ],
        })
      );
      return;
    }

    if (url.pathname === '/genre/tv/list') {
      res.end(JSON.stringify({ genres: [{ id: 16, name: 'Animação' }, { id: 35, name: 'Comédia' }] }));
      return;
    }

    res.statusCode = 404;
    res.end('{}');
  });

  const tmdbBaseUrl = await startServer(mockTMDB);
  const { server } = createAppServer({
    betorApiUrl: '',
    tmdbBaseUrl,
    tmdbReadAccessToken: 'mock-token',
    tmdbLanguage: 'pt-BR',
    initialItems: [
      {
        id: 't1',
        item_type: 'tv',
        tmdb_id: '253372',
        provider_slug: 'comando-torrents',
        magnet_uri: 'magnet:?xt=urn:btih:def456',
        torrent_name: 'O.Instituto.S02E06.1080p.WEB-DL.DUAL',
        languages: ['pt-BR'],
        seasons: [2],
        inserted_at: '2026-12-14 02:00:00.000000',
      },
      {
        id: 'loki-imdb-only',
        item_type: 'tv',
        tmdb_id: null,
        imdb_id: 'tt9140554',
        provider_slug: 'comando-torrents',
        magnet_uri: 'magnet:?xt=urn:btih:loki999',
        torrent_name: 'Loki.S02E01.1080p.WEB-DL.DUAL',
        languages: ['pt-BR'],
        seasons: [2],
        inserted_at: '2026-12-14 01:00:00.000000',
      },
    ],
  });
  const appUrl = await startServer(server);

  try {
    // 1. Unified search returns released Irmão do Jorel and filters out future unreleased movies
    const searchResp = await fetch(`${appUrl}/v1/catalog/search?q=irmao+do+jorel`);
    assert.equal(searchResp.status, 200);
    const search = await searchResp.json();
    assert.equal(search.titles.length, 1);
    assert.equal(search.titles[0].tmdb_id, '74606');
    assert.equal(search.titles[0].title, 'Irmão do Jorel');
    assert.equal(search.titles[0].torrent_count, 0);

    // 2. Detail page returns rich TMDB info and excludes unreleased recommendations
    const detailResp = await fetch(`${appUrl}/v1/catalog/title/tv/74606`);
    assert.equal(detailResp.status, 200);
    const detail = await detailResp.json();
    assert.equal(detail.title.title, 'Irmão do Jorel');
    assert.equal(detail.title.cast[0].name, 'Andrei Duarte');
    assert.equal(detail.title.watch_providers.flatrate[0].name, 'Max');
    assert.equal(detail.title.seasons_info.length, 1);
    assert.equal(detail.recommendations.length, 1);
    assert.equal(detail.recommendations[0].tmdb_id, '253372');
    assert.equal(detail.recommendations[0].torrent_count, 1);

    // 3. IMDb fallback matching rescues torrents where tmdb_id was null
    const lokiResp = await fetch(`${appUrl}/v1/catalog/title/tv/84958`);
    assert.equal(lokiResp.status, 200);
    const loki = await lokiResp.json();
    assert.equal(loki.torrents.length, 1);
    assert.equal(loki.torrents[0].id, 'loki-imdb-only');

    // 4. Default browse returns torrent-backed titles only; source=all returns released TMDB titles only
    const defaultBrowse = await (await fetch(`${appUrl}/v1/catalog/titles?item_type=tv`)).json();
    assert.equal(defaultBrowse.source, 'torrents');
    assert.equal(defaultBrowse.items.length, 1);
    assert.equal(defaultBrowse.items[0].tmdb_id, '253372');

    const tmdbBrowse = await (await fetch(`${appUrl}/v1/catalog/titles?item_type=tv&source=all`)).json();
    assert.equal(tmdbBrowse.source, 'all');
    assert.equal(tmdbBrowse.items.length, 2, 'unreleased 2099 title must be filtered out');
    assert.equal(tmdbBrowse.items[0].torrent_count, 0);
    assert.equal(tmdbBrowse.items[1].torrent_count, 1);

    // 5. Genres endpoint
    const genresResp = await fetch(`${appUrl}/v1/catalog/genres?item_type=tv`);
    assert.equal(genresResp.status, 200);
    const genres = await genresResp.json();
    assert.equal(genres.genres[0].name, 'Animação');
  } finally {
    await closeServer(server);
    await closeServer(mockTMDB);
  }
});

test('catalog deduplicates ghost IMDb/title groups, rescues misclassified TV releases, and resolves missing posters via TMDB /find and /images', async () => {
  assert.equal(inferMediaType({ item_type: 'movie', seasons: [1], tmdb_id: '1875778' }, 'Rauls S01 2026 WEB-DL 1080p'), 'tv');
  assert.equal(extractYearFromReleaseName('Morte.Por.Encomenda.1993.720p.Dual'), '1993');
  assert.equal(extractYearFromReleaseName('Rauls S01 2026 WEB-DL 1080p'), '2026');

  const mockTMDB = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');

    // Canonical movie with poster
    if (url.pathname === '/movie/1522923') {
      res.end(
        JSON.stringify({
          id: 1522923,
          title: 'Segurança em Risco',
          release_date: '2024-05-01',
          poster_path: '/seguranca.jpg',
          vote_average: 6.4,
          imdb_id: 'tt30954952',
        })
      );
      return;
    }

    // Wrong TMDB ID -> 404, rescued by /find/tt0105226 -> /movie/10427
    if (url.pathname === '/find/tt0105226') {
      res.end(
        JSON.stringify({
          movie_results: [{ id: 10427, title: 'Morte por Encomenda', release_date: '1993-02-01', poster_path: '/morte.jpg' }],
          tv_results: [],
        })
      );
      return;
    }

    if (url.pathname === '/movie/10427') {
      res.end(
        JSON.stringify({
          id: 10427,
          title: 'Morte por Encomenda',
          release_date: '1993-02-01',
          poster_path: '/morte.jpg',
          vote_average: 7.0,
          imdb_id: 'tt0105226',
        })
      );
      return;
    }

    // Movie missing pt-BR poster, rescued via /images fallback
    if (url.pathname === '/movie/777001') {
      res.end(
        JSON.stringify({
          id: 777001,
          title: 'Filme Sem Capa PT',
          release_date: '2024-01-01',
          poster_path: null,
          vote_average: 7.2,
        })
      );
      return;
    }

    if (url.pathname === '/movie/777001/images') {
      res.end(
        JSON.stringify({
          posters: [{ file_path: '/en-poster.jpg', iso_639_1: 'en', vote_average: 5.5 }],
          backdrops: [],
        })
      );
      return;
    }

    // Canonical TV series Rauls
    if (url.pathname === '/tv/336108') {
      res.end(
        JSON.stringify({
          id: 336108,
          name: 'Rauls',
          first_air_date: '2024-01-15',
          poster_path: '/rauls.jpg',
          vote_average: 8.1,
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end('{}');
  });

  const tmdbBaseUrl = await startServer(mockTMDB);
  const { server } = createAppServer({
    betorApiUrl: '',
    tmdbBaseUrl,
    tmdbReadAccessToken: 'mock-token',
    tmdbLanguage: 'pt-BR',
    initialItems: [
      // Duplicate IMDb ID: 2 canonical torrents + 1 ghost bogus TMDB ID torrent
      {
        id: 'seg-1',
        item_type: 'movie',
        tmdb_id: '1522923',
        imdb_id: 'tt30954952',
        provider_slug: 'comando-torrents',
        magnet_uri: 'magnet:?xt=urn:btih:seg1',
        torrent_name: 'Seguranca.em.Risco.2025.1080p.WEB-DL',
        inserted_at: '2026-12-14 01:00:00.000000',
      },
      {
        id: 'seg-2',
        item_type: 'movie',
        tmdb_id: '1522923',
        imdb_id: 'tt30954952',
        provider_slug: 'bludv',
        magnet_uri: 'magnet:?xt=urn:btih:seg2',
        torrent_name: 'Seguranca.em.Risco.2025.720p.WEB-DL',
        inserted_at: '2026-12-14 01:05:00.000000',
      },
      {
        id: 'seg-ghost',
        item_type: 'movie',
        tmdb_id: '250748',
        imdb_id: 'tt30954952',
        provider_slug: 'starck-filmes',
        magnet_uri: 'magnet:?xt=urn:btih:seg3',
        torrent_name: 'Seguranca.em.Risco.2025.WEB-DL.1080p-STARCK',
        inserted_at: '2026-12-14 03:00:00.000000',
      },
      // Standalone bogus TMDB ID with valid IMDb ID -> rescued via /find/tt0105226
      {
        id: 'morte-1',
        item_type: 'movie',
        tmdb_id: '20261',
        imdb_id: 'tt0105226',
        provider_slug: 'rede-torrent',
        magnet_uri: 'magnet:?xt=urn:btih:morte1',
        torrent_name: 'Morte.Por.Encomenda.1993.720p.Dual',
        inserted_at: '2026-12-14 02:30:00.000000',
      },
      // Movie whose pt-BR response has poster_path: null -> rescued via /images
      {
        id: 'img-1',
        item_type: 'movie',
        tmdb_id: '777001',
        provider_slug: 'bludv',
        magnet_uri: 'magnet:?xt=urn:btih:img1',
        torrent_name: 'Filme.Sem.Capa.PT.2025.1080p',
        inserted_at: '2026-12-14 02:00:00.000000',
      },
      // Misclassified movie that is actually TV series Rauls (merges into canonical tv:336108)
      {
        id: 'rauls-1',
        item_type: 'tv',
        tmdb_id: '336108',
        provider_slug: 'comando-torrents',
        magnet_uri: 'magnet:?xt=urn:btih:r1',
        torrent_name: 'Rauls.S01E01.1080p.WEB-DL',
        seasons: [1],
        inserted_at: '2026-12-14 01:00:00.000000',
      },
      {
        id: 'rauls-2',
        item_type: 'tv',
        tmdb_id: '336108',
        provider_slug: 'bludv',
        magnet_uri: 'magnet:?xt=urn:btih:r2',
        torrent_name: 'Rauls.S01E02.1080p.WEB-DL',
        seasons: [1],
        inserted_at: '2026-12-14 01:10:00.000000',
      },
      {
        id: 'rauls-ghost',
        item_type: 'movie',
        tmdb_id: '1875778',
        provider_slug: 'starck-filmes',
        magnet_uri: 'magnet:?xt=urn:btih:r3',
        torrent_name: 'Rauls S01 2026 WEB-DL 1080p x264 NACIONAL 5.1',
        seasons: [1],
        inserted_at: '2026-12-14 04:00:00.000000',
      },
    ],
  });
  const appUrl = await startServer(server);

  try {
    const moviesResp = await (await fetch(`${appUrl}/v1/catalog/titles?item_type=movie`)).json();
    assert.equal(moviesResp.items.length, 3, 'ghost movie duplicate and misclassified TV series must not appear as blank movies');
    assert.equal(moviesResp.items.every((m) => Boolean(m.poster_url)), true, 'every movie card must resolve a poster_url');

    const seg = moviesResp.items.find((m) => m.tmdb_id === '1522923');
    assert.ok(seg);
    assert.equal(seg.torrent_count, 3, 'ghost IMDb duplicate torrent must merge into canonical group');

    const morte = moviesResp.items.find((m) => m.tmdb_id === '10427');
    assert.ok(morte, 'bogus movie:20261 must resolve to canonical TMDB movie:10427 via IMDb /find');
    assert.match(morte.poster_url, /\/morte\.jpg$/);

    const imgFallback = moviesResp.items.find((m) => m.tmdb_id === '777001');
    assert.ok(imgFallback);
    assert.match(imgFallback.poster_url, /\/en-poster\.jpg$/);

    const tvResp = await (await fetch(`${appUrl}/v1/catalog/titles?item_type=tv`)).json();
    assert.equal(tvResp.items.length, 1);
    assert.equal(tvResp.items[0].tmdb_id, '336108');
    assert.equal(tvResp.items[0].torrent_count, 3, 'misclassified Rauls S01 movie must merge into canonical tv:336108');
    assert.match(tvResp.items[0].poster_url, /\/rauls\.jpg$/);
  } finally {
    await closeServer(server);
    await closeServer(mockTMDB);
  }
});
