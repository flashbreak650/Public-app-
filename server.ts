import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { getApp, getApps, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface FirebaseAppletConfig {
  projectId?: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function getFirebaseConfig(): FirebaseAppletConfig {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as FirebaseAppletConfig;
      if (cfg.projectId && cfg.projectId !== 'remixed-project-id') {
        return cfg;
      }
    }
  } catch {
    // ignore missing config
  }
  return {};
}

const firebaseCfg = getFirebaseConfig();
const firebaseProjectId = firebaseCfg.projectId || '';
const firebaseAdminApp = firebaseProjectId
  ? getApps().length
    ? getApp()
    : initializeAdminApp({ projectId: firebaseProjectId })
  : null;

const PORT = Number(process.env.PORT || 3000);
const STORAGE_ROOT = process.env.APPNEST_STORAGE_DIR
  ? path.resolve(process.env.APPNEST_STORAGE_DIR)
  : __dirname;
const DATA_DIR = path.join(STORAGE_ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const UPLOADS_DIR = path.join(STORAGE_ROOT, 'uploads');
const MEDIA_DIR = path.join(UPLOADS_DIR, 'media');
const APKS_DIR = path.join(UPLOADS_DIR, 'apks');
const CHUNKS_DIR = path.join(UPLOADS_DIR, 'chunks');

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_APK_BYTES = 80 * 1024 * 1024;

export interface AppRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  version: string;
  size: string;
  developer: string;
  packageName?: string;
  minSdk?: string;
  downloads?: number;
  iconUrl: string;
  screenshots: string[];
  fileName: string;
  fileSize: number;
  apkPath: string;
  ownerId: string;
  ownerName: string;
  status: 'public' | 'hidden';
  createdAt: string;
}

export interface ReviewRecord {
  id: string;
  appId: string;
  userId: string;
  userName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface GitHubConfigRecord {
  repoUrl: string;
  branch: string;
  webhookSecret: string;
  lastSyncAt: string;
  lastSyncStatus: string;
  lastCommitMessage: string;
}

interface DatabaseSchema {
  apps: AppRecord[];
  reviews: ReviewRecord[];
  github?: GitHubConfigRecord;
}

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function defaultGitHubConfig(): GitHubConfigRecord {
  return {
    repoUrl: '',
    branch: 'main',
    webhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '',
    lastSyncAt: '',
    lastSyncStatus: '',
    lastCommitMessage: '',
  };
}

function ensureDirectories() {
  for (const dir of [DATA_DIR, UPLOADS_DIR, MEDIA_DIR, APKS_DIR, CHUNKS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 100) || 'app.apk';
}

function getEmptyDatabase(): DatabaseSchema {
  return {
    apps: [],
    reviews: [],
    github: defaultGitHubConfig(),
  };
}

function readDb(): DatabaseSchema {
  ensureDirectories();
  if (!fs.existsSync(DB_PATH)) {
    const empty = getEmptyDatabase();
    fs.writeFileSync(DB_PATH, JSON.stringify(empty, null, 2), 'utf8');
    return empty;
  }
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const parsed = JSON.parse(raw) as DatabaseSchema;
    return {
      apps: Array.isArray(parsed.apps) ? parsed.apps : [],
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
      github: parsed.github ? { ...defaultGitHubConfig(), ...parsed.github } : defaultGitHubConfig(),
    };
  } catch {
    const empty = getEmptyDatabase();
    fs.writeFileSync(DB_PATH, JSON.stringify(empty, null, 2), 'utf8');
    return empty;
  }
}

function writeDb(db: DatabaseSchema) {
  ensureDirectories();
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), 'utf8');
}

async function getRequestUser(req: Request) {
  const authHeader = String(req.header('authorization') || '').trim();
  if (authHeader.startsWith('Bearer ') && firebaseAdminApp) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      try {
        const decoded = await getAdminAuth(firebaseAdminApp).verifyIdToken(idToken);
        return {
          userId: decoded.uid,
          name: String(decoded.name || decoded.email?.split('@')[0] || 'Google User'),
          email: String(decoded.email || ''),
        };
      } catch {
        return null;
      }
    }
  }
  return null;
}

function stripPrivateAppFields(app: AppRecord) {
  const { apkPath: _apkPath, ...publicApp } = app;
  return publicApp;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface ShareMetaApp {
  id: string;
  name: string;
  description: string;
  version: string;
  iconUrl?: string;
}

async function fetchPublicAppMetaFromFirestore(appId: string): Promise<ShareMetaApp | null> {
  if (!firebaseCfg.projectId || !firebaseCfg.apiKey || !/^[a-zA-Z0-9_-]+$/.test(appId)) {
    return null;
  }
  const dbId = firebaseCfg.firestoreDatabaseId || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseCfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/apps/${encodeURIComponent(appId)}?key=${encodeURIComponent(firebaseCfg.apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const doc = (await res.json()) as {
      fields?: Record<string, { stringValue?: string }>;
    };
    const fields = doc.fields;
    if (!fields || fields.status?.stringValue !== 'public') return null;
    return {
      id: appId,
      name: fields.name?.stringValue || 'AppNest App',
      description: fields.description?.stringValue || 'Android application on AppNest',
      version: fields.version?.stringValue || '1.0.0',
      iconUrl: fields.iconUrl?.stringValue || '',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface RestoreApkResult {
  ok: boolean;
  externalUrl?: string;
  fileName?: string;
}

const restoringApkCache = new Map<string, Promise<RestoreApkResult>>();

function extractAppIdFromStoredName(storedName: string): string {
  const match = storedName.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-/i);
  return match ? match[1] : '';
}

async function restoreApkFromFirestore(appId: string, destFilePath: string): Promise<RestoreApkResult> {
  if (!firebaseCfg.projectId || !firebaseCfg.apiKey || !/^[a-zA-Z0-9_-]+$/.test(appId)) {
    return { ok: false };
  }
  const dbId = firebaseCfg.firestoreDatabaseId || '(default)';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseCfg.projectId)}/databases/${encodeURIComponent(dbId)}/documents/apps/${encodeURIComponent(appId)}`;

  try {
    const appRes = await fetch(`${baseUrl}?key=${encodeURIComponent(firebaseCfg.apiKey)}`);
    if (!appRes.ok) return { ok: false };
    const appDoc = (await appRes.json()) as {
      fields?: Record<string, { stringValue?: string }>;
    };
    const appFields = appDoc.fields;
    if (!appFields || appFields.status?.stringValue !== 'public') {
      return { ok: false };
    }

    const remotePath = appFields.downloadPath?.stringValue || '';
    const fileName = appFields.fileName?.stringValue || '';
    if (/^https?:\/\//i.test(remotePath)) {
      return { ok: false, externalUrl: remotePath, fileName };
    }

    const parsedChunks: { index: number; totalChunks: number; data: string }[] = [];
    let pageToken = '';
    for (let page = 0; page < 25; page++) {
      const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const chunksRes = await fetch(
        `${baseUrl}/apkChunks?pageSize=8${pageParam}&key=${encodeURIComponent(firebaseCfg.apiKey)}`
      );
      if (!chunksRes.ok) break;
      const payload = (await chunksRes.json()) as {
        documents?: Array<{
          fields?: Record<string, { stringValue?: string; integerValue?: string }>;
        }>;
        nextPageToken?: string;
      };
      for (const d of payload.documents || []) {
        const f = d.fields;
        if (!f) continue;
        const index = Number(f.index?.integerValue ?? -1);
        const totalChunks = Number(f.totalChunks?.integerValue ?? 0);
        const data = f.data?.stringValue || '';
        if (index >= 0 && totalChunks >= 1 && data) {
          parsedChunks.push({ index, totalChunks, data });
        }
      }
      if (!payload.nextPageToken) break;
      pageToken = payload.nextPageToken;
    }

    if (!parsedChunks.length) return { ok: false, fileName };
    parsedChunks.sort((a, b) => a.index - b.index);
    const expectedTotal = parsedChunks[0].totalChunks;
    if (parsedChunks.length < expectedTotal) {
      return { ok: false, fileName };
    }

    const buffers = parsedChunks.map((part) => Buffer.from(part.data, 'base64'));
    const combined = Buffer.concat(buffers);

    ensureDirectories();
    const tmpPath = `${destFilePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpPath, combined);
    fs.renameSync(tmpPath, destFilePath);

    return { ok: true, fileName };
  } catch {
    return { ok: false };
  }
}

function ensureApkCached(appId: string, destFilePath: string): Promise<RestoreApkResult> {
  if (fs.existsSync(destFilePath)) {
    return Promise.resolve({ ok: true });
  }
  const cacheKey = `${appId}:${destFilePath}`;
  const existing = restoringApkCache.get(cacheKey);
  if (existing) return existing;

  const task = restoreApkFromFirestore(appId, destFilePath).finally(() => {
    restoringApkCache.delete(cacheKey);
  });
  restoringApkCache.set(cacheKey, task);
  return task;
}

function injectAppMetaTags(html: string, app: ShareMetaApp, origin: string): string {
  const title = escapeHtml(`${app.name} (v${app.version}) — AppNest`);
  const description = escapeHtml(app.description.replace(/\s+/g, ' ').slice(0, 160));
  const rawIcon = app.iconUrl || '';
  const hasCrawlableIcon =
    rawIcon.startsWith('http://') || rawIcon.startsWith('https://') || rawIcon.startsWith('/uploads/');
  const imageTag = hasCrawlableIcon
    ? `<meta property="og:image" content="${escapeHtml(rawIcon.startsWith('http') ? rawIcon : origin + rawIcon)}" />`
    : '';
  const shareUrl = escapeHtml(`${origin}/app/${app.id}`);

  return html
    .replace(/<title>.*?<\/title>/i, `<title>${title}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${description}" />`)
    .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${title}" />`)
    .replace(
      /<meta property="og:description" content="[^"]*"\s*\/?>/i,
      `<meta property="og:description" content="${description}" />\n    <meta property="og:url" content="${shareUrl}" />${imageTag ? '\n    ' + imageTag : ''}`
    );
}

function isGitConnected(): boolean {
  return fs.existsSync(path.join(__dirname, '.git'));
}

async function runGitHubSync(branchInput: string, commitMessage?: string): Promise<{ ok: boolean; status: string }> {
  const branch = /^[a-zA-Z0-9._/-]+$/.test(branchInput) ? branchInput : 'main';
  const now = new Date().toISOString();

  if (!isGitConnected()) {
    const msg =
      'Push logged. Note: This container has no .git checkout attached — use .github/workflows/deploy.yml or run from a Git-cloned Node host (VPS / Render / Railway) to pull code automatically.';
    const db = readDb();
    db.github = {
      ...(db.github || defaultGitHubConfig()),
      lastSyncAt: now,
      lastSyncStatus: msg,
      lastCommitMessage: commitMessage || db.github?.lastCommitMessage || '',
    };
    writeDb(db);
    return { ok: true, status: msg };
  }

  try {
    await execFileAsync('git', ['fetch', 'origin', branch], { cwd: __dirname, timeout: 45000 });
    await execFileAsync('git', ['reset', '--hard', `origin/${branch}`], { cwd: __dirname, timeout: 30000 });
    await execFileAsync('npm', ['install', '--omit=dev'], { cwd: __dirname, timeout: 120000 });
    await execFileAsync('npm', ['run', 'build'], { cwd: __dirname, timeout: 120000 });

    const { stdout: latestMsg } = await execFileAsync('git', ['log', '-1', '--pretty=%s'], {
      cwd: __dirname,
      timeout: 5000,
    });
    const statusMsg = `Synced & rebuilt branch "${branch}" successfully.`;
    const db = readDb();
    db.github = {
      ...(db.github || defaultGitHubConfig()),
      lastSyncAt: now,
      lastSyncStatus: statusMsg,
      lastCommitMessage: commitMessage || latestMsg.trim(),
    };
    writeDb(db);
    return { ok: true, status: statusMsg };
  } catch (err) {
    const errMsg = `Sync failed: ${err instanceof Error ? err.message : 'Unknown git/build error'}`;
    const db = readDb();
    db.github = {
      ...(db.github || defaultGitHubConfig()),
      lastSyncAt: now,
      lastSyncStatus: errMsg,
      lastCommitMessage: commitMessage || db.github?.lastCommitMessage || '',
    };
    writeDb(db);
    return { ok: false, status: errMsg };
  }
}

function verifyGitHubSignature(rawBody: Buffer | undefined, signatureHeader: string, secret: string): boolean {
  if (!secret) return true;
  if (!rawBody || !signatureHeader.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signatureHeader, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function startServer() {
  ensureDirectories();
  readDb();

  const app = express();
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf;
      },
    })
  );
  app.use('/uploads', express.static(UPLOADS_DIR));

  // Public apps list
  app.get('/api/apps', (_req: Request, res: Response) => {
    const db = readDb();
    const publicApps = db.apps
      .filter((item) => item.status === 'public')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map(stripPrivateAppFields);
    res.json({ apps: publicApps });
  });

  // Upload icon or screenshot image (base64)
  app.post('/api/apps/upload-image', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Google দিয়ে Sign in করো।' });
      return;
    }

    const { uploadId, kind, contentType, content } = req.body || {};
    if (!uploadId || !kind || !contentType || !content) {
      res.status(400).json({ error: 'ছবির তথ্য অসম্পূর্ণ।' });
      return;
    }
    if (kind !== 'icon' && kind !== 'screenshot') {
      res.status(400).json({ error: 'Invalid media kind.' });
      return;
    }
    const extMap: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/webp': 'webp',
    };
    const ext = extMap[String(contentType)];
    if (!ext) {
      res.status(400).json({ error: 'PNG, JPG বা WEBP ছবি দিতে হবে।' });
      return;
    }

    const buffer = Buffer.from(String(content), 'base64');
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      res.status(400).json({ error: 'ছবির সাইজ ৪ MB-এর বেশি হতে পারবে না।' });
      return;
    }

    const safeUploadId = String(uploadId).replace(/[^a-zA-Z0-9-_]/g, '');
    const fileName = `${safeUploadId}-${kind}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const filePath = path.join(MEDIA_DIR, fileName);
    fs.writeFileSync(filePath, buffer);

    res.json({ path: `/uploads/media/${fileName}` });
  });

  // Upload APK chunk (base64)
  app.post('/api/apps/upload-chunk', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Google দিয়ে Sign in করো।' });
      return;
    }

    const { uploadId, index, totalChunks, content } = req.body || {};
    if (!uploadId || typeof index !== 'number' || typeof totalChunks !== 'number' || !content) {
      res.status(400).json({ error: 'Chunk তথ্য অসম্পূর্ণ।' });
      return;
    }

    const safeUploadId = String(uploadId).replace(/[^a-zA-Z0-9-_]/g, '');
    const chunkDir = path.join(CHUNKS_DIR, safeUploadId);
    fs.mkdirSync(chunkDir, { recursive: true });
    const chunkBuffer = Buffer.from(String(content), 'base64');
    fs.writeFileSync(path.join(chunkDir, `${index}.part`), chunkBuffer);

    res.json({ ok: true, index });
  });

  // Finalize chunked APK upload & publish app
  app.post('/api/apps/finalize-upload', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Google দিয়ে Sign in করো।' });
      return;
    }

    const {
      uploadId,
      totalChunks,
      fileName,
      fileSize,
      name,
      description,
      category,
      version,
      size,
      iconPath,
      screenshotPaths,
      developer,
      packageName,
      minSdk,
    } = req.body || {};

    if (!uploadId || !name || !description || !fileName) {
      res.status(400).json({ error: 'অ্যাপের নাম, বিবরণ এবং APK ফাইল দিতে হবে।' });
      return;
    }

    if (Number(fileSize) > MAX_APK_BYTES) {
      res.status(400).json({ error: 'APK ফাইল সর্বোচ্চ ৮০ MB হতে পারবে।' });
      return;
    }

    const safeUploadId = String(uploadId).replace(/[^a-zA-Z0-9-_]/g, '');
    const chunkDir = path.join(CHUNKS_DIR, safeUploadId);
    const total = Math.max(1, Number(totalChunks) || 1);

    const assembledName = `${safeUploadId}-${sanitizeFileName(String(fileName))}`;
    const finalApkPath = path.join(APKS_DIR, assembledName);

    try {
      const parts: Buffer[] = [];
      for (let i = 0; i < total; i++) {
        const partPath = path.join(chunkDir, `${i}.part`);
        if (!fs.existsSync(partPath)) {
          res.status(400).json({ error: `আপলোডের অংশ ${i + 1} পাওয়া যায়নি। আবার চেষ্টা করো।` });
          return;
        }
        parts.push(fs.readFileSync(partPath));
      }
      const combined = Buffer.concat(parts);
      fs.writeFileSync(finalApkPath, combined);
      fs.rmSync(chunkDir, { recursive: true, force: true });

      const actualSize = combined.byteLength || Number(fileSize) || 0;
      const newApp: AppRecord = {
        id: crypto.randomUUID(),
        name: String(name).trim().slice(0, 70),
        description: String(description).trim().slice(0, 500),
        category: String(category || 'Games').trim(),
        version: String(version || '1.0.0').trim() || '1.0.0',
        size: String(size || '').trim() || formatFileSize(actualSize),
        developer: String(developer || user.name || 'Independent creator').trim(),
        packageName: String(packageName || '').trim(),
        minSdk: String(minSdk || '').trim(),
        downloads: 0,
        iconUrl: typeof iconPath === 'string' ? iconPath : '',
        screenshots: Array.isArray(screenshotPaths)
          ? screenshotPaths.filter((item): item is string => typeof item === 'string')
          : [],
        fileName: sanitizeFileName(String(fileName)),
        fileSize: actualSize,
        apkPath: finalApkPath,
        ownerId: user.userId,
        ownerName: user.name,
        status: 'public',
        createdAt: new Date().toISOString(),
      };

      const db = readDb();
      db.apps.unshift(newApp);
      writeDb(db);

      res.json({
        app: {
          ...stripPrivateAppFields(newApp),
          downloadPath: `/api/apk/${encodeURIComponent(assembledName)}`,
        },
        storedFileName: assembledName,
        downloadPath: `/api/apk/${encodeURIComponent(assembledName)}`,
      });
    } catch {
      res.status(500).json({ error: 'APK ফাইল সংরক্ষণ করা যায়নি। আবার চেষ্টা করো।' });
    }
  });

  // Warm disk cache from Firestore APK chunks in the background
  app.post('/api/apps/warm-cache', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const appId = String(req.body?.appId || '').trim();
    const storedFileName = path.basename(String(req.body?.storedFileName || '').trim());
    if (!/^[a-zA-Z0-9_-]+$/.test(appId) || !storedFileName || storedFileName.includes('..')) {
      res.status(400).json({ error: 'Invalid cache parameters.' });
      return;
    }
    const destPath = path.join(APKS_DIR, storedFileName);
    ensureApkCached(appId, destPath).catch(() => {});
    res.json({ ok: true });
  });

  // Direct APK streaming by stored filename (with automatic Firestore restore after Render restart)
  app.get('/api/apk/:storedFileName', async (req: Request, res: Response) => {
    const safeStored = path.basename(String(req.params.storedFileName || ''));
    if (!safeStored || safeStored.includes('..')) {
      res.status(400).json({ error: 'Invalid file name.' });
      return;
    }
    const filePath = path.join(APKS_DIR, safeStored);
    let restoredName = '';

    if (!fs.existsSync(filePath)) {
      const queryAppId = typeof req.query.appId === 'string' ? req.query.appId.trim() : '';
      const appId = /^[a-zA-Z0-9_-]+$/.test(queryAppId)
        ? queryAppId
        : extractAppIdFromStoredName(safeStored);

      if (appId) {
        const result = await ensureApkCached(appId, filePath);
        if (result.externalUrl) {
          res.redirect(302, result.externalUrl);
          return;
        }
        restoredName = result.fileName || '';
      }
    }

    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'APK ফাইলটি সার্ভারে পাওয়া যায়নি।' });
      return;
    }
    const stat = fs.statSync(filePath);
    const requestedName =
      typeof req.query.name === 'string' && req.query.name.trim()
        ? sanitizeFileName(req.query.name.trim())
        : restoredName
        ? sanitizeFileName(restoredName)
        : sanitizeFileName(safeStored);
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${requestedName}"`);
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  });

  app.delete('/api/apk/:storedFileName', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const safeStored = path.basename(String(req.params.storedFileName || ''));
    if (!safeStored || safeStored.includes('..')) {
      res.status(400).json({ error: 'Invalid file name.' });
      return;
    }
    const filePath = path.join(APKS_DIR, safeStored);
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore cleanup failure
      }
    }
    res.json({ ok: true });
  });

  // Single app detail
  app.get('/api/apps/:id', (req: Request, res: Response) => {
    const db = readDb();
    const found = db.apps.find((item) => item.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'এই অ্যাপটি পাওয়া যায়নি।' });
      return;
    }
    res.json({ app: stripPrivateAppFields(found) });
  });

  // Download URL resolver
  app.get('/api/apps/:id/download-url', (req: Request, res: Response) => {
    const db = readDb();
    const found = db.apps.find((item) => item.id === req.params.id);
    if (!found) {
      res.status(404).json({ error: 'ডাউনলোড লিংক পাওয়া যায়নি।' });
      return;
    }
    res.json({ url: `/api/apps/${found.id}/download`, fileName: found.fileName || `${found.name}.apk` });
  });

  // Actual APK file download with Content-Length + Firestore fallback + download counter
  app.get('/api/apps/:id/download', async (req: Request, res: Response) => {
    const rawId = String(req.params.id || '').trim();
    const safeAppId = /^[a-zA-Z0-9_-]+$/.test(rawId) ? rawId : '';
    const db = readDb();
    const idx = db.apps.findIndex((item) => item.id === rawId);
    const found = idx >= 0 ? db.apps[idx] : undefined;

    let servePath = found?.apkPath && fs.existsSync(found.apkPath) ? found.apkPath : '';
    let serveFileName = found?.fileName || (found?.name ? `${found.name}.apk` : 'app.apk');

    if (!servePath && safeAppId) {
      const cachedPath = path.join(APKS_DIR, `${safeAppId}-cached.apk`);
      const restored = await ensureApkCached(safeAppId, cachedPath);
      if (restored.externalUrl) {
        res.redirect(302, restored.externalUrl);
        return;
      }
      if (fs.existsSync(cachedPath)) {
        servePath = cachedPath;
        if (restored.fileName) {
          serveFileName = restored.fileName;
        }
      }
    }

    if (!servePath || !fs.existsSync(servePath)) {
      res.status(404).json({ error: 'APK ফাইলটি সার্ভারে পাওয়া যায়নি।' });
      return;
    }

    if (req.method !== 'HEAD' && found && idx >= 0) {
      db.apps[idx] = { ...found, downloads: (found.downloads || 0) + 1 };
      writeDb(db);
    }

    const stat = fs.statSync(servePath);
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${sanitizeFileName(serveFileName)}"`
    );
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    fs.createReadStream(servePath).pipe(res);
  });

  // App reviews
  app.get('/api/apps/:id/reviews', (req: Request, res: Response) => {
    const db = readDb();
    const reviews = db.reviews
      .filter((r) => r.appId === req.params.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json({ reviews });
  });

  app.post('/api/apps/:id/reviews', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'রিভিউ দিতে আগে Google দিয়ে Sign in করো।' });
      return;
    }
    const db = readDb();
    const appExists = db.apps.some((item) => item.id === req.params.id);
    if (!appExists) {
      res.status(404).json({ error: 'অ্যাপটি পাওয়া যায়নি।' });
      return;
    }
    const { rating, comment } = req.body || {};
    const safeRating = Math.max(1, Math.min(5, Math.round(Number(rating) || 5)));
    const safeComment = String(comment || '').trim();
    if (!safeComment) {
      res.status(400).json({ error: 'রিভিউ লিখতে হবে।' });
      return;
    }

    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      appId: req.params.id,
      userId: user.userId,
      userName: user.name,
      rating: safeRating,
      comment: safeComment.slice(0, 1000),
      createdAt: new Date().toISOString(),
    };
    db.reviews.unshift(review);
    writeDb(db);
    res.json({ review });
  });

  // Admin overview
  app.get('/api/admin/overview', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access-এর জন্য Google দিয়ে Sign in করো।' });
      return;
    }
    const db = readDb();
    const publishedApps = db.apps.filter((a) => a.status === 'public').length;
    const hiddenApps = db.apps.length - publishedApps;
    const totalDownloads = db.apps.reduce((sum, a) => sum + (a.downloads || 0), 0);
    const gh = db.github || defaultGitHubConfig();

    res.json({
      stats: {
        totalApps: db.apps.length,
        publishedApps,
        hiddenApps,
        totalDownloads,
        totalReviews: db.reviews.length,
      },
      apps: db.apps
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .map(stripPrivateAppFields),
      reviews: db.reviews
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      github: {
        ...gh,
        gitConnected: isGitConnected(),
      },
    });
  });

  // Admin edit app / toggle visibility
  app.put('/api/admin/apps/:id', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const db = readDb();
    const idx = db.apps.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'অ্যাপটি পাওয়া যায়নি।' });
      return;
    }

    const current = db.apps[idx];
    const body = req.body || {};
    const nextStatus =
      body.status === 'hidden' ? 'hidden' : body.status === 'public' ? 'public' : current.status;

    db.apps[idx] = {
      ...current,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 70) : current.name,
      description:
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim().slice(0, 500)
          : current.description,
      category: typeof body.category === 'string' && body.category.trim() ? body.category.trim() : current.category,
      version: typeof body.version === 'string' && body.version.trim() ? body.version.trim() : current.version,
      developer: typeof body.developer === 'string' ? body.developer.trim() : current.developer,
      packageName: typeof body.packageName === 'string' ? body.packageName.trim() : current.packageName,
      minSdk: typeof body.minSdk === 'string' ? body.minSdk.trim() : current.minSdk,
      status: nextStatus,
    };
    writeDb(db);
    res.json({ app: stripPrivateAppFields(db.apps[idx]) });
  });

  // Admin delete app
  app.delete('/api/admin/apps/:id', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const db = readDb();
    const target = db.apps.find((a) => a.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'অ্যাপটি পাওয়া যায়নি।' });
      return;
    }

    if (target.apkPath && fs.existsSync(target.apkPath)) {
      try {
        fs.unlinkSync(target.apkPath);
      } catch {
        // ignore cleanup failure
      }
    }

    db.apps = db.apps.filter((a) => a.id !== req.params.id);
    db.reviews = db.reviews.filter((r) => r.appId !== req.params.id);
    writeDb(db);
    res.json({ ok: true });
  });

  // Admin delete review
  app.delete('/api/admin/reviews/:id', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const db = readDb();
    db.reviews = db.reviews.filter((r) => r.id !== req.params.id);
    writeDb(db);
    res.json({ ok: true });
  });

  // Admin save GitHub auto-sync config
  app.put('/api/admin/github/config', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const { repoUrl, branch, webhookSecret } = req.body || {};
    const cleanBranch = String(branch || 'main').trim() || 'main';
    const db = readDb();
    db.github = {
      ...(db.github || defaultGitHubConfig()),
      repoUrl: String(repoUrl || '').trim().slice(0, 300),
      branch: /^[a-zA-Z0-9._/-]+$/.test(cleanBranch) ? cleanBranch : 'main',
      webhookSecret: String(webhookSecret || '').trim().slice(0, 128),
    };
    writeDb(db);
    res.json({
      github: {
        ...db.github,
        gitConnected: isGitConnected(),
      },
    });
  });

  // Admin manual trigger sync from GitHub
  app.post('/api/admin/github/sync', async (req: Request, res: Response) => {
    const user = await getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const db = readDb();
    const branch = db.github?.branch || 'main';
    const result = await runGitHubSync(branch);
    const updatedDb = readDb();
    res.status(result.ok ? 200 : 500).json({
      ok: result.ok,
      status: result.status,
      github: {
        ...(updatedDb.github || defaultGitHubConfig()),
        gitConnected: isGitConnected(),
      },
    });
  });

  // GitHub Push Webhook endpoint (verifies HMAC-SHA256 signature if secret is configured)
  app.post('/api/github/webhook', async (req: RawBodyRequest, res: Response) => {
    const db = readDb();
    const gh = db.github || defaultGitHubConfig();
    const secret = gh.webhookSecret || process.env.GITHUB_WEBHOOK_SECRET || '';
    const sig = String(req.header('x-hub-signature-256') || '');

    if (secret && !verifyGitHubSignature(req.rawBody, sig, secret)) {
      res.status(401).json({ error: 'Invalid GitHub webhook signature.' });
      return;
    }

    const eventType = String(req.header('x-github-event') || 'push');
    if (eventType === 'ping') {
      res.json({ ok: true, status: 'Webhook ping verified.' });
      return;
    }

    const payload = req.body || {};
    const targetBranch = gh.branch || 'main';
    const ref = String(payload.ref || '');
    if (ref && ref !== `refs/heads/${targetBranch}`) {
      res.json({ ok: true, skipped: true, reason: `Ignored push to ${ref} (watching ${targetBranch}).` });
      return;
    }

    const commitMsg = String(payload.head_commit?.message || payload.pusher?.name || 'GitHub push');
    const result = await runGitHubSync(targetBranch, commitMsg);
    res.status(result.ok ? 200 : 500).json({ ok: result.ok, status: result.status });
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    // Dynamic OG meta tags for real share links (/app/:id) in dev mode
    app.get('/app/:id', async (req: Request, res: Response, next) => {
      try {
        const db = readDb();
        const found: ShareMetaApp | null =
          db.apps.find((item) => item.id === req.params.id) ||
          (await fetchPublicAppMetaFromFirestore(String(req.params.id || '')));
        let template = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        if (found) {
          const origin = `${req.protocol}://${req.get('host')}`;
          template = injectAppMetaTags(template, found, origin);
        }
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        next(e);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/app/:id', async (req: Request, res: Response) => {
      const db = readDb();
      const found: ShareMetaApp | null =
        db.apps.find((item) => item.id === req.params.id) ||
        (await fetchPublicAppMetaFromFirestore(String(req.params.id || '')));
      let html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf-8');
      if (found) {
        const origin = `${req.protocol}://${req.get('host')}`;
        html = injectAppMetaTags(html, found, origin);
      }
      res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
    });
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AppNest server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
