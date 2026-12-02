'use client'
// Photos attached to a return: taken when the return is approved (customer's photos of the
// damage) and at warehouse inspection. Files live in the private `rto-inspection` bucket;
// one row per photo in `return_photos`.
import { useState } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Camera, X } from 'lucide-react'

export type PhotoStage = 'approval' | 'inspection'
export interface ReturnPhoto { return_id: string; stage: PhotoStage; path: string; slot: number | null }

const BUCKET = 'rto-inspection'

// Upload files and record them. Throws on the first failed upload so the caller can stop.
export async function uploadReturnPhotos(sb: SupabaseClient, files: (File | null)[],
  ctx: { returnId: string; orderId: string | null; stage: PhotoStage; actor: string | null }): Promise<number> {
  let n = 0
  for (let i = 0; i < files.length; i++) {
    const f = files[i]; if (!f) continue
    const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
    const path = `${ctx.stage === 'approval' ? 'approval/' : ''}${ctx.orderId || 'no-order'}/${ctx.returnId}/${i + 1}-${Date.now()}.${ext}`
    const { error } = await sb.storage.from(BUCKET).upload(path, f, { upsert: true })
    if (error) throw error
    const { error: e2 } = await sb.from('return_photos').insert({ return_id: ctx.returnId, stage: ctx.stage, path, slot: i + 1, uploaded_by: ctx.actor })
    if (e2) throw e2
    n++
  }
  return n
}

export async function loadReturnPhotos(sb: SupabaseClient, returnIds: string[]): Promise<Record<string, ReturnPhoto[]>> {
  const out: Record<string, ReturnPhoto[]> = {}
  for (let i = 0; i < returnIds.length; i += 200) {
    const { data } = await sb.from('return_photos').select('return_id, stage, path, slot').in('return_id', returnIds.slice(i, i + 200)).order('uploaded_at')
    for (const p of (data || []) as ReturnPhoto[]) (out[p.return_id] ||= []).push(p)
  }
  return out
}

const STAGE_LABEL: Record<PhotoStage, string> = { approval: 'At approval', inspection: 'At inspection' }

// Small "📷 n" button that opens a gallery of the return's photos.
export function ReturnPhotosButton({ sb, photos, title }: { sb: SupabaseClient; photos: ReturnPhoto[] | undefined; title?: string }) {
  const [open, setOpen] = useState(false)
  const [urls, setUrls] = useState<{ url: string; stage: PhotoStage }[]>([])
  const [loading, setLoading] = useState(false)
  if (!photos || !photos.length) return null
  const show = async () => {
    setOpen(true); setLoading(true)
    const { data } = await sb.storage.from(BUCKET).createSignedUrls(photos.map(p => p.path), 600)
    setUrls((data || []).map((d, i) => ({ url: d.signedUrl || '', stage: photos[i].stage })).filter(u => u.url))
    setLoading(false)
  }
  const stages = (['approval', 'inspection'] as PhotoStage[]).filter(s => urls.some(u => u.stage === s))
  return (
    <>
      <button onClick={e => { e.stopPropagation(); void show() }} title={title || 'View photos'}
        style={{ fontSize: 11, color: 'var(--accent)', border: '1px solid var(--border)', borderRadius: 5, padding: '2px 7px', background: 'var(--surface)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap' as const }}>
        <Camera size={11} /> {photos.length}
      </button>
      {open && (
        <div onClick={() => setOpen(false)} style={{ position: 'fixed' as const, inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', borderRadius: 12, border: '1px solid var(--border)', padding: 16, width: 'min(760px, 100%)', maxHeight: '88vh', overflowY: 'auto' as const }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{title || 'Return photos'}</div>
              <button onClick={() => setOpen(false)} aria-label="Close" style={{ marginLeft: 'auto', border: 'none', background: 'none', cursor: 'pointer', color: 'var(--text3)', display: 'flex' }}><X size={16} /></button>
            </div>
            {loading ? <div style={{ padding: 30, textAlign: 'center' as const, color: 'var(--text3)', fontSize: 13 }}>Loading…</div>
              : stages.map(s => (
                <div key={s} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11, color: 'var(--text3)', textTransform: 'uppercase' as const, letterSpacing: '.05em', marginBottom: 6 }}>{STAGE_LABEL[s]}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8 }}>
                    {urls.filter(u => u.stage === s).map((u, i) => (
                      <a key={i} href={u.url} target="_blank" rel="noreferrer" style={{ display: 'block', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={u.url} alt={`${STAGE_LABEL[s]} photo ${i + 1}`} style={{ width: '100%', height: 140, objectFit: 'cover' as const, display: 'block' }} />
                      </a>
                    ))}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}
    </>
  )
}
