// The program `unimux-voice` with its real models, driven as the app does it, for verify-voice.mjs. Nothing is played: what it
// says goes into a file, what it hears comes from files or from its own voice.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const RATE = 16_000;
const CRATE = resolve(import.meta.dirname, '../src-tauri/crates/unimux-voice/src');
/** The second answer of the study, as the reading table hands it on: a word, a sentence, and several with numbers. */
const ANSWER = [
  'Gotowe.',
  'Dodałem przycisk „Zapisz” w pliku App kropka tsx i poprawiłem test, który nie przechodził.',
  'Zmieniłem trzy pliki. Wszystkie czterdzieści osiem testów przechodzi. Build trwa teraz dwanaście sekund zamiast czterdziestu. Jeśli chcesz, mogę teraz zrobić commit albo najpierw pokazać ci zmiany.',
];
/** As long as the page hands on a part at most: the voice makes it in pieces. */
const LONG = 'Zmieniłem sposób zapisu stanu, żeby plik nigdy nie był pusty, a po awarii program czyta kopię, która powstaje przy każdym zapisie. Dodałem też test, który sprawdza, czy po przerwanym zapisie nic nie ginie. Wszystkie czterdzieści osiem testów przechodzi, a cały zestaw trwa teraz dwanaście sekund.';
const EVERYDAY = ['Hej, kup se klej.', 'Pokaż mi ten plik.', 'Dobra, zrób to jeszcze raz.', 'Tak, jasne.'];

/** Frames of `[u32 length][JSON][u32 length][samples]`, as wire.rs has them. */
function start(program, folder) {
  const child = spawn(program, ['--folder', folder, '--idle-ms', '60000'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const waiting = new Map();
  let bytes = Buffer.alloc(0);
  let last = 0;
  child.stdout.on('data', (more) => {
    bytes = Buffer.concat([bytes, more]);
    for (;;) {
      if (bytes.length < 4) return;
      const head = bytes.readUInt32LE(0);
      if (bytes.length < 8 + head) return;
      const body = bytes.readUInt32LE(4 + head);
      if (bytes.length < 8 + head + body) return;
      const { id, told } = JSON.parse(bytes.toString('utf8', 4, 4 + head));
      const sound = new Int16Array(new Uint8Array(bytes.subarray(8 + head, 8 + head + body)).buffer);
      bytes = bytes.subarray(8 + head + body);
      waiting.get(id)?.done({ told, sound });
      waiting.delete(id);
    }
  });
  child.on('exit', (code) => { for (const { fail } of waiting.values()) fail(new Error(`unimux-voice ended (${code})`)); });
  const ask = (what, sound = new Int16Array()) => new Promise((done, fail) => {
    const id = ++last;
    waiting.set(id, { done, fail });
    const head = Buffer.from(JSON.stringify({ id, ...what }));
    const lengths = [head.length, sound.byteLength].map((n) => { const four = Buffer.alloc(4); four.writeUInt32LE(n); return four; });
    child.stdin.write(Buffer.concat([lengths[0], head, lengths[1], Buffer.from(sound.buffer, sound.byteOffset, sound.byteLength)]));
  });
  return { ask, end: () => child.stdin.end() };
}

/** A WAV file of 16 kHz, mono, in 16 bits or floats. */
function readWav(file) {
  const bytes = readFileSync(file);
  let isFloat = false;
  for (let at = 12; at + 8 <= bytes.length;) {
    const [name, long] = [bytes.toString('latin1', at, at + 4), bytes.readUInt32LE(at + 4)];
    if (name === 'fmt ') isFloat = bytes.readUInt16LE(at + 8) === 3;
    if (name === 'data') {
      const body = new Uint8Array(bytes.subarray(at + 8, at + 8 + long)).buffer;
      return isFloat ? Int16Array.from(new Float32Array(body), (s) => s * 32767) : new Int16Array(body);
    }
    at += 8 + long + (long % 2);
  }
  throw new Error(`${file} has no sound`);
}

function writeWav(file, sound, rate) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + sound.byteLength, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(sound.byteLength, 40);
  writeFileSync(file, Buffer.concat([head, Buffer.from(sound.buffer, sound.byteOffset, sound.byteLength)]));
}

/** To the 16 kHz of the microphone; good enough for a model that hears. */
function asMicrophone(sound, rate) {
  const step = rate / RATE;
  return Int16Array.from({ length: Math.floor(sound.length / step) }, (_, i) => {
    const part = sound.subarray(Math.floor(i * step), Math.max(Math.floor(i * step) + 1, Math.floor((i + 1) * step)));
    return part.reduce((sum, s) => sum + s, 0) / part.length;
  });
}

const joined = (sounds) => {
  const all = new Int16Array(sounds.reduce((n, sound) => n + sound.length, 0));
  let at = 0;
  for (const sound of sounds) { all.set(sound, at); at += sound.length; }
  return all;
};

/** A turn of the microphone: half a second of a quiet room on both sides. */
const asTurn = (sound) => {
  // The same noise in every run.
  let seed = 1;
  const noise = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 - 0.5; };
  const room = () => Int16Array.from({ length: RATE / 2 }, () => noise() * 60);
  return joined([room(), sound, room()]);
};

/** The silences inside of a sound, in ms: 42 dB under its loudest hundredth of a second. */
export function pausesIn(sound, rate) {
  const long = Math.floor(rate / 100);
  const power = Array.from({ length: Math.floor(sound.length / long) }, (_, i) => sound.subarray(i * long, (i + 1) * long).reduce((sum, s) => sum + s * s, 0) / long);
  const least = Math.max(...power) * 10 ** -4.2;
  const spoken = power.flatMap((p, i) => (p > least ? [i] : []));
  return spoken.slice(1).map((at, i) => (at - spoken[i] - 1) * 10).filter((ms) => ms > 0);
}

/** How loud speech is, in dB: its hundredths of a second that are at most 20 dB under the loudest one. */
export function loudnessOf(sound, rate) {
  const long = Math.floor(rate / 100);
  const power = Array.from({ length: Math.floor(sound.length / long) }, (_, i) => sound.subarray(i * long, (i + 1) * long).reduce((sum, s) => sum + s * s, 0) / long);
  const voiced = power.filter((p) => p > Math.max(...power) / 100);
  return 10 * Math.log10(voiced.reduce((sum, p) => sum + p, 0) / voiced.length / 32768 ** 2);
}

const words = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** How many words have to be changed, added or taken away. */
export function wrongWords(wanted, heard) {
  let before = heard.map((_, i) => i + 1);
  before.unshift(0);
  for (const [i, word] of wanted.entries()) {
    const now = [i + 1];
    for (const [j, other] of heard.entries()) now.push(Math.min(before[j + 1] + 1, now[j] + 1, before[j] + (word === other ? 0 : 1)));
    before = now;
  }
  return before.at(-1);
}

/**
 * `models`: a folder as unimux has it. `clips`: a folder with `items.json` ([{ f, text, kind: 'syn' }]) and its WAV files:
 * short everyday sentences in Polish. `into`: where the sound of the answer goes.
 */
export async function checkRealVoice({ program, models, clips, into, expect }) {
  const packs = readdirSync(models);
  const folderOf = (pack) => { const name = packs.find((f) => f.startsWith(`${pack}-`)); return name && join(models, name); };
  const speech = { language: 'pl', system: ['pl'] };
  const helper = start(program, models);
  try {
    const sums = [...readFileSync(join(CRATE, 'mask.rs'), 'utf8').matchAll(/HearModel::\w+ => "([0-9a-f]{64})"/g)].map((m) => m[1]);
    for (const [i, model] of ['parakeet-redux', 'parakeet-ultra'].entries()) {
      const folder = folderOf(model);
      if (!folder) { console.log(`     ${model} is not in ${models}: not checked`); continue; }
      const { told } = await helper.ask({ do: 'loadHear', hear: { model, folder }, speech });
      const copy = join(folder, 'joiner.masked.onnx');
      const sum = existsSync(copy) && createHash('sha256').update(readFileSync(copy)).digest('hex');
      expect(told === 'done' && sum === sums[1 - i], `${model} is held to the letters of our languages (${sum || JSON.stringify(told)})`);
    }

    const folder = folderOf('supertonic-3');
    await helper.ask({ do: 'loadVoice', folder });
    const say = async (text, language = 'pl') => {
      const from = performance.now();
      const { told, sound } = await helper.ask({ do: 'say', session: 0, folder, line: { text, language, voice: 0, speed: 1.05, steps: 8 } });
      if (!told.sound) throw new Error(`nothing said: ${JSON.stringify(told)}`);
      return { sound, rate: told.sound.rate, took: performance.now() - from };
    };
    const parts = [];
    for (const text of [...ANSWER, LONG]) parts.push(await say(text));
    const answer = joined(parts.map((part) => part.sound));
    const pauses = pausesIn(answer, parts[0].rate);
    writeWav(join(into, 'verify-voice-answer.wav'), answer, parts[0].rate);
    console.log(`     the answer: ${(answer.length / parts[0].rate).toFixed(1)} s, its first word after ${(parts[0].took / 1000).toFixed(2)} s`);
    expect(Math.max(...pauses) <= 450, `no hole between the parts of an answer: the longest pause is ${Math.max(...pauses)} ms`);
    const loud = parts.map((part) => loudnessOf(part.sound, part.rate));
    expect(Math.max(...loud) - Math.min(...loud) <= 1, `every part is as loud: ${loud.map((db) => db.toFixed(1)).join(', ')} dB`);

    const long = say(LONG).catch(() => null);
    await new Promise((done) => { setTimeout(done, 300); });
    void helper.ask({ do: 'hush', session: 0 });
    const next = await say('Agent prosi o zgodę.');
    await long;
    // Only the piece that is being made is in its way: about half of the part.
    expect(next.took <= 0.75 * parts.at(-1).took, `after an interruption the next words come in ${(next.took / 1000).toFixed(1)} s, a whole part takes ${(parts.at(-1).took / 1000).toFixed(1)} s`);

    // The small one is what Polish begins with.
    for (const [session, model, pack] of [[1, 'quick', 'quick-pl'], [2, 'parakeet-ultra', 'parakeet-ultra']]) {
      const hear = { model, folder: folderOf(pack) };
      if (!hear.folder) { console.log(`     ${pack} is not in ${models}: not checked`); continue; }
      await helper.ask({ do: 'open', session, hear, speech, live: null });
      const listen = async (sound) => {
        const turn = asTurn(sound);
        for (let at = 0; at < turn.length; at += 1600) await helper.ask({ do: 'feed', session }, turn.slice(at, at + 1600));
        const from = performance.now();
        const { told } = await helper.ask({ do: 'hear', session, hear, speech });
        if (!told.text) throw new Error(`nothing heard: ${JSON.stringify(told)}`);
        await helper.ask({ do: 'forget', session });
        return { text: told.text.text, isDoubtful: told.text.is_doubtful, took: performance.now() - from };
      };
      const foreign = (text) => /[^\P{L}a-ząćęłńóśźż]/iu.test(text);
      const own = [];
      for (const text of EVERYDAY) {
        const { sound, rate } = await say(text);
        const { text: is, isDoubtful } = await listen(asMicrophone(sound, rate));
        own.push([text, is, isDoubtful]);
      }
      const share = (pairs) => pairs.reduce((n, [text, heard]) => n + wrongWords(words(text), words(heard)), 0) / pairs.reduce((n, [text]) => n + words(text).length, 0);
      // The voice says a sentence a little differently every time, and now and then one word is no word at all.
      const strange = own.filter(([, heard]) => foreign(heard));
      expect(share(own) <= 0.34 && strange.length <= 1 && own.every(([, heard, isDoubtful]) => isDoubtful === foreign(heard)), `${model}: short Polish sentences come out in Polish: ${own.map(([, heard]) => heard).join(' | ')}`);

      if (model === 'parakeet-ultra') {
        const spanish = await say('El niño quiere comer una piña mañana por la mañana.', 'es');
        const other = await listen(asMicrophone(spanish.sound, spanish.rate));
        expect(other.isDoubtful === foreign(other.text) && other.isDoubtful, `another language than the spoken one is doubtful: ${other.text}`);
      }

      if (clips) {
        const items = JSON.parse(readFileSync(join(clips, 'items.json'), 'utf8')).filter((item) => item.kind === 'syn');
        const heard = [];
        for (const { f, text } of items) {
          const { text: is, isDoubtful, took } = await listen(readWav(join(clips, f)));
          heard.push({ clip: f, said: text, heard: is, isDoubtful, took: Math.round(took) });
        }
        writeFileSync(join(into, `verify-voice-clips-${model}.json`), JSON.stringify(heard, null, 1));
        const wrong = 100 * share(heard.map((item) => [item.said, item.heard]));
        const [others, doubts] = [heard.filter((item) => foreign(item.heard)).length, heard.filter((item) => item.isDoubtful).length];
        const took = heard.map((item) => item.took).sort((a, b) => a - b);
        // With other noise in the room the same clips gave 7.0 to 8.7 %; without the opener and the mask 10 to 11 %.
        expect(wrong <= 9 && others <= 1 && heard.every((item) => item.isDoubtful === foreign(item.heard)), `${model}, ${heard.length} short clips: ${wrong.toFixed(1)} % wrong words, ${others} with letters of another language, ${doubts} doubtful; ${took[took.length >> 1]} ms each, ${took.at(-1)} ms at most`);
      }
      await helper.ask({ do: 'close', session });
    }
  } finally {
    helper.end();
  }
}
