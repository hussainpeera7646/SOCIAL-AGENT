import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { google } from 'googleapis';

if (parseInt(process.versions.node) < 18) { console.log('Please install Node.js 18 or newer from https://nodejs.org'); process.exit(1); }
const E = process.env, PORT = E.PORT || 3000;
const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(E.DATA_DIR || '.');           // where videos, posts and keys are kept
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true }); process.chdir(DATA_DIR);
const BASE = (E.BASE_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''); // your website address
const HOSTED = !/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE);
const PASS = E.APP_PASSWORD || '';
if (HOSTED && !PASS) { console.log('Set APP_PASSWORD before putting this online. Without it, anyone could use your accounts.'); process.exit(1); }

const load = (f, d) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return d; } };
const save = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));
let jobs = load('jobs.json', []);
let tokens = load('tokens.json', null);
let fb = load('fb.json', null);
const fbRedirect = `${BASE}/auth/facebook/callback`;

// ---------- Google / YouTube login ----------
let cfg = load('settings.json', {});
const K = n => cfg[n] || process.env[n] || '';
let oauth, yt;
function setupGoogle() {
  oauth = new google.auth.OAuth2(K('GOOGLE_CLIENT_ID'), K('GOOGLE_CLIENT_SECRET'), `${BASE}/auth/callback`);
  if (tokens) oauth.setCredentials(tokens);
  oauth.on('tokens', t => { tokens = { ...tokens, ...t }; save('tokens.json', tokens); });
  yt = google.youtube({ version: 'v3', auth: oauth });
}
setupGoogle();

// ---------- Settings (keys are pasted in the website; saved in settings.json on this computer) ----------
const SETTING_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'FB_APP_ID', 'FB_APP_SECRET', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'PUBLIC_URL'];
const SECRET = k => /SECRET|API_KEY/.test(k);


const app = express();
app.set('trust proxy', 1);

// ---------- Password login (used when APP_PASSWORD is set; required when hosted) ----------
const SECRET_KEY = E.SESSION_SECRET || (() => { let s = load('secret.json', null); if (!s) { s = { s: crypto.randomBytes(32).toString('hex') }; save('secret.json', s); } return s.s; })();
const sign = v => crypto.createHmac('sha256', SECRET_KEY).update(v).digest('hex');
const sameStr = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const authed = req => { const c = (req.headers.cookie || '').split(/;\s*/).find(x => x.startsWith('sa=')); if (!c) return false; const [exp, sig] = c.slice(3).split('.'); return Number(exp) > Date.now() && !!sig && sameStr(sig, sign(exp)); };
const fails = new Map();
const loginPage = (err = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Log in - Social Agent</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6f8;font:15px system-ui,sans-serif;color:#15202b}form{background:#fff;border:1px solid #e3e7ec;border-radius:14px;padding:28px;width:min(360px,92vw)}
h1{font-size:20px;margin:0 0 4px}p{color:#667085;margin:0 0 16px}input{width:100%;padding:11px 12px;border:1px solid #e3e7ec;border-radius:8px;font:inherit;margin-bottom:12px}
button{width:100%;padding:11px;border:0;border-radius:8px;background:#0b6e5f;color:#fff;font:inherit;font-weight:600;cursor:pointer}.e{color:#b42318;margin-bottom:10px}</style></head>
<body><form method="post" action="/login"><h1>Social Agent</h1><p>Enter your password to continue.</p>${err ? `<div class="e">${err}</div>` : ''}<input type="password" name="password" placeholder="Password" autofocus required><button>Log in</button></form></body></html>`;
app.get('/login', (_, res) => res.send(loginPage()));
app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
  const f = fails.get(req.ip) || { n: 0, t: Date.now() };
  if (Date.now() - f.t > 15 * 60000) { f.n = 0; f.t = Date.now(); }
  if (f.n >= 10) return res.status(429).send(loginPage('Too many attempts. Try again in 15 minutes.'));
  if (PASS && sameStr(req.body.password || '', PASS)) {
    fails.delete(req.ip); const exp = Date.now() + 30 * 864e5;
    res.setHeader('Set-Cookie', `sa=${exp}.${sign(String(exp))}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}${BASE.startsWith('https') ? '; Secure' : ''}`);
    return res.redirect('/');
  }
  f.n++; fails.set(req.ip, f); res.status(401).send(loginPage('Wrong password.'));
});
app.get('/logout', (_, res) => { res.setHeader('Set-Cookie', 'sa=; Path=/; Max-Age=0'); res.redirect('/login'); });
// /uploads stays open so Instagram can download Reels; file names are long random codes.
app.use((req, res, next) => {
  if (!PASS || req.path.startsWith('/uploads/') || authed(req)) return next();
  if (req.path.startsWith('/api')) return res.status(401).json({ error: 'Please log in' });
  res.redirect('/login');
});

app.use(express.json());
app.use(express.static(path.join(APP_DIR, 'public')));
app.use('/uploads', express.static('uploads'));
const upload = multer({ dest: 'uploads/' });

app.get('/api/settings', (_, res) => res.json(Object.fromEntries(SETTING_KEYS.map(k => [k, K(k) ? (SECRET(k) ? '••••••••' : K(k)) : '']))));
app.post('/api/settings', (req, res) => {
  for (const k of SETTING_KEYS) { const v = String(req.body[k] ?? '').trim(); if (v && !/^•+$/.test(v)) cfg[k] = v; else if (!v) delete cfg[k]; }
  save('settings.json', cfg); setupGoogle(); res.json({ ok: true });
});

app.get('/auth/google', (_, res) => res.redirect(oauth.generateAuthUrl({
  access_type: 'offline', prompt: 'consent',
  scope: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly']
})));
app.get('/auth/callback', async (req, res) => {
  try { const { tokens: t } = await oauth.getToken(req.query.code); tokens = t; oauth.setCredentials(t); save('tokens.json', t); }
  catch (e) { return res.send('Login failed: ' + e.message); }
  res.redirect('/');
});
app.post('/auth/logout', (_, res) => { tokens = null; oauth.setCredentials({}); try { fs.unlinkSync('tokens.json'); } catch {} res.json({ ok: true }); });

// ---------- Facebook + Instagram login (one login connects both) ----------
app.get('/auth/facebook', (_, res) => res.redirect('https://www.facebook.com/v21.0/dialog/oauth?' + new URLSearchParams({
  client_id: K('FB_APP_ID'), redirect_uri: fbRedirect,
  scope: 'pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management' })));
app.get('/auth/facebook/callback', async (req, res) => {
  try {
    const g = 'https://graph.facebook.com/v21.0';
    const t = await fail(await fetch(`${g}/oauth/access_token?` + new URLSearchParams({ client_id: K('FB_APP_ID'), client_secret: K('FB_APP_SECRET'), redirect_uri: fbRedirect, code: req.query.code })));
    const l = await fail(await fetch(`${g}/oauth/access_token?` + new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: K('FB_APP_ID'), client_secret: K('FB_APP_SECRET'), fb_exchange_token: t.access_token })));
    const p = await fail(await fetch(`${g}/me/accounts?fields=name,access_token,instagram_business_account&access_token=${l.access_token}`));
    const page = p.data.find(x => x.instagram_business_account) || p.data[0];
    if (!page) throw new Error('No Facebook Page found on this account. Create a Page first.');
    fb = { pageId: page.id, pageName: page.name, pageToken: page.access_token, igId: page.instagram_business_account?.id || '' };
    save('fb.json', fb); res.redirect('/');
  } catch (e) { res.send('Facebook login failed: ' + e.message + '. <a href="/">Back</a>'); }
});
app.post('/auth/facebook/logout', (_, res) => { fb = null; try { fs.unlinkSync('fb.json'); } catch {} res.json({ ok: true }); });

app.get('/api/status', async (_, res) => {
  const s = { youtube: false, channel: '', facebook: !!fb?.pageId, pageName: fb?.pageName || '', instagram: !!fb?.igId, ai: !!K('ANTHROPIC_API_KEY'), voice: !!K('OPENAI_API_KEY'),
    auth: !!PASS, googleReady: !!(K('GOOGLE_CLIENT_ID') && K('GOOGLE_CLIENT_SECRET')), fbReady: !!(K('FB_APP_ID') && K('FB_APP_SECRET')) };
  if (tokens) try { const r = await yt.channels.list({ part: ['snippet'], mine: true }); s.youtube = true; s.channel = r.data.items?.[0]?.snippet?.title || ''; } catch {}
  res.json(s);
});

// ---------- AI captions ----------
// With ANTHROPIC_API_KEY: written by Claude. Without it (or if the AI is unreachable): a simple template, so the button always works.
function templateCaption(topic, type, note) {
  const t = (topic || 'My new video').trim(), title = t.charAt(0).toUpperCase() + t.slice(1);
  const words = [...new Set(t.toLowerCase().split(/\W+/).filter(w => w.length > 3))].slice(0, 4);
  return { title: title.slice(0, 70), description: `${title}. Watch till the end, then like, comment and subscribe for more!`,
    hashtags: [...words, type === 'short' ? 'shorts' : 'video', 'viral', 'trending', 'fyp'], note };
}
app.post('/api/caption', async (req, res) => {
  const { topic, transcript, type } = req.body;
  const subject = transcript ? `what is said in the video: "${transcript.slice(0, 4000)}"` : `"${topic}"`;
  if (!K('ANTHROPIC_API_KEY')) return res.json(templateCaption(topic || (transcript || '').slice(0, 80), type, 'Basic caption made without AI. Add ANTHROPIC_API_KEY to .env for AI-written captions.'));
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': K('ANTHROPIC_API_KEY'), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-5-5', max_tokens: 600,
        messages: [{ role: 'user', content: `Write a catchy ${type === 'short' ? 'YouTube Short' : 'YouTube video'} caption for ${subject}. Write in the same language as the transcript when one is given. Reply ONLY with JSON: {"title":"under 70 chars","description":"2-3 engaging sentences with a call to action","hashtags":["8 relevant hashtags without #"]}` }]
      })
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    res.json(JSON.parse(j.content[0].text.match(/\{[\s\S]*\}/)[0]));
  } catch (e) { res.json(templateCaption(topic || (transcript || '').slice(0, 80), type, 'AI was unavailable (' + e.message + '). Basic caption used instead.')); }
});

// ---------- Listen to the video's voice (speech to text) ----------
// The browser reads the video as a stream, pulls out the audio and sends a small WAV file here.
app.post('/api/transcribe', express.raw({ type: 'audio/wav', limit: '30mb' }), async (req, res) => {
  if (!K('OPENAI_API_KEY')) return res.status(400).json({ error: 'Listening to the video needs OPENAI_API_KEY in .env (it is only used to turn speech into text).' });
  try {
    const fd = new FormData();
    fd.append('model', 'whisper-1');
    fd.append('file', new Blob([req.body], { type: 'audio/wav' }), 'audio.wav');
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + K('OPENAI_API_KEY') }, body: fd });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    res.json({ text: j.text || '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------- Best posting times ----------
// Uses common audience-peak windows (lunch, evening, late evening). Not a guarantee:
// check YouTube Studio > Analytics > Audience for your own audience's peak hours.
app.get('/api/viral-times', (_, res) => {
  const out = [], now = new Date();
  for (let d = 0; d < 7 && out.length < 3; d++)
    for (const [h, m] of [[12, 30], [19, 0], [21, 0]]) {
      const t = new Date(now); t.setDate(now.getDate() + d); t.setHours(h, m, 0, 0);
      if (t > new Date(now.getTime() + 10 * 60000) && out.length < 3) out.push(t.toISOString());
    }
  res.json(out);
});

// ---------- Upload & jobs ----------
app.post('/api/upload', upload.single('video'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a video file first.' });
  const file = req.file.filename + (path.extname(req.file.originalname) || '.mp4');
  fs.renameSync(req.file.path, path.join('uploads', file));
  const { title, description, type, runAt } = req.body;
  const platforms = JSON.parse(req.body.platforms || '[]');
  if (!platforms.length) return res.status(400).json({ error: 'Pick at least one platform.' });
  const job = {
    id: Date.now().toString(36), file, name: req.file.originalname, title, description, type, platforms,
    runAt: runAt || new Date().toISOString(),
    status: Object.fromEntries(platforms.map(p => [p, 'waiting'])), links: {}, errors: {}
  };
  jobs.unshift(job); save('jobs.json', jobs);
  res.json(job);
});
app.get('/api/jobs', (_, res) => res.json(jobs));
app.delete('/api/jobs/:id', (req, res) => { jobs = jobs.filter(j => j.id !== req.params.id || Object.values(j.status).includes('uploading')); save('jobs.json', jobs); res.json({ ok: true }); });

const text = j => `${j.title}\n\n${j.description}`.trim();
const fail = async r => { const j = await r.json(); if (j.error) throw new Error(j.error.message || j.error); return j; };

const publishers = {
  async youtube(j) {
    let description = j.description;
    if (j.type === 'short' && !/#shorts/i.test(description)) description += '\n#Shorts';
    const r = await yt.videos.insert({
      part: ['snippet', 'status'],
      requestBody: { snippet: { title: j.title.slice(0, 100), description }, status: { privacyStatus: 'public' } },
      media: { body: fs.createReadStream(path.join('uploads', j.file)) }
    });
    return `https://youtu.be/${r.data.id}`;
  },
  async facebook(j) {
    if (!fb?.pageId) throw new Error('Connect Facebook first');
    const fd = new FormData();
    fd.append('access_token', fb.pageToken); fd.append('description', text(j));
    fd.append('source', new Blob([fs.readFileSync(path.join('uploads', j.file))]), j.file);
    const r = await fail(await fetch(`https://graph-video.facebook.com/v21.0/${fb.pageId}/videos`, { method: 'POST', body: fd }));
    return `https://facebook.com/${r.id}`;
  },
  async instagram(j) {
    if (!fb?.igId) throw new Error('Connect Facebook and link an Instagram Business account to your Page');
    const pub = K('PUBLIC_URL') || (BASE.startsWith('https') ? BASE : '');
    if (!pub) throw new Error('Instagram needs a public https link. Paste one in Settings (Instagram posting link).');
    const g = 'https://graph.facebook.com/v21.0';
    const c = await fail(await fetch(`${g}/${fb.igId}/media`, { method: 'POST', body: new URLSearchParams({
      media_type: 'REELS', video_url: `${pub}/uploads/${j.file}`, caption: text(j), access_token: fb.pageToken }) }));
    for (let i = 0; i < 60; i++) {
      const s = await fail(await fetch(`${g}/${c.id}?fields=status_code&access_token=${fb.pageToken}`));
      if (s.status_code === 'FINISHED') break;
      if (s.status_code === 'ERROR') throw new Error('Instagram could not process the video');
      await new Promise(r => setTimeout(r, 5000));
    }
    const p = await fail(await fetch(`${g}/${fb.igId}/media_publish`, { method: 'POST', body: new URLSearchParams({ creation_id: c.id, access_token: fb.pageToken }) }));
    return `https://instagram.com/reel/${p.id}`;
  }
};

const busy = new Set();
async function run(j) {
  busy.add(j.id);
  for (const p of j.platforms) {
    if (j.status[p] !== 'waiting') continue;
    j.status[p] = 'uploading'; save('jobs.json', jobs);
    try { j.links[p] = await publishers[p](j); j.status[p] = 'done'; }
    catch (e) { j.status[p] = 'failed'; j.errors[p] = e.message; }
    save('jobs.json', jobs);
  }
  busy.delete(j.id);
}
// Scheduler: checks every 10 seconds for posts that are due
setInterval(() => jobs.forEach(j => {
  if (!busy.has(j.id) && new Date(j.runAt) <= new Date() && Object.values(j.status).includes('waiting')) run(j);
}), 10000);
// Posts interrupted by a restart are retried
jobs.forEach(j => Object.keys(j.status).forEach(p => { if (j.status[p] === 'uploading') j.status[p] = 'waiting'; }));

app.listen(PORT, () => console.log(`\nSocial Agent is running.\nOpen this in your browser: ${BASE}\n(Keep this window open.)`))
  .on('error', e => console.log(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Close the other Social Agent window and try again.` : e.message));
