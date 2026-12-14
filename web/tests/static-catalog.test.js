import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStaticCatalog,
  normalizeBasePath,
  stripBasePath,
  withBasePath,
} from '../public/assets/static-catalog.js';

test('base path helpers handle root and GitHub Pages project subpaths cleanly', () => {
  assert.equal(normalizeBasePath(''), '');
  assert.equal(normalizeBasePath('/'), '');
  assert.equal(normalizeBasePath('/betor-search/'), '/betor-search');
  assert.equal(normalizeBasePath('betor-search'), '/betor-search');

  assert.equal(withBasePath('/', ''), '/');
  assert.equal(withBasePath('/filmes', ''), '/filmes');
  assert.equal(withBasePath('/', '/betor-search'), '/betor-search/');
  assert.equal(withBasePath('/filmes?page=2', '/betor-search'), '/betor-search/filmes?page=2');
  assert.equal(withBasePath('/betor-search/filmes', '/betor-search'), '/betor-search/filmes');

  assert.equal(stripBasePath('/betor-search/', '/betor-search'), '/');
  assert.equal(stripBasePath('/betor-search/index.html', '/betor-search'), '/');
  assert.equal(stripBasePath('/betor-search/titulo/movie/100', '/betor-search'), '/titulo/movie/100');
  assert.equal(stripBasePath('/filmes/', ''), '/filmes');
});

test('createStaticCatalog serves home, titles, torrents, search, and title detail from static JSON chunks', async () => {
  const files = {
    '/repo/data/home.json': {
      featured: { tmdb_id: '100', item_type: 'movie', title: 'Duna', poster_url: 'https://image.tmdb.org/t/p/w500/duna.jpg', torrent_count: 2 },
      recent_movies: [{ tmdb_id: '100', item_type: 'movie', title: 'Duna', poster_url: 'https://image.tmdb.org/t/p/w500/duna.jpg', torrent_count: 2 }],
      recent_series: [{ tmdb_id: '200', item_type: 'tv', title: 'Rauls', poster_url: 'https://image.tmdb.org/t/p/w500/rauls.jpg', torrent_count: 1 }],
      recent_torrents: [],
      providers: [{ slug: 'bludv', label: 'BluDV', count: 3 }],
      stats: { total_torrents: 3, total_movies: 2, total_series: 1, unique_titles: 2, tmdb_enabled: true },
    },
    '/repo/data/titles.json': {
      generated_at: '2026-12-14T00:00:00Z',
      total_torrents: 3,
      total_movies: 2,
      total_series: 1,
      tmdb_enabled: true,
      chunk_count: 1,
      providers: [{ slug: 'bludv', label: 'BluDV', count: 3 }],
      titles: [
        [0, '100', 'tt15239678', 'Duna: Parte Dois', 'Dune: Part Two', '/duna.jpg', '/duna-bg.jpg', '2024', 8.3, ['Ficção científica'], 'Sinopse', 166, '', 0, 0, 2, '2026-12-14T01:00:00Z', 'Duna.2024.1080p', ['bludv'], ['pt-BR'], []],
        [1, '200', 'tt999000', 'Rauls', 'Rauls', '/rauls.jpg', '/rauls-bg.jpg', '2026', 8.0, ['Drama'], 'Sinopse Rauls', 45, '', 1, 8, 1, '2026-12-14T02:00:00Z', 'Rauls.S01.1080p', ['bludv'], ['pt-BR'], [1]],
      ],
    },
    '/repo/data/torrents-0.json': [
      ['t1', 0, '100', 'tt15239678', 'bludv', 'Duna.Parte.Dois.2024.1080p.WEB-DL.DUAL', 'magnet:?xt=urn:btih:1', ['pt-BR'], [], '2026-12-14T01:00:00Z', 4294967296, ['1080p', 'DUAL'], ''],
      ['t2', 0, '100', 'tt15239678', 'bludv', 'Duna.Parte.Dois.2024.2160p.4K.DUAL', 'magnet:?xt=urn:btih:2', ['pt-BR'], [], '2026-12-14T00:30:00Z', 8589934592, ['4K', 'DUAL'], ''],
      ['t3', 1, '200', 'tt999000', 'bludv', 'Rauls.S01.2026.1080p.WEB-DL', 'magnet:?xt=urn:btih:3', ['pt-BR'], [1], '2026-12-14T02:00:00Z', 2147483648, ['1080p'], ''],
    ],
  };

  const mockFetch = async (url) => {
    if (url in files) {
      return { ok: true, status: 200, json: async () => files[url] };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const client = createStaticCatalog({ basePath: '/repo', fetcher: mockFetch });

  const home = await client.request('/v1/catalog/home');
  assert.equal(home.static_mode, true);
  assert.equal(home.trending.length, 2);

  const movies = await client.request('/v1/catalog/titles?item_type=movie&provider=bludv');
  assert.equal(movies.total, 1);
  assert.equal(movies.items[0].title, 'Duna: Parte Dois');
  assert.match(movies.items[0].poster_url, /w342\/duna\.jpg$/);

  const search = await client.request('/v1/catalog/search?q=duna');
  assert.equal(search.total_titles, 1);
  assert.equal(search.total_torrents, 2);
  assert.equal(search.torrents[0].provider_label, 'BluDV');

  const detail = await client.request('/v1/catalog/title/movie/100');
  assert.equal(detail.title.title, 'Duna: Parte Dois');
  assert.equal(detail.torrents.length, 2);
  assert.match(detail.title.poster_url, /w500\/duna\.jpg$/);
});
