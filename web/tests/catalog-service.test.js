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
              { id: 253372, media_type: 'tv', name: 'O Instituto', first_air_date: '2025-07-13', vote_average: 7.5 },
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
            { id: 253372, name: 'O Instituto', first_air_date: '2025-07-13', poster_path: '/inst.jpg', vote_average: 7.5 },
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
