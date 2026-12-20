import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  buildTorrentsData,
  extractImdbId,
  extractInfoHash,
  humanizeProvider,
} from '../scripts/build-torrents-data.mjs';

test('extractInfoHash normalizes 40-char hex and 32-char base32 magnets', () => {
  const hex = '0123456789abcdef0123456789abcdef01234567';
  assert.equal(
    extractInfoHash(`magnet:?xt=urn:btih:${hex.toUpperCase()}&dn=Test`),
    hex,
  );

  // Base32 of 20 zero bytes is 32 'A's
  const base32Zeros = 'A'.repeat(32);
  assert.equal(
    extractInfoHash(`magnet:?xt=urn:btih:${base32Zeros}&dn=Zero`),
    '0'.repeat(40),
  );

  assert.equal(extractInfoHash('not-a-magnet'), '');
});

test('extractImdbId extracts normalized tt id', () => {
  assert.equal(extractImdbId('TT0133093'), 'tt0133093');
  assert.equal(extractImdbId('https://www.imdb.com/title/tt0903747/'), 'tt0903747');
  assert.equal(extractImdbId('no-imdb'), '');
});

test('humanizeProvider maps known slugs and title-cases unknown ones', () => {
  assert.equal(humanizeProvider('comando-torrents'), 'Comando Torrents');
  assert.equal(humanizeProvider('bludv'), 'BluDV');
  assert.equal(humanizeProvider('meu-novo-site'), 'Meu Novo Site');
  assert.equal(humanizeProvider(''), 'BeTor');
});

test('buildTorrentsData emits counts, index, chunks, dedupes info_hash, and counts providers', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'betor-torrents-test-'));
  try {
    const fixturePath = path.join(tmpDir, 'fixture.json');
    const outDir = path.join(tmpDir, 'out');
    const hashA = '1111111111111111111111111111111111111111';
    const hashB = '2222222222222222222222222222222222222222';
    const hashC = '3333333333333333333333333333333333333333';

    const fixture = [
      {
        id: '1',
        item_type: 'movie',
        tmdb_id: '603',
        imdb_id: 'tt0133093',
        provider_slug: 'comando-torrents',
        provider_url: 'https://example.com/matrix',
        release_name: 'Matrix.1999.1080p.BluRay.DUAL-PTBR',
        magnet_uri: `magnet:?xt=urn:btih:${hashA}&dn=Matrix`,
        languages: ['pt-BR', 'en'],
        inserted_at: '2026-01-10T10:00:00Z',
        size_bytes: 2_500_000_000,
        torrent_num_seeds: 42,
        torrent_num_peers: 10,
      },
      // Duplicate info_hash (should be deduplicated)
      {
        id: '1-dup',
        item_type: 'movie',
        tmdb_id: '603',
        imdb_id: 'tt0133093',
        provider_slug: 'bludv',
        release_name: 'Matrix.1999.1080p.BluRay.DUAL-PTBR',
        magnet_uri: `magnet:?xt=urn:btih:${hashA.toUpperCase()}&dn=Matrix`,
        languages: ['pt-BR'],
        inserted_at: '2026-01-09T10:00:00Z',
      },
      {
        id: '2',
        item_type: 'movie',
        tmdb_id: '603',
        imdb_id: 'tt0133093',
        provider_slug: 'bludv',
        release_name: 'Matrix.1999.2160p.4K.HDR.DUAL',
        magnet_uri: `magnet:?xt=urn:btih:${hashB}&dn=Matrix4K`,
        languages: ['pt-BR', 'en'],
        inserted_at: '2026-01-11T10:00:00Z',
        size_bytes: 12_000_000_000,
      },
      {
        id: '3',
        item_type: 'tv',
        tmdb_id: '1396',
        imdb_id: 'tt0903747',
        provider_slug: 'rede-torrent',
        release_name: 'Breaking.Bad.S01.1080p.WEB-DL.DUAL',
        magnet_uri: `magnet:?xt=urn:btih:${hashC}&dn=BB`,
        languages: ['pt-BR'],
        seasons: [1],
        inserted_at: '2026-01-12T10:00:00Z',
      },
    ];

    await fs.writeFile(fixturePath, JSON.stringify(fixture), 'utf8');

    const summary = await buildTorrentsData({
      source: fixturePath,
      outDir,
      chunkSize: 2,
    });

    assert.equal(summary.totalTorrents, 3);
    assert.equal(summary.totalMovies, 2);
    assert.equal(summary.totalSeries, 1);
    assert.equal(summary.uniqueTitles, 2);
    assert.equal(summary.chunkCount, 2);
    assert.equal(summary.providersCount, 3);

    const counts = JSON.parse(await fs.readFile(path.join(outDir, 'torrent-counts.json'), 'utf8'));
    assert.equal(counts.byTmdb['movie:603'], 2);
    assert.equal(counts.byTmdb['tv:1396'], 1);
    assert.equal(counts.byImdb['tt0133093'], 2);
    assert.equal(counts.byImdb['tt0903747'], 1);
    assert.equal(counts.providers.length, 3);

    const index = JSON.parse(await fs.readFile(path.join(outDir, 'torrents-index.json'), 'utf8'));
    assert.equal(index.total_torrents, 3);
    assert.equal(index.chunk_count, 2);
    assert.equal(index.chunk_size, 2);

    const chunk0 = JSON.parse(await fs.readFile(path.join(outDir, 'torrents-0.json'), 'utf8'));
    const chunk1 = JSON.parse(await fs.readFile(path.join(outDir, 'torrents-1.json'), 'utf8'));
    assert.equal(chunk0.length, 2);
    assert.equal(chunk1.length, 1);
    assert.equal(chunk0[0].length, 15);
    assert.equal(chunk0[0][0], '3'); // Breaking Bad is newest
    assert.equal(chunk1[0][0], '1'); // Matrix 1080p is oldest
    assert.equal(chunk1[0][13], 42);
    assert.equal(chunk1[0][14], 10);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
