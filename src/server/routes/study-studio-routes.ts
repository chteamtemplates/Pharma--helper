import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer, { MulterError } from 'multer';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware';
import { withDbRetry, type DatabaseConnection } from '../db/client';
import { modules, revisionResources, studyArtifacts, studySources, users } from '../db/schema';
import {
  FREE_DAILY_AI_LIMIT,
  FREE_MAX_ITEMS,
  FREE_MAX_SOURCES,
  computeUserQuota,
  getAlgiersDateString,
} from '../services/auth-service';
import {
  DrivePdfImportError,
  ensureRevisionPdfCacheTable,
  loadOrExtractRevisionPdf,
  type PdfExtractionResult,
} from '../services/drive-pdf-import';
import { SlidingWindowRateLimiter } from '../services/rate-limit';
import {
  MIN_MIX_RETRY_BUDGET_MS,
  buildLanguageInstruction,
  buildMixComplianceRetryPrompt,
  buildQuizQualityRules,
  checkMixCompliance,
  resolveGenerationLanguage,
} from '../services/study-studio-mix-quality';
import {
  SDK_TIMEOUT_GRACE_MS,
  buildStudioAiFailureLog,
  computeAttemptTimeoutMs,
  resolveStudyStudioTimeouts,
} from '../services/study-studio-timeouts';
import { ensureSubscriptionSchema } from '../services/subscription-service';

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TEXT_CHARS = 60_000;
const MAX_TITLE_CHARS = 200;
const MAX_MODULE_NAME_CHARS = 120;
const PDF_MAGIC_BYTES = Buffer.from('%PDF-');
const DEFAULT_PRIMARY_GEMINI_MODEL = 'gemini-helium';
const DEFAULT_FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-pro',
  'gemini-1.0-pro',
  'gemini-1.5-flash',
  'gemini-1.5-flash-latest',
  'gemini-1.5-pro',
  'gemini-1.5-pro-latest',
  'gemini-2.0-flash',
  'gemini-2.0-flash-exp',
  'gemini-2.0-flash-thinking',
  'gemini-2.0-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-preview',
  'gemini-2.5-pro-preview',
]);

function getDefaultGeminiModel(): string {
  const configuredGeminiModel = process.env.GEMINI_MODEL?.trim();
  if (configuredGeminiModel && !DEPRECATED_GEMINI_MODELS.has(configuredGeminiModel.toLowerCase())) {
    return configuredGeminiModel;
  }
  if (configuredGeminiModel) {
    console.warn(
      `[study-studio] Ignoring deprecated GEMINI_MODEL="${configuredGeminiModel}"; using "${DEFAULT_PRIMARY_GEMINI_MODEL}".`
    );
  }
  return DEFAULT_PRIMARY_GEMINI_MODEL;
}

function getGeminiFallbackModels(defaultModel: string = getDefaultGeminiModel()): string[] {
  const configured = (process.env.GEMINI_FALLBACK_MODEL ?? '')
    .split(',')
    .map((model) => model.trim())
    .filter(
      (model) =>
        model.length > 0 &&
        !DEPRECATED_GEMINI_MODELS.has(model.toLowerCase()) &&
        model !== defaultModel
    );
  if (configured.length > 0) {
    return Array.from(new Set(configured));
  }
  return defaultModel === DEFAULT_FALLBACK_GEMINI_MODEL
    ? [DEFAULT_PRIMARY_GEMINI_MODEL]
    : [DEFAULT_FALLBACK_GEMINI_MODEL];
}

function getGeminiModels(): string[] {
  const defaultModel = getDefaultGeminiModel();
  const fallbackModels = getGeminiFallbackModels(defaultModel);
  return Array.from(new Set([defaultModel, ...fallbackModels]));
}

function supportsThinkingLevel(model: string): boolean {
  const lower = model.toLowerCase();
  return (
    lower === 'gemini-helium' ||
    lower.includes('gemini-4-neon') ||
    lower.includes('gemini-4-hydrogen') ||
    lower.includes('gemini-4-argon') ||
    lower.includes('gemini-4-carbon')
  );
}

function getThinkingLevelForRequest(
  model: string,
  difficulty: DifficultyLevel
): 'low' | 'medium' | undefined {
  if (!supportsThinkingLevel(model)) {
    return undefined;
  }
  return difficulty === 'hard' ? 'medium' : 'low';
}

const ARTIFACT_GENERATION_CONFIG: Record<
  ArtifactType,
  { temperature: number; maxOutputTokens: number }
> = {
  mindmap: {
    temperature: 0.3,
    maxOutputTokens: 8192,
  },
  flashcards: {
    temperature: 0.4,
    maxOutputTokens: 16384,
  },
  quiz: {
    temperature: 0.25,
    maxOutputTokens: 16384,
  },
  summary: {
    temperature: 0.55,
    maxOutputTokens: 8192,
  },
};

// Keep total generation safely under Vercel's 60s serverless maxDuration so we always return JSON.
// Primary gemini-helium gets a realistic 32s budget by default while preserving fallback + DB headroom.
// See `src/server/services/study-studio-timeouts.ts` for env overrides and clamping.

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';
const NVIDIA_API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_NVIDIA_MODEL = 'moonshotai/kimi-k3.1-pro';
const DEFAULT_AI_PROVIDER_ORDER = 'gemini-primary,gemini-fallback,groq,openrouter';

type AiProviderName =
  | 'gemini-primary'
  | 'groq'
  | 'openrouter'
  | 'nvidia'
  | 'gemini-fallback';

const SUPPORTED_AI_PROVIDERS = new Set<AiProviderName>([
  'gemini-primary',
  'groq',
  'openrouter',
  'nvidia',
  'gemini-fallback',
]);

function getProviderOrder(): AiProviderName[] {
  const raw = process.env.AI_PROVIDER_ORDER?.trim() || DEFAULT_AI_PROVIDER_ORDER;
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry): entry is AiProviderName =>
      SUPPORTED_AI_PROVIDERS.has(entry as AiProviderName)
    );
  return parsed.length > 0
    ? Array.from(new Set(parsed))
    : ['gemini-primary', 'gemini-fallback', 'groq', 'openrouter'];
}

type ArtifactType = 'mindmap' | 'flashcards' | 'quiz' | 'summary';
type ArtifactLanguage = 'mix' | 'fr' | 'ar' | 'en';
type DifficultyLevel = 'easy' | 'medium' | 'hard';

const DEFAULT_ITEM_COUNT = 10;
const MAX_FOCUS_TOPIC_CHARS = 200;
const MAX_RESOURCE_SUMMARY_CHARS = 12_000;

interface LinkedResourcePromptContext {
  id: string;
  title: string;
  moduleName?: string | null;
  type?: string | null;
  fileFormat?: string | null;
  summaryMd?: string | null;
  isScanned?: boolean;
}

interface GenerationOptions {
  count?: number;
  difficulty: DifficultyLevel;
  focusTopic?: string;
  resourceContext?: LinkedResourcePromptContext;
}

const textSourceSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_CHARS),
  moduleName: z.string().trim().max(MAX_MODULE_NAME_CHARS).optional().nullable(),
  text: z.string().trim().min(1),
});

const fromRevisionResourceBodySchema = z.object({
  resourceId: z.string().trim().min(1).max(160),
});

const resourceContextSchema = z.object({
  id: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  moduleName: z.string().trim().max(160).optional().nullable(),
  type: z.string().trim().max(40).optional().nullable(),
  fileFormat: z.string().trim().max(20).optional().nullable(),
  summaryMd: z.string().max(MAX_RESOURCE_SUMMARY_CHARS).optional().nullable(),
  isScanned: z.boolean().optional(),
});

const generateBodySchema = z.object({
  type: z.enum(['mindmap', 'flashcards', 'quiz', 'summary']),
  language: z.enum(['mix', 'fr', 'ar', 'en']).optional(),
  explanationLang: z.enum(['mix', 'fr', 'ar', 'en']).optional(),
  count: z.number().int().min(3).max(20).optional(),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional().default('medium'),
  focusTopic: z.string().trim().max(MAX_FOCUS_TOPIC_CHARS).optional(),
  resourceContext: resourceContextSchema.optional(),
  regenerate: z.boolean().optional().default(false),
});

const mindmapPayloadSchema = z.object({
  title: z.string().trim().min(1),
  markdown: z.string().trim().min(1),
});

const summaryPayloadSchema = z.object({
  hookTitle: z.string().trim().min(1),
  storyIntro: z.string().trim().min(1),
  bigPicture: z.string().trim().min(1),
  keyTakeaways: z.array(z.string().trim().min(1)).min(3).max(6),
  whyItMatters: z.string().trim().min(1),
});

function createFlashcardsPayloadSchema(targetCount?: number) {
  const minCards = targetCount !== undefined ? Math.max(3, targetCount - 2) : 10;
  const maxCards = targetCount !== undefined ? Math.min(25, targetCount + 2) : 15;
  return z.object({
    cards: z
      .array(
        z.object({
          front: z.string().trim().min(1),
          back: z.string().trim().min(1),
          tag: z.string().trim().min(1),
        })
      )
      .min(minCards)
      .max(maxCards),
  });
}

function createQuizPayloadSchema(targetCount?: number) {
  const minQuestions = targetCount !== undefined ? Math.max(3, targetCount - 2) : 8;
  const maxQuestions = targetCount !== undefined ? Math.min(25, targetCount + 2) : 10;
  return z.object({
    questions: z
      .array(
        z.object({
          question: z.string().trim().min(1),
          options: z.array(z.string().trim().min(1)).length(4),
          correctIndex: z.number().int().min(0).max(3),
          explanation: z.string().trim().min(1),
          sourceQuote: z.string().trim().min(1),
        })
      )
      .min(minQuestions)
      .max(maxQuestions),
  });
}

function sanitizeTitle(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, '/'));
  const cleaned = base
    .replace(/\.pdf$/i, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Untitled document';
  return cleaned.slice(0, MAX_TITLE_CHARS);
}

function sanitizeModuleName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_MODULE_NAME_CHARS);
}

function computeSourceHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
  }
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fencedMatch?.[1]) {
    return fencedMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace > 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1).trim();
  }
  return trimmed;
}

function getErrorStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  if ('status' in err && typeof (err as { status: unknown }).status === 'number') {
    return (err as { status: number }).status;
  }
  if ('statusCode' in err && typeof (err as { statusCode: unknown }).statusCode === 'number') {
    return (err as { statusCode: number }).statusCode;
  }
  return undefined;
}

function isTransientGenerationError(err: unknown): boolean {
  if (err instanceof z.ZodError || err instanceof SyntaxError) {
    return false;
  }

  const status = getErrorStatus(err);
  if (status === 400 || status === 401 || status === 403 || status === 404) {
    return false;
  }
  if (status === 503 || status === 504 || status === 429) {
    return true;
  }

  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  return /\b(503|504|429)\b|unavailable|resource_exhausted|quota|rate[_ ]?limit|too many requests|timeout|timed out|etimedout|econnreset|econnrefused|enotfound|eai_again|fetch failed|network|abort/i.test(
    rawMessage
  );
}

function formatFallbackReason(err: unknown, timeoutMs?: number): string {
  const effectiveTimeoutMs = timeoutMs ?? resolveStudyStudioTimeouts().externalProviderTimeoutMs;
  if (err instanceof z.ZodError) {
    const summary = err.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    return `schema validation failed (${summary})`;
  }
  if (err instanceof SyntaxError) {
    return `invalid JSON (${err.message})`;
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return `timed out after ${effectiveTimeoutMs}ms`;
  }
  const status = getErrorStatus(err);
  const rawMessage = sanitizeErrorMessage(
    err instanceof Error ? err.message : String(err ?? 'unknown error')
  );
  if (status) {
    return `HTTP ${status}: ${rawMessage}`;
  }
  return rawMessage;
}

function parseAndValidateAiJson(
  type: ArtifactType,
  rawOutput: string,
  targetCount?: number
): unknown {
  const parsedJson: unknown = JSON.parse(stripJsonCodeFence(rawOutput));
  return validateArtifactPayload(type, parsedJson, targetCount);
}

function safeParseCachedPayload(rawJson: string): unknown | null {
  try {
    return JSON.parse(rawJson) as unknown;
  } catch (err) {
    console.error('[study-studio] Corrupted cached artifact JSON; regenerating:', err);
    return null;
  }
}

function extractInteractionOutputText(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    steps?: Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
    }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim().length > 0) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj.steps)) {
    const parts: string[] = [];
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
            parts.push(block.text);
          }
        }
      }
    }
    return parts.join('').trim();
  }
  return '';
}

async function tryGenerateWithOpenAICompatible(
  url: string,
  prompt: string,
  type: ArtifactType,
  apiKey: string,
  model: string,
  timeoutMs: number,
  maxTimeoutMs: number,
  minAttemptBudgetMs: number,
  targetCount?: number
): Promise<{ payload: unknown } | { error: unknown; reason: string; elapsedMs: number; timeoutMs: number }> {
  const genConfig = ARTIFACT_GENERATION_CONFIG[type];
  const controller = new AbortController();
  const effectiveTimeoutMs = Math.max(minAttemptBudgetMs, Math.min(timeoutMs, maxTimeoutMs));
  const startedAt = Date.now();
  const timeoutId = setTimeout(() => controller.abort(), effectiveTimeoutMs);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature: genConfig.temperature,
        max_tokens: genConfig.maxOutputTokens,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const rawBody = await res.text().catch(() => '');
      const detail = sanitizeErrorMessage(rawBody);
      const httpErr = Object.assign(
        new Error(detail ? `HTTP ${res.status}: ${detail}` : `Request failed with status ${res.status}`),
        { status: res.status }
      );
      return {
        error: httpErr,
        reason: formatFallbackReason(httpErr, effectiveTimeoutMs),
        elapsedMs: Date.now() - startedAt,
        timeoutMs: effectiveTimeoutMs,
      };
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
        };
      }>;
    };
    const rawOutput = data.choices?.[0]?.message?.content?.trim() ?? '';
    if (!rawOutput) {
      const emptyErr = new Error('AI provider returned an empty response.');
      return {
        error: emptyErr,
        reason: 'empty content',
        elapsedMs: Date.now() - startedAt,
        timeoutMs: effectiveTimeoutMs,
      };
    }

    const payload = parseAndValidateAiJson(type, rawOutput, targetCount);
    return { payload };
  } catch (err) {
    return {
      error: err,
      reason: formatFallbackReason(err, effectiveTimeoutMs),
      elapsedMs: Date.now() - startedAt,
      timeoutMs: effectiveTimeoutMs,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function generateWithGeminiModels(
  apiKey: string,
  prompt: string,
  type: ArtifactType,
  modelsToTry: string[],
  difficulty: DifficultyLevel,
  deadlineAt: number,
  perModelTimeoutCap: number,
  options: {
    provider: AiProviderName;
    sourceCharCount: number;
    dbReserveMs: number;
    minAttemptBudgetMs: number;
  }
): Promise<{ rawOutput: string; model: string; elapsedMs: number }> {
  let lastError: unknown;

  for (const model of modelsToTry) {
    const attemptTimeoutMs = computeAttemptTimeoutMs({
      deadlineAt,
      nowMs: Date.now(),
      dbReserveMs: options.dbReserveMs,
      perModelTimeoutCap,
      minAttemptBudgetMs: options.minAttemptBudgetMs,
    });
    if (attemptTimeoutMs === 0) {
      throw lastError ?? new Error('Generation request timed out before calling Gemini.');
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: attemptTimeoutMs,
        retryOptions: { attempts: 1 },
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const thinkingLevel = getThinkingLevelForRequest(model, difficulty);
    const attemptStartedAt = Date.now();
    try {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: prompt,
          store: false,
          response_format: { type: 'text', mime_type: 'application/json' },
          ...(thinkingLevel ? { generation_config: { thinking_level: thinkingLevel } } : {}),
        }),
        attemptTimeoutMs + SDK_TIMEOUT_GRACE_MS,
        `Gemini model "${model}"`
      );
      const rawOutput = extractInteractionOutputText(interaction);
      const elapsedMs = Date.now() - attemptStartedAt;
      if (!rawOutput) {
        const emptyErr = new Error(`AI model "${model}" returned an empty response.`);
        lastError = emptyErr;
        console.warn(
          '[study-studio] Gemini attempt returned empty output:',
          JSON.stringify(
            buildStudioAiFailureLog({
              provider: options.provider,
              model,
              elapsedMs,
              timeoutMs: attemptTimeoutMs,
              sourceCharCount: options.sourceCharCount,
              toolKind: type,
              httpStatus: null,
              errorReason: 'empty output',
            })
          )
        );
        continue;
      }
      return { rawOutput, model, elapsedMs };
    } catch (err) {
      lastError = err;
      const elapsedMs = Date.now() - attemptStartedAt;
      const reason = formatFallbackReason(err, attemptTimeoutMs);
      console.error(
        '[study-studio] Gemini attempt failed:',
        JSON.stringify(
          buildStudioAiFailureLog({
            provider: options.provider,
            model,
            elapsedMs,
            timeoutMs: attemptTimeoutMs,
            sourceCharCount: options.sourceCharCount,
            toolKind: type,
            httpStatus: getErrorStatus(err) ?? null,
            errorReason: reason,
          })
        )
      );
      if (!isTransientGenerationError(err) && modelsToTry.length === 1) {
        throw err;
      }
    }
  }

  throw lastError ?? new Error('All configured Gemini models failed.');
}

function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9\-_]{10,}/g, '[redacted]')
    .replace(/gsk_[A-Za-z0-9\-_]{10,}/g, '[redacted]')
    .replace(/nvapi-[A-Za-z0-9\-_]{10,}/g, '[redacted]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, '[redacted]')
    .replace(/libsql:\/\/[^\s"')]+/gi, 'libsql://[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function classifyGenerationError(
  err: unknown,
  context?: { provider?: string | null; model?: string | null }
): { status: number; message: string } {
  const status = getErrorStatus(err);
  const rawMessage = sanitizeErrorMessage(err instanceof Error ? err.message : String(err ?? ''));
  const targetLabel = context?.model
    ? `"${context.model}"`
    : context?.provider
      ? `(${context.provider})`
      : `"${getDefaultGeminiModel()}"`;

  if (status === 401 || status === 403 || /api[_ ]?key|unauthorized|permission|invalid.*key/i.test(rawMessage)) {
    return { status: 502, message: 'AI provider API key is invalid or lacks permission.' };
  }
  if (status === 429 || /quota|rate[_ ]?limit|resource_exhausted|too many requests/i.test(rawMessage)) {
    return { status: 429, message: 'AI provider quota or rate limit exceeded. Please try again later.' };
  }
  if (status === 404 || /model.*not found|not_found|unsupported model|no longer available|deprecated/i.test(rawMessage)) {
    return {
      status: 502,
      message: `Configured AI model ${targetLabel} was not found or is no longer available.`,
    };
  }
  if (/timeout|timed out|etimedout|econnreset|fetch failed|network|abort/i.test(rawMessage)) {
    return {
      status: 504,
      message: rawMessage
        ? `AI request timed out or failed due to a network error: ${rawMessage}`
        : 'AI request timed out. Please try again.',
    };
  }
  if (/sqlite|drizzle|database|libsql/i.test(rawMessage)) {
    return { status: 500, message: 'Database error while saving generated study artifact.' };
  }
  return {
    status: status && status >= 400 && status < 600 ? status : 500,
    message: rawMessage ? `Failed to generate study artifact: ${rawMessage}` : 'Failed to generate study artifact.',
  };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const mimeOk = file.mimetype === 'application/pdf';
    const extOk = file.originalname.toLowerCase().endsWith('.pdf');
    if (!mimeOk || !extOk) {
      cb(new Error('ONLY_PDF_ALLOWED'));
      return;
    }
    cb(null, true);
  },
});

function handleUploadMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }
  upload.single('file')(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'PDF file exceeds the 10 MB limit.' });
        return;
      }
      res.status(400).json({ error: 'Invalid file upload request.' });
      return;
    }
    if (err instanceof Error && err.message === 'ONLY_PDF_ALLOWED') {
      res.status(400).json({ error: 'Only PDF files are accepted.' });
      return;
    }
    res.status(400).json({ error: 'File upload failed.' });
  });
}

function ensurePdfCanvasPolyfills(): void {
  const g = globalThis as Record<string, unknown>;

  if (typeof g.DOMMatrix === 'undefined') {
    class DOMMatrixPolyfill {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      m11 = 1;
      m12 = 0;
      m21 = 0;
      m22 = 1;
      m41 = 0;
      m42 = 0;
      is2D = true;

      constructor(init?: number[] | string | Partial<DOMMatrixPolyfill>) {
        if (Array.isArray(init)) {
          if (init.length >= 6) {
            this.a = this.m11 = init[0] ?? 1;
            this.b = this.m12 = init[1] ?? 0;
            this.c = this.m21 = init[2] ?? 0;
            this.d = this.m22 = init[3] ?? 1;
            this.e = this.m41 = init[4] ?? 0;
            this.f = this.m42 = init[5] ?? 0;
          }
        } else if (init && typeof init === 'object') {
          this.a = this.m11 = init.a ?? init.m11 ?? 1;
          this.b = this.m12 = init.b ?? init.m12 ?? 0;
          this.c = this.m21 = init.c ?? init.m21 ?? 0;
          this.d = this.m22 = init.d ?? init.m22 ?? 1;
          this.e = this.m41 = init.e ?? init.m41 ?? 0;
          this.f = this.m42 = init.f ?? init.m42 ?? 0;
        }
      }

      get isIdentity(): boolean {
        return (
          this.a === 1 &&
          this.b === 0 &&
          this.c === 0 &&
          this.d === 1 &&
          this.e === 0 &&
          this.f === 0
        );
      }

      static fromMatrix(other?: Partial<DOMMatrixPolyfill>): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(other);
      }

      static fromFloat32Array(arr: Float32Array): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(Array.from(arr));
      }

      static fromFloat64Array(arr: Float64Array): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(Array.from(arr));
      }

      multiplySelf(other: Partial<DOMMatrixPolyfill>): this {
        const m = new DOMMatrixPolyfill(other);
        const a = this.a * m.a + this.c * m.b;
        const b = this.b * m.a + this.d * m.b;
        const c = this.a * m.c + this.c * m.d;
        const d = this.b * m.c + this.d * m.d;
        const e = this.a * m.e + this.c * m.f + this.e;
        const f = this.b * m.e + this.d * m.f + this.f;
        this.a = this.m11 = a;
        this.b = this.m12 = b;
        this.c = this.m21 = c;
        this.d = this.m22 = d;
        this.e = this.m41 = e;
        this.f = this.m42 = f;
        return this;
      }

      multiply(other: Partial<DOMMatrixPolyfill>): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(this).multiplySelf(other);
      }

      preMultiplySelf(other: Partial<DOMMatrixPolyfill>): this {
        const m = new DOMMatrixPolyfill(other);
        const r = m.multiply(this);
        this.a = this.m11 = r.a;
        this.b = this.m12 = r.b;
        this.c = this.m21 = r.c;
        this.d = this.m22 = r.d;
        this.e = this.m41 = r.e;
        this.f = this.m42 = r.f;
        return this;
      }

      translateSelf(tx = 0, ty = 0): this {
        return this.multiplySelf({ a: 1, b: 0, c: 0, d: 1, e: tx, f: ty });
      }

      translate(tx = 0, ty = 0): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(this).translateSelf(tx, ty);
      }

      scaleSelf(sx = 1, sy = sx): this {
        return this.multiplySelf({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });
      }

      scale(sx = 1, sy = sx): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(this).scaleSelf(sx, sy);
      }

      invertSelf(): this {
        const det = this.a * this.d - this.b * this.c;
        if (!det) return this;
        const a = this.d / det;
        const b = -this.b / det;
        const c = -this.c / det;
        const d = this.a / det;
        const e = (this.c * this.f - this.d * this.e) / det;
        const f = (this.b * this.e - this.a * this.f) / det;
        this.a = this.m11 = a;
        this.b = this.m12 = b;
        this.c = this.m21 = c;
        this.d = this.m22 = d;
        this.e = this.m41 = e;
        this.f = this.m42 = f;
        return this;
      }

      inverse(): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill(this).invertSelf();
      }

      transformPoint(point?: { x?: number; y?: number; z?: number; w?: number }) {
        const x = point?.x ?? 0;
        const y = point?.y ?? 0;
        return {
          x: this.a * x + this.c * y + this.e,
          y: this.b * x + this.d * y + this.f,
          z: point?.z ?? 0,
          w: point?.w ?? 1,
        };
      }

      toFloat32Array(): Float32Array {
        return new Float32Array([
          this.a, this.b, 0, 0,
          this.c, this.d, 0, 0,
          0, 0, 1, 0,
          this.e, this.f, 0, 1,
        ]);
      }

      toFloat64Array(): Float64Array {
        return new Float64Array([
          this.a, this.b, 0, 0,
          this.c, this.d, 0, 0,
          0, 0, 1, 0,
          this.e, this.f, 0, 1,
        ]);
      }
    }

    g.DOMMatrix = DOMMatrixPolyfill;
    if (typeof g.DOMMatrixReadOnly === 'undefined') {
      g.DOMMatrixReadOnly = DOMMatrixPolyfill;
    }
  }

  if (typeof g.DOMPoint === 'undefined') {
    g.DOMPoint = class DOMPoint {
      x = 0;
      y = 0;
      z = 0;
      w = 1;
      constructor(x = 0, y = 0, z = 0, w = 1) {
        this.x = x;
        this.y = y;
        this.z = z;
        this.w = w;
      }
    };
  }
  if (typeof g.DOMRect === 'undefined') {
    g.DOMRect = class DOMRect {
      x = 0;
      y = 0;
      width = 0;
      height = 0;
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
      }
    };
  }
  if (typeof g.ImageData === 'undefined') {
    g.ImageData = class ImageData {};
  }
  if (typeof g.Path2D === 'undefined') {
    g.Path2D = class Path2D {};
  }
}

async function ensurePdfWorkerConfigured(pdfParseMod: {
  PDFParse?: { setWorker?: (workerSrc?: string) => string };
}): Promise<void> {
  const g = globalThis as Record<string, unknown>;

  if (typeof g.pdfjsWorker === 'undefined') {
    const workerCandidates = [
      'pdfjs-dist/legacy/build/pdf.worker.mjs',
      'pdfjs-dist/build/pdf.worker.mjs',
    ];
    for (const specifier of workerCandidates) {
      try {
        const workerMod = (await import(specifier)) as Record<string, unknown>;
        if (workerMod && typeof workerMod.WorkerMessageHandler !== 'undefined') {
          g.pdfjsWorker = workerMod;
          break;
        }
      } catch {
        // Ignore if not resolvable
      }
    }
  }

  if (typeof g.pdfjsWorker === 'undefined' && typeof pdfParseMod.PDFParse?.setWorker === 'function') {
    try {
      const workerHelper = (await import('pdf-parse/worker')) as { getData?: () => string };
      if (typeof workerHelper.getData === 'function') {
        pdfParseMod.PDFParse.setWorker(workerHelper.getData());
      }
    } catch (workerErr) {
      console.error('[pdf worker config warning]', workerErr);
    }
  }
}

async function extractPdfFromBuffer(buffer: Buffer): Promise<PdfExtractionResult> {
  if (buffer.length < PDF_MAGIC_BYTES.length || !buffer.subarray(0, 5).equals(PDF_MAGIC_BYTES)) {
    throw new Error('INVALID_PDF_SIGNATURE');
  }

  ensurePdfCanvasPolyfills();

  try {
    const pdfParseMod = (await import('pdf-parse')) as unknown as {
      PDFParse?: {
        new (options: Record<string, unknown>): {
          getText: () => Promise<{ text?: string; total?: number; pages?: unknown[] }>;
          destroy: () => Promise<void>;
        };
        setWorker?: (workerSrc?: string) => string;
      };
      default?: (data: Buffer | Uint8Array) => Promise<{ text?: string; numpages?: number }>;
    };

    await ensurePdfWorkerConfigured(pdfParseMod);
    const uint8Data = new Uint8Array(buffer);

    if (typeof pdfParseMod.PDFParse === 'function') {
      const parser = new pdfParseMod.PDFParse({
        data: uint8Data,
        verbosity: 0,
        isEvalSupported: false,
        useSystemFonts: true,
        disableFontFace: true,
        isOffscreenCanvasSupported: false,
      });
      try {
        const result = await parser.getText();
        const pageCount =
          typeof result.total === 'number' && Number.isFinite(result.total)
            ? result.total
            : Array.isArray(result.pages)
              ? result.pages.length
              : 0;
        return { text: (result.text ?? '').trim(), pageCount: Math.max(0, Math.round(pageCount)) };
      } finally {
        await parser.destroy().catch(() => undefined);
      }
    }

    if (typeof pdfParseMod.default === 'function') {
      const result = await pdfParseMod.default(uint8Data);
      const pageCount =
        typeof result.numpages === 'number' && Number.isFinite(result.numpages)
          ? result.numpages
          : 0;
      return { text: (result.text ?? '').trim(), pageCount: Math.max(0, Math.round(pageCount)) };
    }

    throw new Error('UNSUPPORTED_PDF_PARSE_MODULE');
  } catch (err) {
    console.error('[pdf extract error]', err);
    throw err;
  }
}

function buildGenerationPrompt(
  type: ArtifactType,
  language: ArtifactLanguage,
  sourceTitle: string,
  moduleName: string | null,
  sourceText: string,
  options: GenerationOptions = { difficulty: 'medium' }
): string {
  const langInstruction = buildLanguageInstruction(type, language);

  const sanitizedFocus = (options.focusTopic ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_FOCUS_TOPIC_CHARS);

  const focusInstruction =
    (type === 'flashcards' || type === 'quiz') && sanitizedFocus
      ? `Focus priority: Prioritize "${sanitizedFocus}" when selecting concepts and questions, while remaining strictly grounded in the source text. Do not invent facts outside the text.`
      : null;

  const targetCount = options.count ?? DEFAULT_ITEM_COUNT;
  const difficultyInstruction =
    options.difficulty === 'easy'
      ? 'Difficulty level: EASY — focus on direct foundational definitions, core concepts, main classifications, and straightforward recall with clearly distinct distractors.'
      : options.difficulty === 'hard'
        ? 'Difficulty level: HARD — emphasize subtle exam traps (pièges), nuanced mechanisms, exceptions, exact thresholds/conditions, comparisons between closely related concepts, and highly plausible distractors.'
        : 'Difficulty level: MEDIUM — balance direct factual recall, conceptual understanding, comparisons/exceptions, and realistic exam distractors.';

  const resourceCtx = options.resourceContext;
  const linkedResourceBlock = resourceCtx
    ? [
        `Linked Révision Hub resource: "${resourceCtx.title}"${resourceCtx.moduleName ? ` (Module: ${resourceCtx.moduleName})` : ''}${resourceCtx.type ? ` [Type: ${resourceCtx.type}]` : ''}${resourceCtx.fileFormat ? ` [Format: ${resourceCtx.fileFormat}]` : ''}`,
        resourceCtx.summaryMd?.trim()
          ? `Linked resource summary_md:\n${resourceCtx.summaryMd.trim().slice(0, MAX_RESOURCE_SUMMARY_CHARS)}`
          : resourceCtx.isScanned
            ? 'Note: Linked Drive document is marked as scanned with no embedded summary text.'
            : null,
      ]
        .filter(Boolean)
        .join('\n')
    : null;

  const contextHeader = [
    `Source title: ${sourceTitle}`,
    moduleName ? `Module: ${moduleName}` : null,
    linkedResourceBlock,
    langInstruction,
    focusInstruction,
    'Base ALL content strictly on the provided source text (and linked resource summary if present). Do not invent facts outside the provided material.',
    'Return ONLY valid JSON matching the exact schema requested, with no markdown code fences or commentary.',
  ]
    .filter(Boolean)
    .join('\n');

  let taskSpec: string;
  if (type === 'mindmap') {
    taskSpec = `Generate a structured hierarchical mindmap suitable for markmap.
Output JSON schema:
{
  "title": string,
  "markdown": string
}
Rules for "markdown":
- Must use hierarchical Markdown headings starting with "# " for the central topic, "## " for 3–5 main branches, and "### " for 2–4 sub-branches each (plus optional "- " bullet leaves).
- Every node label MUST be short and concise (2–6 words max per node): keywords or core concepts only, NEVER full sentences or paragraphs.
- High-yield pharmacy study structure.`;
  } else if (type === 'summary') {
    taskSpec = `Write a short, captivating, story-like preview ("trailer") of this course, as if an engaging mentor is exciting a pharmacy student right before they study it.
Output JSON schema:
{
  "hookTitle": string,
  "storyIntro": string,
  "bigPicture": string,
  "keyTakeaways": string[],
  "whyItMatters": string
}
Quality rules:
- Strictly grounded in the provided source text (zero invented facts, zero outside claims).
- Tone: warm, vivid, curious, and memorable—NOT a dry textbook summary or bullet dump.
- "hookTitle": a catchy, punchy headline (5–10 words) that makes the student want to learn the lesson.
- "storyIntro": one engaging short paragraph (3–5 sentences) framing the core problem, mystery, or real-world story hidden inside this course.
- "bigPicture": a concise 2–3 sentence mental model showing how the pieces of the lesson fit together.
- "keyTakeaways": 3 to 5 crisp, memorable bullet takeaways (1 sentence each) capturing the highest-yield ideas from the source.
- "whyItMatters": a brief 2–3 sentence note explaining why this lesson matters for pharmacy exams and clinical/scientific intuition.`;
  } else if (type === 'flashcards') {
    taskSpec = `Generate EXACTLY ${targetCount} high-yield Active Recall flashcards for university pharmacy exam revision.
Output JSON schema:
{
  "cards": [
    {
      "front": string,
      "back": string,
      "tag": string
    }
  ]
}
Quality rules:
- "cards" length MUST be EXACTLY ${targetCount}.
- ${difficultyInstruction}
- One concept per card: each "front" must be a crisp, specific recall question (never vague prompts like "Summarize X" or "What does the text say about Y?").
- Each "back" must be a concise, structured, directly testable answer strictly grounded in the source text (short core answer + brief structured cue/points only when needed).
- Prioritize high-yield exam content: mechanisms of action, classifications, exact numbers/thresholds/doses, exceptions/special cases, and key comparisons/differences between related concepts.
- Avoid generic filler, duplicated concepts, or overlapping cards; distribute coverage evenly across the entire source text (beginning, middle, and end).
- "tag" is a concise topic label (1–3 words) in the requested language.`;
  } else {
    taskSpec = `Generate EXACTLY ${targetCount} university-level multiple-choice exam questions (QCM/QCS style, exactly 1 correct answer each).
Output JSON schema:
{
  "questions": [
    {
      "question": string,
      "options": [string, string, string, string],
      "correctIndex": 0 | 1 | 2 | 3,
      "explanation": string,
      "sourceQuote": string
    }
  ]
}
${buildQuizQualityRules(targetCount, difficultyInstruction)}`;
  }

  return `${contextHeader}\n\n${taskSpec}\n\n--- SOURCE TEXT START ---\n${sourceText}\n--- SOURCE TEXT END ---`;
}

function validateArtifactPayload(
  type: ArtifactType,
  parsed: unknown,
  targetCount?: number
): unknown {
  if (type === 'mindmap') {
    return mindmapPayloadSchema.parse(parsed);
  }
  if (type === 'summary') {
    return summaryPayloadSchema.parse(parsed);
  }
  if (type === 'flashcards') {
    return createFlashcardsPayloadSchema(targetCount).parse(parsed);
  }
  return createQuizPayloadSchema(targetCount).parse(parsed);
}

function createTableInitializer(conn: DatabaseConnection): () => Promise<void> {
  let initPromise: Promise<void> | null = null;
  return () => {
    if (!initPromise) {
      initPromise = (async () => {
        await conn.db.run(sql`
          CREATE TABLE IF NOT EXISTS study_sources (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            module_name TEXT,
            source_hash TEXT NOT NULL,
            extracted_text TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'text',
            resource_id TEXT,
            page_count INTEGER,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          )
        `);
        // Safely add additive metadata columns to pre-existing study_sources tables
        const srcCols = await conn.queryAll<{ name?: string }>('PRAGMA table_info("study_sources")');
        const colNames = new Set(
          srcCols
            .map((c) => (typeof c.name === 'string' ? c.name.toLowerCase() : ''))
            .filter(Boolean)
        );
        if (!colNames.has('source_type')) {
          await conn.db.run(
            sql`ALTER TABLE study_sources ADD COLUMN source_type TEXT NOT NULL DEFAULT 'text'`
          );
        }
        if (!colNames.has('resource_id')) {
          await conn.db.run(sql`ALTER TABLE study_sources ADD COLUMN resource_id TEXT`);
        }
        if (!colNames.has('page_count')) {
          await conn.db.run(sql`ALTER TABLE study_sources ADD COLUMN page_count INTEGER`);
        }
        const revTableExists = await conn.queryGet<{ name?: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'revision_resources'"
        );
        if (revTableExists?.name) {
          await ensureRevisionPdfCacheTable(conn);
        }
        await conn.db.run(sql`
          CREATE UNIQUE INDEX IF NOT EXISTS uq_study_sources_user_hash
          ON study_sources (user_id, source_hash)
        `);
        await conn.db.run(sql`
          CREATE INDEX IF NOT EXISTS idx_study_sources_user_created
          ON study_sources (user_id, created_at)
        `);
        await conn.db.run(sql`
          CREATE TABLE IF NOT EXISTS study_artifacts (
            id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL REFERENCES study_sources(id) ON DELETE CASCADE,
            type TEXT NOT NULL CHECK (type IN ('mindmap', 'flashcards', 'quiz', 'summary')),
            language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar', 'en', 'mix')),
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          )
        `);
        // Safely widen CHECK constraints on pre-existing study_artifacts tables without losing rows
        const tableMeta = await conn.db.all<{ sql?: string }>(sql`
          SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'study_artifacts'
        `);
        const createSql = tableMeta[0]?.sql ?? '';
        if (
          createSql &&
          (!createSql.includes("'summary'") ||
            !createSql.includes("'en'") ||
            !createSql.includes("'mix'"))
        ) {
          await conn.runWriteTransaction(async (tx) => {
            await tx.run(sql`
              CREATE TABLE IF NOT EXISTS study_artifacts_new (
                id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL REFERENCES study_sources(id) ON DELETE CASCADE,
                type TEXT NOT NULL CHECK (type IN ('mindmap', 'flashcards', 'quiz', 'summary')),
                language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar', 'en', 'mix')),
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
              )
            `);
            await tx.run(sql`
              INSERT INTO study_artifacts_new (id, source_id, type, language, payload_json, created_at)
              SELECT id, source_id, type, language, payload_json, created_at FROM study_artifacts
            `);
            await tx.run(sql`DROP TABLE study_artifacts`);
            await tx.run(sql`ALTER TABLE study_artifacts_new RENAME TO study_artifacts`);
          });
        }
        await conn.db.run(sql`
          CREATE UNIQUE INDEX IF NOT EXISTS uq_study_artifacts_source_type_lang
          ON study_artifacts (source_id, type, language)
        `);
        await conn.db.run(sql`
          CREATE INDEX IF NOT EXISTS idx_study_artifacts_source
          ON study_artifacts (source_id)
        `);
      })().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  };
}

export function createStudyStudioRouter(
  conn: DatabaseConnection,
  nowProvider: () => Date = () => new Date()
): express.Router {
  const router = express.Router();
  const ensureTables = createTableInitializer(conn);
  const burstRateLimiter = new SlidingWindowRateLimiter(12, 60 * 1000);
  const driveImportRateLimiter = new SlidingWindowRateLimiter(10, 60 * 1000);

  router.use(requireAuth);
  router.use((_req, res, next) => {
    ensureTables().then(
      () => next(),
      (err) => {
        console.error('[study-studio] Storage initialization failed:', err);
        res.status(500).json({ error: 'Study Studio storage initialization failed.' });
      }
    );
  });

  // POST /api/studio/sources
  router.post(
    '/sources',
    handleUploadMiddleware,
    async (req: Request, res: Response): Promise<void> => {
      try {
        const userId = req.currentUser!.id;
        let title: string;
        let moduleName: string | null;
        let rawText: string;
        let sourceType: 'pdf' | 'text' = 'text';
        let pageCount: number | null = null;

        if (req.file) {
          sourceType = 'pdf';
          const formTitle = typeof req.body?.title === 'string' ? req.body.title : '';
          title = sanitizeTitle(formTitle || req.file.originalname);
          moduleName = sanitizeModuleName(req.body?.moduleName);
          try {
            const pdfResult = await extractPdfFromBuffer(req.file.buffer);
            rawText = pdfResult.text;
            pageCount = pdfResult.pageCount > 0 ? pdfResult.pageCount : null;
          } catch (err) {
            console.error('[study-studio] PDF extraction failed:', err);
            if (err instanceof Error && err.message === 'INVALID_PDF_SIGNATURE') {
              res.status(400).json({ error: 'Uploaded file is not a valid PDF document.' });
              return;
            }
            res.status(400).json({ error: 'Failed to extract text from the uploaded PDF.' });
            return;
          }
        } else {
          const parsed = textSourceSchema.safeParse(req.body);
          if (!parsed.success) {
            res.status(400).json({
              error: 'Provide either a PDF file (field "file") or JSON { title, moduleName?, text }.',
            });
            return;
          }
          title = sanitizeTitle(parsed.data.title);
          moduleName = sanitizeModuleName(parsed.data.moduleName);
          rawText = parsed.data.text;
        }

        const extractedText = rawText.trim().slice(0, MAX_TEXT_CHARS);
        if (!extractedText) {
          res.status(400).json({ error: 'No readable text could be extracted from the source.' });
          return;
        }

        const sourceHash = computeSourceHash(extractedText);

        const existingRows = await conn.db
          .select({
            id: studySources.id,
            title: studySources.title,
            moduleName: studySources.moduleName,
            sourceHash: studySources.sourceHash,
            sourceType: studySources.sourceType,
            resourceId: studySources.resourceId,
            pageCount: studySources.pageCount,
            createdAt: studySources.createdAt,
            extractedText: studySources.extractedText,
          })
          .from(studySources)
          .where(and(eq(studySources.userId, userId), eq(studySources.sourceHash, sourceHash)))
          .limit(1);

        if (existingRows.length > 0) {
          const existing = existingRows[0];
          res.status(200).json({
            deduplicated: true,
            source: {
              id: existing.id,
              title: existing.title,
              moduleName: existing.moduleName,
              sourceHash: existing.sourceHash,
              sourceType: existing.sourceType === 'pdf' ? 'pdf' : 'text',
              resourceId: existing.resourceId ?? null,
              pageCount: existing.pageCount ?? null,
              textLength: existing.extractedText.length,
              createdAt: existing.createdAt,
            },
          });
          return;
        }

        // Enforce saved source limit for Free users before inserting a new source
        const isUnlimitedSourceUser =
          Boolean(req.currentUser!.isPro) || Boolean(req.currentUser!.isAdmin);
        if (!isUnlimitedSourceUser) {
          const countRows = await conn.db
            .select({ count: sql<number>`count(*)` })
            .from(studySources)
            .where(eq(studySources.userId, userId));
          const currentCount = Number(countRows[0]?.count ?? 0);
          if (currentCount >= FREE_MAX_SOURCES) {
            res.status(403).json({
              error: `Limite atteinte : le plan Gratuit permet au maximum ${FREE_MAX_SOURCES} sources enregistrées. Passez en Pro pour un accès illimité.`,
              code: 'FREE_SOURCE_LIMIT_REACHED',
            });
            return;
          }
        }

        const id = randomUUID();
        const createdAt = new Date().toISOString();

        await withDbRetry(() =>
          conn.db
            .insert(studySources)
            .values({
              id,
              userId,
              title,
              moduleName,
              sourceHash,
              extractedText,
              sourceType,
              resourceId: null,
              pageCount,
              createdAt,
            })
            .onConflictDoNothing()
        );

        const storedRows = await withDbRetry(() =>
          conn.db
            .select({
              id: studySources.id,
              title: studySources.title,
              moduleName: studySources.moduleName,
              sourceHash: studySources.sourceHash,
              sourceType: studySources.sourceType,
              resourceId: studySources.resourceId,
              pageCount: studySources.pageCount,
              createdAt: studySources.createdAt,
              extractedText: studySources.extractedText,
            })
            .from(studySources)
            .where(and(eq(studySources.userId, userId), eq(studySources.sourceHash, sourceHash)))
            .limit(1)
        );

        const stored = storedRows[0];
        if (stored && stored.id !== id) {
          res.status(200).json({
            deduplicated: true,
            source: {
              id: stored.id,
              title: stored.title,
              moduleName: stored.moduleName,
              sourceHash: stored.sourceHash,
              sourceType: stored.sourceType === 'pdf' ? 'pdf' : 'text',
              resourceId: stored.resourceId ?? null,
              pageCount: stored.pageCount ?? null,
              textLength: stored.extractedText.length,
              createdAt: stored.createdAt,
            },
          });
          return;
        }

        res.status(201).json({
          deduplicated: false,
          source: {
            id: stored?.id ?? id,
            title: stored?.title ?? title,
            moduleName: stored?.moduleName ?? moduleName,
            sourceHash: stored?.sourceHash ?? sourceHash,
            sourceType: (stored?.sourceType ?? sourceType) === 'pdf' ? 'pdf' : 'text',
            resourceId: stored?.resourceId ?? null,
            pageCount: stored?.pageCount ?? pageCount,
            textLength: stored ? stored.extractedText.length : extractedText.length,
            createdAt: stored?.createdAt ?? createdAt,
          },
        });
      } catch (err) {
        console.error('[study-studio] Failed to save study source:', err);
        res.status(500).json({ error: 'Failed to save study source.' });
      }
    }
  );

  // POST /api/studio/sources/from-revision-resource
  // Imports a verified public Google Drive PDF linked from Révision Hub directly as a real PDF source.
  // Does NOT charge the daily AI generation quota.
  router.post(
    '/sources/from-revision-resource',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const userId = req.currentUser!.id;
        const isAdmin =
          req.currentUser!.role === 'admin' ||
          (Array.isArray(req.currentUser!.permissions) &&
            req.currentUser!.permissions.includes('admin:console'));

        const parsed = fromRevisionResourceBodySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            error: 'Invalid body. Expected { resourceId }.',
            code: 'INVALID_RESOURCE_ID',
          });
          return;
        }

        const burst = driveImportRateLimiter.check(`drive-import:${userId}`);
        if (!burst.allowed) {
          res.setHeader('Retry-After', String(burst.retryAfterSeconds));
          res.status(429).json({
            error: 'Too many PDF imports in a short time. Please wait a moment.',
            code: 'DRIVE_IMPORT_RATE_LIMITED',
          });
          return;
        }

        const resourceConditions = [eq(revisionResources.id, parsed.data.resourceId)];
        if (!isAdmin) {
          resourceConditions.push(eq(revisionResources.isPublished, true));
        }

        const resourceRow = await withDbRetry(() =>
          conn.db
            .select({
              id: revisionResources.id,
              title: revisionResources.title,
              fileUrl: revisionResources.fileUrl,
              fileFormat: revisionResources.fileFormat,
              moduleName: modules.titleFr,
              moduleCode: modules.code,
            })
            .from(revisionResources)
            .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
            .where(and(...resourceConditions))
            .limit(1)
        );

        const resource = resourceRow[0];
        if (!resource) {
          res.status(404).json({
            error: 'Revision resource not found.',
            code: 'RESOURCE_NOT_FOUND',
          });
          return;
        }

        const extracted = await loadOrExtractRevisionPdf(
          conn,
          {
            id: resource.id,
            fileUrl: resource.fileUrl,
            fileFormat: resource.fileFormat,
          },
          extractPdfFromBuffer
        );

        const title = sanitizeTitle(resource.title);
        const moduleName = sanitizeModuleName(resource.moduleName || resource.moduleCode);
        const pageCount = extracted.pageCount > 0 ? extracted.pageCount : null;
        const sourceHash = computeSourceHash(extracted.extractedText);

        const existingRows = await withDbRetry(() =>
          conn.db
            .select({
              id: studySources.id,
              title: studySources.title,
              moduleName: studySources.moduleName,
              sourceHash: studySources.sourceHash,
              sourceType: studySources.sourceType,
              resourceId: studySources.resourceId,
              pageCount: studySources.pageCount,
              createdAt: studySources.createdAt,
              extractedText: studySources.extractedText,
            })
            .from(studySources)
            .where(and(eq(studySources.userId, userId), eq(studySources.sourceHash, sourceHash)))
            .limit(1)
        );

        if (existingRows.length > 0) {
          const existing = existingRows[0];
          // Upgrade legacy metadata if this row previously lacked PDF/resource linkage
          if (
            existing.sourceType !== 'pdf' ||
            existing.resourceId !== resource.id ||
            (existing.pageCount == null && pageCount !== null)
          ) {
            await withDbRetry(() =>
              conn.db
                .update(studySources)
                .set({
                  sourceType: 'pdf',
                  resourceId: resource.id,
                  pageCount: existing.pageCount ?? pageCount,
                })
                .where(and(eq(studySources.id, existing.id), eq(studySources.userId, userId)))
            );
          }
          res.status(200).json({
            deduplicated: true,
            cached: extracted.cacheHit,
            source: {
              id: existing.id,
              title: existing.title,
              moduleName: existing.moduleName,
              sourceHash: existing.sourceHash,
              sourceType: 'pdf',
              resourceId: resource.id,
              pageCount: existing.pageCount ?? pageCount,
              textLength: existing.extractedText.length,
              createdAt: existing.createdAt,
            },
          });
          return;
        }

        const isUnlimitedSourceUser =
          Boolean(req.currentUser!.isPro) || Boolean(req.currentUser!.isAdmin);
        if (!isUnlimitedSourceUser) {
          const countRows = await conn.db
            .select({ count: sql<number>`count(*)` })
            .from(studySources)
            .where(eq(studySources.userId, userId));
          const currentCount = Number(countRows[0]?.count ?? 0);
          if (currentCount >= FREE_MAX_SOURCES) {
            res.status(403).json({
              error: `Limite atteinte : le plan Gratuit permet au maximum ${FREE_MAX_SOURCES} sources enregistrées. Passez en Pro pour un accès illimité.`,
              code: 'FREE_SOURCE_LIMIT_REACHED',
            });
            return;
          }
        }

        const id = randomUUID();
        const createdAt = new Date().toISOString();

        await withDbRetry(() =>
          conn.db
            .insert(studySources)
            .values({
              id,
              userId,
              title,
              moduleName,
              sourceHash,
              extractedText: extracted.extractedText,
              sourceType: 'pdf',
              resourceId: resource.id,
              pageCount,
              createdAt,
            })
            .onConflictDoNothing()
        );

        const storedRows = await withDbRetry(() =>
          conn.db
            .select({
              id: studySources.id,
              title: studySources.title,
              moduleName: studySources.moduleName,
              sourceHash: studySources.sourceHash,
              sourceType: studySources.sourceType,
              resourceId: studySources.resourceId,
              pageCount: studySources.pageCount,
              createdAt: studySources.createdAt,
              extractedText: studySources.extractedText,
            })
            .from(studySources)
            .where(and(eq(studySources.userId, userId), eq(studySources.sourceHash, sourceHash)))
            .limit(1)
        );

        const stored = storedRows[0];
        const deduplicated = Boolean(stored && stored.id !== id);
        res.status(deduplicated ? 200 : 201).json({
          deduplicated,
          cached: extracted.cacheHit,
          source: {
            id: stored?.id ?? id,
            title: stored?.title ?? title,
            moduleName: stored?.moduleName ?? moduleName,
            sourceHash: stored?.sourceHash ?? sourceHash,
            sourceType: 'pdf',
            resourceId: stored?.resourceId ?? resource.id,
            pageCount: stored?.pageCount ?? pageCount,
            textLength: stored ? stored.extractedText.length : extracted.charCount,
            createdAt: stored?.createdAt ?? createdAt,
          },
        });
      } catch (err) {
        if (err instanceof DrivePdfImportError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[study-studio] Failed to import PDF from revision resource:', err);
        res.status(500).json({
          error: 'Failed to import the PDF from Google Drive.',
          code: 'DRIVE_PDF_FETCH_FAILED',
        });
      }
    }
  );

  // GET /api/studio/sources
  router.get('/sources', async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.currentUser!.id;
      const rows = await conn.db
        .select({
          id: studySources.id,
          title: studySources.title,
          moduleName: studySources.moduleName,
          sourceHash: studySources.sourceHash,
          sourceType: studySources.sourceType,
          resourceId: studySources.resourceId,
          pageCount: studySources.pageCount,
          textLength: sql<number>`length(${studySources.extractedText})`,
          createdAt: studySources.createdAt,
        })
        .from(studySources)
        .where(eq(studySources.userId, userId))
        .orderBy(desc(studySources.createdAt));

      if (rows.length === 0) {
        res.json({ sources: [] });
        return;
      }

      const sourceIds = rows.map((r) => r.id);
      const artifactRows = await conn.db
        .select({
          id: studyArtifacts.id,
          sourceId: studyArtifacts.sourceId,
          type: studyArtifacts.type,
          language: studyArtifacts.language,
          createdAt: studyArtifacts.createdAt,
        })
        .from(studyArtifacts)
        .where(inArray(studyArtifacts.sourceId, sourceIds));

      const artifactsBySource = new Map<
        string,
        Array<{ id: string; type: ArtifactType; language: ArtifactLanguage; createdAt: string }>
      >();
      for (const a of artifactRows) {
        const list = artifactsBySource.get(a.sourceId) ?? [];
        list.push({
          id: a.id,
          type: a.type,
          language: a.language,
          createdAt: a.createdAt,
        });
        artifactsBySource.set(a.sourceId, list);
      }

      res.json({
        sources: rows.map((r) => {
          const artifacts = artifactsBySource.get(r.id) ?? [];
          const artifactTypes = Array.from(new Set(artifacts.map((a) => a.type)));
          return {
            id: r.id,
            title: r.title,
            moduleName: r.moduleName,
            sourceHash: r.sourceHash,
            sourceType: r.sourceType === 'pdf' ? 'pdf' : 'text',
            resourceId: r.resourceId ?? null,
            pageCount: r.pageCount ?? null,
            textLength: Number(r.textLength ?? 0),
            createdAt: r.createdAt,
            artifactTypes,
            artifacts,
          };
        }),
      });
    } catch (err) {
      console.error('[study-studio] Failed to load study sources:', err);
      res.status(500).json({ error: 'Failed to load study sources.' });
    }
  });

  // POST /api/studio/sources/:id/generate
  router.post(
    '/sources/:id/generate',
    async (req: Request, res: Response): Promise<void> => {
      let lastAttemptedProvider: AiProviderName | null = null;
      let lastAttemptedModel: string | null = null;

      try {
        const userId = req.currentUser!.id;
        const sourceId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
        if (!sourceId) {
          res.status(400).json({ error: 'Invalid source ID.' });
          return;
        }

        const parsedBody = generateBodySchema.safeParse(req.body);
        if (!parsedBody.success) {
          res.status(400).json({
            error: 'Invalid body. Expected { type: "mindmap"|"flashcards"|"quiz"|"summary", explanationLang?: "mix"|"fr"|"ar"|"en", language?: "mix"|"fr"|"ar"|"en", count?: 3..20, difficulty?: "easy"|"medium"|"hard", focusTopic?: string, resourceContext?: object, regenerate?: boolean }.',
          });
          return;
        }

        const { type, count, difficulty, focusTopic, resourceContext, regenerate } = parsedBody.data;
        const language: ArtifactLanguage = resolveGenerationLanguage(parsedBody.data);
        const normalizedFocus = focusTopic?.trim() || undefined;
        const hasCustomSettings =
          Boolean(resourceContext?.summaryMd?.trim()) ||
          ((type === 'flashcards' || type === 'quiz') &&
            ((count !== undefined && count !== DEFAULT_ITEM_COUNT) ||
              difficulty !== 'medium' ||
              Boolean(normalizedFocus)));
        const shouldBypassCache = Boolean(regenerate || hasCustomSettings);

        await ensureSubscriptionSchema(conn);
        const userRows = await withDbRetry(() =>
          conn.db
            .select({
              id: users.id,
              role: users.role,
              plan: users.plan,
              planTier: users.planTier,
              proExpiresAt: users.proExpiresAt,
              proActivatedAt: users.proActivatedAt,
              dailyAiCount: users.dailyAiCount,
              dailyAiDate: users.dailyAiDate,
            })
            .from(users)
            .where(eq(users.id, userId))
            .limit(1)
        );
        const dbUser = userRows[0];
        if (!dbUser) {
          res.status(401).json({ error: 'Authentication required.' });
          return;
        }
        const initialQuota = computeUserQuota(dbUser, nowProvider());
        const isUnlimitedUser = initialQuota.isPro || initialQuota.isAdmin;

        if (!isUnlimitedUser && (type === 'flashcards' || type === 'quiz') && count !== undefined && count > FREE_MAX_ITEMS) {
          res.status(403).json({
            error: `Le plan Gratuit est limité à ${FREE_MAX_ITEMS} éléments par génération. Passez en Pro pour générer jusqu’à 20 éléments.`,
            code: 'FREE_ITEM_COUNT_LIMIT',
            usage: initialQuota,
          });
          return;
        }

        const sourceRows = await withDbRetry(() =>
          conn.db
            .select({
              id: studySources.id,
              title: studySources.title,
              moduleName: studySources.moduleName,
              extractedText: studySources.extractedText,
            })
            .from(studySources)
            .where(and(eq(studySources.id, sourceId), eq(studySources.userId, userId)))
            .limit(1)
        );

        if (sourceRows.length === 0) {
          res.status(404).json({ error: 'Study source not found.' });
          return;
        }
        const source = sourceRows[0];

        let corruptedCacheFound = false;

        // Return cached artifact if available and not regenerating with new settings
        if (!shouldBypassCache) {
          const cachedRows = await withDbRetry(() =>
            conn.db
              .select({
                id: studyArtifacts.id,
                payloadJson: studyArtifacts.payloadJson,
                createdAt: studyArtifacts.createdAt,
              })
              .from(studyArtifacts)
              .where(
                and(
                  eq(studyArtifacts.sourceId, sourceId),
                  eq(studyArtifacts.type, type),
                  eq(studyArtifacts.language, language)
                )
              )
              .limit(1)
          );

          if (cachedRows.length > 0) {
            const cached = cachedRows[0];
            const parsedCached = safeParseCachedPayload(cached.payloadJson);
            if (parsedCached !== null) {
              res.status(200).json({
                cached: true,
                id: cached.id,
                sourceId,
                type,
                language,
                explanationLang: language,
                payload: parsedCached,
                createdAt: cached.createdAt,
                usage: initialQuota,
              });
              return;
            }
            corruptedCacheFound = true;
          }
        }

        // Silent anti-bot / anti-spam burst rate limit (per-minute per user)
        const burst = burstRateLimiter.check(`studio-gen:${userId}`);
        if (!burst.allowed) {
          res.setHeader('Retry-After', String(burst.retryAfterSeconds));
          res.status(429).json({
            error: 'Trop de requêtes en peu de temps. Veuillez patienter quelques secondes.',
            code: 'STUDIO_BURST_RATE_LIMITED',
          });
          return;
        }

        // Enforce daily AI generation quota for Free users (only when actually calling AI)
        if (!isUnlimitedUser && initialQuota.usedToday >= FREE_DAILY_AI_LIMIT) {
          res.status(429).json({
            error: `Limite quotidienne atteinte (${FREE_DAILY_AI_LIMIT}/${FREE_DAILY_AI_LIMIT} générations IA aujourd’hui). Revenez demain ou activez le plan Pro pour un accès illimité.`,
            code: 'STUDIO_DAILY_QUOTA_REACHED',
            usage: initialQuota,
          });
          return;
        }

        const targetCount = type === 'flashcards' || type === 'quiz' ? count : undefined;
        const prompt = buildGenerationPrompt(
          type,
          language,
          source.title,
          source.moduleName,
          source.extractedText,
          { count: targetCount, difficulty, focusTopic: normalizedFocus, resourceContext }
        );

        let validatedPayload: unknown = null;
        let succeededProvider: AiProviderName | null = null;
        let mixComplianceWarning = false;
        let anyProviderAttempted = false;
        let lastError: unknown = null;

        const timeouts = resolveStudyStudioTimeouts();
        const sourceCharCount = source.extractedText.length;
        const providerOrder = getProviderOrder();
        const defaultGeminiModel = getDefaultGeminiModel();
        const geminiFallbackModels = getGeminiFallbackModels(defaultGeminiModel);
        const geminiModels = getGeminiModels();
        const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
        const deadlineAt = Date.now() + timeouts.totalGenerationBudgetMs;

        console.info(
          `[study-studio] Starting ${type} generation (primary="${defaultGeminiModel}", primaryTimeoutMs=${timeouts.geminiPrimaryTimeoutMs}, fallbackTimeoutMs=${timeouts.geminiFallbackTimeoutMs}, totalBudgetMs=${timeouts.totalGenerationBudgetMs}, sourceCharCount=${sourceCharCount}, fallbacks="${geminiFallbackModels.join(',')}", order="${providerOrder.join(',')}").`
        );

        for (let i = 0; i < providerOrder.length; i++) {
          const remainingMs = deadlineAt - Date.now() - timeouts.dbReserveMs;
          if (remainingMs < timeouts.minAttemptBudgetMs) {
            lastError =
              lastError ??
              new Error(`Generation budget exceeded (${timeouts.totalGenerationBudgetMs}ms).`);
            console.warn(
              `[study-studio] Stopping provider fallback loop: only ${remainingMs}ms remaining before deadline.`
            );
            break;
          }

          const provider = providerOrder[i];
          const hasNext = i < providerOrder.length - 1;
          const fallbackSuffix = hasNext ? ` falling back to "${providerOrder[i + 1]}".` : ' no more providers left.';

          if (provider === 'gemini-primary' || provider === 'gemini-fallback') {
            if (!geminiApiKey) {
              console.warn(`[study-studio] Skipping provider "${provider}": GEMINI_API_KEY is not set.`);
              continue;
            }
            const models =
              provider === 'gemini-primary'
                ? [defaultGeminiModel]
                : geminiFallbackModels.length > 0
                  ? geminiFallbackModels
                  : geminiModels;

            // Avoid retrying the exact same single model if gemini-primary already failed on it
            if (
              provider === 'gemini-fallback' &&
              models.length === 1 &&
              models[0] === lastAttemptedModel &&
              lastAttemptedProvider === 'gemini-primary'
            ) {
              console.info(
                `[study-studio] Skipping duplicate provider "${provider}" (same model "${models[0]}" already attempted).`
              );
              continue;
            }

            anyProviderAttempted = true;
            lastAttemptedProvider = provider;
            lastAttemptedModel = models[0] ?? null;
            const perModelTimeoutCap =
              provider === 'gemini-primary'
                ? timeouts.geminiPrimaryTimeoutMs
                : timeouts.geminiFallbackTimeoutMs;
            const providerStartedAt = Date.now();

            try {
              const { rawOutput, model: usedModel, elapsedMs } = await generateWithGeminiModels(
                geminiApiKey,
                prompt,
                type,
                models,
                difficulty,
                deadlineAt,
                perModelTimeoutCap,
                {
                  provider,
                  sourceCharCount,
                  dbReserveMs: timeouts.dbReserveMs,
                  minAttemptBudgetMs: timeouts.minAttemptBudgetMs,
                }
              );
              lastAttemptedModel = usedModel;
              let candidatePayload = parseAndValidateAiJson(type, rawOutput, targetCount);
              const mixCheck = checkMixCompliance(type, language, candidatePayload);
              if (mixCheck.applicable && !mixCheck.compliant) {
                console.warn(
                  '[study-studio] mixComplianceFailed:',
                  JSON.stringify({
                    mixComplianceFailed: true,
                    provider,
                    model: usedModel,
                    elapsedMs,
                    sourceCharCount,
                    toolKind: type,
                    checkedCount: mixCheck.checkedCount,
                    arabicCount: mixCheck.arabicCount,
                    complianceRatio: mixCheck.complianceRatio,
                    reason: mixCheck.reason ?? 'missing Arabic prose in mix output',
                  })
                );

                const retryTimeoutCap = Math.min(perModelTimeoutCap, timeouts.totalGenerationBudgetMs);
                const retryBudgetMs = computeAttemptTimeoutMs({
                  deadlineAt,
                  nowMs: Date.now(),
                  dbReserveMs: timeouts.dbReserveMs,
                  perModelTimeoutCap: retryTimeoutCap,
                  minAttemptBudgetMs: MIN_MIX_RETRY_BUDGET_MS,
                });

                if (mixCheck.shouldRetry && retryBudgetMs > 0) {
                  try {
                    const retryPrompt = buildMixComplianceRetryPrompt(prompt, type, mixCheck);
                    // Retry strictly on the SAME model (never downgrade gemini-helium)
                    const retryResult = await generateWithGeminiModels(
                      geminiApiKey,
                      retryPrompt,
                      type,
                      [usedModel],
                      difficulty,
                      deadlineAt,
                      retryTimeoutCap,
                      {
                        provider,
                        sourceCharCount,
                        dbReserveMs: timeouts.dbReserveMs,
                        minAttemptBudgetMs: MIN_MIX_RETRY_BUDGET_MS,
                      }
                    );
                    const retriedPayload = parseAndValidateAiJson(
                      type,
                      retryResult.rawOutput,
                      targetCount
                    );
                    const retryCheck = checkMixCompliance(type, language, retriedPayload);
                    if (retryCheck.compliant || retryCheck.arabicCount > mixCheck.arabicCount) {
                      candidatePayload = retriedPayload;
                      mixComplianceWarning = !retryCheck.compliant;
                      console.info(
                        '[study-studio] mixComplianceRetryCompleted:',
                        JSON.stringify({
                          provider,
                          model: usedModel,
                          elapsedMs: retryResult.elapsedMs,
                          sourceCharCount,
                          toolKind: type,
                          compliant: retryCheck.compliant,
                          arabicCount: retryCheck.arabicCount,
                          checkedCount: retryCheck.checkedCount,
                        })
                      );
                    } else {
                      mixComplianceWarning = true;
                    }
                  } catch (retryErr) {
                    mixComplianceWarning = true;
                    console.warn(
                      '[study-studio] mixComplianceRetryFailed:',
                      JSON.stringify({
                        provider,
                        model: usedModel,
                        sourceCharCount,
                        toolKind: type,
                        errorReason: formatFallbackReason(retryErr, retryBudgetMs),
                      })
                    );
                  }
                } else {
                  mixComplianceWarning = true;
                  if (mixCheck.shouldRetry) {
                    console.warn(
                      '[study-studio] mixComplianceRetrySkipped:',
                      JSON.stringify({
                        provider,
                        model: usedModel,
                        sourceCharCount,
                        toolKind: type,
                        reason: 'insufficient-budget',
                      })
                    );
                  }
                }
              }

              validatedPayload = candidatePayload;
              succeededProvider = provider;
              console.info(
                `[study-studio] Generation succeeded with provider "${provider}" (model: ${usedModel}, elapsedMs=${elapsedMs}, sourceCharCount=${sourceCharCount}, toolKind=${type}, mixComplianceWarning=${mixComplianceWarning}).`
              );
              break;
            } catch (err) {
              lastError = err;
              console.error(
                `[study-studio] Provider "${provider}" failed (${formatFallbackReason(err, perModelTimeoutCap)});${fallbackSuffix}`,
                JSON.stringify(
                  buildStudioAiFailureLog({
                    provider,
                    model: lastAttemptedModel,
                    elapsedMs: Date.now() - providerStartedAt,
                    timeoutMs: perModelTimeoutCap,
                    sourceCharCount,
                    toolKind: type,
                    httpStatus: getErrorStatus(err) ?? null,
                    errorReason: formatFallbackReason(err, perModelTimeoutCap),
                  })
                )
              );
              continue;
            }
          }

          const providerConfig =
            provider === 'groq'
              ? {
                  url: GROQ_API_URL,
                  apiKey: process.env.GROQ_API_KEY?.trim() ?? '',
                  keyName: 'GROQ_API_KEY',
                  model: process.env.GROQ_MODEL?.trim() ?? '',
                  modelName: 'GROQ_MODEL',
                }
              : provider === 'openrouter'
                ? {
                    url: OPENROUTER_API_URL,
                    apiKey: process.env.OPENROUTER_API_KEY?.trim() ?? '',
                    keyName: 'OPENROUTER_API_KEY',
                    model: process.env.OPENROUTER_MODEL?.trim() ?? '',
                    modelName: 'OPENROUTER_MODEL',
                  }
                : {
                    url: NVIDIA_API_URL,
                    apiKey: process.env.NVIDIA_API_KEY?.trim() ?? '',
                    keyName: 'NVIDIA_API_KEY',
                    model: process.env.NVIDIA_MODEL?.trim() || DEFAULT_NVIDIA_MODEL,
                    modelName: 'NVIDIA_MODEL',
                  };

          if (!providerConfig.apiKey) {
            console.warn(
              `[study-studio] Skipping provider "${provider}": ${providerConfig.keyName} is not set.`
            );
            continue;
          }
          if (!providerConfig.model) {
            console.warn(
              `[study-studio] Skipping provider "${provider}": ${providerConfig.modelName} is not set.`
            );
            continue;
          }

          anyProviderAttempted = true;
          lastAttemptedProvider = provider;
          lastAttemptedModel = providerConfig.model;
          const result = await tryGenerateWithOpenAICompatible(
            providerConfig.url,
            prompt,
            type,
            providerConfig.apiKey,
            providerConfig.model,
            remainingMs,
            timeouts.externalProviderTimeoutMs,
            timeouts.minAttemptBudgetMs,
            targetCount
          );
          if ('payload' in result) {
            const mixCheck = checkMixCompliance(type, language, result.payload);
            if (mixCheck.applicable && !mixCheck.compliant) {
              mixComplianceWarning = true;
              console.warn(
                '[study-studio] mixComplianceFailed:',
                JSON.stringify({
                  mixComplianceFailed: true,
                  provider,
                  model: providerConfig.model,
                  sourceCharCount,
                  toolKind: type,
                  checkedCount: mixCheck.checkedCount,
                  arabicCount: mixCheck.arabicCount,
                  complianceRatio: mixCheck.complianceRatio,
                  reason: mixCheck.reason ?? 'missing Arabic prose in mix output',
                })
              );
            }
            validatedPayload = result.payload;
            succeededProvider = provider;
            console.info(
              `[study-studio] Generation succeeded with provider "${provider}" (model: ${providerConfig.model}, sourceCharCount=${sourceCharCount}, toolKind=${type}, mixComplianceWarning=${mixComplianceWarning}).`
            );
            break;
          }
          lastError = result.error;
          console.error(
            `[study-studio] Provider "${provider}" (model: ${providerConfig.model}) failed (${result.reason});${fallbackSuffix}`,
            JSON.stringify(
              buildStudioAiFailureLog({
                provider,
                model: providerConfig.model,
                elapsedMs: result.elapsedMs,
                timeoutMs: result.timeoutMs,
                sourceCharCount,
                toolKind: type,
                httpStatus: getErrorStatus(result.error) ?? null,
                errorReason: result.reason,
              })
            )
          );
        }

        if (succeededProvider === null) {
          if (!anyProviderAttempted) {
            res.status(503).json({
              error: 'AI generation is not available because no AI provider API key is configured.',
            });
            return;
          }
          if (lastError instanceof z.ZodError) {
            const summary = lastError.issues
              .slice(0, 3)
              .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
              .join('; ');
            console.error(`[study-studio] AI output schema validation failed: ${summary}`);
            res.status(502).json({
              error: `AI output did not match the expected format (${summary}). Please retry.`,
            });
            return;
          }
          if (lastError instanceof SyntaxError) {
            console.error('[study-studio] AI provider returned invalid JSON:', lastError);
            res.status(502).json({ error: 'AI provider returned invalid JSON output. Please retry.' });
            return;
          }
          throw lastError ?? new Error('All configured AI providers failed.');
        }

        const artifactId = randomUUID();
        const createdAt = new Date().toISOString();
        const payloadJson = JSON.stringify(validatedPayload);

        let responseStatus = 201;
        let responseCached = false;
        let savedId: string = artifactId;
        let savedPayload: unknown = validatedPayload;
        let savedCreatedAt = createdAt;
        let shouldIncrementQuota = true;

        // Persist artifact BEFORE incrementing daily AI quota so failed writes never deduct quota
        if (shouldBypassCache || corruptedCacheFound) {
          const existingRows = await withDbRetry(() =>
            conn.db
              .select({ id: studyArtifacts.id })
              .from(studyArtifacts)
              .where(
                and(
                  eq(studyArtifacts.sourceId, sourceId),
                  eq(studyArtifacts.type, type),
                  eq(studyArtifacts.language, language)
                )
              )
              .limit(1)
          );

          if (existingRows.length > 0) {
            savedId = existingRows[0].id;
            await withDbRetry(() =>
              conn.db
                .update(studyArtifacts)
                .set({
                  payloadJson,
                  createdAt,
                })
                .where(and(eq(studyArtifacts.id, savedId), eq(studyArtifacts.sourceId, sourceId)))
            );
            responseStatus = 200;
            responseCached = false;
          } else {
            await withDbRetry(() =>
              conn.db
                .insert(studyArtifacts)
                .values({
                  id: artifactId,
                  sourceId,
                  type,
                  language,
                  payloadJson,
                  createdAt,
                })
                .onConflictDoNothing()
            );
            const storedRows = await withDbRetry(() =>
              conn.db
                .select({
                  id: studyArtifacts.id,
                  payloadJson: studyArtifacts.payloadJson,
                  createdAt: studyArtifacts.createdAt,
                })
                .from(studyArtifacts)
                .where(
                  and(
                    eq(studyArtifacts.sourceId, sourceId),
                    eq(studyArtifacts.type, type),
                    eq(studyArtifacts.language, language)
                  )
                )
                .limit(1)
            );
            const stored = storedRows[0];
            if (stored) {
              savedId = stored.id;
              savedCreatedAt = stored.createdAt;
              if (stored.id !== artifactId) {
                await withDbRetry(() =>
                  conn.db
                    .update(studyArtifacts)
                    .set({ payloadJson, createdAt })
                    .where(and(eq(studyArtifacts.id, stored.id), eq(studyArtifacts.sourceId, sourceId)))
                );
                savedCreatedAt = createdAt;
                responseStatus = 200;
              }
            }
          }
        } else {
          await withDbRetry(() =>
            conn.db
              .insert(studyArtifacts)
              .values({
                id: artifactId,
                sourceId,
                type,
                language,
                payloadJson,
                createdAt,
              })
              .onConflictDoNothing()
          );

          // Re-read in case of concurrent generation for the same (sourceId, type, language)
          const storedRows = await withDbRetry(() =>
            conn.db
              .select({
                id: studyArtifacts.id,
                payloadJson: studyArtifacts.payloadJson,
                createdAt: studyArtifacts.createdAt,
              })
              .from(studyArtifacts)
              .where(
                and(
                  eq(studyArtifacts.sourceId, sourceId),
                  eq(studyArtifacts.type, type),
                  eq(studyArtifacts.language, language)
                )
              )
              .limit(1)
          );

          const stored = storedRows[0];
          if (stored && stored.id !== artifactId) {
            const parsedStored = safeParseCachedPayload(stored.payloadJson);
            responseStatus = 200;
            responseCached = parsedStored !== null;
            savedId = stored.id;
            savedPayload = parsedStored ?? validatedPayload;
            savedCreatedAt = stored.createdAt;
            shouldIncrementQuota = false;
          }
        }

        // Increment daily AI counter atomically after saving the artifact (Africa/Algiers date boundary)
        let updatedQuota = initialQuota;
        if (shouldIncrementQuota) {
          const today = getAlgiersDateString(nowProvider());
          const updatedUsers = await withDbRetry(() =>
            conn.db
              .update(users)
              .set({
                dailyAiCount: sql<number>`CASE WHEN ${users.dailyAiDate} = ${today} THEN ${users.dailyAiCount} + 1 ELSE 1 END`,
                dailyAiDate: today,
                updatedAt: createdAt,
              })
              .where(eq(users.id, userId))
              .returning({
                dailyAiCount: users.dailyAiCount,
                dailyAiDate: users.dailyAiDate,
              })
          );
          const updatedRow = updatedUsers[0];
          updatedQuota = computeUserQuota(
            {
              role: dbUser.role,
              plan: dbUser.plan,
              planTier: dbUser.planTier,
              proExpiresAt: dbUser.proExpiresAt,
              proActivatedAt: dbUser.proActivatedAt,
              dailyAiCount: updatedRow
                ? Number(updatedRow.dailyAiCount ?? 0)
                : dbUser.dailyAiDate === today
                  ? Number(dbUser.dailyAiCount ?? 0) + 1
                  : 1,
              dailyAiDate: updatedRow?.dailyAiDate ?? today,
            },
            nowProvider()
          );
        }

        if (mixComplianceWarning) {
          res.setHeader('X-Study-Studio-Mix-Warning', 'missing-arabic-prose');
        }
        res.status(responseStatus).json({
          cached: responseCached,
          id: savedId,
          sourceId,
          type,
          language,
          explanationLang: language,
          payload: savedPayload,
          createdAt: savedCreatedAt,
          usage: updatedQuota,
        });
      } catch (err) {
        console.error(
          `[study-studio generate error] provider=${lastAttemptedProvider ?? 'none'} model=${lastAttemptedModel ?? 'none'}:`,
          err
        );
        const classified = classifyGenerationError(err, {
          provider: lastAttemptedProvider,
          model: lastAttemptedModel,
        });
        res.status(classified.status).json({ error: classified.message });
      }
    }
  );

  // DELETE /api/studio/sources/:id
  router.delete('/sources/:id', async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.currentUser!.id;
      const sourceId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!sourceId) {
        res.status(400).json({ error: 'Invalid source ID.' });
        return;
      }

      const existing = await conn.db
        .select({ id: studySources.id })
        .from(studySources)
        .where(and(eq(studySources.id, sourceId), eq(studySources.userId, userId)))
        .limit(1);

      if (existing.length === 0) {
        res.status(404).json({ error: 'Study source not found.' });
        return;
      }

      await conn.db.delete(studyArtifacts).where(eq(studyArtifacts.sourceId, sourceId));
      await conn.db
        .delete(studySources)
        .where(and(eq(studySources.id, sourceId), eq(studySources.userId, userId)));

      res.json({ ok: true, id: sourceId });
    } catch (err) {
      console.error('[study-studio] Failed to delete study source:', err);
      res.status(500).json({ error: 'Failed to delete study source.' });
    }
  });

  return router;
}
