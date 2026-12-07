import AsyncStorage from '@react-native-async-storage/async-storage';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { useVideoPlayer, VideoView } from 'expo-video';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  StyleProp,
  Text,
  TextInput,
  View,
  ViewStyle,
} from 'react-native';

type Tab = 'browse' | 'add' | 'you';
type Entry = {
  id: string;
  n: string;
  o: string;
  d: string;
  t: 'watched' | 'thought' | 'moment';
  r?: number;
  k?: string;
  b?: string;
  g?: string[];
  u?: string;
  i?: string;
  p?: string;
  pType?: 'image' | 'video' | 'file';
  pName?: string;
  pMime?: string;
  [key: string]: unknown;
};
type ArchiveData = { entries: Entry[]; refl?: Record<string, unknown>; boards?: string[] };
type AppData = ArchiveData & { localFiles: Record<string, string> };
type Category = '' | 'movie' | 'show' | 'book' | 'podcast' | 'album' | 'other';
type Attachment = { id: string; uri: string; name: string; mimeType: string; kind: 'image' | 'video' | 'file' };

const STORE_KEY = 'yir2';
const MEDIA_DIR = `${FileSystem.documentDirectory ?? ''}yearbook-media/`;
const INK = '#111111';
const MUTE = '#858585';
const LINE = '#e5e5e5';
const PAPER = '#ffffff';
const HIGHLIGHT = '#f4f4f4';
const categories: { value: Category; label: string }[] = [
  { value: '', label: 'Thought' },
  { value: 'movie', label: 'Film' },
  { value: 'show', label: 'TV show' },
  { value: 'book', label: 'Book' },
  { value: 'podcast', label: 'Podcast' },
  { value: 'album', label: 'Album' },
  { value: 'other', label: 'Other' },
];
const today = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
const emptyData = (): AppData => ({ entries: [], refl: {}, boards: [], localFiles: {} });
const labelFor = (category?: string) => categories.find((item) => item.value === category)?.label ?? 'Thought';
const attachmentId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const fileExtension = (name: string, mimeType: string) => {
  const fromName = name.match(/\.([a-z0-9]{2,6})$/i)?.[1]?.toLowerCase();
  if (fromName) return fromName;
  const subtype = mimeType.split('/')[1]?.split(';')[0]?.toLowerCase();
  return subtype === 'jpeg' ? 'jpg' : subtype?.replace(/[^a-z0-9]/g, '') || 'bin';
};
const mimeFromName = (name: string) => {
  const ext = name.match(/\.([a-z0-9]{2,6})$/i)?.[1]?.toLowerCase();
  const known: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
    mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm',
    pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv',
  };
  return ext ? known[ext] || 'application/octet-stream' : 'application/octet-stream';
};

async function ensureMediaDirectory() {
  if (!FileSystem.documentDirectory) throw new Error('Private storage is unavailable on this device.');
  await FileSystem.makeDirectoryAsync(MEDIA_DIR, { intermediates: true }).catch(() => undefined);
}

async function copyIntoPrivateMedia(uri: string, id: string, name: string, mimeType: string) {
  await ensureMediaDirectory();
  const destination = `${MEDIA_DIR}${id}.${fileExtension(name, mimeType)}`;
  if (uri !== destination) await FileSystem.copyAsync({ from: uri, to: destination });
  return destination;
}

async function restorePrivateMedia(archiveFiles: Record<string, string>, entries: Entry[] = []) {
  const restored: Record<string, string> = {};
  await ensureMediaDirectory();
  for (const [id, value] of Object.entries(archiveFiles)) {
    if (!value) continue;
    const entry = entries.find((item) => item.p === `local:${id}`);
    const name = typeof entry?.pName === 'string' ? entry.pName : id;
    const entryMime = typeof entry?.pMime === 'string' ? entry.pMime : '';
    if (value.startsWith('data:')) {
      const match = value.match(/^data:([^;,]+)?;base64,(.*)$/s);
      if (!match) continue;
      const mimeType = entryMime || match[1] || 'application/octet-stream';
      const destination = `${MEDIA_DIR}${id}.${fileExtension(name, mimeType)}`;
      await FileSystem.writeAsStringAsync(destination, match[2], { encoding: FileSystem.EncodingType.Base64 });
      restored[id] = destination;
    } else if (value.startsWith('file://')) {
      if (value.startsWith(MEDIA_DIR) && (await FileSystem.getInfoAsync(value)).exists) restored[id] = value;
      else restored[id] = await copyIntoPrivateMedia(value, id, name, entryMime || 'application/octet-stream');
    }
  }
  return restored;
}

function VideoPreview({ uri, style }: { uri: string; style: StyleProp<ViewStyle> }) {
  const player = useVideoPlayer(uri, (videoPlayer) => { videoPlayer.loop = false; });
  return <VideoView player={player} style={style} nativeControls contentFit="cover" />;
}

function AttachmentPreview({ attachment, compact = false, onRemove, onOpen }: {
  attachment: Attachment; compact?: boolean; onRemove?: () => void; onOpen?: () => void;
}) {
  return (
    <View style={[styles.attachmentPreview, compact && styles.attachmentPreviewCompact]}>
      {attachment.kind === 'image'
        ? <Image source={{ uri: attachment.uri }} style={styles.attachmentImage} resizeMode="cover" />
        : attachment.kind === 'video'
          ? <VideoPreview uri={attachment.uri} style={styles.attachmentVideo} />
          : <Pressable onPress={onOpen} style={styles.attachmentFile}><Text style={styles.attachmentFileIcon}>▤</Text><Text style={styles.attachmentFileName} numberOfLines={2}>{attachment.name}</Text><Text style={styles.fileOpenHint}>Tap to open</Text></Pressable>}
      <View style={styles.attachmentCaption}><Text style={styles.attachmentName} numberOfLines={1}>{attachment.name}</Text>{onRemove && <Pressable onPress={onRemove}><Text style={styles.removeAttachment}>Remove</Text></Pressable>}</View>
    </View>
  );
}

function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, active && styles.chipActive]}>
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

export default function App() {
  const [data, setData] = useState<AppData>(emptyData);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('add');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today());
  const [category, setCategory] = useState<Category>('');
  const [rating, setRating] = useState(0);
  const [board, setBoard] = useState('');
  const [boardModal, setBoardModal] = useState(false);
  const [boardName, setBoardName] = useState('');
  const [editing, setEditing] = useState<Entry | null>(null);
  const [draftAttachment, setDraftAttachment] = useState<Attachment | null>(null);
  const [attachmentPickerOpen, setAttachmentPickerOpen] = useState(false);
  const [attachmentTargetId, setAttachmentTargetId] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    AsyncStorage.getItem(STORE_KEY)
      .then(async (saved) => {
        if (!saved) return;
        const parsed = JSON.parse(saved) as Partial<AppData>;
        if (Array.isArray(parsed.entries)) {
          const localFiles = await restorePrivateMedia(parsed.localFiles ?? {}, parsed.entries);
          setData({ ...emptyData(), ...parsed, localFiles });
        }
      })
      .catch(() => setMessage('Could not read the saved archive on this device.'))
      .finally(() => setReady(true));
  }, []);

  useEffect(() => {
    if (ready) AsyncStorage.setItem(STORE_KEY, JSON.stringify(data)).catch(() => setMessage('Could not save this change.'));
  }, [data, ready]);

  const visibleEntries = useMemo(() => {
    const term = query.trim().toLowerCase();
    return data.entries
      .filter((entry) => {
        const matchesText = !term || [entry.n, entry.o, entry.u, entry.i, entry.k, entry.t, ...(entry.g ?? [])]
          .filter(Boolean).join(' ').toLowerCase().includes(term);
        const matchesFilter = filter === 'All' || (filter === 'Rated' ? Boolean(entry.r) : labelFor(entry.k) === filter);
        return matchesText && matchesFilter;
      })
      .sort((a, b) => b.d.localeCompare(a.d));
  }, [data.entries, filter, query]);

  const saveEntry = () => {
    const cleanTitle = title.trim();
    const cleanNote = note.trim();
    if (!cleanTitle && !cleanNote && !draftAttachment) {
      setMessage('Add a title, a thought, or an attachment first.');
      return;
    }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const entry: Entry = {
      id,
      n: cleanTitle || cleanNote.slice(0, 70) || draftAttachment?.name || 'A saved moment',
      o: cleanNote,
      d: date || today(),
      t: category ? 'watched' : 'thought',
      ...(category ? { k: category } : {}),
      ...(rating ? { r: rating } : {}),
      ...(board ? { b: board } : {}),
      ...(draftAttachment ? { p: `local:${draftAttachment.id}`, pType: draftAttachment.kind, pName: draftAttachment.name, pMime: draftAttachment.mimeType } : {}),
    };
    setData((current) => ({ ...current, entries: [entry, ...current.entries], localFiles: draftAttachment ? { ...current.localFiles, [draftAttachment.id]: draftAttachment.uri } : current.localFiles }));
    setTitle(''); setNote(''); setDate(today()); setCategory(''); setRating(0); setBoard(''); setDraftAttachment(null);
    setMessage('Saved to your archive');
  };

  const updateEntry = (next: Entry) => {
    setData((current) => ({ ...current, entries: current.entries.map((entry) => entry.id === next.id ? next : entry) }));
    setEditing(null);
  };

  const openAttachmentPicker = (targetId: string | null = null) => {
    setAttachmentTargetId(targetId);
    setAttachmentPickerOpen(true);
  };

  const openAttachmentPickerForEntry = (entry: Entry) => {
    setData((current) => ({ ...current, entries: current.entries.map((item) => item.id === entry.id ? entry : item) }));
    setEditing(entry);
    openAttachmentPicker(entry.id);
  };

  const acceptAttachment = (attachment: Attachment) => {
    if (attachmentTargetId) {
      const old = data.entries.find((entry) => entry.id === attachmentTargetId);
      setData((current) => ({
        ...current,
        entries: current.entries.map((entry) => entry.id === attachmentTargetId
          ? { ...entry, p: `local:${attachment.id}`, pType: attachment.kind, pName: attachment.name, pMime: attachment.mimeType }
          : entry),
        localFiles: { ...current.localFiles, [attachment.id]: attachment.uri },
      }));
      setEditing((current) => current?.id === attachmentTargetId
        ? { ...current, p: `local:${attachment.id}`, pType: attachment.kind, pName: attachment.name, pMime: attachment.mimeType } : current);
      if (typeof old?.p === 'string' && old.p.startsWith('local:')) removeLocalFile(old.p.slice(6));
    } else {
      setDraftAttachment(attachment);
    }
    setAttachmentPickerOpen(false);
    setMessage('Attachment saved on this device');
  };

  const pickFromLibrary = async () => {
    setAttachmentPickerOpen(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.82, videoMaxDuration: 180 });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const kind = asset.type === 'video' ? 'video' : 'image';
      const name = asset.fileName || `memory-${Date.now()}.${kind === 'video' ? 'mp4' : 'jpg'}`;
      const mimeType = asset.mimeType || (kind === 'video' ? 'video/mp4' : 'image/jpeg');
      const id = attachmentId();
      const uri = await copyIntoPrivateMedia(asset.uri, id, name, mimeType);
      acceptAttachment({ id, uri, name, mimeType, kind });
    } catch {
      setMessage('Could not add that photo or video.');
    }
  };

  const captureWithCamera = async () => {
    setAttachmentPickerOpen(false);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Camera access is off', 'Allow camera access in Settings to take a photo or video.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], quality: 0.82, videoMaxDuration: 60 });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const kind = asset.type === 'video' ? 'video' : 'image';
      const name = asset.fileName || `memory-${Date.now()}.${kind === 'video' ? 'mp4' : 'jpg'}`;
      const mimeType = asset.mimeType || (kind === 'video' ? 'video/mp4' : 'image/jpeg');
      const id = attachmentId();
      const uri = await copyIntoPrivateMedia(asset.uri, id, name, mimeType);
      acceptAttachment({ id, uri, name, mimeType, kind });
    } catch {
      setMessage('Could not capture that photo or video.');
    }
  };

  const pickDocument = async () => {
    setAttachmentPickerOpen(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      const name = asset.name || `attachment-${Date.now()}`;
      const mimeType = asset.mimeType || 'application/octet-stream';
      const id = attachmentId();
      const uri = await copyIntoPrivateMedia(asset.uri, id, name, mimeType);
      acceptAttachment({ id, uri, name, mimeType, kind: 'file' });
    } catch {
      setMessage('Could not add that file.');
    }
  };

  const removeLocalFile = (id: string) => {
    const uri = data.localFiles[id];
    if (uri) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    setData((current) => {
      const localFiles = { ...current.localFiles };
      delete localFiles[id];
      return { ...current, localFiles };
    });
  };

  const openFile = async (uri: string) => Sharing.shareAsync(uri).catch(() => setMessage('Could not open this attachment.'));

  const exportArchive = async () => {
    try {
      const externalAssets = data.entries.flatMap((entry) => {
        const ref = String(entry.p ?? '');
        return ref && !['data:', 'blob:', 'local:', 'https:'].some((prefix) => ref.startsWith(prefix))
          ? [{ entry: entry.id, ref }] : [];
      });
      const localFiles: Record<string, string> = {};
      for (const [id, uri] of Object.entries(data.localFiles)) {
        if (!uri.startsWith('file://')) continue;
        const entry = data.entries.find((item) => item.p === `local:${id}`);
        const mime = typeof entry?.pMime === 'string' ? entry.pMime : mimeFromName(String(entry?.pName ?? uri));
        const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
        localFiles[id] = `data:${mime};base64,${base64}`;
      }
      const archive = {
        format: 'keep-it-archive', version: 1, exportedAt: new Date().toISOString(),
        data: { entries: data.entries, refl: data.refl ?? {}, boards: data.boards ?? [] },
        localFiles, preferences: {}, externalAssets,
      };
      const uri = `${FileSystem.cacheDirectory}keep-it-archive-${today()}.json`;
      await FileSystem.writeAsStringAsync(uri, JSON.stringify(archive), { encoding: FileSystem.EncodingType.UTF8 });
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'application/json', dialogTitle: 'Export your Yearbook archive' });
      else setMessage(`Archive ready at ${uri}`);
    } catch {
      setMessage('Could not export the archive. Please try again.');
    }
  };

  const importArchive = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true });
      if (result.canceled || !result.assets[0]) return;
      const contents = await FileSystem.readAsStringAsync(result.assets[0].uri, { encoding: FileSystem.EncodingType.UTF8 });
      const parsed = JSON.parse(contents) as { data?: Partial<ArchiveData>; localFiles?: Record<string, string>; entries?: Entry[] };
      const incoming = parsed.data ?? parsed;
      if (!Array.isArray(incoming.entries)) throw new Error('This file is not a Yearbook archive.');
      Alert.alert('Replace this device’s archive?', 'Importing will replace the entries currently saved on this device.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Import archive', style: 'destructive', onPress: () => {
          void restorePrivateMedia(parsed.localFiles ?? {}, incoming.entries).then((localFiles) => setData({
            ...emptyData(), ...incoming, localFiles,
            entries: incoming.entries!.map((entry) => entry.t === ('learned' as string) ? { ...entry, t: 'thought' } : entry),
          })).catch(() => setMessage('The archive could not restore its local attachments.'));
        } },
      ]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not import this archive.');
    }
  };

  const startNewBoard = () => { setBoardName(''); setBoardModal(true); };
  const createBoard = () => {
    const name = boardName.trim().slice(0, 40);
    if (!name) return;
    if (data.boards?.some((item) => item.toLowerCase() === name.toLowerCase())) {
      setMessage('You already have a board with that name.');
      return;
    }
    setData((current) => ({ ...current, boards: [...(current.boards ?? []), name] }));
    setBoard(name);
    setBoardModal(false);
  };

  return (
    <View style={styles.screen}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.header}>
        <View style={styles.mark}><View style={styles.markDot} /><View style={[styles.markDot, styles.markHollow]} /><View style={[styles.markDot, styles.markHollow]} /><View style={styles.markDot} /></View>
        <Text style={styles.wordmark}>KEEP IT</Text>
        <Text style={styles.headerMeta}>{data.entries.length} kept</Text>
      </View>

      <ScrollView style={styles.content} contentContainerStyle={styles.contentInner} keyboardShouldPersistTaps="handled">
        {tab === 'add' && (
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={styles.addHero}>
              <Text style={styles.eyebrow}>{new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase()}</Text>
              <Text style={styles.heading}>Add to your{`\n`}yearbook</Text>
              <Text style={styles.muted}>A little piece of today, kept for later.</Text>
            </View>
            <View style={styles.composer}>
              <TextInput value={title} onChangeText={setTitle} placeholder="What do you want to remember?" placeholderTextColor="#929292" style={styles.titleInput} returnKeyType="next" />
              <TextInput value={note} onChangeText={setNote} placeholder="Add a thought, a detail, a link…" placeholderTextColor="#929292" multiline style={styles.noteInput} />
              {draftAttachment && <AttachmentPreview attachment={draftAttachment} onOpen={() => openFile(draftAttachment.uri)} onRemove={() => { FileSystem.deleteAsync(draftAttachment.uri, { idempotent: true }).catch(() => undefined); setDraftAttachment(null); }} />}
              <View style={styles.mediaActionRow}><Chip label="＋ Photo, video, or file" onPress={() => openAttachmentPicker()} /></View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {categories.map((item) => <Chip key={item.value || 'thought'} label={item.label} active={category === item.value} onPress={() => setCategory(item.value)} />)}
              </ScrollView>
              <View style={styles.metaRow}>
                <TextInput value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" style={styles.dateInput} />
                <View style={styles.stars}>{[1, 2, 3, 4, 5].map((star) => <Pressable key={star} onPress={() => setRating(rating === star ? 0 : star)}><Text style={[styles.star, star <= rating && styles.starOn]}>★</Text></Pressable>)}</View>
              </View>
              {!!(data.boards?.length) && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>{data.boards.map((item) => <Chip key={item} label={item} active={board === item} onPress={() => setBoard(board === item ? '' : item)} />)}<Chip label="+ Board" onPress={startNewBoard} /></ScrollView>}
              {!data.boards?.length && <Pressable onPress={startNewBoard} style={styles.boardLink}><Text style={styles.muted}>＋ Add a board</Text></Pressable>}
              <View style={styles.composerFooter}><Text style={styles.muted}>Saved on this device</Text><Pressable onPress={saveEntry} style={styles.send}><Text style={styles.sendText}>↑</Text></Pressable></View>
            </View>
            {!!message && <Text style={styles.feedback}>{message}</Text>}
          </KeyboardAvoidingView>
        )}

        {tab === 'browse' && (
          <View>
            <Text style={styles.sectionEyebrow}>YOUR ARCHIVE</Text>
            <View style={styles.browseTitleRow}><Text style={styles.headingSmall}>Browse</Text><Text style={styles.muted}>{visibleEntries.length} memories</Text></View>
            <TextInput value={query} onChangeText={setQuery} placeholder="Search everything you’ve saved" placeholderTextColor="#929292" style={styles.search} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
              {['All', 'Rated', ...categories.slice(1).map((item) => item.label)].map((item) => <Chip key={item} label={item} active={filter === item} onPress={() => setFilter(item)} />)}
            </ScrollView>
            {visibleEntries.length ? visibleEntries.map((entry) => {
              const mediaId = typeof entry.p === 'string' && entry.p.startsWith('local:') ? entry.p.slice(6) : '';
              const mediaUri = mediaId ? data.localFiles[mediaId] : (typeof entry.p === 'string' && entry.p.startsWith('https://') ? entry.p : '');
              const mediaKind = entry.pType === 'video' ? 'video' : entry.pType === 'file' ? 'file' : 'image';
              return (
              <Pressable key={entry.id} onPress={() => setEditing(entry)} style={styles.entryCard}>
                <View style={styles.entryTop}><Text style={styles.entryCategory}>{labelFor(entry.k).toUpperCase()}</Text><Text style={styles.entryDate}>{entry.d}</Text></View>
                {!!mediaUri && <AttachmentPreview compact attachment={{ id: mediaId, uri: mediaUri, name: typeof entry.pName === 'string' ? entry.pName : entry.n, mimeType: typeof entry.pMime === 'string' ? entry.pMime : 'application/octet-stream', kind: mediaKind }} onOpen={() => openFile(mediaUri)} />}
                <Text style={styles.entryTitle}>{entry.n}</Text>
                {!!entry.o && <Text style={styles.entryNote} numberOfLines={4}>{entry.o}</Text>}
                <View style={styles.entryBottom}><Text style={styles.entryBoard}>{entry.b || ' '}</Text><Text style={styles.entryStars}>{entry.r ? '★'.repeat(entry.r) : ''}</Text></View>
              </Pressable>
            );}) : <View style={styles.emptyState}><Text style={styles.emptyTitle}>{data.entries.length ? 'Nothing found' : 'Your year starts here.'}</Text><Text style={styles.muted}>Saved films, books, links, and thoughts will gather here.</Text>{!data.entries.length && <Chip label="Add your first memory" active onPress={() => setTab('add')} />}</View>}
          </View>
        )}

        {tab === 'you' && (
          <View>
            <Text style={styles.sectionEyebrow}>YOU</Text><Text style={styles.headingSmall}>Your space</Text>
            <View style={styles.profileCard}><Text style={styles.profileCount}>{data.entries.length}</Text><Text style={styles.profileLabel}>moments kept</Text><Text style={styles.profileCaption}>Every little thing, gathered in one place.</Text></View>
            <View style={styles.settingsRow}><View style={styles.settingsCopy}><Text style={styles.settingsTitle}>Your yearbook</Text><Text style={styles.muted}>Turn this year’s saved moments into a keepsake.</Text></View><Chip label="Soon" onPress={() => setMessage('Yearbook collage generation will connect here next.')} /></View>
            <Text style={styles.sectionEyebrow}>YOUR ARCHIVE</Text>
            <View style={styles.settingsRow}><View style={styles.settingsCopy}><Text style={styles.settingsTitle}>Export archive</Text><Text style={styles.muted}>Download a private backup of your entries.</Text></View><Chip label="Export" onPress={exportArchive} /></View>
            <View style={styles.settingsRow}><View style={styles.settingsCopy}><Text style={styles.settingsTitle}>Import archive</Text><Text style={styles.muted}>Restore a Keep It archive on this device.</Text></View><Chip label="Import" onPress={importArchive} /></View>
            <View style={styles.privacyNote}><Text style={styles.noteTitle}>Private by default</Text><Text style={styles.muted}>Your entries are stored on this device. They are not sent to an account or included in Git.</Text></View>
            {!!message && <Text style={styles.feedback}>{message}</Text>}
          </View>
        )}
      </ScrollView>

      <View style={styles.tabBar}>
        {([['browse', 'Browse', '▤'], ['add', 'Add', '＋'], ['you', 'You', '◯']] as [Tab, string, string][]).map(([key, label, icon]) => (
          <Pressable key={key} onPress={() => { setTab(key); setMessage(''); }} style={styles.tabButton}>
            <Text style={[styles.tabIcon, tab === key && styles.tabIconActive]}>{icon}</Text><Text style={[styles.tabLabel, tab === key && styles.tabLabelActive]}>{label}</Text>
          </Pressable>
        ))}
      </View>

      <EditSheet entry={editing} boards={data.boards ?? []} attachmentUri={editing?.p?.startsWith('local:') ? data.localFiles[editing.p.slice(6)] : ''} onAddAttachment={openAttachmentPickerForEntry} onOpenAttachment={openFile} onRemoveAttachment={(entry) => {
        const oldId = typeof entry.p === 'string' && entry.p.startsWith('local:') ? entry.p.slice(6) : '';
        const withoutMedia = { ...entry, p: undefined, pType: undefined, pName: undefined, pMime: undefined };
        setData((current) => ({ ...current, entries: current.entries.map((item) => item.id === entry.id ? withoutMedia : item) }));
        setEditing((current) => current?.id === entry.id ? withoutMedia : current);
        if (oldId) removeLocalFile(oldId);
      }} onClose={() => setEditing(null)} onSave={updateEntry} onDelete={(id) => {
        const oldEntry = data.entries.find((entry) => entry.id === id);
        const oldId = typeof oldEntry?.p === 'string' && oldEntry.p.startsWith('local:') ? oldEntry.p.slice(6) : '';
        setData((current) => ({ ...current, entries: current.entries.filter((entry) => entry.id !== id) }));
        if (oldId) removeLocalFile(oldId);
        setEditing(null);
      }} />
      <Modal visible={attachmentPickerOpen} transparent animationType="fade" onRequestClose={() => setAttachmentPickerOpen(false)}>
        <View style={styles.modalShade}><View style={styles.boardDialog}>
          <Text style={styles.sheetTitle}>Add to your yearbook</Text>
          <Text style={[styles.muted, { marginTop: 5 }]}>Your attachment stays in this app’s private storage.</Text>
          <View style={styles.pickerOptions}>
            <Chip label="Take a photo or video" onPress={captureWithCamera} />
            <Chip label="Choose from library" onPress={pickFromLibrary} />
            <Chip label="Choose a file" onPress={pickDocument} />
          </View>
          <Pressable onPress={() => setAttachmentPickerOpen(false)} style={styles.pickerCancel}><Text style={styles.muted}>Cancel</Text></Pressable>
        </View></View>
      </Modal>
      <Modal visible={boardModal} transparent animationType="fade" onRequestClose={() => setBoardModal(false)}>
        <View style={styles.modalShade}><View style={styles.boardDialog}>
          <Text style={styles.sheetTitle}>New board</Text>
          <Text style={[styles.muted, { marginTop: 5 }]}>Give a group of memories a name.</Text>
          <TextInput value={boardName} onChangeText={setBoardName} maxLength={40} placeholder="Board name" placeholderTextColor="#929292" style={styles.editInput} autoFocus />
          <View style={styles.sheetActions}><Pressable onPress={() => setBoardModal(false)}><Text style={styles.muted}>Cancel</Text></Pressable><Pressable onPress={createBoard} style={[styles.chip, styles.chipActive]}><Text style={styles.chipTextActive}>Create board</Text></Pressable></View>
        </View></View>
      </Modal>
      {!ready && <View style={styles.loading}><Text style={styles.muted}>Opening your archive…</Text></View>}
    </View>
  );
}

function EditSheet({ entry, boards, attachmentUri, onAddAttachment, onRemoveAttachment, onOpenAttachment, onClose, onSave, onDelete }: {
  entry: Entry | null; boards: string[]; attachmentUri: string; onAddAttachment: (entry: Entry) => void; onRemoveAttachment: (entry: Entry) => void; onOpenAttachment: (uri: string) => void; onClose: () => void; onSave: (entry: Entry) => void; onDelete: (id: string) => void;
}) {
  const [draft, setDraft] = useState<Entry | null>(entry);
  useEffect(() => setDraft(entry), [entry]);
  const patch = (updates: Partial<Entry>) => setDraft((current) => current ? { ...current, ...updates } : current);
  return (
    <Modal visible={!!entry} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalShade}><View style={styles.editSheet}>
        <View style={styles.sheetHeader}><Text style={styles.sheetTitle}>Edit memory</Text><Pressable onPress={onClose}><Text style={styles.muted}>Close</Text></Pressable></View>
        {draft && <ScrollView keyboardShouldPersistTaps="handled">
          <TextInput value={draft.n} onChangeText={(n) => patch({ n })} placeholder="Title" style={styles.editInput} />
          <TextInput value={draft.o} onChangeText={(o) => patch({ o })} placeholder="Note" multiline style={[styles.editInput, styles.editNote]} />
          {!!attachmentUri && <AttachmentPreview attachment={{ id: String(draft.p || '').replace('local:', ''), uri: attachmentUri, name: typeof draft.pName === 'string' ? draft.pName : draft.n, mimeType: typeof draft.pMime === 'string' ? draft.pMime : 'application/octet-stream', kind: draft.pType === 'video' ? 'video' : draft.pType === 'file' ? 'file' : 'image' }} onOpen={() => onOpenAttachment(attachmentUri)} />}
          <View style={styles.mediaActionRow}><Chip label={attachmentUri ? 'Replace attachment' : '＋ Add photo, video, or file'} onPress={() => onAddAttachment(draft)} />{!!attachmentUri && <Chip label="Remove media" onPress={() => onRemoveAttachment(draft)} />}</View>
          <TextInput value={draft.d} onChangeText={(d) => patch({ d })} placeholder="YYYY-MM-DD" style={styles.editInput} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>{categories.map((item) => <Chip key={item.value || 'thought'} label={item.label} active={(draft.k ?? '') === item.value} onPress={() => patch({ k: item.value, t: item.value ? 'watched' : 'thought' })} />)}</ScrollView>
          <View style={styles.metaRow}>{[1, 2, 3, 4, 5].map((star) => <Pressable key={star} onPress={() => patch({ r: draft.r === star ? undefined : star })}><Text style={[styles.star, star <= (draft.r ?? 0) && styles.starOn]}>★</Text></Pressable>)}</View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>{boards.map((name) => <Chip key={name} label={name} active={draft.b === name} onPress={() => patch({ b: draft.b === name ? '' : name })} />)}</ScrollView>
          <View style={styles.sheetActions}><Pressable onPress={() => onDelete(draft.id)}><Text style={styles.deleteText}>Delete</Text></Pressable><Pressable onPress={() => onSave(draft)} style={[styles.chip, styles.chipActive]}><Text style={styles.chipTextActive}>Save changes</Text></Pressable></View>
        </ScrollView>}
      </View></View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: PAPER, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0 },
  header: { height: 58, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: LINE },
  mark: { width: 25, height: 25, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'space-between', justifyContent: 'space-between', padding: 2 },
  markDot: { width: 7, height: 7, borderRadius: 8, backgroundColor: INK }, markHollow: { backgroundColor: 'transparent', borderWidth: 1, borderColor: INK },
  wordmark: { marginLeft: 10, fontSize: 10, letterSpacing: 2.2, color: INK }, headerMeta: { marginLeft: 'auto', fontSize: 11, color: MUTE },
  content: { flex: 1 }, contentInner: { paddingHorizontal: 22, paddingTop: 22, paddingBottom: 120 },
  addHero: { minHeight: 265, alignItems: 'center', justifyContent: 'center', paddingBottom: 20 },
  eyebrow: { fontSize: 9, letterSpacing: 1.6, color: MUTE, marginBottom: 17 },
  heading: { fontSize: 34, lineHeight: 38, fontWeight: '300', letterSpacing: -0.8, textAlign: 'center', color: INK },
  muted: { color: MUTE, fontSize: 12, lineHeight: 18 },
  composer: { borderWidth: 1, borderColor: LINE, borderRadius: 20, padding: 16, backgroundColor: '#ffffffeb' },
  titleInput: { fontSize: 18, color: INK, paddingVertical: 8 }, noteInput: { minHeight: 68, fontSize: 14, lineHeight: 21, color: INK, paddingVertical: 8, textAlignVertical: 'top' },
  chipRow: { gap: 7, paddingVertical: 7, alignItems: 'center' },
  mediaActionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, paddingTop: 4, paddingBottom: 6 },
  attachmentPreview: { borderTopWidth: 1, borderTopColor: LINE, paddingTop: 10, marginTop: 6, marginBottom: 5 }, attachmentPreviewCompact: { borderTopWidth: 0, paddingTop: 0, marginTop: 0, marginBottom: 10 },
  attachmentImage: { width: '100%', height: 190, backgroundColor: HIGHLIGHT }, attachmentVideo: { width: '100%', height: 190, backgroundColor: '#111111' },
  attachmentCaption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 6 }, attachmentName: { flex: 1, color: MUTE, fontSize: 11 }, removeAttachment: { color: MUTE, fontSize: 11, padding: 5 },
  attachmentFile: { minHeight: 85, borderWidth: 1, borderColor: LINE, backgroundColor: HIGHLIGHT, alignItems: 'center', justifyContent: 'center', padding: 12 }, attachmentFileIcon: { fontSize: 25, color: INK }, attachmentFileName: { color: INK, fontSize: 11, textAlign: 'center' }, fileOpenHint: { color: MUTE, fontSize: 10, marginTop: 4 },
  pickerOptions: { gap: 9, paddingVertical: 18, alignItems: 'flex-start' }, pickerCancel: { alignSelf: 'flex-end', padding: 8 },
  chip: { borderWidth: 1, borderColor: LINE, borderRadius: 18, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: PAPER },
  chipActive: { backgroundColor: INK, borderColor: INK }, chipText: { color: MUTE, fontSize: 11 }, chipTextActive: { color: PAPER, fontSize: 11 },
  metaRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 10 }, dateInput: { color: MUTE, fontSize: 11, minWidth: 92 }, stars: { flexDirection: 'row', marginLeft: 'auto', gap: 2 }, star: { color: '#d6d6d6', fontSize: 21 }, starOn: { color: INK },
  boardLink: { paddingVertical: 7 }, composerFooter: { borderTopWidth: 1, borderTopColor: LINE, marginTop: 8, paddingTop: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  send: { width: 36, height: 36, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: INK }, sendText: { color: PAPER, fontSize: 22, lineHeight: 25 }, feedback: { textAlign: 'center', color: MUTE, paddingTop: 12, fontSize: 12 },
  sectionEyebrow: { color: MUTE, fontSize: 9, letterSpacing: 1.7, marginTop: 9, marginBottom: 10 }, browseTitleRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 12 }, headingSmall: { fontSize: 31, lineHeight: 39, fontWeight: '300', letterSpacing: -0.6, color: INK },
  search: { borderWidth: 1, borderColor: LINE, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 3, fontSize: 14, color: INK, marginBottom: 8 },
  entryCard: { borderWidth: 1, borderColor: LINE, padding: 13, marginBottom: 11, backgroundColor: PAPER }, entryTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 9 }, entryCategory: { fontSize: 9, letterSpacing: 1.2, color: MUTE }, entryDate: { fontSize: 10, color: MUTE }, entryTitle: { fontSize: 17, lineHeight: 22, fontWeight: '500', color: INK }, entryNote: { marginTop: 6, color: MUTE, fontSize: 12, lineHeight: 18 }, entryBottom: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 9 }, entryBoard: { fontSize: 10, color: MUTE }, entryStars: { color: INK, fontSize: 11 },
  emptyState: { paddingVertical: 70, alignItems: 'center', gap: 11 }, emptyTitle: { fontSize: 20, fontWeight: '300', color: INK },
  profileCard: { padding: 21, backgroundColor: HIGHLIGHT, marginTop: 22, marginBottom: 28 }, profileCount: { fontSize: 40, fontWeight: '300', color: INK }, profileLabel: { fontSize: 10, letterSpacing: 1.2, color: MUTE, textTransform: 'uppercase', marginTop: 1 }, profileCaption: { fontSize: 12, color: MUTE, marginTop: 14 },
  settingsRow: { borderTopWidth: 1, borderTopColor: LINE, paddingVertical: 15, flexDirection: 'row', gap: 12, alignItems: 'center', justifyContent: 'space-between' }, settingsCopy: { flex: 1 }, settingsTitle: { fontSize: 14, color: INK, fontWeight: '500', marginBottom: 3 }, privacyNote: { marginTop: 25, padding: 16, backgroundColor: HIGHLIGHT }, noteTitle: { fontSize: 13, fontWeight: '500', marginBottom: 5, color: INK },
  tabBar: { position: 'absolute', bottom: 14, left: 22, right: 22, height: 62, borderRadius: 26, borderWidth: 1, borderColor: '#dededecc', backgroundColor: '#ffffffdc', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 16, shadowOffset: { width: 0, height: 4 }, elevation: 5 }, tabButton: { flex: 1, alignItems: 'center', gap: 2 }, tabIcon: { width: 25, height: 25, textAlign: 'center', textAlignVertical: 'center', color: MUTE, fontSize: 18 }, tabIconActive: { color: INK }, tabLabel: { color: MUTE, fontSize: 9 }, tabLabelActive: { color: INK, fontWeight: '600' },
  modalShade: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#0006' }, editSheet: { maxHeight: '88%', backgroundColor: PAPER, borderTopLeftRadius: 12, borderTopRightRadius: 12, paddingHorizontal: 20, paddingTop: 17, paddingBottom: 24 }, boardDialog: { backgroundColor: PAPER, borderRadius: 9, padding: 20, margin: 24 }, sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 13 }, sheetTitle: { color: INK, fontSize: 16, fontWeight: '500' }, editInput: { borderBottomWidth: 1, borderBottomColor: LINE, paddingVertical: 12, fontSize: 15, color: INK }, editNote: { minHeight: 90, textAlignVertical: 'top' }, sheetActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingTop: 20 }, deleteText: { color: '#8a3030', fontSize: 13 },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', backgroundColor: PAPER },
});
