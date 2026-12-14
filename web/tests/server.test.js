import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAppServer } from '../src/server.js';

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

test('Node.js web server serves HTML, static assets, TMDB routes, and enriches catalog proxy', async () => {
  let tmdbCalls = 0;

  const mockTMDB = http.createServer((req, res) => {
    tmdbCalls++;
    assert.equal(req.headers.authorization, 'Bearer mock-token');
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');

    if (url.pathname === '/movie/100') {
      res.end(
        JSON.stringify({
          id: 100,
          title: 'Filme Cem',
          original_title: 'Movie Hundred',
          overview: 'Sinopse em português.',
          poster_path: '/p100.jpg',
          backdrop_path: '/b100.jpg',
          release_date: '2024-05-01',
          vote_average: 8.3,
          genres: [{ id: 18, name: 'Drama' }],
        })
      );
      return;
    }

    if (url.pathname === '/search/multi') {
      res.end(
        JSON.stringify({
          results: [
            { id: 99, media_type: 'person', name: 'Pessoa' },
            {
              id: 100,
              media_type: 'movie',
              title: 'Filme Cem',
              original_title: 'Movie Hundred',
              release_date: '2024-05-01',
              poster_path: '/p100.jpg',
              vote_average: 8.3,
            },
          ],
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ status_message: 'not found' }));
  });

  const mockBetor = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/v1/catalog/home') {
      res.end(
        JSON.stringify({
          featured: { tmdb_id: '100', item_type: 'movie', title: 'Filme Fallback', torrent_count: 2 },
          recent_movies: [{ tmdb_id: '100', item_type: 'movie', title: 'Filme Fallback', torrent_count: 2 }],
          recent_series: [],
          recent_torrents: [{ id: '1', tmdb_id: '100', item_type: 'movie', title: 'Filme Fallback', release_name: 'Filme.1080p', magnet_uri: 'magnet:?xt=urn:btih:1' }],
          providers: [],
          stats: { total_torrents: 1, tmdb_enabled: false },
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const tmdbBaseUrl = await startServer(mockTMDB);
  const betorApiUrl = await startServer(mockBetor);
  const { server } = createAppServer({
    betorApiUrl,
    tmdbBaseUrl,
    tmdbReadAccessToken: 'mock-token',
    tmdbLanguage: 'pt-BR',
  });
  const appUrl = await startServer(server);

  try {
    // 1. HTML routes
    const homeHtml = await fetch(`${appUrl}/`);
    assert.equal(homeHtml.status, 200);
    assert.match(homeHtml.headers.get('content-type'), /text\/html/);
    assert.match(await homeHtml.text(), /BeTor Catálogo/);

    const detailHtml = await fetch(`${appUrl}/titulo/movie/100`);
    assert.equal(detailHtml.status, 200);
    assert.match(detailHtml.headers.get('content-type'), /text\/html/);

    // 2. Static assets & favicon
    const cssResp = await fetch(`${appUrl}/assets/styles.css`);
    assert.equal(cssResp.status, 200);
    assert.match(cssResp.headers.get('content-type'), /text\/css/);

    const jsResp = await fetch(`${appUrl}/assets/app.js`);
    assert.equal(jsResp.status, 200);
    assert.match(jsResp.headers.get('content-type'), /application\/javascript/);

    const favResp = await fetch(`${appUrl}/favicon.ico`);
    assert.equal(favResp.status, 200);
    assert.match(favResp.headers.get('content-type'), /image\/svg\+xml/);

    // 3. Direct TMDB endpoints + caching
    const statusResp = await fetch(`${appUrl}/api/tmdb/status`);
    assert.equal(statusResp.status, 200);
    assert.deepEqual(await statusResp.json(), { enabled: true, language: 'pt-BR' });

    const det1 = await fetch(`${appUrl}/api/tmdb/details/movie/100`);
    assert.equal(det1.status, 200);
    const det1Json = await det1.json();
    assert.equal(det1Json.title, 'Filme Cem');
    assert.equal(det1Json.poster_url, 'https://image.tmdb.org/t/p/w500/p100.jpg');

    const det2 = await fetch(`${appUrl}/api/tmdb/details/movie/100`);
    assert.equal(det2.status, 200);
    assert.equal(tmdbCalls, 1, 'expected second details call to hit cache');

    const searchResp = await fetch(`${appUrl}/api/tmdb/search?q=Filme`);
    assert.equal(searchResp.status, 200);
    const searchJson = await searchResp.json();
    assert.equal(searchJson.items.length, 1);
    assert.equal(searchJson.items[0].tmdb_id, '100');

    // 4. Proxy + Node.js TMDB enrichment fallback when Go returns tmdb_enabled: false
    const catalogHomeResp = await fetch(`${appUrl}/v1/catalog/home`);
    assert.equal(catalogHomeResp.status, 200);
    const catalogHome = await catalogHomeResp.json();
    assert.equal(catalogHome.stats.tmdb_enabled, true);
    assert.equal(catalogHome.recent_movies[0].title, 'Filme Cem');
    assert.equal(catalogHome.recent_movies[0].poster_url, 'https://image.tmdb.org/t/p/w500/p100.jpg');
    assert.equal(catalogHome.recent_torrents[0].title, 'Filme Cem');

    // 5. Unknown API route -> 404
    const unknownApi = await fetch(`${appUrl}/api/unknown`);
    assert.equal(unknownApi.status, 404);
  } finally {
    await closeServer(server);
    await closeServer(mockTMDB);
    await closeServer(mockBetor);
  }
});
