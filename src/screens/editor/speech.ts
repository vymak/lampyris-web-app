/*
 * Dictation for "Zadat větou" through the browser's Web Speech API (Android: the system speech recognizer). Chrome,
 * Edge and Safari have it (prefixed as webkitSpeechRecognition); Firefox does not, and then no microphone is shown.
 * The browser's speech service may send the audio to its servers, which the text-entry consent says.
 */
import { voiceErrorKey, bestTranscript } from './sentenceLogic';

/** The parts of SpeechRecognition used here (the DOM typings do not declare it in every TypeScript version). */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;

function recognitionClass(): RecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** The browser offers speech recognition. */
export const speechRecognitionAvailable = () => recognitionClass() !== null;

export interface DictationCallbacks {
  /** The best transcript (it goes into the text field). */
  onText: (text: string) => void;
  /** A text key to show; never called when the user stopped the dictation. */
  onError: (key: string) => void;
  /** Always called last. */
  onEnd: () => void;
}

/**
 * Starts one dictation in [lang]; returns the function that stops it (what was heard so far is still delivered, and
 * stopping without any speech shows nothing).
 */
export function startDictation(lang: string, callbacks: DictationCallbacks): () => void {
  const Ctor = recognitionClass();
  if (!Ctor) {
    callbacks.onError('editor_voice_failed');
    callbacks.onEnd();
    return () => undefined;
  }
  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 3;
  let delivered = false;
  let failed = false;
  let ended = false;
  let stopped = false;
  recognition.onresult = (event) => {
    const results = Array.from(event.results);
    const last = results[results.length - 1];
    if (!last) return;
    const text = bestTranscript(Array.from(last).map((a) => a.transcript));
    if (text) {
      delivered = true;
      callbacks.onText(text);
    }
  };
  recognition.onerror = (event) => {
    failed = true;
    const key = voiceErrorKey(event.error);
    // Stopped by the user before anything was said: nothing to tell.
    if (key && !(stopped && event.error === 'no-speech')) callbacks.onError(key);
  };
  recognition.onend = () => {
    if (ended) return;
    ended = true;
    // Ended without a result and without an error: nothing was understood (unless the user stopped it).
    if (!delivered && !failed && !stopped) callbacks.onError('editor_voice_no_match');
    callbacks.onEnd();
  };
  try {
    recognition.start();
  } catch {
    ended = true;
    callbacks.onError('editor_voice_failed');
    callbacks.onEnd();
  }
  return () => {
    if (ended) return;
    stopped = true;
    try {
      recognition.stop();
    } catch {
      // Already stopped.
    }
  };
}

