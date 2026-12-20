import React from 'react';
import { Magnet } from 'lucide-react';
import { useTorrentCount } from '../services/torrents';

interface TorrentAvailabilityBadgeProps {
  mediaType: 'movie' | 'tv';
  tmdbId: number | string;
}

export const TorrentAvailabilityBadge: React.FC<TorrentAvailabilityBadgeProps> = ({
  mediaType,
  tmdbId,
}) => {
  const count = useTorrentCount(mediaType, tmdbId);
  if (count <= 0) return null;

  return (
    <span
      title={`${count} ${count === 1 ? 'torrent disponível' : 'torrents disponíveis'}`}
      className="pointer-events-none absolute top-1.5 left-1.5 z-20 inline-flex items-center gap-0.5 rounded-[3px] bg-[#14181c]/85 border border-[#00e054]/55 px-1 py-0.5 text-[10px] font-bold leading-none text-[#00e054] shadow-sm backdrop-blur-[2px]"
    >
      <Magnet className="w-2.5 h-2.5" />
      <span>{count > 99 ? '99+' : count}</span>
    </span>
  );
};
