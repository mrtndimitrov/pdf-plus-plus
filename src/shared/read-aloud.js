// Read aloud: text in, MP3 out. Any of four services can do it, chosen in
// Read Aloud Settings:
//   service     the e-Prosveta TTS service (POST /api/tts on
//               tts.e-prosveta.bg), with a client key from APIsAccess
//               (access.e-prosveta.bg), which it exchanges for a token. It
//               picks a voice for the language and, for Bulgarian, fixes the
//               stress.
//   azure       Microsoft Azure Speech, with a Speech resource's key and region.
//   google      Google Cloud Text-to-Speech, with an API key.
//   elevenlabs  ElevenLabs, with an API key.
//
// Shared by the desktop app (src/tts.js, in the main process; required) and
// the Android app (mobile/web/mobile-api.js, in the page; a <script>, the
// global readAloudCore, as app.js has a readAloud of its own). Each hands
// createReadAloud() what differs between them:
// where the settings are kept and how a request goes out.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.readAloudCore = factory();
})(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  // The e-Prosveta service and where its clients get their tokens. A client
  // (an app, a team or a person) is created in APIsAccess, which shows its key
  // once, and an admin ticks the service ("tts") for it there.
  const ACCESS_URL = 'https://access.e-prosveta.bg';
  const SERVICE_URL = 'https://tts.e-prosveta.bg';
  const SERVICE_ID = 'tts';

  // The e-Prosveta service waits and retries when Azure is busy (5 + 10 + 15 s),
  // and may ask a language model about the text first.
  const TIMEOUT_MS = 120_000;
  const CHECK_TIMEOUT_MS = 8_000;
  const SPEED = [0.5, 2]; // the reading speeds the app offers; 1 is the voice's own

  const PROVIDERS = [
    ['service', 'e-Prosveta TTS service'],
    ['azure', 'Microsoft Azure Speech'],
    ['google', 'Google Cloud Text-to-Speech'],
    ['elevenlabs', 'ElevenLabs'],
  ];

  // What the e-Prosveta service can be told about a piece of text, by the
  // alphabet it's in (the page starts a new piece where the alphabet
  // changes). Codes and locales as /api/tts takes them; a locale picks a voice
  // of its own.
  const LANGUAGES = {
    latin: [
      ['en', 'English, British voice'],
      ['en-US', 'English, American voice'],
      ['sq', 'Albanian'],
      ['bs', 'Bosnian'],
      ['ca', 'Catalan'],
      ['hr', 'Croatian'],
      ['cs', 'Czech'],
      ['da', 'Danish'],
      ['nl', 'Dutch'],
      ['et', 'Estonian'],
      ['fi', 'Finnish'],
      ['fr', 'French'],
      ['fr-CA', 'French, Canadian voice'],
      ['de', 'German'],
      ['hu', 'Hungarian'],
      ['it', 'Italian'],
      ['lv', 'Latvian'],
      ['lt', 'Lithuanian'],
      ['nb', 'Norwegian'],
      ['pl', 'Polish'],
      ['pt', 'Portuguese'],
      ['pt-BR', 'Portuguese, Brazilian voice'],
      ['ro', 'Romanian'],
      ['sr-Latn', 'Serbian in Latin letters'],
      ['sk', 'Slovak'],
      ['sl', 'Slovenian'],
      ['es', 'Spanish'],
      ['es-MX', 'Spanish, Mexican voice'],
      ['sv', 'Swedish'],
      ['tr', 'Turkish'],
    ],
    cyrillic: [
      ['bg', 'Bulgarian'],
      ['mk', 'Macedonian'],
      ['ru', 'Russian'],
      ['sr', 'Serbian'],
      ['uk', 'Ukrainian'],
    ],
  };
  const MODELS = [
    ['gpt', 'ChatGPT'],
    ['gemma', 'Gemma'],
  ];

  // The voices used when none is chosen. Azure's Ava Multilingual reads most
  // languages in Latin letters (and Greek and others) in one voice.
  const AZURE_VOICE = { latin: 'en-US-AvaMultilingualNeural', cyrillic: 'bg-BG-KalinaNeural' };
  const GOOGLE_LANGUAGE = { latin: 'en-US', cyrillic: 'bg-BG' }; // Google picks the voice
  const ELEVEN_MODEL = 'eleven_multilingual_v2';

  // How the dialog names an empty choice.
  const DEFAULT_LABELS = {
    azure: { latin: 'Ava Multilingual (default)', cyrillic: 'Kalina, Bulgarian (default)' },
    google: { latin: "Google's pick for English (US)", cyrillic: "Google's pick for Bulgarian" },
    elevenlabs: { voice: 'The first of your voices', model: 'Multilingual v2 (default)' },
  };

  const DEFAULTS = {
    provider: 'service',
    highlight: true, // tint the paragraphs being read
    follow: true, // scroll the preview to them
    service: {
      key: '', // the client's key in APIsAccess
      model: '', // '' = the default for the client: the service's own, if the client may use it
      latin: '', // '' = the service tells the language itself
      cyrillic: '',
    },
    // latin, cyrillic: the voice for text in that alphabet ('' = the default
    // above). Text in other alphabets gets the Latin one.
    azure: { key: '', region: '', latin: '', cyrillic: '' },
    google: { key: '', latin: '', cyrillic: '' },
    elevenlabs: { key: '', voice: '', model: '' },
  };
  const SECTIONS = PROVIDERS.map(([id]) => id);

  // ---------------------------------------------------------------------------
  // Settings

  const isCode = (list, value) => value === '' || list.some(([code]) => code === value);
  const NAME = /^[\w.:-]{0,200}$/; // voice and model names and ids

  // Known keys only, each of the right type and an allowed value.
  function clean(values) {
    const out = structuredClone(DEFAULTS);
    if (SECTIONS.includes(values.provider)) out.provider = values.provider;
    for (const name of ['highlight', 'follow']) {
      if (typeof values[name] === 'boolean') out[name] = values[name];
    }
    for (const section of SECTIONS) {
      const given = values[section];
      if (!given || typeof given !== 'object') continue;
      for (const field of Object.keys(out[section])) {
        if (typeof given[field] === 'string') out[section][field] = given[field].trim().slice(0, 500);
      }
    }

    const { service, azure, google, elevenlabs } = out;
    if (!isCode(LANGUAGES.latin, service.latin)) service.latin = '';
    if (!isCode(LANGUAGES.cyrillic, service.cyrillic)) service.cyrillic = '';
    if (!isCode(MODELS, service.model)) service.model = '';
    azure.region = azure.region.toLowerCase().replace(/\s+/g, '');
    if (!/^[a-z0-9]*$/.test(azure.region)) azure.region = '';
    for (const [section, field] of [
      [azure, 'latin'],
      [azure, 'cyrillic'],
      [google, 'latin'],
      [google, 'cyrillic'],
      [elevenlabs, 'voice'],
      [elevenlabs, 'model'],
    ]) {
      if (!NAME.test(section[field])) section[field] = '';
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Talking to the services

  const side = (script) => (script === 'cyrillic' ? 'cyrillic' : 'latin');
  const bytes = async (response) => new Uint8Array(await response.arrayBuffer());
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const escapeXml = (text) =>
    text
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ') // not allowed in XML
      .replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

  function wait(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  }

  // where: how the platform names the settings ("File > Read Aloud Settings").
  function needKey(conf, who, where) {
    if (!conf.key) throw new Error(`Add your ${who.keyName} in ${where}.`);
  }

  // A connection that failed: the platform's fetch rejects with an error
  // whose cause has a code, as Node's does.
  function unreachable(who, url, err, where) {
    const code = err.cause?.code;
    const { host, origin } = new URL(url);
    if (code === 'ECONNREFUSED') return new Error(`${who.name} isn't running at ${origin}.`);
    if (code === 'ENOTFOUND') {
      return new Error(`Couldn't find ${host}. Check ${who.place ? `${who.place} in ${where}, and ` : ''}the internet connection.`);
    }
    return new Error(`Couldn't reach ${who.name}: ${err.cause?.message ?? err.message}`);
  }

  // A refusal as a message for the user. Google and ElevenLabs explain theirs
  // in JSON; a wrong ElevenLabs key and a used-up quota are both 401.
  async function refusal(who, response, where) {
    const body = (await response.text().catch(() => '')).trim();
    let detail = body;
    let status = '';
    try {
      const json = JSON.parse(body);
      const inner = json.error ?? json.detail ?? {};
      detail = typeof inner === 'string' ? inner : inner.message ?? body;
      status = typeof inner === 'object' ? String(inner.status ?? '') : '';
    } catch {
      /* plain text, or nothing */
    }
    detail = detail.replace(/\s+/g, ' ').trim().slice(0, 300);
    const badKey =
      (response.status === 401 && (!status || /invalid|unauthori[sz]ed/i.test(status))) || /api key not valid/i.test(detail);
    if (badKey) return new Error(`${who.name} refused the key. Check it in ${where}.`);
    if (response.status === 401 || response.status === 403) return new Error(`${who.name} turned the request down: ${detail}`);
    return new Error(`${who.name} answered ${response.status}${detail ? `: ${detail}` : '.'}`);
  }

  // Options grouped for a <select>: [[group, [[value, label], ...]], ...],
  // groups and options in alphabetical order.
  function grouped(items) {
    const groups = new Map();
    for (const { group, value, label } of items) {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push([value, label]);
    }
    const byLabel = (a, b) => a[0].localeCompare(b[0]);
    return [...groups].sort(byLabel).map(([group, options]) => [group, options.sort((a, b) => a[1].localeCompare(b[1]))]);
  }

  // The chosen voices a service doesn't have (a typo, or another region).
  function missingVoices(chosen, voices) {
    const known = new Set(voices.map((voice) => voice.value));
    return [...new Set(chosen.filter((name) => name && !known.has(name)))];
  }

  // Why APIsAccess gave no token, for the user. It answers as RFC 6749 says:
  // {error, error_description}.
  function tokenRefusal(status, json, where) {
    const said = typeof json.error_description === 'string' ? json.error_description : '';
    if (status === 401 && /switched off/i.test(said)) return new Error('This key has been switched off in APIsAccess.');
    if (status === 401) return new Error(`APIsAccess doesn't know this key. Check it in ${where}.`);
    if (status === 429) return new Error('APIsAccess has turned down too many wrong keys from this address. Try again in a few minutes.');
    if (/may not use/i.test(said)) {
      return new Error('This key may not use the e-Prosveta TTS service. An admin can tick the service for its client in APIsAccess.');
    }
    return new Error(`APIsAccess answered ${status}${said || json.error ? `: ${said || json.error}` : '.'}`);
  }

  // Each service: speak({ text, speed, script, conf, signal }) gives { audio,
  // speed } (the speed it was made at: 1 when the service can't change it, and
  // the player makes up the difference); check(conf, signal) gives { good,
  // text, lists } for the settings dialog. conf is the service's own section of
  // the settings. send: a request, retried while the service is busy, and
  // throwing the refusal as a message for the user; connect: only the request
  // (a failed connection as a message); where: how the platform names the settings.
  function makeServices({ send, connect, where }) {
    const accessWho = { name: 'APIsAccess' };

    return {
      service: {
        who: { name: 'The reading service', keyName: 'e-Prosveta key' },
        held: null, // the token in use: { key, token, until }
        asking: null, // the token on its way: { key, promise }, so pieces read at once share it

        // A token for the service, valid 15 minutes. It is kept, and a new one
        // fetched a minute before it ends. fresh: a new one now (the
        // client's settings, which the token carries, may have changed).
        async token(conf, signal, fresh = false) {
          needKey(conf, this.who, where);
          const { key } = conf;
          if (!fresh && this.held?.key === key && this.held.until > Date.now()) return this.held.token;
          if (!fresh && this.asking?.key === key) return this.asking.promise;
          const promise = (async () => {
            const response = await connect(
              accessWho,
              `${ACCESS_URL}/oauth/token`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Basic ${btoa(`:${encodeURIComponent(key)}`)}`, // the key alone: APIsAccess finds the client by it
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({ grant_type: 'client_credentials', resource: SERVICE_ID }).toString(),
              },
              signal,
            );
            const json = await response.json().catch(() => ({}));
            if (!response.ok) throw tokenRefusal(response.status, json, where);
            if (typeof json.access_token !== 'string' || !json.access_token) throw new Error('APIsAccess sent no token.');
            const seconds = Number(json.expires_in) > 0 ? Number(json.expires_in) : 900;
            this.held = { key, token: json.access_token, until: Date.now() + Math.max(seconds - 60, seconds / 2) * 1000 };
            return json.access_token;
          })();
          const asking = { key, promise };
          this.asking = asking;
          try {
            return await promise;
          } finally {
            if (this.asking === asking) this.asking = null;
          }
        },

        // A request to the service with the token. A token the service turns
        // down (it ended early: a new key, or the client switched off and on)
        // is replaced once. The service retries Azure itself, so a 429 here is
        // the client's monthly limit, and isn't retried.
        async call(conf, path, init, signal, fresh = false) {
          for (let attempt = 1; ; attempt += 1) {
            const token = await this.token(conf, signal, fresh || attempt > 1);
            const headers = { ...init.headers, Authorization: `Bearer ${token}` };
            const response = await connect(this.who, `${SERVICE_URL}${path}`, { ...init, headers }, signal);
            if (response.status === 401 && attempt === 1) continue;
            if (!response.ok) throw await refusal(this.who, response, where);
            return response;
          }
        },

        async speak({ text, speed, script, conf, signal }) {
          const body = { text, speed };
          const language = { latin: conf.latin, cyrillic: conf.cyrillic }[script];
          if (language) body.language = language;
          if (conf.model) body.model = conf.model;
          const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
          return { audio: await bytes(await this.call(conf, '/api/tts', init, signal)), speed };
        },

        // Costs nothing: a new token, and GET /api/me, which says what the
        // client may use (its AIs, and whether each answers now), its limit
        // and usage this month, and whether the service can make audio.
        async check(conf, signal) {
          const me = await (await this.call(conf, '/api/me', {}, signal, true)).json();
          const lists = {
            defaultModel: typeof me.model === 'string' ? me.model : '',
            models: (Array.isArray(me.models) ? me.models : []).map((m) => ({ id: m.id, label: m.label ?? m.id, ready: m.ready !== false })),
          };
          const who = me.name ? `Signed in as ${me.name}` : 'Signed in';
          if (me.azure === false) return { good: false, text: `${who}, but the service can't make audio now (it has no Azure key).`, lists };
          const used = Number(me.usage?.chars) || 0;
          const limit = Number(me.limits?.monthly_chars) || 0;
          const count = (n) => n.toLocaleString('en');
          const usage = limit ? `${count(used)} of ${count(limit)} characters read this month` : `${count(used)} characters read this month`;
          const bulgarian = me.languages === false ? ' This key has every text read as Bulgarian.' : '';
          if (limit && used >= limit) return { good: false, text: `${who}, but the monthly limit is used up: ${usage}.`, lists };
          return { good: true, text: `${who}. ${usage}.${bulgarian}`, lists };
        },
      },

      azure: {
        who: { name: 'Microsoft Azure', place: 'the region' },
        base: (conf) => `https://${conf.region}.tts.speech.microsoft.com/cognitiveservices`,
        ready(conf) {
          if (!conf.key || !conf.region) throw new Error(`Add your Azure Speech key and region in ${where}.`);
        },

        async speak({ text, speed, script, conf, signal }) {
          this.ready(conf);
          const voice = conf[side(script)] || AZURE_VOICE[side(script)];
          const percent = Math.round((speed - 1) * 100);
          let body = escapeXml(text);
          if (percent) body = `<prosody rate="${percent > 0 ? '+' : ''}${percent}%">${body}</prosody>`;
          const ssml =
            `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(voice.split('-').slice(0, 2).join('-'))}">` +
            `<voice name="${escapeXml(voice)}">${body}</voice></speak>`;
          const init = {
            method: 'POST',
            headers: {
              'Ocp-Apim-Subscription-Key': conf.key,
              'Content-Type': 'application/ssml+xml',
              'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
            },
            body: ssml,
          };
          return { audio: await bytes(await send(this.who, `${this.base(conf)}/v1`, init, signal)), speed };
        },

        // The voice list is free.
        async check(conf, signal) {
          this.ready(conf);
          const init = { headers: { 'Ocp-Apim-Subscription-Key': conf.key } };
          const list = await (await send(this.who, `${this.base(conf)}/voices/list`, init, signal)).json();
          const voices = list
            .filter((v) => v.ShortName && v.Status !== 'Deprecated')
            .map((v) => ({
              group: v.LocaleName ?? v.Locale,
              value: v.ShortName,
              label: [v.DisplayName ?? v.ShortName, v.Gender?.toLowerCase(), v.Status === 'Preview' && 'preview'].filter(Boolean).join(', '),
            }));
          const lists = { voices: grouped(voices) };
          const missing = missingVoices([conf.latin || AZURE_VOICE.latin, conf.cyrillic || AZURE_VOICE.cyrillic], voices);
          if (missing.length) return { good: false, text: `Connected, but ${conf.region} has no voice ${missing.join(' or ')}.`, lists };
          return { good: true, text: `Connected to Microsoft Azure in ${conf.region}. ${voices.length} voices.`, lists };
        },
      },

      google: {
        who: { name: 'Google', keyName: 'Google Cloud API key' },
        url: 'https://texttospeech.googleapis.com/v1',

        async speak({ text, speed, script, conf, signal }) {
          needKey(conf, this.who, where);
          const name = conf[side(script)];
          // Chirp voices can't change speed, and Google's own pick may be one:
          // those are made at their own speed, and the player changes it.
          const rated = Boolean(name) && !/chirp/i.test(name);
          const body = {
            input: { text },
            voice: name ? { languageCode: name.split('-').slice(0, 2).join('-'), name } : { languageCode: GOOGLE_LANGUAGE[side(script)] },
            audioConfig: { audioEncoding: 'MP3', ...(rated && speed !== 1 && { speakingRate: speed }) },
          };
          const init = { method: 'POST', headers: { 'X-Goog-Api-Key': conf.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
          const { audioContent } = await (await send(this.who, `${this.url}/text:synthesize`, init, signal)).json();
          if (!audioContent) throw new Error('Google sent no audio.');
          return { audio: fromBase64(audioContent), speed: rated ? speed : 1 };
        },

        async check(conf, signal) {
          needKey(conf, this.who, where);
          const init = { headers: { 'X-Goog-Api-Key': conf.key } };
          const { voices: list = [] } = await (await send(this.who, `${this.url}/voices`, init, signal)).json();
          let languageName = (code) => code;
          try {
            const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }); // English (United States), as Azure's
            languageName = (code) => names.of(code) ?? code;
          } catch {
            /* codes, then */
          }
          const voices = list
            .filter((v) => v.name)
            .map((v) => ({
              group: languageName(v.languageCodes?.[0] ?? v.name.split('-').slice(0, 2).join('-')),
              value: v.name,
              label: [v.name.split('-').slice(2).join(' '), v.ssmlGender?.toLowerCase()].filter(Boolean).join(', '),
            }));
          const lists = { voices: grouped(voices) };
          const missing = missingVoices([conf.latin, conf.cyrillic], voices);
          if (missing.length) return { good: false, text: `Connected, but Google has no voice ${missing.join(' or ')}.`, lists };
          return { good: true, text: `Connected to Google Cloud. ${voices.length} voices.`, lists };
        },
      },

      elevenlabs: {
        who: { name: 'ElevenLabs', keyName: 'ElevenLabs API key' },
        url: 'https://api.elevenlabs.io',
        firstVoice: new Map(), // key -> the first voice's id, for when none is chosen

        // All the account's voices, 100 at a time.
        async voices(conf, signal) {
          const voices = [];
          let token = '';
          for (let page = 0; page < 20; page += 1) {
            const query = new URLSearchParams({ page_size: '100', ...(token && { next_page_token: token }) });
            const init = { headers: { 'xi-api-key': conf.key } };
            const json = await (await send(this.who, `${this.url}/v2/voices?${query}`, init, signal)).json();
            voices.push(...(json.voices ?? []));
            token = json.next_page_token ?? '';
            if (!json.has_more || !token) break;
          }
          if (voices[0]) this.firstVoice.set(conf.key, voices[0].voice_id);
          return voices;
        },

        // At the voice's own speed (asking for another would replace the voice's
        // stored settings): the player plays it faster or slower.
        async speak({ text, conf, signal }) {
          needKey(conf, this.who, where);
          const voice = conf.voice || this.firstVoice.get(conf.key) || (await this.voices(conf, signal))[0]?.voice_id;
          if (!voice) throw new Error('Your ElevenLabs account has no voices. Add one at elevenlabs.io.');
          const init = {
            method: 'POST',
            headers: { 'xi-api-key': conf.key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
            body: JSON.stringify({ text, model_id: conf.model || ELEVEN_MODEL }),
          };
          const url = `${this.url}/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`;
          return { audio: await bytes(await send(this.who, url, init, signal)), speed: 1 };
        },

        async check(conf, signal) {
          needKey(conf, this.who, where);
          const init = { headers: { 'xi-api-key': conf.key } };
          const [list, models] = await Promise.all([
            this.voices(conf, signal),
            send(this.who, `${this.url}/v1/models`, init, signal).then((response) => response.json()),
          ]);
          const voices = list.map((v) => ({
            group: v.category === 'premade' ? 'ElevenLabs voices' : 'Your voices',
            value: v.voice_id,
            label: v.name ?? v.voice_id,
          }));
          const lists = {
            voices: grouped(voices),
            models: (Array.isArray(models) ? models : []).filter((m) => m.can_do_text_to_speech).map((m) => [m.model_id, m.name ?? m.model_id]),
          };
          const missing = missingVoices([conf.voice], voices);
          if (missing.length) return { good: false, text: "Connected, but the chosen voice isn't among your ElevenLabs voices.", lists };
          return { good: true, text: `Connected to ElevenLabs. ${voices.length} voices.`, lists };
        },
      },
    };
  }

  /**
   * platform: {
   *   load(): Promise<{ values, migrated }>: the saved settings, keys readable
   *     ({} the first time); migrated: save them back at once (brought over
   *     from an older format).
   *   save(values): Promise: keeps the settings (the platform protects the keys).
   *   fetch(url, init): as the global fetch. A connection that fails rejects
   *     with an error whose cause has a code (ECONNREFUSED, ENOTFOUND), as
   *     Node's does.
   *   settingsName: how messages name the settings (default "Read Aloud Settings").
   * }
   * Gives { speak, stop, check, describe, update }.
   */
  function createReadAloud(platform) {
    const where = platform.settingsName ?? 'Read Aloud Settings';
    let store = null;
    let loading = null;

    async function save() {
      await platform.save(structuredClone(store));
    }

    async function settings() {
      if (store) return store;
      loading ??= (async () => {
        let loaded = null;
        try {
          loaded = await platform.load();
        } catch {
          /* unreadable: the defaults */
        }
        const values = loaded?.values && typeof loaded.values === 'object' ? loaded.values : {};
        // Until Nov 2026 the e-Prosveta service was one of its own, at an
        // address set here, with a key of its own (WIDGET_KEY), which
        // APIsAccess doesn't know. That key goes; the address isn't kept.
        const old = values.service && typeof values.service === 'object' && 'url' in values.service;
        if (old) values.service = { ...values.service, key: '' };
        store = clean(values);
        if (loaded?.migrated || old) await save().catch(() => {}); // brought over again next time
        return store;
      })();
      try {
        return await loading;
      } finally {
        loading = null;
      }
    }

    // Everything the settings dialog shows: the values and the choices.
    async function describe() {
      return {
        settings: structuredClone(await settings()),
        providers: PROVIDERS,
        languages: LANGUAGES,
        models: MODELS,
        defaults: DEFAULT_LABELS,
      };
    }

    // patch: top-level values, and for a service's section only the fields that
    // change ({ azure: { region: 'westeurope' } }).
    async function update(patch) {
      const current = await settings();
      const next = { ...current };
      for (const [name, value] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
        if (!Object.hasOwn(DEFAULTS, name)) continue;
        next[name] = SECTIONS.includes(name) && value && typeof value === 'object' ? { ...current[name], ...value } : value;
      }
      store = clean(next);
      await save();
      return describe();
    }

    // A request; a connection that fails is an Error with a message for the user.
    async function connect(who, url, init, signal) {
      try {
        return await platform.fetch(url, { ...init, headers: { 'User-Agent': 'pdf-plus-plus', ...init.headers }, signal });
      } catch (err) {
        if (signal.aborted) throw err;
        throw unreachable(who, url, err, where);
      }
    }

    // A request to a service; when it fails, an Error with a message for the
    // user. A busy service (429: Azure's free tier allows 20 requests a minute)
    // is asked again after 5, 10 and 15 seconds.
    async function send(who, url, init, signal) {
      for (let attempt = 1; ; attempt += 1) {
        const response = await connect(who, url, init, signal);
        if (response.status === 429 && attempt <= 3) {
          await wait(5000 * attempt, signal);
          continue;
        }
        if (!response.ok) throw await refusal(who, response, where);
        return response;
      }
    }

    const services = makeServices({ send, connect, where });
    const inFlight = new Set();

    /**
     * MP3 for one piece of text: { audio: Uint8Array, speed }, or null if stop()
     * cancelled it. Throws an Error with a message for the user.
     * speed: from 0.5 (half speed) to 2 (twice as fast); the result says what
     * speed the audio was made at (1 when the service can't change it).
     * script: the piece's alphabet ('latin', 'cyrillic', ...), which picks the
     * language or voice set in the settings.
     */
    async function speak(text, { speed = 1, script = null } = {}) {
      const s = await settings();
      const service = services[s.provider];
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.timedOut = true;
        controller.abort();
      }, TIMEOUT_MS);
      inFlight.add(controller);
      try {
        return await service.speak({
          text,
          speed: Number.isFinite(speed) ? Math.min(SPEED[1], Math.max(SPEED[0], speed)) : 1,
          script,
          conf: s[s.provider],
          signal: controller.signal,
        });
      } catch (err) {
        if (controller.cancelled) return null; // stopped while the audio was on its way
        if (controller.timedOut) throw new Error(`${service.who.name} didn't answer within 2 minutes.`);
        throw err;
      } finally {
        clearTimeout(timer);
        inFlight.delete(controller);
      }
    }

    // Reading stopped: drop the requests still waiting for audio.
    function stop() {
      for (const controller of inFlight) {
        controller.cancelled = true;
        controller.abort();
      }
    }

    /**
     * For the settings dialog: can the chosen service be reached with these
     * settings? { provider, good, text, lists }, lists being what the dialog's
     * choices can be filled with (voices, models).
     */
    async function check() {
      const s = await settings();
      const service = services[s.provider];
      try {
        return { provider: s.provider, ...(await service.check(s[s.provider], AbortSignal.timeout(CHECK_TIMEOUT_MS))) };
      } catch (err) {
        const text = err.name === 'TimeoutError' ? `${service.who.name} didn't answer within ${CHECK_TIMEOUT_MS / 1000} seconds.` : err.message;
        return { provider: s.provider, good: false, text };
      }
    }

    return { speak, stop, check, describe, update };
  }

  return { createReadAloud, SECTIONS, DEFAULTS };
});
