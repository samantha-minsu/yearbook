import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as Haptics from 'expo-haptics';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, StatusBar, StyleSheet, Text, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';

const prototypeHtml: string = require('./outputs/Remember This Year.html');
const prototypeBaseUrl = 'https://keep-it-yearbook.local/';
const nativeArchiveKey = 'yir2';
const nativeMigrationKey = 'keep-it-native-migration-v1';

const nativeDownloads = `
(function () {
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

export default function App() {
  const [html, setHtml] = useState<string | null>(null);
  const [loadError, setLoadError] = useState('');
  const [sharing, setSharing] = useState(false);
  const [webViewKey, setWebViewKey] = useState(0);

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
    let message: { type?: string; kind?: string; name?: string; mimeType?: string; base64?: string };
    try { message = JSON.parse(event.nativeEvent.data); } catch { return; }
    if (message.type === 'haptic') {
      if (message.kind === 'month') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      } else if (message.kind === 'fine') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      } else {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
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

  return (
    <View style={styles.root}>
      <StatusBar barStyle="dark-content" />
      {source ? (
        <WebView
          key={webViewKey}
          source={source}
          originWhitelist={['https://*', 'http://*', 'about:blank']}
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
