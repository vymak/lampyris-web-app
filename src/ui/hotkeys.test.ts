import { describe, expect, it, vi } from 'vitest';
import {
  HotkeyDispatcher, SEQUENCE_TIMEOUT_MS, hotkeyLabel, hotkeyText, isApplePlatform, isTypingTarget, matchesCombo, moveIndex, parseCombo,
  parseHotkey, type HotkeyBinding, type KeyEventLike,
} from './hotkeys';

function key(k: string, o: Partial<KeyEventLike> = {}): KeyEventLike & { prevented: boolean } {
  const e = {
    key: k,
    code: o.code ?? (k.length === 1 && /[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : k),
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    prevented: false,
    ...o,
    preventDefault() {
      e.prevented = true;
    },
  };
  return e;
}

const input = { tagName: 'INPUT', type: 'text' };
const textarea = { tagName: 'TEXTAREA' };
const checkbox = { tagName: 'INPUT', type: 'checkbox' };

function setup(blocked: (b: HotkeyBinding) => boolean = () => false) {
  let now = 1000;
  const d = new HotkeyDispatcher({ now: () => now, blocked });
  return { d, advance: (ms: number) => (now += ms) };
}

describe('parse', () => {
  it('parses combinations and sequences', () => {
    expect(parseCombo('mod+k')).toEqual({ key: 'k', mod: true, alt: false, shift: false });
    expect(parseCombo('Ctrl+Enter')).toEqual({ key: 'enter', mod: true, alt: false, shift: false });
    expect(parseCombo('esc').key).toBe('escape');
    expect(parseCombo('mod++').key).toBe('+');
    expect(parseHotkey('g t').map((c) => c.key)).toEqual(['g', 't']);
    expect(() => parseCombo('ctrl')).toThrow();
  });
});

describe('matchesCombo', () => {
  it('accepts Ctrl or ⌘ for mod, and the physical key on other layouts', () => {
    expect(matchesCombo(key('k', { ctrlKey: true }), parseCombo('mod+k'))).toBe(true);
    expect(matchesCombo(key('k', { metaKey: true }), parseCombo('mod+k'))).toBe(true);
    expect(matchesCombo(key('л', { ctrlKey: true, code: 'KeyK' }), parseCombo('mod+k'))).toBe(true);
    expect(matchesCombo(key('k'), parseCombo('mod+k'))).toBe(false);
    expect(matchesCombo(key('k', { ctrlKey: true, altKey: true }), parseCombo('mod+k'))).toBe(false);
  });

  it('matches typed characters whatever Shift or AltGr it took', () => {
    expect(matchesCombo(key('?', { shiftKey: true, code: 'Comma' }), parseCombo('?'))).toBe(true);
    expect(matchesCombo(key('/', { shiftKey: true }), parseCombo('/'))).toBe(true);
    expect(matchesCombo(key('N', { shiftKey: true }), parseCombo('n'))).toBe(true);
    expect(matchesCombo(key('/', { ctrlKey: true, altKey: true, getModifierState: (m) => m === 'AltGraph' }), parseCombo('/'))).toBe(true);
    expect(matchesCombo(key('n', { ctrlKey: true }), parseCombo('n'))).toBe(false);
  });

  it('treats Shift as part of a named key', () => {
    expect(matchesCombo(key('Enter', { ctrlKey: true }), parseCombo('mod+enter'))).toBe(true);
    expect(matchesCombo(key('Enter', { ctrlKey: true, shiftKey: true }), parseCombo('mod+enter'))).toBe(false);
    expect(matchesCombo(key('Escape'), parseCombo('escape'))).toBe(true);
  });
});

describe('isTypingTarget', () => {
  it('knows text fields from other controls', () => {
    expect(isTypingTarget(input)).toBe(true);
    expect(isTypingTarget({ tagName: 'INPUT', type: 'search' })).toBe(true);
    expect(isTypingTarget(textarea)).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTypingTarget(checkbox)).toBe(false);
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('HotkeyDispatcher', () => {
  it('fires a shortcut and prevents the browser default', () => {
    const { d } = setup();
    const handler = vi.fn();
    d.add({ keys: 'mod+k', handler });
    const e = key('k', { ctrlKey: true });
    expect(d.handle(e)).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(e.prevented).toBe(true);
    expect(d.handle(key('k'))).toBe(false);
  });

  it('ignores shortcuts while typing unless meant for forms', () => {
    const { d } = setup();
    const n = vi.fn();
    const save = vi.fn();
    d.add({ keys: 'n', handler: n });
    d.add({ keys: 'mod+enter', handler: save, allowInInputs: true });
    d.handle(key('n', { target: input }));
    d.handle(key('n', { target: checkbox }));
    d.handle(key('Enter', { ctrlKey: true, target: textarea }));
    expect(n).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs vim-style sequences within the timeout', () => {
    const { d, advance } = setup();
    const goTransactions = vi.fn();
    const goBudgets = vi.fn();
    d.add({ keys: 'g t', handler: goTransactions });
    d.add({ keys: 'g r', handler: goBudgets });
    expect(d.handle(key('g'))).toBe(false);
    expect(d.waiting).toBe(true);
    expect(d.handle(key('t'))).toBe(true);
    expect(goTransactions).toHaveBeenCalledTimes(1);
    expect(d.waiting).toBe(false);

    // Too slow: the second key is on its own.
    d.handle(key('g'));
    advance(SEQUENCE_TIMEOUT_MS + 1);
    expect(d.handle(key('r'))).toBe(false);
    expect(goBudgets).not.toHaveBeenCalled();

    // Another key in between breaks the sequence; Shift alone does not.
    d.handle(key('g'));
    d.handle(key('x'));
    expect(d.handle(key('r'))).toBe(false);
    d.handle(key('g'));
    d.handle(key('Shift', { shiftKey: true }));
    expect(d.handle(key('r'))).toBe(true);
    expect(goBudgets).toHaveBeenCalledTimes(1);

    // Not started while typing.
    d.handle(key('g', { target: input }));
    expect(d.handle(key('t'))).toBe(false);
  });

  it('lets a single key win over a sequence continuation that does not exist', () => {
    const { d } = setup();
    const n = vi.fn();
    d.add({ keys: 'g t', handler: vi.fn() });
    d.add({ keys: 'n', handler: n });
    d.handle(key('g'));
    expect(d.handle(key('n'))).toBe(true);
    expect(n).toHaveBeenCalledTimes(1);
  });

  it('prefers the newest registration and skips blocked or unwanted ones', () => {
    const blockedSet = new Set<string>();
    const { d } = setup((b) => blockedSet.has(b.keys + (b.allowInInputs ? '*' : '')));
    const app = vi.fn();
    const screen = vi.fn();
    d.add({ keys: 'escape', handler: app });
    const remove = d.add({ keys: 'escape', handler: screen, allowInInputs: true });
    d.handle(key('Escape'));
    expect(screen).toHaveBeenCalledTimes(1);
    expect(app).not.toHaveBeenCalled();

    blockedSet.add('escape*');
    d.handle(key('Escape'));
    expect(app).toHaveBeenCalledTimes(1);

    blockedSet.clear();
    remove();
    d.handle(key('Escape'));
    expect(app).toHaveBeenCalledTimes(2);

    const when = vi.fn(() => false);
    d.add({ keys: 'escape', handler: screen, when });
    d.handle(key('Escape'));
    expect(when).toHaveBeenCalled();
    expect(app).toHaveBeenCalledTimes(3);
  });

  it('ignores composition and key repeat (except arrows)', () => {
    const { d } = setup();
    const n = vi.fn();
    const down = vi.fn();
    d.add({ keys: 'n', handler: n });
    d.add({ keys: 'down', handler: down });
    d.handle(key('n', { isComposing: true }));
    d.handle(key('n', { repeat: true }));
    d.handle(key('ArrowDown', { repeat: true }));
    expect(n).not.toHaveBeenCalled();
    expect(down).toHaveBeenCalledTimes(1);
  });

  it('can leave the browser default alone', () => {
    const { d } = setup();
    d.add({ keys: '/', handler: vi.fn(), preventDefault: false });
    const e = key('/');
    d.handle(e);
    expect(e.prevented).toBe(false);
  });
});

describe('labels', () => {
  it('shows Ctrl or ⌘', () => {
    expect(hotkeyLabel('mod+k', false)).toEqual([['Ctrl', 'K']]);
    expect(hotkeyLabel('mod+k', true)).toEqual([['⌘', 'K']]);
    expect(hotkeyLabel('g t', false)).toEqual([['G'], ['T']]);
    expect(hotkeyLabel('escape', false)).toEqual([['Esc']]);
    expect(hotkeyText('mod+enter', false)).toBe('Ctrl+Enter');
    expect(hotkeyText('mod+enter', true)).toBe('⌘Enter');
    expect(hotkeyText('g p', false)).toBe('G P');
    expect(isApplePlatform('MacIntel')).toBe(true);
    expect(isApplePlatform('Win32')).toBe(false);
  });
});

describe('moveIndex', () => {
  it('moves within the list and stops at the ends', () => {
    expect(moveIndex(-1, 1, 3)).toBe(0);
    expect(moveIndex(-1, -1, 3)).toBe(2);
    expect(moveIndex(0, -1, 3)).toBe(0);
    expect(moveIndex(1, 1, 3)).toBe(2);
    expect(moveIndex(2, 1, 3)).toBe(2);
    expect(moveIndex(0, 1, 0)).toBe(-1);
  });
});
