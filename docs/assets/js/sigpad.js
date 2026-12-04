// Finger / mouse signature box, used on the foodbank form, the Volunteer Agreement and the induction.
// Strokes are kept as 0–1 fractions of the box, so resizing (or turning the phone) keeps the drawing.
// data() returns {w, h, s:[[x,y,x,y,…],…]} in whole pixels – the shape the database expects.

export function sigPad(canvas, { onInk, maxPoints = 4000, maxStrokes = 300 } = {}) {
  const ctx = canvas.getContext('2d');
  let strokes = [], drawing = false;

  function redraw() {
    const r = canvas.getBoundingClientRect(), d = devicePixelRatio || 1;
    if (!r.width || !r.height) return;
    canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.4; ctx.strokeStyle = '#111';
    for (const s of strokes) {
      ctx.beginPath();
      s.forEach(([x, y], i) => i ? ctx.lineTo(x * r.width, y * r.height) : ctx.moveTo(x * r.width, y * r.height));
      if (s.length === 1) ctx.lineTo(s[0][0] * r.width + 0.5, s[0][1] * r.height);
      ctx.stroke();
    }
  }
  new ResizeObserver(redraw).observe(canvas);

  const used = () => strokes.reduce((n, s) => n + s.length, 0);
  const at = e => {
    const r = canvas.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  canvas.addEventListener('pointerdown', e => {
    if (used() >= maxPoints || strokes.length >= maxStrokes) return;
    e.preventDefault(); canvas.setPointerCapture(e.pointerId);
    drawing = true; strokes.push([at(e)]); redraw(); onInk?.();
  });
  canvas.addEventListener('pointermove', e => {
    if (!drawing || used() >= maxPoints) return;
    const s = strokes[strokes.length - 1], p = at(e), q = s[s.length - 1];
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.004) return;   // skip tiny moves
    s.push(p); redraw();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => canvas.addEventListener(ev, () => { drawing = false; }));

  return {
    signed: () => strokes.some(s => s.length > 1) || strokes.length >= 2,
    clear() { strokes = []; redraw(); },
    data() {
      const r = canvas.getBoundingClientRect(), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
      return { w, h, s: strokes.slice(0, maxStrokes).map(s => s.flatMap(([x, y]) => [Math.round(x * w), Math.round(y * h)])) };
    },
  };
}

/** The HTML for a signature box. ids: `${id}` (canvas) and `${id}Clear` (button). */
export const sigPadHtml = (id, label, hint = 'Sign in the box with your finger or mouse.') => `
  <span class="lab">${label}<span class="hint">${hint}</span></span>
  <div class="sigpad"><canvas id="${id}" aria-label="Signature box"></canvas><span class="sigx" aria-hidden="true">✕</span></div>
  <div class="between" style="margin-top:6px"><span class="muted small">Date: <b>${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</b></span>
    <button type="button" class="btn ghost small" id="${id}Clear">Clear signature</button></div>`;
