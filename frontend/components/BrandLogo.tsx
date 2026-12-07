import React, { useEffect, useState } from 'react';
import { BRAND } from '../assets/brand';

interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showWordmark?: boolean;
  logoSrc?: string | null;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'md',
  showWordmark = true,
  logoSrc,
  className = '',
}) => {
  const effectiveSrc = (logoSrc || '').trim() || BRAND.logoPath;
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [effectiveSrc]);

  const isHeroXl = size === 'xl';

  const imgDimensions =
    size === 'sm'
      ? 'h-8 w-8 rounded-md'
      : size === 'lg'
        ? 'h-14 w-16 rounded-md'
        : isHeroXl
          ? 'h-28 w-64 sm:h-32 sm:w-72 rounded-2xl border-neutral-200/90 dark:border-neutral-700/80 ring-1 ring-blue-950/5 shadow-[0_14px_34px_-10px_rgba(10,46,138,0.2),0_4px_12px_-4px_rgba(0,0,0,0.06)]'
          : 'h-9 w-9 rounded-md';

  return (
    <div className={`inline-flex items-center gap-2.5 shrink-0 ${className}`}>
      <div
        className={`${imgDimensions} border border-neutral-200 dark:border-neutral-700 bg-white overflow-hidden flex items-center justify-center shrink-0`}
      >
        {!imgError && effectiveSrc ? (
          <img
            src={effectiveSrc}
            alt="MUN COMPUTER Logo"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className={`h-full w-full object-contain ${isHeroXl ? 'px-3.5 py-2.5' : 'p-0.5'}`}
          />
        ) : (
          <svg
            viewBox="0 0 36 36"
            className="h-full w-full p-1"
            aria-hidden="true"
          >
            <rect x="2" y="2" width="32" height="32" rx="4" fill="#0A2E8A" />
            <path
              d="M8 25V11h4.2l5.8 8.2L23.8 11H28v14h-4v-7.5L18 25l-6-7.5V25H8z"
              fill="#FFFFFF"
            />
            <circle cx="29" cy="7" r="3" fill="#DC2626" />
          </svg>
        )}
      </div>

      {showWordmark && (
        <span
          className={`font-bold tracking-tight text-neutral-950 dark:text-white whitespace-nowrap ${
            size === 'lg' ? 'text-xl' : size === 'sm' ? 'text-sm' : 'text-base'
          }`}
        >
          {BRAND.name}
        </span>
      )}
    </div>
  );
};
