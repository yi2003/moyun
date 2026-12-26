import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Studio, type StudioState } from '../engine/Studio';
import { STONE_HALF } from '../engine/layout';
import { Gallery } from './Gallery';
import { Fold } from './icons';
import { RecordButton, ReplayBar, Toolbar } from './Toolbar';

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const [studio, setStudio] = useState<Studio | null>(null);

  useEffect(() => {
    const s = new Studio(host.current!);
    setStudio(s);
    return () => {
      s.dispose();
      setStudio(null);
    };
  }, []);

  return (
    <main className="fixed inset-0 overflow-hidden bg-desk text-ivory">
      <div ref={host} className="absolute inset-0" />
      {studio && <Table studio={studio} />}
    </main>
  );
}

function Table({ studio }: { studio: Studio }) {
  const state = useSyncExternalStore(studio.subscribe, studio.getState);
  const [gallery, setGallery] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef(0);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (key === 'z') e.shiftKey ? studio.redo() : studio.undo();
        else if (key === 'y') studio.redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.altKey) return;
      if (key >= '1' && key <= '4') studio.setBrush((Number(key) - 1) as StudioState['brush']);
      else if (key === 'r') studio.refill();
      else if (key === 'escape') studio.getState().replay ? studio.stopReplay() : setGallery(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [studio]);

  if (state.status === 'unsupported') return <Unsupported />;

  const { layout } = state;
  return (
    <>
      {!layout.stone.hidden && state.hint && !state.replay && <DipHint state={state} />}
      {!state.replay && <StoneToggle studio={studio} state={state} />}
      {!state.replay && layout.portrait && (
        // The narrow toolbar is full, so this sits opposite the inkstone toggle.
        <RecordButton
          studio={studio} state={state} say={say}
          className={`chip grid h-11 w-11 place-items-center ${state.writing || state.dragging ? 'pointer-events-none opacity-0' : ''}`}
          style={layout.stone.hidden ? { left: 16, top: layout.area.y + layout.area.h - 52 } : { left: 10, top: layout.stone.cy - 22 }}
        />
      )}
      <BrushCursor studio={studio} state={state} />
      {state.replay ? (
        <ReplayBar studio={studio} state={state} />
      ) : (
        <Toolbar studio={studio} state={state} onGallery={() => setGallery(true)} say={say} />
      )}
      {gallery && <Gallery studio={studio} hasInk={state.hasInk} onClose={() => setGallery(false)} say={say} />}
      <div role="status" className={`toast ${toast ? 'opacity-100' : 'opacity-0'}`} style={{ top: layout.area.y + 14 }}>
        {toast}
      </div>
      {state.status === 'lost' && (
        <div className="absolute inset-0 grid place-items-center bg-black/60 text-center">
          <p>显卡已重置，正在恢复作品…<br /><span className="text-sm opacity-70">The graphics device was reset. Restoring your work…</span></p>
        </div>
      )}
    </>
  );
}

/** Sits on the ink hall, the round well, whose centre is 32 units off the stone's centre. */
function DipHint({ state }: { state: StudioState }) {
  const { stone } = state.layout;
  const off = 32 * stone.scale;
  const size = 104 * stone.scale;
  return (
    <div
      className="pointer-events-none absolute grid place-items-center"
      style={{
        left: stone.cx + (stone.turned ? off : 0) - size / 2,
        top: stone.cy + (stone.turned ? 0 : off) - size / 2,
        width: size,
        height: size,
      }}
    >
      <span className="dip-ring" />
      <span className="dip-ring [animation-delay:-1.1s]" />
      <span className="text-center leading-tight whitespace-nowrap [text-shadow:0_1px_6px_#000]">
        <span className="block text-lg font-semibold tracking-widest">蘸墨</span>
        <span className="block text-xs opacity-80">Dip Ink</span>
      </span>
    </div>
  );
}

function StoneToggle({ studio, state }: { studio: Studio; state: StudioState }) {
  const { stone, vw, portrait, area } = state.layout;
  const hide = state.writing || state.dragging;
  const cls = `chip ${hide ? 'pointer-events-none opacity-0' : ''}`;
  if (stone.hidden) {
    return (
      <button
        className={`${cls} h-11 w-11 text-lg`}
        style={portrait ? { right: 16, top: area.y + area.h - 52 } : { right: 0, top: area.y + area.h / 2 - 22, borderRadius: '10px 0 0 10px' }}
        onClick={() => studio.toggleStone()}
        aria-label="展开砚台 Show inkstone"
        title="展开砚台 Show inkstone"
      >
        砚
      </button>
    );
  }
  const half = (stone.turned ? STONE_HALF.h : STONE_HALF.w) * stone.scale;
  const top = (stone.turned ? STONE_HALF.w : STONE_HALF.h) * stone.scale;
  return (
    <button
      className={`${cls} grid h-8 w-8 place-items-center ${portrait ? 'rotate-90' : ''}`}
      style={
        portrait
          ? { right: 10, top: stone.cy - 16 }
          : { left: Math.min(vw - 40, stone.cx + half - 32), top: Math.max(6, stone.cy - top - 40) }
      }
      onClick={() => studio.toggleStone()}
      aria-label="收起砚台 Hide inkstone"
      title="收起砚台 Hide inkstone"
    >
      <Fold size={16} />
    </button>
  );
}

/** A brush seen at a slant, its tip on the pointer. Studio moves it. */
function BrushCursor({ studio, state }: { studio: Studio; state: StudioState }) {
  const r = Studio.brushPixels(state);
  const k = 0.5 + r / 26;
  const ink = `rgb(14 12 13 / ${1 - state.water * 0.55})`;
  const wet = 0.25 + state.load * 0.75;
  return (
    <div
      ref={(el) => {
        studio.cursor = el;
      }}
      className="pointer-events-none absolute top-0 left-0 opacity-0 will-change-transform"
      aria-hidden="true"
    >
      <svg
        width="60" height="260" viewBox="-30 -258 60 260"
        className="absolute overflow-visible"
        style={{ left: 0, top: 0, transformOrigin: '0 0', transform: `scale(${Math.min(k, 2)}) rotate(24deg) translate(-30px, -258px)` }}
      >
        <defs>
          <linearGradient id="shaft" x1="0" x2="1">
            <stop offset="0" stopColor="#4a2a14" /><stop offset=".35" stopColor="#c08a52" />
            <stop offset=".6" stopColor="#8a5a2e" /><stop offset="1" stopColor="#3a1f0e" />
          </linearGradient>
          <linearGradient id="ferrule" x1="0" x2="1">
            <stop offset="0" stopColor="#15100e" /><stop offset=".35" stopColor="#6b625c" /><stop offset="1" stopColor="#120d0b" />
          </linearGradient>
        </defs>
        <path d="M0 0C-3-8-8-16-7.5-27-7-36-5-42-4.6-46h9.2C5-42 7-36 7.5-27 8-16 3-8 0 0z" fill="#d9c6a2" />
        <path d="M0 0C-3-8-8-16-7.5-27-7-36-5-42-4.6-46h9.2C5-42 7-36 7.5-27 8-16 3-8 0 0z" fill={ink} opacity={wet} />
        <path d="M-2.5-10c-2-6-3-12-2.4-20" stroke="#fff" strokeOpacity={state.load * 0.35} strokeWidth="1.2" fill="none" strokeLinecap="round" />
        <path d="M-4.8-46h9.6l.8-13h-11.2z" fill="url(#ferrule)" />
        <path d="M-4.4-59h8.8L3.6-246h-7.2z" fill="url(#shaft)" />
        <path d="M-3.6-246h7.2l-.6-5a3 3 0 0 0-6 0z" fill="#1c120d" />
      </svg>
    </div>
  );
}

function Unsupported() {
  return (
    <div className="absolute inset-0 grid place-items-center p-8 text-center">
      <div className="max-w-md">
        <h1 className="title text-6xl">墨韵</h1>
        <p className="mt-6">此浏览器无法使用 WebGL2，暂时不能研墨。</p>
        <p className="mt-2 text-sm opacity-75">
          MoYun needs WebGL2 with float render targets. Try a current version of Chrome, Edge, Firefox or Safari, and
          check that hardware acceleration is turned on.
        </p>
      </div>
    </div>
  );
}
