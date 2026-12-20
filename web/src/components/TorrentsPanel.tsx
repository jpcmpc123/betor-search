import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Check, Magnet, Search, Loader2, ArrowUp, Subtitles, Download } from 'lucide-react';
import {
  enrichTorrentsWithLiveStats,
  fetchPortugueseSubtitles,
  formatBytes,
  getTorrentsForTitle,
  isBrazilianTorrent,
  isDubbedOrDualTorrent,
  sortTorrents,
  type SubtitleItem,
  type TorrentItem,
  type TorrentSortMode,
} from '../services/torrents';

interface TorrentsPanelProps {
  mediaType: 'movie' | 'tv';
  tmdbId: string;
  imdbId?: string | null;
  title: string;
  numberOfSeasons?: number;
  mobile?: boolean;
}

const INITIAL_LIMIT = 12;
const STEP_LIMIT = 24;

function formatRelativeDate(iso: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 60) return `há ${diffMin || 1}m`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `há ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 30) return `há ${diffD}d`;
  return new Date(ts).toLocaleDateString('pt-BR');
}

function normalizeText(value: string): string {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function languageBadge(item: TorrentItem): { label: string; isBr: boolean; isSubOnly?: boolean } | null {
  const isBr = isBrazilianTorrent(item);
  const isDub = isDubbedOrDualTorrent(item);
  const rawName = String(item.release_name || '');
  const nameNorm = normalizeText(rawName);
  const langs = item.languages.map((l) => l.toLowerCase());
  const hasPtSub = langs.includes('pt-sub');
  const hasPtMulti = langs.includes('pt-multi');
  const hasDualWord = /\bdual[\s._-]*(audio|áudio)\b|\bdual\b/i.test(rawName);
  const hasLegWord = /\blegendado\b/.test(nameNorm);

  if (hasPtSub || (hasLegWord && !isDub)) {
    return { label: 'Legendado PT-BR', isBr: true, isSubOnly: true };
  }
  if (isDub) {
    if (hasDualWord || langs.some((l) => l.startsWith('en'))) {
      return { label: 'Dual / Dublado BR', isBr: true };
    }
    return { label: 'Dublado PT-BR', isBr: true };
  }
  if (hasPtMulti) {
    return { label: 'Multi Áudio (PT)', isBr: true, isSubOnly: true };
  }
  if (hasDualWord) {
    if (langs.some((l) => l.startsWith('ja'))) return { label: 'Dual (EN/JP)', isBr: false };
    if (langs.some((l) => l.startsWith('es'))) return { label: 'Dual (EN/ES)', isBr: false };
    return { label: 'Dual (EN/Orig.)', isBr: false };
  }
  if (isBr) return { label: 'PT-BR', isBr: true };
  if (langs.some((l) => l.startsWith('ja'))) return { label: 'Japonês', isBr: false };
  if (langs.some((l) => l.startsWith('es'))) return { label: 'Espanhol', isBr: false };
  if (langs.some((l) => l.startsWith('en'))) return { label: 'Inglês', isBr: false };
  return null;
}

export const TorrentsPanel: React.FC<TorrentsPanelProps> = ({
  mediaType,
  tmdbId,
  imdbId,
  title,
  numberOfSeasons,
  mobile = false,
}) => {
  const [items, setItems] = useState<TorrentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [liveUpdated, setLiveUpdated] = useState(false);

  const [seasonFilter, setSeasonFilter] = useState<number | 'all'>('all');
  const [langFilter, setLangFilter] = useState<'all' | 'br' | 'intl'>('all');
  const [qualityFilter, setQualityFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<TorrentSortMode>('best');
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_LIMIT);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [subtitles, setSubtitles] = useState<SubtitleItem[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const [subRequested, setSubRequested] = useState(false);
  const [subShowAll, setSubShowAll] = useState(false);
  const [subEpisode, setSubEpisode] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setLoading(true);
    setLiveUpdated(false);
    setSeasonFilter('all');
    setLangFilter('all');
    setQualityFilter('');
    setProviderFilter('');
    setQuery('');
    setVisibleLimit(INITIAL_LIMIT);
    setSubtitles([]);
    setSubRequested(false);
    setSubShowAll(false);
    setSubEpisode(1);

    getTorrentsForTitle({
      mediaType,
      tmdbId,
      imdbId: imdbId || '',
      title,
      numberOfSeasons,
    })
      .then((found) => {
        if (!active || controller.signal.aborted) return;
        setItems(found);
        setLoading(false);

        if (found.length > 0) {
          void enrichTorrentsWithLiveStats(found, controller.signal, (updated) => {
            if (!active || controller.signal.aborted) return;
            setItems(updated);
            setLiveUpdated(true);
          });
        }
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setItems([]);
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [mediaType, tmdbId, imdbId, title, numberOfSeasons]);

  const { seasons, qualities, providers, brCount, dubbedCount, intlCount } = useMemo(() => {
    const sSet = new Set<number>();
    const qSet = new Set<string>();
    const pMap = new Map<string, string>();
    let br = 0;
    let dubbed = 0;
    let intl = 0;
    for (const item of items) {
      item.seasons.forEach((s) => sSet.add(s));
      item.quality_tags.forEach((q) => {
        if (['4K', '1080p', '720p', '480p', 'WEB-DL', 'WEBRip', 'BluRay', 'HDR'].includes(q)) {
          qSet.add(q);
        }
      });
      if (item.provider_slug) pMap.set(item.provider_slug, item.provider_label);
      if (seasonFilter === 'all' || item.seasons.includes(seasonFilter)) {
        if (isBrazilianTorrent(item)) br++;
        else intl++;
        if (isDubbedOrDualTorrent(item)) dubbed++;
      }
    }
    return {
      seasons: Array.from(sSet).sort((a, b) => a - b),
      qualities: Array.from(qSet),
      providers: Array.from(pMap.entries()).map(([slug, label]) => ({ slug, label })),
      brCount: br,
      dubbedCount: dubbed,
      intlCount: intl,
    };
  }, [items, seasonFilter]);

  const activeSubSeason = seasonFilter === 'all' ? (seasons[0] || 1) : seasonFilter;
  const shouldShowSubtitles = subRequested || (!loading && items.length > 0 && dubbedCount === 0 && Boolean(imdbId));

  useEffect(() => {
    if (!shouldShowSubtitles || !imdbId) return;
    let active = true;
    setSubLoading(true);
    fetchPortugueseSubtitles({
      mediaType,
      imdbId,
      season: activeSubSeason,
      episode: subEpisode,
    })
      .then((found) => {
        if (!active) return;
        setSubtitles(found);
        setSubLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setSubtitles([]);
        setSubLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shouldShowSubtitles, mediaType, imdbId, activeSubSeason, subEpisode]);

  const subtitleGroups = useMemo(() => {
    const groups = new Set<string>();
    for (const s of subtitles) {
      const grp = s.release_group.trim().toLowerCase();
      if (grp.length >= 3) groups.add(grp);
    }
    return groups;
  }, [subtitles]);

  const filtered = useMemo(() => {
    const qLow = query.trim().toLowerCase();
    const list = items.filter((item) => {
      if (seasonFilter !== 'all' && !item.seasons.includes(seasonFilter)) return false;
      if (langFilter === 'br' && !isBrazilianTorrent(item)) return false;
      if (langFilter === 'intl' && isBrazilianTorrent(item)) return false;
      if (qualityFilter && !item.quality_tags.includes(qualityFilter)) return false;
      if (providerFilter && item.provider_slug !== providerFilter) return false;
      if (qLow && !item.release_name.toLowerCase().includes(qLow) && !item.provider_label.toLowerCase().includes(qLow)) {
        return false;
      }
      return true;
    });
    return sortTorrents(list, sortMode);
  }, [items, seasonFilter, langFilter, qualityFilter, providerFilter, query, sortMode]);

  const showing = filtered.slice(0, visibleLimit);
  const remaining = filtered.length - showing.length;

  const handleCopy = async (item: TorrentItem) => {
    try {
      await navigator.clipboard.writeText(item.magnet_uri);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = item.magnet_uri;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      ta.remove();
    }
    setCopiedId(item.id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === item.id ? null : cur));
    }, 1800);
  };

  if (loading) {
    return (
      <div className={`flex items-center gap-2.5 text-[13px] text-[#99aabb] py-6 ${mobile ? 'px-1' : ''}`}>
        <Loader2 className="w-4 h-4 animate-spin text-[#00e054]" />
        <span>Buscando torrents (BeTor + Torrentio PT-BR + Mico-Leão + YTS/EZTV)...</span>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-[4px] border border-[#303844] bg-[#1c2228] p-4 text-[13px] text-[#99aabb]">
        <p className="text-white font-medium mb-1">Nenhum torrent encontrado para este título.</p>
        <p className="text-[12px] text-[#7c8ea0]">
          Nem o índice BeTor nem as fontes ao vivo (Torrentio PT-BR, Mico-Leão Dublado, EZTV/YTS) retornaram links magnet para este ID no momento.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Resumo e pílulas de idioma */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLangFilter('all')}
            className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
              langFilter === 'all'
                ? 'bg-[#00e054]/15 border-[#00e054]/60 text-[#00e054]'
                : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
            }`}
          >
            Todos ({items.length})
          </button>
          {brCount > 0 && (
            <button
              type="button"
              onClick={() => setLangFilter('br')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                langFilter === 'br'
                  ? 'bg-[#00e054]/15 border-[#00e054]/60 text-[#00e054]'
                  : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
              }`}
            >
              {dubbedCount > 0 ? `PT-BR / Dublado (${brCount})` : `Legendado / Multi PT (${brCount})`}
            </button>
          )}
          {intlCount > 0 && (
            <button
              type="button"
              onClick={() => setLangFilter('intl')}
              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                langFilter === 'intl'
                  ? 'bg-[#40bcf4]/15 border-[#40bcf4]/60 text-[#40bcf4]'
                  : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
              }`}
            >
              Inglês / Original ({intlCount})
            </button>
          )}
          {Boolean(imdbId) && dubbedCount > 0 && (
            <button
              type="button"
              onClick={() => setSubRequested((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                shouldShowSubtitles
                  ? 'bg-[#40bcf4]/15 border-[#40bcf4]/60 text-[#40bcf4]'
                  : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
              }`}
            >
              <Subtitles className="w-3 h-3" />
              Legendas PT-BR
            </button>
          )}
        </div>

        <span className="text-[11px] text-[#7c8ea0]">
          {filtered.length} release{filtered.length === 1 ? '' : 's'}
          {liveUpdated ? ' · seeds ao vivo' : ''}
        </span>
      </div>

      {/* Abas de temporada (séries) */}
      {seasons.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => {
              setSeasonFilter('all');
              setLangFilter('all');
              setSubShowAll(false);
              setSubEpisode(1);
            }}
            className={`px-2.5 py-1 rounded-[3px] text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap border transition-colors cursor-pointer ${
              seasonFilter === 'all'
                ? 'bg-[#00e054] border-[#00e054] text-[#14181c]'
                : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
            }`}
          >
            Todas
          </button>
          {seasons.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setSeasonFilter(s);
                setLangFilter('all');
                setSubShowAll(false);
                setSubEpisode(1);
              }}
              className={`px-2.5 py-1 rounded-[3px] text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap border transition-colors cursor-pointer ${
                seasonFilter === s
                  ? 'bg-[#00e054] border-[#00e054] text-[#14181c]'
                  : 'bg-[#1c2228] border-[#303844] text-[#99aabb] hover:text-white'
              }`}
            >
              T{String(s).padStart(2, '0')}
            </button>
          ))}
        </div>
      )}

      {/* Filtros compactos */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[140px]">
          <Search className="w-3.5 h-3.5 text-[#7c8ea0] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleLimit(INITIAL_LIMIT);
            }}
            placeholder="Filtrar release..."
            className="w-full h-8 pl-8 pr-2.5 rounded-[3px] bg-[#1c2228] border border-[#303844] text-[12px] text-white placeholder-[#7c8ea0] focus:outline-none focus:border-[#00e054]"
          />
        </div>

        {qualities.length > 0 && (
          <select
            value={qualityFilter}
            onChange={(e) => setQualityFilter(e.target.value)}
            aria-label="Qualidade"
            className="h-8 px-2 rounded-[3px] bg-[#1c2228] border border-[#303844] text-[12px] text-[#ddeeff] focus:outline-none focus:border-[#00e054]"
          >
            <option value="">Qualidade</option>
            {qualities.map((q) => (
              <option key={q} value={q}>
                {q}
              </option>
            ))}
          </select>
        )}

        {providers.length > 1 && (
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            aria-label="Provedor"
            className="h-8 px-2 rounded-[3px] bg-[#1c2228] border border-[#303844] text-[12px] text-[#ddeeff] focus:outline-none focus:border-[#00e054]"
          >
            <option value="">Provedor</option>
            {providers.map((p) => (
              <option key={p.slug} value={p.slug}>
                {p.label}
              </option>
            ))}
          </select>
        )}

        <select
          value={sortMode}
          onChange={(e) => setSortMode(e.target.value as TorrentSortMode)}
          aria-label="Ordenar torrents"
          className="h-8 px-2 rounded-[3px] bg-[#1c2228] border border-[#303844] text-[12px] text-[#ddeeff] focus:outline-none focus:border-[#00e054]"
        >
          <option value="best">Melhor (PT-BR + População + Tamanho)</option>
          <option value="popularity_size">Maior população + tamanho</option>
          <option value="seeds">Mais seeds</option>
          <option value="size_desc">Maior tamanho</option>
          <option value="recent">Mais recentes</option>
        </select>
      </div>

      {/* Legendas PT-BR (exibidas automaticamente quando não há dublagem) */}
      {shouldShowSubtitles && (
        <div className="rounded-[4px] border border-[#40bcf4]/40 bg-[#18222b] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px]">
              <Subtitles className="w-4 h-4 text-[#40bcf4] shrink-0" />
              <span className="font-semibold text-white">
                {dubbedCount === 0
                  ? seasonFilter === 'all'
                    ? 'Sem dublagem PT-BR — Legendas em Português'
                    : `Sem dublagem PT-BR na T${String(seasonFilter).padStart(2, '0')} — Legendas em Português`
                  : 'Legendas em Português (OpenSubtitles)'}
              </span>
              {!subLoading && subtitles.length > 0 && (
                <span className="text-[11px] text-[#40bcf4]">
                  ({subtitles.length})
                </span>
              )}
            </div>

            {mediaType === 'tv' && (
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="text-[#99aabb]">T{String(activeSubSeason).padStart(2, '0')}</span>
                <select
                  value={subEpisode}
                  onChange={(e) => setSubEpisode(Number(e.target.value))}
                  aria-label="Episódio da legenda"
                  className="h-7 px-1.5 rounded-[3px] bg-[#14181c] border border-[#303844] text-[11px] text-[#ddeeff] focus:outline-none focus:border-[#40bcf4]"
                >
                  {Array.from({ length: 24 }, (_, idx) => idx + 1).map((ep) => (
                    <option key={ep} value={ep}>
                      Ep {String(ep).padStart(2, '0')}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {subLoading ? (
            <div className="flex items-center gap-2 text-[12px] text-[#99aabb] py-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#40bcf4]" />
              <span>Buscando legendas PT-BR...</span>
            </div>
          ) : subtitles.length === 0 ? (
            <p className="text-[12px] text-[#7c8ea0]">
              Nenhuma legenda em Português encontrada no OpenSubtitles para este {mediaType === 'tv' ? `episódio (T${String(activeSubSeason).padStart(2, '0')}E${String(subEpisode).padStart(2, '0')})` : 'filme'}.
            </p>
          ) : (
            <div className="space-y-1.5">
              {(subShowAll ? subtitles : subtitles.slice(0, 5)).map((sub) => (
                <div
                  key={sub.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-[3px] border border-[#303844] bg-[#14181c]/70 px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-mono text-[11px] text-[#ddeeff] break-words">
                      {sub.release_name}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#99aabb]">
                      <span
                        className={`px-1.5 py-0.5 rounded-[2px] font-semibold leading-none ${
                          sub.lang === 'pt-BR'
                            ? 'bg-[#00e054]/15 text-[#00e054] border border-[#00e054]/40'
                            : 'bg-[#40bcf4]/15 text-[#40bcf4] border border-[#40bcf4]/40'
                        }`}
                      >
                        {sub.lang_label}
                      </span>
                      {sub.release_group && (
                        <span className="px-1.5 py-0.5 rounded-[2px] bg-[#2c3440] text-[#ddeeff] leading-none">
                          {sub.release_group}
                        </span>
                      )}
                      {sub.release_format && <span>{sub.release_format}</span>}
                      {sub.fps && <span>{sub.fps} fps</span>}
                    </div>
                  </div>
                  <a
                    href={sub.url}
                    download={sub.filename}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-[3px] bg-[#40bcf4] hover:bg-[#5ec8f8] text-[#14181c] text-[10px] font-bold uppercase tracking-wider shrink-0 transition-colors"
                  >
                    <Download className="w-3 h-3" />
                    Baixar .SRT
                  </a>
                </div>
              ))}
              {subtitles.length > 5 && (
                <button
                  type="button"
                  onClick={() => setSubShowAll((v) => !v)}
                  className="text-[11px] text-[#40bcf4] hover:text-white transition-colors cursor-pointer"
                >
                  {subShowAll ? 'Mostrar menos legendas' : `Ver todas as ${subtitles.length} legendas`}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Lista de releases */}
      {showing.length === 0 ? (
        <div className="rounded-[4px] border border-[#303844] bg-[#1c2228] p-4 text-[12px] text-[#99aabb]">
          Nenhum release corresponde aos filtros atuais.
        </div>
      ) : (
        <div className="space-y-2">
          {showing.map((item) => {
            const lang = languageBadge(item);
            const size = formatBytes(item.size_bytes);
            const relDate = formatRelativeDate(item.inserted_at);
            const isCopied = copiedId === item.id;
            const releaseLow = (item.release_name || '').toLowerCase();
            const hasMatchingSub =
              subtitleGroups.size > 0 &&
              Array.from(subtitleGroups).some((grp) => releaseLow.includes(grp));

            return (
              <div
                key={item.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[4px] border border-[#303844] bg-[#1c2228] hover:border-[#445566] p-3 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="font-mono text-[12px] leading-snug text-white break-words">
                    {item.release_name}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#99aabb]">
                    {lang && (
                      <span
                        className={`px-1.5 py-0.5 rounded-[2px] font-semibold leading-none ${
                          lang.isSubOnly
                            ? 'bg-[#40bcf4]/15 text-[#40bcf4] border border-[#40bcf4]/40'
                            : lang.isBr
                              ? 'bg-[#00e054]/15 text-[#00e054] border border-[#00e054]/40'
                              : 'bg-[#2c3440] text-[#99aabb] border border-[#445566]/60'
                        }`}
                      >
                        {lang.label}
                      </span>
                    )}
                    {hasMatchingSub && !lang?.isBr && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[2px] bg-[#40bcf4]/15 text-[#40bcf4] border border-[#40bcf4]/40 font-semibold leading-none">
                        <Subtitles className="w-2.5 h-2.5" />
                        Legenda .SRT
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded-[2px] bg-[#2c3440] text-[#ddeeff] leading-none">
                      {item.provider_label}
                    </span>
                    {item.seasons.length > 0 && (
                      <span className="text-[#40bcf4] font-mono">
                        {item.seasons.map((s) => `T${String(s).padStart(2, '0')}`).join(', ')}
                      </span>
                    )}
                    {size && <span className="font-mono font-semibold text-white">{size}</span>}
                    {item.num_seeds > 0 && (
                      <span className="inline-flex items-center gap-0.5 font-mono text-[#00e054] font-semibold">
                        <ArrowUp className="w-3 h-3" />
                        {item.num_seeds}
                      </span>
                    )}
                    {item.quality_tags.slice(0, 3).map((tag) => (
                      <span key={tag} className="font-mono text-[#7c8ea0]">
                        {tag}
                      </span>
                    ))}
                    {relDate && <span className="text-[#7c8ea0]">{relDate}</span>}
                  </div>
                </div>

                {item.magnet_uri && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <a
                      href={item.magnet_uri}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-[3px] bg-[#00e054] hover:bg-[#00c54a] text-[#14181c] text-[11px] font-bold uppercase tracking-wider transition-colors"
                    >
                      <Magnet className="w-3.5 h-3.5" />
                      Magnet
                    </a>
                    <button
                      type="button"
                      onClick={() => handleCopy(item)}
                      className="inline-flex items-center gap-1 h-8 px-2.5 rounded-[3px] bg-[#2c3440] hover:bg-[#384252] border border-[#445566]/60 text-[11px] font-semibold text-[#ddeeff] transition-colors cursor-pointer"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#00e054]" />
                          Copiado
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copiar
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {remaining > 0 && (
        <div className="pt-1 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setVisibleLimit((cur) => cur + STEP_LIMIT)}
            className="h-8 px-3 rounded-[3px] bg-[#2c3440] hover:bg-[#384252] border border-[#445566]/60 text-[11px] font-semibold text-[#ddeeff] transition-colors cursor-pointer"
          >
            Mostrar mais (+{Math.min(STEP_LIMIT, remaining)})
          </button>
        </div>
      )}
    </div>
  );
};
