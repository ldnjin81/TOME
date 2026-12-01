/**
 * Revision glyphs drawn in the history graphs (Smartlog, Branch Explorer).
 *
 * A revision shows the Lore mark and a merge the merge icon, both from the Epic Design System
 * (icons/eds.tsx, MIT). A disc behind each glyph hides the graph line so it reads cleanly. A
 * draft (not pushed) revision is drawn faint inside a dashed ring.
 */
import { EDS_PATHS } from './icons/eds';

type GlyphProps = {
  /** Center. */
  x?: number;
  y?: number;
  /** Outer radius of the glyph. */
  r: number;
  color: string;
  draft?: boolean;
  merge?: boolean;
  /** Fill behind the glyph (the row's background). */
  backdrop?: string;
};

export function RevisionGlyph({ x = 0, y = 0, r, color, draft = false, merge = false, backdrop = 'var(--surface)' }: GlyphProps) {
  const scale = (r * 2) / 24;
  return (
    <g transform={`translate(${x} ${y})`} className="revision-glyph" aria-hidden="true">
      <circle r={r + 1.5} fill={backdrop} stroke={draft ? color : 'none'} strokeWidth={1.2} strokeDasharray={draft ? '2.5 2' : undefined} />
      <g transform={`translate(${-r} ${-r}) scale(${scale})`}>
        <path d={merge ? EDS_PATHS.merge : EDS_PATHS.lore} fill={color} fillOpacity={draft ? 0.55 : 0.95} />
      </g>
    </g>
  );
}
