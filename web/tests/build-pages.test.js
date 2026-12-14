import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildStaticSite } from '../src/build-pages.mjs';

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

test('buildStaticSite generates GitHub Pages static files, enriches TMDB metadata, and reuses cache', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'betor-pages-test-'));
  const outDir = path.join(tmpRoot, 'dist-pages');
  const cacheFile = path.join(tmpRoot, 'tmdb-cache.json');
  const dumpFile = path.join(tmpRoot, 'items.json');

  await fs.writeFile(
    dumpFile,
    JSON.stringify({
      generated_at: '2026-12-14T01:00:00Z',
      items: [
        {
          id: 't1',
          item_type: 'tv',
          tmdb_id: '253372',
          imdb_id: 'tt999999',
          provider_slug: 'comando-torrents',
          provider_url: 'https://example.com/1',
          magnet_uri: 'magnet:?xt=urn:btih:abc&xl=1073741824',
          magnet_dn: 'The.Institute.S02E06.1080p.WEB-DL.DUAL.5.1',
          seasons: [2],
          languages: ['pt-BR', 'en'],
          inserted_at: '2026-12-14T01:00:00Z',
        },
        {
          id: 'm1',
          item_type: 'movie',
          tmdb_id: '693134',
          imdb_id: 'tt15239678',
          provider_slug: 'rede-torrent',
          magnet_uri: 'magnet:?xt=urn:btih:def',
          magnet_dn: 'Duna.Parte.Dois.2024.1080p.BluRay.DUAL',
          languages: ['pt'],
          inserted_at: '2026-12-14T00:00:00Z',
        },
      ],
    })
  );

  let tmdbCalls = 0;
  const mockTMDB = http.createServer((req, res) => {
    tmdbCalls++;
    assert.equal(req.headers.authorization, 'Bearer test-token');
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/tv/253372')) {
      res.end(
        JSON.stringify({
          id: 253372,
          name: 'O Instituto',
          original_name: 'The Institute',
          overview: 'Crianças com poderes.',
          poster_path: '/inst.jpg',
          backdrop_path: '/inst-bg.jpg',
          first_air_date: '2025-07-13',
          vote_average: 7.5,
          genres: [{ name: 'Mistério' }],
          number_of_seasons: 2,
          number_of_episodes: 16,
        })
      );
      return;
    }
    if (req.url.startsWith('/movie/693134')) {
      res.end(
        JSON.stringify({
          id: 693134,
          title: 'Duna: Parte Dois',
          original_title: 'Dune: Part Two',
          overview: 'Paul Atreides.',
          poster_path: '/dune.jpg',
          backdrop_path: '/dune-bg.jpg',
          release_date: '2024-02-27',
          vote_average: 8.2,
          runtime: 166,
          genres: [{ name: 'Ficção científica' }],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  const tmdbBaseUrl = await startServer(mockTMDB);

  try {
    const res1 = await buildStaticSite({
      outDir,
      cacheFile,
      source: dumpFile,
      tmdbBaseUrl,
      tmdbReadAccessToken: 'test-token',
      tmdbLanguage: 'pt-BR',
      basePath: '/betor-site',
      chunkSize: 1,
    });

    assert.equal(res1.totalTorrents, 2);
    assert.equal(res1.uniqueTitles, 2);
    assert.equal(res1.chunkCount, 2);
    assert.equal(res1.tmdbFetched, 2);
    assert.equal(res1.basePath, '/betor-site');
    assert.equal(tmdbCalls, 2);

    const indexHtml = await fs.readFile(path.join(outDir, 'index.html'), 'utf8');
    assert.match(indexHtml, /<meta name="betor-mode" content="static">/);
    assert.equal((indexHtml.match(/name="betor-mode"/g) || []).length, 1, 'must not leave duplicate betor-mode meta tags');
    assert.match(indexHtml, /<meta name="betor-base" content="\/betor-site">/);
    assert.match(indexHtml, /href="\/betor-site\/assets\/styles\.css/);
    assert.match(indexHtml, /src="\/betor-site\/assets\/app\.js/);
    assert.match(indexHtml, /href="\/betor-site\/filmes"/);
    const html404 = await fs.readFile(path.join(outDir, '404.html'), 'utf8');
    assert.equal(html404, indexHtml);

    const staticCatalogAsset = await fs.readFile(path.join(outDir, 'assets', 'static-catalog.js'), 'utf8');
    assert.match(staticCatalogAsset, /createStaticCatalog/);

    const home = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'home.json'), 'utf8'));
    assert.equal(home.stats.tmdb_enabled, true);
    assert.equal(home.recent_series[0].title, 'O Instituto');
    assert.equal(home.recent_movies[0].title, 'Duna: Parte Dois');
    assert.equal(home.recent_torrents[0].size_bytes, 1073741824);

    const titles = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'titles.json'), 'utf8'));
    assert.equal(titles.titles.length, 2);
    assert.equal(titles.chunk_count, 2);

    const chunk0 = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'torrents-0.json'), 'utf8'));
    assert.equal(chunk0.length, 1);

    // Second run must reuse cache without calling TMDB again
    const res2 = await buildStaticSite({
      outDir,
      cacheFile,
      source: dumpFile,
      tmdbBaseUrl,
      tmdbReadAccessToken: 'test-token',
      tmdbLanguage: 'pt-BR',
      basePath: '/betor-site',
      chunkSize: 1,
    });
    assert.equal(res2.tmdbFetched, 0);
    assert.equal(tmdbCalls, 2);
  } finally {
    await closeServer(mockTMDB);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
