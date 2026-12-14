import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { normalizeReleaseTitle, formatLanguageTags } from '../src/lib/release-normalizer.mjs';
import { parseNyaaRss } from '../src/lib/providers/nyaa.mjs';
import { createDFIndexerClient } from '../src/lib/providers/dfindexer.mjs';
import { createExtraProvidersClient } from '../src/lib/providers/international.mjs';
import { createCatalogService } from '../src/lib/catalog-service.mjs';
import { buildStaticSite } from '../src/build-pages.mjs';

test('normalizeReleaseTitle normalizes episodes, ranges, season packs, movies, and language tags', () => {
  assert.deepEqual(formatLanguageTags(['pt-BR', 'en'], 'Dual Audio'), ['[Brazilian]', '[Eng]']);

  const ep = normalizeReleaseTitle('comandotorrents.to - Severance.2ª.Temporada.Episodio.03.WEB-DL.1080p.DUAL', {
    itemType: 'tv',
    languages: ['pt-BR', 'en'],
    seasons: [2],
    episodes: [{ season: 2, episode: 3 }],
  });
  assert.match(ep, /^Severance\.S02E03\.WEB-DL\.1080p \[Brazilian\] \[Eng\]$/);

  const range = normalizeReleaseTitle('The.Rehearsal.S01E01-06.WEB-DL.1080p', {
    itemType: 'tv',
    languages: ['en'],
    seasons: [1],
  });
  assert.match(range, /S01E01-E06.*\[Eng\]$/);

  const pack = normalizeReleaseTitle('Frieren Temporada 1 Completa 1080p Dual Audio', {
    itemType: 'tv',
    languages: ['pt-BR', 'ja'],
    seasons: [1],
  });
  assert.match(pack, /S01.*\[Brazilian\].*\[Jap\]$/);

  const movie = normalizeReleaseTitle('bludv.xyz - Duna.Parte.2.2024.2160p.4K.WEB-DL.Dublado', {
    itemType: 'movie',
    languages: ['pt-BR'],
  });
  assert.match(movie, /^Duna\.Parte\.2\.2024\..*2160p.*\[Brazilian\]$/);
});

test('parseNyaaRss extracts PT-BR anime releases, magnets, sizes, and seed counts', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa">
  <channel>
    <item>
      <title>[AnimeTime] Sousou no Frieren - 01-28 (1080p Dual Audio PT-BR)</title>
      <link>https://nyaa.si/download/1800001.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/1800001</guid>
      <pubDate>Sun, 10 Nov 2024 12:00:00 -0000</pubDate>
      <nyaa:seeders>42</nyaa:seeders>
      <nyaa:leechers>5</nyaa:leechers>
      <nyaa:infoHash>ABCDEF0123456789ABCDEF0123456789ABCDEF01</nyaa:infoHash>
      <nyaa:size>8.5 GiB</nyaa:size>
      <nyaa:categoryId>1_2</nyaa:categoryId>
    </item>
  </channel>
</rss>`;
  const items = parseNyaaRss(xml, 10);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'nyaa:abcdef0123456789abcdef0123456789abcdef01');
  assert.equal(items[0].provider_slug, 'nyaa');
  assert.equal(items[0].torrent_num_seeds, 42);
  assert.equal(items[0].torrent_num_peers, 5);
  assert.ok(items[0].languages.includes('pt-BR'));
  assert.ok(items[0].magnet_uri.startsWith('magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01'));
  assert.ok(items[0].torrent_size > 8_000_000_000);
});

test('createDFIndexerClient respects empty URL and handles circuit breaker on 503', async () => {
  const disabled = createDFIndexerClient({ baseUrl: '' });
  assert.equal(disabled.enabled(), false);
  assert.deepEqual(await disabled.search('O Ensaio'), []);

  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  try {
    const df = createDFIndexerClient({ baseUrl: `http://127.0.0.1:${port}`, failureThreshold: 1 });
    assert.equal(df.enabled(), true);
    assert.deepEqual(await df.search('frieren'), []);
    assert.deepEqual(await df.search('solo leveling'), []);
    assert.equal(hits, 1, 'second call should short-circuit during cooldown');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('extra providers integrate into catalog service, search ?format=arr, detail PT-BR priority, and static Pages build', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'betor-extra-prov-'));
  const mockSrv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname.startsWith('/eztv/api/get-torrents')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        torrents: [
          {
            id: '101',
            hash: '1111111111111111111111111111111111111111',
            imdb_id: '10802170',
            title: 'The Rehearsal S01E01 1080p WEB h264-KOGi',
            magnet_url: 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111&dn=The.Rehearsal.S01E01',
            season: '1',
            episode: '1',
            seeds: 250,
            peers: 30,
            size_bytes: '1500000000',
            date_released_unix: 1700000000,
          },
        ],
      }));
      return;
    }
    if (u.pathname.startsWith('/yts/api/v2/list_movies.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: {
          movies: [
            {
              title: 'Dune Part Two',
              year: 2024,
              imdb_code: 'tt15239678',
              url: 'https://yts.pw/movies/dune-part-two-2024',
              torrents: [
                {
                  hash: '2222222222222222222222222222222222222222',
                  url: 'https://yts.pw/torrent/download/222',
                  quality: '1080p',
                  type: 'bluray',
                  seeds: 400,
                  peers: 45,
                  size_bytes: 2147483648,
                  date_uploaded: '2024-05-01 10:00:00',
                },
              ],
            },
          ],
        },
      }));
      return;
    }
    if (u.pathname.startsWith('/apibay/q.php')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        {
          id: '9001',
          name: 'The.Rehearsal.S02E01.1080p.WEB-DL',
          info_hash: '3333333333333333333333333333333333333333',
          seeders: '90',
          leechers: '10',
          size: '1200000000',
          added: '1740000000',
          imdb: 'tt10802170',
          category: '205',
        },
      ]));
      return;
    }
    if (u.pathname.startsWith('/nyaa')) {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa"><channel><item><title>[SubsPlease] Frieren PT-BR S01E01 1080p</title><link>https://nyaa.si/view/99</link><nyaa:seeders>18</nyaa:seeders><nyaa:leechers>2</nyaa:leechers><nyaa:infoHash>4444444444444444444444444444444444444444</nyaa:infoHash><nyaa:size>1.4 GiB</nyaa:size></item></channel></rss>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockSrv.listen(0, '127.0.0.1', resolve));
  const { port } = mockSrv.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const extraProviders = createExtraProvidersClient({
      enabled: true,
      eztvUrl: `${base}/eztv`,
      ytsUrl: `${base}/yts`,
      apibayUrl: `${base}/apibay`,
      nyaaUrl: `${base}/nyaa`,
      delayMs: 0,
    });

    const mockTmdb = {
      enabled: () => true,
      getDetails: async (mediaType, id) => {
        if (mediaType === 'tv' && id === '204284') {
          return {
            tmdb_id: '204284',
            imdb_id: 'tt10802170',
            item_type: 'tv',
            title: 'O Ensaio',
            original_title: 'The Rehearsal',
            year: '2022',
            release_date: '2022-07-15',
          };
        }
        return null;
      },
      getBatchDetails: async () => new Map(),
      search: async () => [],
      searchPaged: async () => ({ items: [], page: 1, total_pages: 1, total_results: 0 }),
      getTrending: async () => ({ items: [], page: 1, total_pages: 1, total_results: 0 }),
    };

    const initialItems = [
      {
        id: 'betor:rehearsal-br',
        item_type: 'tv',
        tmdb_id: '204284',
        imdb_id: 'tt10802170',
        provider_slug: 'comando-torrents',
        torrent_name: 'O.Ensaio.S01E01.WEB-DL.1080p.DUAL.PT-BR',
        magnet_uri: 'magnet:?xt=urn:btih:5555555555555555555555555555555555555555&dn=O.Ensaio.PT-BR',
        languages: ['pt-BR', 'en'],
        seasons: [1],
        episodes: [{ season: 1, episode: 1 }],
        torrent_num_seeds: 5,
        inserted_at: '2024-01-01T00:00:00Z',
      },
    ];

    const service = createCatalogService({
      initialItems,
      tmdb: mockTmdb,
      extraProviders,
      fallbackSamplePath: null,
    });

    const detail = await service.getTitleDetail('tv', '204284');
    assert.equal(detail.status, 200);
    assert.ok(detail.body.torrents.length >= 3, 'should merge BeTor + EZTV + APIBay');
    assert.equal(detail.body.torrents[0].source, 'betor', 'PT-BR release must sort ahead of high-seed English release');
    assert.ok(detail.body.torrents[0].normalized_title.includes('[Brazilian]'));

    const arrSearch = await service.searchProwlarr(new URLSearchParams('q=Rehearsal&format=arr'));
    assert.ok(arrSearch.items.length >= 1);
    assert.ok(arrSearch.items[0].normalized_title);
    assert.equal(arrSearch.items[0].torrent_name, arrSearch.items[0].normalized_title);

    // Static build test with Nyaa PT-BR batch
    const fixtureFile = path.join(tmpDir, 'betor.json');
    await fs.writeFile(fixtureFile, JSON.stringify({ items: initialItems, generated_at: '2026-01-01T00:00:00Z' }));
    const outDir = path.join(tmpDir, 'dist');
    const buildRes = await buildStaticSite({
      source: fixtureFile,
      outDir,
      extraProviders,
    });
    assert.ok(buildRes.extraProvidersAdded >= 1);
    const homeJson = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'home.json'), 'utf8'));
    assert.ok(homeJson.stats.extra_providers.nyaa);
  } finally {
    await new Promise((resolve) => mockSrv.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
