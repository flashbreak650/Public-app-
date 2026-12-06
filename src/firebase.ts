import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import { AdminOverview, AppItem, GitHubSyncConfig, ReviewItem, UserSession } from './types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(error instanceof Error ? error.message : JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

function toIsoDate(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (val && typeof val === 'object' && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string' && val) {
    return val;
  }
  return new Date().toISOString();
}

function generateSafeId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const FIRESTORE_APK_CHUNK_SIZE = 700 * 1024;
const MAX_FIRESTORE_APK_CHUNKS = 120;

function uint8ToBase64Chunk(bytes: Uint8Array): string {
  const SLICE = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += SLICE) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + SLICE)));
  }
  return btoa(parts.join(''));
}

function base64ToUint8Chunk(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function docToAppItem(id: string, data: Record<string, unknown>, screenshots: string[] = []): AppItem {
  return {
    id,
    name: String(data.name || ''),
    description: String(data.description || ''),
    category: String(data.category || 'Games'),
    version: String(data.version || '1.0.0'),
    size: String(data.size || ''),
    developer: String(data.developer || ''),
    packageName: String(data.packageName || ''),
    minSdk: String(data.minSdk || ''),
    downloads: typeof data.downloads === 'number' ? data.downloads : 0,
    iconUrl: String(data.iconUrl || ''),
    screenshots,
    screenshotCount: typeof data.screenshotCount === 'number' ? data.screenshotCount : screenshots.length,
    fileName: String(data.fileName || ''),
    fileSize: typeof data.fileSize === 'number' ? data.fileSize : 0,
    downloadPath: String(data.downloadPath || ''),
    ownerId: String(data.ownerId || ''),
    ownerName: String(data.ownerName || ''),
    status: data.status === 'hidden' ? 'hidden' : 'public',
    createdAt: toIsoDate(data.createdAt),
  };
}

function docToReviewItem(id: string, appId: string, data: Record<string, unknown>): ReviewItem {
  return {
    id,
    appId,
    userId: String(data.userId || ''),
    userName: String(data.userName || 'User'),
    rating: typeof data.rating === 'number' ? data.rating : 5,
    comment: String(data.comment || ''),
    createdAt: toIsoDate(data.createdAt),
  };
}

export function toUserSession(user: User): UserSession {
  return {
    userId: user.uid,
    name: user.displayName || user.email?.split('@')[0] || 'Google User',
    email: user.email || '',
    photoUrl: user.photoURL || '',
  };
}

export async function syncUserProfileDoc(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const cleanName = (user.displayName || user.email?.split('@')[0] || 'Google User').slice(0, 120);
  const cleanEmail = (user.email || '').slice(0, 200);
  const cleanPhoto = (user.photoURL || '').slice(0, 500);

  if (!cleanEmail || !user.emailVerified) return;

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        name: cleanName,
        email: cleanEmail,
        photoUrl: cleanPhoto,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: cleanName,
        email: cleanEmail,
        photoUrl: cleanPhoto,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function signInWithGoogleOneClick(): Promise<UserSession> {
  const result = await signInWithPopup(auth, googleProvider);
  try {
    await syncUserProfileDoc(result.user);
  } catch {
    // Non-blocking if profile write encounters transient rule/network issue
  }
  return toUserSession(result.user);
}

export async function signOutGoogle(): Promise<void> {
  await signOut(auth);
}

export function subscribeToAuth(
  onUser: (session: UserSession | null) => void
): () => void {
  return onAuthStateChanged(auth, (firebaseUser) => {
    if (firebaseUser) {
      onUser(toUserSession(firebaseUser));
    } else {
      onUser(null);
    }
  });
}

export async function fetchPublicAppsFromFirestore(): Promise<AppItem[]> {
  const path = 'apps';
  try {
    const q = query(collection(db, 'apps'), where('status', '==', 'public'), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => docToAppItem(d.id, d.data() as Record<string, unknown>));
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchMyAppsFromFirestore(uid: string): Promise<AppItem[]> {
  const path = 'apps';
  try {
    const q = query(collection(db, 'apps'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => docToAppItem(d.id, d.data() as Record<string, unknown>));
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function fetchAppByIdFromFirestore(appId: string): Promise<AppItem | null> {
  const path = `apps/${appId}`;
  try {
    const snap = await getDoc(doc(db, 'apps', appId));
    if (!snap.exists()) return null;

    let screenshots: string[] = [];
    try {
      const shotSnap = await getDocs(query(collection(db, 'apps', appId, 'screenshots'), limit(8)));
      screenshots = shotSnap.docs
        .map((s) => s.data() as { index?: number; dataUrl?: string })
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        .map((s) => String(s.dataUrl || ''))
        .filter(Boolean);
    } catch {
      screenshots = [];
    }

    return docToAppItem(snap.id, snap.data() as Record<string, unknown>, screenshots);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function createAppInFirestore(input: {
  id?: string;
  name: string;
  description: string;
  category: string;
  version: string;
  size: string;
  developer: string;
  packageName: string;
  minSdk: string;
  iconUrl: string;
  screenshots: string[];
  fileName: string;
  fileSize: number;
  downloadPath: string;
  ownerId: string;
  ownerName: string;
}): Promise<AppItem> {
  const appId = input.id && /^[a-zA-Z0-9_\-]+$/.test(input.id) ? input.id : generateSafeId();
  const path = `apps/${appId}`;
  const validShots = input.screenshots.slice(0, 8).filter((s) => s.length >= 10 && s.length <= 500000);

  const payload = {
    id: appId,
    name: input.name.trim().slice(0, 100) || 'App',
    description: input.description.trim().slice(0, 1000) || 'Android application',
    category: input.category.trim().slice(0, 50) || 'Games',
    version: input.version.trim().slice(0, 40) || '1.0.0',
    size: input.size.trim().slice(0, 40),
    developer: input.developer.trim().slice(0, 120),
    packageName: input.packageName.trim().slice(0, 160),
    minSdk: input.minSdk.trim().slice(0, 50),
    downloads: 0,
    iconUrl: input.iconUrl.slice(0, 220000),
    screenshotCount: validShots.length,
    fileName: input.fileName.trim().slice(0, 160) || 'app.apk',
    fileSize: Math.max(0, Math.round(input.fileSize || 0)),
    downloadPath: input.downloadPath.trim().slice(0, 1000),
    ownerId: input.ownerId,
    ownerName: input.ownerName.trim().slice(0, 120) || 'Creator',
    status: 'public' as const,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'apps', appId), payload);
    for (let i = 0; i < validShots.length; i++) {
      await setDoc(doc(db, 'apps', appId, 'screenshots', `shot-${i}`), {
        appId,
        index: i,
        dataUrl: validShots[i],
        createdAt: serverTimestamp(),
      });
    }
    return {
      ...payload,
      screenshots: validShots,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateAppInFirestore(
  appId: string,
  patch: Partial<{
    name: string;
    description: string;
    category: string;
    version: string;
    size: string;
    developer: string;
    packageName: string;
    minSdk: string;
    downloadPath: string;
    fileName: string;
    fileSize: number;
    status: 'public' | 'hidden';
  }>
): Promise<void> {
  const path = `apps/${appId}`;
  const updateBody: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof patch.name === 'string' && patch.name.trim()) updateBody.name = patch.name.trim().slice(0, 100);
  if (typeof patch.description === 'string' && patch.description.trim()) {
    updateBody.description = patch.description.trim().slice(0, 1000);
  }
  if (typeof patch.category === 'string' && patch.category.trim()) updateBody.category = patch.category.trim().slice(0, 50);
  if (typeof patch.version === 'string' && patch.version.trim()) updateBody.version = patch.version.trim().slice(0, 40);
  if (typeof patch.size === 'string') updateBody.size = patch.size.trim().slice(0, 40);
  if (typeof patch.developer === 'string') updateBody.developer = patch.developer.trim().slice(0, 120);
  if (typeof patch.packageName === 'string') updateBody.packageName = patch.packageName.trim().slice(0, 160);
  if (typeof patch.minSdk === 'string') updateBody.minSdk = patch.minSdk.trim().slice(0, 50);
  if (typeof patch.downloadPath === 'string' && patch.downloadPath.trim()) {
    updateBody.downloadPath = patch.downloadPath.trim().slice(0, 1000);
  }
  if (typeof patch.fileName === 'string' && patch.fileName.trim()) {
    updateBody.fileName = patch.fileName.trim().slice(0, 160);
  }
  if (typeof patch.fileSize === 'number' && patch.fileSize >= 0) {
    updateBody.fileSize = Math.round(patch.fileSize);
  }
  if (patch.status === 'public' || patch.status === 'hidden') updateBody.status = patch.status;

  try {
    await updateDoc(doc(db, 'apps', appId), updateBody);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function incrementAppDownloadInFirestore(appId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'apps', appId), {
      downloads: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking download count update
  }
}

export async function uploadApkChunksToFirestore(
  appId: string,
  bytes: Uint8Array,
  onProgress?: (percent: number) => void
): Promise<void> {
  const path = `apps/${appId}/apkChunks`;
  const totalChunks = Math.max(1, Math.ceil(bytes.byteLength / FIRESTORE_APK_CHUNK_SIZE));
  if (totalChunks > MAX_FIRESTORE_APK_CHUNKS) {
    throw new Error('APK ফাইলটি সর্বোচ্চ ৮০ MB-এর মধ্যে হতে হবে।');
  }

  try {
    // Clean any previous chunks before uploading updated APK
    const existingSnap = await getDocs(query(collection(db, 'apps', appId, 'apkChunks'), limit(150)));
    for (let i = 0; i < existingSnap.docs.length; i += 6) {
      await Promise.all(existingSnap.docs.slice(i, i + 6).map((d) => deleteDoc(d.ref)));
    }

    let completed = 0;
    const CONCURRENCY = 4;
    for (let start = 0; start < totalChunks; start += CONCURRENCY) {
      const batchIndices: number[] = [];
      for (let idx = start; idx < Math.min(totalChunks, start + CONCURRENCY); idx++) {
        batchIndices.push(idx);
      }
      await Promise.all(
        batchIndices.map(async (idx) => {
          const slice = bytes.subarray(
            idx * FIRESTORE_APK_CHUNK_SIZE,
            Math.min((idx + 1) * FIRESTORE_APK_CHUNK_SIZE, bytes.byteLength)
          );
          const data = uint8ToBase64Chunk(slice);
          await setDoc(doc(db, 'apps', appId, 'apkChunks', `chunk-${idx}`), {
            appId,
            index: idx,
            totalChunks,
            data,
            createdAt: serverTimestamp(),
          });
          completed += 1;
          onProgress?.(Math.min(100, Math.round((completed / totalChunks) * 100)));
        })
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function downloadApkFromFirestoreClient(
  appId: string,
  onProgress?: (receivedBytes: number, totalBytes: number) => void
): Promise<Uint8Array | null> {
  const path = `apps/${appId}/apkChunks`;
  try {
    const snap = await getDocs(query(collection(db, 'apps', appId, 'apkChunks'), limit(150)));
    if (snap.empty) return null;

    const chunks = snap.docs
      .map((d) => d.data() as { index?: number; totalChunks?: number; data?: string })
      .filter((c) => typeof c.index === 'number' && typeof c.data === 'string' && c.data.length > 0)
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    if (!chunks.length) return null;
    const expectedTotal = chunks[0].totalChunks ?? chunks.length;
    if (chunks.length < expectedTotal) return null;

    const decodedParts: Uint8Array[] = [];
    let totalLen = 0;
    const approxTotal = chunks.length * FIRESTORE_APK_CHUNK_SIZE;
    for (const part of chunks) {
      const decoded = base64ToUint8Chunk(part.data || '');
      decodedParts.push(decoded);
      totalLen += decoded.byteLength;
      onProgress?.(totalLen, Math.max(totalLen, approxTotal));
    }

    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of decodedParts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    onProgress?.(totalLen, totalLen);
    return merged;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteAppFromFirestore(appId: string): Promise<void> {
  const path = `apps/${appId}`;
  try {
    const shotSnap = await getDocs(query(collection(db, 'apps', appId, 'screenshots'), limit(20)));
    for (const d of shotSnap.docs) {
      await deleteDoc(d.ref);
    }
    const chunkSnap = await getDocs(query(collection(db, 'apps', appId, 'apkChunks'), limit(150)));
    for (let i = 0; i < chunkSnap.docs.length; i += 6) {
      await Promise.all(chunkSnap.docs.slice(i, i + 6).map((d) => deleteDoc(d.ref)));
    }
    const revSnap = await getDocs(query(collection(db, 'apps', appId, 'reviews'), limit(200)));
    for (const d of revSnap.docs) {
      await deleteDoc(d.ref);
    }
    await deleteDoc(doc(db, 'apps', appId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchReviewsFromFirestore(appId: string): Promise<ReviewItem[]> {
  const path = `apps/${appId}/reviews`;
  try {
    const snap = await getDocs(query(collection(db, 'apps', appId, 'reviews'), limit(100)));
    const items = snap.docs.map((d) => docToReviewItem(d.id, appId, d.data() as Record<string, unknown>));
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createReviewInFirestore(
  appId: string,
  rating: number,
  comment: string,
  user: UserSession
): Promise<ReviewItem> {
  const reviewId = generateSafeId();
  const path = `apps/${appId}/reviews/${reviewId}`;
  const safeRating = Math.max(1, Math.min(5, Math.round(rating || 5)));
  const safeComment = comment.trim().slice(0, 1000);
  const safeUserName = (user.name || user.email?.split('@')[0] || 'User').trim().slice(0, 120);

  try {
    await setDoc(doc(db, 'apps', appId, 'reviews', reviewId), {
      id: reviewId,
      appId,
      userId: user.userId,
      userName: safeUserName,
      rating: safeRating,
      comment: safeComment,
      createdAt: serverTimestamp(),
    });
    return {
      id: reviewId,
      appId,
      userId: user.userId,
      userName: safeUserName,
      rating: safeRating,
      comment: safeComment,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteReviewFromFirestore(appId: string, reviewId: string): Promise<void> {
  const path = `apps/${appId}/reviews/${reviewId}`;
  try {
    await deleteDoc(doc(db, 'apps', appId, 'reviews', reviewId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchAdminDataFromFirestore(serverGithub?: Partial<GitHubSyncConfig>): Promise<AdminOverview> {
  const appsPath = 'apps';
  try {
    const appsSnap = await getDocs(query(collection(db, 'apps'), limit(200)));
    const apps = appsSnap.docs
      .map((d) => docToAppItem(d.id, d.data() as Record<string, unknown>))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const reviewBatches = await Promise.all(
      apps.map(async (item) => {
        try {
          return await fetchReviewsFromFirestore(item.id);
        } catch {
          return [] as ReviewItem[];
        }
      })
    );
    const reviews = reviewBatches
      .flat()
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    let githubCfg: GitHubSyncConfig = {
      repoUrl: serverGithub?.repoUrl || '',
      branch: serverGithub?.branch || 'main',
      webhookSecret: serverGithub?.webhookSecret || '',
      lastSyncAt: serverGithub?.lastSyncAt || '',
      lastSyncStatus: serverGithub?.lastSyncStatus || '',
      lastCommitMessage: serverGithub?.lastCommitMessage || '',
      gitConnected: Boolean(serverGithub?.gitConnected),
    };

    try {
      const ghSnap = await getDoc(doc(db, 'settings', 'github'));
      if (ghSnap.exists()) {
        const g = ghSnap.data() as Record<string, unknown>;
        githubCfg = {
          ...githubCfg,
          repoUrl: String(g.repoUrl ?? githubCfg.repoUrl),
          branch: String(g.branch ?? githubCfg.branch) || 'main',
          webhookSecret: String(g.webhookSecret ?? githubCfg.webhookSecret),
        };
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, 'settings/github');
    }

    const publishedApps = apps.filter((a) => a.status === 'public').length;
    const totalDownloads = apps.reduce((sum, a) => sum + (a.downloads || 0), 0);

    return {
      stats: {
        totalApps: apps.length,
        publishedApps,
        hiddenApps: apps.length - publishedApps,
        totalDownloads,
        totalReviews: reviews.length,
      },
      apps,
      reviews,
      github: githubCfg,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, appsPath);
  }
}

export async function saveGitHubSettingsInFirestore(
  repoUrl: string,
  branch: string,
  webhookSecret: string
): Promise<void> {
  const path = 'settings/github';
  try {
    await setDoc(doc(db, 'settings', 'github'), {
      repoUrl: repoUrl.trim().slice(0, 300),
      branch: (branch.trim() || 'main').slice(0, 80),
      webhookSecret: webhookSecret.trim().slice(0, 128),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
