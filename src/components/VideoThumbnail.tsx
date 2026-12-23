import { useState } from 'react';
import { Film } from 'lucide-react';

interface VideoThumbnailProps {
  src: string;
  alt: string;
  className?: string;
}

export function VideoThumbnail({ src, alt, className = 'w-full h-full object-cover' }: VideoThumbnailProps) {
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return (
      <div
        className="w-full h-full bg-slate-100 flex flex-col items-center justify-center text-slate-400 select-none"
        aria-label={alt}
      >
        <Film className="w-6 h-6 mb-1" />
        <span className="text-xs font-medium">วิดีโอ</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
