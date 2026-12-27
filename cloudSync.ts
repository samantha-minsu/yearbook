import type { Session, User } from '@supabase/supabase-js';
import { supabase } from './supabaseClient';

export interface AuthSnapshot {
  signedIn: boolean;
  user: {
    id: string;
    email: string;
    name: string;
    provider: string;
  } | null;
}

export interface ArchivePayload {
  entries: Array<Record<string, unknown>>;
  refl: Record<string, unknown>;
  boards: string[];
}

export function toAuthSnapshot(session: Session | null): AuthSnapshot {
  const user: User | undefined = session?.user;
  if (!user) {
    return { signedIn: false, user: null };
  }
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const appMeta = (user.app_metadata ?? {}) as Record<string, unknown>;
  const rawName = meta.full_name || meta.name || meta.given_name || '';
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  const provider =
    typeof appMeta.provider === 'string'
      ? appMeta.provider
      : Array.isArray(user.identities) && user.identities[0]?.provider
        ? String(user.identities[0].provider)
        : 'email';

  return {
    signedIn: true,
    user: {
      id: user.id,
      email: user.email || '',
      name,
      provider,
    },
  };
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

const SAFE_MEDIA_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

function sanitizeMediaId(rawId: string): string {
  const id = String(rawId || '').trim();
  if (!SAFE_MEDIA_ID_RE.test(id) || id === '.' || id === '..' || id.includes('..')) {
    throw new Error(`Invalid media identifier: ${id}`);
  }
  return id;
}

export function collectLocalMediaIds(entries: Array<Record<string, unknown>>): string[] {
  const ids = new Set<string>();
  for (const entry of entries) {
    const ref = typeof entry?.p === 'string' ? entry.p : '';
    if (ref.startsWith('local:')) {
      const raw = ref.slice(6).trim();
      if (SAFE_MEDIA_ID_RE.test(raw) && raw !== '.' && raw !== '..' && !raw.includes('..')) {
        ids.add(raw);
      }
    }
  }
  return Array.from(ids);
}

export function friendlySyncError(error: unknown): string {
  const msg =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : String(error || '');
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  if (code === 'PGRST205' || code === '42P01' || /yearbook_archives/i.test(msg)) {
    return 'Cloud database setup is pending. Your archive remains safely saved on this device.';
  }
  if (/bucket not found/i.test(msg)) {
    return 'Cloud media bucket setup is pending. Text entries synced; media stays saved locally.';
  }
  if (/network|fetch|offline/i.test(msg)) {
    return 'Offline — changes stay saved locally and will sync when you are back online.';
  }
  return msg || 'Could not reach cloud sync right now.';
}

export async function fetchRemoteArchive(userId: string) {
  const { data, error } = await supabase
    .from('yearbook_archives')
    .select('entries, refl, boards, prefs, updated_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function upsertRemoteArchive(
  userId: string,
  archive: ArchivePayload,
  prefs: Record<string, unknown>
) {
  const { error } = await supabase.from('yearbook_archives').upsert(
    {
      user_id: userId,
      entries: archive.entries,
      refl: archive.refl,
      boards: archive.boards,
      prefs,
    },
    { onConflict: 'user_id' }
  );
  if (error) throw error;
}

export async function listUploadedMediaNames(userId: string): Promise<Set<string>> {
  const names = new Set<string>();
  let offset = 0;
  const limit = 200;
  while (true) {
    const { data, error } = await supabase.storage.from('media').list(userId, { limit, offset });
    if (error) throw error;
    if (!data || data.length === 0) break;
    for (const item of data) {
      if (item.name && item.name !== '.emptyFolderPlaceholder') {
        names.add(item.name);
      }
    }
    if (data.length < limit) break;
    offset += limit;
  }
  return names;
}

export async function uploadUserMedia(
  userId: string,
  mediaId: string,
  mimeType: string,
  base64: string
) {
  const safeId = sanitizeMediaId(mediaId);
  const bytes = base64ToUint8Array(base64);
  const path = `${userId}/${safeId}`;
  const { error } = await supabase.storage.from('media').upload(path, bytes, {
    contentType: mimeType || 'application/octet-stream',
    upsert: true,
  });
  if (error) throw error;
}

export async function downloadUserMedia(userId: string, mediaId: string) {
  const safeId = sanitizeMediaId(mediaId);
  const path = `${userId}/${safeId}`;
  const { data, error } = await supabase.storage.from('media').download(path);
  if (error) throw error;
  const buffer = await data.arrayBuffer();
  return {
    mimeType: data.type || 'application/octet-stream',
    base64: arrayBufferToBase64(buffer),
  };
}

export async function deleteAccountCloudData(): Promise<void> {
  const { data, error } = await supabase.functions.invoke('delete-account', {
    method: 'POST',
  });
  if (error) {
    let message = error.message || 'Could not delete account.';
    const ctx = (error as { context?: { json?: () => Promise<{ error?: string }> } }).context;
    if (ctx && typeof ctx.json === 'function') {
      const payload = await ctx.json().catch(() => null);
      if (payload?.error) message = payload.error;
    }
    throw new Error(message);
  }
  if (data && typeof data === 'object' && 'error' in data && (data as { error?: unknown }).error) {
    throw new Error(String((data as { error?: unknown }).error));
  }
  await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
}
