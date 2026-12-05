import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Copy,
  Earth,
  Gamepad2,
  Link2,
  LoaderCircle,
  LogIn,
  LogOut,
  Menu,
  Plus,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  X,
  Zap,
} from 'lucide-react';
import { apiDelete, apiGet, apiPost, apiPut, getStoredUser, setStoredUser } from './api';
import { parseApkBytes } from './apkParser';
import { AdminOverview, AppItem, CATEGORIES, PublishFormState, ReviewItem, UserSession } from './types';

const CHUNK_SIZE = 384 * 1024;
const MAX_APK_BYTES = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_SCREENSHOTS = 8;

type ViewTab = 'home' | 'publish' | 'mine' | 'admin';

interface LightboxState {
  images: { url: string; label: string }[];
  index: number;
}

interface BufferedFile {
  name: string;
  type: string;
  size: number;
  bytes: Uint8Array;
  previewUrl?: string;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(''));
}

async function readFileBytesSafely(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    try {
      const buf = await file.arrayBuffer();
      return new Uint8Array(buf);
    } catch {
      // Fallback to FileReader for Android content:// URIs
    }
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error(`${file.name} ফাইলটি পড়া যায়নি। অনুগ্রহ করে আবার সিলেক্ট করুন।`));
      }
    };
    reader.onerror = () => {
      reject(new Error(`${file.name} ফাইলটি পড়া যায়নি। অনুগ্রহ করে আবার সিলেক্ট করুন।`));
    };
    reader.readAsArrayBuffer(file);
  });
}

function normalizeImageMime(file: File): string {
  if (file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp') {
    return file.type;
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) {
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.max(1, Math.ceil(size / 1024))} KB`;
}

async function copyTextUniversally(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const copied = document.execCommand('copy');
    textarea.remove();
    return copied;
  } catch {
    return false;
  }
}

export default function App() {
  const [apps, setApps] = useState<AppItem[]>([]);
  const [selectedApp, setSelectedApp] = useState<AppItem | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [user, setUser] = useState<UserSession | null>(() => getStoredUser());
  const [view, setView] = useState<ViewTab>('home');
  const [adminData, setAdminData] = useState<AdminOverview | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [category, setCategory] = useState<string>('All apps');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingApps, setLoadingApps] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [parsingApk, setParsingApk] = useState(false);
  const [apkAutoSummary, setApkAutoSummary] = useState('');

  // Buffered files in memory so Android Storage Access Framework permissions never expire
  const [apkData, setApkData] = useState<BufferedFile | null>(null);
  const [iconData, setIconData] = useState<BufferedFile | null>(null);
  const [screenshotData, setScreenshotData] = useState<BufferedFile[]>([]);

  const [toast, setToast] = useState('');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [pendingAction, setPendingAction] = useState<'admin' | 'publish' | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);

  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadPercent, setDownloadPercent] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [downloadTotalBytes, setDownloadTotalBytes] = useState(0);
  const downloadAbortRef = useRef<AbortController | null>(null);

  const [form, setForm] = useState<PublishFormState>({
    name: '',
    description: '',
    category: 'Games',
    version: '1.0.0',
    size: '',
    developer: '',
    packageName: '',
    minSdk: '',
  });

  const [reviewComment, setReviewComment] = useState('');
  const [reviewRating, setReviewRating] = useState(5);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 5500);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!lightbox) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightbox(null);
      } else if (e.key === 'ArrowRight') {
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null
        );
      } else if (e.key === 'ArrowLeft') {
        setLightbox((prev) =>
          prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightbox]);

  function clearBufferedMedia() {
    if (iconData?.previewUrl) URL.revokeObjectURL(iconData.previewUrl);
    for (const s of screenshotData) {
      if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
    }
    setIconData(null);
    setScreenshotData([]);
  }

  function resetDownloadState() {
    if (downloadAbortRef.current) {
      downloadAbortRef.current.abort();
      downloadAbortRef.current = null;
    }
    setIsDownloading(false);
    setDownloadPercent(0);
    setDownloadedBytes(0);
    setDownloadTotalBytes(0);
  }

  async function loadPublicApps() {
    try {
      const data = await apiGet<{ apps: AppItem[] }>('/api/apps');
      setApps(data.apps || []);
    } catch {
      setToast('অ্যাপ লোড করা যায়নি। আবার চেষ্টা করো।');
    } finally {
      setLoadingApps(false);
    }
  }

  async function openAdminDashboard() {
    if (!getStoredUser()) {
      setPendingAction('admin');
      setAuthModalOpen(true);
      return;
    }
    setAdminLoading(true);
    setAdminError('');
    try {
      const data = await apiGet<AdminOverview>('/api/admin/overview');
      setAdminData(data);
      setView('admin');
      setSelectedApp(null);
      window.history.pushState({}, '', '/admin');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Admin access পাওয়া যায়নি।';
      setAdminError(message);
      setToast(message);
    } finally {
      setAdminLoading(false);
    }
  }

  async function syncFromLocation() {
    const pathname = window.location.pathname;
    const hash = window.location.hash;

    const pathMatch = pathname.match(/^\/app\/([^/]+)/) || hash.match(/^#\/app\/([^/]+)/);
    if (pathMatch) {
      const appId = decodeURIComponent(pathMatch[1]);
      resetDownloadState();
      try {
        const appRes = await apiGet<{ app: AppItem }>(`/api/apps/${appId}`);
        if (appRes.app) {
          setSelectedApp(appRes.app);
          document.title = `${appRes.app.name} — AppNest`;
          const revRes = await apiGet<{ reviews: ReviewItem[] }>(`/api/apps/${appId}/reviews`);
          setReviews(revRes.reviews || []);
        }
      } catch {
        setToast('এই অ্যাপটি পাওয়া যায়নি।');
      }
      return;
    }

    document.title = 'AppNest — Publish, Share & Discover Apps';
    setSelectedApp(null);
    resetDownloadState();

    if (pathname === '/admin' || hash === '#/admin') {
      await openAdminDashboard();
    } else if (pathname === '/publish' || hash === '#/publish') {
      setView('publish');
    } else if (pathname === '/mine' || hash === '#/mine') {
      setView('mine');
    } else {
      setView('home');
    }
  }

  useEffect(() => {
    loadPublicApps();
    syncFromLocation();
    const onPopOrHash = () => {
      syncFromLocation();
    };
    window.addEventListener('popstate', onPopOrHash);
    window.addEventListener('hashchange', onPopOrHash);
    return () => {
      window.removeEventListener('popstate', onPopOrHash);
      window.removeEventListener('hashchange', onPopOrHash);
    };
  }, []);

  const filteredApps = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return apps.filter((item) => {
      const matchesCat = category === 'All apps' || item.category === category;
      const matchesQuery = `${item.name} ${item.description} ${item.developer} ${item.packageName || ''}`
        .toLowerCase()
        .includes(q);
      return matchesCat && matchesQuery;
    });
  }, [apps, category, searchQuery]);

  const myApps = useMemo(() => {
    if (!user) return [];
    return apps.filter((item) => item.ownerId === user.userId);
  }, [apps, user]);

  async function openAppDetail(app: AppItem) {
    resetDownloadState();
    setSelectedApp(app);
    setView('home');
    document.title = `${app.name} — AppNest`;
    window.history.pushState({}, '', `/app/${app.id}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try {
      const res = await apiGet<{ reviews: ReviewItem[] }>(`/api/apps/${app.id}/reviews`);
      setReviews(res.reviews || []);
    } catch {
      setReviews([]);
    }
  }

  function goHome() {
    resetDownloadState();
    window.history.pushState({}, '', '/');
    document.title = 'AppNest — Publish, Share & Discover Apps';
    setSelectedApp(null);
    setView('home');
    setMobileNavOpen(false);
  }

  function navigateTo(nextView: ViewTab) {
    resetDownloadState();
    setSelectedApp(null);
    setView(nextView);
    setMobileNavOpen(false);
    document.title = 'AppNest — Publish, Share & Discover Apps';
    if (nextView === 'publish') {
      window.history.pushState({}, '', '/publish');
    } else if (nextView === 'mine') {
      window.history.pushState({}, '', '/mine');
    } else if (nextView === 'home') {
      window.history.pushState({}, '', '/');
    }
  }

  function handleSignInSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = authName.trim() || 'Creator';
    const cleanEmail = authEmail.trim() || 'creator@appnest.app';
    const session: UserSession = {
      userId: `user-${cleanEmail.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      name: cleanName,
      email: cleanEmail,
    };
    setStoredUser(session);
    setUser(session);
    setAuthModalOpen(false);
    setAuthName('');
    setAuthEmail('');
    setToast(`স্বাগতম, ${session.name}!`);

    if (pendingAction === 'admin') {
      setPendingAction(null);
      openAdminDashboard();
    } else if (pendingAction === 'publish') {
      setPendingAction(null);
      setTimeout(() => {
        publishNow();
      }, 100);
    }
  }

  function handleQuickDemoSignIn() {
    const session: UserSession = {
      userId: 'user-creator-appnest',
      name: 'AppNest Creator',
      email: 'creator@appnest.app',
    };
    setStoredUser(session);
    setUser(session);
    setAuthModalOpen(false);
    setToast(`স্বাগতম, ${session.name}!`);
    if (pendingAction === 'admin') {
      setPendingAction(null);
      openAdminDashboard();
    } else if (pendingAction === 'publish') {
      setPendingAction(null);
      setTimeout(() => {
        publishNow();
      }, 100);
    }
  }

  function handleSignOut() {
    setStoredUser(null);
    setUser(null);
    setAdminData(null);
    goHome();
    setToast('তুমি Sign out করেছ।');
  }

  async function handleApkChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0] || null;
    if (!file) {
      setApkData(null);
      setApkAutoSummary('');
      return;
    }
    if (!file.name.toLowerCase().endsWith('.apk')) {
      setToast('শুধু .apk ফাইল সিলেক্ট করা যাবে।');
      input.value = '';
      return;
    }
    if (file.size > MAX_APK_BYTES) {
      setToast('APK ফাইল সর্বোচ্চ ৮০ MB হতে পারবে।');
      input.value = '';
      return;
    }

    setParsingApk(true);
    setApkAutoSummary('');

    try {
      // Read bytes IMMEDIATELY while Android file permission is active
      const bytes = await readFileBytesSafely(file);
      const bufferedApk: BufferedFile = {
        name: file.name,
        type: 'application/vnd.android.package-archive',
        size: bytes.byteLength,
        bytes,
      };
      setApkData(bufferedApk);

      const parsed = await parseApkBytes(bytes, file.name, bytes.byteLength);
      setForm((prev) => ({
        ...prev,
        name: parsed.appName || prev.name,
        version: parsed.versionName || prev.version || '1.0.0',
        size: parsed.formattedSize,
        packageName: parsed.packageName,
        minSdk: parsed.minSdk,
        developer: prev.developer || getStoredUser()?.name || '',
        description:
          prev.description ||
          `${parsed.appName} (v${parsed.versionName})${parsed.packageName ? ` · Package: ${parsed.packageName}` : ''}`,
      }));

      if (parsed.iconBytes && !iconData) {
        const iconBlob = new Blob([parsed.iconBytes.slice().buffer], { type: parsed.iconMime });
        setIconData({
          name: parsed.iconName,
          type: parsed.iconMime,
          size: parsed.iconBytes.byteLength,
          bytes: parsed.iconBytes,
          previewUrl: URL.createObjectURL(iconBlob),
        });
      }

      const parts = [
        parsed.appName,
        `v${parsed.versionName}`,
        parsed.formattedSize,
        parsed.packageName,
        parsed.iconBytes ? 'Icon extracted' : '',
      ].filter(Boolean);
      setApkAutoSummary(parts.join(' · '));
      setToast('APK থেকে অ্যাপের সব তথ্য অটো অ্যাড হয়েছে!');
    } catch (err) {
      setApkData(null);
      setToast(err instanceof Error ? err.message : 'APK ফাইলটি পড়া যায়নি। আবার সিলেক্ট করুন।');
    } finally {
      setParsingApk(false);
      input.value = '';
    }
  }

  async function handleIconChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0] || null;
    if (!file) return;
    try {
      const mime = normalizeImageMime(file);
      const bytes = await readFileBytesSafely(file);
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        setToast(`${file.name}: ছবির সাইজ ৪ MB-এর বেশি।`);
        return;
      }
      if (iconData?.previewUrl) URL.revokeObjectURL(iconData.previewUrl);
      const previewUrl = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime }));
      setIconData({
        name: file.name,
        type: mime,
        size: bytes.byteLength,
        bytes,
        previewUrl,
      });
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'লোগো ছবি পড়া যায়নি। আবার সিলেক্ট করুন।');
    } finally {
      input.value = '';
    }
  }

  async function handleScreenshotsChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const files = Array.from(input.files || []);
    if (!files.length) return;

    const remainingSlots = MAX_SCREENSHOTS - screenshotData.length;
    if (remainingSlots <= 0) {
      setToast('সর্বোচ্চ ৮টি স্ক্রিনশট যোগ করা যাবে।');
      input.value = '';
      return;
    }

    const added: BufferedFile[] = [];
    for (const file of files.slice(0, remainingSlots)) {
      try {
        const mime = normalizeImageMime(file);
        const bytes = await readFileBytesSafely(file);
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          setToast(`${file.name}: ছবির সাইজ ৪ MB-এর বেশি।`);
          continue;
        }
        const previewUrl = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime }));
        added.push({
          name: file.name,
          type: mime,
          size: bytes.byteLength,
          bytes,
          previewUrl,
        });
      } catch (err) {
        setToast(err instanceof Error ? err.message : `${file.name} পড়া যায়নি।`);
      }
    }

    if (added.length) {
      setScreenshotData((prev) => [...prev, ...added].slice(0, MAX_SCREENSHOTS));
    }
    input.value = '';
  }

  async function uploadMediaBytes(file: BufferedFile, kind: 'icon' | 'screenshot', uploadId: string): Promise<string> {
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error(`${file.name}: ছবির সাইজ ৪ MB-এর বেশি।`);
    }
    const content = uint8ToBase64(file.bytes);
    const data = await apiPost<{ path: string }>('/api/apps/upload-image', {
      uploadId,
      kind,
      contentType: file.type,
      content,
    });
    return data.path;
  }

  async function publishNow() {
    const activeUser = getStoredUser();
    if (!activeUser) {
      setPendingAction('publish');
      setAuthModalOpen(true);
      return;
    }
    if (!form.name.trim() || !form.description.trim() || !apkData) {
      setToast('অ্যাপের নাম, বিবরণ এবং APK ফাইল দিতে হবে।');
      return;
    }

    const uploadId =
      typeof window.crypto !== 'undefined' && typeof window.crypto.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const totalChunks = Math.max(1, Math.ceil(apkData.bytes.byteLength / CHUNK_SIZE));

    try {
      setSubmitting(true);
      setUploadProgress(0);

      let iconPath = '';
      const screenshotPaths: string[] = [];

      if (iconData) {
        iconPath = await uploadMediaBytes(iconData, 'icon', uploadId);
      }

      for (const shot of screenshotData.slice(0, MAX_SCREENSHOTS)) {
        screenshotPaths.push(await uploadMediaBytes(shot, 'screenshot', uploadId));
      }

      for (let i = 0; i < totalChunks; i++) {
        const slice = apkData.bytes.subarray(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, apkData.bytes.byteLength));
        const content = uint8ToBase64(slice);
        await apiPost('/api/apps/upload-chunk', {
          uploadId,
          index: i,
          totalChunks,
          content,
        });
        setUploadProgress(Math.round(((i + 1) / totalChunks) * 90));
      }

      const res = await apiPost<{ app: AppItem }>('/api/apps/finalize-upload', {
        uploadId,
        totalChunks,
        fileName: apkData.name,
        fileSize: apkData.size,
        name: form.name,
        description: form.description,
        category: form.category,
        version: form.version,
        size: form.size,
        iconPath,
        screenshotPaths,
        developer: form.developer || activeUser.name,
        packageName: form.packageName,
        minSdk: form.minSdk,
      });

      setUploadProgress(100);
      setApps((prev) => [res.app, ...prev]);
      setSelectedApp(res.app);
      setReviews([]);
      setView('home');
      document.title = `${res.app.name} — AppNest`;
      window.history.pushState({}, '', `/app/${res.app.id}`);
      setForm({
        name: '',
        description: '',
        category: 'Games',
        version: '1.0.0',
        size: '',
        developer: '',
        packageName: '',
        minSdk: '',
      });
      setApkData(null);
      setApkAutoSummary('');
      clearBufferedMedia();
      setToast('APK আপলোড হয়ে পাবলিশ হয়েছে! এখন রিয়েল শেয়ার লিংক কপি করে পাঠাতে পারো।');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'APK আপলোড করা যায়নি। আবার চেষ্টা করো।');
    } finally {
      setSubmitting(false);
      setTimeout(() => setUploadProgress(0), 1800);
    }
  }

  async function handlePublishSubmit(e: React.FormEvent) {
    e.preventDefault();
    await publishNow();
  }

  async function handleDownloadApp(app: AppItem) {
    if (isDownloading) return;

    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setIsDownloading(true);
    setDownloadPercent(0);
    setDownloadedBytes(0);
    setDownloadTotalBytes(app.fileSize || 0);

    try {
      const meta = await apiGet<{ url?: string; fileName?: string }>(`/api/apps/${app.id}/download-url`);
      const downloadUrl = meta.url || `/api/apps/${app.id}/download`;
      const fileName = meta.fileName || app.fileName || `${app.name}.apk`;

      const response = await fetch(downloadUrl, { signal: controller.signal });
      if (!response.ok) {
        throw new Error('ডাউনলোড শুরু করা যায়নি।');
      }

      const contentLength = Number(response.headers.get('Content-Length') || 0);
      const total = contentLength || app.fileSize || 0;
      setDownloadTotalBytes(total);

      const reader = response.body?.getReader();
      let blob: Blob;

      if (reader) {
        const chunks: BlobPart[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            setDownloadedBytes(received);
            if (total > 0) {
              setDownloadPercent(Math.min(99, Math.round((received / total) * 100)));
            } else {
              setDownloadPercent((prev) => Math.min(95, prev + 8));
            }
          }
        }
        blob = new Blob(chunks, { type: 'application/vnd.android.package-archive' });
      } else {
        blob = await response.blob();
        setDownloadedBytes(blob.size);
      }

      setDownloadPercent(100);
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = fileName;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);

      setSelectedApp((prev) => (prev ? { ...prev, downloads: (prev.downloads || 0) + 1 } : prev));
      setApps((prev) =>
        prev.map((item) => (item.id === app.id ? { ...item, downloads: (item.downloads || 0) + 1 } : item))
      );

      setToast(`${app.name} ডাউনলোড সম্পন্ন হয়েছে!`);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setToast('ডাউনলোড বাতিল করা হয়েছে।');
      } else {
        setToast(err instanceof Error ? err.message : 'ডাউনলোড করা যায়নি।');
      }
    } finally {
      downloadAbortRef.current = null;
      setTimeout(() => {
        setIsDownloading(false);
        setDownloadPercent(0);
      }, 450);
    }
  }

  async function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedApp) return;
    if (!user) {
      setAuthModalOpen(true);
      return;
    }
    if (!reviewComment.trim()) return;

    try {
      setSubmitting(true);
      const data = await apiPost<{ review: ReviewItem }>(`/api/apps/${selectedApp.id}/reviews`, {
        rating: reviewRating,
        comment: reviewComment,
      });
      setReviews((prev) => [data.review, ...prev]);
      setReviewComment('');
      setToast('তোমার রিভিউ যোগ হয়েছে।');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'রিভিউ যোগ করা যায়নি।');
    } finally {
      setSubmitting(false);
    }
  }

  function getRealShareUrl(app: AppItem): string {
    return `${window.location.origin}/app/${app.id}`;
  }

  async function handleCopyShareLink() {
    if (!selectedApp) return;
    const shareUrl = getRealShareUrl(selectedApp);
    const copied = await copyTextUniversally(shareUrl);
    if (copied) {
      setCopiedLink(true);
      setToast(`রিয়েল শেয়ার লিংক কপি হয়েছে: ${shareUrl}`);
      setTimeout(() => setCopiedLink(false), 2500);
    } else {
      setToast(shareUrl);
    }
  }

  async function handleToggleAppVisibility(app: AppItem) {
    const nextStatus = app.status === 'public' ? 'hidden' : 'public';
    try {
      const data = await apiPut<{ app: AppItem }>(`/api/admin/apps/${app.id}`, {
        ...app,
        status: nextStatus,
      });
      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              stats: {
                ...prev.stats,
                publishedApps: prev.apps.filter((a) => (a.id === app.id ? data.app.status : a.status) === 'public')
                  .length,
                hiddenApps: prev.apps.filter((a) => (a.id === app.id ? data.app.status : a.status) === 'hidden')
                  .length,
              },
              apps: prev.apps.map((item) => (item.id === app.id ? data.app : item)),
            }
          : prev
      );
      await loadPublicApps();
      setToast('অ্যাপের পরিবর্তন সংরক্ষণ হয়েছে।');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'পরিবর্তন করা যায়নি।');
    }
  }

  async function handleDeleteApp(appId: string) {
    if (!window.confirm('এই অ্যাপটি এবং তার আপলোড করা ফাইল মুছে ফেলবে?')) return;
    try {
      await apiDelete(`/api/admin/apps/${appId}`);
      setAdminData((prev) => {
        if (!prev) return prev;
        const remainingApps = prev.apps.filter((a) => a.id !== appId);
        const remainingReviews = prev.reviews.filter((r) => r.appId !== appId);
        const publishedApps = remainingApps.filter((a) => a.status === 'public').length;
        return {
          stats: {
            totalApps: remainingApps.length,
            publishedApps,
            hiddenApps: remainingApps.length - publishedApps,
            totalReviews: remainingReviews.length,
          },
          apps: remainingApps,
          reviews: remainingReviews,
        };
      });
      setApps((prev) => prev.filter((a) => a.id !== appId));
      setToast('অ্যাপ মুছে ফেলা হয়েছে।');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'অ্যাপ মুছতে পারিনি।');
    }
  }

  async function handleDeleteReview(reviewId: string) {
    if (!window.confirm('এই রিভিউটি মুছে ফেলবে?')) return;
    try {
      await apiDelete(`/api/admin/reviews/${reviewId}`);
      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              stats: {
                ...prev.stats,
                totalReviews: prev.reviews.length - 1,
              },
              reviews: prev.reviews.filter((r) => r.id !== reviewId),
            }
          : prev
      );
      setToast('রিভিউ মুছে ফেলা হয়েছে।');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'রিভিউ মুছতে পারিনি।');
    }
  }

  function openLogoLightbox(app: AppItem) {
    if (!app.iconUrl) return;
    setLightbox({
      images: [{ url: app.iconUrl, label: `${app.name} Logo` }],
      index: 0,
    });
  }

  function openScreenshotLightbox(app: AppItem, startIdx: number) {
    if (!app.screenshots?.length) return;
    setLightbox({
      images: app.screenshots.map((url, idx) => ({
        url,
        label: `${app.name} · Screenshot ${idx + 1}`,
      })),
      index: startIdx,
    });
  }

  const avgRating = reviews.length
    ? (reviews.reduce((sum, item) => sum + item.rating, 0) / reviews.length).toFixed(1)
    : '—';

  const ringRadius = 50;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - downloadPercent / 100);

  return (
    <div className="site-shell">
      <header className="topbar">
        <div className="nav-wrap">
          <button className="brand" onClick={goHome}>
            <span className="brand-mark">
              <Zap size={21} fill="currentColor" />
            </span>
            <span>
              App<span className="brand-blue">Nest</span>
              <small>SHARE WHAT YOU BUILD</small>
            </span>
          </button>

          <nav className="desktop-nav">
            <button className={view === 'home' && !selectedApp ? 'nav-active' : ''} onClick={goHome}>
              Explore
            </button>
            <button className={view === 'publish' ? 'nav-active' : ''} onClick={() => navigateTo('publish')}>
              Publish an app
            </button>
            {user && (
              <button className={view === 'mine' ? 'nav-active' : ''} onClick={() => navigateTo('mine')}>
                My apps
              </button>
            )}
            {user && (
              <button className={view === 'admin' ? 'nav-active' : ''} onClick={openAdminDashboard}>
                Admin
              </button>
            )}
          </nav>

          <div className="nav-actions">
            {user ? (
              <button className="profile-chip" onClick={() => navigateTo('mine')}>
                <span className="avatar">{(user.name || user.email || 'U').slice(0, 1).toUpperCase()}</span>
                <span className="profile-name">{user.name || 'My account'}</span>
              </button>
            ) : (
              <button className="sign-button" onClick={() => setAuthModalOpen(true)}>
                <LogIn size={16} /> Sign in
              </button>
            )}

            <button
              className="mobile-menu"
              onClick={() => setMobileNavOpen(!mobileNavOpen)}
              aria-label="Toggle navigation menu"
            >
              <Menu size={19} />
            </button>
          </div>
        </div>

        {mobileNavOpen && (
          <div className="mobile-nav">
            <button onClick={goHome}>Explore</button>
            <button onClick={() => navigateTo('publish')}>Publish an app</button>
            {user && <button onClick={() => navigateTo('mine')}>My apps</button>}
            {user && (
              <button
                onClick={() => {
                  setMobileNavOpen(false);
                  openAdminDashboard();
                }}
              >
                Admin
              </button>
            )}
          </div>
        )}
      </header>

      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button onClick={() => setToast('')} aria-label="Dismiss notification">
            <X size={16} />
          </button>
        </div>
      )}

      {lightbox && (
        <div className="lightbox-backdrop" onClick={() => setLightbox(null)} role="dialog" aria-modal="true">
          <button
            type="button"
            className="lightbox-close"
            onClick={() => setLightbox(null)}
            aria-label="Close image preview"
          >
            <X size={22} />
          </button>

          <div className="lightbox-stage" onClick={(e) => e.stopPropagation()}>
            {lightbox.images.length > 1 && (
              <button
                type="button"
                className="lightbox-nav lightbox-prev"
                onClick={() =>
                  setLightbox((prev) =>
                    prev ? { ...prev, index: (prev.index - 1 + prev.images.length) % prev.images.length } : null
                  )
                }
                aria-label="Previous image"
              >
                <ChevronLeft size={24} />
              </button>
            )}

            <img
              src={lightbox.images[lightbox.index].url}
              alt={lightbox.images[lightbox.index].label}
              className="lightbox-img"
              referrerPolicy="no-referrer"
            />

            {lightbox.images.length > 1 && (
              <button
                type="button"
                className="lightbox-nav lightbox-next"
                onClick={() =>
                  setLightbox((prev) =>
                    prev ? { ...prev, index: (prev.index + 1) % prev.images.length } : null
                  )
                }
                aria-label="Next image"
              >
                <ChevronRight size={24} />
              </button>
            )}
          </div>

          <div className="lightbox-caption" onClick={(e) => e.stopPropagation()}>
            <span>{lightbox.images[lightbox.index].label}</span>
            {lightbox.images.length > 1 && (
              <b>
                {lightbox.index + 1} / {lightbox.images.length}
              </b>
            )}
          </div>
        </div>
      )}

      {authModalOpen && (
        <div className="auth-backdrop" onClick={() => setAuthModalOpen(false)}>
          <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
            <div className="auth-modal-head">
              <div>
                <div className="eyebrow">APPNEST ACCOUNT</div>
                <h2>Sign in to AppNest</h2>
                <p>Publish APKs, manage your apps, and post community reviews.</p>
              </div>
              <button className="auth-close" onClick={() => setAuthModalOpen(false)} aria-label="Close sign in">
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSignInSubmit}>
              <label>
                Your name
                <input
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="e.g. IK Emon"
                  required
                />
              </label>
              <label>
                Email address
                <input
                  type="email"
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="you@example.com"
                  required
                />
              </label>
              <button type="submit" className="primary-btn submit-btn">
                <LogIn size={16} /> Continue
              </button>
              <button type="button" className="secondary-btn full-btn" onClick={handleQuickDemoSignIn}>
                Quick Creator Sign in
              </button>
            </form>
          </div>
        </div>
      )}

      <main className="main-wrap">
        {!selectedApp && view === 'home' && (
          <>
            <section className="hero">
              <div className="hero-copy">
                <div className="eyebrow">
                  <Earth size={14} /> THE OPEN APP DIRECTORY
                </div>
                <h1>
                  Your app.
                  <br />
                  <span>One public link.</span>
                </h1>
                <p>
                  Publish your app details, share it with everyone, and let people discover what you’ve built.
                </p>
                <div className="hero-buttons">
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={18} /> Publish your app
                  </button>
                  <button
                    className="secondary-btn"
                    onClick={() => document.getElementById('explore')?.scrollIntoView({ behavior: 'smooth' })}
                  >
                    Explore apps <ArrowDownToLine size={16} />
                  </button>
                </div>
                <div className="hero-proof">
                  <span>
                    <ShieldCheck size={15} /> Public app pages
                  </span>
                  <span>
                    <Link2 size={15} /> Shareable links
                  </span>
                </div>
              </div>

              <div className="hero-art">
                <div className="orbit orbit-one" />
                <div className="orbit orbit-two" />
                <div className="floating-card card-back">
                  <div className="mini-icon purple">
                    <Gamepad2 size={20} />
                  </div>
                  <div>
                    <b>Pixel Quest</b>
                    <small>Indie game · Android</small>
                  </div>
                  <span className="tiny-star">★ 4.9</span>
                </div>
                <div className="floating-card card-front">
                  <div className="app-symbol">
                    <CloudUpload size={31} />
                  </div>
                  <b>Your next big idea</b>
                  <small>Ready to be discovered</small>
                  <div className="fake-progress">
                    <i />
                  </div>
                  <small className="blue-small">PUBLIC · SHAREABLE</small>
                </div>
                <div className="sparkle sparkle-a">✦</div>
                <div className="sparkle sparkle-b">✧</div>
              </div>
            </section>

            <section className="stats-strip">
              <div>
                <b>{apps.length}</b>
                <span>Public apps</span>
              </div>
              <div>
                <b>Open</b>
                <span>For creators</span>
              </div>
              <div>
                <b>1 link</b>
                <span>To share anywhere</span>
              </div>
            </section>

            <section id="explore" className="explore-section">
              <div className="section-heading">
                <div>
                  <div className="eyebrow">DISCOVER SOMETHING NEW</div>
                  <h2>Explore apps</h2>
                  <p>Find useful tools, games and projects shared by creators.</p>
                </div>
                <span className="live-label">
                  <i /> PUBLIC DIRECTORY
                </span>
              </div>

              <div className="search-box">
                <Search size={19} />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search apps, tools, games..."
                />
                <kbd>⌕</kbd>
              </div>

              <div className="category-row">
                {CATEGORIES.map((item) => (
                  <button
                    key={item}
                    onClick={() => setCategory(item)}
                    className={category === item ? 'category-active' : ''}
                  >
                    {item}
                  </button>
                ))}
              </div>

              {loadingApps ? (
                <div className="loading">
                  <LoaderCircle className="spin" size={18} /> Loading public apps...
                </div>
              ) : filteredApps.length ? (
                <div className="app-grid">
                  {filteredApps.map((app) => (
                    <button key={app.id} className="app-card" onClick={() => openAppDetail(app)}>
                      <div className="app-card-top">
                        {app.iconUrl && (
                          <img
                            src={app.iconUrl}
                            alt={app.name}
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                          />
                        )}
                        <span className="app-fallback">
                          <Smartphone size={25} />
                        </span>
                        <span className="category-tag">{app.category}</span>
                      </div>
                      <div className="app-card-body">
                        <h3>{app.name}</h3>
                        <p>{app.description}</p>
                        <div className="card-meta">
                          <span>{app.developer || 'Independent creator'}</span>
                          <span>
                            <ArrowUpRight size={15} />
                          </span>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">
                    <Smartphone size={27} />
                  </div>
                  <h3>{searchQuery || category !== 'All apps' ? 'No matching apps' : 'Be the first to publish'}</h3>
                  <p>
                    {searchQuery || category !== 'All apps'
                      ? 'Try another search or category.'
                      : 'Your app could be the first one in this public directory.'}
                  </p>
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={17} /> Publish an app
                  </button>
                </div>
              )}
            </section>
          </>
        )}

        {!selectedApp && view === 'admin' && (
          <section className="form-page admin-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> Back to explore
            </button>
            <div className="form-intro">
              <div className="eyebrow">APPNEST CONTROL CENTER</div>
              <h1>Admin dashboard</h1>
              <p>Manage published apps, visibility and community reviews.</p>
            </div>

            {adminLoading && (
              <div className="loading">
                <LoaderCircle className="spin" size={18} /> Loading admin data...
              </div>
            )}
            {adminError && <p className="admin-error">{adminError}</p>}

            {adminData && (
              <>
                <div className="admin-stats">
                  <div>
                    <b>{adminData.stats.totalApps}</b>
                    <span>Total apps</span>
                  </div>
                  <div>
                    <b>{adminData.stats.publishedApps}</b>
                    <span>Published</span>
                  </div>
                  <div>
                    <b>{adminData.stats.hiddenApps}</b>
                    <span>Hidden</span>
                  </div>
                  <div>
                    <b>{adminData.stats.totalReviews}</b>
                    <span>Reviews</span>
                  </div>
                </div>

                <div className="admin-panel">
                  <div className="admin-heading">
                    <h2>App management</h2>
                    <button className="secondary-btn" onClick={openAdminDashboard}>
                      Refresh
                    </button>
                  </div>
                  {adminData.apps.length ? (
                    adminData.apps.map((app) => (
                      <div key={app.id} className="admin-row">
                        <div className="admin-row-info">
                          <b>{app.name}</b>
                          <small>
                            {app.category} · v{app.version} · {app.developer || 'Creator'}
                          </small>
                          <span className={app.status === 'public' ? 'admin-status live' : 'admin-status'}>
                            {app.status === 'public' ? 'Published' : 'Hidden'}
                          </span>
                        </div>
                        <div className="admin-actions">
                          <button className="secondary-btn" onClick={() => handleToggleAppVisibility(app)}>
                            {app.status === 'public' ? 'Hide' : 'Publish'}
                          </button>
                          <button className="danger-btn" onClick={() => handleDeleteApp(app.id)}>
                            Delete
                          </button>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="signin-hint">এখনো কোনো অ্যাপ নেই।</p>
                  )}
                </div>

                <div className="admin-panel">
                  <h2>Review moderation</h2>
                  {adminData.reviews.length ? (
                    adminData.reviews.map((rev) => (
                      <div key={rev.id} className="admin-row">
                        <div className="admin-row-info">
                          <b>
                            {rev.userName} · {'★'.repeat(rev.rating)}
                          </b>
                          <small>{rev.comment}</small>
                          <span className="signin-hint">App ID: {rev.appId}</span>
                        </div>
                        <button className="danger-btn" onClick={() => handleDeleteReview(rev.id)}>
                          Delete review
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="signin-hint">কোনো রিভিউ নেই।</p>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {!selectedApp && view === 'publish' && (
          <section className="form-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> Back to explore
            </button>
            <div className="form-intro">
              <div className="eyebrow">CREATOR STUDIO</div>
              <h1>Publish your app</h1>
              <p>Select your Android APK file — app name, version, size, package &amp; icon will auto-fill automatically.</p>
            </div>

            <form className="publish-form" onSubmit={handlePublishSubmit}>
              <div className="form-section-title">
                <span>01</span>
                <div>
                  <b>Select Android APK file</b>
                  <small>Choose the .apk file from your phone to auto-detect all app info.</small>
                </div>
              </div>

              <div className="apk-dropzone">
                <label style={{ marginBottom: 6 }}>
                  Android APK file *
                  <input
                    type="file"
                    accept=".apk,application/vnd.android.package-archive,application/octet-stream,*/*"
                    onChange={handleApkChange}
                  />
                </label>
                <p className="signin-hint" style={{ textAlign: 'left', marginTop: 4 }}>
                  {parsingApk
                    ? 'APK থেকে তথ্য পড়া হচ্ছে...'
                    : apkData
                    ? `${apkData.name} · ${formatBytes(apkData.size)} · Ready to upload`
                    : 'যেকোনো ফোনের ফাইল ম্যানেজার থেকে .apk ফাইল সিলেক্ট করুন · সর্বোচ্চ ৮০ MB'}
                </p>
              </div>

              {apkAutoSummary && (
                <div className="apk-detected-banner">
                  <Sparkles size={16} />
                  <span>
                    <strong>Auto-detected:</strong> {apkAutoSummary}
                  </span>
                </div>
              )}

              <div className="form-section-title separated">
                <span>02</span>
                <div>
                  <b>App information</b>
                  <small>Auto-filled from your APK — you can edit anything before publishing.</small>
                </div>
              </div>

              <label>
                Application name *
                <input
                  required
                  maxLength={70}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. My Awesome App"
                />
              </label>

              <label>
                Short description *
                <textarea
                  required
                  maxLength={500}
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="What does your app do?"
                />
              </label>

              <div className="form-two">
                <label>
                  Category
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    {CATEGORIES.slice(1).map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Version
                  <input
                    value={form.version}
                    onChange={(e) => setForm({ ...form, version: e.target.value })}
                    placeholder="1.0.0"
                  />
                </label>
              </div>

              <div className="form-two">
                <label>
                  App size
                  <input
                    value={form.size}
                    onChange={(e) => setForm({ ...form, size: e.target.value })}
                    placeholder="e.g. 45 MB"
                  />
                </label>

                <label>
                  Developer name
                  <input
                    value={form.developer}
                    onChange={(e) => setForm({ ...form, developer: e.target.value })}
                    placeholder="Your name or studio"
                  />
                </label>
              </div>

              <div className="form-two">
                <label>
                  Package ID
                  <input
                    value={form.packageName}
                    onChange={(e) => setForm({ ...form, packageName: e.target.value })}
                    placeholder="com.example.myapp"
                  />
                </label>

                <label>
                  Android requirement
                  <input
                    value={form.minSdk}
                    onChange={(e) => setForm({ ...form, minSdk: e.target.value })}
                    placeholder="Android 7.0+"
                  />
                </label>
              </div>

              <div className="form-section-title separated">
                <span>03</span>
                <div>
                  <b>App media</b>
                  <small>Icon is auto-extracted from your APK if available. Add screenshots if you like.</small>
                </div>
              </div>

              <label>
                App logo / icon image
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/*"
                  onChange={handleIconChange}
                />
              </label>

              {iconData && iconData.previewUrl && (
                <div className="media-file-preview">
                  <img src={iconData.previewUrl} alt="App icon preview" />
                  <span>{iconData.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (iconData.previewUrl) URL.revokeObjectURL(iconData.previewUrl);
                      setIconData(null);
                    }}
                    aria-label="Remove icon"
                  >
                    <X size={16} />
                  </button>
                </div>
              )}

              <label>
                App screenshots (select multiple)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/*"
                  multiple
                  onChange={handleScreenshotsChange}
                />
              </label>
              <p className="signin-hint">একসাথে সর্বোচ্চ ৮টি স্ক্রিনশট · প্রতিটি সর্বোচ্চ ৪ MB · PNG, JPG বা WEBP</p>

              {!!screenshotData.length && (
                <div className="media-preview-grid">
                  {screenshotData.map((shot, idx) => (
                    <div key={`${shot.name}-${idx}`} className="media-preview-item">
                      {shot.previewUrl && <img src={shot.previewUrl} alt={`Screenshot ${idx + 1}`} />}
                      <button
                        type="button"
                        onClick={() => {
                          if (shot.previewUrl) URL.revokeObjectURL(shot.previewUrl);
                          setScreenshotData((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        aria-label="Remove screenshot"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {submitting && (
                <div className="upload-progress">
                  <div>
                    <span>Uploading APK...</span>
                    <b>{uploadProgress}%</b>
                  </div>
                  <div className="progress-track">
                    <i style={{ width: `${uploadProgress}%` }} />
                  </div>
                </div>
              )}

              <div className="publish-note">
                <ShieldCheck size={18} />
                <span>
                  Only upload apps you own or have permission to share. Your APK will be hosted by AppNest and made
                  available to download publicly with a real shareable URL.
                </span>
              </div>

              <button className="primary-btn submit-btn" disabled={submitting || parsingApk || !apkData}>
                {submitting ? <LoaderCircle className="spin" size={18} /> : <CloudUpload size={18} />}{' '}
                {submitting ? `Uploading ${uploadProgress}%...` : 'Upload APK & publish'}
              </button>

              {!user && <p className="signin-hint">You’ll be asked to sign in before publishing.</p>}
            </form>
          </section>
        )}

        {!selectedApp && view === 'mine' && (
          <section className="form-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> Back to explore
            </button>
            <div className="form-intro studio-header-row">
              <div>
                <div className="eyebrow">CREATOR STUDIO</div>
                <h1>My published apps</h1>
                <p>Manage and share the app pages you’ve published.</p>
              </div>
              {user && (
                <button className="secondary-btn" onClick={handleSignOut}>
                  <LogOut size={15} /> Sign out
                </button>
              )}
            </div>

            <div className="mine-list">
              {myApps.length ? (
                myApps.map((app) => (
                  <div key={app.id} className="mine-item">
                    <div className="mine-icon">
                      {app.iconUrl ? <img src={app.iconUrl} alt={app.name} /> : <Smartphone size={22} />}
                    </div>
                    <div className="mine-info">
                      <b>{app.name}</b>
                      <small>
                        {app.category} · v{app.version}
                      </small>
                    </div>
                    <button onClick={() => openAppDetail(app)}>
                      Open page <ChevronRight size={16} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="empty-state">
                  <h3>No apps published yet</h3>
                  <p>Publish your first app to get a public share link.</p>
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={17} /> Publish an app
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {selectedApp && (
          <section className="detail-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> Back to apps
            </button>

            <div className="detail-hero">
              <div className="detail-icon-wrap">
                {selectedApp.iconUrl ? (
                  <button
                    type="button"
                    className="detail-icon detail-icon-btn"
                    onClick={() => openLogoLightbox(selectedApp)}
                    title="View app logo"
                    aria-label="View app logo"
                  >
                    <img
                      src={selectedApp.iconUrl}
                      alt={selectedApp.name}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  </button>
                ) : (
                  <div className="detail-icon">
                    <Smartphone size={38} />
                  </div>
                )}
                {isDownloading && (
                  <svg className="detail-ring" viewBox="0 0 108 108" aria-hidden="true">
                    <circle className="detail-ring-track" cx="54" cy="54" r={ringRadius} />
                    <circle
                      className="detail-ring-fill"
                      cx="54"
                      cy="54"
                      r={ringRadius}
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                    />
                  </svg>
                )}
              </div>

              <div className="detail-main">
                <div className="eyebrow">
                  PUBLIC APP PAGE <BadgeCheck size={14} />
                </div>
                <h1>{selectedApp.name}</h1>
                <p>
                  {selectedApp.developer || 'Independent creator'} · {selectedApp.category}
                </p>
                <div className="detail-stats">
                  <span>
                    <Star size={15} fill="#F5B942" color="#F5B942" /> {avgRating} ({reviews.length} reviews)
                  </span>
                  <span>Version {selectedApp.version || '—'}</span>
                  <span>{selectedApp.size || 'Size not listed'}</span>
                  <span>{(selectedApp.downloads || 0).toLocaleString()} downloads</span>
                </div>
              </div>
            </div>

            <div className="detail-actions">
              {!isDownloading ? (
                <button className="primary-btn download-btn" onClick={() => handleDownloadApp(selectedApp)}>
                  <ArrowDownToLine size={19} /> Download APK {selectedApp.size ? `· ${selectedApp.size}` : ''}
                </button>
              ) : (
                <div className="download-live-box">
                  <div className="download-live-top">
                    <span>Downloading {selectedApp.name}...</span>
                    <strong>{downloadPercent}%</strong>
                  </div>
                  <div className="progress-track">
                    <i style={{ width: `${downloadPercent}%` }} />
                  </div>
                  <div className="download-live-meta">
                    <span>
                      {formatBytes(downloadedBytes)}
                      {downloadTotalBytes > 0 ? ` / ${formatBytes(downloadTotalBytes)}` : ''}
                    </span>
                    <button
                      type="button"
                      className="cancel-dl-btn"
                      onClick={() => downloadAbortRef.current?.abort()}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <button className="secondary-btn" onClick={handleCopyShareLink}>
                {copiedLink ? <Check size={17} /> : <Copy size={17} />}{' '}
                {copiedLink ? 'Link copied!' : 'Copy share link'}
              </button>
            </div>

            <div className="detail-columns">
              <div className="detail-content">
                <section className="detail-panel">
                  <div className="panel-title">
                    <h2>About this app</h2>
                    <span className="category-tag">{selectedApp.category}</span>
                  </div>
                  <p className="description-text">{selectedApp.description}</p>
                </section>

                {!!selectedApp.screenshots?.length && (
                  <section className="detail-panel">
                    <div className="panel-title">
                      <h2>App screenshots</h2>
                      <span className="review-count">Tap photo to zoom</span>
                    </div>
                    <div className="screenshots">
                      {selectedApp.screenshots.map((shotUrl, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="screenshot-thumb-btn"
                          onClick={() => openScreenshotLightbox(selectedApp, idx)}
                          aria-label={`View screenshot ${idx + 1}`}
                        >
                          <img src={shotUrl} alt={`App screenshot ${idx + 1}`} referrerPolicy="no-referrer" />
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                <section className="detail-panel">
                  <div className="panel-title">
                    <h2>User reviews</h2>
                    <span className="review-count">{reviews.length} reviews</span>
                  </div>

                  <form className="review-form" onSubmit={handleReviewSubmit}>
                    <div className="rating-picker">
                      <span>Your rating</span>
                      {[1, 2, 3, 4, 5].map((star) => (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setReviewRating(star)}
                          className={star <= reviewRating ? 'star-on' : ''}
                          aria-label={`Rate ${star} stars`}
                        >
                          <Star size={19} fill="currentColor" />
                        </button>
                      ))}
                    </div>
                    <textarea
                      rows={3}
                      value={reviewComment}
                      onChange={(e) => setReviewComment(e.target.value)}
                      placeholder="Share your experience with this app..."
                    />
                    <button className="primary-btn review-submit" disabled={submitting || !reviewComment.trim()}>
                      <Send size={15} /> Post review
                    </button>
                  </form>

                  {reviews.length ? (
                    reviews.map((rev) => (
                      <div key={rev.id} className="review-item">
                        <div className="review-avatar">{(rev.userName || 'U').slice(0, 1).toUpperCase()}</div>
                        <div>
                          <b>{rev.userName}</b>
                          <div className="review-stars">
                            {'★'.repeat(rev.rating)}
                            <span>{'★'.repeat(5 - rev.rating)}</span>
                          </div>
                          <p>{rev.comment}</p>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="no-reviews">No reviews yet. Be the first to share your experience.</div>
                  )}
                </section>
              </div>

              <aside className="detail-sidebar">
                <div className="side-panel">
                  <h3>App details</h3>
                  <div>
                    <span>Version</span>
                    <b>{selectedApp.version || 'Not listed'}</b>
                  </div>
                  <div>
                    <span>Size</span>
                    <b>{selectedApp.size || 'Not listed'}</b>
                  </div>
                  {selectedApp.packageName && (
                    <div>
                      <span>Package</span>
                      <b>{selectedApp.packageName}</b>
                    </div>
                  )}
                  {selectedApp.minSdk && (
                    <div>
                      <span>Requires</span>
                      <b>{selectedApp.minSdk}</b>
                    </div>
                  )}
                  <div>
                    <span>Category</span>
                    <b>{selectedApp.category}</b>
                  </div>
                  <div>
                    <span>Developer</span>
                    <b>{selectedApp.developer || 'Independent creator'}</b>
                  </div>
                  <div>
                    <span>Published</span>
                    <b>{new Date(selectedApp.createdAt).toLocaleDateString()}</b>
                  </div>
                </div>

                <div className="side-panel share-panel">
                  <div className="share-icon">
                    <Link2 size={18} />
                  </div>
                  <h3>Share this app</h3>
                  <p>Let others discover what you’ve built.</p>
                  <div className="share-url-preview">
                    <span>{getRealShareUrl(selectedApp)}</span>
                  </div>
                  <button className="secondary-btn full-btn" onClick={handleCopyShareLink}>
                    {copiedLink ? <Check size={15} /> : <Copy size={15} />}{' '}
                    {copiedLink ? 'Copied!' : 'Copy public link'}
                  </button>
                </div>
              </aside>
            </div>
          </section>
        )}
      </main>

      <footer>
        <div className="footer-inner">
          <div className="brand footer-brand">
            <span className="brand-mark">
              <Zap size={18} fill="currentColor" />
            </span>
            <span>
              App<span className="brand-blue">Nest</span>
              <small>SHARE WHAT YOU BUILD</small>
            </span>
          </div>
          <p>A public home for apps made by everyone.</p>
          <span>© {new Date().getFullYear()} AppNest</span>
        </div>
      </footer>
    </div>
  );
}
