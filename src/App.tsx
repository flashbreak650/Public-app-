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
  Eye,
  EyeOff,
  Gamepad2,
  GitBranch,
  Languages,
  Link2,
  LoaderCircle,
  LogIn,
  LogOut,
  Menu,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Star,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { apiDelete, apiPost, apiPut, getStoredUser, setStoredUser } from './api';
import { parseApkBytes } from './apkParser';
import {
  auth,
  createAppInFirestore,
  createReviewInFirestore,
  deleteAppFromFirestore,
  deleteReviewFromFirestore,
  fetchAdminDataFromFirestore,
  fetchAppByIdFromFirestore,
  fetchMyAppsFromFirestore,
  fetchPublicAppsFromFirestore,
  fetchReviewsFromFirestore,
  FIREBASE_PROJECT_ID,
  incrementAppDownloadInFirestore,
  saveGitHubSettingsInFirestore,
  signInWithGoogleOneClick,
  signOutGoogle,
  subscribeToAuth,
  updateAppInFirestore,
} from './firebase';
import { COPY, getStoredLang, Lang, setStoredLang, translateCategory } from './i18n';
import { AdminOverview, AppItem, CATEGORIES, GitHubSyncConfig, PublishFormState, ReviewItem, UserSession } from './types';

function GoogleLogoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

const CHUNK_SIZE = 1024 * 1024;
const MAX_APK_BYTES = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_SCREENSHOTS = 8;

type ViewTab = 'home' | 'publish' | 'mine' | 'admin';
type AdminSubTab = 'apps' | 'reviews' | 'github';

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

async function compressImageToDataUrl(
  bytes: Uint8Array,
  mime: string,
  maxDimension: number,
  maxChars: number,
  preferPng = false
): Promise<string> {
  const rawBlob = new Blob([bytes.slice().buffer], { type: mime });
  const rawBase64 = `data:${mime};base64,${uint8ToBase64(bytes)}`;
  if (rawBase64.length <= Math.min(maxChars, 90000) && preferPng) {
    return rawBase64;
  }

  return new Promise<string>((resolve) => {
    const objectUrl = URL.createObjectURL(rawBlob);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round((img.width || maxDimension) * scale));
        const height = Math.max(1, Math.round((img.height || maxDimension) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(rawBase64.slice(0, maxChars));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);

        let result = preferPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/webp', 0.84);
        if (!result.startsWith('data:image/')) {
          result = canvas.toDataURL('image/jpeg', 0.84);
        }
        if (result.length > maxChars) {
          result = canvas.toDataURL('image/webp', 0.72);
        }
        if (result.length > maxChars) {
          result = canvas.toDataURL('image/jpeg', 0.65);
        }
        URL.revokeObjectURL(objectUrl);
        resolve(result.length <= maxChars ? result : '');
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(rawBase64.length <= maxChars ? rawBase64 : '');
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(rawBase64.length <= maxChars ? rawBase64 : '');
    };
    img.src = objectUrl;
  });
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
  const [lang, setLang] = useState<Lang>(() => getStoredLang());
  const t = COPY[lang];

  const [apps, setApps] = useState<AppItem[]>([]);
  const [myAppsList, setMyAppsList] = useState<AppItem[]>([]);
  const [selectedApp, setSelectedApp] = useState<AppItem | null>(null);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [user, setUser] = useState<UserSession | null>(() => getStoredUser());
  const [view, setView] = useState<ViewTab>('home');

  const [adminData, setAdminData] = useState<AdminOverview | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [adminTab, setAdminTab] = useState<AdminSubTab>('apps');
  const [adminSearch, setAdminSearch] = useState('');
  const [adminFilter, setAdminFilter] = useState<'all' | 'public' | 'hidden'>('all');
  const [editingApp, setEditingApp] = useState<AppItem | null>(null);
  const [editApkData, setEditApkData] = useState<BufferedFile | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editUploadProgress, setEditUploadProgress] = useState(0);
  const [confirmTarget, setConfirmTarget] = useState<{
    type: 'app' | 'review';
    id: string;
    appId?: string;
    downloadPath?: string;
    label: string;
  } | null>(null);
  const [confirmDeleting, setConfirmDeleting] = useState(false);
  const secretTapCountRef = useRef(0);
  const secretTapTimerRef = useRef<number | null>(null);

  const [ghForm, setGhForm] = useState({
    repoUrl: '',
    branch: 'main',
    webhookSecret: '',
  });
  const [ghSaving, setGhSaving] = useState(false);
  const [ghSyncing, setGhSyncing] = useState(false);

  const [category, setCategory] = useState<string>('All apps');
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingApps, setLoadingApps] = useState(true);
  const [loadingAppDetail, setLoadingAppDetail] = useState(false);
  const [appNotFoundId, setAppNotFoundId] = useState('');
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
  const [authLoading, setAuthLoading] = useState(false);
  const [domainAuthError, setDomainAuthError] = useState(false);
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
    apkUrl: '',
  });

  const [reviewComment, setReviewComment] = useState('');
  const [reviewRating, setReviewRating] = useState(5);

  function toggleLanguage() {
    const next: Lang = lang === 'en' ? 'bn' : 'en';
    setLang(next);
    setStoredLang(next);
  }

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
      const publicApps = await fetchPublicAppsFromFirestore();
      setApps(publicApps);
    } catch {
      setToast(lang === 'bn' ? 'অ্যাপ লোড করা যায়নি। আবার চেষ্টা করো।' : 'Could not load apps. Please try again.');
    } finally {
      setLoadingApps(false);
    }
  }

  async function loadMyApps(uid: string) {
    try {
      const list = await fetchMyAppsFromFirestore(uid);
      setMyAppsList(list);
    } catch {
      setMyAppsList([]);
    }
  }

  async function fetchAdminOverview() {
    setAdminLoading(true);
    setAdminError('');
    try {
      const data = await fetchAdminDataFromFirestore();
      setAdminData(data);
      setGhForm({
        repoUrl: data.github?.repoUrl || '',
        branch: data.github?.branch || 'main',
        webhookSecret: data.github?.webhookSecret || '',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Admin access denied.';
      setAdminError(message);
      setToast(message);
    } finally {
      setAdminLoading(false);
    }
  }

  async function openAdminDashboard() {
    resetDownloadState();
    setLoadingAppDetail(false);
    setAppNotFoundId('');
    setSelectedApp(null);
    setView('admin');
    setMobileNavOpen(false);
    document.title = 'Admin Panel — AppNest';
    if (window.location.pathname !== '/admin') {
      window.history.pushState({}, '', '/admin');
    }
    if (auth.currentUser) {
      await fetchAdminOverview();
    }
  }

  async function syncFromLocation() {
    const pathname = window.location.pathname;
    const hash = window.location.hash;

    const pathMatch = pathname.match(/^\/app\/([^/]+)/) || hash.match(/^#\/app\/([^/]+)/);
    if (pathMatch) {
      const appId = decodeURIComponent(pathMatch[1]).trim();
      resetDownloadState();
      setLoadingAppDetail(true);
      setAppNotFoundId('');
      let foundApp: AppItem | null = null;
      try {
        foundApp = await fetchAppByIdFromFirestore(appId);
      } catch {
        foundApp = null;
      }
      if (!foundApp) {
        try {
          const publicList = await fetchPublicAppsFromFirestore();
          foundApp = publicList.find((item) => item.id === appId) || null;
        } catch {
          foundApp = null;
        }
      }
      if (foundApp) {
        setSelectedApp(foundApp);
        setAppNotFoundId('');
        setLoadingAppDetail(false);
        document.title = `${foundApp.name} — AppNest`;
        try {
          const revList = await fetchReviewsFromFirestore(appId);
          setReviews(revList);
        } catch {
          setReviews([]);
        }
      } else {
        setSelectedApp(null);
        setLoadingAppDetail(false);
        setAppNotFoundId(appId);
        setToast(lang === 'bn' ? 'এই অ্যাপটি পাওয়া যায়নি।' : 'App not found.');
      }
      return;
    }

    document.title = 'AppNest — Publish, Share & Discover Apps';
    setLoadingAppDetail(false);
    setAppNotFoundId('');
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
    const unsubscribeAuth = subscribeToAuth((session) => {
      setStoredUser(session);
      setUser(session);
      if (session) {
        setDomainAuthError(false);
        loadMyApps(session.userId);
        if (window.location.pathname === '/admin' || window.location.hash === '#/admin') {
          fetchAdminOverview();
        }
      } else {
        setMyAppsList([]);
      }
    });
    const onPopOrHash = () => {
      syncFromLocation();
    };
    window.addEventListener('popstate', onPopOrHash);
    window.addEventListener('hashchange', onPopOrHash);
    return () => {
      unsubscribeAuth();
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
    if (myAppsList.length) return myAppsList;
    return apps.filter((item) => item.ownerId === user.userId);
  }, [apps, myAppsList, user]);

  const filteredAdminApps = useMemo(() => {
    if (!adminData) return [];
    const q = adminSearch.trim().toLowerCase();
    return adminData.apps.filter((app) => {
      const matchesStatus = adminFilter === 'all' || app.status === adminFilter;
      const matchesSearch =
        !q ||
        `${app.name} ${app.developer} ${app.packageName || ''} ${app.category}`.toLowerCase().includes(q);
      return matchesStatus && matchesSearch;
    });
  }, [adminData, adminSearch, adminFilter]);

  async function openAppDetail(app: AppItem) {
    resetDownloadState();
    setLoadingAppDetail(false);
    setAppNotFoundId('');
    setSelectedApp(app);
    setView('home');
    document.title = `${app.name} — AppNest`;
    window.history.pushState({}, '', `/app/${app.id}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    try {
      const [fullApp, revList] = await Promise.all([
        fetchAppByIdFromFirestore(app.id),
        fetchReviewsFromFirestore(app.id),
      ]);
      if (fullApp) setSelectedApp(fullApp);
      setReviews(revList);
    } catch {
      setReviews([]);
    }
  }

  function goHome() {
    resetDownloadState();
    setLoadingAppDetail(false);
    setAppNotFoundId('');
    window.history.pushState({}, '', '/');
    document.title = 'AppNest — Publish, Share & Discover Apps';
    setSelectedApp(null);
    setView('home');
    setMobileNavOpen(false);
  }

  function navigateTo(nextView: ViewTab) {
    resetDownloadState();
    setLoadingAppDetail(false);
    setAppNotFoundId('');
    setSelectedApp(null);
    setView(nextView);
    setMobileNavOpen(false);
    document.title = 'AppNest — Publish, Share & Discover Apps';
    if (nextView === 'publish') {
      window.history.pushState({}, '', '/publish');
    } else if (nextView === 'mine') {
      window.history.pushState({}, '', '/mine');
      if (user) loadMyApps(user.userId);
    } else if (nextView === 'admin') {
      openAdminDashboard();
    } else {
      window.history.pushState({}, '', '/');
    }
  }

  async function handleGoogleSignIn() {
    if (authLoading) return;
    setAuthLoading(true);
    setDomainAuthError(false);
    try {
      const session = await signInWithGoogleOneClick();
      setStoredUser(session);
      setUser(session);
      setAuthModalOpen(false);
      setDomainAuthError(false);
      loadMyApps(session.userId);
      setToast(lang === 'bn' ? `স্বাগতম, ${session.name}!` : `Welcome, ${session.name}!`);

      if (view === 'admin' || pendingAction === 'admin') {
        setPendingAction(null);
        await fetchAdminOverview();
      } else if (pendingAction === 'publish') {
        setPendingAction(null);
        setTimeout(() => {
          publishNow();
        }, 100);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-domain') {
        setDomainAuthError(true);
        if (view !== 'admin') {
          setAuthModalOpen(true);
        }
        setToast(
          lang === 'bn'
            ? `এই ডোমেইনটি (${window.location.hostname}) Firebase Authorized domains-এ যোগ করতে হবে।`
            : `Please add ${window.location.hostname} to Firebase Authorized domains.`
        );
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setToast(lang === 'bn' ? 'সাইন ইন বাতিল করা হয়েছে।' : 'Sign-in cancelled.');
      } else if (code === 'auth/popup-blocked') {
        setToast(
          lang === 'bn'
            ? 'ব্রাউজারে পপআপ ব্লক করা আছে। পপআপ অনুমতি দিয়ে আবার চেষ্টা করো।'
            : 'Popup blocked by browser. Please allow popups and try again.'
        );
      } else {
        setToast(err instanceof Error ? err.message : 'Google Sign-In failed.');
      }
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleSignOut() {
    try {
      await signOutGoogle();
    } catch {
      // Clear local state regardless
    }
    setStoredUser(null);
    setUser(null);
    setAdminData(null);
    goHome();
    setToast(lang === 'bn' ? 'তুমি সাইন আউট করেছ।' : 'You signed out.');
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
      setToast(lang === 'bn' ? 'শুধু .apk ফাইল সিলেক্ট করা যাবে।' : 'Please select a .apk file.');
      input.value = '';
      return;
    }
    if (file.size > MAX_APK_BYTES) {
      setToast(lang === 'bn' ? 'APK ফাইল সর্বোচ্চ ৮০ MB হতে পারবে।' : 'APK file size cannot exceed 80 MB.');
      input.value = '';
      return;
    }

    setParsingApk(true);
    setApkAutoSummary('');

    try {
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
      setToast(
        lang === 'bn' ? 'APK থেকে অ্যাপের সব তথ্য অটো অ্যাড হয়েছে!' : 'App details auto-filled from APK!'
      );
    } catch (err) {
      setApkData(null);
      setToast(err instanceof Error ? err.message : 'Could not read APK file. Please select again.');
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
        setToast(`${file.name}: Max 4 MB allowed.`);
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
      setToast(err instanceof Error ? err.message : 'Could not read logo image.');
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
      setToast(lang === 'bn' ? 'সর্বোচ্চ ৮টি স্ক্রিনশট যোগ করা যাবে।' : 'Maximum 8 screenshots allowed.');
      input.value = '';
      return;
    }

    const added: BufferedFile[] = [];
    for (const file of files.slice(0, remainingSlots)) {
      try {
        const mime = normalizeImageMime(file);
        const bytes = await readFileBytesSafely(file);
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          setToast(`${file.name}: Max 4 MB allowed.`);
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
        setToast(err instanceof Error ? err.message : `Could not read ${file.name}.`);
      }
    }

    if (added.length) {
      setScreenshotData((prev) => [...prev, ...added].slice(0, MAX_SCREENSHOTS));
    }
    input.value = '';
  }

  async function publishNow() {
    const activeUser = getStoredUser();
    if (!activeUser || !auth.currentUser) {
      setPendingAction('publish');
      setAuthModalOpen(true);
      return;
    }

    const externalApkUrl = (form.apkUrl || '').trim();
    const hasExternalApkUrl = /^https?:\/\/.+/i.test(externalApkUrl);

    if (!form.name.trim() || !form.description.trim() || (!apkData && !hasExternalApkUrl)) {
      setToast(
        lang === 'bn'
          ? 'অ্যাপের নাম, বিবরণ এবং APK ফাইল বা ডাইরেক্ট APK লিংক দিতে হবে।'
          : 'Please enter app name, description, and select an APK file or direct APK URL.'
      );
      return;
    }

    const uploadId =
      typeof window.crypto !== 'undefined' && typeof window.crypto.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    try {
      setSubmitting(true);
      setUploadProgress(5);

      let iconUrl = '';
      if (iconData) {
        iconUrl = await compressImageToDataUrl(iconData.bytes, iconData.type, 192, 160000, true);
      }

      const compressedShots: string[] = [];
      for (const shot of screenshotData.slice(0, MAX_SCREENSHOTS)) {
        const dataUrl = await compressImageToDataUrl(shot.bytes, shot.type, 1080, 380000, false);
        if (dataUrl) compressedShots.push(dataUrl);
      }
      setUploadProgress(20);

      let resolvedDownloadPath = externalApkUrl;
      let resolvedFileName = apkData?.name || `${form.name.trim().replace(/\s+/g, '_')}.apk`;
      let resolvedFileSize = apkData?.size || 0;

      if (apkData) {
        const totalChunks = Math.max(1, Math.ceil(apkData.bytes.byteLength / CHUNK_SIZE));
        for (let i = 0; i < totalChunks; i++) {
          const slice = apkData.bytes.subarray(
            i * CHUNK_SIZE,
            Math.min((i + 1) * CHUNK_SIZE, apkData.bytes.byteLength)
          );
          const content = uint8ToBase64(slice);
          await apiPost('/api/apps/upload-chunk', {
            uploadId,
            index: i,
            totalChunks,
            content,
          });
          setUploadProgress(20 + Math.round(((i + 1) / totalChunks) * 65));
        }

        const res = await apiPost<{ app: AppItem; downloadPath?: string }>('/api/apps/finalize-upload', {
          uploadId,
          totalChunks,
          fileName: apkData.name,
          fileSize: apkData.size,
          name: form.name,
          description: form.description,
          category: form.category,
          version: form.version,
          size: form.size,
          iconPath: '',
          screenshotPaths: [],
          developer: form.developer || activeUser.name,
          packageName: form.packageName,
          minSdk: form.minSdk,
        });

        resolvedFileName = res.app.fileName || resolvedFileName;
        resolvedFileSize = res.app.fileSize || resolvedFileSize;
        if (!hasExternalApkUrl) {
          resolvedDownloadPath = res.downloadPath || res.app.downloadPath || `/api/apps/${res.app.id}/download`;
        }
      }

      setUploadProgress(92);

      const createdApp = await createAppInFirestore({
        id: uploadId,
        name: form.name,
        description: form.description,
        category: form.category,
        version: form.version || '1.0.0',
        size: form.size || (resolvedFileSize ? formatBytes(resolvedFileSize) : ''),
        developer: form.developer || activeUser.name,
        packageName: form.packageName,
        minSdk: form.minSdk,
        iconUrl,
        screenshots: compressedShots,
        fileName: resolvedFileName,
        fileSize: resolvedFileSize,
        downloadPath: resolvedDownloadPath,
        ownerId: auth.currentUser.uid,
        ownerName: activeUser.name,
      });

      setUploadProgress(100);
      setApps((prev) => [createdApp, ...prev]);
      setMyAppsList((prev) => [createdApp, ...prev]);
      setSelectedApp(createdApp);
      setReviews([]);
      setView('home');
      document.title = `${createdApp.name} — AppNest`;
      window.history.pushState({}, '', `/app/${createdApp.id}`);
      setForm({
        name: '',
        description: '',
        category: 'Games',
        version: '1.0.0',
        size: '',
        developer: '',
        packageName: '',
        minSdk: '',
        apkUrl: '',
      });
      setApkData(null);
      setApkAutoSummary('');
      clearBufferedMedia();
      setToast(
        lang === 'bn'
          ? 'অ্যাপ স্থায়ীভাবে পাবলিশ হয়েছে! এখন রিয়েল শেয়ার লিংক কপি করে পাঠাতে পারো।'
          : 'App published permanently! Copy the real share link to send anywhere.'
      );
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Upload failed. Please try again.');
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

    const rawPath = (app.downloadPath || '').trim();
    const downloadUrl = rawPath || `/api/apps/${app.id}/download`;
    const fileName = app.fileName || `${app.name}.apk`;

    if (/^https?:\/\//i.test(downloadUrl)) {
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = fileName;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();

      await incrementAppDownloadInFirestore(app.id);
      setSelectedApp((prev) => (prev ? { ...prev, downloads: (prev.downloads || 0) + 1 } : prev));
      setApps((prev) =>
        prev.map((item) => (item.id === app.id ? { ...item, downloads: (item.downloads || 0) + 1 } : item))
      );
      setToast(lang === 'bn' ? `${app.name} ডাউনলোড শুরু হয়েছে!` : `${app.name} download started!`);
      return;
    }

    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setIsDownloading(true);
    setDownloadPercent(0);
    setDownloadedBytes(0);
    setDownloadTotalBytes(app.fileSize || 0);

    try {
      const urlWithQuery = downloadUrl.includes('?')
        ? downloadUrl
        : `${downloadUrl}?name=${encodeURIComponent(fileName)}`;
      const response = await fetch(urlWithQuery, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(
          lang === 'bn'
            ? 'APK ফাইলটি সার্ভারে পাওয়া যায়নি। Admin থেকে পুনরায় APK বা ডাইরেক্ট লিংক যোগ করুন।'
            : 'APK file not found on server. Please re-upload or set a direct APK URL.'
        );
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

      await incrementAppDownloadInFirestore(app.id);
      setSelectedApp((prev) => (prev ? { ...prev, downloads: (prev.downloads || 0) + 1 } : prev));
      setApps((prev) =>
        prev.map((item) => (item.id === app.id ? { ...item, downloads: (item.downloads || 0) + 1 } : item))
      );

      setToast(
        lang === 'bn' ? `${app.name} ডাউনলোড সম্পন্ন হয়েছে!` : `${app.name} download complete!`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setToast(lang === 'bn' ? 'ডাউনলোড বাতিল করা হয়েছে।' : 'Download cancelled.');
      } else {
        setToast(err instanceof Error ? err.message : 'Download failed.');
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
    if (!user || !auth.currentUser) {
      setAuthModalOpen(true);
      return;
    }
    if (!reviewComment.trim()) return;

    try {
      setSubmitting(true);
      const newReview = await createReviewInFirestore(selectedApp.id, reviewRating, reviewComment, user);
      setReviews((prev) => [newReview, ...prev]);
      setReviewComment('');
      setToast(lang === 'bn' ? 'তোমার রিভিউ যোগ হয়েছে।' : 'Review posted!');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not post review.');
    } finally {
      setSubmitting(false);
    }
  }

  function getRealShareUrl(app: AppItem): string {
    return `${window.location.origin}/app/${app.id}`;
  }

  async function handleCopyShareLink(targetApp?: AppItem) {
    const appToShare = targetApp || selectedApp;
    if (!appToShare) return;
    const shareUrl = getRealShareUrl(appToShare);
    const copied = await copyTextUniversally(shareUrl);
    if (copied) {
      setCopiedLink(true);
      setToast(
        lang === 'bn' ? `রিয়েল শেয়ার লিংক কপি হয়েছে: ${shareUrl}` : `Link copied: ${shareUrl}`
      );
      setTimeout(() => setCopiedLink(false), 2500);
    } else {
      setToast(shareUrl);
    }
  }

  async function handleToggleAppVisibility(app: AppItem) {
    const nextStatus = app.status === 'public' ? 'hidden' : 'public';
    try {
      await updateAppInFirestore(app.id, { status: nextStatus });
      const updatedApp: AppItem = { ...app, status: nextStatus };
      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              stats: {
                ...prev.stats,
                publishedApps: prev.apps.filter((a) => (a.id === app.id ? nextStatus : a.status) === 'public')
                  .length,
                hiddenApps: prev.apps.filter((a) => (a.id === app.id ? nextStatus : a.status) === 'hidden')
                  .length,
              },
              apps: prev.apps.map((item) => (item.id === app.id ? updatedApp : item)),
            }
          : prev
      );
      await loadPublicApps();
      if (user) loadMyApps(user.userId);
      setToast(lang === 'bn' ? 'অ্যাপের পরিবর্তন স্থায়ীভাবে সেভ হয়েছে।' : 'App status saved.');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleSaveEditedApp(e: React.FormEvent) {
    e.preventDefault();
    if (!editingApp) return;
    try {
      setEditSaving(true);

      let resolvedDownloadPath = editingApp.downloadPath || '';
      let resolvedFileName = editingApp.fileName || '';
      let resolvedFileSize = editingApp.fileSize || 0;
      let resolvedSize = editingApp.size || '';

      if (editApkData) {
        if (!user || !auth.currentUser) {
          throw new Error(
            lang === 'bn'
              ? 'Google দিয়ে সাইন ইন ছাড়া APK আপলোড করা যাবে না।'
              : 'Authentication required to upload APK.'
          );
        }

        setEditUploadProgress(8);
        const uploadId =
          typeof window.crypto !== 'undefined' && typeof window.crypto.randomUUID === 'function'
            ? window.crypto.randomUUID()
            : `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

        const totalChunks = Math.max(1, Math.ceil(editApkData.bytes.byteLength / CHUNK_SIZE));
        for (let i = 0; i < totalChunks; i++) {
          const slice = editApkData.bytes.subarray(
            i * CHUNK_SIZE,
            Math.min((i + 1) * CHUNK_SIZE, editApkData.bytes.byteLength)
          );
          const content = uint8ToBase64(slice);
          await apiPost('/api/apps/upload-chunk', {
            uploadId,
            index: i,
            totalChunks,
            content,
          });
          setEditUploadProgress(8 + Math.round(((i + 1) / totalChunks) * 82));
        }

        setEditUploadProgress(94);
        const res = await apiPost<{ app: AppItem; downloadPath?: string }>('/api/apps/finalize-upload', {
          uploadId,
          totalChunks,
          fileName: editApkData.name,
          fileSize: editApkData.size,
          name: editingApp.name,
          description: editingApp.description,
          category: editingApp.category,
          version: editingApp.version,
          size: editingApp.size || formatBytes(editApkData.size),
          iconPath: '',
          screenshotPaths: [],
          developer: editingApp.developer,
          packageName: editingApp.packageName,
          minSdk: editingApp.minSdk,
        });

        resolvedFileName = res.app.fileName || editApkData.name;
        resolvedFileSize = res.app.fileSize || editApkData.size;
        resolvedSize = res.app.size || formatBytes(editApkData.size);
        resolvedDownloadPath =
          res.downloadPath ||
          res.app.downloadPath ||
          `/api/apk/${encodeURIComponent(resolvedFileName)}`;
        setEditUploadProgress(98);
      }

      const updatedPayload: AppItem = {
        ...editingApp,
        downloadPath: resolvedDownloadPath,
        fileName: resolvedFileName,
        fileSize: resolvedFileSize,
        size: resolvedSize,
      };

      await updateAppInFirestore(editingApp.id, {
        name: editingApp.name,
        description: editingApp.description,
        category: editingApp.category,
        version: editingApp.version,
        developer: editingApp.developer,
        downloadPath: resolvedDownloadPath,
        fileName: resolvedFileName,
        fileSize: resolvedFileSize,
        size: resolvedSize,
      });

      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              apps: prev.apps.map((item) => (item.id === editingApp.id ? updatedPayload : item)),
            }
          : prev
      );
      if (selectedApp?.id === editingApp.id) {
        setSelectedApp(updatedPayload);
      }
      await loadPublicApps();
      if (user) loadMyApps(user.userId);
      setEditingApp(null);
      setEditApkData(null);
      setToast(lang === 'bn' ? 'অ্যাপের তথ্য ও APK সফলভাবে আপডেট হয়েছে।' : 'App details and APK saved successfully.');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not save app.');
    } finally {
      setEditSaving(false);
      setTimeout(() => setEditUploadProgress(0), 1200);
    }
  }

  function handleFooterSecretTap() {
    secretTapCountRef.current += 1;
    if (secretTapTimerRef.current) {
      window.clearTimeout(secretTapTimerRef.current);
    }
    if (secretTapCountRef.current >= 10) {
      secretTapCountRef.current = 0;
      secretTapTimerRef.current = null;
      openAdminDashboard();
      return;
    }
    secretTapTimerRef.current = window.setTimeout(() => {
      secretTapCountRef.current = 0;
    }, 3500);
  }

  function requestDeleteApp(app: AppItem) {
    setConfirmTarget({
      type: 'app',
      id: app.id,
      downloadPath: app.downloadPath,
      label: app.name,
    });
  }

  function requestDeleteReview(rev: ReviewItem) {
    setConfirmTarget({
      type: 'review',
      id: rev.id,
      appId: rev.appId,
      label: rev.userName,
    });
  }

  async function executeConfirmedDelete() {
    if (!confirmTarget || confirmDeleting) return;
    setConfirmDeleting(true);

    if (confirmTarget.type === 'app') {
      const appId = confirmTarget.id;
      const dlPath = confirmTarget.downloadPath || '';
      try {
        await deleteAppFromFirestore(appId);
        if (dlPath.startsWith('/api/apk/')) {
          const storedName = dlPath.slice('/api/apk/'.length).split('?')[0];
          if (storedName) {
            apiDelete(`/api/apk/${storedName}`).catch(() => {});
          }
        }
        apiDelete(`/api/admin/apps/${appId}`).catch(() => {});

        setAdminData((prev) => {
          if (!prev) return prev;
          const remainingApps = prev.apps.filter((a) => a.id !== appId);
          const remainingReviews = prev.reviews.filter((r) => r.appId !== appId);
          const publishedApps = remainingApps.filter((a) => a.status === 'public').length;
          const totalDownloads = remainingApps.reduce((sum, a) => sum + (a.downloads || 0), 0);
          return {
            ...prev,
            stats: {
              totalApps: remainingApps.length,
              publishedApps,
              hiddenApps: remainingApps.length - publishedApps,
              totalDownloads,
              totalReviews: remainingReviews.length,
            },
            apps: remainingApps,
            reviews: remainingReviews,
          };
        });
        setApps((prev) => prev.filter((a) => a.id !== appId));
        setMyAppsList((prev) => prev.filter((a) => a.id !== appId));
        if (selectedApp?.id === appId) {
          setSelectedApp(null);
        }
        setConfirmTarget(null);
        setToast(lang === 'bn' ? 'অ্যাপ স্থায়ীভাবে মুছে ফেলা হয়েছে — আর আসবে না।' : 'App permanently deleted.');
      } catch (err) {
        setToast(err instanceof Error ? err.message : 'Delete failed.');
      } finally {
        setConfirmDeleting(false);
      }
      return;
    }

    const reviewId = confirmTarget.id;
    const reviewAppId = confirmTarget.appId || '';
    try {
      if (reviewAppId) {
        await deleteReviewFromFirestore(reviewAppId, reviewId);
      }
      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              stats: {
                ...prev.stats,
                totalReviews: Math.max(0, prev.reviews.length - 1),
              },
              reviews: prev.reviews.filter((r) => r.id !== reviewId),
            }
          : prev
      );
      setConfirmTarget(null);
      setToast(lang === 'bn' ? 'রিভিউ স্থায়ীভাবে মুছে ফেলা হয়েছে।' : 'Review deleted.');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not delete review.');
    } finally {
      setConfirmDeleting(false);
    }
  }

  async function handleSaveGitHubConfig(e: React.FormEvent) {
    e.preventDefault();
    try {
      setGhSaving(true);
      await saveGitHubSettingsInFirestore(ghForm.repoUrl, ghForm.branch, ghForm.webhookSecret);
      apiPut<{ github: GitHubSyncConfig }>('/api/admin/github/config', ghForm).catch(() => {});
      setAdminData((prev) =>
        prev
          ? {
              ...prev,
              github: {
                ...prev.github,
                repoUrl: ghForm.repoUrl,
                branch: ghForm.branch,
                webhookSecret: ghForm.webhookSecret,
              },
            }
          : prev
      );
      setToast(lang === 'bn' ? 'GitHub সেটিংস স্থায়ীভাবে সেভ হয়েছে।' : 'GitHub settings saved.');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Could not save GitHub settings.');
    } finally {
      setGhSaving(false);
    }
  }

  async function handleManualGitHubSync() {
    try {
      setGhSyncing(true);
      const res = await apiPost<{ ok: boolean; status: string; github: GitHubSyncConfig }>(
        '/api/admin/github/sync',
        {}
      );
      setAdminData((prev) => (prev ? { ...prev, github: res.github } : prev));
      setToast(res.status);
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setGhSyncing(false);
    }
  }

  function generateSecretToken() {
    const bytes = new Uint8Array(20);
    window.crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setGhForm((prev) => ({ ...prev, webhookSecret: hex }));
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
  const webhookEndpointUrl = `${window.location.origin}/api/github/webhook`;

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
              <small>{t.brandSub}</small>
            </span>
          </button>

          <nav className="desktop-nav">
            <button className={view === 'home' && !selectedApp ? 'nav-active' : ''} onClick={goHome}>
              {t.navExplore}
            </button>
            <button className={view === 'publish' ? 'nav-active' : ''} onClick={() => navigateTo('publish')}>
              {t.navPublish}
            </button>
            {user && (
              <button className={view === 'mine' ? 'nav-active' : ''} onClick={() => navigateTo('mine')}>
                {t.navMyApps}
              </button>
            )}
          </nav>

          <div className="nav-actions">
            <button
              type="button"
              className="lang-toggle-btn"
              onClick={toggleLanguage}
              aria-label="Change language"
            >
              <Languages size={14} /> {t.langToggle}
            </button>

            {user ? (
              <button className="profile-chip" onClick={() => navigateTo('mine')}>
                <span className="avatar">
                  {user.photoUrl ? (
                    <img src={user.photoUrl} alt={user.name} referrerPolicy="no-referrer" />
                  ) : (
                    (user.name || user.email || 'U').slice(0, 1).toUpperCase()
                  )}
                </span>
                <span className="profile-name">{user.name || 'My account'}</span>
              </button>
            ) : (
              <button className="sign-button" onClick={handleGoogleSignIn} disabled={authLoading}>
                {authLoading ? <LoaderCircle className="spin" size={15} /> : <LogIn size={16} />}{' '}
                {authLoading ? t.signingIn : t.signIn}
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
            <button onClick={goHome}>{t.navExplore}</button>
            <button onClick={() => navigateTo('publish')}>{t.navPublish}</button>
            {user && <button onClick={() => navigateTo('mine')}>{t.navMyApps}</button>}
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

      {editingApp && (
        <div className="auth-backdrop" onClick={() => setEditingApp(null)}>
          <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
            <div className="auth-modal-head">
              <div>
                <div className="eyebrow">{t.adminEyebrow}</div>
                <h2>{t.adminEdit}</h2>
              </div>
              <button className="auth-close" onClick={() => setEditingApp(null)} aria-label="Close edit modal">
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleSaveEditedApp}>
              <label>
                {t.appNameLabel}
                <input
                  required
                  value={editingApp.name}
                  onChange={(e) => setEditingApp({ ...editingApp, name: e.target.value })}
                />
              </label>
              <label>
                {t.descLabel}
                <input
                  required
                  value={editingApp.description}
                  onChange={(e) => setEditingApp({ ...editingApp, description: e.target.value })}
                />
              </label>
              <label>
                {t.categoryLabel}
                <select
                  value={editingApp.category}
                  onChange={(e) => setEditingApp({ ...editingApp, category: e.target.value })}
                >
                  {CATEGORIES.slice(1).map((cat) => (
                    <option key={cat} value={cat}>
                      {translateCategory(cat, lang)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t.versionLabel}
                <input
                  value={editingApp.version}
                  onChange={(e) => setEditingApp({ ...editingApp, version: e.target.value })}
                />
              </label>
              <label>
                {t.developerLabel}
                <input
                  value={editingApp.developer}
                  onChange={(e) => setEditingApp({ ...editingApp, developer: e.target.value })}
                />
              </label>
              <label>
                {t.apkUrlLabel}
                <input
                  value={editingApp.downloadPath || ''}
                  onChange={(e) => setEditingApp({ ...editingApp, downloadPath: e.target.value })}
                  placeholder={t.apkUrlPh}
                />
              </label>

              <label>
                {lang === 'bn' ? 'অথবা নতুন APK ফাইল আপলোড করো' : 'Or upload new APK file'}
                <input
                  type="file"
                  accept=".apk,application/vnd.android.package-archive,application/octet-stream,*/*"
                  onChange={async (e) => {
                    const file = e.currentTarget.files?.[0];
                    if (!file) return;
                    if (!file.name.toLowerCase().endsWith('.apk')) {
                      setToast(lang === 'bn' ? 'শুধু .apk ফাইল সিলেক্ট করা যাবে।' : 'Please select a .apk file.');
                      return;
                    }
                    try {
                      const bytes = await readFileBytesSafely(file);
                      setEditApkData({
                        name: file.name,
                        type: 'application/vnd.android.package-archive',
                        size: bytes.byteLength,
                        bytes,
                      });
                      setToast(lang === 'bn' ? `${file.name} সিলেক্ট হয়েছে!` : `${file.name} selected!`);
                    } catch (err) {
                      setToast(err instanceof Error ? err.message : 'Could not read APK.');
                    }
                  }}
                />
              </label>

              {editApkData && (
                <p className="signin-hint" style={{ textAlign: 'left', margin: '-8px 0 12px', color: '#07875f' }}>
                  ✓ {editApkData.name} ({formatBytes(editApkData.size)}) — সেভ করলে সার্ভারে আপলোড হবে
                </p>
              )}

              <div className="publish-note" style={{ margin: '8px 0 16px' }}>
                <ShieldCheck size={16} />
                <span>
                  {lang === 'bn'
                    ? 'টিপস: Render ফ্রি সার্ভারে যেকোনো নতুন আপডেটের পরও আজীবন ডাউনলোড চালু রাখতে GitHub Releases বা Google Drive-এর ডাইরেক্ট APK লিংক বসানো সবচেয়ে স্থায়ী সমাধান।'
                    : 'Tip: For permanent downloads that never reset when Render restarts, paste a direct APK URL from GitHub Releases or Google Drive.'}
                </span>
              </div>

              {editSaving && editApkData && (
                <div className="upload-progress" style={{ margin: '12px 0 16px' }}>
                  <div>
                    <span>{lang === 'bn' ? 'APK ফাইল সার্ভারে আপলোড হচ্ছে...' : 'Uploading APK to server...'}</span>
                    <b>{editUploadProgress}%</b>
                  </div>
                  <div className="progress-track">
                    <i style={{ width: `${editUploadProgress}%` }} />
                  </div>
                </div>
              )}

              <button type="submit" className="primary-btn submit-btn" disabled={editSaving}>
                {editSaving ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{' '}
                {editSaving
                  ? editApkData
                    ? lang === 'bn'
                      ? `APK আপলোড হচ্ছে (${editUploadProgress}%)...`
                      : `Uploading APK (${editUploadProgress}%)...`
                    : lang === 'bn'
                    ? 'সেভ হচ্ছে...'
                    : 'Saving...'
                  : t.adminSave}
              </button>
            </form>
          </div>
        </div>
      )}

      {confirmTarget && (
        <div className="auth-backdrop" onClick={() => !confirmDeleting && setConfirmTarget(null)}>
          <div className="auth-modal confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="auth-modal-head">
              <div>
                <div className="eyebrow">{t.adminEyebrow}</div>
                <h2>
                  {confirmTarget.type === 'app'
                    ? lang === 'bn'
                      ? 'অ্যাপ ডিলিট করবেন?'
                      : 'Delete app?'
                    : lang === 'bn'
                    ? 'রিভিউ ডিলিট করবেন?'
                    : 'Delete review?'}
                </h2>
                <p>
                  {confirmTarget.type === 'app'
                    ? lang === 'bn'
                      ? `"${confirmTarget.label}" এবং এর APK ফাইল স্থায়ীভাবে মুছে যাবে।`
                      : `This will permanently delete "${confirmTarget.label}" and its uploaded APK.`
                    : lang === 'bn'
                    ? `"${confirmTarget.label}"-এর রিভিউটি স্থায়ীভাবে মুছে যাবে।`
                    : `This will permanently remove the review by "${confirmTarget.label}".`}
                </p>
              </div>
              <button
                type="button"
                className="auth-close"
                disabled={confirmDeleting}
                onClick={() => setConfirmTarget(null)}
                aria-label="Close confirmation"
              >
                <X size={16} />
              </button>
            </div>
            <div className="confirm-actions">
              <button
                type="button"
                className="secondary-btn"
                disabled={confirmDeleting}
                onClick={() => setConfirmTarget(null)}
              >
                {t.adminCancel}
              </button>
              <button
                type="button"
                className="danger-btn"
                disabled={confirmDeleting}
                onClick={executeConfirmedDelete}
              >
                {confirmDeleting ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}{' '}
                {t.adminDelete}
              </button>
            </div>
          </div>
        </div>
      )}

      {authModalOpen && (
        <div className="auth-backdrop" onClick={() => setAuthModalOpen(false)}>
          <div className="auth-modal" onClick={(e) => e.stopPropagation()}>
            <div className="auth-modal-head">
              <div>
                <div className="eyebrow">{t.authEyebrow}</div>
                <h2>{t.authTitle}</h2>
                <p>{t.authDesc}</p>
              </div>
              <button className="auth-close" onClick={() => setAuthModalOpen(false)} aria-label="Close sign in">
                <X size={16} />
              </button>
            </div>

            <button
              type="button"
              className="google-btn"
              onClick={handleGoogleSignIn}
              disabled={authLoading}
            >
              {authLoading ? <LoaderCircle className="spin" size={18} /> : <GoogleLogoIcon />}
              <span>{authLoading ? t.signingIn : t.googleSignInBtn}</span>
            </button>

            {domainAuthError && (
              <div className="domain-help-box">
                <strong>{t.domainAuthTitle}</strong>
                <p>{t.domainAuthDesc}</p>
                <div className="domain-copy-row">
                  <code>{window.location.hostname}</code>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyTextUniversally(window.location.hostname);
                      setToast(ok ? `${window.location.hostname} copied!` : window.location.hostname);
                    }}
                  >
                    {t.copyDomain}
                  </button>
                </div>
                <a
                  className="domain-help-link"
                  href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/settings`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t.openFirebaseAuth} <ArrowUpRight size={14} />
                </a>
              </div>
            )}
          </div>
        </div>
      )}

      <main className="main-wrap">
        {!selectedApp && loadingAppDetail && (
          <section className="detail-page">
            <div className="empty-state">
              <div className="empty-icon">
                <LoaderCircle className="spin" size={26} />
              </div>
              <h3>{lang === 'bn' ? 'অ্যাপের তথ্য লোড হচ্ছে...' : 'Loading app details...'}</h3>
              <p>{lang === 'bn' ? 'অনুগ্রহ করে একটু অপেক্ষা করো।' : 'Please wait a moment.'}</p>
            </div>
          </section>
        )}

        {!selectedApp && !loadingAppDetail && appNotFoundId && (
          <section className="detail-page">
            <div className="empty-state">
              <div className="empty-icon">
                <Smartphone size={27} />
              </div>
              <h3>{lang === 'bn' ? 'এই অ্যাপটি পাওয়া যায়নি' : 'App not found'}</h3>
              <p>
                {lang === 'bn'
                  ? 'লিংকটি ভুল হতে পারে অথবা অ্যাপটি মুছে ফেলা বা লুকানো হয়েছে।'
                  : 'The shared link may be invalid, or the app was removed or hidden.'}
              </p>
              <button className="primary-btn" onClick={goHome}>
                <ArrowLeft size={16} /> {t.backExplore}
              </button>
            </div>
          </section>
        )}

        {!selectedApp && !loadingAppDetail && !appNotFoundId && view === 'home' && (
          <>
            <section className="hero">
              <div className="hero-copy">
                <div className="eyebrow">
                  <Earth size={14} /> {t.heroEyebrow}
                </div>
                <h1>
                  {t.heroTitleTop}
                  <br />
                  <span>{t.heroTitleAccent}</span>
                </h1>
                <p>{t.heroDesc}</p>
                <div className="hero-buttons">
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={18} /> {t.heroCtaPublish}
                  </button>
                  <button
                    className="secondary-btn"
                    onClick={() => document.getElementById('explore')?.scrollIntoView({ behavior: 'smooth' })}
                  >
                    {t.heroCtaExplore} <ArrowDownToLine size={16} />
                  </button>
                </div>
                <div className="hero-proof">
                  <span>
                    <ShieldCheck size={15} /> {t.heroProofPublic}
                  </span>
                  <span>
                    <Link2 size={15} /> {t.heroProofLinks}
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
                    <small>{t.heroCardGameSub}</small>
                  </div>
                  <span className="tiny-star">★ 4.9</span>
                </div>
                <div className="floating-card card-front">
                  <div className="app-symbol">
                    <CloudUpload size={31} />
                  </div>
                  <b>{t.heroCardFrontTitle}</b>
                  <small>{t.heroCardFrontSub}</small>
                  <div className="fake-progress">
                    <i />
                  </div>
                  <small className="blue-small">{t.heroCardFrontTag}</small>
                </div>
              </div>
            </section>

            <section className="stats-strip">
              <div>
                <b>{apps.length}</b>
                <span>{t.statPublicApps}</span>
              </div>
              <div>
                <b>{t.statOpen}</b>
                <span>{t.statForCreators}</span>
              </div>
              <div>
                <b>{t.statOneLink}</b>
                <span>{t.statShareAnywhere}</span>
              </div>
            </section>

            <section id="explore" className="explore-section">
              <div className="section-heading">
                <div>
                  <div className="eyebrow">{t.discoverEyebrow}</div>
                  <h2>{t.exploreHeading}</h2>
                  <p>{t.exploreSub}</p>
                </div>
                <span className="live-label">
                  <i /> {t.publicDirectory}
                </span>
              </div>

              <div className="search-box">
                <Search size={19} />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.searchPlaceholder}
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
                    {translateCategory(item, lang)}
                  </button>
                ))}
              </div>

              {loadingApps ? (
                <div className="loading">
                  <LoaderCircle className="spin" size={18} /> {t.loadingApps}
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
                        <span className="category-tag">{translateCategory(app.category, lang)}</span>
                      </div>
                      <div className="app-card-body">
                        <h3>{app.name}</h3>
                        <p>{app.description}</p>
                        <div className="card-meta">
                          <span className="card-dev">{app.developer || 'Independent creator'}</span>
                          <span className="card-meta-right">
                            <span className="card-downloads">
                              <ArrowDownToLine size={12} /> {(app.downloads || 0).toLocaleString()}
                            </span>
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
                  <h3>{searchQuery || category !== 'All apps' ? t.noMatchingTitle : t.noAppsTitle}</h3>
                  <p>{searchQuery || category !== 'All apps' ? t.noMatchingDesc : t.noAppsDesc}</p>
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={17} /> {t.publishBtnShort}
                  </button>
                </div>
              )}
            </section>
          </>
        )}

        {!selectedApp && view === 'admin' && (
          <section className="form-page admin-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> {t.backExplore}
            </button>
            <div className="form-intro studio-header-row">
              <div>
                <div className="eyebrow">{t.adminEyebrow}</div>
                <h1>{t.adminTitle}</h1>
                <p>{t.adminDesc}</p>
              </div>
              {user && (
                <button className="secondary-btn" onClick={handleSignOut}>
                  <LogOut size={15} /> {t.signOut}
                </button>
              )}
            </div>

            {!user ? (
              <div className="admin-gate-card">
                <div className="eyebrow">{t.adminEyebrow}</div>
                <h2>{t.adminGateTitle}</h2>
                <p>{t.adminGateDesc}</p>
                <button
                  type="button"
                  className="google-btn"
                  onClick={handleGoogleSignIn}
                  disabled={authLoading}
                >
                  {authLoading ? <LoaderCircle className="spin" size={18} /> : <GoogleLogoIcon />}
                  <span>{authLoading ? t.signingIn : t.googleSignInBtn}</span>
                </button>

                {domainAuthError && (
                  <div className="domain-help-box">
                    <strong>{t.domainAuthTitle}</strong>
                    <p>{t.domainAuthDesc}</p>
                    <div className="domain-copy-row">
                      <code>{window.location.hostname}</code>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextUniversally(window.location.hostname);
                          setToast(ok ? `${window.location.hostname} copied!` : window.location.hostname);
                        }}
                      >
                        {t.copyDomain}
                      </button>
                    </div>
                    <a
                      className="domain-help-link"
                      href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/settings`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {t.openFirebaseAuth} <ArrowUpRight size={14} />
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <>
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
                        <span>{t.adminTotalApps}</span>
                      </div>
                      <div>
                        <b>{adminData.stats.publishedApps}</b>
                        <span>{t.adminPublished}</span>
                      </div>
                      <div>
                        <b>{adminData.stats.hiddenApps}</b>
                        <span>{t.adminHidden}</span>
                      </div>
                      <div>
                        <b>{adminData.stats.totalDownloads}</b>
                        <span>{t.adminDownloads}</span>
                      </div>
                      <div>
                        <b>{adminData.stats.totalReviews}</b>
                        <span>{t.adminReviews}</span>
                      </div>
                    </div>

                    <div className="admin-tabs">
                      <button
                        type="button"
                        className={`admin-tab-btn ${adminTab === 'apps' ? 'active' : ''}`}
                        onClick={() => setAdminTab('apps')}
                      >
                        <Smartphone size={15} /> {t.adminTabApps} ({adminData.apps.length})
                      </button>
                      <button
                        type="button"
                        className={`admin-tab-btn ${adminTab === 'reviews' ? 'active' : ''}`}
                        onClick={() => setAdminTab('reviews')}
                      >
                        <Star size={15} /> {t.adminTabReviews} ({adminData.reviews.length})
                      </button>
                      <button
                        type="button"
                        className={`admin-tab-btn ${adminTab === 'github' ? 'active' : ''}`}
                        onClick={() => setAdminTab('github')}
                      >
                        <GitBranch size={15} /> {t.adminTabGithub}
                      </button>
                    </div>

                    {adminTab === 'apps' && (
                      <div className="admin-panel">
                        <div className="admin-heading">
                          <h2>{t.adminTabApps}</h2>
                          <button className="secondary-btn" onClick={fetchAdminOverview}>
                            <RefreshCw size={14} /> {t.adminRefresh}
                          </button>
                        </div>

                        <div className="admin-toolbar">
                          <div className="admin-search-input">
                            <Search size={15} />
                            <input
                              value={adminSearch}
                              onChange={(e) => setAdminSearch(e.target.value)}
                              placeholder={t.adminSearchPh}
                            />
                          </div>
                          <div className="admin-filter-group">
                            {(['all', 'public', 'hidden'] as const).map((statusKey) => (
                              <button
                                key={statusKey}
                                type="button"
                                className={`admin-filter-btn ${adminFilter === statusKey ? 'active' : ''}`}
                                onClick={() => setAdminFilter(statusKey)}
                              >
                                {statusKey === 'all'
                                  ? t.adminFilterAll
                                  : statusKey === 'public'
                                  ? t.adminFilterPublic
                                  : t.adminFilterHidden}
                              </button>
                            ))}
                          </div>
                        </div>

                        {filteredAdminApps.length ? (
                          filteredAdminApps.map((app) => (
                            <div key={app.id} className="admin-row">
                              <div className="admin-row-left">
                                <div className="admin-app-thumb">
                                  {app.iconUrl ? (
                                    <img src={app.iconUrl} alt={app.name} referrerPolicy="no-referrer" />
                                  ) : (
                                    <Smartphone size={20} />
                                  )}
                                </div>
                                <div className="admin-row-info">
                                  <b>{app.name}</b>
                                  <small>
                                    {translateCategory(app.category, lang)} · v{app.version} · {app.size || '—'} ·{' '}
                                    {(app.downloads || 0).toLocaleString()} {t.downloadsWord}
                                  </small>
                                  <small>{app.packageName || app.developer || 'Creator'}</small>
                                  <span className={app.status === 'public' ? 'admin-status live' : 'admin-status'}>
                                    {app.status === 'public' ? t.adminFilterPublic : t.adminFilterHidden}
                                  </span>
                                </div>
                              </div>

                              <div className="admin-actions">
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={() => openAppDetail(app)}
                                  title={t.openPage}
                                >
                                  <ArrowUpRight size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={() => handleCopyShareLink(app)}
                                  title={t.copyShareLink}
                                >
                                  <Copy size={14} />
                                </button>
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={() => setEditingApp({ ...app })}
                                >
                                  <Pencil size={13} /> {t.adminEdit}
                                </button>
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  onClick={() => handleToggleAppVisibility(app)}
                                >
                                  {app.status === 'public' ? <EyeOff size={13} /> : <Eye size={13} />}{' '}
                                  {app.status === 'public' ? t.adminHide : t.adminPublish}
                                </button>
                                <button
                                  type="button"
                                  className="danger-btn"
                                  onClick={() => requestDeleteApp(app)}
                                >
                                  <Trash2 size={13} /> {t.adminDelete}
                                </button>
                              </div>
                            </div>
                          ))
                        ) : (
                          <p className="signin-hint">{t.adminNoApps}</p>
                        )}
                      </div>
                    )}

                    {adminTab === 'reviews' && (
                      <div className="admin-panel">
                        <h2>{t.adminTabReviews}</h2>
                        {adminData.reviews.length ? (
                          adminData.reviews.map((rev) => {
                            const matchedApp = adminData.apps.find((a) => a.id === rev.appId);
                            return (
                              <div key={rev.id} className="admin-row">
                                <div className="admin-row-info">
                                  <b>
                                    {rev.userName} · {'★'.repeat(rev.rating)}
                                  </b>
                                  <small>{rev.comment}</small>
                                  <span className="signin-hint" style={{ textAlign: 'left', margin: 0 }}>
                                    App: {matchedApp?.name || rev.appId}
                                  </span>
                                </div>
                                <button type="button" className="danger-btn" onClick={() => requestDeleteReview(rev)}>
                                  <Trash2 size={13} /> {t.adminDelete}
                                </button>
                              </div>
                            );
                          })
                        ) : (
                          <p className="signin-hint">{t.adminNoReviews}</p>
                        )}
                      </div>
                    )}

                    {adminTab === 'github' && (
                      <div className="admin-panel">
                        <h2>{t.githubTitle}</h2>
                        <p className="signin-hint" style={{ textAlign: 'left', margin: '0 0 16px' }}>
                          {t.githubSub}
                        </p>

                        <form className="github-form" onSubmit={handleSaveGitHubConfig}>
                          <div>
                            <label>{t.githubWebhookUrl}</label>
                            <div className="webhook-copy-row">
                              <code>{webhookEndpointUrl}</code>
                              <button
                                type="button"
                                className="secondary-btn"
                                onClick={async () => {
                                  const ok = await copyTextUniversally(webhookEndpointUrl);
                                  setToast(ok ? 'Webhook URL copied!' : webhookEndpointUrl);
                                }}
                              >
                                <Copy size={14} />
                              </button>
                            </div>
                          </div>

                          <label>
                            {t.githubRepoLabel}
                            <input
                              value={ghForm.repoUrl}
                              onChange={(e) => setGhForm({ ...ghForm, repoUrl: e.target.value })}
                              placeholder="https://github.com/username/appnest"
                            />
                          </label>

                          <div className="form-two">
                            <label>
                              {t.githubBranchLabel}
                              <input
                                value={ghForm.branch}
                                onChange={(e) => setGhForm({ ...ghForm, branch: e.target.value })}
                                placeholder="main"
                              />
                            </label>

                            <label>
                              {t.githubSecretLabel}
                              <div className="github-secret-row">
                                <input
                                  value={ghForm.webhookSecret}
                                  onChange={(e) => setGhForm({ ...ghForm, webhookSecret: e.target.value })}
                                  placeholder="Optional HMAC secret"
                                />
                                <button type="button" className="secondary-btn" onClick={generateSecretToken}>
                                  {t.githubGenerateSecret}
                                </button>
                              </div>
                            </label>
                          </div>

                          <div className="github-status-box">
                            <b>{t.githubLastStatus}</b>
                            <span>
                              Git checkout:{' '}
                              {adminData.github?.gitConnected
                                ? 'Connected (.git detected)'
                                : 'Not attached (use .github/workflows/deploy.yml or git-cloned Node server)'}
                            </span>
                            {adminData.github?.lastSyncAt && (
                              <span>Last event: {new Date(adminData.github.lastSyncAt).toLocaleString()}</span>
                            )}
                            {adminData.github?.lastCommitMessage && (
                              <span>Commit: {adminData.github.lastCommitMessage}</span>
                            )}
                            {adminData.github?.lastSyncStatus && (
                              <span>Status: {adminData.github.lastSyncStatus}</span>
                            )}
                          </div>

                          <div className="github-action-row">
                            <button type="submit" className="primary-btn" disabled={ghSaving}>
                              {ghSaving ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}{' '}
                              {t.githubSaveConfig}
                            </button>
                            <button
                              type="button"
                              className="secondary-btn"
                              disabled={ghSyncing}
                              onClick={handleManualGitHubSync}
                            >
                              {ghSyncing ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}{' '}
                              {t.githubSyncNow}
                            </button>
                          </div>

                          <div className="publish-note">
                            <GitBranch size={18} />
                            <span>{t.githubWorkflowNote}</span>
                          </div>
                        </form>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}

        {!selectedApp && view === 'publish' && (
          <section className="form-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> {t.backExplore}
            </button>
            <div className="form-intro">
              <div className="eyebrow">{t.creatorStudio}</div>
              <h1>{t.publishTitle}</h1>
              <p>{t.publishDesc}</p>
            </div>

            <form className="publish-form" onSubmit={handlePublishSubmit}>
              <div className="form-section-title">
                <span>01</span>
                <div>
                  <b>{t.step01Title}</b>
                  <small>{t.step01Desc}</small>
                </div>
              </div>

              <div className="apk-dropzone">
                <label style={{ marginBottom: 6 }}>
                  {t.apkLabel}
                  <input
                    type="file"
                    accept=".apk,application/vnd.android.package-archive,application/octet-stream,*/*"
                    onChange={handleApkChange}
                  />
                </label>
                <p className="signin-hint" style={{ textAlign: 'left', marginTop: 4 }}>
                  {parsingApk
                    ? t.apkReading
                    : apkData
                    ? `${apkData.name} · ${formatBytes(apkData.size)} · ${t.apkReady}`
                    : t.apkHint}
                </p>
              </div>

              {apkAutoSummary && (
                <div className="apk-detected-banner">
                  <BadgeCheck size={16} />
                  <span>
                    <strong>{t.autoDetected}</strong> {apkAutoSummary}
                  </span>
                </div>
              )}

              <div className="form-section-title separated">
                <span>02</span>
                <div>
                  <b>{t.step02Title}</b>
                  <small>{t.step02Desc}</small>
                </div>
              </div>

              <label>
                {t.appNameLabel}
                <input
                  required
                  maxLength={70}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder={t.appNamePh}
                />
              </label>

              <label>
                {t.descLabel}
                <textarea
                  required
                  maxLength={500}
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder={t.descPh}
                />
              </label>

              <div className="form-two">
                <label>
                  {t.categoryLabel}
                  <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                    {CATEGORIES.slice(1).map((cat) => (
                      <option key={cat} value={cat}>
                        {translateCategory(cat, lang)}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  {t.versionLabel}
                  <input
                    value={form.version}
                    onChange={(e) => setForm({ ...form, version: e.target.value })}
                    placeholder="1.0.0"
                  />
                </label>
              </div>

              <div className="form-two">
                <label>
                  {t.sizeLabel}
                  <input
                    value={form.size}
                    onChange={(e) => setForm({ ...form, size: e.target.value })}
                    placeholder="e.g. 45 MB"
                  />
                </label>

                <label>
                  {t.developerLabel}
                  <input
                    value={form.developer}
                    onChange={(e) => setForm({ ...form, developer: e.target.value })}
                    placeholder={t.developerPh}
                  />
                </label>
              </div>

              <div className="form-two">
                <label>
                  {t.packageLabel}
                  <input
                    value={form.packageName}
                    onChange={(e) => setForm({ ...form, packageName: e.target.value })}
                    placeholder="com.example.myapp"
                  />
                </label>

                <label>
                  {t.androidReqLabel}
                  <input
                    value={form.minSdk}
                    onChange={(e) => setForm({ ...form, minSdk: e.target.value })}
                    placeholder="Android 7.0+"
                  />
                </label>
              </div>

              <label>
                {t.apkUrlLabel}
                <input
                  type="url"
                  value={form.apkUrl || ''}
                  onChange={(e) => setForm({ ...form, apkUrl: e.target.value })}
                  placeholder={t.apkUrlPh}
                />
              </label>

              <div className="form-section-title separated">
                <span>03</span>
                <div>
                  <b>{t.step03Title}</b>
                  <small>{t.step03Desc}</small>
                </div>
              </div>

              <label>
                {t.iconLabel}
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
                {t.screenshotsLabel}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/*"
                  multiple
                  onChange={handleScreenshotsChange}
                />
              </label>
              <p className="signin-hint">{t.screenshotsHint}</p>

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
                    <span>{t.uploadingApk}</span>
                    <b>{uploadProgress}%</b>
                  </div>
                  <div className="progress-track">
                    <i style={{ width: `${uploadProgress}%` }} />
                  </div>
                </div>
              )}

              <div className="publish-note">
                <ShieldCheck size={18} />
                <span>{t.publishNote}</span>
              </div>

              <button
                className="primary-btn submit-btn"
                disabled={submitting || parsingApk || (!apkData && !/^https?:\/\/.+/i.test((form.apkUrl || '').trim()))}
              >
                {submitting ? <LoaderCircle className="spin" size={18} /> : <CloudUpload size={18} />}{' '}
                {submitting ? `${t.uploadingPct} ${uploadProgress}%...` : t.uploadAndPublish}
              </button>

              {!user && <p className="signin-hint">{t.signInBeforePublish}</p>}
            </form>
          </section>
        )}

        {!selectedApp && view === 'mine' && (
          <section className="form-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> {t.backExplore}
            </button>
            <div className="form-intro studio-header-row">
              <div>
                <div className="eyebrow">{t.creatorStudio}</div>
                <h1>{t.myAppsTitle}</h1>
                <p>{t.myAppsDesc}</p>
              </div>
              {user && (
                <button className="secondary-btn" onClick={handleSignOut}>
                  <LogOut size={15} /> {t.signOut}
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
                        {translateCategory(app.category, lang)} · v{app.version} ·{' '}
                        {(app.downloads || 0).toLocaleString()} {t.downloadsWord}
                      </small>
                    </div>
                    <button onClick={() => openAppDetail(app)}>
                      {t.openPage} <ChevronRight size={16} />
                    </button>
                  </div>
                ))
              ) : (
                <div className="empty-state">
                  <h3>{t.noMyAppsTitle}</h3>
                  <p>{t.noMyAppsDesc}</p>
                  <button className="primary-btn" onClick={() => navigateTo('publish')}>
                    <Plus size={17} /> {t.publishBtnShort}
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {selectedApp && (
          <section className="detail-page">
            <button className="back-link" onClick={goHome}>
              <ArrowLeft size={16} /> {t.backApps}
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
                  {t.publicAppPage} <BadgeCheck size={14} />
                </div>
                <h1>{selectedApp.name}</h1>
                <p>
                  {selectedApp.developer || 'Independent creator'} · {translateCategory(selectedApp.category, lang)}
                </p>
                <div className="detail-stats">
                  <span>
                    <Star size={15} fill="#F5B942" color="#F5B942" /> {avgRating} ({reviews.length} {t.reviewsCount})
                  </span>
                  <span>
                    {t.versionWord} {selectedApp.version || '—'}
                  </span>
                  <span>{selectedApp.size || '—'}</span>
                  <span>
                    {(selectedApp.downloads || 0).toLocaleString()} {t.downloadsWord}
                  </span>
                </div>
              </div>
            </div>

            <div className="detail-actions">
              {!isDownloading ? (
                <button className="primary-btn download-btn" onClick={() => handleDownloadApp(selectedApp)}>
                  <ArrowDownToLine size={19} /> {t.downloadApk} {selectedApp.size ? `· ${selectedApp.size}` : ''}
                </button>
              ) : (
                <div className="download-live-box">
                  <div className="download-live-top">
                    <span>
                      {t.downloading} {selectedApp.name}...
                    </span>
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
                      {t.cancel}
                    </button>
                  </div>
                </div>
              )}

              <button className="secondary-btn" onClick={() => handleCopyShareLink()}>
                {copiedLink ? <Check size={17} /> : <Copy size={17} />}{' '}
                {copiedLink ? t.linkCopied : t.copyShareLink}
              </button>
            </div>

            <div className="detail-columns">
              <div className="detail-content">
                <section className="detail-panel">
                  <div className="panel-title">
                    <h2>{t.aboutApp}</h2>
                    <span className="category-tag">{translateCategory(selectedApp.category, lang)}</span>
                  </div>
                  <p className="description-text">{selectedApp.description}</p>
                </section>

                {!!selectedApp.screenshots?.length && (
                  <section className="detail-panel">
                    <div className="panel-title">
                      <h2>{t.appScreenshots}</h2>
                      <span className="review-count">{t.tapPhotoZoom}</span>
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
                    <h2>{t.userReviews}</h2>
                    <span className="review-count">
                      {reviews.length} {t.reviewsCount}
                    </span>
                  </div>

                  <form className="review-form" onSubmit={handleReviewSubmit}>
                    <div className="rating-picker">
                      <span>{t.yourRating}</span>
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
                      placeholder={t.reviewPh}
                    />
                    <button className="primary-btn review-submit" disabled={submitting || !reviewComment.trim()}>
                      <Send size={15} /> {t.postReview}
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
                    <div className="no-reviews">{t.noReviews}</div>
                  )}
                </section>
              </div>

              <aside className="detail-sidebar">
                <div className="side-panel">
                  <h3>{t.appDetails}</h3>
                  <div>
                    <span>{t.versionLabel}</span>
                    <b>{selectedApp.version || '—'}</b>
                  </div>
                  <div>
                    <span>{t.sizeLabel}</span>
                    <b>{selectedApp.size || '—'}</b>
                  </div>
                  {selectedApp.packageName && (
                    <div>
                      <span>{t.packageLabel}</span>
                      <b>{selectedApp.packageName}</b>
                    </div>
                  )}
                  {selectedApp.minSdk && (
                    <div>
                      <span>{t.requiresWord}</span>
                      <b>{selectedApp.minSdk}</b>
                    </div>
                  )}
                  <div>
                    <span>{t.categoryLabel}</span>
                    <b>{translateCategory(selectedApp.category, lang)}</b>
                  </div>
                  <div>
                    <span>{t.developerLabel}</span>
                    <b>{selectedApp.developer || 'Independent creator'}</b>
                  </div>
                  <div>
                    <span>{t.downloadsLabel}</span>
                    <b>{(selectedApp.downloads || 0).toLocaleString()}</b>
                  </div>
                  <div>
                    <span>{t.publishedWord}</span>
                    <b>{new Date(selectedApp.createdAt).toLocaleDateString()}</b>
                  </div>
                </div>

                <div className="side-panel share-panel">
                  <div className="share-icon">
                    <Link2 size={18} />
                  </div>
                  <h3>{t.shareThisApp}</h3>
                  <p>{t.shareThisDesc}</p>
                  <div className="share-url-preview">
                    <span>{getRealShareUrl(selectedApp)}</span>
                  </div>
                  <button className="secondary-btn full-btn" onClick={() => handleCopyShareLink()}>
                    {copiedLink ? <Check size={15} /> : <Copy size={15} />}{' '}
                    {copiedLink ? t.copiedShort : t.copyPublicLink}
                  </button>
                </div>
              </aside>
            </div>
          </section>
        )}
      </main>

      <footer>
        <div className="footer-inner">
          <div className="brand footer-brand" onClick={handleFooterSecretTap}>
            <span className="brand-mark">
              <Zap size={18} fill="currentColor" />
            </span>
            <span>
              App<span className="brand-blue">Nest</span>
              <small>{t.brandSub}</small>
            </span>
          </div>
          <p>{t.footerTagline}</p>
          <span>© {new Date().getFullYear()} AppNest</span>
        </div>
      </footer>
    </div>
  );
}
