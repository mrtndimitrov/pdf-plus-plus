'use strict';

// Sign in with ChatGPT, so that summaries use the person's ChatGPT plan
// (OpenAI's "ChatGPT plan usage" for open-source and locally run apps:
// https://developers.openai.com/siwc/token-sharing-open-source).
//
// PDF++ registers itself once for a ChatGPT account: the first sign-in uses
// the client id dynamic_agent_client, and the callback brings the client id
// issued for PDF++ (oaiapp_...), which later sign-ins reuse. Each sign-in goes
// through the system browser, back to a listener on 127.0.0.1, with PKCE.
// This computer is the "agent host"; its id (urn:uuid:...) is made once and
// kept.
//
// Kept in chatgpt-account.json in the app's data folder: the host id, the
// issued client id, who signed in (from the ID token, checked against
// OpenAI's keys), the scopes granted, and the refresh and ID tokens,
// encrypted for this Windows user (safeStorage). The access token (an hour)
// stays in memory. Tokens never go into logs or URLs.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const API_URL = 'https://api.openai.com/v1';
const USAGE_URL = 'https://chatgpt.com/settings/usage';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const NEW_CLIENT = 'dynamic_agent_client';
const AGENT_NAME = 'PDF++'; // agent_name_hint: the same on every installation
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const LEEWAY_S = 60; // clock difference allowed when checking the ID token's times

// A refresh token that can't be used again: the person signs in again.
const ENDED = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);

const random = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('base64url');
const decodePart = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
const escapeHtml = (text) => String(text).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]);

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

// The page the browser shows when it comes back to PDF++.
function callbackPage(title, text) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;max-width:34em;margin:18vh auto;padding:0 24px;color:#1c2230;background:#fff}
h1{font:italic 500 26px/1.2 Georgia,serif;margin:0 0 10px}p{margin:0;color:#5d6470}
@media (prefers-color-scheme:dark){body{background:#1b1e24;color:#e2e5ea}p{color:#8d94a0}}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p></body></html>`;
}

/**
 * options: {
 *   file(): the JSON file it is kept in,
 *   safeStorage: Electron's, to encrypt the tokens,
 *   fetch: as the global fetch,
 *   openExternal(url): opens the system browser,
 *   settingsName: how messages name the settings ("File > Summary Settings"),
 * }
 */
function createChatGptAccount({ file, safeStorage, fetch, openExternal, settingsName }) {
  const where = settingsName;
  let record = null; // what the file holds, tokens decrypted
  let held = null; // { token, until }: the access token
  let refreshing = null; // the refresh on its way, shared
  let pending = null; // the sign-in waiting for the browser: { url, promise, cancel }
  let jwks = null; // OpenAI's signing keys: { keys, at }
  let modelList = null; // { models, at } for the account signed in

  // -------------------------------------------------------------------------
  // The file

  const canEncrypt = () => {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };

  function open(sealed) {
    if (!sealed || typeof sealed !== 'object' || typeof sealed.encrypted !== 'string') return '';
    try {
      return safeStorage.decryptString(Buffer.from(sealed.encrypted, 'base64'));
    } catch {
      return ''; // encrypted for another user or machine
    }
  }

  function load() {
    if (record) return record;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(file(), 'utf8')) ?? {};
    } catch {
      /* not signed in yet */
    }
    const text = (value) => (typeof value === 'string' ? value : '');
    record = {
      hostId: /^urn:uuid:[0-9a-f-]{36}$/i.test(saved.hostId) ? saved.hostId : '',
      clientId: text(saved.clientId),
      subject: text(saved.subject),
      email: text(saved.email),
      name: text(saved.name),
      scopes: Array.isArray(saved.scopes) ? saved.scopes.filter((s) => typeof s === 'string') : [],
      welcomed: saved.welcomed === true,
      idToken: open(saved.idToken),
      refreshToken: open(saved.refreshToken),
    };
    return record;
  }

  // Whole or not at all, readable only by this user (Windows: the profile
  // folder already is). Without encryption the tokens aren't written: the
  // sign-in lasts until PDF++ closes.
  function save() {
    const r = load();
    const seal = (value) => (value && canEncrypt() ? { encrypted: safeStorage.encryptString(value).toString('base64') } : undefined);
    const out = {
      hostId: r.hostId,
      clientId: r.clientId || undefined,
      subject: r.subject || undefined,
      email: r.email || undefined,
      name: r.name || undefined,
      scopes: r.scopes.length ? r.scopes : undefined,
      welcomed: r.welcomed || undefined,
      idToken: seal(r.idToken),
      refreshToken: seal(r.refreshToken),
    };
    const target = file();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.tmp`, JSON.stringify(out, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(`${target}.tmp`, target);
  }

  // Signed out, or the sign-in ended: the tokens go; which account and
  // client this was stay, for the next sign-in.
  function forgetTokens() {
    const r = load();
    r.refreshToken = '';
    r.idToken = '';
    held = null;
    modelList = null;
    save();
  }

  // -------------------------------------------------------------------------
  // Requests to OpenAI

  async function request(url, init = {}, signal) {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await fetch(url, { ...init, headers: { 'User-Agent': 'pdf-plus-plus', ...init.headers }, signal: both });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (timeout.aborted) throw new Error(`OpenAI didn't answer within ${REQUEST_TIMEOUT_MS / 1000} seconds.`);
      const code = err.cause?.code;
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new Error("Couldn't reach OpenAI. Check the internet connection.");
      throw new Error(`Couldn't reach OpenAI: ${err.cause?.message ?? err.message}`);
    }
  }

  // A form POST to the token endpoint. A refusal is an Error with its OAuth
  // code ({ error, error_description }).
  async function tokenRequest(form, signal) {
    const response = await request(
      TOKEN_URL,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
      },
      signal,
    );
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      const code = typeof json.error === 'string' ? json.error : typeof json.error?.code === 'string' ? json.error.code : '';
      const said = typeof json.error_description === 'string' ? json.error_description : json.error?.message ?? '';
      const err = new Error(`OpenAI turned the sign-in down (${response.status}${code ? ` ${code}` : ''})${said ? `: ${said}` : '.'}`);
      err.code = code;
      err.status = response.status;
      throw err;
    }
    if (typeof json.access_token !== 'string' || !json.access_token) throw new Error('OpenAI sent no access token.');
    return json;
  }

  function hold(json) {
    const seconds = Number(json.expires_in) > 0 ? Number(json.expires_in) : 3600;
    held = { token: json.access_token, until: Date.now() + Math.max(seconds - 120, seconds / 2) * 1000 };
  }

  // OpenAI's signing keys, fetched again when a token names one not among
  // them (they rotate).
  async function signingKey(kid, signal) {
    for (const fresh of [false, true]) {
      if (fresh || !jwks || Date.now() - jwks.at > 3600_000) {
        const response = await request(JWKS_URL, { headers: { Accept: 'application/json' } }, signal);
        if (!response.ok) throw new Error(`Couldn't get OpenAI's signing keys (${response.status}).`);
        const json = await response.json();
        jwks = { keys: Array.isArray(json.keys) ? json.keys : [], at: Date.now() };
      }
      const key = jwks.keys.find(
        (k) => k.kid === kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'),
      );
      if (key) return crypto.createPublicKey({ key, format: 'jwk' });
      if (fresh) break;
    }
    throw new Error("The ID token is signed with a key OpenAI doesn't publish.");
  }

  // The ID token's claims, once its signature, issuer, audience, times and
  // nonce are right.
  async function verifyIdToken(idToken, { clientId, nonce }, signal) {
    const parts = typeof idToken === 'string' ? idToken.split('.') : [];
    if (parts.length !== 3) throw new Error('OpenAI sent no valid ID token.');
    let header;
    let claims;
    try {
      header = decodePart(parts[0]);
      claims = decodePart(parts[1]);
    } catch {
      throw new Error('OpenAI sent an ID token that cannot be read.');
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) throw new Error('The ID token is not signed as expected.');
    const key = await signingKey(header.kid, signal);
    const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    if (!signed) throw new Error("The ID token's signature is wrong.");
    const now = Date.now() / 1000;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== ISSUER) throw new Error('The ID token comes from the wrong issuer.');
    if (!audience.includes(clientId)) throw new Error('The ID token is for another app.');
    if (!(Number(claims.exp) > now - LEEWAY_S)) throw new Error('The ID token has expired. Is the computer’s clock right?');
    if (Number(claims.iat) > now + LEEWAY_S) throw new Error('The ID token is from the future. Is the computer’s clock right?');
    if (claims.nonce !== nonce) throw new Error("The ID token doesn't belong to this sign-in.");
    if (typeof claims.sub !== 'string' || !claims.sub) throw new Error('The ID token names no account.');
    return claims;
  }

  // -------------------------------------------------------------------------
  // Signing in

  // Waits for the browser to come back to the listener: the callback's
  // query, and a function to answer it with a page. Other paths, and a state
  // that isn't this sign-in's, are turned away; it goes on waiting.
  function callback(server, state, signal) {
    return new Promise((resolve, reject) => {
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      server.on('request', (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const answer = (status, title, text) => {
          res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(callbackPage(title, text));
        };
        if (req.method !== 'GET' || url.pathname !== '/auth/callback') {
          answer(404, 'Not here', 'This address is only for signing in to PDF++.');
          return;
        }
        const query = Object.fromEntries(url.searchParams);
        if (query.state !== state) {
          answer(400, 'This sign-in is out of date', 'Start again from PDF++ (File > Summary Settings).');
          return;
        }
        signal.removeEventListener('abort', stop);
        resolve({ query, answer });
      });
    });
  }

  /**
   * Opens the browser to sign in, and resolves when it is done (to status()),
   * or rejects with a message for the person. another: register PDF++ for a
   * different ChatGPT account (the saved one is replaced once it succeeds).
   * While a sign-in waits, asking again shows its page in the browser again.
   */
  function signIn({ another = false } = {}) {
    if (pending) {
      if (pending.url) openExternal(pending.url);
      return pending.promise;
    }
    const r = load();
    if (!r.hostId) {
      r.hostId = `urn:uuid:${crypto.randomUUID()}`; // before the first sign-in, then kept
      save();
    }
    const returning = Boolean(r.clientId) && !another;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Nobody finished signing in within 5 minutes. Try again.')), SIGN_IN_TIMEOUT_MS);
    const server = http.createServer();
    const attempt = {
      url: '',
      cancel: () => controller.abort(Object.assign(new Error('Signing in was cancelled.'), { cancelled: true })),
    };
    attempt.promise = (async () => {
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const redirectUri = `http://127.0.0.1:${server.address().port}/auth/callback`;
        const state = random();
        const nonce = random();
        const verifier = random();
        const clientId = returning ? r.clientId : NEW_CLIENT;
        const params = new URLSearchParams({ client_id: clientId });
        if (!returning) params.set('agent_name_hint', AGENT_NAME);
        params.set('ext_agent_host_id', r.hostId);
        if (returning && r.idToken) params.set('id_token_hint', r.idToken);
        if (returning && r.email) params.set('login_hint', r.email);
        for (const [name, value] of Object.entries({
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: SCOPES,
          resource: API_URL,
          state,
          nonce,
          code_challenge_method: 'S256',
          code_challenge: sha256(verifier),
        })) {
          params.set(name, value);
        }
        // Plan use was turned down last time: ask for it again.
        if (returning && r.scopes.length && !r.scopes.includes(PLAN_SCOPE)) params.set('prompt', 'consent');
        attempt.url = `${AUTHORIZE_URL}?${params}`;
        openExternal(attempt.url);

        const { query, answer } = await callback(server, state, controller.signal);
        try {
          const result = await finish({ query, returning, clientId, redirectUri, verifier, nonce, signal: controller.signal });
          answer(200, 'Signed in to PDF++', 'You can close this tab and go back to PDF++.');
          return result;
        } catch (err) {
          answer(400, "PDF++ couldn't sign in", err.message);
          throw err;
        }
      } finally {
        clearTimeout(timer);
        server.closeAllConnections?.();
        server.close();
        if (pending === attempt) pending = null;
      }
    })();
    pending = attempt;
    return attempt.promise;
  }

  // The callback's code for tokens; the ID token checked; all of it kept.
  async function finish({ query, returning, clientId, redirectUri, verifier, nonce, signal }) {
    if (query.error === 'access_denied') {
      throw new Error('You didn’t allow PDF++ to use your ChatGPT plan. You can try again, or use an OpenAI API key instead.');
    }
    if (query.error) throw new Error(`OpenAI turned the sign-in down: ${query.error_description || query.error}`);
    if (!query.code) throw new Error('OpenAI sent no authorization code.');
    let issued = clientId;
    if (!returning) {
      if (!query.client_id || query.client_id === NEW_CLIENT) throw new Error("OpenAI didn't finish registering PDF++. Try again.");
      issued = query.client_id;
    } else if (query.client_id && query.client_id !== clientId) {
      throw new Error('OpenAI answered for a different registration of PDF++. Try again.');
    }

    let json;
    try {
      json = await tokenRequest(
        { grant_type: 'authorization_code', client_id: issued, code: query.code, code_verifier: verifier, redirect_uri: redirectUri, resource: API_URL },
        signal,
      );
    } catch (err) {
      if (err.code === 'invalid_grant') throw new Error('The sign-in took too long or was already used. Try again.');
      throw err;
    }
    const claims = await verifyIdToken(json.id_token, { clientId: issued, nonce }, signal);
    const r = load();
    if (returning && r.subject && claims.sub !== r.subject) {
      throw new Error(
        `That is a different ChatGPT account from the one PDF++ is registered with (${r.email || 'the earlier one'}). To use it, choose “Use another account”.`,
      );
    }
    const scopes = String(json.scope ?? query.scope ?? '').split(/\s+/).filter(Boolean);
    Object.assign(r, {
      clientId: issued,
      subject: claims.sub,
      email: typeof claims.email === 'string' ? claims.email : '',
      name: typeof claims.name === 'string' ? claims.name : '',
      scopes,
      idToken: json.id_token,
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : '',
    });
    hold(json);
    modelList = null;
    save();
    return status();
  }

  function cancelSignIn() {
    pending?.cancel();
  }

  // -------------------------------------------------------------------------
  // Using the sign-in

  async function refresh(signal) {
    const r = load();
    if (!r.clientId || !r.refreshToken) throw new Error(`Sign in with ChatGPT in ${where}.`);
    let json;
    try {
      json = await tokenRequest({ grant_type: 'refresh_token', client_id: r.clientId, refresh_token: r.refreshToken, resource: API_URL }, signal);
    } catch (err) {
      if (ENDED.has(err.code)) {
        forgetTokens();
        throw new Error(`Your ChatGPT sign-in has ended. Sign in again in ${where}.`);
      }
      if (err.code === 'invalid_client') {
        forgetTokens();
        r.clientId = ''; // a new registration next time
        r.subject = '';
        save();
        throw new Error(`OpenAI no longer knows PDF++'s registration. Sign in again in ${where}.`);
      }
      throw err;
    }
    // The refresh token rotates: keep the new one at once.
    if (typeof json.refresh_token === 'string' && json.refresh_token) r.refreshToken = json.refresh_token;
    if (typeof json.scope === 'string' && json.scope.trim()) r.scopes = json.scope.split(/\s+/).filter(Boolean);
    if (typeof json.id_token === 'string' && json.id_token) r.idToken = json.id_token; // only ever sent back to OpenAI as a hint
    hold(json);
    save();
    return held.token;
  }

  // The access token, refreshed when it is about to end. One refresh at a
  // time: two would race for the rotating refresh token.
  async function accessToken(signal) {
    if (held && held.until > Date.now()) return held.token;
    refreshing ??= refresh(signal).finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  // The access token stopped working before its time (the person
  // disconnected PDF++ in ChatGPT, or OpenAI ended it): the next request
  // refreshes first.
  function dropAccessToken() {
    held = null;
  }

  // The models this account may use, in OpenAI's order: [{ id, label }].
  // Kept for 10 minutes; fresh asks again.
  async function models(signal, { fresh = false } = {}) {
    if (!fresh && modelList && Date.now() - modelList.at < 10 * 60_000) return modelList.models;
    const token = await accessToken(signal);
    const response = await request(`${API_URL}/models`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, signal);
    if (response.status === 401) dropAccessToken();
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      let detail = body;
      try {
        const json = JSON.parse(body);
        detail = json.error?.message ?? json.detail ?? body;
      } catch {
        /* plain text */
      }
      throw new Error(`ChatGPT didn't list the models (${response.status})${detail ? `: ${String(detail).slice(0, 200)}` : '.'}`);
    }
    const json = await response.json();
    const list = (Array.isArray(json.models) ? json.models : [])
      .filter((m) => m && typeof m.slug === 'string' && m.visibility === 'list')
      .map((m) => ({ id: m.slug, label: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug }));
    modelList = { models: list, at: Date.now() };
    return list;
  }

  /**
   * Signs out: the renewable session is ended at OpenAI (tried a few times),
   * then the tokens are forgotten here. { revoked }: false when OpenAI
   * couldn't be told (the person can disconnect PDF++ in ChatGPT's settings).
   */
  async function signOut() {
    cancelSignIn();
    const r = load();
    const token = r.refreshToken;
    let revoked = !token;
    if (token && r.clientId) {
      for (let attempt = 1; attempt <= 3 && !revoked; attempt += 1) {
        try {
          const discovery = await (await request(DISCOVERY_URL, { headers: { Accept: 'application/json' } })).json();
          const endpoint = typeof discovery.revocation_endpoint === 'string' ? discovery.revocation_endpoint : '';
          if (!endpoint.startsWith(`${ISSUER}/`)) break;
          const response = await request(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: r.clientId }).toString(),
          });
          if (response.ok) revoked = true;
          else if (response.status < 500) break; // won't go better on a second try
        } catch {
          /* the network: try again */
        }
        if (!revoked && attempt < 3) await wait(1000 * attempt);
      }
    }
    forgetTokens();
    return { revoked };
  }

  // What Summary Settings shows.
  function status() {
    const r = load();
    const signedIn = Boolean(r.refreshToken || (held && r.clientId));
    return {
      signedIn,
      plan: signedIn && r.scopes.includes(PLAN_SCOPE), // the person allowed PDF++ to use the plan
      email: r.email,
      name: r.name,
      registered: Boolean(r.clientId), // PDF++ has been registered with an account before
      waiting: Boolean(pending),
      welcomed: r.welcomed,
      kept: canEncrypt(), // the sign-in outlasts PDF++
    };
  }

  // "You're using your ChatGPT plan" is shown once, after the first sign-in.
  function markWelcomed() {
    const r = load();
    if (r.welcomed) return;
    r.welcomed = true;
    save();
  }

  return { signIn, cancelSignIn, signOut, status, markWelcomed, accessToken, dropAccessToken, models };
}

module.exports = { createChatGptAccount, API_URL, USAGE_URL, PLAN_SCOPE };
