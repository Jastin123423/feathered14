import React, { useEffect, useState } from 'react';
import { LinkPreview } from '../types';
import { isSafeHttpUrl } from '../utils/linkPreview';

interface LinkPreviewCardProps {
  preview: LinkPreview;
  variant?: 'feed' | 'composer';
  onRemove?: () => void;
  className?: string;
}

export const LinkPreviewSkeleton: React.FC<{ className?: string }> = ({
  className = '',
}) => (
  <div
    className={`rounded-xl overflow-hidden border border-[#1E293B] bg-[#0F172A] animate-pulse ${className}`}
    role="status"
    aria-label="Loading link preview"
  >
    <div className="w-full h-40 sm:h-48 bg-[#1E293B]/70 flex items-center justify-center">
      <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-lg bg-[#0B1120]/80 border border-[#1E293B]">
        <i className="fas fa-circle-notch fa-spin text-[#1877F2] text-[15px]" />
        <span className="text-[#94A3B8] text-[13px] font-medium">
          Fetching link preview...
        </span>
      </div>
    </div>
    <div className="p-3.5 bg-[#162033] border-t border-[#1E293B] space-y-2.5">
      <div className="h-3 w-28 rounded bg-[#1E293B]" />
      <div className="h-4 w-4/5 rounded bg-[#273549]" />
      <div className="h-3.5 w-3/5 rounded bg-[#1E293B]" />
    </div>
  </div>
);

export const LinkPreviewCard: React.FC<LinkPreviewCardProps> = ({
  preview,
  variant = 'feed',
  onRemove,
  className = '',
}) => {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);

  // Reset image error states if preview URL or image changes
  useEffect(() => {
    setHeroImgFailed(false);
    setFaviconFailed(false);
  }, [preview?.url, preview?.image, preview?.favicon]);

  if (!preview || !isSafeHttpUrl(preview.url)) {
    return null;
  }

  const safeHref = preview.url.trim();
  const safeImage =
    preview.image && isSafeHttpUrl(preview.image) ? preview.image.trim() : null;
  const safeFavicon =
    preview.favicon && isSafeHttpUrl(preview.favicon)
      ? preview.favicon.trim()
      : null;

  const hasHeroImage = Boolean(
    safeImage && !preview.is_fallback_icon && !heroImgFailed
  );

  const fallbackIconUrl = !faviconFailed
    ? safeFavicon || (preview.is_fallback_icon ? safeImage : null)
    : null;

  const cleanDomain = (preview.domain || '').trim();
  const cleanSiteName = (preview.site_name || '').trim();
  const showDistinctSiteName =
    Boolean(cleanSiteName) &&
    cleanSiteName.toLowerCase() !== cleanDomain.toLowerCase();

  const headerLabel = showDistinctSiteName
    ? `${cleanSiteName} · ${cleanDomain}`
    : cleanDomain || cleanSiteName;

  const containerSpacing =
    variant === 'composer'
      ? 'mb-4 rounded-xl'
      : 'mx-3 sm:mx-4 mb-3 rounded-xl';

  return (
    <div
      className={`relative group overflow-hidden border border-[#1E293B] hover:border-[#1877F2]/50 bg-[#0F172A] shadow-sm transition-colors duration-200 ${containerSpacing} ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onRemove();
          }}
          aria-label="Remove link preview"
          title="Remove link preview"
          className="absolute top-2.5 right-2.5 z-20 w-8 h-8 rounded-full bg-[#0B1120]/85 hover:bg-[#0B1120] border border-[#334155] text-[#F8FAFC] flex items-center justify-center shadow-md backdrop-blur-sm transition-colors cursor-pointer"
        >
          <i className="fas fa-times text-[14px]" />
        </button>
      )}

      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="block no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1877F2]"
      >
        {hasHeroImage ? (
          <>
            <div className="relative w-full aspect-[1.91/1] max-h-[340px] bg-[#0B1120] overflow-hidden">
              <img
                src={safeImage!}
                alt={preview.title || cleanDomain || 'Link preview'}
                loading={variant === 'feed' ? 'lazy' : 'eager'}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="w-full h-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.015]"
              />
            </div>

            <div className="px-4 py-3 bg-[#162033] group-hover:bg-[#1A263D] border-t border-[#1E293B] transition-colors">
              <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  {fallbackIconUrl && (
                    <img
                      src={fallbackIconUrl}
                      alt=""
                      width={14}
                      height={14}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setFaviconFailed(true)}
                      className="w-3.5 h-3.5 rounded-sm object-contain shrink-0 bg-[#0B1120]"
                    />
                  )}
                  <span className="text-[#94A3B8] text-[12px] font-semibold uppercase tracking-wide truncate">
                    {headerLabel}
                  </span>
                </div>
                <i className="fas fa-arrow-up-right-from-square text-[#38BDF8]/80 group-hover:text-[#38BDF8] text-[11px] shrink-0 transition-colors" />
              </div>

              <div className="text-[#F8FAFC] group-hover:text-[#60A5FA] font-bold text-[16px] sm:text-[17px] leading-snug line-clamp-2 transition-colors">
                {preview.title || cleanDomain}
              </div>

              {preview.description && (
                <p className="mt-1 text-[#94A3B8] text-[14px] leading-relaxed line-clamp-2">
                  {preview.description}
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="flex items-stretch bg-[#162033] group-hover:bg-[#1A263D] transition-colors">
            <div className="w-20 sm:w-24 shrink-0 bg-[#0B1120] border-r border-[#1E293B] flex items-center justify-center p-4">
              {fallbackIconUrl ? (
                <img
                  src={fallbackIconUrl}
                  alt={cleanDomain || 'Website icon'}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFaviconFailed(true)}
                  className="w-10 h-10 rounded-lg object-contain"
                />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-[#1877F2]/15 border border-[#1877F2]/30 flex items-center justify-center">
                  <i className="fas fa-globe text-[#38BDF8] text-[18px]" />
                </div>
              )}
            </div>

            <div
              className={`flex-1 min-w-0 px-3.5 py-3 ${onRemove ? 'pr-11' : ''}`}
            >
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <span className="text-[#94A3B8] text-[12px] font-semibold uppercase tracking-wide truncate">
                  {headerLabel}
                </span>
                {!onRemove && (
                  <i className="fas fa-arrow-up-right-from-square text-[#38BDF8]/80 group-hover:text-[#38BDF8] text-[11px] shrink-0 transition-colors" />
                )}
              </div>

              <div className="text-[#F8FAFC] group-hover:text-[#60A5FA] font-bold text-[15px] sm:text-[16px] leading-snug line-clamp-2 transition-colors">
                {preview.title || cleanDomain}
              </div>

              {preview.description && (
                <p className="mt-1 text-[#94A3B8] text-[13.5px] leading-relaxed line-clamp-2">
                  {preview.description}
                </p>
              )}
            </div>
          </div>
        )}
      </a>
    </div>
  );
};

export default LinkPreviewCard;
