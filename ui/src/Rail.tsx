/**
 * The icon rail on the left edge: the screen tabs (a vertical tablist), settings and who you are.
 * Icons are 20px line drawings (1.5px stroke) except the branch icon, which is EDS's.
 */
import type { ReactNode } from 'react';
import { EdsIcon } from './icons/eds';
import { t } from './i18n';

export type RailTab = 'branches' | 'history' | 'assets' | 'changes' | 'locks';

const line = (children: ReactNode) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

const ICONS: Record<RailTab, ReactNode> = {
  // Smartlog: a stack of revisions on one line.
  history: line(<><circle cx="6" cy="6" r="2" /><circle cx="6" cy="18" r="2" /><path d="M6 8v8" /><path d="M11 6h9M11 12h9M11 18h6" /></>),
  assets: line(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" /><rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>),
  branches: <EdsIcon name="branch" size={20} />,
  changes: line(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9.5 14h5M12 11.5v5" /></>),
  locks: line(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
};

const gear = line(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);

type Props = {
  tabs: [RailTab, string][];
  tab: RailTab;
  disabled: boolean;
  /** Small count shown on a tab (changed files, locks); 0 hides it. */
  counts: Partial<Record<RailTab, number>>;
  onTab: (tab: RailTab) => void;
  me: string;
  settingsDisabled: boolean;
  onSettings: () => void;
};

export default function Rail({ tabs, tab, disabled, counts, onTab, me, settingsDisabled, onSettings }: Props) {
  return (
    <nav className="rail" aria-label={t('화면')}>
      {/* TOME 로고(docs/logo/tome-icon.svg): 펼친 책인 L — 기둥이 표지, 아래가 책장 끝, 오른쪽 장이 들린다. */}
      <svg className="rail-mark" viewBox="0 0 1024 1024" role="img" aria-label="TOME for Lore">
        <rect width="1024" height="1024" rx="224" fill="#1F4F43" />
        <path transform="translate(183.09 250.09) scale(6.0909)" d="M10 0 L10 86 L58 86 C66 70 78 58 98 56" fill="none" stroke="#F2EFE6" strokeWidth="10.507" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="rail-tabs" role="tablist" aria-orientation="vertical">
        {tabs.map(([id, label]) => {
          const count = counts[id] ?? 0;
          return (
            <button key={id} role="tab" aria-selected={tab === id} aria-label={count ? `${label} ${count}` : label} title={label}
              className={tab === id ? 'rail-btn active' : 'rail-btn'} onClick={() => onTab(id)} disabled={disabled}>
              {ICONS[id]}
              {count > 0 && <span className="rail-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
            </button>
          );
        })}
      </div>
      <div className="rail-foot">
        <button className="rail-btn" onClick={onSettings} disabled={settingsDisabled} aria-label={t('설정')} title={t('설정')}>{gear}</button>
        <button className="rail-me" onClick={onSettings} disabled={settingsDisabled} title={me ? t('나: {name}', { name: me }) : t('신원')} aria-label={me ? t('나: {name}', { name: me }) : t('신원')}>
          {(me || '?').slice(0, 2).toUpperCase()}
        </button>
      </div>
    </nav>
  );
}
