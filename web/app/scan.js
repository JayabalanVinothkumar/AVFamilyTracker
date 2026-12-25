// Reads barcodes with the camera. Where the browser can do it by itself
// (Android), that is used. iPhones can't, so this file reads the bars itself:
// EAN-13, UPC-A and EAN-8, the codes on nearly every product.
import { h, fill } from './base.js'
import { t } from './texts.js'
import { sheet } from './ui.js'

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const widths = (bits) => { const out = []; for (let i = 0; i < 7;) { let n = 1; while (bits[i + n] === bits[i]) n++; out.push(n); i += n } return out }
const odd = L.map(widths), even = odd.map((w) => [...w].reverse()) // G codes are the L codes backwards
const firsts = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

export function checkDigit(code) {
  let sum = 0
  for (let i = code.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += +code[i] * w
  return (10 - (sum % 10)) % 10 === +code[code.length - 1]
}

// The four runs of one digit, compared with a table. Returns the digit and how far off it is.
function digit(runs, at, table) {
  const total = runs[at] + runs[at + 1] + runs[at + 2] + runs[at + 3]
  let best = -1, off = 1.8 // more than that is not a digit
  for (let d = 0; d < 10; d++) {
    let sum = 0
    for (let k = 0; k < 4; k++) sum += Math.abs((runs[at + k] * 7) / total - table[d][k])
    if (sum < off) { off = sum; best = d }
  }
  return [best, off, total]
}
const even3 = (a, b, c, unit) => [a, b, c].every((x) => x > unit * 0.45 && x < unit * 1.9)

/** Reads one line of the picture, given as brightness 0 to 255. */
export function readLine(small) {
  // Three steps between two points make thin bars measurable.
  const line = new Float32Array(small.length * 3 - 2)
  for (let i = 0; i < line.length; i++) { const k = i / 3 | 0, f = i % 3 / 3; line[i] = small[k] * (1 - f) + (f ? small[k + 1] * f : 0) }
  // The line between light and dark follows the light, so shadows don't matter.
  const n = line.length, runs = []
  const wide = Math.max(18, n >> 5)
  let dark = false, len = 0, sum = 0
  for (let i = 0; i < Math.min(wide, n); i++) sum += line[i]
  for (let i = 0; i < n; i++) {
    if (i + wide < n) sum += line[i + wide]
    if (i - wide - 1 >= 0) sum -= line[i - wide - 1]
    const from = Math.max(0, i - wide), to = Math.min(n - 1, i + wide), mean = sum / (to - from + 1)
    const is = line[i] < mean - 3
    if (is !== dark) { runs.push(len); len = 0; dark = is }
    len++
  }
  runs.push(len) // runs[0] is light, runs[1] dark and so on
  const tryAt = (s) => {
    const unit = (runs[s] + runs[s + 1] + runs[s + 2]) / 3
    if (!even3(runs[s], runs[s + 1], runs[s + 2], unit)) return ''
    for (const each of [6, 4]) {
      const mid = s + 3 + each * 4, end = mid + 5 + each * 4
      if (end + 2 >= runs.length || !even3(runs[end], runs[end + 1], runs[end + 2], unit)) continue
      let code = '', kinds = '', bad = false
      for (let k = 0; k < each && !bad; k++) {
        const at = s + 3 + k * 4, [a, offA, total] = digit(runs, at, odd), [b, offB] = each === 6 ? digit(runs, at, even) : [-1, 9]
        if (a < 0 && b < 0 || Math.abs(total / 7 - unit) > unit * 0.6) bad = true
        else if (b < 0 || a >= 0 && offA <= offB) { code += a; kinds += 'L' } else { code += b; kinds += 'G' }
      }
      for (let k = 0; k < each && !bad; k++) { const [a] = digit(runs, mid + 5 + k * 4, odd); if (a < 0) bad = true; else code += a }
      if (bad) continue
      if (each === 6) { const f = firsts.indexOf(kinds); if (f < 0) continue; code = f + code }
      if (checkDigit(code)) return code
    }
    return ''
  }
  for (const turn of [0, 1]) {
    if (turn) { runs.reverse() } // upside down
    const start = turn ? (runs.length % 2 ? 1 : 0) : 1
    for (let s = start; s + 40 < runs.length; s += 2) { const c = tryAt(s); if (c) return c }
  }
  return ''
}

/** Opens the camera and gives the code, or '' when it was closed. */
export function scan() {
  return new Promise((done) => {
    let stream, result = '', open = true
    const video = h('video', { class: 'camera', playsinline: true, muted: true }), note = h('p', { class: 'hint', role: 'status' }, t('Hold the barcode inside the frame.'))
    sheet(t('Scan a barcode'), async (body, close) => {
      body.append(h('div', { class: 'camera-box' }, video, h('span', { class: 'camera-line' })), note)
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('none')
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } } })
        if (!open) return stream.getTracks().forEach((x) => x.stop())
        video.srcObject = stream
        await video.play()
      } catch { return fill(note, t('The camera can’t be used. Allow it for this app in the settings of the phone, or type the number.')) }
      const own = 'BarcodeDetector' in window ? new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a'] }) : null
      const canvas = document.createElement('canvas'), pen = canvas.getContext('2d', { willReadFrequently: true })
      let last = ''
      const look = async () => {
        if (!open) return
        let code = ''
        if (video.videoWidth) {
          if (own) try { code = (await own.detect(video))[0]?.rawValue || '' } catch {}
          if (!code) code = readFrame(video, canvas, pen)
        }
        if (code && code === last) { result = code; navigator.vibrate?.(60); return close() } // twice the same is certain
        if (code) last = code
        setTimeout(look, 90)
      }
      look()
    }, { onclose: () => { open = false; stream?.getTracks().forEach((x) => x.stop()); done(result) } })
  })
}

export function readFrame(source, canvas, pen) {
  const W = source.videoWidth || source.width, H = source.videoHeight || source.height
  const w = canvas.width = Math.min(1000, W), lines = 15, hgt = canvas.height = Math.round((H * w) / W)
  pen.drawImage(source, 0, 0, w, hgt)
  for (let k = 0; k < lines; k++) {
    const y = Math.round(hgt * (0.5 + ((k % 2 ? 1 : -1) * Math.ceil(k / 2)) / lines * 0.5))
    const px = pen.getImageData(0, y, w, 1).data, line = new Float32Array(w)
    for (let x = 0; x < w; x++) line[x] = px[x * 4] * 0.3 + px[x * 4 + 1] * 0.6 + px[x * 4 + 2] * 0.1
    const code = readLine(line)
    if (code) return code
  }
  return ''
}
