// components/SeamlessImage.tsx
// Flicker-free 3-tier distance image component:
// - Tier 'none': 0 KB downloaded (lightweight dark placeholder)
// - Tier 'thumb': downloads compact thumbnail only (after 45ms settle debounce in observer mode)
// - Tier 'feed': swaps crisp feed image smoothly over thumbnail with zero white flash
// - Single-pass dedup: never downloads twice when thumbUrl === feedUrl

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  dedupeImageVariants,
  imageCache,
  MediaLoadTier,
  observeForFeed,
  observeForGridFeed,
  observeForGridThumbnail,
  observeForThumbnail,
} from '../utils/imageCache';

export interface SeamlessImageProps {
  thumbUrl?: string | null;
  feedUrl?: string | null;
  alt?: string;
  className?: string;
  imgClassName?: string;
  /** Optional explicit distance tier (e.g. for Stories Rail or index-controlled grids) */
  tier?: MediaLoadTier;
  /** Observer distance profile when `tier` is not explicitly provided */
  mode?: 'feed' | 'grid';
  /** Force immediate load (e.g. first 2 visible items) */
  priority?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  fallback?: React.ReactNode;
}

export const SeamlessImage: React.FC<SeamlessImageProps> = React.memo(
  ({
    thumbUrl,
    feedUrl,
    alt = '',
    className = '',
    imgClassName = 'w-full h-full object-cover',
    tier: explicitTier,
    mode = 'feed',
    priority = false,
    onClick,
    fallback,
  }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);

    const { thumb, feed, isSinglePass } = useMemo(
      () => dedupeImageVariants(thumbUrl, feedUrl),
      [thumbUrl, feedUrl]
    );

    const feedAlreadyCached = Boolean(feed && imageCache.isCached(feed));
    const thumbAlreadyCached = Boolean(thumb && imageCache.isCached(thumb));

    const [observedTier, setObservedTier] = useState<MediaLoadTier>(() => {
      if (explicitTier) return explicitTier;
      if (priority || feedAlreadyCached) return 'feed';
      if (thumbAlreadyCached) return 'thumb';
      return 'none';
    });

    const effectiveTier: MediaLoadTier = explicitTier ?? observedTier;

    const [thumbLoaded, setThumbLoaded] = useState<boolean>(thumbAlreadyCached);
    const [feedLoaded, setFeedLoaded] = useState<boolean>(feedAlreadyCached);
    const [feedError, setFeedError] = useState<boolean>(false);

    useEffect(() => {
      setFeedError(false);
      setFeedLoaded(Boolean(feed && imageCache.isCached(feed)));
      setThumbLoaded(Boolean(thumb && imageCache.isCached(thumb)));
    }, [thumb, feed]);

    useEffect(() => {
      if (explicitTier) return;
      if (priority || feedAlreadyCached) {
        setObservedTier('feed');
        return;
      }
      const el = containerRef.current;
      if (!el) return;

      const obsThumb = mode === 'grid' ? observeForGridThumbnail : observeForThumbnail;
      const obsFeed = mode === 'grid' ? observeForGridFeed : observeForFeed;

      const cleanups: Array<() => void> = [];

      if (thumb && !isSinglePass) {
        cleanups.push(
          obsThumb(el, () => {
            setObservedTier((prev) => (prev === 'none' ? 'thumb' : prev));
          })
        );
      }

      cleanups.push(
        obsFeed(el, () => {
          setObservedTier('feed');
        })
      );

      return () => {
        cleanups.forEach((fn) => fn());
      };
    }, [explicitTier, priority, feedAlreadyCached, mode, thumb, isSinglePass]);

    const shouldLoadThumb =
      Boolean(thumb) &&
      !isSinglePass &&
      (effectiveTier === 'thumb' || effectiveTier === 'feed');

    const shouldLoadFeed =
      Boolean(feed) && !feedError && effectiveTier === 'feed';

    // When single-pass (no distinct thumb), allow THUMB_ONLY tier to stay 0 KB or load feed only at FEED
    const showPlaceholder = !feedLoaded && !thumbLoaded;

    return (
      <div
        ref={containerRef}
        onClick={onClick}
        className={`relative overflow-hidden bg-[#0B1220] ${className}`}
      >
        {showPlaceholder &&
          (fallback || (
            <div className="absolute inset-0 bg-[#0F172A] animate-pulse pointer-events-none" />
          ))}

        {/* Layer 1: Compact thumbnail stays underneath until feed is decoded (zero white flash) */}
        {shouldLoadThumb && thumb && (
          <img
            src={thumb}
            alt={alt}
            decoding="async"
            loading="lazy"
            onLoad={() => {
              imageCache.markCached(thumb);
              setThumbLoaded(true);
            }}
            className={`absolute inset-0 ${imgClassName} transition-opacity duration-200 ${
              thumbLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {/* Layer 2: Crisp feed variant fades smoothly over thumbnail */}
        {shouldLoadFeed && feed && (
          <img
            src={feed}
            alt={alt}
            decoding="async"
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            onLoad={() => {
              imageCache.markCached(feed);
              setFeedLoaded(true);
            }}
            onError={() => {
              setFeedError(true);
            }}
            className={`relative z-[1] ${imgClassName} transition-opacity duration-200 ${
              feedLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}
      </div>
    );
  }
);

SeamlessImage.displayName = 'SeamlessImage';
export default SeamlessImage;
