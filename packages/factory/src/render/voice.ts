import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DomainError } from "@aaf/core";
import { ffmpeg, probeDuration } from "./ffmpeg";

/**
 * Voice providers. A project names its provider explicitly; a missing provider is an error, never a silent switch.
 *  - local_windows: the operating system's own offline voices (System.Speech). Free, English only on this machine.
 *  - none: no narration (captions only). Chosen explicitly by the person.
 *  - elevenlabs: render/elevenlabs.ts (SimplyClone gen-vo.mjs pattern: one take per beat, with-timestamps), used by the
 *    Visual Composer only, behind an approved character budget; needs ELEVENLABS_API_KEY for this workspace.
 */
export type VoiceId = "local_windows" | "none" | "elevenlabs";
export interface VoiceInfo {
  id: VoiceId;
  label: string;
  languages: string[];
  available: boolean;
  blockedBy?: string;
  costNote: string;
}

const PS1 = `param([string]$TextFile, [string]$OutFile, [string]$Culture, [string]$MarksFile = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq $Culture } | Select-Object -First 1
if (-not $v) { $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $Culture.Substring(0,2) } | Select-Object -First 1 }
if (-not $v) { Write-Error 'no installed voice for this language'; exit 3 }
$s.SelectVoice($v.VoiceInfo.Name)
$s.Rate = 0
$marks = New-Object System.Collections.ArrayList
if ($MarksFile) { $s.add_SpeakProgress([System.EventHandler[System.Speech.Synthesis.SpeakProgressEventArgs]]{ param($a, $e) [void]$marks.Add(('{0}|{1}|{2}' -f [int]$e.AudioPosition.TotalMilliseconds, $e.CharacterPosition, $e.CharacterCount)) }) }
$s.SetOutputToWaveFile($OutFile)
$s.Speak([System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8))
$s.Dispose()
if ($MarksFile) { [System.IO.File]::WriteAllText($MarksFile, ($marks -join [Environment]::NewLine), [System.Text.Encoding]::ASCII) }
Write-Output $v.VoiceInfo.Name
`;

let windowsVoices: string[] | null = null;
function installedWindowsLanguages(): string[] {
  if (process.platform !== "win32") return [];
  if (windowsVoices) return windowsVoices;
  const r = spawnSync(
    /*turbopackIgnore: true*/
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | % { $_.VoiceInfo.Culture.TwoLetterISOLanguageName }",
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
  windowsVoices =
    r.status === 0
      ? [
          ...new Set(
            r.stdout
              .split(/\r?\n/)
              .map((x) => x.trim())
              .filter(Boolean),
          ),
        ]
      : [];
  return windowsVoices;
}

/**
 * `onWorker`: the page runs on a host that does not render (e.g. Vercel); the offline voice lives on the render worker
 * (the owner's Windows machine, English voices). It is offered as such and verified by the worker when it renders: a
 * worker without that voice fails the render with the reason, it never substitutes another voice.
 */
export function voices(env: { ELEVENLABS_API_KEY?: string } = {}, opts: { onWorker?: boolean } = {}): VoiceInfo[] {
  const langs = opts.onWorker ? ["en"] : installedWindowsLanguages();
  return [
    {
      id: "local_windows",
      label: opts.onWorker ? "Offline system voice (on the render worker)" : "Local system voice (offline)",
      languages: langs,
      available: langs.length > 0,
      blockedBy: langs.length ? undefined : "no offline system voice on this host (Windows System.Speech only)",
      costNote: opts.onWorker ? "no charge; checked by the worker when it renders" : "no charge",
    },
    { id: "none", label: "No voice (captions only)", languages: ["en", "el", "fr", "de", "es"], available: true, costNote: "no charge" },
    {
      id: "elevenlabs",
      label: "ElevenLabs (Visual Composer: stock or consented voice)",
      languages: ["en", "el", "fr", "de", "es"],
      available: !!env.ELEVENLABS_API_KEY,
      blockedBy: env.ELEVENLABS_API_KEY ? undefined : "ELEVENLABS_API_KEY not configured for this workspace",
      costNote: "metered by ElevenLabs per character; each render needs your approval of the character count; unchanged lines are cached",
    },
  ];
}

const CULTURE: Record<string, string> = { en: "en-GB", el: "el-GR", fr: "fr-FR", de: "de-DE", es: "es-ES" };

/** A spoken word and when it starts/ends inside its beat's WAV (seconds). */
export interface WordMark {
  word: string;
  start: number;
  end: number;
}
/** Even split by character weight: used for "no voice", and when a voice reports no marks. Labelled "estimated". */
export function estimateWords(text: string, sec: number): WordMark[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const weight = words.map((w) => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, "").length) + 1);
  const total = weight.reduce((a, b) => a + b, 0) || 1;
  let t = 0;
  return words.map((w, i) => {
    const d = (sec * weight[i]!) / total;
    const m = { word: w, start: +t.toFixed(3), end: +(t + d).toFixed(3) };
    t += d;
    return m;
  });
}

/**
 * Synthesizes one beat to a WAV. Returns the spoken duration in seconds.
 * `words: true` also writes `<wav>.words.json` ({timing, words: WordMark[]}): the system voice reports the real audio
 * position of every word (SpeakProgress), and in that mode only the trailing silence is trimmed so the marks stay exact.
 * Without it the output is unchanged (Basic Motion renders stay byte-identical).
 */
export async function synthesize(
  voice: VoiceId,
  language: string,
  text: string,
  outWav: string,
  estimateSec: number,
  opts: { words?: boolean } = {},
): Promise<number> {
  const wordsFile = outWav.replace(/\.wav$/, ".words.json");
  // ElevenLabs runs only through the Visual Composer (render/elevenlabs.ts, with its approval gate); never substituted
  if (voice === "elevenlabs")
    throw new DomainError("voice_unavailable", "ElevenLabs narration is available in the Visual Composer style; choose it there. Nothing is substituted.");
  const info = voices().find((v) => v.id === voice);
  if (!info) throw new DomainError("invalid_input", `Unknown voice ${voice}`);
  if (!info.available) throw new DomainError("voice_unavailable", `${info.label}: ${info.blockedBy}`);
  if (!info.languages.includes(language))
    throw new DomainError(
      "voice_unavailable",
      `${info.label} has no ${language} voice here. Choose another voice or language; nothing is substituted.`,
    );
  if (voice === "none") {
    ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", estimateSec.toFixed(3), "-c:a", "pcm_s16le", outWav]);
    if (opts.words) fs.writeFileSync(wordsFile, JSON.stringify({ timing: "estimated", words: estimateWords(text, estimateSec) }));
    return estimateSec;
  }
  // local_windows: fixed script file (ASCII), text passed as a UTF-8 file: nothing from the text reaches a command line
  const dir = path.dirname(outWav);
  const ps1 = path.join(dir, "_say.ps1");
  if (!fs.existsSync(ps1)) fs.writeFileSync(ps1, PS1, "ascii");
  const txt = outWav.replace(/\.wav$/, ".txt");
  fs.writeFileSync(txt, text, "utf8");
  const raw = outWav.replace(/\.wav$/, ".raw.wav");
  const marksFile = outWav.replace(/\.wav$/, ".marks.txt");
  const r = spawnSync(
    /*turbopackIgnore: true*/ "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      ps1,
      "-TextFile",
      txt,
      "-OutFile",
      raw,
      "-Culture",
      CULTURE[language] ?? "en-GB",
      ...(opts.words ? ["-MarksFile", marksFile] : []),
    ],
    {
      encoding: "utf8",
      timeout: 120_000,
    },
  );
  if (r.status !== 0 || !fs.existsSync(raw)) throw new DomainError("voice_failed", `Local voice failed: ${(r.stderr || "").slice(-300)}`);
  // normalise to 48 kHz mono and trim silence. Word mode trims only the END (inner pauses stay, so the marks stay true).
  ffmpeg([
    "-i",
    raw,
    "-af",
    opts.words
      ? "areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold=-50dB,areverse,aresample=48000"
      : "silenceremove=stop_periods=-1:stop_duration=0.3:stop_threshold=-50dB,aresample=48000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    outWav,
  ]);
  fs.rmSync(raw, { force: true });
  const sec = probeDuration(outWav);
  if (opts.words) {
    const marks = fs.existsSync(marksFile)
      ? fs
          .readFileSync(marksFile, "ascii")
          .split(/\r?\n/)
          .filter(Boolean)
          .map((l) => l.split("|").map(Number) as [number, number, number])
      : [];
    fs.rmSync(marksFile, { force: true });
    const words: WordMark[] = marks.map(([ms, pos, len], i) => ({
      word: text.slice(pos, pos + len),
      start: +(ms / 1000).toFixed(3),
      end: +Math.min(sec, (marks[i + 1]?.[0] ?? sec * 1000) / 1000).toFixed(3),
    }));
    fs.writeFileSync(
      wordsFile,
      JSON.stringify(words.length ? { timing: "measured", words } : { timing: "estimated", words: estimateWords(text, sec) }),
    );
  }
  return sec;
}
