/*
 * Keyboard shortcuts (web only): the pure part of useHotkeys (useHotkeys.ts), testable without a DOM.
 *
 * A shortcut is written like "mod+k", "mod+enter", "escape", "/", "?", "n" or a sequence "g t" (vim style: G, then T
 * within SEQUENCE_TIMEOUT_MS). "mod" is Ctrl, or ⌘ on a Mac (either is accepted everywhere). Single characters match
 * the typed character (event.key), so they work on any keyboard layout and Shift does not matter ("?" is Shift+, on
 * a Czech keyboard); letters with a modifier also match the physical key (event.code), so Ctrl+K works on a Cyrillic
 * layout too.
 *
 * One dispatcher handles every registered shortcut: the newest registration wins, shortcuts are ignored while the
 * user types in a field (unless allowInInputs) and while a modal dialog is open that does not contain the shortcut's
 * scope (the environment decides, see useHotkeys.ts).
 */

export const SEQUENCE_TIMEOUT_MS = 1500;

/** The parts of a KeyboardEvent the dispatcher reads (tests pass plain objects). */
export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target?: unknown;
  getModifierState?: (key: string) => boolean;
  preventDefault?: () => void;
}

export interface KeyCombo {
  /** Normalized key: lower-case letter, a character, or a named key ("enter", "escape", "arrowdown"). */
  key: string;
  mod: boolean;
  alt: boolean;
  /** Only for named keys (Shift+Enter); characters already carry Shift. */
  shift: boolean;
}

const NAMED: Record<string, string> = {
  esc: 'escape',
  escape: 'escape',
  enter: 'enter',
  return: 'enter',
  space: ' ',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  arrowup: 'arrowup',
  arrowdown: 'arrowdown',
  arrowleft: 'arrowleft',
  arrowright: 'arrowright',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  home: 'home',
  end: 'end',
};

/** "mod+k" → { key: 'k', mod: true }. One step of a sequence. */
export function parseCombo(spec: string): KeyCombo {
  // "+" itself is a key: "mod++" or a lone "+".
  const parts = spec === '+' ? ['+'] : spec.endsWith('++') ? [...spec.slice(0, -2).split('+'), '+'] : spec.split('+');
  const combo: KeyCombo = { key: '', mod: false, alt: false, shift: false };
  for (const raw of parts) {
    const part = raw.trim().toLowerCase();
    if (part === 'mod' || part === 'ctrl' || part === 'cmd' || part === 'meta') combo.mod = true;
    else if (part === 'alt' || part === 'option') combo.alt = true;
    else if (part === 'shift') combo.shift = true;
    else combo.key = NAMED[part] ?? part;
  }
  if (!combo.key) throw new Error(`Hotkey without a key: "${spec}"`);
  return combo;
}

/** "g t" → two steps; "mod+k" → one. */
export function parseHotkey(spec: string): KeyCombo[] {
  return spec
    .trim()
    .split(/\s+/)
    .map(parseCombo);
}

const isNamed = (key: string) => key.length > 1;

/** AltGr (Ctrl+Alt on Windows) types characters on many layouts; it is not a shortcut modifier then. */
function altGraph(e: KeyEventLike): boolean {
  return !!e.getModifierState?.('AltGraph');
}

/** Whether [e] is the key combination [combo]. */
export function matchesCombo(e: KeyEventLike, combo: KeyCombo): boolean {
  const key = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (isNamed(combo.key)) {
    return key === combo.key && mod === combo.mod && e.altKey === combo.alt && e.shiftKey === combo.shift;
  }
  // A character: Shift is part of the character; AltGr is not a modifier.
  const typedMod = altGraph(e) ? false : mod;
  const typedAlt = altGraph(e) ? false : e.altKey;
  if (typedMod !== combo.mod || typedAlt !== combo.alt) return false;
  if (key === combo.key) return true;
  // Letters with a modifier: the physical key, whatever the layout types.
  return combo.mod && /^[a-z]$/.test(combo.key) && e.code === `Key${combo.key.toUpperCase()}`;
}

/** The minimal element shape isTypingTarget reads (tests pass plain objects). */
interface ElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  readOnly?: boolean;
}

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset', 'submit', 'hidden']);

/** Whether keys typed into [target] are text (a text field, a select, an editable element). */
export function isTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementLike;
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has((el.type ?? 'text').toLowerCase());
  return false;
}

export interface HotkeyBinding {
  /** "mod+k", "g t", "escape" … */
  keys: string;
  handler: (e: KeyEventLike) => void;
  /** Fire also while typing in a field (form shortcuts: Ctrl+Enter, Esc). */
  allowInInputs?: boolean;
  /**
   * The element the shortcut belongs to (an editor, a pane). It fires while a modal dialog is open only if the dialog
   * contains it, never while it is hidden behind one (inert). Without a scope the shortcut is global: no dialog open.
   */
  scope?: () => unknown;
  /** Checked last: false skips the shortcut (and lets the next one try). */
  when?: (e: KeyEventLike) => boolean;
  /** Default true: the browser's own action (e.g. Ctrl+K = its search) is prevented. */
  preventDefault?: boolean;
}

export interface HotkeyEnvironment {
  now: () => number;
  /** Whether a dialog blocks [binding] (see HotkeyBinding.scope). */
  blocked: (binding: HotkeyBinding) => boolean;
}

interface Registered {
  binding: HotkeyBinding;
  steps: KeyCombo[];
  order: number;
}

/** Holds the registered shortcuts and decides which one a key press fires. */
export class HotkeyDispatcher {
  private entries: Registered[] = [];
  private order = 0;
  /** The first step of a sequence that was pressed, and when. */
  private pending: { combo: KeyEventLike; at: number } | null = null;

  constructor(private readonly env: HotkeyEnvironment) {}

  /** Registers [binding]; returns the function that removes it. */
  add(binding: HotkeyBinding): () => void {
    const entry: Registered = { binding, steps: parseHotkey(binding.keys), order: ++this.order };
    this.entries.push(entry);
    return () => {
      this.entries = this.entries.filter((e) => e !== entry);
    };
  }

  /** Whether a sequence ("g …") is waiting for its next key. */
  get waiting(): boolean {
    return this.pending !== null && this.env.now() - this.pending.at <= SEQUENCE_TIMEOUT_MS;
  }

  /** Handles one key press; returns whether a shortcut fired. */
  handle(e: KeyEventLike): boolean {
    if (e.isComposing || e.key === 'Process' || e.key === 'Dead' || e.key === 'Unidentified') return false;
    // Modifier keys alone neither fire nor break a sequence.
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'AltGraph') return false;
    const typing = isTypingTarget(e.target);
    const now = this.env.now();
    const pending = this.pending && now - this.pending.at <= SEQUENCE_TIMEOUT_MS ? this.pending : null;
    this.pending = null;

    // Newest first: a screen's shortcut beats an app-wide one.
    const candidates = [...this.entries].sort((a, b) => b.order - a.order);
    const usable = (entry: Registered) =>
      (!typing || entry.binding.allowInInputs) && !this.env.blocked(entry.binding) && (entry.binding.when?.(e) ?? true);

    if (pending) {
      for (const entry of candidates) {
        if (entry.steps.length !== 2) continue;
        if (!matchesCombo(pending.combo, entry.steps[0]) || !matchesCombo(e, entry.steps[1])) continue;
        if (!usable(entry)) continue;
        return this.fire(entry, e);
      }
      // Not a continuation: the key counts on its own below.
    }

    for (const entry of candidates) {
      if (entry.steps.length !== 1 || !matchesCombo(e, entry.steps[0])) continue;
      if (e.repeat && entry.steps[0].key !== 'arrowup' && entry.steps[0].key !== 'arrowdown') continue;
      if (!usable(entry)) continue;
      return this.fire(entry, e);
    }

    // The start of a sequence: wait for the next key.
    if (!typing && !e.repeat) {
      const starts = candidates.some(
        (entry) => entry.steps.length === 2 && matchesCombo(e, entry.steps[0]) && !this.env.blocked(entry.binding),
      );
      // A copy: a KeyboardEvent's fields are getters on its prototype, which a spread would not copy.
      const graph = altGraph(e);
      if (starts) {
        this.pending = {
          combo: { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, getModifierState: (k) => k === 'AltGraph' && graph },
          at: now,
        };
      }
    }
    return false;
  }

  private fire(entry: Registered, e: KeyEventLike): boolean {
    if (entry.binding.preventDefault !== false) e.preventDefault?.();
    entry.binding.handler(e);
    return true;
  }
}

// ------------------------------------------------------------------------------------------- Display

/** Whether the platform shows ⌘ (Mac, iPad, iPhone). */
export function isApplePlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const KEY_LABEL: Record<string, string> = {
  escape: 'Esc',
  enter: 'Enter',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  tab: 'Tab',
  ' ': 'Space',
};

/**
 * The keys of [spec] as the user presses them, one array per step: "mod+k" → [["Ctrl", "K"]] (["⌘", "K"] on a Mac),
 * "g t" → [["G"], ["T"]].
 */
export function hotkeyLabel(spec: string, apple: boolean): string[][] {
  return parseHotkey(spec).map((combo) => {
    const keys: string[] = [];
    if (combo.mod) keys.push(apple ? '⌘' : 'Ctrl');
    if (combo.alt) keys.push(apple ? '⌥' : 'Alt');
    if (combo.shift) keys.push(apple ? '⇧' : 'Shift');
    keys.push(KEY_LABEL[combo.key] ?? combo.key.toUpperCase());
    return keys;
  });
}

/** The keys as one text for screen readers and titles: "Ctrl+K", "G T". */
export function hotkeyText(spec: string, apple: boolean): string {
  return hotkeyLabel(spec, apple)
    .map((step) => step.join(apple ? '' : '+'))
    .join(' ');
}

// ------------------------------------------------------------------------------------------- Lists

/** The index ↑/↓ moves to in a list of [length] items (stays at the ends; from nothing to the first or last). */
export function moveIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, current + delta));
}
