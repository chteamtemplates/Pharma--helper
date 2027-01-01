import React from 'react';
import { splitBidiRuns } from '../lib/bidi';

interface BidiTextProps {
  text: string | null | undefined;
}

/**
 * Safely renders Mix/Arabic text with inline LTR isolation (`<bdi dir="ltr">`)
 * around embedded Latin scientific terms, chemical formulas, codes, and units.
 * Pure React text nodes only (never uses dangerouslySetInnerHTML).
 */
export function BidiText({ text }: BidiTextProps) {
  if (!text) return null;
  const runs = splitBidiRuns(text);
  if (runs.length === 1 && !runs[0].isolateLtr) {
    return <>{runs[0].text}</>;
  }
  return (
    <>
      {runs.map((run, idx) =>
        run.isolateLtr ? (
          <bdi key={idx} dir="ltr">
            {run.text}
          </bdi>
        ) : (
          <React.Fragment key={idx}>{run.text}</React.Fragment>
        )
      )}
    </>
  );
}
