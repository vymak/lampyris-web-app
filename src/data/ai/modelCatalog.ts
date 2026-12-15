/*
 * Which models of models.list the picker offers, and in which order (Android: GeminiModelCatalog.kt;
 * docs/AI_ATTACHMENTS_NOTES.md, Gemini §3). The API has no modality flags, so the filter is name-based: general Gemini
 * models with generateContent, without embedding, speech, image/video generation, live, robotics, agent and other
 * special-purpose variants.
 */
import type { AiModel } from '@/domain/ai';

/** One entry of GET /v1beta/models (only the fields the app reads). */
export interface GeminiModelDto {
  /** "models/{id}". */
  name: string;
  displayName?: string | null;
  description?: string | null;
  outputTokenLimit?: number | null;
  supportedGenerationMethods?: string[];
  thinking?: boolean | null;
}

/** The id used in URLs (without "models/"). */
export const modelIdOf = (model: GeminiModelDto) => (model.name.startsWith('models/') ? model.name.slice('models/'.length) : model.name);

/** Fastest and cheapest general model, on the free tier, recommended by Google for structured JSON extraction. */
export const RECOMMENDED_MODEL_ID = 'gemini-3.5-flash-lite';

/** Offered when models.list succeeds but nothing passes the filter (the smoke test still checks the choice). */
export const FALLBACK_MODELS: readonly AiModel[] = [
  { id: RECOMMENDED_MODEL_ID, displayName: 'Gemini 3.5 Flash-Lite', description: null, supportsThinking: true, recommended: true, paidTierOnly: false, preview: false },
  { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', description: null, supportsThinking: true, recommended: false, paidTierOnly: false, preview: false },
];

/** Ids usable in a URL path segment (no "/", ":" or anything that would need escaping). */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const EXCLUDED =
  /embed|tts|image|imagen|nano-banana|veo|lyria|live|native-audio|audio|transcribe|translate|robotics|computer-use|omni|genie|decision|deep-research|antigravity|aqa|learnlm/i;
const PREVIEW = /(^|-)(preview|exp|experimental)(-|$)/i;
/** Models without a free tier (Gemini §3 table): a free key fails on them with 429/403. */
const PAID_TIER_ONLY = /^gemini-4-(neon|carbon)(-|$)/i;
const VERSION = /^gemini-(\d+)(?:\.(\d+))?/;

export function isReceiptCapable(model: GeminiModelDto): boolean {
  const id = modelIdOf(model);
  return (
    (model.supportedGenerationMethods ?? []).some((m) => m.toLowerCase() === 'generatecontent') &&
    id.startsWith('gemini-') &&
    MODEL_ID.test(id) &&
    !EXCLUDED.test(id) &&
    (model.outputTokenLimit ?? 1) > 0
  );
}

function tier(id: string): number {
  const lower = id.toLowerCase();
  if (lower.includes('flash-lite')) return 0;
  if (lower.includes('flash')) return 1;
  return 2;
}

function version(id: string): number | null {
  const match = VERSION.exec(id);
  if (!match) return null;
  return Number(match[1]) * 1000 + (match[2] !== undefined ? Number(match[2]) : 0);
}

/** RECOMMENDED first, stable before previews, Flash-Lite, Flash, the rest, newest version first (aliases last), id. */
function compare(a: string, b: string): number {
  const keys = (id: string): (number | string)[] => [
    id === RECOMMENDED_MODEL_ID ? 0 : 1,
    PREVIEW.test(id) ? 1 : 0,
    tier(id),
    -(version(id) ?? -1),
  ];
  const ka = keys(a);
  const kb = keys(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return (ka[i] as number) - (kb[i] as number);
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function toAiModel(model: GeminiModelDto): AiModel {
  const id = modelIdOf(model);
  return {
    id,
    displayName: model.displayName?.trim() || id,
    description: model.description?.trim() || null,
    supportsThinking: model.thinking === true,
    recommended: id === RECOMMENDED_MODEL_ID,
    paidTierOnly: PAID_TIER_ONLY.test(id),
    preview: PREVIEW.test(id),
  };
}

/** Usable models in the picker's order. Never empty (FALLBACK_MODELS). */
export function receiptModels(models: GeminiModelDto[]): AiModel[] {
  const seen = new Set<string>();
  const usable = models.filter(isReceiptCapable).filter((m) => {
    const id = modelIdOf(m);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  usable.sort((a, b) => compare(modelIdOf(a), modelIdOf(b)));
  const result = usable.map(toAiModel);
  return result.length ? result : FALLBACK_MODELS.map((m) => ({ ...m }));
}
