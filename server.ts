import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const UPLOADS_DIR = path.resolve(__dirname, 'uploads');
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

interface DatabaseSchema {
  apps: AppRecord[];
  reviews: ReviewRecord[];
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

function getRequestUser(req: Request) {
  const userId = String(req.header('x-user-id') || '').trim();
  const userName = String(req.header('x-user-name') || '').trim();
  const userEmail = String(req.header('x-user-email') || '').trim();
  if (!userId) return null;
  return {
    userId,
    name: userName || userEmail || 'Creator',
    email: userEmail,
  };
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

function injectAppMetaTags(html: string, app: AppRecord, origin: string): string {
  const title = escapeHtml(`${app.name} (v${app.version}) — AppNest`);
  const description = escapeHtml(app.description.replace(/\s+/g, ' ').slice(0, 160));
  const imageTag = app.iconUrl
    ? `<meta property="og:image" content="${escapeHtml(app.iconUrl.startsWith('http') ? app.iconUrl : origin + app.iconUrl)}" />`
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

async function startServer() {
  ensureDirectories();
  readDb();

  const app = express();
  app.use(express.json({ limit: '10mb' }));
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
  app.post('/api/apps/upload-image', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Sign in করো।' });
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
  app.post('/api/apps/upload-chunk', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Sign in করো।' });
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
  app.post('/api/apps/finalize-upload', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'অনুগ্রহ করে আগে Sign in করো।' });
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

      res.json({ app: stripPrivateAppFields(newApp) });
    } catch {
      res.status(500).json({ error: 'APK ফাইল সংরক্ষণ করা যায়নি। আবার চেষ্টা করো।' });
    }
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

  // Actual APK file download with Content-Length + download counter
  app.get('/api/apps/:id/download', (req: Request, res: Response) => {
    const db = readDb();
    const idx = db.apps.findIndex((item) => item.id === req.params.id);
    const found = idx >= 0 ? db.apps[idx] : undefined;
    if (!found || !found.apkPath || !fs.existsSync(found.apkPath)) {
      res.status(404).json({ error: 'APK ফাইলটি সার্ভারে পাওয়া যায়নি।' });
      return;
    }

    db.apps[idx] = { ...found, downloads: (found.downloads || 0) + 1 };
    writeDb(db);

    const stat = fs.statSync(found.apkPath);
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${sanitizeFileName(found.fileName || `${found.name}.apk`)}"`
    );
    fs.createReadStream(found.apkPath).pipe(res);
  });

  // App reviews
  app.get('/api/apps/:id/reviews', (req: Request, res: Response) => {
    const db = readDb();
    const reviews = db.reviews
      .filter((r) => r.appId === req.params.id)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json({ reviews });
  });

  app.post('/api/apps/:id/reviews', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'রিভিউ দিতে আগে Sign in করো।' });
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
  app.get('/api/admin/overview', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access-এর জন্য Sign in করো।' });
      return;
    }
    const db = readDb();
    const publishedApps = db.apps.filter((a) => a.status === 'public').length;
    const hiddenApps = db.apps.length - publishedApps;
    res.json({
      stats: {
        totalApps: db.apps.length,
        publishedApps,
        hiddenApps,
        totalReviews: db.reviews.length,
      },
      apps: db.apps
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .map(stripPrivateAppFields),
      reviews: db.reviews
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    });
  });

  // Admin toggle app visibility
  app.put('/api/admin/apps/:id', (req: Request, res: Response) => {
    const user = getRequestUser(req);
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
    const nextStatus = req.body?.status === 'hidden' ? 'hidden' : 'public';
    db.apps[idx] = {
      ...db.apps[idx],
      status: nextStatus,
    };
    writeDb(db);
    res.json({ app: stripPrivateAppFields(db.apps[idx]) });
  });

  // Admin delete app
  app.delete('/api/admin/apps/:id', (req: Request, res: Response) => {
    const user = getRequestUser(req);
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
  app.delete('/api/admin/reviews/:id', (req: Request, res: Response) => {
    const user = getRequestUser(req);
    if (!user) {
      res.status(401).json({ error: 'Admin access পাওয়া যায়নি।' });
      return;
    }
    const db = readDb();
    db.reviews = db.reviews.filter((r) => r.id !== req.params.id);
    writeDb(db);
    res.json({ ok: true });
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
        const found = db.apps.find((item) => item.id === req.params.id);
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
    app.get('/app/:id', (req: Request, res: Response) => {
      const db = readDb();
      const found = db.apps.find((item) => item.id === req.params.id);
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
