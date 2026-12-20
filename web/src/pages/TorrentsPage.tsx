import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Magnet, Copy, Check, Search, Loader2, ArrowUp, Film, Tv } from 'lucide-react';
import {
  browseTorrents,
  formatBytes,
  isBrazilianTorrent,
  type TorrentItem,
  type TorrentProviderStat,
} from '../services/torrents';

const PAGE_SIZE = 30;

export const TorrentsPage: React.FC = () => {
  const [query, setQuery] = useState('');
  const [mediaType, setMediaType] = useState<'' | 'movie' | 'tv'>('');
  const [provider, setProvider] = useState('');
  const [language, setLanguage] = useState<'' | 'pt' | 'en'>('');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<TorrentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [providers, setProviders] = useState<TorrentProviderStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      browseTorrents({ q: query, mediaType, provider, language, page, size: PAGE_SIZE })
        .then((res) => {
          if (!active) return;
          setItems(res.items);
          setTotal(res.total);
          setProviders(res.providers);
          setLoading(false);
        })
        .catch(() => {
          if (!active) return;
          setItems([]);
          setTotal(0);
          setLoading(false);
        });
    }, 120);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, mediaType, provider, language, page]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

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

  return (
    <div className="max-w-[950px] mx-auto px-4 pt-6 pb-20 md:py-10">
      <div className="mb-6">
        <div className="flex items-center gap-2 mb-1">
          <Magnet className="w-5 h-5 text-[#00e054]" />
          <h1 className="text-[22px] md:text-[26px] font-bold text-white tracking-tight" style={{ fontFamily: 'var(--font-brand)' }}>
            Torrents Indexados
          </h1>
        </div>
        <p className="text-[13px] text-[#99aabb]">
          {loading ? 'Carregando índice BeTor...' : `${total.toLocaleString('pt-BR')} releases com link magnet direto`}
        </p>
      </div>

      {/* Barra de filtros */}
      <div className="rounded-[4px] border border-[#303844] bg-[#1c2228] p-3 mb-5 flex flex-wrap items-center gap-2.5">
        <div className="inline-flex rounded-[3px] border border-[#303844] overflow-hidden bg-[#14181c]">
          {(
            [
              ['', 'Todos'],
              ['movie', 'Filmes'],
              ['tv', 'Séries'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val || 'all'}
              type="button"
              onClick={() => {
                setMediaType(val);
                setPage(1);
              }}
              className={`px-3 h-8 text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                mediaType === val ? 'bg-[#00e054] text-[#14181c]' : 'text-[#99aabb] hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[#7c8ea0] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Buscar release, provedor ou IMDb..."
            className="w-full h-8 pl-8 pr-2.5 rounded-[3px] bg-[#14181c] border border-[#303844] text-[12px] text-white placeholder-[#7c8ea0] focus:outline-none focus:border-[#00e054]"
          />
        </div>

        <select
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setPage(1);
          }}
          aria-label="Provedor"
          className="h-8 px-2.5 rounded-[3px] bg-[#14181c] border border-[#303844] text-[12px] text-[#ddeeff] focus:outline-none focus:border-[#00e054]"
        >
          <option value="">Todos provedores</option>
          {providers.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.label} ({p.count})
            </option>
          ))}
        </select>

        <select
          value={language}
          onChange={(e) => {
            setLanguage(e.target.value as '' | 'pt' | 'en');
            setPage(1);
          }}
          aria-label="Idioma"
          className="h-8 px-2.5 rounded-[3px] bg-[#14181c] border border-[#303844] text-[12px] text-[#ddeeff] focus:outline-none focus:border-[#00e054]"
        >
          <option value="">Todos idiomas</option>
          <option value="pt">PT-BR / Dual</option>
          <option value="en">Inglês / Original</option>
        </select>
      </div>

      {loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-[#99aabb] text-[13px]">
          <Loader2 className="w-5 h-5 animate-spin text-[#00e054]" />
          <span>Carregando torrents...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-[4px] border border-[#303844] bg-[#1c2228] p-8 text-center text-[#99aabb] text-[13px]">
          Nenhum torrent encontrado com esses filtros.
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {items.map((item) => {
              const isBr = isBrazilianTorrent(item);
              const size = formatBytes(item.size_bytes);
              const detailLink = item.tmdb_id
                ? item.item_type === 'tv'
                  ? `/tv/${item.tmdb_id}`
                  : `/film/${item.tmdb_id}`
                : '';

              return (
                <div
                  key={item.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[4px] border border-[#303844] bg-[#1c2228] hover:border-[#445566] p-3 transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 text-[#7c8ea0] shrink-0">
                        {item.item_type === 'tv' ? <Tv className="w-3.5 h-3.5" /> : <Film className="w-3.5 h-3.5" />}
                      </span>
                      {detailLink ? (
                        <Link
                          to={detailLink}
                          className="font-mono text-[12px] leading-snug text-white hover:text-[#00e054] transition-colors break-words"
                        >
                          {item.release_name}
                        </Link>
                      ) : (
                        <span className="font-mono text-[12px] leading-snug text-white break-words">
                          {item.release_name}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 pl-5 text-[11px] text-[#99aabb]">
                      {isBr && (
                        <span className="px-1.5 py-0.5 rounded-[2px] bg-[#00e054]/15 text-[#00e054] border border-[#00e054]/40 font-semibold leading-none">
                          PT-BR / Dual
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
                      {size && <span className="font-mono text-[#ddeeff]">{size}</span>}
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
                    </div>
                  </div>

                  {item.magnet_uri && (
                    <div className="flex items-center gap-1.5 shrink-0 pl-5 sm:pl-0">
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
                        {copiedId === item.id ? (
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

          {totalPages > 1 && (
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-8 px-3 rounded-[3px] bg-[#2c3440] hover:bg-[#384252] disabled:opacity-40 disabled:cursor-not-allowed border border-[#445566]/60 text-[12px] text-white cursor-pointer"
              >
                ← Anterior
              </button>
              <span className="text-[12px] font-mono text-[#99aabb]">
                Página {page} de {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => {
                  setPage((p) => Math.min(totalPages, p + 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="h-8 px-3 rounded-[3px] bg-[#2c3440] hover:bg-[#384252] disabled:opacity-40 disabled:cursor-not-allowed border border-[#445566]/60 text-[12px] text-white cursor-pointer"
              >
                Próxima →
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default TorrentsPage;
