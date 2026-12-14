import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPaginationPages,
  countTorrentsBySeason,
  describeBackTarget,
  esc,
  extractAvailableQualities,
  filterTitleTorrents,
  fmtBytes,
  fmtRelativeDate,
  fmtRuntime,
  formatLanguageLabel,
  isSafeHttpUrl,
  selectHeroSpotlights,
  stepPopoverIndex,
  toThumb,
} from '../public/assets/ui-helpers.js';

test('formatting and escaping helpers produce safe, consistent Brazilian Portuguese output', () => {
  assert.equal(esc('<script>"&\'</script>'), '&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;');
  assert.equal(fmtBytes(0), '');
  assert.equal(fmtBytes(1536 * 1024 * 1024), '1.5 GB');
  assert.equal(fmtRuntime(125), '2h 5min');
  assert.equal(fmtRuntime(45), '45min');
  assert.equal(fmtRelativeDate('2026-12-14T10:00:00Z', Date.parse('2026-12-14T12:00:00Z')), 'há 2h');
  assert.equal(formatLanguageLabel(['pt-BR', 'en', 'pt']), 'PT-BR / EN');
  assert.equal(toThumb('https://image.tmdb.org/t/p/w500/abc.jpg', 'w342'), 'https://image.tmdb.org/t/p/w342/abc.jpg');
  assert.equal(isSafeHttpUrl('https://example.com/item'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
});

test('buildPaginationPages generates compact windows with ellipsis', () => {
  assert.deepEqual(buildPaginationPages(1, 1), [1]);
  assert.deepEqual(buildPaginationPages(2, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildPaginationPages(1, 20), [1, 2, 'ellipsis', 20]);
  assert.deepEqual(buildPaginationPages(10, 20), [1, 'ellipsis', 9, 10, 11, 'ellipsis', 20]);
  assert.deepEqual(buildPaginationPages(20, 20), [1, 'ellipsis', 19, 20]);
});

test('stepPopoverIndex wraps cleanly for ArrowDown, ArrowUp, Home, and End', () => {
  assert.equal(stepPopoverIndex(-1, 'ArrowDown', 4), 0);
  assert.equal(stepPopoverIndex(3, 'ArrowDown', 4), 0);
  assert.equal(stepPopoverIndex(0, 'ArrowUp', 4), 3);
  assert.equal(stepPopoverIndex(-1, 'ArrowUp', 4), 3);
  assert.equal(stepPopoverIndex(2, 'Home', 4), 0);
  assert.equal(stepPopoverIndex(0, 'End', 4), 3);
  assert.equal(stepPopoverIndex(0, 'ArrowDown', 0), -1);
});

test('filterTitleTorrents filters by season, quality, provider, language, query, and sorts by size', () => {
  const sample = [
    {
      id: '1',
      release_name: 'Dexter.S01E01.1080p.WEB-DL.DUAL',
      provider_slug: 'comando-torrents',
      provider_label: 'Comando Torrents',
      quality_tags: ['1080p', 'WEB-DL', 'DUAL'],
      languages: ['pt-BR', 'en'],
      seasons: [1],
      size_bytes: 2_000_000_000,
    },
    {
      id: '2',
      release_name: 'Dexter.S02E05.2160p.4K.WEB-DL.LEG',
      provider_slug: 'rede-torrent',
      provider_label: 'Rede Torrent',
      quality_tags: ['2160p', '4K', 'WEB-DL'],
      languages: ['en'],
      seasons: [2],
      size_bytes: 6_500_000_000,
    },
    {
      id: '3',
      release_name: 'Dexter.S01E02.720p.WEB-DL.DUAL',
      provider_slug: 'rede-torrent',
      provider_label: 'Rede Torrent',
      quality_tags: ['720p', 'WEB-DL', 'DUAL'],
      languages: ['pt'],
      seasons: [1],
      size_bytes: 900_000_000,
    },
  ];

  assert.equal(filterTitleTorrents(sample, { season: '1' }).length, 2);
  assert.equal(filterTitleTorrents(sample, { quality: '2160p' }).length, 1);
  assert.equal(filterTitleTorrents(sample, { provider: 'rede-torrent', language: 'pt' }).length, 1);
  assert.equal(filterTitleTorrents(sample, { query: 's01e02' })[0].id, '3');

  const desc = filterTitleTorrents(sample, { sort: 'size_desc' });
  assert.deepEqual(desc.map((x) => x.id), ['2', '1', '3']);

  const asc = filterTitleTorrents(sample, { sort: 'size_asc' });
  assert.deepEqual(asc.map((x) => x.id), ['3', '1', '2']);

  const counts = countTorrentsBySeason(sample, [1, 2]);
  assert.equal(counts.get(1), 2);
  assert.equal(counts.get(2), 1);

  assert.deepEqual(extractAvailableQualities(sample).slice(0, 4), ['2160p', '4K', '1080p', '720p']);
});

test('selectHeroSpotlights deduplicates and prioritizes backdrop-rich titles', () => {
  const data = {
    featured: { tmdb_id: '10', item_type: 'movie', title: 'Featured', backdrop_url: 'b1', poster_url: 'p1', overview: 'ov1' },
    trending: [
      { tmdb_id: '10', item_type: 'movie', title: 'Featured Dup', backdrop_url: 'b1', poster_url: 'p1', overview: 'ov1' },
      { tmdb_id: '20', item_type: 'tv', title: 'Series A', backdrop_url: 'b2', poster_url: 'p2', overview: 'ov2' },
      { tmdb_id: '30', item_type: 'movie', title: 'Movie B', backdrop_url: '', poster_url: 'p3', overview: 'ov3' },
      { tmdb_id: '40', item_type: 'movie', title: 'Movie C', backdrop_url: 'b4', poster_url: 'p4', overview: 'ov4' },
    ],
  };

  const picks = selectHeroSpotlights(data, 3);
  assert.deepEqual(picks.map((x) => x.tmdb_id), ['10', '20', '40']);
});

test('describeBackTarget preserves contextual navigation labels', () => {
  assert.deepEqual(describeBackTarget('/buscar?q=dexter', 'tv'), {
    href: '/buscar?q=dexter',
    label: 'Voltar para a busca',
  });
  assert.deepEqual(describeBackTarget('/torrents?provider=rede-torrent', 'movie'), {
    href: '/torrents?provider=rede-torrent',
    label: 'Voltar para Torrents',
  });
  assert.deepEqual(describeBackTarget('', 'tv'), {
    href: '/series',
    label: 'Voltar para Séries',
  });
});
