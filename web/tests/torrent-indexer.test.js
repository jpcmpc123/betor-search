import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  base32ToHex,
  cleanFallbackTitle,
  extractImdbId,
  extractInfoHash,
  extractProviderSlugFromUrl,
  humanizeProvider,
  mapAudioLabelsToLanguages,
  parseHumanSize,
} from '../src/lib/catalog-utils.mjs';
import {
  createTorrentIndexerClient,
  dedupeAndMergeRawItems,
  matchesTitleDetail,
  normalizeTorrentIndexerItem,
} from '../src/lib/torrent-indexer.mjs';
import { createAppServer } from '../src/server.js';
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

test('torrent-indexer utilities extract IMDb, Base32/hex hashes, human sizes, providers, and audio languages', () => {
  assert.equal(extractImdbId('https://www.imdb.com/pt/title/tt35974872/'), 'tt35974872');
  assert.equal(extractImdbId('TT15239678'), 'tt15239678');
  assert.equal(extractImdbId('sem-imdb'), '');

  assert.equal(parseHumanSize('2.76 GB'), 2963527434);
  assert.equal(parseHumanSize('946,18 MB'), 992141640);
  assert.equal(parseHumanSize('583 B'), 583);
  assert.equal(parseHumanSize(''), 0);

  assert.equal(base32ToHex('E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2'), '2770fe270845674966e184be60ed1be0fe494f3a');
  assert.equal(
    extractInfoHash('magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2&dn=Dune'),
    '2770fe270845674966e184be60ed1be0fe494f3a'
  );
  assert.equal(
    extractInfoHash({ magnet_xt: 'urn:btih:2770FE270845674966E184BE60ED1BE0FE494F3A' }),
    '2770fe270845674966e184be60ed1be0fe494f3a'
  );

  assert.equal(extractProviderSlugFromUrl('https://vacatorrentmov.com/pt/tv-shows/devil-may-cry/'), 'vaca-torrent');
  assert.equal(extractProviderSlugFromUrl('https://bludvfilmes1.xyz/filme/'), 'bludv');
  assert.equal(extractProviderSlugFromUrl('https://comando1.com/filme/'), 'comando-torrents');
  assert.equal(extractProviderSlugFromUrl('https://starckfilmes-v18.com/catalog/abc/'), 'starck-filmes');
  assert.equal(extractProviderSlugFromUrl('https://torrentdosfilmes-v2.xyz/abc/'), 'torrent-dos-filmes');
  assert.equal(extractProviderSlugFromUrl('https://redetorrent.com/abc/'), 'rede-torrent');
  assert.equal(extractProviderSlugFromUrl('https://filmetorrent.com/abc/'), 'filme-torrent');

  assert.equal(humanizeProvider('vaca-torrent'), 'Vaca Torrent');
  assert.equal(humanizeProvider('filme-torrent'), 'Filme Torrent');
  assert.equal(humanizeProvider('torrent-indexer'), 'Torrent Indexer');

  assert.deepEqual(mapAudioLabelsToLanguages(['Português', 'Inglês'], 'Duna DUAL'), ['pt-BR', 'en']);
  assert.equal(
    cleanFallbackTitle('www.UIndex.org    -    Stick S02E01 1080p ATVP WEB-DL DUAL (brazilian, eng)'),
    'Stick'
  );
  assert.equal(
    cleanFallbackTitle('..MKV.Irmãos do Crime 2019 BluRay 1080p x264 DUAL 2.0 (brazilian, eng)'),
    'Irmãos do Crime'
  );
});

test('normalizeTorrentIndexerItem, dedupeAndMergeRawItems, and matchesTitleDetail handle duplicates and strict title guards', () => {
  const tiItem = normalizeTorrentIndexerItem({
    title: 'Dune Part Two (2024) [1080p] [WEBRip] (eng)',
    original_title: 'Duna: Parte 2 (2024) Dual Audio',
    details: 'https://torrentdosfilmes-v2.xyz/duna-parte-2/',
    year: '2024',
    imdb: 'https://www.imdb.com/title/tt15239678/',
    audio: ['Inglês'],
    magnet_link: 'magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2&dn=Dune.Part.Two.2024.1080p',
    date: '2024-04-15T13:00:56Z',
    info_hash: '2770fe270845674966e184be60ed1be0fe494f3a',
    size: '2.76 GB',
    files: [{ path: 'Dune.Part.Two.2024.mp4', size: '2.76 GB' }],
    seed_count: 131,
    leech_count: 38,
  });

  assert.equal(tiItem.provider_slug, 'torrent-dos-filmes');
  assert.equal(tiItem.imdb_id, 'tt15239678');
  assert.equal(tiItem.torrent_size, 2963527434);
  assert.equal(tiItem.torrent_num_seeds, 131);
  assert.equal(tiItem.torrent_num_peers, 38);
  assert.equal(tiItem.source, 'torrent-indexer');

  const vacaTv = normalizeTorrentIndexerItem({
    title: 'Hijack.S01E01-02.1080p.WEB-DL.DUAL.5.1 (brazilian)',
    details: 'https://vacatorrentmov.com/pt/tv-shows/sequestro/',
    year: '2023',
    imdb: 'https://www.imdb.com/title/tt19854762/',
    audio: ['Português'],
    magnet_link: 'magnet:?xt=urn:btih:7a191d721b23070f87d2032c4aa0c42ffe23759d',
    date: '2023-06-28T00:00:00-03:00',
    info_hash: '7a191d721b23070f87d2032c4aa0c42ffe23759d',
    size: '2.36 GB',
    seed_count: 14,
  });
  assert.equal(vacaTv.item_type, 'tv');
  assert.equal(vacaTv.provider_slug, 'vaca-torrent');
  assert.deepEqual(vacaTv.seasons, [1]);
  assert.deepEqual(vacaTv.episodes, [
    { season: 1, episode: 1 },
    { season: 1, episode: 2 },
  ]);

  const wrongYear = normalizeTorrentIndexerItem({
    title: 'Dune 2000 Mini Series 1080p',
    details: 'https://bludv.xyz/dune-2000/',
    year: '2000',
    imdb: '',
    magnet_link: 'magnet:?xt=urn:btih:1111111111111111111111111111111111111111',
  });

  assert.equal(
    matchesTitleDetail(tiItem, { mediaType: 'movie', imdbID: 'tt15239678', title: 'Duna: Parte Dois', year: '2024' }),
    true
  );
  assert.equal(
    matchesTitleDetail(wrongYear, { mediaType: 'movie', imdbID: 'tt15239678', title: 'Dune', year: '2024' }),
    false
  );
  assert.equal(
    matchesTitleDetail(tiItem, { mediaType: 'movie', imdbID: 'tt0000999', title: 'Duna: Parte Dois', year: '2024' }),
    false
  );

  // Deduplication merges Base32 TI hash into hex BeTor item and adds new vacaTv item
  const primary = [
    {
      id: 'betor-1',
      item_type: 'movie',
      tmdb_id: '693134',
      imdb_id: 'tt15239678',
      provider_slug: 'rede-torrent',
      magnet_uri: 'magnet:?xt=urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
      magnet_xt: 'urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
      torrent_name: 'Duna.Parte.Dois.2024.1080p.WEB-DL',
      languages: ['pt-BR'],
      inserted_at: '2024-04-16T00:00:00Z',
    },
  ];
  const merged = dedupeAndMergeRawItems(primary, [tiItem, vacaTv]);
  assert.equal(merged.items.length, 2);
  assert.equal(merged.enrichedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.items[0].torrent_size, 2963527434);
  assert.equal(merged.items[0].torrent_num_seeds, 131);
  assert.equal(merged.items[1].provider_slug, 'vaca-torrent');
});

test('createTorrentIndexerClient caches responses, respects 429 cooldown, and merges into Node server and static Pages build', async () => {
  let tiSearchCalls = 0;
  let force429 = false;
  let batchIndexCalls = 0;

  const mockIndexer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/search/stats') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'healthy', numberOfDocuments: 108317, service: 'meilisearch' }));
      return;
    }
    if (url.pathname === '/search') {
      tiSearchCalls++;
      if (force429) {
        res.statusCode = 429;
        res.end('too many requests');
        return;
      }
      const q = (url.searchParams.get('q') || '').toLowerCase();
      res.setHeader('Content-Type', 'application/json');

      if (q.includes('sequestro') || q.includes('tt19854762') || q === '2026') {
        batchIndexCalls++;
        res.end(
          JSON.stringify({
            count: 2,
            results: [
              {
                title: 'Hijack.S01E01-02.1080p.WEB-DL.DUAL.5.1 (brazilian)',
                details: 'https://vacatorrentmov.com/pt/tv-shows/sequestro/',
                year: '2023',
                imdb: 'https://www.imdb.com/title/tt19854762/',
                audio: ['Português'],
                magnet_link: 'magnet:?xt=urn:btih:7a191d721b23070f87d2032c4aa0c42ffe23759d',
                date: '2026-12-10T00:00:00Z',
                info_hash: '7a191d721b23070f87d2032c4aa0c42ffe23759d',
                size: '2.36 GB',
                seed_count: 22,
                leech_count: 5,
              },
              {
                title: 'Dune.Part.Two.2024.1080p.WEB-DL (eng)',
                details: 'https://torrentdosfilmes-v2.xyz/duna-2/',
                year: '2024',
                imdb: 'https://www.imdb.com/title/tt15239678/',
                audio: ['Inglês'],
                magnet_link: 'magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2',
                date: '2026-12-09T00:00:00Z',
                info_hash: '2770fe270845674966e184be60ed1be0fe494f3a',
                size: '2.76 GB',
                seed_count: 88,
                leech_count: 9,
              },
            ],
          })
        );
        return;
      }

      if (q.includes('duna') || q.includes('tt15239678')) {
        res.end(
          JSON.stringify({
            count: 2,
            results: [
              {
                title: 'Dune.Part.Two.2024.1080p.WEB-DL',
                details: 'https://torrentdosfilmes-v2.xyz/duna-2/',
                year: '2024',
                imdb: 'https://www.imdb.com/title/tt15239678/',
                audio: ['Inglês'],
                magnet_link: 'magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2',
                date: '2026-12-09T00:00:00Z',
                info_hash: '2770fe270845674966e184be60ed1be0fe494f3a',
                size: '2.76 GB',
                seed_count: 88,
                leech_count: 9,
              },
              {
                title: 'Duna Parte Dois 2024 4K BluRay DUAL',
                details: 'https://bludv.xyz/duna-2-4k/',
                year: '2024',
                imdb: 'https://www.imdb.com/title/tt15239678/',
                audio: ['Português', 'Inglês'],
                magnet_link: 'magnet:?xt=urn:btih:dddddddddddddddddddddddddddddddddddddddd',
                date: '2026-12-12T00:00:00Z',
                info_hash: 'dddddddddddddddddddddddddddddddddddddddd',
                size: '8.50 GB',
                seed_count: 52,
                leech_count: 4,
              },
            ],
          })
        );
        return;
      }

      res.end(JSON.stringify({ count: 0, results: [] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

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
              id: 693134,
              media_type: 'movie',
              title: 'Duna: Parte Dois',
              original_title: 'Dune: Part Two',
              release_date: '2024-02-27',
              poster_path: '/dune.jpg',
              vote_average: 8.2,
            },
          ],
        })
      );
      return;
    }
    if (url.pathname === '/movie/693134') {
      res.end(
        JSON.stringify({
          id: 693134,
          title: 'Duna: Parte Dois',
          original_title: 'Dune: Part Two',
          release_date: '2024-02-27',
          poster_path: '/dune.jpg',
          vote_average: 8.2,
          imdb_id: 'tt15239678',
        })
      );
      return;
    }
    if (url.pathname === '/tv/196322') {
      res.end(
        JSON.stringify({
          id: 196322,
          name: 'Sequestro',
          original_name: 'Hijack',
          first_air_date: '2023-06-28',
          poster_path: '/hijack.jpg',
          vote_average: 7.4,
          external_ids: { imdb_id: 'tt19854762' },
        })
      );
      return;
    }
    if (url.pathname === '/find/tt19854762') {
      res.end(
        JSON.stringify({
          movie_results: [],
          tv_results: [{ id: 196322, name: 'Sequestro', first_air_date: '2023-06-28', poster_path: '/hijack.jpg' }],
        })
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });

  const tiUrl = await startServer(mockIndexer);
  const tmdbUrl = await startServer(mockTMDB);

  // 1. Standalone client unit tests (cache + 429 cooldown)
  const client = createTorrentIndexerClient({ baseUrl: tiUrl, delayMs: 0 });
  const r1 = await client.search('duna', { limit: 10 });
  assert.equal(r1.length, 2);
  const callsAfterFirst = tiSearchCalls;
  await client.search('duna', { limit: 10 });
  assert.equal(tiSearchCalls, callsAfterFirst, 'second search should use TTL cache');

  force429 = true;
  const r429 = await client.search('rate-limit-test', { limit: 10 });
  assert.deepEqual(r429, []);
  const callsAfter429 = tiSearchCalls;
  await client.search('another-during-cooldown', { limit: 10 });
  assert.equal(tiSearchCalls, callsAfter429, 'cooldown should suppress requests right after 429');
  force429 = false;

  // 2. Node server with BeTor initial item + live mock torrent-indexer merge
  const { server } = createAppServer({
    betorApiUrl: '',
    tmdbBaseUrl: tmdbUrl,
    tmdbReadAccessToken: 'mock-token',
    torrentIndexerUrl: tiUrl,
    torrentIndexerEnabled: true,
    initialItems: [
      {
        id: 'betor-duna',
        item_type: 'movie',
        tmdb_id: '693134',
        imdb_id: 'tt15239678',
        provider_slug: 'rede-torrent',
        magnet_uri: 'magnet:?xt=urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
        magnet_xt: 'urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
        torrent_name: 'Duna.Parte.Dois.2024.1080p.BluRay',
        languages: ['pt-BR'],
        inserted_at: '2026-12-08T00:00:00Z',
      },
    ],
  });
  const appUrl = await startServer(server);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'betor-ti-pages-'));
  const dumpFile = path.join(tmpRoot, 'betor.json');
  const outDir = path.join(tmpRoot, 'dist');
  const cacheFile = path.join(tmpRoot, 'cache.json');

  await fs.writeFile(
    dumpFile,
    JSON.stringify({
      generated_at: '2026-12-14T00:00:00Z',
      items: [
        {
          id: 'betor-duna',
          item_type: 'movie',
          tmdb_id: '693134',
          imdb_id: 'tt15239678',
          provider_slug: 'rede-torrent',
          magnet_uri: 'magnet:?xt=urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
          magnet_xt: 'urn:btih:2770fe270845674966e184be60ed1be0fe494f3a',
          torrent_name: 'Duna.Parte.Dois.2024.1080p.BluRay',
          languages: ['pt-BR'],
          inserted_at: '2026-12-08T00:00:00Z',
        },
      ],
    })
  );

  try {
    const statusRes = await (await fetch(`${appUrl}/api/torrent-indexer/status?stats=1`)).json();
    assert.equal(statusRes.enabled, true);
    assert.equal(statusRes.stats.numberOfDocuments, 108317);

    // Search merges BeTor + BluDV from torrent-indexer and deduplicates the Base32 hash
    const searchRes = await (await fetch(`${appUrl}/v1/catalog/search?q=duna`)).json();
    assert.equal(searchRes.total_torrents, 2);
    assert.equal(searchRes.titles[0].torrent_count, 2);

    // Title detail merges torrents & shows enriched seeds/size on BeTor row + BluDV row
    const detailRes = await (await fetch(`${appUrl}/v1/catalog/title/movie/693134`)).json();
    assert.equal(detailRes.torrents.length, 2);
    assert.equal(detailRes.title.torrent_count, 2);
    const enrichedBetor = detailRes.torrents.find((t) => t.id === 'betor-duna');
    assert.equal(enrichedBetor.num_seeds, 88);
    assert.equal(enrichedBetor.size_bytes, 2963527434);

    // Browse torrents queries live torrent-indexer as well
    const browseRes = await (await fetch(`${appUrl}/v1/catalog/torrents?q=sequestro`)).json();
    assert.equal(browseRes.total, 1);
    assert.equal(browseRes.items[0].provider_slug, 'vaca-torrent');
    assert.equal(browseRes.items[0].num_seeds, 22);

    // Prowlarr /v1/search/ returns merged torrents while preserving schema
    const prowlarrRes = await (await fetch(`${appUrl}/v1/search/?q=sequestro`)).json();
    assert.equal(prowlarrRes.total, 1);
    assert.equal(prowlarrRes.items[0].provider_slug, 'vaca-torrent');

    // Static GitHub Pages build merges batch + resolves tt19854762 via TMDB /find
    const tiBatchClient = createTorrentIndexerClient({ baseUrl: tiUrl, delayMs: 0 });
    const pagesRes = await buildStaticSite({
      outDir,
      cacheFile,
      source: dumpFile,
      tmdbBaseUrl: tmdbUrl,
      tmdbReadAccessToken: 'mock-token',
      torrentIndexer: tiBatchClient,
    });
    assert.ok(batchIndexCalls >= 1);
    assert.equal(pagesRes.totalTorrents, 2);
    assert.equal(pagesRes.torrentIndexerAdded, 1);
    assert.equal(pagesRes.torrentIndexerEnriched, 1);
    assert.equal(pagesRes.imdbResolved, 1);
    assert.equal(pagesRes.uniqueTitles, 2);

    const homeJson = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'home.json'), 'utf8'));
    assert.equal(homeJson.stats.torrent_indexer_enabled, true);
    assert.equal(homeJson.stats.torrent_indexer_added, 1);

    const chunk0 = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'torrents-0.json'), 'utf8'));
    const hijackRow = chunk0.find((r) => r[4] === 'vaca-torrent');
    assert.ok(hijackRow, 'expected vaca-torrent row from torrent-indexer in static chunk');
    assert.equal(hijackRow[2], '196322'); // resolved via /find/tt19854762
    assert.equal(hijackRow[13], 22); // num_seeds
    assert.equal(hijackRow[15], 'torrent-indexer');
  } finally {
    await closeServer(server);
    await closeServer(mockIndexer);
    await closeServer(mockTMDB);
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
