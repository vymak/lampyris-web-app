/*
 * Transaction templates ("Šablony"), kept in the browser only (Android: domain/model/TransactionTemplate.kt,
 * domain/TemplateRepository.kt and data/templates/*). Ids of accounts and budgets are valid only within the data
 * source a template was saved for, so every source (the server URL, or "demo") has its own list; nothing is listed
 * while not connected. The whole store is one JSON document in localStorage; a damaged document or entry is dropped
 * instead of failing, so it never breaks the editor.
 */
import { useSyncExternalStore } from 'react';
import { Big, scaleOf } from '@/lib/decimal';
import { transactionTypeFromApi, TRANSACTION_TYPE_API, type TransactionGroup, type TransactionType } from '@/domain/models';
import { getSettings, type AppSettings } from '@/data/settings';

/**
 * A saved transaction to enter again with one tap. It is made from an existing transaction with one split; it can be
 * renamed or deleted, not edited. [assetAccountId] is the own account: the source of a withdrawal or transfer, the
 * destination of a deposit. [otherAccountId] is the counterparty of a withdrawal or deposit and the destination of a
 * transfer. [amount] is in [currencyCode], the own account's currency; null = no amount.
 */
export interface TransactionTemplate {
  id: string;
  name: string;
  type: TransactionType;
  amount: Big | null;
  /** Decimals the amount was saved with (the currency's; Android keeps them as the BigDecimal's scale). */
  amountDecimals: number;
  currencyCode: string | null;
  /** The currency's symbol ("Kč", "€") for showing the amount; null in templates saved without it. */
  currencySymbol: string | null;
  description: string;
  assetAccountId: string | null;
  assetAccountName: string | null;
  otherAccountId: string | null;
  otherAccountName: string | null;
  categoryName: string | null;
  budgetId: string | null;
  budgetName: string | null;
  tags: string[];
  notes: string | null;
}

/** At most this many templates per data source. */
export const MAX_TEMPLATES_PER_SOURCE = 30;
/** Longest template name. */
export const MAX_TEMPLATE_NAME_LENGTH = 60;
/** Types a template can have. */
export const TEMPLATE_TYPES: TransactionType[] = ['WITHDRAWAL', 'DEPOSIT', 'TRANSFER'];

/** The key of the demo data source. */
export const DEMO_SOURCE_KEY = 'demo';

/** The data source templates belong to: the server URL, "demo", or null while not connected. */
export function dataSourceKey(settings: AppSettings = getSettings()): string | null {
  switch (settings.connectionMode) {
    case 'server':
      return settings.serverUrl;
    case 'demo':
      return DEMO_SOURCE_KEY;
    default:
      return null;
  }
}

/** A new template id. */
export function newTemplateId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * A template of [group] named [name], or null when it cannot be one: a split transaction, or a type other than
 * withdrawal, deposit and transfer. (Saved from the transaction detail's "Uložit jako šablonu".)
 */
export function templateOf(group: TransactionGroup, name: string, id: string = newTemplateId()): TransactionTemplate | null {
  if (group.splits.length !== 1) return null;
  const split = group.splits[0];
  if (!TEMPLATE_TYPES.includes(split.type)) return null;
  const deposit = split.type === 'DEPOSIT';
  const decimals = Math.min(8, Math.max(0, split.currency.decimals));
  return {
    id,
    name: name.trim().slice(0, MAX_TEMPLATE_NAME_LENGTH) || split.description.slice(0, MAX_TEMPLATE_NAME_LENGTH),
    type: split.type,
    // The API sends 12 decimals; keep the currency's, so the amount shows as "851,00 Kč".
    amount: split.amount.gt(0) ? split.amount.round(decimals, Big.roundHalfUp) : null,
    amountDecimals: decimals,
    currencyCode: split.currency.code,
    currencySymbol: split.currency.symbol.trim() ? split.currency.symbol : null,
    description: split.description,
    assetAccountId: deposit ? split.destinationId : split.sourceId,
    assetAccountName: deposit ? split.destinationName : split.sourceName,
    otherAccountId: deposit ? split.sourceId : split.destinationId,
    otherAccountName: deposit ? split.sourceName : split.destinationName,
    categoryName: split.categoryName?.trim() ? split.categoryName : null,
    budgetId: split.type === 'WITHDRAWAL' && split.budgetId?.trim() ? split.budgetId : null,
    budgetName: split.type === 'WITHDRAWAL' ? split.budgetName : null,
    tags: [...split.tags],
    notes: split.notes?.trim() ? split.notes : null,
  };
}

// ---- Codec ----

interface StoredTemplate {
  id: string;
  name: string;
  type: string;
  amount?: string | null;
  currencyCode?: string | null;
  currencySymbol?: string | null;
  description?: string;
  assetAccountId?: string | null;
  assetAccountName?: string | null;
  otherAccountId?: string | null;
  otherAccountName?: string | null;
  categoryName?: string | null;
  budgetId?: string | null;
  budgetName?: string | null;
  tags?: string[];
  notes?: string | null;
}

export type TemplateSources = Record<string, TransactionTemplate[]>;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function fromStored(raw: unknown): TransactionTemplate | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const id = str(s.id);
  const name = str(s.name);
  if (!id?.trim() || !name?.trim()) return null;
  const type = transactionTypeFromApi(str(s.type));
  if (!TEMPLATE_TYPES.includes(type)) return null;
  let amount: Big | null = null;
  const amountText = str(s.amount)?.trim() ?? '';
  try {
    amount = amountText ? new Big(amountText) : null;
  } catch {
    amount = null;
  }
  const dot = amountText.indexOf('.');
  return {
    id,
    name,
    type,
    amount: amount && amount.gt(0) ? amount : null,
    amountDecimals: dot >= 0 ? Math.min(8, amountText.length - dot - 1) : 0,
    currencyCode: str(s.currencyCode),
    currencySymbol: str(s.currencySymbol),
    description: str(s.description) ?? '',
    assetAccountId: str(s.assetAccountId),
    assetAccountName: str(s.assetAccountName),
    otherAccountId: str(s.otherAccountId),
    otherAccountName: str(s.otherAccountName),
    categoryName: str(s.categoryName),
    budgetId: str(s.budgetId),
    budgetName: str(s.budgetName),
    tags: Array.isArray(s.tags) ? s.tags.filter((t): t is string => typeof t === 'string') : [],
    notes: str(s.notes),
  };
}

function toStored(t: TransactionTemplate): StoredTemplate {
  const stored: StoredTemplate = { id: t.id, name: t.name, type: TRANSACTION_TYPE_API[t.type] };
  // Like the Android codec: defaults and nulls are left out.
  if (t.amount) stored.amount = t.amount.toFixed(Math.max(t.amountDecimals, scaleOf(t.amount)));
  if (t.currencyCode) stored.currencyCode = t.currencyCode;
  if (t.currencySymbol) stored.currencySymbol = t.currencySymbol;
  if (t.description) stored.description = t.description;
  if (t.assetAccountId) stored.assetAccountId = t.assetAccountId;
  if (t.assetAccountName) stored.assetAccountName = t.assetAccountName;
  if (t.otherAccountId) stored.otherAccountId = t.otherAccountId;
  if (t.otherAccountName) stored.otherAccountName = t.otherAccountName;
  if (t.categoryName) stored.categoryName = t.categoryName;
  if (t.budgetId) stored.budgetId = t.budgetId;
  if (t.budgetName) stored.budgetName = t.budgetName;
  if (t.tags.length) stored.tags = t.tags;
  if (t.notes) stored.notes = t.notes;
  return stored;
}

/** The templates of every data source from the stored JSON document; anything unreadable is dropped. */
export function decodeTemplates(text: string | null | undefined): TemplateSources {
  if (!text?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  const sources = (parsed as { sources?: unknown } | null)?.sources;
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return {};
  const result: TemplateSources = {};
  for (const [key, list] of Object.entries(sources as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    result[key] = list.map(fromStored).filter((t): t is TransactionTemplate => t !== null);
  }
  return result;
}

export function encodeTemplates(sources: TemplateSources): string {
  const out: Record<string, StoredTemplate[]> = {};
  for (const [key, list] of Object.entries(sources)) if (list.length) out[key] = list.map(toStored);
  return JSON.stringify({ sources: out });
}

// ---- Store ----

const STORAGE_KEY = 'lampyris.templates';

/** Where the document lives; tests replace it. */
export interface TemplateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function memoryStorage(): TemplateStorage {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

let storage: TemplateStorage = typeof localStorage !== 'undefined' ? localStorage : memoryStorage();
let cachedText: string | null | undefined;
let cachedSources: TemplateSources = {};
const listeners = new Set<() => void>();

/** For tests: use [s] (a fresh in-memory store when omitted). */
export function setTemplateStorageForTests(s?: TemplateStorage): void {
  storage = s ?? memoryStorage();
  cachedText = undefined;
}

function readAll(): TemplateSources {
  let text: string | null = null;
  try {
    text = storage.getItem(STORAGE_KEY);
  } catch {
    text = null;
  }
  if (text !== cachedText) {
    cachedText = text;
    cachedSources = decodeTemplates(text);
  }
  return cachedSources;
}

function writeAll(sources: TemplateSources): void {
  const text = encodeTemplates(sources);
  storage.setItem(STORAGE_KEY, text);
  cachedText = undefined;
  for (const l of [...listeners]) l();
}

const EMPTY: TransactionTemplate[] = [];

/** The templates of [sourceKey] (the current data source by default), in the order they were saved. */
export function listTemplates(sourceKey: string | null = dataSourceKey()): TransactionTemplate[] {
  if (sourceKey === null) return EMPTY;
  return readAll()[sourceKey] ?? EMPTY;
}

/** The template [id] of the current data source, or null. */
export function getTemplate(id: string, sourceKey: string | null = dataSourceKey()): TransactionTemplate | null {
  return listTemplates(sourceKey).find((t) => t.id === id) ?? null;
}

export type AddTemplateResult = 'ADDED' | 'FULL' | 'NOT_CONNECTED';

/** Adds [template] to the current data source (at most MAX_TEMPLATES_PER_SOURCE). Throws when storage is blocked. */
export function addTemplate(template: TransactionTemplate, sourceKey: string | null = dataSourceKey()): AddTemplateResult {
  if (sourceKey === null) return 'NOT_CONNECTED';
  const all = readAll();
  const list = all[sourceKey] ?? [];
  if (list.length >= MAX_TEMPLATES_PER_SOURCE) return 'FULL';
  writeAll({ ...all, [sourceKey]: [...list.filter((t) => t.id !== template.id), template] });
  return 'ADDED';
}

export function renameTemplate(id: string, name: string, sourceKey: string | null = dataSourceKey()): void {
  const clean = name.trim().slice(0, MAX_TEMPLATE_NAME_LENGTH);
  if (!clean || sourceKey === null) return;
  const all = readAll();
  const list = all[sourceKey];
  if (!list) return;
  writeAll({ ...all, [sourceKey]: list.map((t) => (t.id === id ? { ...t, name: clean } : t)) });
}

export function deleteTemplate(id: string, sourceKey: string | null = dataSourceKey()): void {
  if (sourceKey === null) return;
  const all = readAll();
  const list = all[sourceKey];
  if (!list) return;
  writeAll({ ...all, [sourceKey]: list.filter((t) => t.id !== id) });
}

/** Removes every template of [sourceKey] (signing out); returns the ids that were removed. */
export function removeTemplateSource(sourceKey: string): string[] {
  const all = readAll();
  const removed = (all[sourceKey] ?? []).map((t) => t.id);
  if (removed.length === 0) return removed;
  const rest = { ...all };
  delete rest[sourceKey];
  writeAll(rest);
  return removed;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab changed the templates.
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** The templates of the current data source as React state. */
export function useTemplates(sourceKey: string | null): TransactionTemplate[] {
  return useSyncExternalStore(subscribe, () => listTemplates(sourceKey), () => listTemplates(sourceKey));
}
