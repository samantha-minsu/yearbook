import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import * as FileSystem from 'expo-file-system/legacy';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, StatusBar, StyleSheet, Text, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import {
  completeAuthFromUrl,
  isAppleAuthAvailable,
  signInWithAppleNative,
  signInWithEmailNative,
  signInWithGoogleNative,
} from './authHelpers';
import {
  ArchivePayload,
  collectLocalMediaIds,
  deleteAccountCloudData,
  downloadUserMedia,
  fetchRemoteArchive,
  friendlySyncError,
  listUploadedMediaNames,
  toAuthSnapshot,
  uploadUserMedia,
  upsertRemoteArchive,
} from './cloudSync';
import { supabase } from './supabaseClient';

const prototypeHtml: string = require('./outputs/Remember This Year.html');
const prototypeOrigin = 'https://keep-it-yearbook.local';
const prototypeBaseUrl = `${prototypeOrigin}/`;
const nativeArchiveKey = 'yir2';
const nativeMigrationKey = 'keep-it-native-migration-v1';

function isTrustedAppOrigin(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  if (rawUrl === prototypeOrigin) return true;
  if (!rawUrl.startsWith(prototypeOrigin)) return false;
  const nextChar = rawUrl[prototypeOrigin.length];
  return nextChar === '/' || nextChar === '?' || nextChar === '#';
}

const nativeDownloads = `
(function () {
  if (window.location.origin !== '${prototypeOrigin}') return;
  document.addEventListener('click', function (event) {
    var anchor = event.target && event.target.closest ? event.target.closest('a[download]') : null;
    if (!anchor || !anchor.href || !anchor.href.startsWith('blob:')) return;
    event.preventDefault();
    event.stopPropagation();
    fetch(anchor.href).then(function (response) { return response.blob(); }).then(function (blob) {
      var reader = new FileReader();
      reader.onloadend = function () {
        var dataUrl = String(reader.result || '');
        var separator = dataUrl.indexOf(',');
        if (separator < 0 || !window.ReactNativeWebView) return;
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: 'download',
          name: anchor.download || 'yearbook-export',
          mimeType: blob.type || 'application/octet-stream',
          base64: dataUrl.slice(separator + 1)
        }));
      };
      reader.readAsDataURL(blob);
    }).catch(function () {});
  }, true);
})();
true;
`;

function safeFilename(value: string) {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim();
  return cleaned || 'yearbook-export';
}

function mimeFromName(name: string) {
  const extension = name.match(/\.([a-z0-9]{2,6})$/i)?.[1]?.toLowerCase();
  const types: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', webp: 'image/webp', gif: 'image/gif',
    mp4: 'video/mp4', mov: 'video/quicktime', pdf: 'application/pdf', txt: 'text/plain',
  };
  return extension ? types[extension] || 'application/octet-stream' : 'application/octet-stream';
}

async function migrateNativeArchiveIntoPrototype(source: string) {
  const saved = await AsyncStorage.getItem(nativeArchiveKey);
  if (!saved) return source;
  let parsed: { entries?: Array<Record<string, unknown>>; boards?: string[]; refl?: Record<string, unknown>; localFiles?: Record<string, string> };
  try { parsed = JSON.parse(saved); } catch { return source; }
  if (!Array.isArray(parsed.entries)) return source;

  const files: Record<string, string> = {};
  for (const [id, uri] of Object.entries(parsed.localFiles ?? {})) {
    if (uri.startsWith('data:')) {
      files[id] = uri;
      continue;
    }
    if (!uri.startsWith('file://')) continue;
    const entry = parsed.entries.find((item) => item.p === `local:${id}`);
    const name = typeof entry?.pName === 'string' ? entry.pName : id;
    const mime = typeof entry?.pMime === 'string' ? entry.pMime : mimeFromName(name);
    try {
      const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
      files[id] = `data:${mime};base64,${base64}`;
    } catch {
      // Skip missing or unreadable local files so migration does not block app startup.
    }
  }

  const data = { entries: parsed.entries, boards: parsed.boards ?? [], refl: parsed.refl ?? {} };
  const payload = JSON.stringify({ data, files }).replace(/</g, '\\u003c');
  const bridge = `<script>(function(){var payload=${payload};try{var marker=localStorage.getItem('${nativeMigrationKey}');if(!localStorage.getItem('yir2')){localStorage.setItem('yir2',JSON.stringify(payload.data));localStorage.setItem('${nativeMigrationKey}','pending');marker='pending'}if(marker!=='pending')return;window.addEventListener('load',function(){(async function(){try{if(typeof window.saveLocalFile==='function'){for(var id of Object.keys(payload.files)){var response=await fetch(payload.files[id]);await window.saveLocalFile(id,await response.blob())}if(typeof window.render==='function')window.render();localStorage.setItem('${nativeMigrationKey}','done')}}catch(e){}})()},{once:true})}catch(e){}})();</script>`;
  return source.replace('</head>', `${bridge}</head>`);
}

type BridgeMessage = {
  type?: string;
  kind?: string;
  name?: string;
  mimeType?: string;
  base64?: string;
  email?: string;
  password?: string;
  mode?: 'signin' | 'signup' | 'magic';
  data?: ArchivePayload;
  prefs?: Record<string, unknown>;
  mediaId?: string;
  mediaIds?: string[];
  remaining?: number;
};

export default function App() {
  const [html, setHtml] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [webViewKey, setWebViewKey] = useState(0);
  const webViewRef = useRef<WebView<Record<string, unknown>> | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const appleAvailableRef = useRef(false);
  const uploadedMediaCacheRef = useRef<{ userId: string; names: Set<string> } | null>(null);
  const uploadQueueRef = useRef<Promise<void>>(Promise.resolve());
  const uploadBatchFailedRef = useRef(0);

  const sendToWebView = useCallback((payload: Record<string, unknown>) => {
    const jsonLiteral = JSON.stringify(JSON.stringify(payload)).replace(/</g, '\\u003c');
    webViewRef.current?.injectJavaScript(
      `window.__nativeBridge && window.__nativeBridge(JSON.parse(${jsonLiteral})); true;`
    );
  }, []);

  const pushAuthState = useCallback(
    (session: Session | null) => {
      const snapshot = toAuthSnapshot(session);
      sendToWebView({
        type: 'authState',
        ...snapshot,
        appleAvailable: appleAvailableRef.current,
      });
    },
    [sendToWebView]
  );

  useEffect(() => {
    let active = true;
    let authEventReceived = false;
    isAppleAuthAvailable().then((available) => {
      appleAvailableRef.current = available;
      if (active) pushAuthState(sessionRef.current);
    });

    supabase.auth.getSession().then(({ data }) => {
      if (!active || authEventReceived) return;
      sessionRef.current = data.session;
      pushAuthState(data.session);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      authEventReceived = true;
      sessionRef.current = nextSession;
      if (!nextSession) {
        uploadedMediaCacheRef.current = null;
      }
      if (active) pushAuthState(nextSession);
    });

    const handleDeepLink = (url: string | null | undefined) => {
      if (!url) return;
      completeAuthFromUrl(url)
        .then((handled) => {
          if (handled && active) {
            sendToWebView({ type: 'authResult', ok: true, message: 'Signed in.' });
          }
        })
        .catch((err) => {
          if (active) {
            sendToWebView({
              type: 'authResult',
              ok: false,
              message: err instanceof Error ? err.message : 'Sign-in link could not be verified.',
            });
          }
        });
    };

    Linking.getInitialURL().then(handleDeepLink).catch(() => {});
    const linkSub = Linking.addEventListener('url', (event) => handleDeepLink(event.url));

    return () => {
      active = false;
      subscription.unsubscribe();
      linkSub.remove();
    };
  }, [pushAuthState, sendToWebView]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const compatibleSource = await migrateNativeArchiveIntoPrototype(prototypeHtml);
        if (active) setHtml(compatibleSource);
      } catch {
        if (active) setLoadError('The Yearbook prototype could not be opened. Close and reopen the app to try again.');
      }
    })();
    return () => { active = false; };
  }, []);

  const handleMessage = async (event: WebViewMessageEvent) => {
    if (!isTrustedAppOrigin(event.nativeEvent.url)) return;
    let message: BridgeMessage;
    try { message = JSON.parse(event.nativeEvent.data); } catch { return; }
    if (message.type === 'haptic') {
      if (message.kind === 'month') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      } else if (message.kind === 'fine') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
      } else {
        Haptics.selectionAsync().catch(() => {});
      }
      return;
    }

    if (message.type === 'auth:ready') {
      const { data } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      sessionRef.current = data.session;
      pushAuthState(data.session);
      return;
    }

    if (message.type === 'auth:apple') {
      try {
        const res = await signInWithAppleNative();
        sendToWebView({ type: 'authResult', ok: true, canceled: !!res.canceled, message: res.message || '' });
      } catch (err) {
        sendToWebView({
          type: 'authResult',
          ok: false,
          message: err instanceof Error ? err.message : 'Apple sign-in failed.',
        });
      }
      return;
    }

    if (message.type === 'auth:google') {
      try {
        const res = await signInWithGoogleNative();
        sendToWebView({ type: 'authResult', ok: true, canceled: !!res.canceled, message: res.message || '' });
      } catch (err) {
        sendToWebView({
          type: 'authResult',
          ok: false,
          message: err instanceof Error ? err.message : 'Google sign-in failed.',
        });
      }
      return;
    }

    if (message.type === 'auth:email') {
      try {
        const res = await signInWithEmailNative({
          email: message.email || '',
          password: message.password || '',
          mode: message.mode || 'signin',
        });
        sendToWebView({
          type: 'authResult',
          ok: true,
          pendingConfirmation: !!res.pendingConfirmation,
          message: res.message,
        });
      } catch (err) {
        sendToWebView({
          type: 'authResult',
          ok: false,
          message: err instanceof Error ? err.message : 'Email sign-in failed.',
        });
      }
      return;
    }

    if (message.type === 'auth:signout') {
      await supabase.auth.signOut().catch(() => {});
      uploadedMediaCacheRef.current = null;
      sessionRef.current = null;
      pushAuthState(null);
      sendToWebView({
        type: 'authResult',
        ok: true,
        message: 'Signed out. Your local archive remains saved on this device.',
      });
      return;
    }

    if (message.type === 'auth:deleteAccount') {
      try {
        await uploadQueueRef.current.catch(() => {});
        await deleteAccountCloudData();
        uploadedMediaCacheRef.current = null;
        sessionRef.current = null;
        pushAuthState(null);
        sendToWebView({
          type: 'authResult',
          ok: true,
          deletedAccount: true,
          message: 'Account and cloud backup deleted.',
        });
      } catch (err) {
        sendToWebView({
          type: 'authResult',
          ok: false,
          message: err instanceof Error ? err.message : 'Could not delete account. Try again.',
        });
      }
      return;
    }

    if (message.type === 'sync:push') {
      const userId = sessionRef.current?.user?.id;
      if (!userId || !message.data) return;
      sendToWebView({ type: 'sync:status', state: 'syncing', message: 'Backing up to cloud…' });
      try {
        await upsertRemoteArchive(userId, message.data, message.prefs || {});
        const neededIds = collectLocalMediaIds(message.data.entries || []);
        let uploadedSet: Set<string>;
        if (uploadedMediaCacheRef.current?.userId === userId) {
          uploadedSet = uploadedMediaCacheRef.current.names;
        } else {
          try {
            uploadedSet = await listUploadedMediaNames(userId);
          } catch {
            uploadedSet = new Set<string>();
          }
          uploadedMediaCacheRef.current = { userId, names: uploadedSet };
        }
        const missing = neededIds.filter((id) => !uploadedSet.has(id));
        if (missing.length > 0) {
          uploadBatchFailedRef.current = 0;
          sendToWebView({ type: 'sync:needMedia', mediaIds: missing });
        } else {
          sendToWebView({
            type: 'sync:status',
            state: 'synced',
            at: new Date().toISOString(),
            message: 'All entries and media backed up.',
          });
        }
      } catch (err) {
        sendToWebView({ type: 'sync:status', state: 'error', message: friendlySyncError(err) });
      }
      return;
    }

    if (message.type === 'sync:uploadMedia') {
      const userId = sessionRef.current?.user?.id;
      const mediaId = message.mediaId;
      const base64 = message.base64;
      const mimeType = message.mimeType || 'application/octet-stream';
      const remaining = message.remaining ?? 0;
      if (!userId || !mediaId || !base64) return;
      uploadQueueRef.current = uploadQueueRef.current.then(async () => {
        try {
          await uploadUserMedia(userId, mediaId, mimeType, base64);
          if (uploadedMediaCacheRef.current?.userId === userId) {
            uploadedMediaCacheRef.current.names.add(mediaId);
          }
        } catch (err) {
          uploadBatchFailedRef.current += 1;
          sendToWebView({ type: 'sync:status', state: 'error', message: friendlySyncError(err) });
        } finally {
          if (remaining <= 0) {
            const failed = uploadBatchFailedRef.current;
            uploadBatchFailedRef.current = 0;
            if (failed === 0) {
              sendToWebView({
                type: 'sync:status',
                state: 'synced',
                at: new Date().toISOString(),
                message: 'All entries and media backed up.',
              });
            }
          }
        }
      });
      return;
    }

    if (message.type === 'sync:pull') {
      const userId = sessionRef.current?.user?.id;
      if (!userId) return;
      sendToWebView({ type: 'sync:status', state: 'syncing', message: 'Checking cloud backup…' });
      try {
        const archive = await fetchRemoteArchive(userId);
        sendToWebView({ type: 'sync:remoteArchive', userId, archive: archive || null });
      } catch (err) {
        sendToWebView({ type: 'sync:status', state: 'error', message: friendlySyncError(err) });
      }
      return;
    }

    if (message.type === 'sync:downloadMedia') {
      const userId = sessionRef.current?.user?.id;
      const ids = Array.isArray(message.mediaIds) ? message.mediaIds : [];
      if (!userId || ids.length === 0) return;
      let failed = 0;
      for (const mediaId of ids) {
        try {
          const file = await downloadUserMedia(userId, mediaId);
          sendToWebView({
            type: 'sync:mediaFile',
            mediaId,
            mimeType: file.mimeType,
            base64: file.base64,
          });
        } catch {
          failed += 1;
        }
      }
      sendToWebView(
        failed > 0
          ? {
              type: 'sync:status',
              state: 'error',
              message: `${failed} cloud media file(s) could not be downloaded.`,
            }
          : {
              type: 'sync:status',
              state: 'synced',
              at: new Date().toISOString(),
              message: 'Cloud media synced.',
            }
      );
      return;
    }
    if (message.type !== 'download' || !message.base64 || sharing) return;
    if (!FileSystem.cacheDirectory) {
      Alert.alert('Could not export', 'Temporary file storage is unavailable.');
      return;
    }
    setSharing(true);
    try {
      const uri = `${FileSystem.cacheDirectory}${safeFilename(message.name || 'yearbook-export')}`;
      await FileSystem.writeAsStringAsync(uri, message.base64, { encoding: FileSystem.EncodingType.Base64 });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: message.mimeType || 'application/octet-stream', dialogTitle: 'Save or share your Yearbook file' });
      } else {
        Alert.alert('Export ready', 'Sharing is not available on this device.');
      }
    } catch {
      Alert.alert('Could not export', 'The file could not be prepared for sharing. Try exporting again.');
    } finally {
      setSharing(false);
    }
  };

  const source = useMemo(() => html ? { html, baseUrl: prototypeBaseUrl } : undefined, [html]);

  const handleShouldStartLoad = useCallback((request: ShouldStartLoadRequest) => {
    const url = String(request.url || '');
    if (url === 'about:blank' || isTrustedAppOrigin(url)) return true;
    if (url.startsWith('https://') && (request.isTopFrame ?? true) && request.navigationType === 'click') {
      Linking.openURL(url).catch(() => {});
    }
    return false;
  }, []);

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />
      {source ? (
        <WebView
          ref={webViewRef}
          key={webViewKey}
          source={source}
          originWhitelist={[prototypeOrigin]}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          javaScriptEnabled
          domStorageEnabled
          sharedCookiesEnabled
          injectedJavaScriptBeforeContentLoaded={nativeDownloads}
          onMessage={handleMessage}
          onContentProcessDidTerminate={() => setWebViewKey((k) => k + 1)}
          onRenderProcessGone={() => setWebViewKey((k) => k + 1)}
          style={styles.webview}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          scalesPageToFit={false}
          bounces={false}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          setSupportMultipleWindows={false}
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
        />
      ) : (
        <View style={styles.loading}>
          {loadError ? <Text style={styles.error}>{loadError}</Text> : <><ActivityIndicator color="#111111" /><Text style={styles.loadingText}>Opening your yearbook…</Text></>}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#ffffff' },
  webview: { flex: 1, backgroundColor: 'transparent' },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, padding: 30 },
  loadingText: { color: '#777777', fontSize: 12 },
  error: { color: '#111111', fontSize: 14, lineHeight: 21, textAlign: 'center' },
});
