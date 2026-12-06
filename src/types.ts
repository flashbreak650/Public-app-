export const CATEGORIES = [
  'All apps',
  'Games',
  'Social',
  'Tools',
  'Photo & Video',
  'Education',
  'Productivity',
  'Entertainment',
] as const;

export interface AppItem {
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
  screenshotCount?: number;
  fileName?: string;
  fileSize?: number;
  downloadPath?: string;
  ownerId: string;
  ownerName?: string;
  status: 'public' | 'hidden';
  createdAt: string;
}

export interface ReviewItem {
  id: string;
  appId: string;
  userId: string;
  userName: string;
  rating: number;
  comment: string;
  createdAt: string;
}

export interface UserSession {
  userId: string;
  name: string;
  email: string;
  photoUrl?: string;
}

export interface GitHubSyncConfig {
  repoUrl: string;
  branch: string;
  webhookSecret: string;
  lastSyncAt: string;
  lastSyncStatus: string;
  lastCommitMessage: string;
  gitConnected: boolean;
}

export interface AdminOverview {
  stats: {
    totalApps: number;
    publishedApps: number;
    hiddenApps: number;
    totalDownloads: number;
    totalReviews: number;
  };
  apps: AppItem[];
  reviews: ReviewItem[];
  github: GitHubSyncConfig;
}

export interface PublishFormState {
  name: string;
  description: string;
  category: string;
  version: string;
  size: string;
  developer: string;
  packageName: string;
  minSdk: string;
  apkUrl?: string;
}
