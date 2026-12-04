// Supabase Edge Function: sends emails when something happens in the database.
// Triggered by Database Webhooks (see SETUP-AR, Phase 8):
//   • people INSERT                     → admins: "new volunteer waiting for approval"
//   • people UPDATE to approved         → the volunteer: "you're approved" + welcome pack (PDF)
//   • people UPDATE, induction finished → admins: signed induction record (PDF)
//   • foodbank_requests INSERT          → foodbank inbox: signed copy of the form (PDF), laid out like the paper form
//   • volunteer_certificates INSERT     → the volunteer: their certificate (PDF) + the link to check it is genuine
//   • surplus_offers INSERT/UPDATE      → "Give your surplus" (migration 015): admins (new offer to check), the donor (received,
//                                          approved, driver on the way, collected, declined) and the drivers (new collection, no address)
//
// Signed forms and induction records contain personal and health details, so they are only sent
// to addresses on the hub's own domain (HUB_DOMAIN). Anyone else gets a short alert without details.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   RESEND_API_KEY   – from resend.com
//   FROM_EMAIL       – e.g. "Staffordshire Community Hub <info@staffordshirecommunityhub.org>" (domain verified in Resend;
//                      info@ is a real address, so replies reach the team)
//   WEBHOOK_SECRET   – any long random text; the same value goes in the webhook's "x-webhook-secret" header
//   HUB_DOMAIN       – optional, default staffordshirecommunityhub.org
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { PDFDocument, StandardFonts, rgb, LineCapStyle } from 'npm:pdf-lib@1.17.1';

const env = (k: string): string => (globalThis as any).Deno?.env.get(k) ?? '';
let _db: any;
const db = () => (_db ??= createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY')));
const HUB_DOMAIN = () => (env('HUB_DOMAIN') || 'staffordshirecommunityhub.org').toLowerCase();
const onDomain = (e: unknown) => typeof e === 'string' && e.trim().toLowerCase().endsWith('@' + HUB_DOMAIN());
const uniq = (a: string[]) => [...new Set(a.map(x => x.trim()).filter(Boolean))];

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

async function send(to: string[], subject: string, html: string, attachments: { filename: string; content: string }[] = []) {
  if (!to.length) return;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env('FROM_EMAIL'), to, subject, html, ...(attachments.length ? { attachments } : {}) }),
  });
  if (!r.ok) console.error('Email failed', r.status, await r.text());
  else console.log('Email sent:', subject, '→', to.length, 'recipient(s)', attachments.length ? `with ${attachments.map(a => a.filename).join(', ')}` : '');
}

const box = (title: string, body: string, link: string, label: string) => `
  <div style="font-family:Arial,sans-serif;max-width:560px;color:#14323a">
    <div style="background:#12343b;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">${title}</div>
    <div style="border:1px solid #dfe6e3;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px;font-size:15px;line-height:1.5">${body}
      <p style="margin:20px 0 0"><a href="${link}" style="background:#e4572e;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">${label}</a></p>
    </div><p style="font-size:11px;color:#6b7b79;margin:12px 4px 0">Staffordshire Community Hub CIC · Registered in England and Wales, company no. 09644409 · Registered office: 18 Gaolgate Street, Stafford ST16 2BQ</p></div>`;

// =====================================================================
// PDF building blocks
// =====================================================================
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = { ink: hex('#14323a'), muted: hex('#55686c'), teal: hex('#1f7a6c'), tealD: hex('#12343b'), line: hex('#c9d3d0'),
  soft: hex('#f3f6f5'), mint: hex('#e7f3f0'), red: hex('#c0392b'), redBg: hex('#fdecea'), amber: hex('#9a6700'), amberBg: hex('#fff4d6'),
  gold: hex('#b8862b'), white: rgb(1, 1, 1), black: hex('#111111') };

const TZ = 'Europe/London';
const longDate = (d: unknown) => {
  if (!d) return '';
  const s = String(d); const t = new Date(s.length === 10 ? s + 'T12:00:00Z' : s);
  return isNaN(+t) ? s : t.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ });
};
const dateTime = (d: unknown) => {
  const t = new Date(String(d ?? '')); if (isNaN(+t)) return '';
  return longDate(t.toISOString()) + ', ' + t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
};

// Standard PDF fonts only know Western European letters; anything else is simplified or shown as "?".
const SUBST: Record<string, string> = { '✓': 'v', '✔': 'v', '✕': 'x', '✗': 'x', '→': '->', '←': '<-', '≥': '>=', '≤': '<=', '…': '...', '\t': ' ', ' ': ' ' };
const charsets = new WeakMap<any, Set<number>>();
function clean(font: any, s: unknown): string {
  let set = charsets.get(font);
  if (!set) { set = new Set(font.getCharacterSet()); charsets.set(font, set); }
  return Array.from(String(s ?? '').replace(/\r\n?/g, '\n')).map(ch => {
    if (ch === '\n' || set!.has(ch.codePointAt(0)!)) return ch;
    if (SUBST[ch]) return SUBST[ch];
    const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    return base && Array.from(base).every(c => set!.has(c.codePointAt(0)!)) ? base : '?';
  }).join('');
}

function wrap(font: any, size: number, text: unknown, width: number): string[] {
  const out: string[] = [];
  for (const para of clean(font, text).split('\n')) {
    const words = para.split(/ +/); let line = '';
    if (!para.trim()) { out.push(''); continue; }
    for (let w of words) {
      while (font.widthOfTextAtSize(w, size) > width) {          // a single very long word: break it
        let i = w.length; while (i > 1 && font.widthOfTextAtSize(w.slice(0, i), size) > width) i--;
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, i)); w = w.slice(i);
      }
      const t = line ? line + ' ' + w : w;
      if (font.widthOfTextAtSize(t, size) <= width) line = t; else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

type Fonts = { reg: any; bold: any; ital: any; serif: any; serifB: any; serifI: any; serifBI: any };

class Layout {
  pdf: any; f!: Fonts; page: any; y = 0; W: number; H: number; M = 40; footer = ''; pages: any[] = [];
  constructor(pdf: any, size: [number, number]) { this.pdf = pdf; [this.W, this.H] = size; }
  static async create(size: [number, number] = [595.28, 841.89]) {
    const pdf = await PDFDocument.create(); const L = new Layout(pdf, size);
    const e = (n: any) => pdf.embedFont(n);
    L.f = { reg: await e(StandardFonts.Helvetica), bold: await e(StandardFonts.HelveticaBold), ital: await e(StandardFonts.HelveticaOblique),
      serif: await e(StandardFonts.TimesRoman), serifB: await e(StandardFonts.TimesRomanBold), serifI: await e(StandardFonts.TimesRomanItalic),
      serifBI: await e(StandardFonts.TimesRomanBoldItalic) };
    return L;
  }
  get cw() { return this.W - 2 * this.M; }
  newPage() { this.page = this.pdf.addPage([this.W, this.H]); this.pages.push(this.page); this.y = this.H - this.M; return this.page; }
  ensure(h: number) { if (this.y - h < this.M + 22) this.newPage(); }
  text(s: unknown, x: number, y: number, o: { font?: any; size?: number; color?: any } = {}) {
    const font = o.font || this.f.reg;
    this.page.drawText(clean(font, s), { x, y, size: o.size || 10, font, color: o.color || C.ink });
  }
  // text centred on x
  centre(s: unknown, cx: number, y: number, o: { font?: any; size?: number; color?: any } = {}) {
    const font = o.font || this.f.reg, size = o.size || 10, t = clean(font, s);
    this.page.drawText(t, { x: cx - font.widthOfTextAtSize(t, size) / 2, y, size, font, color: o.color || C.ink });
  }
  rect(x: number, y: number, w: number, h: number, o: { fill?: any; border?: any; bw?: number; dash?: number[] } = {}) {
    this.page.drawRectangle({ x, y, width: w, height: h, color: o.fill, borderColor: o.border, borderWidth: o.border ? (o.bw ?? 0.8) : 0,
      ...(o.dash ? { borderDashArray: o.dash } : {}) });
  }
  hline(x1: number, x2: number, y: number, color = C.line, t = 0.8) { this.page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: t, color }); }
  // flowing paragraph text with page breaks
  para(s: unknown, o: { x?: number; width?: number; font?: any; size?: number; color?: any; lead?: number; gapAfter?: number } = {}) {
    const font = o.font || this.f.reg, size = o.size || 9.5, lead = o.lead || size * 1.38, x = o.x ?? this.M, width = o.width ?? this.cw;
    for (const line of wrap(font, size, s, width)) {
      this.ensure(lead);
      if (line) this.page.drawText(line, { x, y: this.y - size, size, font, color: o.color || C.ink });
      this.y -= lead;
    }
    this.y -= o.gapAfter ?? 4;
  }
  checkbox(x: number, y: number, on: boolean, label = '', o: { size?: number; color?: any } = {}) {
    const s = 9;
    this.rect(x, y, s, s, { border: C.ink, bw: 0.8, fill: C.white });
    if (on) {
      this.page.drawLine({ start: { x: x + 1.8, y: y + 4.6 }, end: { x: x + 3.8, y: y + 2 }, thickness: 1.5, color: o.color || C.teal });
      this.page.drawLine({ start: { x: x + 3.8, y: y + 2 }, end: { x: x + 7.6, y: y + 7.6 }, thickness: 1.5, color: o.color || C.teal });
    }
    if (label) this.text(label, x + s + 5, y + 1.2, { size: o.size || 9.5, font: on ? this.f.bold : this.f.reg, color: on ? C.ink : C.muted });
    return s + 5 + (label ? this.f.bold.widthOfTextAtSize(clean(this.f.bold, label), o.size || 9.5) : 0);
  }
  // a row of labelled boxes, like the paper form; each item: [label, value, share of width]
  fields(items: [string, unknown, number?, { min?: number; red?: boolean; bold?: boolean }?][], gap = 8) {
    const shares = items.map(i => i[2] ?? 1), total = shares.reduce((a, b) => a + b, 0);
    const avail = this.cw - gap * (items.length - 1), size = 10, lead = 13, pad = 5;
    const cols = items.map((it, i) => {
      const w = avail * shares[i] / total, opt = it[3] || {};
      const v = it[1] === null || it[1] === undefined || String(it[1]).trim() === '' ? '' : String(it[1]);
      const lines = wrap(opt.bold ? this.f.bold : this.f.reg, size, v, w - 2 * pad);
      return { w, lines, opt, label: it[0] };
    });
    const h = Math.max(...cols.map(c => Math.max(c.opt.min || 0, c.lines.length * lead + 2 * pad - 2)), 22);
    this.ensure(h + 12);
    let x = this.M;
    for (const c of cols) {
      this.text(c.label.toUpperCase(), x, this.y - 7, { size: 6.8, font: this.f.bold, color: c.opt.red ? C.red : C.muted });
      this.rect(x, this.y - 10 - h, c.w, h, { border: c.opt.red ? C.red : C.line, fill: c.opt.red ? C.redBg : C.white });
      c.lines.forEach((ln, i) => this.text(ln, x + pad, this.y - 10 - pad - 8.5 - i * lead, { size, font: c.opt.bold ? this.f.bold : this.f.reg, color: c.opt.red ? C.red : C.ink }));
      x += c.w + gap;
    }
    this.y -= h + 18;
  }
  section(n: string, title: string, o: { red?: boolean } = {}) {
    this.ensure(60);
    this.y -= 4;
    const col = o.red ? C.red : C.teal;
    this.page.drawCircle({ x: this.M + 8, y: this.y - 7, size: 8, color: o.red ? C.redBg : C.mint });
    this.centre(n, this.M + 8, this.y - 10.5, { font: this.f.bold, size: 9.5, color: col });
    this.text(title, this.M + 22, this.y - 11, { font: this.f.bold, size: 12.5, color: o.red ? C.red : C.tealD });
    this.hline(this.M + 22 + this.f.bold.widthOfTextAtSize(clean(this.f.bold, title), 12.5) + 8, this.W - this.M, this.y - 7);
    this.y -= 24;
  }
  banner(s: string, o: { red?: boolean } = {}) {
    const lines = wrap(this.f.bold, 10, s, this.cw - 20), h = lines.length * 13 + 12;
    this.ensure(h + 8);
    this.rect(this.M, this.y - h, this.cw, h, { fill: o.red ? C.redBg : C.amberBg, border: o.red ? C.red : C.amber });
    lines.forEach((ln, i) => this.text(ln, this.M + 10, this.y - 16 - i * 13, { font: this.f.bold, size: 10, color: o.red ? C.red : C.amber }));
    this.y -= h + 10;
  }
  // header block shared by the A4 forms
  async header(logo: Uint8Array | null | undefined, title: string, sub: string, refLabel: string, ref: string, refSub: string) {
    this.newPage();
    let x = this.M;
    if (logo) { try { const img = await this.pdf.embedPng(logo); this.page.drawImage(img, { x, y: this.y - 50, width: 50, height: 50 }); x += 60; } catch { /* no logo */ } }
    this.text(title, x, this.y - 18, { font: this.f.bold, size: 18, color: C.tealD });
    this.text(sub, x, this.y - 33, { size: 10.5, color: C.ink });
    this.text('Staffordshire Community Hub CIC · Company no. 09644409 (England and Wales) · 18 Gaolgate Street, Stafford ST16 2BQ', x, this.y - 46, { size: 8, color: C.muted });
    const bw = 150, bx = this.W - this.M - bw;
    this.rect(bx, this.y - 50, bw, 50, { fill: C.mint, border: C.teal });
    this.text(refLabel, bx + 9, this.y - 13, { font: this.f.bold, size: 6.8, color: C.teal });
    this.text(ref, bx + 9, this.y - 29, { font: this.f.bold, size: 13, color: C.tealD });
    this.text(refSub, bx + 9, this.y - 42, { size: 7.5, color: C.muted });
    this.y -= 60;
    this.hline(this.M, this.W - this.M, this.y, C.teal, 1.6);
    this.y -= 14;
  }
  // signature drawn from the pad strokes, fitted into a box
  signature(sig: any, x: number, y: number, w: number, h: number) {
    const sw = Math.max(1, Number(sig?.w) || 1), sh = Math.max(1, Number(sig?.h) || 1);
    const scale = Math.min((w - 10) / sw, (h - 10) / sh), ox = x + (w - sw * scale) / 2, oy = y + h - (h - sh * scale) / 2;
    const strokes: number[][] = (Array.isArray(sig?.s) ? sig.s : []).slice(0, 300).map((st: unknown) =>
      (Array.isArray(st) ? st : []).map(Number).map((v: number, i: number) => Math.min(Math.max(Number.isFinite(v) ? v : 0, 0), i % 2 ? sh : sw)));
    for (const n of strokes) {
      if (n.length < 2) continue;
      let d = `M ${n[0]} ${n[1]}`;
      for (let i = 2; i + 1 < n.length; i += 2) d += ` L ${n[i]} ${n[i + 1]}`;
      if (n.length === 2) d += ` L ${n[0] + 0.6} ${n[1]}`;
      this.page.drawSvgPath(d, { x: ox, y: oy, scale, borderColor: C.black, borderWidth: Math.max(2.4, 1 / scale), borderLineCap: LineCapStyle.Round });
    }
  }
  // simple table: widths are shares of the content width; first row is the header
  table(rows: string[][], shares: number[]) {
    const total = shares.reduce((a, b) => a + b, 0), ws = shares.map(x => this.cw * x / total), size = 9.5, lead = 12.5, pad = 6;
    rows.forEach((row, ri) => {
      const font = ri === 0 ? this.f.bold : this.f.reg;
      const cells = row.map((c, i) => wrap(i === 0 && ri > 0 ? this.f.bold : font, ri === 0 ? 8 : size, c, ws[i] - 2 * pad));
      const h = Math.max(...cells.map(c => c.length)) * lead + 2 * pad - 2;
      this.ensure(h);
      if (ri === 0) this.rect(this.M, this.y - h, this.cw, h, { fill: C.mint });
      let x = this.M;
      cells.forEach((lines, i) => {
        lines.forEach((ln, k) => this.text(ln, x + pad, this.y - pad - (ri === 0 ? 7.5 : 9) - k * lead,
          { size: ri === 0 ? 8 : size, font: ri === 0 || i === 0 ? this.f.bold : this.f.reg, color: ri === 0 ? C.tealD : C.ink }));
        x += ws[i];
      });
      this.y -= h;
      this.hline(this.M, this.W - this.M, this.y);
    });
    this.y -= 10;
  }
  bullets(items: string[], o: { size?: number; numbered?: boolean } = {}) {
    const size = o.size || 9.5;
    items.forEach((t, i) => {
      this.ensure(size * 1.4);
      const mark = o.numbered ? `${i + 1}.` : '•';
      this.text(mark, this.M + 4, this.y - size, { size, font: o.numbered ? this.f.bold : this.f.reg, color: C.teal });
      this.para(t, { x: this.M + 18, width: this.cw - 18, size, gapAfter: 3 });
    });
    this.y -= 4;
  }
  finish(note: string) {
    const n = this.pages.length;
    this.pages.forEach((p, i) => {
      const t = clean(this.f.reg, `${note} · Page ${i + 1} of ${n}`);
      p.drawLine({ start: { x: this.M, y: 30 }, end: { x: this.W - this.M, y: 30 }, thickness: 0.5, color: C.line });
      p.drawText(t, { x: this.M, y: 19, size: 7, font: this.f.reg, color: C.muted });
    });
  }
}

const yesNo = (L: Layout, label: string, v: boolean | null | undefined, extra = '') => {
  L.ensure(20);
  L.text(label, L.M, L.y - 9, { size: 9.5, font: L.f.bold });
  let x = L.M + Math.max(210, L.f.bold.widthOfTextAtSize(clean(L.f.bold, label), 9.5) + 14);
  x += L.checkbox(x, L.y - 10, v === false, 'No') + 16;
  x += L.checkbox(x, L.y - 10, v === true, 'Yes') + 16;
  if (extra) L.text(extra, x, L.y - 9, { size: 9.5 });
  L.y -= 22;
};

// =====================================================================
// 1. Stafford Foodbank – signed copy of the emergency form
// =====================================================================
export const FOODBANK_STATUS = ['Employed – UC/CT', 'Retired – State Pension', 'Student', 'Unemployed – NESA/PIP/UC-LCWR'];

export async function foodbankPdf(r: any, logo?: Uint8Array | null): Promise<Uint8Array> {
  const L = await Layout.create();
  const household = (Number(r.under5) || 0) + (Number(r.under10) || 0) + (Number(r.under18) || 0) + (Number(r.adults) || 0);
  L.pdf.setTitle(`Stafford Foodbank form ${r.ref || ''}`); L.pdf.setAuthor('Staffordshire Community Hub'); L.pdf.setCreator('staffordshirecommunityhub.org');
  await L.header(logo, 'Stafford Foodbank', 'Emergency food sign-up form – signed copy', 'REFERENCE', r.ref || '—', 'Received ' + dateTime(r.created_at));

  if (r.allergies) L.banner('ALLERGIES IN THE HOUSEHOLD: ' + (r.allergy_details || 'see below'), { red: true });
  if (r.limit_alert) L.banner(String(r.stage || 'Visit limit'), {});

  L.section('1', 'Who filled in this form?');
  L.ensure(20);
  let x = L.M; x += L.checkbox(x, L.y - 10, r.submitted_by !== 'referrer', 'The person themself') + 24;
  L.checkbox(x, L.y - 10, r.submitted_by === 'referrer', 'A referrer on their behalf');
  L.y -= 24;
  if (r.submitted_by === 'referrer') {
    L.fields([['Organisation', r.referrer_org, 1.2], ['Referrer name', r.referrer_name]]);
    L.fields([['Work email', r.referrer_email, 1.2], ['Phone', r.referrer_phone]]);
    L.ensure(18); L.checkbox(L.M, L.y - 10, !!r.client_consent, 'The person has agreed to this referral'); L.y -= 22;
  }

  L.section('2', 'Personal details');
  L.fields([['Full name', r.full_name, 2, { bold: true }], ['Date of birth', longDate(r.dob), 1]]);
  L.fields([['Address', r.address, 2, { min: 34 }], ['Postcode', r.postcode, 1]]);
  L.fields([['Phone', r.phone, 1], ['Email', r.email, 1.4]]);

  L.section('3', 'Situation');
  L.fields([['Please tell us about the crisis you are in at this time', r.crisis, 1, { min: 46 }]]);
  L.ensure(50);
  L.text('Which applies?', L.M, L.y - 9, { size: 9.5, font: L.f.bold }); L.y -= 18;
  const emp = String(r.employment || '');
  const other = !FOODBANK_STATUS.includes(emp);
  const opts: [string, boolean][] = [...FOODBANK_STATUS.map(s => [s, emp === s] as [string, boolean]), [other ? 'Other: ' + emp.replace(/^Other\s*[–-]\s*/, '') : 'Other', other]];
  const colW = L.cw / 2;
  for (let i = 0; i < opts.length; i += 2) {
    const row = opts.slice(i, i + 2).map(([label, on]) => ({ on, lines: wrap(L.f.bold, 9.5, label, colW - 24).slice(0, 3) }));
    const h = Math.max(...row.map(r => r.lines.length)) * 12 + 5;
    L.ensure(h);
    row.forEach((r, j) => {
      const x = L.M + j * colW;
      L.checkbox(x, L.y - 10, r.on, r.lines[0]);
      r.lines.slice(1).forEach((ln, k) => L.text(ln, x + 14, L.y - 8.8 - (k + 1) * 12, { size: 9.5, font: r.on ? L.f.bold : L.f.reg, color: r.on ? C.ink : C.muted }));
    });
    L.y -= h;
  }
  L.y -= 10;

  L.section('4', 'Household');
  L.fields([['Under 5', r.under5], ['Age 5–9', r.under10], ['Age 10–17', r.under18], ['Adults 18+', r.adults], ['Total household', household, 1.2, { bold: true }]]);
  yesNo(L, 'Refugee or asylum seeker in the household?', !!r.refugee, r.refugee ? `How many: ${r.refugee_count || 0}` : '');

  L.section('!', 'Allergies', { red: true });
  yesNo(L, 'Are there any allergies in the family?', !!r.allergies);
  if (r.allergies) L.fields([['Allergy details – who is allergic, and to what', r.allergy_details, 1, { red: true, min: 30, bold: true }]]);

  L.section('5', 'Other needs');
  yesNo(L, 'Do you need any hygiene products?', !!r.hygiene, r.hygiene && r.hygiene_details ? String(r.hygiene_details) : '');
  yesNo(L, 'Do you have any pets?', !!r.pets, r.pets && r.pet_details ? String(r.pet_details) : '');
  L.fields([['Further information', r.further_info, 1, { min: 30 }]]);

  L.section('6', 'Agreement and signature');
  L.para('By signing this form, I agree to using the Stafford Emergency Foodbank and will move on to the Community Social Supermarket project when my crisis is over. I agree to engage with the project leaders for help and advice, so they can help me support my family and improve my situation. The rules are:', { size: 9 });
  [
    'In an emergency I will be issued with 1 single person or family food hamper, which will include evening meals, vegetables, fruit and other items needed for a week.',
    'On the second visit, I agree to accept support from the organisers to help me change the circumstances behind my foodbank use, and work out how long I might need it for.',
    'If a third visit is needed, a further plan will be put in place with an experienced local organiser at the Community Social Supermarket, including signposting to services such as Citizens Advice.',
    'We will only issue 6 foodbank parcels in 6 months unless there are extenuating circumstances.',
  ].forEach((t, i) => { L.ensure(14); L.text(`${i + 1}.`, L.M + 6, L.y - 9, { size: 9 }); L.para(t, { x: L.M + 20, width: L.cw - 20, size: 9, gapAfter: 1 }); });
  L.y -= 4;
  L.ensure(20); L.checkbox(L.M, L.y - 10, !!r.agreed_rules, 'Agreed to the rules above'); L.y -= 17;
  L.ensure(20); L.checkbox(L.M, L.y - 10, !!r.data_consent, 'Agreed that Staffordshire Community Hub may keep this information, including allergy details'); L.y -= 24;

  const signer = r.submitted_by === 'referrer'
    ? `${r.referrer_name || 'Referrer'} (${r.referrer_org || 'referring organisation'}), on behalf of ${r.full_name}` : String(r.full_name || '');
  L.ensure(112);
  const sw = 280, sh = 84, sy = L.y - 10 - sh;
  L.text('SIGNATURE', L.M, L.y - 7, { size: 6.8, font: L.f.bold, color: C.muted });
  L.rect(L.M, sy, sw, sh, { border: C.line, fill: C.white });
  if (r.signature) L.signature(r.signature, L.M, sy, sw, sh);
  else L.centre('Agreed online by ticking the boxes (no drawn signature)', L.M + sw / 2, sy + sh / 2 - 3, { size: 8.5, font: L.f.ital, color: C.muted });
  const rx = L.M + sw + 16;
  L.text('SIGNED BY', rx, L.y - 7, { size: 6.8, font: L.f.bold, color: C.muted });
  const sl = wrap(L.f.bold, 10, signer, L.W - L.M - rx);
  sl.slice(0, 3).forEach((ln, i) => L.text(ln, rx, L.y - 22 - i * 13, { size: 10, font: L.f.bold }));
  L.text('DATE', rx, sy + 28, { size: 6.8, font: L.f.bold, color: C.muted });
  L.text(dateTime(r.created_at), rx, sy + 14, { size: 10 });
  L.text('Signed online at staffordshirecommunityhub.org', rx, sy + 2, { size: 7.5, color: C.muted });
  L.y = sy - 18;

  // Office use only
  L.ensure(190);
  const top = L.y;
  L.text('OFFICE USE ONLY', L.M + 10, L.y - 16, { font: L.f.bold, size: 10.5, color: C.tealD });
  L.text(clean(L.f.reg, `${r.stage || ''}${r.matched_on ? ' · matched earlier visits by ' + r.matched_on : ''} · ${r.visit_total || 1} visit(s) in total`), L.M + 125, L.y - 16, { size: 8.5, color: r.limit_alert ? C.red : C.muted });
  L.y -= 26;
  const saveM = L.M; L.M += 10;
  L.fields([['Referral organisation', r.referral_org_office || r.referrer_org], ['Total people fed', r.people_fed ?? household, 0.6, { bold: true }], ['Total weight out (kg)', r.weights_out_kg, 0.6], ['Financial outcome (£)', r.financial_outcome, 0.6]]);
  L.fields([['Date parcel given', ''], ['Staff name / initials', ''], ['Status', r.status && r.status !== 'new' ? String(r.status).replace('_', ' ') : '']]);
  L.fields([['Notes', r.staff_notes, 1, { min: 34 }]]);
  L.M = saveM;
  L.rect(L.M, L.y + 6, L.cw, top - L.y - 6, { border: C.ink, bw: 1, dash: [4, 3] });

  L.finish(`Stafford Foodbank ${r.ref || ''} · CONFIDENTIAL – personal and health information. Keep securely and delete when no longer needed`);
  return await L.pdf.save();
}

// =====================================================================
// 2. Volunteer induction record – signed copy
// =====================================================================
export async function inductionPdf(p: any, sections: any[], roles: string[], logo?: Uint8Array | null): Promise<Uint8Array> {
  const L = await Layout.create();
  L.pdf.setTitle(`Induction record – ${p.full_name}`); L.pdf.setAuthor('Staffordshire Community Hub'); L.pdf.setCreator('staffordshirecommunityhub.org');
  await L.header(logo, 'Volunteer induction record', 'Staffordshire Community Hub – signed copy', 'INDUCTION COMPLETED', longDate(p.induction_completed_at) || '—', `${sections.length} section(s) signed online`);

  L.section('1', 'Volunteer');
  L.fields([['Full name', p.full_name, 2, { bold: true }], ['Date of birth', longDate(p.dob), 1]]);
  L.fields([['Email', p.email, 1.4], ['Phone', p.phone, 1]]);
  L.fields([['Address', p.address, 2], ['Postcode', p.postcode, 1]]);
  L.fields([['Emergency contact', [p.emergency_name, p.emergency_relation ? `(${p.emergency_relation})` : '', p.emergency_phone].filter(Boolean).join(' '), 2], ['Started volunteering', longDate(p.start_date || p.approved_at), 1]]);
  L.fields([['Roles', roles.join(', '), 2], ['DBS', ({ none: 'None', applied: 'Applied', have: 'Has a DBS' } as any)[p.dbs_status] || '', 1]]);

  L.section('2', 'Volunteer Agreement');
  const decl = !!p.declarations_at;
  [['I understand the nature of the voluntary activities I will be involved with'],
   ['I have received information about health and safety in the building'],
   ['I have read and agree to the SCH Code of Conduct']].forEach(([t]) => { L.ensure(18); L.checkbox(L.M, L.y - 10, decl, t); L.y -= 17; });
  L.y -= 4;
  sigLine(L, p.agreement_signature, p.declarations_at, p.agreement_drawing);

  sections.forEach((s, i) => {
    L.section(String(i + 3), s.title || 'Induction section');
    if (s.body) L.para(s.body, { size: 9, gapAfter: 6 });
    if (s.questions > 0) { L.ensure(14); L.text(`Questions answered correctly: ${s.questions} of ${s.questions}`, L.M, L.y - 9, { size: 8.5, color: C.teal, font: L.f.bold }); L.y -= 16; }
    sigLine(L, s.signature, s.passed_at, s.drawing);
  });

  L.ensure(150);
  L.y -= 6;
  const top = L.y;
  L.text('OFFICE USE ONLY – 12-WEEK PROBATION', L.M + 10, L.y - 16, { font: L.f.bold, size: 10.5, color: C.tealD });
  L.y -= 26;
  const saveM = L.M; L.M += 10;
  L.fields([['One-to-one meeting with the manager (date)', longDate(p.one_to_one_at)], ['Induction signed off (date)', longDate(p.signed_off_at)]]);
  L.fields([['Manager name', ''], ['Manager signature', '', 1.4]]);
  L.M = saveM;
  L.rect(L.M, L.y + 6, L.cw, top - L.y - 6, { border: C.ink, bw: 1, dash: [4, 3] });

  L.finish(`Induction record – ${p.full_name} · CONFIDENTIAL – personal information. Keep securely`);
  return await L.pdf.save();
}

function sigLine(L: Layout, name: unknown, when: unknown, drawing?: unknown) {
  if (drawing && typeof drawing === 'object') {
    L.ensure(86);
    const bw = 230, bh = 62, top = L.y;
    L.text('SIGNATURE', L.M, top - 7, { size: 6.8, font: L.f.bold, color: C.muted });
    L.rect(L.M, top - 10 - bh, bw, bh, { border: C.line, fill: C.white });
    L.signature(drawing, L.M, top - 10 - bh, bw, bh);
    const rx = L.M + bw + 20;
    L.text('NAME', rx, top - 7, { size: 6.8, font: L.f.bold, color: C.muted });
    L.text(name ? String(name) : '—', rx, top - 24, { font: L.f.bold, size: 11 });
    L.hline(rx, L.W - L.M, top - 29, C.line, 0.6);
    L.text('DATE', rx, top - 44, { size: 6.8, font: L.f.bold, color: C.muted });
    L.text(dateTime(when) || '—', rx, top - 60, { size: 10 });
    L.hline(rx, L.W - L.M, top - 65, C.line, 0.6);
    L.y = top - 10 - bh - 14;
    return;
  }
  L.ensure(40);
  const w = 260;
  L.text('SIGNED (TYPED FULL NAME)', L.M, L.y - 7, { size: 6.8, font: L.f.bold, color: C.muted });
  L.text(name ? String(name) : '—', L.M + 4, L.y - 27, { font: L.f.serifBI, size: 15, color: C.tealD });
  L.hline(L.M, L.M + w, L.y - 31, C.ink, 0.8);
  L.text('DATE', L.M + w + 20, L.y - 7, { size: 6.8, font: L.f.bold, color: C.muted });
  L.text(dateTime(when) || '—', L.M + w + 20, L.y - 26, { size: 10 });
  L.hline(L.M + w + 20, L.W - L.M, L.y - 31, C.ink, 0.8);
  L.y -= 44;
}

// =====================================================================
// 3. Certificate of Volunteering (A4 landscape, like the certificate page)
// =====================================================================
export async function certificatePdf(c: any, checkUrl: string, logo?: Uint8Array | null): Promise<Uint8Array> {
  const L = await Layout.create([841.89, 595.28]);
  const P = L.newPage(), W = L.W, H = L.H, cx = W / 2, f = L.f;
  L.pdf.setTitle(`Certificate of Volunteering – ${c.person_name}`); L.pdf.setAuthor('Staffordshire Community Hub'); L.pdf.setCreator('staffordshirecommunityhub.org');
  L.rect(18, 18, W - 36, H - 36, { border: C.tealD, bw: 2 });
  L.rect(25, 25, W - 50, H - 50, { border: C.gold, bw: 0.8 });
  let y = H - 50;
  if (logo) { try { const img = await L.pdf.embedPng(logo); P.drawImage(img, { x: cx - 32, y: y - 64, width: 64, height: 64 }); y -= 70; } catch { y -= 10; } }
  L.centre('S T A F F O R D S H I R E   C O M M U N I T Y   H U B   C I C', cx, y - 12, { font: f.bold, size: 8.5, color: C.gold });
  L.centre('Certificate of Volunteering', cx, y - 46, { font: f.serifB, size: 32, color: C.tealD });
  L.centre('This is to certify that', cx, y - 72, { font: f.serifI, size: 13, color: C.muted });
  const nameSize = Math.min(34, 34 * 520 / Math.max(520, f.serifB.widthOfTextAtSize(clean(f.serifB, c.person_name), 34)));
  L.centre(c.person_name, cx, y - 108, { font: f.serifB, size: nameSize, color: C.ink });
  const nw = Math.min(560, f.serifB.widthOfTextAtSize(clean(f.serifB, c.person_name), nameSize) + 40);
  P.drawLine({ start: { x: cx - nw / 2, y: y - 116 }, end: { x: cx + nw / 2, y: y - 116 }, thickness: 1.2, color: C.gold });
  y -= 136;
  const lead = `has volunteered with Staffordshire Community Hub${c.roles ? ' as part of our ' + c.roles : ''}, supporting people in Stafford through Stafford Foodbank, the Community Social Supermarket and the Surplus Food Project.`;
  for (const ln of wrap(f.reg, 11, lead, 600)) { L.centre(ln, cx, y - 11, { size: 11 }); y -= 15; }
  y -= 8;
  const hours = Number(c.hours) || 0;
  const facts: [string, string][] = [[longDate(c.period_from), 'FROM'], [c.period_to ? longDate(c.period_to) : 'Present', 'TO']];
  if (hours > 0) facts.push([hours % 1 ? hours.toFixed(1) : String(hours), 'HOURS GIVEN']);
  const fw = 170, fx0 = cx - (facts.length * fw) / 2;
  facts.forEach(([v, l], i) => { L.centre(v, fx0 + fw * i + fw / 2, y - 16, { font: f.bold, size: 16, color: C.teal }); L.centre(l, fx0 + fw * i + fw / 2, y - 29, { size: 7.5, color: C.muted, font: f.bold }); });
  y -= 42;
  const skills: string[] = (Array.isArray(c.skills) ? c.skills : []).map((s: unknown) => clean(f.bold, s)).filter(Boolean);
  if (skills.length) {
    const pad = 9, size = 8.5, rows: string[][] = [[]]; let rw = 0;
    for (const s of skills) { const w = f.bold.widthOfTextAtSize(s, size) + 2 * pad + 6; if (rw + w > 640 && rows[rows.length - 1].length) { rows.push([]); rw = 0; } rows[rows.length - 1].push(s); rw += w; }
    for (const row of rows.slice(0, 3)) {
      const total = row.reduce((a, s) => a + f.bold.widthOfTextAtSize(s, size) + 2 * pad + 6, -6); let x = cx - total / 2;
      for (const s of row) { const w = f.bold.widthOfTextAtSize(s, size) + 2 * pad; P.drawRectangle({ x, y: y - 16, width: w, height: 15, borderColor: C.teal, borderWidth: 0.8, color: C.white }); P.drawText(s, { x: x + pad, y: y - 12, size, font: f.bold, color: C.teal }); x += w + 6; }
      y -= 20;
    }
    y -= 4;
  }
  // the statement: smaller type if it is long, so it always fits above the signature
  const room = y - 112;
  let size = 11.5, lines = wrap(f.serifI, size, `“${c.statement}”`, 600);
  while (size > 8 && lines.length * size * 1.4 > room) { size -= 0.5; lines = wrap(f.serifI, size, `“${c.statement}”`, 640); }
  const maxLines = Math.max(1, Math.floor(room / (size * 1.4)));
  if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…”'; }
  for (const ln of lines) { L.centre(ln, cx, y - size - 1, { font: f.serifI, size, color: hex('#2a3d42') }); y -= size * 1.4; }
  // signature and details
  const by = 62;
  P.drawText(clean(f.serifBI, c.signatory_name), { x: 70, y: by + 18, size: 22, font: f.serifBI, color: C.tealD });
  P.drawLine({ start: { x: 66, y: by + 12 }, end: { x: 330, y: by + 12 }, thickness: 0.8, color: C.ink });
  L.text(`${c.signatory_name}${c.signatory_title ? ', ' + c.signatory_title : ''} · Staffordshire Community Hub`, 70, by, { size: 8.5, color: C.muted });
  const right = (s: string, yy: number, o: any = {}) => { const font = o.font || f.reg, size = o.size || 8.5, t = clean(font, s); P.drawText(t, { x: W - 66 - font.widthOfTextAtSize(t, size), y: yy, size, font, color: o.color || C.muted }); };
  right(`Issued ${longDate(c.issued_at)}`, by + 24, { size: 10, color: C.ink, font: f.bold });
  right(`Certificate ${c.cert_no || ''} · check it is genuine at`, by + 10);
  right(checkUrl, by - 2, { color: C.teal });
  return await L.pdf.save();
}

// =====================================================================
// 4. Welcome pack for a newly approved volunteer
// =====================================================================
const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ampm = (t: unknown) => { const [h, m] = String(t || '').split(':').map(Number); if (!Number.isFinite(h)) return ''; return (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am'); };
const dayList = (d: unknown) => {
  const days = (Array.isArray(d) ? d : []).map(Number).filter(n => n >= 1 && n <= 7).sort((a, b) => a - b);
  const runs: string[] = []; let i = 0;
  while (i < days.length) { let j = i; while (j + 1 < days.length && days[j + 1] === days[j] + 1) j++; runs.push(j - i >= 2 ? `${DAY[days[i]]}–${DAY[days[j]]}` : days.slice(i, j + 1).map(n => DAY[n]).join(', ')); i = j + 1; }
  return runs.join(', ');
};

export const CODE_OF_CONDUCT = `• Always listen to your trainers and to other volunteers on site.
• Be honest about how much volunteering you can do. There is no set amount – your supervisor will advise you which days and times to attend.
• Be reliable and do not let other volunteers down. We monitor attendance and time keeping on every shift.
• Ask for help and training when you need it – this is very important!
• Always respect other people's backgrounds and beliefs. We operate a zero-tolerance policy on this.
• Keep each other safe and secure on site, and report any concerns to your supervisor.
• Have fun, be creative and learn new skills along the journey.`;

export async function welcomePdf(p: any, roles: any[], sections: string[], conduct: string | null, site: string, logo?: Uint8Array | null): Promise<Uint8Array> {
  const L = await Layout.create();
  const first = String(p.full_name || '').split(' ')[0];
  L.pdf.setTitle(`Volunteer welcome pack – ${p.full_name}`); L.pdf.setAuthor('Staffordshire Community Hub'); L.pdf.setCreator('staffordshirecommunityhub.org');
  await L.header(logo, 'Welcome to the team!', 'Volunteer welcome pack – Staffordshire Community Hub', 'PREPARED FOR', p.full_name || '', 'Approved ' + longDate(p.approved_at || new Date().toISOString()));
  L.para(`Dear ${first},`, { size: 10.5, gapAfter: 2 });
  L.para('Thank you for choosing to give your time to Staffordshire Community Hub – your volunteer request has been approved. This pack tells you who we are, where to find us, how to get started and what we ask of every volunteer. Please keep it, and ask your supervisor if anything is unclear.', { size: 10.5, gapAfter: 8 });

  L.section('1', 'Who we are');
  L.para('Staffordshire Community Hub is a Community Interest Company (CIC), run by local people in Stafford town centre since 2018. We run three projects that work together to help people move from crisis to stability, while making sure good food never goes to waste:', { size: 9.5 });
  L.bullets([
    'Stafford Foodbank – emergency food for individuals and families in crisis, offered in a confidential and respectful way. Stafford Foodbank is part of the Trussell Trust network.',
    'Community Social Supermarket – a choice-based shop selling quality surplus food at affordable prices, through a simple membership scheme. Open to everyone in the community.',
    'Surplus Food Project – we rescue good food that would otherwise be wasted and share it with local people and community groups.',
  ]);
  L.para('More than a food parcel: when someone needs us again, our organisers sit down with them to understand what is behind the crisis, and an experienced organiser helps them find a longer-term route – including our Community Social Supermarket and services such as Citizens Advice.', { size: 9.5, gapAfter: 6 });

  L.section('2', 'Where to find us');
  L.table([
    ['Place', 'Address', 'Opening times'],
    ['Community Social Supermarket (the hub)', '18 Gaolgate Street, Stafford ST16 2BQ', 'Tuesday to Friday, 10am–4pm'],
    ['Stafford Foodbank', 'Bellasis Street, off Marston Road, Stafford ST16 3DD', 'Monday 11am–2pm\nTuesday to Friday 9:30am–4pm\nSaturday 11am–2pm'],
    ['Volunteers', 'Book your days online', 'Tuesday to Friday, 10am–4pm, or as shown for your role below'],
  ], [1.2, 1.5, 1.4]);
  L.para(`Opening times can change – the latest are always on ${site.replace(/^https?:\/\//, '') || 'our website'}.`, { size: 8.5, color: C.muted, gapAfter: 6 });

  L.section('3', roles.length > 1 ? 'Your roles' : 'Your role');
  if (!roles.length) L.para('Your manager will talk to you about your role.', { size: 9.5 });
  for (const r of roles) {
    L.ensure(40);
    L.text(r.name, L.M, L.y - 11, { font: L.f.bold, size: 11, color: C.tealD });
    if (r.status && r.status !== 'approved') L.text('(requested)', L.M + L.f.bold.widthOfTextAtSize(clean(L.f.bold, r.name), 11) + 6, L.y - 11, { size: 9, color: C.muted });
    L.y -= 15;
    if (r.description) L.para(r.description, { size: 9.5, gapAfter: 1 });
    L.para(r.bookable === false ? 'No rota booking – your manager will arrange your time with you.' : `${dayList(r.days)} · ${ampm(r.start_time)}–${ampm(r.end_time)}`, { size: 9.5, color: C.teal, font: L.f.bold, gapAfter: 8 });
  }

  L.section('4', 'Getting started – step by step');
  L.bullets([
    `Sign in at ${site}/volunteer/ with the email address you joined with.`,
    'My details: complete your details and emergency contact, then sign the Volunteer Agreement – three ticks, your name and your signature in the box.',
    `Induction: read each section, answer the short questions and sign it with your finger.${sections.length ? ' Your sections: ' + sections.join(', ') + '.' : ''}`,
    'Rota: book your days. Days marked in red need help most. If you cannot come, cancel as early as possible so someone else can take your place.',
    "On the day: when you arrive, find today's door code on the board by the door, type it on the volunteer page and tap Check in (you need to be at the hub). Check out when you leave, so your hours are counted.",
    'Today: after you check in, your tasks for the day appear on your phone. Tick them off as you go.',
    'Probation: every volunteer has a 12-week probationary period, including a one-to-one meeting with the manager.',
  ], { numbered: true });

  L.section('5', 'Our rules – Code of Conduct');
  L.para(conduct || CODE_OF_CONDUCT, { size: 9.5, gapAfter: 6 });

  L.section('6', 'The agreements you sign');
  L.bullets([
    'Volunteer Agreement – you understand the nature of the voluntary activities you will be involved with, you have received information about health and safety in the building, and you agree to the Code of Conduct.',
    'Essentials of Food Hygiene – keep yourself clean; wash your hands before handling food, after the toilet and after every break; tell your supervisor about any illness or infected wound before you start work; cover cuts with a waterproof, high-visibility dressing; keep raw and cooked food separate; never smoke, eat or drink in a food room.',
    'Data Protection – everything visitors tell us is confidential. Never share client information, never share your account or password, only print or export data when the hub manager asks you to, and keep to these rules even after you stop volunteering.',
  ]);
  L.para('You will read and sign the full text of each one in the online induction.', { size: 8.5, color: C.muted, gapAfter: 6 });

  L.section('7', 'How you make a difference');
  L.para('Sort deliveries, pack hampers, welcome visitors or help in the shop. A day a week or a day a month – every pair of hands counts.', { size: 9.5 });
  L.bullets([
    'Your hours are recorded each time you check in and out. The manager can issue you a Certificate of Volunteering, which employers and colleges can check online.',
    'You can upload any training certificates you have, share news from the hub, and add a profile to the "Meet the team" page – only if you want to, and only after a manager approves it.',
    'Never include visitors\' names or photos in anything you share without their permission.',
  ]);

  L.section('8', 'Who to talk to');
  L.para('Your supervisor or the manager on duty – about your shifts, training or safety, or straight away if you are worried about someone.', { size: 9.5, gapAfter: 2 });
  L.para('Email: info@staffordshirecommunityhub.org · Website: ' + (site.replace(/^https?:\/\//, '') || 'staffordshirecommunityhub.org') + ' · Facebook: Community Hub, Stafford Foodbank, Surplus Food Project', { size: 9.5, gapAfter: 12 });
  L.ensure(40);
  L.text('Thank you – we are really glad you are here.', L.M, L.y - 14, { font: L.f.serifBI, size: 15, color: C.tealD });
  L.text('The team at Staffordshire Community Hub', L.M, L.y - 30, { size: 9.5, color: C.muted });
  L.y -= 40;

  L.finish(`Volunteer welcome pack – ${p.full_name} · Staffordshire Community Hub CIC`);
  return await L.pdf.save();
}

// =====================================================================
// Webhook handler
// =====================================================================
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function image(site: string, path: string) {
  try { const r = await fetch(site + path); if (r.ok) return new Uint8Array(await r.arrayBuffer()); } catch { /* ignore */ }
  return null;
}
const safeName = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/[^A-Za-z0-9 ._-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'form';

async function handler(req: Request) {
  if (req.headers.get('x-webhook-secret') !== env('WEBHOOK_SECRET')) {
    console.error('notify: wrong or missing x-webhook-secret header');
    return new Response('Forbidden', { status: 403 });
  }
  const event = await req.json();
  // Answer the webhook straight away and do the work in the background, so a slow PDF never hits the webhook's time limit.
  const job = work(event).catch(e => console.error('notify failed:', event?.table, event?.type, e?.stack || e));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(job); else await job;
  return new Response('ok');
}

async function work({ type, table, record, old_record }: any) {
  console.log('notify:', table, type, record?.id ?? '');
  const { data: s } = await db().from('settings').select('admin_emails, site_url, foodbank_email').eq('id', 1).single();
  const site = (s?.site_url || '').replace(/\/$/, '');
  const admins: string[] = s?.admin_emails || [];

  if (table === 'people' && type === 'INSERT') {
    // roles are added a moment after the person, so wait briefly
    await new Promise(r => setTimeout(r, 1500));
    const { data: roles } = await db().from('person_roles').select('roles(name)').eq('person_id', record.id);
    const names = (roles || []).map((r: any) => r.roles?.name).filter(Boolean).join(', ');
    await send(admins, `New volunteer waiting for approval: ${record.full_name}`,
      box('New volunteer request', `<p><b>${esc(record.full_name)}</b> has asked to join as: <b>${esc(names || '—')}</b>.</p><p>Please review and approve or reject the request.</p>`,
        `${site}/admin/#approvals`, 'Review request'));
  }

  if (table === 'people' && type === 'UPDATE' && old_record?.status !== 'approved' && record.status === 'approved') {
    // welcome pack: their roles, their induction sections and the Code of Conduct, as they are in the database now
    const { data: pr } = await db().from('person_roles').select('status, role_id, roles(name, description, days, start_time, end_time, bookable, sort)').eq('person_id', record.id);
    const roles = (pr || []).filter((x: any) => x.roles && x.status !== 'rejected').map((x: any) => ({ ...x.roles, status: x.status })).sort((a: any, b: any) => (a.sort ?? 0) - (b.sort ?? 0));
    const roleIds = (pr || []).filter((x: any) => x.status !== 'rejected').map((x: any) => x.role_id);
    const { data: mods } = await db().from('induction_modules').select('title, body, role_id, sort').eq('active', true).order('sort');
    const mine = (mods || []).filter((m: any) => m.role_id == null || roleIds.includes(m.role_id));
    const conduct = (mods || []).find((m: any) => /code of conduct/i.test(m.title || ''))?.body || null;
    let attachments: { filename: string; content: string }[] = [];
    try {
      const pdf = await welcomePdf(record, roles, mine.map((m: any) => m.title), conduct, site, await image(site, '/images/hub-logo.png'));
      attachments = [{ filename: `Welcome-pack-${safeName(record.full_name)}.pdf`, content: b64(pdf) }];
    } catch (e) { console.error('Welcome pack failed', e); }
    await send([record.email], 'You are approved – welcome to Staffordshire Community Hub!',
      box('Welcome to the team!', `<p>Hi ${esc(String(record.full_name).split(' ')[0])},</p><p>Your volunteer request has been approved. Please sign in to complete your details and the short online induction – then you can book your first shift.</p>
        ${attachments.length ? '<p>Your <b>welcome pack</b> is attached: who we are, where to find us, your role, how to get started and our rules. Please read it before your first shift.</p>' : ''}`,
        `${site}/volunteer/`, 'Sign in'), attachments);
  }

  // Induction finished → signed record to the admins
  if (table === 'people' && type === 'UPDATE' && !old_record?.induction_completed_at && record.induction_completed_at) {
    const { data: prog, error: pe } = await db().from('induction_progress').select('*, induction_modules(title, body, questions, sort)').eq('person_id', record.id);
    if (pe) console.error('notify: induction sections', pe.message);
    const sections = (prog || []).map((x: any) => ({ title: x.induction_modules?.title, body: x.induction_modules?.body, questions: Array.isArray(x.induction_modules?.questions) ? x.induction_modules.questions.length : 0,
      sort: x.induction_modules?.sort ?? 0, signature: x.signature, drawing: x.drawing, passed_at: x.passed_at })).sort((a: any, b: any) => a.sort - b.sort);
    const { data: pr } = await db().from('person_roles').select('status, roles(name)').eq('person_id', record.id);
    const roles = (pr || []).filter((x: any) => x.status === 'approved').map((x: any) => x.roles?.name).filter(Boolean);
    const secure = uniq(admins.filter(onDomain)), others = admins.filter(e => !onDomain(e));
    const subject = `Induction completed: ${record.full_name}`;
    if (secure.length) {
      const pdf = await inductionPdf(record, sections, roles, await image(site, '/images/hub-logo.png'));
      await send(secure, subject, box('Induction completed', `<p><b>${esc(record.full_name)}</b> has completed and signed every section of the online induction.</p>
        <p>The signed induction record is attached as a PDF. Next: the one-to-one meeting and your sign-off in the dashboard.</p>`, `${site}/admin/#approvals`, 'Open the dashboard'),
        [{ filename: `Induction-${safeName(record.full_name)}.pdf`, content: b64(pdf) }]);
    }
    if (others.length) await send(others, subject, box('Induction completed', `<p><b>${esc(record.full_name)}</b> has completed the online induction.</p><p>The signed record is in the dashboard (it is only emailed to the hub's own addresses).</p>`, `${site}/admin/#approvals`, 'Open the dashboard'));
  }

  // Foodbank form → signed copy to the foodbank inbox
  if (table === 'foodbank_requests' && type === 'INSERT') {
    const first = esc(String(record.full_name).split(' ')[0]);
    const flags = [record.allergies ? 'ALLERGY' : '', record.limit_alert ? 'VISIT LIMIT' : ''].filter(Boolean).join(' · ');
    const subject = `${flags ? '⚠️ ' + flags + ' · ' : ''}New foodbank request ${record.ref || ''}`;
    const household = record.under5 + record.under10 + record.under18 + record.adults;
    const summary = `<p>A new request has arrived from <b>${first}</b>${record.submitted_by === 'referrer' ? ` (referred by ${esc(record.referrer_org)})` : ''}.</p>
        <p>Household: <b>${esc(household)}</b> · ${esc(record.stage)}</p>
        ${flags ? `<p style="color:#c0392b;font-weight:bold">${esc(flags)}</p>` : ''}`;
    const secure = uniq([s?.foodbank_email, ...admins].filter(onDomain)), others = admins.filter(e => !onDomain(e));
    if (secure.length) {
      const pdf = await foodbankPdf(record, await image(site, '/images/foodbank-logo.png'));
      await send(secure, subject, box('New Stafford Foodbank request', `${summary}<p>The signed form is attached as a PDF, ready to print or file. Please keep it securely – it contains personal and health details.</p>`,
        `${site}/admin/#foodbank`, 'Open the request'), [{ filename: `Foodbank-form-${safeName(record.ref)}.pdf`, content: b64(pdf) }]);
    }
    if (others.length || !secure.length) await send(others.length ? others : admins, subject, box('New Stafford Foodbank request',
      `${summary}<p>Full details are in the admin dashboard (they are not sent to personal email addresses to keep them safe).</p>`, `${site}/admin/#foodbank`, 'Open the request'));
  }

  if (table === 'surplus_offers') await offerEmails(type, record, old_record, site, admins);

  // Certificate issued → PDF to the volunteer
  if (table === 'volunteer_certificates' && type === 'INSERT' && !record.revoked) {
    const { data: person } = await db().from('people').select('email, full_name').eq('id', record.person_id).single();
    if (person?.email) {
      const url = `${site}/certificate/?c=${encodeURIComponent(record.verify_code)}`;
      const pdf = await certificatePdf(record, url, await image(site, '/images/hub-logo.png'));
      await send([person.email], 'Your Certificate of Volunteering – Staffordshire Community Hub',
        box('Thank you for volunteering!', `<p>Dear ${esc(String(person.full_name || record.person_name).split(' ')[0])},</p>
          <p>Thank you for everything you have given to Staffordshire Community Hub. Your <b>Certificate of Volunteering</b> (${esc(record.cert_no)}) is attached as a PDF.</p>
          <p>You can share the link below with an employer, college or the Home Office – it shows that the certificate is genuine.</p>`, url, 'View my certificate online'),
        [{ filename: `Certificate-${safeName(record.cert_no)}.pdf`, content: b64(pdf) }]);
    }
  }
}

// =====================================================================
// "Give your surplus" emails (migration 015)
// =====================================================================
const OFFER_CAT: Record<string, string> = { tins: 'tins and dry food', fresh: 'fruit and vegetables', bakery: 'bread and bakery', chilled: 'chilled food',
  frozen: 'frozen food', clothes: 'clothes', bedding: 'blankets and bedding', toiletries: 'toiletries', household: 'household items', furniture: 'furniture',
  baby: 'baby things', other: 'other items' };
const hm = (t: unknown) => { const [h, m] = String(t || '').split(':').map(Number); return Number.isFinite(h) ? (h % 12 || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + (h >= 12 ? 'pm' : 'am') : ''; };
const dayName = (d: unknown) => { const t = new Date(String(d) + 'T12:00:00Z'); return isNaN(+t) ? '' : t.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ }); };

export async function offerEmails(type: string, o: any, old: any, site: string, admins: string[]) {
  const what = (o.categories || []).map((c: string) => OFFER_CAT[c] || c).join(', ');
  const when = o.handover === 'collect' ? `${dayName(o.collect_date)}, between ${hm(o.collect_from)} and ${hm(o.collect_to)}` : '';
  const area = String(o.postcode || '').split(' ')[0];
  const first = esc(String(o.contact_name || '').split(' ')[0]);
  const donor = o.email ? [String(o.email)] : [];
  const ref = esc(o.ref);
  const thanks = '<p>Your kindness helps local families, people who are homeless, refugees and people seeking asylum in Stafford.</p>';

  if (type === 'INSERT') {
    await send(admins, `New surplus offer to check: ${what} ${o.handover === 'collect' ? '(collection ' + dayName(o.collect_date) + ')' : '(drop-off)'}`,
      box('New surplus offer', `<p><b>${esc(o.business_name || 'A member of the public')}</b> would like to give <b>${esc(what)}</b>${(o.photos || []).length ? ` (${o.photos.length} photo${o.photos.length === 1 ? '' : 's'})` : ''}.</p>
        <p style="background:#f3f6f5;padding:10px 14px;border-radius:8px">${esc(String(o.description).slice(0, 400))}</p>
        <p>${o.handover === 'collect' ? `Collection in <b>${esc(area)}</b> on <b>${esc(when)}</b>.` : 'They would like to drop it off at the hub.'}</p>
        <p>Please check the photos and details, then approve or decline.</p>`, `${site}/admin/#offers`, 'Check and approve'));
    await send(donor, `Thank you – we have your offer (${o.ref})`,
      box('Thank you for your offer!', `<p>Hi ${first},</p><p>We've received your offer of <b>${esc(what)}</b> (reference <b>${ref}</b>).</p>
        <p>We'll check it and email you soon. ${o.handover === 'collect' ? 'Once it is approved, a volunteer driver will collect it at the time you chose.' : 'Please wait until we confirm before bringing it in.'}</p>${thanks}`,
        `${site}/give/`, 'Give something else'));
    return;
  }
  if (type !== 'UPDATE' || !old) return;
  const changed = old.status !== o.status;

  if (changed && o.status === 'approved' && old.status !== 'claimed') {
    if (o.handover === 'collect') {
      await send(donor, `Approved – we'll collect your donation (${o.ref})`,
        box('Good news – your offer is approved', `<p>Hi ${first},</p><p>Thank you! A volunteer driver will collect your donation on <b>${esc(when)}</b>. We'll email you again when a driver has taken it.</p>
          <p>If anything changes, just reply to this email or call us, quoting <b>${ref}</b>.</p>${thanks}`, `${site}/`, 'Visit our website'));
      const { data: drivers } = await db().rpc('driver_emails');
      // one email per driver, so drivers never see each other's addresses
      for (const d of uniq(drivers || [])) await send([d], `New collection: ${area} · ${dayName(o.collect_date)} ${hm(o.collect_from)}–${hm(o.collect_to)}`,
        box('New collection waiting for a driver', `<p><b>${esc(what)}</b> in <b>${esc(area)}</b>${o.quantity ? ` (${esc(o.quantity)})` : ''}.</p>
          <p>When: <b>${esc(when)}</b></p><p>Can you take it? Open the Collections page – the first driver to tap "I'll collect this" gets it, and then sees the address and phone.</p>`,
          `${site}/volunteer/`, 'Open collections'));
    } else {
      await send(donor, `Approved – please bring your donation in (${o.ref})`,
        box('Good news – your offer is approved', `<p>Hi ${first},</p><p>Thank you! Please bring your donation to <b>18 Gaolgate Street, Stafford ST16 2BQ</b>, Tuesday to Friday, 10am–4pm, and mention reference <b>${ref}</b>.</p>${thanks}`,
          'https://maps.google.com/?q=18+Gaolgate+Street+Stafford+ST16+2BQ', 'Open in Google Maps'));
    }
  }

  if (o.status === 'claimed' && o.driver_id && (old.status !== 'claimed' || old.driver_id !== o.driver_id)) {
    const { data: drv } = await db().from('people').select('full_name, email').eq('id', o.driver_id).single();
    const dFirst = esc(String(drv?.full_name || 'A volunteer').split(' ')[0]);
    await send(donor, `${String(drv?.full_name || 'A volunteer').split(' ')[0]} will collect your donation (${o.ref})`,
      box('A driver is on the way', `<p>Hi ${first},</p><p><b>${dFirst}</b>, a volunteer driver from Staffordshire Community Hub, will collect your donation on <b>${esc(when)}</b>.</p>
        <p>If anything changes, please reply to this email or call us, quoting <b>${ref}</b>.</p>${thanks}`, `${site}/`, 'Visit our website'));
    if (drv?.email) await send([drv.email], `Your collection: ${area} · ${dayName(o.collect_date)} ${hm(o.collect_from)}–${hm(o.collect_to)}`,
      box('Thank you for taking this collection', `<p>Hi ${dFirst},</p><p>You're collecting <b>${esc(what)}</b> in <b>${esc(area)}</b> on <b>${esc(when)}</b> (${ref}).</p>
        <p>The address, phone and notes are on your Collections page. Tap "Collected" when you have it, or "give it back" if you can't go.</p>`, `${site}/volunteer/`, 'Open my collections'));
  }

  if (changed && old.status === 'claimed' && o.status === 'approved') {
    await send(admins, `A driver gave back collection ${o.ref}`, box('Collection needs a new driver', `<p>The collection in <b>${esc(area)}</b> on <b>${esc(when)}</b> was given back and is open for other drivers again.</p>`,
      `${site}/admin/#offers`, 'Open surplus offers'));
  }

  if (changed && o.status === 'collected') {
    await send(donor, `Thank you – your donation has arrived (${o.ref})`,
      box('Thank you!', `<p>Hi ${first},</p><p>Your donation${o.collected_kg ? ` (${esc(o.collected_kg)} kg)` : ''} has ${o.handover === 'collect' ? 'been collected' : 'arrived at the hub'}. Thank you so much for thinking of us.</p>${thanks}`,
        `${site}/give/`, 'Give again'));
  }

  if (changed && o.status === 'declined') {
    await send(donor, `About your offer (${o.ref})`,
      box('Thank you for your offer', `<p>Hi ${first},</p><p>Thank you for offering <b>${esc(what)}</b>. Unfortunately we can't accept it this time${o.decline_reason ? ':' : '.'}</p>
        ${o.decline_reason ? `<p style="background:#f3f6f5;padding:10px 14px;border-radius:8px">${esc(o.decline_reason)}</p>` : ''}
        <p>We really appreciate you thinking of us, and hope you'll offer again in future.</p>`, `${site}/`, 'Visit our website'));
  }
}

if ((globalThis as any).Deno?.serve) (globalThis as any).Deno.serve(handler);
