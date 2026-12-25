import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteArtwork, listArtworks, type ArtworkSummary } from '../engine/gallery';
import type { Studio } from '../engine/Studio';
import { Close, Play, Trash } from './icons';

type Item = ArtworkSummary & { url: string };

interface Props {
  studio: Studio;
  hasInk: boolean;
  onClose: () => void;
  say: (t: string) => void;
}

export function Gallery({ studio, hasInk, onClose, say }: Props) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [doomed, setDoomed] = useState<string | null>(null);
  const urls = useRef<string[]>([]);
  const panel = useRef<HTMLElement>(null);

  const release = () => {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current = [];
  };

  const load = useCallback(async () => {
    try {
      const list = await listArtworks();
      release();
      setItems(list.map((a) => {
        const url = URL.createObjectURL(a.thumb);
        urls.current.push(url);
        return { ...a, url };
      }));
    } catch {
      setItems([]);
      say('无法读取作品集 This browser blocks local storage');
    }
  }, [say]);

  useEffect(() => {
    void load();
    panel.current?.focus();
    return release;
  }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      await studio.save();
      await load();
      say('已收藏 Saved on this device');
    } catch (e) {
      console.warn(e);
      say('保存失败 Could not save');
    }
    setSaving(false);
  };

  const open = async (id: string, replay: boolean) => {
    try {
      await studio.open(id);
      onClose();
      if (replay) void studio.startReplay();
    } catch (e) {
      console.warn(e);
      say('无法打开 Could not open');
    }
  };

  const remove = async (id: string) => {
    if (doomed !== id) {
      setDoomed(id);
      return;
    }
    setDoomed(null);
    await deleteArtwork(id).catch(() => say('删除失败 Could not delete'));
    studio.detach(id);
    await load();
  };

  return (
    <div className="absolute inset-0 z-20 bg-black/45" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <section ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="作品集 Gallery" className="drawer">
        <header className="flex items-center gap-3 px-5 pt-5 pb-4">
          <h2 className="title text-3xl">作品集</h2>
          <button className="seal ml-auto" disabled={!hasInk || saving} onClick={() => void save()}>
            收藏当前作品 <small>Save</small>
          </button>
          <button className="tool tool-icon" onClick={onClose} aria-label="关闭 Close" title="关闭 Close"><Close /></button>
        </header>
        {items?.length === 0 && (
          <p className="px-5 pt-10 text-center leading-relaxed">
            尚无藏品。写好一幅，收藏于此。
            <span className="mt-1 block text-sm opacity-65">Nothing saved yet. Works are kept only in this browser.</span>
          </p>
        )}
        <ul className="grid grid-cols-2 gap-x-4 gap-y-5 overflow-y-auto overscroll-contain px-5 pb-8">
          {items?.map((a) => (
            <li key={a.id}>
              <button className="block w-full cursor-pointer" onClick={() => void open(a.id, false)} title="打开 Open">
                <img src={a.url} alt={`作品 ${new Date(a.savedAt).toLocaleString()}`} className="aspect-4/3 w-full bg-black/30 object-contain" />
              </button>
              <div className="mt-1 flex items-center text-xs">
                <time className="mr-auto opacity-70">
                  {new Date(a.savedAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </time>
                <button className="tool tool-icon" onClick={() => void open(a.id, true)} aria-label="回放 Replay" title="回放 Replay"><Play size={16} /></button>
                <button
                  className={`tool tool-icon ${doomed === a.id ? 'w-auto! bg-seal/80 px-2' : ''}`}
                  onClick={() => void remove(a.id)} onBlur={() => setDoomed(null)}
                  aria-label={doomed === a.id ? '确认删除 Confirm delete' : '删除 Delete'} title="删除 Delete"
                >
                  {doomed === a.id ? '确认删除' : <Trash size={16} />}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
