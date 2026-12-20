import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';
import { supabase } from './supabaseClient';

WebBrowser.maybeCompleteAuthSession();

export const AUTH_REDIRECT_URL = 'yearbook://auth/callback';

function randomNonceHex(byteCount = 16): string {
  const bytes = Crypto.getRandomBytes(byteCount);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseCallbackParams(rawUrl: string): Record<string, string> {
  const params: Record<string, string> = {};
  const hashIndex = rawUrl.indexOf('#');
  const queryIndex = rawUrl.indexOf('?');

  const collect = (part: string) => {
    if (!part) return;
    for (const pair of part.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const rawKey = eq >= 0 ? pair.slice(0, eq) : pair;
      const rawVal = eq >= 0 ? pair.slice(eq + 1) : '';
      try {
        const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
        const val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
        if (key) params[key] = val;
      } catch {
        // Ignore malformed parameter encoding
      }
    }
  };

  if (queryIndex >= 0) {
    const queryEnd = hashIndex > queryIndex ? hashIndex : rawUrl.length;
    collect(rawUrl.slice(queryIndex + 1, queryEnd));
  }
  if (hashIndex >= 0) {
    collect(rawUrl.slice(hashIndex + 1));
  }
  return params;
}

export function friendlyAuthError(error: unknown, providerLabel?: string): string {
  const msg =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : String(error || '');
  if (/provider is not enabled|unsupported provider/i.test(msg)) {
    return `${providerLabel || 'This'} sign-in provider isn't enabled in Supabase yet. Enable it in Supabase Dashboard → Authentication → Providers.`;
  }
  if (/invalid login credentials/i.test(msg)) {
    return 'Incorrect email or password.';
  }
  if (/email not confirmed/i.test(msg)) {
    return 'Please confirm your email via the link we sent before signing in.';
  }
  if (/user already registered/i.test(msg)) {
    return 'An account with this email already exists. Try signing in instead.';
  }
  if (/audience|unacceptable audience/i.test(msg)) {
    return 'Apple Sign-In client ID (com.sam.keepityearbook) needs to be listed in Supabase Auth → Apple provider settings.';
  }
  return msg || 'Could not complete sign in. Try again.';
}

// Flip to true after enrolling in the paid Apple Developer Program and enabling
// "Sign in with Apple" (com.apple.developer.applesignin) in Xcode capabilities.
const APPLE_SIGN_IN_ENABLED = false;

export async function isAppleAuthAvailable(): Promise<boolean> {
  if (!APPLE_SIGN_IN_ENABLED || Platform.OS !== 'ios') return false;
  try {
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

export async function completeAuthFromUrl(url: string): Promise<boolean> {
  if (!url || (!url.startsWith('yearbook://') && !url.startsWith('keepit://'))) return false;
  const params = parseCallbackParams(url);

  if (params.error_description || params.error) {
    throw new Error(params.error_description || params.error);
  }
  if (params.code) {
    const { error } = await supabase.auth.exchangeCodeForSession(params.code);
    if (error) throw error;
    return true;
  }
  if (params.access_token && params.refresh_token) {
    const { error } = await supabase.auth.setSession({
      access_token: params.access_token,
      refresh_token: params.refresh_token,
    });
    if (error) throw error;
    return true;
  }
  if (params.token_hash && params.type) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: params.token_hash,
      type: params.type as 'signup' | 'magiclink' | 'recovery' | 'email',
    });
    if (error) throw error;
    return true;
  }
  return false;
}

export async function signInWithAppleNative(): Promise<{ canceled?: boolean; message?: string }> {
  if (Platform.OS !== 'ios' || !(await AppleAuthentication.isAvailableAsync())) {
    throw new Error('Sign in with Apple is only available on iOS devices.');
  }

  const rawNonce = randomNonceHex(16);
  const hashedNonce = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    rawNonce
  );

  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });

    if (!credential.identityToken) {
      throw new Error('Apple did not return an identity token.');
    }

    const { error } = await supabase.auth.signInWithIdToken({
      provider: 'apple',
      token: credential.identityToken,
      nonce: rawNonce,
    });
    if (error) throw error;

    const fullName = [credential.fullName?.givenName, credential.fullName?.familyName]
      .filter(Boolean)
      .join(' ')
      .trim();
    if (fullName) {
      await supabase.auth.updateUser({ data: { full_name: fullName } }).catch(() => {});
    }

    return { message: 'Signed in with Apple.' };
  } catch (error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (code === 'ERR_REQUEST_CANCELED') {
      return { canceled: true };
    }
    throw new Error(friendlyAuthError(error, 'Apple'));
  }
}

export async function signInWithGoogleNative(): Promise<{ canceled?: boolean; message?: string }> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: AUTH_REDIRECT_URL,
      skipBrowserRedirect: true,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw new Error(friendlyAuthError(error, 'Google'));
  if (!data?.url) throw new Error('Could not start Google sign-in.');

  const result = await WebBrowser.openAuthSessionAsync(data.url, AUTH_REDIRECT_URL);
  if (result.type === 'cancel' || result.type === 'dismiss') {
    return { canceled: true };
  }
  if (result.type !== 'success' || !result.url) {
    throw new Error('Google sign-in did not complete.');
  }

  const completed = await completeAuthFromUrl(result.url);
  if (!completed) {
    throw new Error('Could not finish Google sign-in from callback URL.');
  }
  return { message: 'Signed in with Google.' };
}

export async function signInWithEmailNative(params: {
  email: string;
  password: string;
  mode: 'signin' | 'signup' | 'magic';
}): Promise<{ message: string; pendingConfirmation?: boolean }> {
  const email = params.email.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('Enter a valid email address.');
  }

  if (params.mode === 'magic') {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: AUTH_REDIRECT_URL },
    });
    if (error) throw new Error(friendlyAuthError(error, 'Email'));
    return { message: 'Check your email for your sign-in link.', pendingConfirmation: true };
  }

  const password = params.password;
  if (!password || password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }

  if (params.mode === 'signup') {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: AUTH_REDIRECT_URL },
    });
    if (error) throw new Error(friendlyAuthError(error, 'Email'));
    if (!data.session) {
      return {
        message: 'Account created. Check your email to confirm, then sign in.',
        pendingConfirmation: true,
      };
    }
    return { message: 'Account created and signed in.' };
  }

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(friendlyAuthError(error, 'Email'));
  return { message: 'Signed in.' };
}
