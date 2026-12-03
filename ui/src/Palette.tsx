/**
 * Ctrl K: one box to find a revision, a file, a branch or a command and act on it. Items match
 * when every word of the query is in their label or detail (case-insensitive).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from './i18n';

export interface PaletteItem {
  id: string;
  group: string;
  label: string;
  detail?: string;
  run: () => void;
}

const LIMIT = 60;

export function matches(item: PaletteItem, query: string) {
  const text = `${item.label} ${item.detail ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

export default function Palette({ items, onClose }: { items: PaletteItem[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const found = useMemo(() => items.filter((item) => matches(item, query)).slice(0, LIMIT), [items, query]);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function choose(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  return (
    <dialog ref={dialog} className="palette" aria-label={t("찾기")} onClose={onClose}
      onClick={(e) => { if (e.target === dialog.current) onClose(); }}>
      <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("리비전·파일·브랜치·명령 찾기")}
        role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={found[active] ? `palette-${active}` : undefined}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, found.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); choose(found[active]); }
        }} />
      <ul id="palette-list" ref={list} role="listbox" className="palette-list">
        {found.map((item, i) => (
          <li key={item.id} id={`palette-${i}`} role="option" aria-selected={i === active}
            className={i === active ? 'palette-item active' : 'palette-item'}
            onMouseMove={() => setActive(i)} onClick={() => choose(item)}>
            <span className="palette-group">{item.group}</span>
            <span className="palette-label">{item.label}</span>
            {item.detail && <span className="palette-detail">{item.detail}</span>}
          </li>
        ))}
        {found.length === 0 && <li className="palette-empty muted">{t("찾는 것이 없어요. 다른 낱말로 찾아보세요.")}</li>}
      </ul>
    </dialog>
  );
}
