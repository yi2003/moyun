import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { fileName, liveFormat, videoMime, type VideoFormat } from '../engine/exporter';
import type { Studio, StudioState } from '../engine/Studio';
import { BRUSHES, PAPERS, type BrushId, type PaperId, type Speed } from '../engine/types';
import * as I from './icons';

interface Props {
  studio: Studio;
  state: StudioState;
}

export function Toolbar({ studio, state, onGallery, say }: Props & { onGallery: () => void; say: (t: string) => void }) {
  const portrait = state.layout.portrait;
  const quiet = state.writing || state.dragging;
  const filming = state.recording !== null;
  const load = Math.round(state.load * 100);

  const brushes = (
    <Group label="毛笔 Brush">
      {BRUSHES.map((b, i) => (
        <button
          key={b.zh}
          className="tool tool-text"
          aria-pressed={state.brush === i}
          title={`${b.zh} ${b.en} (${i + 1})`}
          onClick={() => studio.setBrush(i as BrushId)}
        >
          {b.zh}
        </button>
      ))}
    </Group>
  );
  const papers = (
    <Group label="纸 Paper">
      {PAPERS.map((p, i) => (
        <button
          key={p.zh}
          className="tool w-9"
          aria-pressed={state.paper === i}
          aria-label={`${p.zh} ${p.en}`}
          title={`${p.zh} ${p.en}`}
          onClick={() => studio.setPaper(i as PaperId)}
        >
          <span className="swatch" style={{ background: p.swatch }} />
        </button>
      ))}
    </Group>
  );
  const ink = (
    <Group label="墨 Ink">
      <label className="flex items-center gap-2 px-1.5" title="浓淡 Dilution: from thick black to pale wash">
        <span className="text-sm">浓</span>
        <input
          type="range" min="0" max="1" step="0.01" value={state.water}
          onChange={(e) => studio.setWater(Number(e.target.value))}
          className="dilution" aria-label="浓淡 Dilution"
        />
        <span className="text-sm opacity-60">淡</span>
      </label>
      <button className="tool gap-1.5 px-2" onClick={() => studio.refill()} title={`蘸满 Refill the brush (R), now ${load}%`} aria-label="蘸满 Refill">
        <span className="gauge"><span style={{ transform: `scaleY(${state.load})` }} /></span>
        <span className="text-sm">蘸满</span>
      </button>
    </Group>
  );
  const snow = <Tool label="飘雪 Snow" pressed={state.snow} onClick={() => studio.toggleSnow()}><I.Snow /></Tool>;
  const history = (
    <Group label="编辑 Edit">
      <Tool label="撤销 Undo (Ctrl+Z)" disabled={!state.canUndo} onClick={() => studio.undo()}><I.Undo /></Tool>
      <Tool label="重做 Redo (Ctrl+Shift+Z)" disabled={!state.canRedo} onClick={() => studio.redo()}><I.Redo /></Tool>
      <Tool label="清空 Clear (can be undone)" disabled={!state.hasInk} onClick={() => studio.clear()}><I.Clear /></Tool>
    </Group>
  );
  const output = (
    <Group label="作品 Artwork">
      {!portrait && <RecordButton studio={studio} state={state} say={say} className="tool tool-icon" />}
      <Tool label="书写回放 Replay" disabled={!state.hasInk || filming} onClick={() => void studio.startReplay()}><I.Play /></Tool>
      <ExportMenu studio={studio} disabled={!state.hasInk || filming} say={say} />
      <Tool label="作品集 Gallery" disabled={filming} onClick={onGallery}><I.Gallery /></Tool>
      <Tool label={state.muted ? '开启声音 Unmute' : '静音 Mute'} onClick={() => studio.toggleMuted()}>
        {state.muted ? <I.SoundOff /> : <I.SoundOn />}
      </Tool>
    </Group>
  );

  return (
    <div className={`dock ${quiet ? 'dock-quiet' : ''}`}>
      <div role="toolbar" aria-label="文房 Tools" className={`bar ${portrait ? 'bar-stacked' : ''}`}>
        {portrait ? (
          <>
            <div className="row">{brushes}{ink}</div>
            <div className="row">{papers}{snow}{history}{output}</div>
          </>
        ) : (
          <>
            <span className="title bar-title">墨韵</span>
            {brushes}{papers}{ink}{snow}{history}{output}
          </>
        )}
      </div>
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className="group-tools">{children}</div>;
}

function Tool(p: { label: string; pressed?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button className="tool tool-icon" aria-label={p.label} title={p.label} aria-pressed={p.pressed} disabled={p.disabled} onClick={p.onClick}>
      {p.children}
    </button>
  );
}

/** Starts and stops a video of the writing as it happens. */
export function RecordButton({ studio, state, say, className, style }: Props & {
  say: (t: string) => void;
  className: string;
  style?: CSSProperties;
}) {
  if (!liveFormat()) return null;
  const s = state.recording;
  const label = s === null ? '录制书写 Record my writing' : '停止并保存录制 Stop and save the recording';
  const toggle = () => {
    if (s !== null) return studio.stopRecording();
    studio.record().then(
      (saved) => say(saved ? '视频已保存 Video saved' : '录制失败 Recording failed'),
      (e: unknown) => {
        console.warn(e);
        say('录制失败 Recording failed');
      },
    );
  };
  return (
    <button className={`${className} record`} style={style} aria-label={label} title={label} aria-pressed={s !== null} onClick={toggle}>
      {s === null ? <I.Record /> : <span className="text-xs tabular-nums">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</span>}
    </button>
  );
}

function ExportMenu({ studio, disabled, say }: { studio: Studio; disabled: boolean; say: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', away);
    };
  }, [open]);

  const act = (f: () => Promise<unknown>) => () => {
    setOpen(false);
    f().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === 'AbortError') return; // share sheet dismissed
      console.warn(e);
      say('导出失败 Export failed');
    });
  };
  const video = (format: VideoFormat) =>
    act(async () => {
      if (await studio.downloadVideo(format)) say('视频已保存 Video saved');
    });
  const share = async () => {
    const file = new File([await studio.exportPNG()], fileName('png'), { type: 'image/png' });
    await navigator.share({ files: [file], title: '墨韵 MoYun' });
  };
  const canShare = !!navigator.canShare?.({ files: [new File([], 'a.png', { type: 'image/png' })] });

  return (
    <div ref={root} className="relative">
      <button
        className="tool tool-icon" aria-label="导出 Export" title="导出 Export" aria-haspopup="menu" aria-expanded={open}
        disabled={disabled} onClick={() => setOpen(!open)}
      >
        <I.Share />
      </button>
      {open && (
        <div role="menu" className="menu">
          <button role="menuitem" onClick={act(() => studio.downloadPNG())}>
            图片 <small>PNG image</small>
          </button>
          {videoMime('webm') && (
            <button role="menuitem" onClick={video('webm')}>回放视频 <small>Replay, WebM</small></button>
          )}
          {videoMime('mp4') && (
            <button role="menuitem" onClick={video('mp4')}>回放视频 <small>Replay, MP4 for X</small></button>
          )}
          {canShare && <button role="menuitem" onClick={act(share)}>分享 <small>Share</small></button>}
        </div>
      )}
    </div>
  );
}

export function ReplayBar({ studio, state }: Props) {
  const { progress, speed, recording } = state.replay!;
  return (
    <div className="dock">
      <div className="bar gap-3 px-4" role="toolbar" aria-label="书写回放 Replay">
        <span className="flex items-center gap-2 text-sm whitespace-nowrap">
          {recording && <span className="h-2 w-2 animate-pulse rounded-full bg-seal" />}
          {recording ? '录制中 Recording' : '书写回放'}
        </span>
        <div className="h-0.5 w-24 bg-ivory/20 sm:w-56" role="progressbar" aria-valuenow={Math.round(progress * 100)}>
          <div className="h-full origin-left bg-ivory/80" style={{ transform: `scaleX(${progress})` }} />
        </div>
        <div className="flex">
          {([1, 2, 4] as Speed[]).map((s) => (
            <button key={s} className="tool w-10 text-sm" aria-pressed={speed === s} onClick={() => studio.setReplaySpeed(s)}>
              {s}×
            </button>
          ))}
        </div>
        <Tool label="结束回放 Stop (Esc)" onClick={() => studio.stopReplay()}><I.Stop /></Tool>
      </div>
    </div>
  );
}
