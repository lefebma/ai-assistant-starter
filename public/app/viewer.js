// The full-page file viewer (card #285): which way a file from the files panel is shown.
// Pure helpers, no DOM. One plan for every source; Drive keeps its own caps.
import { drivePreviewPlan } from './sources.js'

/** The most text the raw route serves inline (src/web/file-kind.ts MAX_TEXT_PREVIEW_BYTES). */
export const MAX_LOCAL_TEXT_BYTES = 1024 * 1024

/**
 * entry: { kind, size?, openUrl?, mimeType? } as the panel builds it.
 * Returns { mode }: text (fetched, shown as text or markdown), embed (img or
 * frame straight from the raw URL), media (Drive image or PDF fetched first),
 * too_large, no_file (a Google type with nothing to hand over) or details.
 */
export function viewerPlan(entry) {
  const kind = entry && entry.kind
  if (entry && entry.openUrl) {
    const plan = drivePreviewPlan(entry)
    if (plan.mode === 'too_large' || plan.mode === 'no_file') return { mode: plan.mode }
    if (plan.mode === 'fetch') return { mode: kind === 'image' || kind === 'pdf' ? 'media' : 'text' }
    return { mode: 'details' }
  }
  if (kind === 'image' || kind === 'pdf') return { mode: 'embed' }
  if (kind === 'text' || kind === 'markdown') {
    return Number(entry.size) > MAX_LOCAL_TEXT_BYTES ? { mode: 'too_large' } : { mode: 'text' }
  }
  return { mode: 'details' }
}

/** "512 B", "2 KB", "5.0 MB"; empty when the size is not known. */
export function formatSize(bytes) {
  if (bytes === undefined || bytes === null || bytes === '') return ''
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB'
  return (n / (1024 * 1024)).toFixed(1) + ' MB'
}

/** The lines shown for a file that has no preview. */
export function detailLines(entry) {
  const name = String((entry && entry.name) || 'file')
  const lines = [name]
  const ext = name.includes('.') ? name.split('.').pop() : ''
  if (ext) lines.push('Type: ' + ext.toUpperCase() + ' file')
  const size = formatSize(entry && entry.size)
  if (size) lines.push('Size: ' + size)
  return lines
}
