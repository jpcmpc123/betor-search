import { describe, expect, test } from 'bun:test';
import {
  computePopularitySizeScore,
  dedupeTorrents,
  isBrazilianTorrent,
  isDubbedOrDualTorrent,
  normalizeTrackerSlug,
  parseMicoLeaoStream,
  parseOpenSubtitlesResponse,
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

  test('popularity_size ranks big + popular releases ahead of small ones and demotes dead torrents', () => {
    const bigPopular = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'Nathan for You S01E01 1080p AMZN WEB-DL\n👤 208 💾 1.49 GB ⚙️ ThePirateBay',
        infoHash: '1111111111111111111111111111111111111111',
      },
      'tv',
      'tt2297757',
      1,
    )!;
    const smallMoreSeeds = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'Nathan for You S01 1080p x265\n👤 636 💾 576.95 MB ⚙️ 1337x',
        infoHash: '2222222222222222222222222222222222222222',
      },
      'tv',
      'tt2297757',
      1,
    )!;
    const deadHuge = parseTorrentioStream(
      {
        name: 'Torrentio\n4k',
        title: 'Nathan for You S01 2160p REMUX\n👤 0 💾 50 GB ⚙️ EXT',
        infoHash: '3333333333333333333333333333333333333333',
      },
      'tv',
      'tt2297757',
      1,
    )!;

    expect(computePopularitySizeScore(bigPopular)).toBeGreaterThan(
      computePopularitySizeScore(smallMoreSeeds),
    );
    const sorted = sortTorrents([deadHuge, smallMoreSeeds, bigPopular], 'popularity_size');
    expect(sorted.map((x) => x.info_hash)).toEqual([
      '1111111111111111111111111111111111111111',
      '2222222222222222222222222222222222222222',
      '3333333333333333333333333333333333333333',
    ]);
  });

  test('parseOpenSubtitlesResponse keeps only https PT-BR/PT-PT subs, dedupes, and prioritizes PT-BR', () => {
    const subs = parseOpenSubtitlesResponse([
      { id: '1', lang: 'eng', url: 'https://subs5.strem.io/en.srt', subtitleFileName: 'en.srt' },
      { id: '2', lang: 'por', url: 'https://subs5.strem.io/pt.srt', subtitleFileName: 'pt.srt', releaseGroup: 'NTb' },
      { id: '3', lang: 'pob', url: 'https://subs5.strem.io/pob.srt', subtitleFileName: 'pob.srt', releaseGroup: 'SiGMA', fpsMilli: 23976 },
      { id: '4', lang: 'pob', url: 'https://subs5.strem.io/pob.srt', subtitleFileName: 'dup.srt' },
      { id: '5', lang: 'pob', url: 'http://insecure.example/sub.srt', subtitleFileName: 'bad.srt' },
    ]);

    expect(subs.length).toBe(2);
    expect(subs[0].lang).toBe('pt-BR');
    expect(subs[0].lang_label).toBe('PT-BR');
    expect(subs[0].release_group).toBe('SiGMA');
    expect(subs[0].fps).toBe('23.976');
    expect(subs[1].lang).toBe('pt');
    expect(subs[1].lang_label).toBe('PT-PT');
  });

  test('anime/English Dual Audio and Spanish Latino are never falsely tagged as Brazilian dubbed', () => {
    const nyaaDual = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: '[CRUCiBLE] DAN DA DAN Season 1 (S01) (BD Remux 1080p FLAC H.264) [Dual Audio]\n👤 97 💾 6.6 GB ⚙️ NyaaSi',
        infoHash: '1234567890abcdef1234567890abcdef12345678',
      },
      'tv',
      'tt30217403',
      1,
    )!;
    expect(isBrazilianTorrent(nyaaDual)).toBe(false);
    expect(isDubbedOrDualTorrent(nyaaDual)).toBe(false);
    expect(nyaaDual.languages).toContain('en');
    expect(nyaaDual.languages).toContain('ja');

    const judasMultiSubs = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title:
          '[Judas] Dan Da Dan (Season 1) [BD 1080p][Dual-Audio][Multi-Subs]\n' +
          '👤 36 💾 567.76 MB ⚙️ NyaaSi\n' +
          'Dubbed / Multi Subs / Dual Audio / 🇬🇧 / 🇵🇹 / 🇪🇸 / 🇫🇷',
        infoHash: 'abcdef1234567890abcdef1234567890abcdef12',
      },
      'tv',
      'tt30217403',
      1,
    )!;
    expect(isBrazilianTorrent(judasMultiSubs)).toBe(true);
    expect(isDubbedOrDualTorrent(judasMultiSubs)).toBe(false);
    expect(judasMultiSubs.languages).toContain('pt-sub');
    expect(judasMultiSubs.languages).not.toContain('pt-BR');

    const comandoBr = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'DAN DA DAN S01 2024 WEB-DL 1080p x264 DUAL 2.0\n👤 14 💾 906.33 MB ⚙️ Comando\nDubbed / Dual Audio / 🇵🇹',
        infoHash: 'fedcba0987654321fedcba0987654321fedcba09',
      },
      'tv',
      'tt30217403',
      1,
    )!;
    expect(isBrazilianTorrent(comandoBr)).toBe(true);
    expect(isDubbedOrDualTorrent(comandoBr)).toBe(true);
    expect(comandoBr.languages).toContain('pt-BR');

    const spanishLatino = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title: 'The Godfather (1972) 1080p Dual Audio Español Latino Ing\n👤 7 💾 5.6 GB ⚙️ ThePirateBay\n🇬🇧 / 🇪🇸 / 🇵🇹',
        infoHash: '0000111122223333444455556666777788889999',
      },
      'movie',
      'tt0068646',
    )!;
    expect(isBrazilianTorrent(spanishLatino)).toBe(false);
    expect(isDubbedOrDualTorrent(spanishLatino)).toBe(false);

    const sorted = sortTorrents([nyaaDual, judasMultiSubs, spanishLatino, comandoBr], 'best');
    expect(sorted[0].info_hash).toBe(comandoBr.info_hash);
    expect(sorted[1].info_hash).toBe(judasMultiSubs.info_hash);
  });

  test('multi-audio packs that explicitly include Portuguese are preserved while NF Multi-Audio is tagged pt-multi', () => {
    const toonsHub = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title:
          '[ToonsHub] DAN DA DAN S01E01 1080p CR WEB-DL (Multi-Audio Multi-Subs) (English French German Spanish Tamil Telugu Italian Portuguese Hindi Dubs)\n' +
          '👤 10 💾 1.62 GB ⚙️ NyaaSi\n' +
          'Dubbed / Multi Audio / Multi Subs / 🇬🇧 / 🇵🇹 / 🇫🇷 / 🇩🇪 / 🇮🇳',
        infoHash: '1111222233334444555566667777888899990000',
      },
      'tv',
      'tt30217403',
      1,
    )!;
    expect(isBrazilianTorrent(toonsHub)).toBe(true);
    expect(isDubbedOrDualTorrent(toonsHub)).toBe(true);
    expect(toonsHub.languages).toContain('pt-BR');

    const varygNfMulti = parseTorrentioStream(
      {
        name: 'Torrentio\n1080p',
        title:
          'DAN DA DAN S02E01 1080p NF WEB-DL MULTi AAC2.0 H 264-VARYG (Multi-Audio Multi-Subs)\n' +
          '👤 15 💾 1.05 GB ⚙️ NyaaSi\n' +
          'Dubbed / Multi Audio / Multi Subs / 🇬🇧 / 🇮🇹 / 🇵🇹 / 🇪🇸 / 🇫🇷',
        infoHash: 'aaaa22223333444455556666777788889999bbbb',
      },
      'tv',
      'tt30217403',
      2,
    )!;
    expect(isBrazilianTorrent(varygNfMulti)).toBe(true);
    expect(isDubbedOrDualTorrent(varygNfMulti)).toBe(false);
    expect(varygNfMulti.languages).toContain('pt-multi');
    expect(varygNfMulti.languages).not.toContain('pt-BR');
  });
});
