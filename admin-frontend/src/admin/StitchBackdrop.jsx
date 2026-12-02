import { useEffect, useRef } from 'react'

/* Sign-in background (the user's call, 2026-11-16): a still piece of fine
   cross-stitch embroidery — violet, pink and white flowers with leaves and
   buds on dark aida cloth. Nothing plays by itself; the ONLY motion is the
   threads under the mouse scattering away from it and springing back home.

   How it is made:
   · the flower design is painted once with ordinary canvas shapes (petals,
     leaves, gold centres) into a tiny picture, ONE pixel per stitch cell
   · each pixel is snapped to the nearest thread colour; see-through pixels
     stay bare cloth
   · each cell is a real cross stitch (two thread legs with a dark rim, body,
     twist and sheen, and a cast shadow), drawn from a small sprite per colour
   · the finished embroidery is kept in a second canvas ("home"); per frame
     only the patch around the pointer is copied back from it, the moved
     cells' squares are blanked to cloth, and their stitches are drawn at
     their scattered spot. Reduced motion → no scatter. */

const CELL = 5                                // css px per stitch — thread sized
const POINTER_R = 110                         // css px the scatter reaches
const SCATTER_PX = 18                         // how far a stitch flies at the pointer (css px)
const FLOWER_GAP = 230                        // css px between flowers

const SHADES = {
  violet: ['#2f1566', '#4a22a0', '#6a3bd0', '#8f68ec', '#b89cf8', '#e2d6ff'],
  pink: ['#5c1744', '#8b2967', '#b9468e', '#de7db5', '#f3b8d7', '#fde6f2'],
  white: ['#6f6a90', '#9a96b8', '#c6c3dc', '#ecebf6'],
  leaf: ['#173222', '#24502f', '#357040', '#548f4f', '#80b46c'],
  gold: ['#6e430f', '#a46f19', '#d9a12f', '#f4d27a'],
}
const FABRIC = '#140f26'
const THREADS = Object.values(SHADES).flat()

// ---- small maths ------------------------------------------------------------
const hash = (x, y, s = 0) => { let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295 }
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255] }
const THREAD_RGB = THREADS.map(rgb)
const nearest = (r, g, b) => {
  let best = 0; let bd = Infinity
  for (let i = 0; i < THREAD_RGB.length; i++) {
    const [R, G, B] = THREAD_RGB[i]; const d = (r - R) ** 2 * 0.3 + (g - G) ** 2 * 0.59 + (b - B) ** 2 * 0.11
    if (d < bd) { bd = d; best = i }
  }
  return best
}
const mix = (hex, to, t) => { const [r, g, b] = rgb(hex); return `rgb(${Math.round(r + (to - r) * t)},${Math.round(g + (to - g) * t)},${Math.round(b + (to - b) * t)})` }

// ---- the flower design (units = stitch cells) --------------------------------
function leaf(g, x, y, ang, len, wid) {
  g.save(); g.translate(x, y); g.rotate(ang)
  const gr = g.createLinearGradient(0, 0, len, 0)
  gr.addColorStop(0, SHADES.leaf[1]); gr.addColorStop(0.55, SHADES.leaf[3]); gr.addColorStop(1, SHADES.leaf[2])
  g.fillStyle = gr
  g.beginPath(); g.moveTo(0, 0)
  g.quadraticCurveTo(len * 0.45, -wid, len, 0); g.quadraticCurveTo(len * 0.45, wid, 0, 0); g.fill()
  g.strokeStyle = SHADES.leaf[0]; g.lineWidth = 0.9
  g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(len * 0.5, wid * 0.12, len * 0.92, 0); g.stroke()   // midrib
  g.restore()
}
function flower(g, x, y, R, hue, petals, rot) {
  const sh = SHADES[hue]
  for (let k = 0; k < petals; k++) {
    const a = rot + (k / petals) * Math.PI * 2
    g.save(); g.translate(x, y); g.rotate(a)
    const gr = g.createRadialGradient(0, 0, R * 0.15, 0, 0, R)
    gr.addColorStop(0, sh[0]); gr.addColorStop(0.35, sh[1]); gr.addColorStop(0.7, sh[sh.length - 3]); gr.addColorStop(1, sh[sh.length - 1])
    g.fillStyle = gr
    g.beginPath()
    g.moveTo(0, 0)
    g.bezierCurveTo(R * 0.35, -R * 0.42, R * 0.95, -R * 0.36, R, 0)
    g.bezierCurveTo(R * 0.95, R * 0.36, R * 0.35, R * 0.42, 0, 0)
    g.fill()
    g.strokeStyle = sh[0]; g.lineWidth = 0.7; g.stroke()                                            // backstitch outline
    g.restore()
  }
  const cg = g.createRadialGradient(x - R * 0.06, y - R * 0.06, 0, x, y, R * 0.26)
  cg.addColorStop(0, SHADES.gold[3]); cg.addColorStop(0.6, SHADES.gold[2]); cg.addColorStop(1, SHADES.gold[0])
  g.fillStyle = cg; g.beginPath(); g.arc(x, y, R * 0.24, 0, Math.PI * 2); g.fill()
}
function bud(g, x, y, ang, len, hue) {
  const sh = SHADES[hue]
  g.save(); g.translate(x, y); g.rotate(ang)
  g.strokeStyle = SHADES.leaf[2]; g.lineWidth = 1
  g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(len * 0.5, -len * 0.15, len, 0); g.stroke()   // stem
  g.fillStyle = sh[2]; g.beginPath(); g.ellipse(len + 1.6, 0, 2.4, 1.6, 0, 0, Math.PI * 2); g.fill()
  g.fillStyle = sh[sh.length - 2]; g.beginPath(); g.ellipse(len + 2.2, -0.4, 1.2, 0.8, 0, 0, Math.PI * 2); g.fill()
  g.fillStyle = SHADES.leaf[3]; g.beginPath(); g.ellipse(len - 0.2, 0, 1.4, 1, 0, 0, Math.PI * 2); g.fill()  // calyx
  g.restore()
}
// Paint the whole design for a cols×rows grid; returns the canvas.
function paintDesign(cols, rows) {
  const c = document.createElement('canvas'); c.width = cols; c.height = rows
  const g = c.getContext('2d')
  const gap = FLOWER_GAP / CELL
  const hues = ['violet', 'violet', 'pink', 'white']
  for (let gy = -1; gy * gap * 0.85 < rows + gap; gy++) {
    for (let gx = -1; gx * gap < cols + gap; gx++) {
      const x = gx * gap + (gy & 1 ? gap / 2 : 0) + (hash(gx, gy, 1) - 0.5) * gap * 0.45
      const y = gy * gap * 0.85 + (hash(gx, gy, 2) - 0.5) * gap * 0.4
      const R = gap * (0.15 + hash(gx, gy, 3) * 0.08)
      const rot = hash(gx, gy, 4) * Math.PI * 2
      const hue = hues[Math.floor(hash(gx, gy, 5) * hues.length)]
      // leaves under the flower, buds around it
      const la = rot + 0.4
      for (let k = 0; k < 3; k++) leaf(g, x, y, la + k * 2.1 + (hash(gx, gy, 10 + k) - 0.5), R * 1.75, R * 0.42)
      for (let k = 0; k < 2; k++) bud(g, x, y, rot + 1.2 + k * 2.6, R * (1.5 + hash(gx, gy, 20 + k) * 0.4), hue === 'white' ? 'violet' : hue)
      flower(g, x, y, R, hue, hash(gx, gy, 6) < 0.5 ? 5 : 6, rot)
      // a small second flower beside the big one
      if (hash(gx, gy, 7) < 0.6) {
        const a2 = rot + 3.6; const d2 = R * 2.2
        flower(g, x + Math.cos(a2) * d2, y + Math.sin(a2) * d2, R * 0.48, hash(gx, gy, 8) < 0.5 ? 'pink' : 'violet', 5, rot * 1.7)
      }
    }
  }
  return c
}

// One cross-stitch leg (straight) with the full thread material.
function strokeThread(ctx, ax, ay, bx, by, w, col) {
  const path = (dx = 0, dy = 0) => { ctx.beginPath(); ctx.moveTo(ax + dx, ay + dy); ctx.lineTo(bx + dx, by + dy) }
  ctx.lineCap = 'round'; ctx.setLineDash([])
  path(w * 0.22, w * 0.32); ctx.strokeStyle = 'rgba(3,1,10,0.55)'; ctx.lineWidth = w * 1.1; ctx.stroke()   // cast shadow
  path(); ctx.strokeStyle = col.edge; ctx.lineWidth = w; ctx.stroke()                                      // rim
  ctx.strokeStyle = col.body; ctx.lineWidth = w * 0.68; ctx.stroke()                                        // body
  ctx.setLineDash([w * 0.45, w * 0.45]); ctx.strokeStyle = 'rgba(0,0,0,0.16)'; ctx.stroke()                 // ply twist
  ctx.setLineDash([])
  const L = Math.hypot(bx - ax, by - ay) || 1; const nx = -(by - ay) / L; const ny = (bx - ax) / L; const s = ny > 0 ? -1 : 1
  path(nx * w * 0.14 * s, ny * w * 0.14 * s); ctx.strokeStyle = col.sheen; ctx.lineWidth = w * 0.2; ctx.stroke()  // sheen
}

export default function StitchBackdrop({ className = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return undefined
    const ctx = canvas.getContext('2d', { alpha: false })
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    let dpr = 1; let S = CELL; let cols = 0; let rows = 0
    let thread = null            // Int16Array: thread colour per cell, -1 = bare cloth
    let stitch = []              // sprite per thread colour (a full cross)
    let clothCell = null
    let home = null              // the finished embroidery, everything in place
    const off = new Map()        // cell → { ox, oy, vx, vy, rot } while scattered
    let lastBlock = null
    let raf = 0; let alive = true
    const ptr = { x: -1e4, y: -1e4 }

    const buildSprites = () => {
      const w = S * 0.4
      clothCell = document.createElement('canvas'); clothCell.width = clothCell.height = S
      const c = clothCell.getContext('2d')
      c.fillStyle = FABRIC; c.fillRect(0, 0, S, S)
      c.fillStyle = 'rgba(255,255,255,0.045)'; c.fillRect(0, 0, S, Math.max(1, S * 0.12)); c.fillRect(0, 0, Math.max(1, S * 0.12), S)  // aida weave
      c.fillStyle = 'rgba(0,0,0,0.55)'; c.fillRect(0, 0, Math.max(1, S * 0.14), Math.max(1, S * 0.14))                                 // the hole
      stitch = THREADS.map((hex) => {
        const s = document.createElement('canvas'); s.width = s.height = S
        const g = s.getContext('2d'); const m = S * 0.12
        const col = { edge: mix(hex, 0, 0.45), body: hex, sheen: mix(hex, 255, 0.4) }
        strokeThread(g, m, S - m, S - m, m, w, col)       // under leg  /
        strokeThread(g, m, m, S - m, S - m, w, col)       // top leg    \
        return s
      })
    }

    const build = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      S = Math.max(4, Math.round(CELL * dpr))
      cols = Math.ceil((window.innerWidth * dpr) / S) + 1; rows = Math.ceil((window.innerHeight * dpr) / S) + 1
      canvas.width = cols * S; canvas.height = rows * S
      // shown at true size (a touch bigger than the window, cut off by it), so the pointer lines up exactly
      canvas.style.width = `${(cols * S) / dpr}px`; canvas.style.height = `${(rows * S) / dpr}px`
      buildSprites()
      const px = paintDesign(cols, rows).getContext('2d').getImageData(0, 0, cols, rows).data
      thread = new Int16Array(cols * rows)
      for (let i = 0; i < cols * rows; i++) thread[i] = px[i * 4 + 3] < 128 ? -1 : nearest(px[i * 4], px[i * 4 + 1], px[i * 4 + 2])
      home = document.createElement('canvas'); home.width = canvas.width; home.height = canvas.height
      const h = home.getContext('2d')
      const pat = h.createPattern(clothCell, 'repeat'); h.fillStyle = pat; h.fillRect(0, 0, home.width, home.height)
      for (let i = 0; i < thread.length; i++) if (thread[i] >= 0) h.drawImage(stitch[thread[i]], (i % cols) * S, Math.floor(i / cols) * S)
      off.clear(); lastBlock = null
      ctx.drawImage(home, 0, 0)
    }

    // Redraw cells c0..c1 × r0..r1: copy them home, blank the moved cells to
    // cloth, then draw the moved stitches where the pointer pushed them.
    const drawBlock = ([c0, r0, c1, r1]) => {
      c0 = Math.max(0, c0); r0 = Math.max(0, r0); c1 = Math.min(cols - 1, c1); r1 = Math.min(rows - 1, r1)
      if (c1 < c0 || r1 < r0) return
      const x = c0 * S; const y = r0 * S; const W = (c1 - c0 + 1) * S; const H = (r1 - r0 + 1) * S
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, W, H); ctx.clip()
      ctx.drawImage(home, x, y, W, H, x, y, W, H)
      for (const i of off.keys()) if (thread[i] >= 0) ctx.drawImage(clothCell, (i % cols) * S, Math.floor(i / cols) * S)
      for (const [i, o] of off) {
        if (thread[i] < 0) continue
        const cx = (i % cols) * S + S / 2 + o.ox; const cy = Math.floor(i / cols) * S + S / 2 + o.oy
        ctx.setTransform(Math.cos(o.rot), Math.sin(o.rot), -Math.sin(o.rot), Math.cos(o.rot), cx, cy)
        ctx.drawImage(stitch[thread[i]], -S / 2, -S / 2)
      }
      ctx.restore()
    }

    const frame = () => {
      raf = 0
      if (!alive) return
      const here = ptr.x > -1e3
      const mx = ptr.x * dpr; const my = ptr.y * dpr; const R = POINTER_R * dpr; const PUSH = SCATTER_PX * dpr
      if (here) {
        for (let r = Math.max(0, Math.floor((my - R) / S)); r <= Math.min(rows - 1, Math.ceil((my + R) / S)); r++) {
          for (let c = Math.max(0, Math.floor((mx - R) / S)); c <= Math.min(cols - 1, Math.ceil((mx + R) / S)); c++) {
            const i = r * cols + c
            if (thread[i] < 0 || off.has(i)) continue
            if (Math.hypot((c + 0.5) * S - mx, (r + 0.5) * S - my) < R) off.set(i, { ox: 0, oy: 0, vx: 0, vy: 0, rot: 0 })
          }
        }
      }
      let c0 = Infinity; let r0 = Infinity; let c1 = -1; let r1 = -1
      for (const [i, o] of off) {
        const c = i % cols; const r = (i - c) / cols
        let tx = 0; let ty = 0
        if (here) {
          const dx = (c + 0.5) * S - mx; const dy = (r + 0.5) * S - my; const d = Math.hypot(dx, dy)
          if (d < R) {
            const push = PUSH * (1 - d / R) ** 1.4
            const ang = Math.atan2(dy, dx) + (hash(c, r, 11) - 0.5) * 0.9      // each stitch flies a little differently
            tx = Math.cos(ang) * push; ty = Math.sin(ang) * push
          }
        }
        o.vx = (o.vx + (tx - o.ox) * 0.15) * 0.76
        o.vy = (o.vy + (ty - o.oy) * 0.15) * 0.76
        o.ox += o.vx; o.oy += o.vy
        o.rot = (Math.hypot(o.ox, o.oy) / (PUSH || 1)) * (hash(c, r, 5) - 0.5) * 1.6
        if (!tx && !ty && Math.abs(o.ox) + Math.abs(o.oy) + Math.abs(o.vx) + Math.abs(o.vy) < 0.12) { off.delete(i); continue }
        if (c < c0) c0 = c; if (c > c1) c1 = c; if (r < r0) r0 = r; if (r > r1) r1 = r
      }
      const pad = Math.ceil(PUSH / S) + 2
      const block = c1 >= 0 ? [c0 - pad, r0 - pad, c1 + pad, r1 + pad] : null
      const u = lastBlock && block
        ? [Math.min(block[0], lastBlock[0]), Math.min(block[1], lastBlock[1]), Math.max(block[2], lastBlock[2]), Math.max(block[3], lastBlock[3])]
        : (block || lastBlock)
      if (u) drawBlock(u)
      lastBlock = block
      if (off.size || lastBlock) raf = requestAnimationFrame(frame)
    }
    const wake = () => { if (!raf && alive && !reduced) raf = requestAnimationFrame(frame) }

    build()
    const onMove = (e) => { const b = canvas.getBoundingClientRect(); ptr.x = e.clientX - b.left; ptr.y = e.clientY - b.top; wake() }
    const onLeave = () => { ptr.x = ptr.y = -1e4; wake() }
    let rt = 0
    const onResize = () => { clearTimeout(rt); rt = setTimeout(build, 150) }
    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerleave', onLeave)
    window.addEventListener('blur', onLeave)
    window.addEventListener('resize', onResize)
    return () => {
      alive = false; cancelAnimationFrame(raf); clearTimeout(rt)
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('blur', onLeave)
      window.removeEventListener('resize', onResize)
    }
  }, [])
  return <canvas ref={ref} className={`stitch-bg ${className}`} aria-hidden="true" />
}
