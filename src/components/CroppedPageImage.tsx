import React, { useState } from 'react';
import {
  isFullPageCrop,
  type SourcePageCropRect,
} from '../lib/questionCropAndAuditHelpers';

interface CroppedPageImageProps {
  src: string;
  alt: string;
  crop?: SourcePageCropRect | null;
  className?: string;
  maxHeightPx?: number;
  testId?: string;
}

/**
 * Non-destructive crisp viewport crop renderer.
 * Displays either the full page or the normalized `{ x, y, w, h }` crop region
 * of the shared WebP snapshot without duplicating or modifying the underlying image.
 */
export function CroppedPageImage({
  src,
  alt,
  crop,
  className = '',
  maxHeightPx = 420,
  testId = 'question-diagram-img',
}: CroppedPageImageProps) {
  const [naturalAspect, setNaturalAspect] = useState<number>(1.414);

  if (!crop || isFullPageCrop(crop)) {
    return (
      <img
        src={src}
        alt={alt}
        data-testid={testId}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setNaturalAspect(el.naturalWidth / el.naturalHeight);
          }
        }}
        style={{ maxHeight: `${maxHeightPx}px` }}
        className={`mx-auto w-auto max-w-full rounded object-contain ${className}`}
      />
    );
  }

  const cropAspect = Math.max(0.2, Math.min(8, (crop.w / crop.h) * naturalAspect));

  return (
    <div
      data-testid={testId}
      data-crop-active="true"
      style={{
        aspectRatio: `${cropAspect}`,
        maxHeight: `${maxHeightPx}px`,
      }}
      className={`relative mx-auto w-full max-w-full overflow-hidden rounded bg-white ${className}`}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        onLoad={(e) => {
          const el = e.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            setNaturalAspect(el.naturalWidth / el.naturalHeight);
          }
        }}
        style={{
          position: 'absolute',
          maxWidth: 'none',
          maxHeight: 'none',
          width: `${100 / crop.w}%`,
          height: `${100 / crop.h}%`,
          left: `${-(crop.x / crop.w) * 100}%`,
          top: `${-(crop.y / crop.h) * 100}%`,
        }}
      />
    </div>
  );
}
