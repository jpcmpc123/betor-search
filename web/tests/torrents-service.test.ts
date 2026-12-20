import { describe, expect, test } from 'bun:test';
import {
  dedupeTorrents,
  isBrazilianTorrent,
  isDubbedOrDualTorrent,
  normalizeTrackerSlug,
  parseMicoLeaoStream,
  parseSizeToBytes,
  parseTorrentioStream,
  sortTorrents,
} from '../src/services/torrents';

describe('PT-BR live torrent parsers & ranking', () => {
  test('parseSizeToBytes parses GB/MB/KB strings accurately', () => {
    expect(parseSizeToBytes('2.67 GB')).toBe(Math.round(2.67 * 1024 ** 3));
    expect(parseSizeToBytes('667.33 MB')).toBe(Math.round(667.33 * 1024 ** 2));
    expect(parseSizeToBytes('1,5 GB')).toBe(Math.round(1.5 * 1024 ** 3));
    expect(parseSizeToBytes('invalid')).toBe(0);
  });

  test('normalizeTrackerSlug maps known Torrentio trackers', () => {
    expect(normalizeTrackerSlug('Comando')).toBe('comando-torrents');
    expect(normalizeTrackerSlug('BluDV')).toBe('bludv');
    expect(normalizeTrackerSlug('MicoLeao')).toBe('micoleao');
    expect(normalizeTrackerSlug('ThePirateBay')).toBe('thepiratebay');
  });

  test('accent-safe PT-BR and Dublado detection', () => {
    const dual = { languages: [], release_name: 'O Poderoso Chefão - Parte I 1080p Dual Áudio BluRay 5.1.mkv' };
    const subOnly = { languages: ['pt-sub'], release_name: 'O Poderoso Chefão 720p Legendado' };
    const enOnly = { languages: ['en'], release_name: 'The Godfather 1972 1080p BluRay YTS' };

    expect(isBrazilianTorrent(dual)).toBe(true);
    expect(isDubbedOrDualTorrent(dual)).toBe(true);

    expect(isBrazilianTorrent(subOnly)).toBe(true);
    expect(isDubbedOrDualTorrent(subOnly)).toBe(false);

    expect(isBrazilianTorrent(enOnly)).toBe(false);
    expect(isDubbedOrDualTorrent(enOnly)).toBe(false);
  });

  test('parseTorrentioStream extracts movie file name, seeds, size, provider, and PT-BR dual audio', () => {
    const stream = {
      name: 'Torrentio\n1080p',
      title:
        'O Poderoso Chefão: Parte III 1080p comando4k.com\n' +
        'O Poderoso Chefão - Parte I 1080p (1972) Dual Áudio BluRay 5.1 -- By - Lucas Firmo.mkv\n' +
        '👤 39 💾 2.67 GB ⚙️ Comando\n' +
        'Dual Audio / 🇬🇧 / 🇵🇹',
      infoHash: '83b9837b116727ff698d2743c0b4a869a2e1c281',
    };

    const item = parseTorrentioStream(stream, 'movie', 'tt0068646');
    expect(item).not.toBeNull();
    expect(item!.info_hash).toBe('83b9837b116727ff698d2743c0b4a869a2e1c281');
    expect(item!.release_name).toContain('Parte I 1080p');
    expect(item!.provider_slug).toBe('comando-torrents');
    expect(item!.provider_label).toBe('Comando Torrents');
    expect(item!.num_seeds).toBe(39);
    expect(item!.size_bytes).toBe(Math.round(2.67 * 1024 ** 3));
    expect(item!.languages).toContain('pt-BR');
    expect(item!.languages).toContain('en');
    expect(item!.quality_tags).toContain('1080p');
    expect(item!.quality_tags).toContain('BluRay');
    expect(item!.quality_tags).toContain('DUAL');
  });

  test('parseTorrentioStream keeps pack name for TV series and tags season', () => {
    const stream = {
      name: 'Torrentio\n720p',
      title:
        'O.Ensaio.S01.720p.WEB-DL.DUBLADO\n' +
        'O.Ensaio.S01e01.720p.WEB-DL.DUBLADO.mp4\n' +
        '👤 6 💾 361.25 MB ⚙️ Comando\n' +
        '🇵🇹',
      infoHash: '52b4a66e11ad5d27d8027f1b487eaa7bc530db78',
    };

    const item = parseTorrentioStream(stream, 'tv', 'tt10802170', 1);
    expect(item).not.toBeNull();
    expect(item!.release_name).toBe('O.Ensaio.S01.720p.WEB-DL.DUBLADO');
    expect(item!.seasons).toEqual([1]);
    expect(isDubbedOrDualTorrent(item!)).toBe(true);
  });

  test('parseMicoLeaoStream prefixes movie title and dedupeTorrents keeps richer Torrentio metadata', () => {
    const mico = parseMicoLeaoStream(
      {
        title: 'DUBLADO DUAL ÁUDIO 5.1 MKV BLURAY 1080P',
        infoHash: '83b9837b116727ff698d2743c0b4a869a2e1c281',
      },
      'movie',
      'tt0068646',
      'O Poderoso Chefão',
    )!;
    expect(mico.release_name).toBe('O Poderoso Chefão — DUBLADO DUAL ÁUDIO 5.1 MKV BLURAY 1080P');

    const torrentio = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title:
          'Trilogia\n' +
          'O Poderoso Chefão - Parte I 1080p (1972) Dual Áudio BluRay 5.1.mkv\n' +
          '👤 39 💾 2.67 GB ⚙️ Comando\n' +
          'Dual Audio / 🇬🇧 / 🇵🇹',
        infoHash: '83b9837b116727ff698d2743c0b4a869a2e1c281',
      },
      'movie',
      'tt0068646',
    )!;

    const merged = dedupeTorrents([mico, torrentio]);
    expect(merged.length).toBe(1);
    expect(merged[0].provider_slug).toBe('comando-torrents');
    expect(merged[0].num_seeds).toBe(39);
    expect(merged[0].size_bytes).toBeGreaterThan(0);
    expect(merged[0].release_name).toContain('Parte I 1080p');
  });

  test('sortTorrents(best) ranks Dublado/Dual > Legendado > Internacional', () => {
    const enHigh = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'The.Godfather.1972.1080p.BluRay\n👤 500 💾 2.4 GB ⚙️ YTS\n🇬🇧',
        infoHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
      'movie',
      'tt0068646',
    )!;
    const subOnly = parseTorrentioStream(
      {
        name: 'Torrentio\n720p',
        title: 'O Poderoso Chefão 1 720p Legendado\n👤 50 💾 1.64 GB ⚙️ ThePirateBay\n🇵🇹',
        infoHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
      'movie',
      'tt0068646',
    )!;
    const dualDub = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'O Poderoso Chefão 1080p Dual Áudio BluRay\n👤 12 💾 2.67 GB ⚙️ Comando\nDual Audio / 🇬🇧 / 🇵🇹',
        infoHash: 'cccccccccccccccccccccccccccccccccccccccc',
      },
      'movie',
      'tt0068646',
    )!;

    const sorted = sortTorrents([enHigh, subOnly, dualDub], 'best');
    expect(sorted.map((x) => x.info_hash)).toEqual([
      'cccccccccccccccccccccccccccccccccccccccc',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
  });
});
