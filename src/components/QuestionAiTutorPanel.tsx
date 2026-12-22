import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, CheckCircle2, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { Button } from './ui/button';
import { RichMathText } from './RichMathText';
import { useI18n } from '../i18n/I18nContext';
import { ApiClientError, solveQuestionWithAi, type AiSolveResponse } from '../lib/api';

interface QuestionAiTutorPanelProps {
  questionId: string;
  questionLanguage: 'fr' | 'ar';
  hasOfficialCorrige?: boolean;
  initialAiSolution?: string | null;
  initialAiSolutionUpdatedAt?: string | null;
  studentAttemptText?: string;
  studentAttemptImageDataUrl?: string | null;
  allowAttemptEvaluation?: boolean;
  compact?: boolean;
  triggerSolveNonce?: number;
  onSolutionLoaded?: (result: AiSolveResponse) => void;
}

export function QuestionAiTutorPanel({
  questionId,
  questionLanguage,
  hasOfficialCorrige = false,
  initialAiSolution = null,
  initialAiSolutionUpdatedAt = null,
  studentAttemptText = '',
  studentAttemptImageDataUrl = null,
  allowAttemptEvaluation = true,
  compact = false,
  triggerSolveNonce = 0,
  onSolutionLoaded,
}: QuestionAiTutorPanelProps) {
  const { t } = useI18n();
  const [canonicalResult, setCanonicalResult] = useState<{
    solution: string;
    cached: boolean;
    updatedAt: string | null;
    groundedResourcesCount?: number;
    groundedDocumentsCount?: number;
    groundedExamplesCount?: number;
  } | null>(() =>
    initialAiSolution && initialAiSolution.trim().length > 0
      ? {
          solution: initialAiSolution,
          cached: true,
          updatedAt: initialAiSolutionUpdatedAt ?? null,
        }
      : null
  );

  const [attemptEvaluation, setAttemptEvaluation] = useState<AiSolveResponse | null>(null);
  const [loadingCanonical, setLoadingCanonical] = useState(false);
  const [loadingAttemptEval, setLoadingAttemptEval] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastFailedMode, setLastFailedMode] = useState<'canonical' | 'attempt' | null>(null);
  const lastHandledNonceRef = useRef<number>(triggerSolveNonce);

  useEffect(() => {
    setCanonicalResult(
      initialAiSolution && initialAiSolution.trim().length > 0
        ? {
            solution: initialAiSolution,
            cached: true,
            updatedAt: initialAiSolutionUpdatedAt ?? null,
          }
        : null
    );
    setAttemptEvaluation(null);
    setErrorMsg(null);
    setLastFailedMode(null);
  }, [questionId, initialAiSolution, initialAiSolutionUpdatedAt]);

  const requestAiSolve = useCallback(
    async (mode: 'canonical' | 'attempt') => {
      setErrorMsg(null);
      setLastFailedMode(null);

      if (mode === 'attempt') {
        const trimmedAttempt = studentAttemptText.trim();
        const trimmedImage = studentAttemptImageDataUrl?.trim() || null;
        if (!trimmedAttempt && !trimmedImage) {
          setErrorMsg(t('practice.aiTutorAttemptRequired'));
          return;
        }
        setLoadingAttemptEval(true);
        try {
          const res = await solveQuestionWithAi(questionId, {
            studentAttempt: trimmedAttempt || null,
            studentAttemptImageDataUrl: trimmedImage,
          });
          setAttemptEvaluation(res);
        } catch (err) {
          setLastFailedMode('attempt');
          setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
        } finally {
          setLoadingAttemptEval(false);
        }
        return;
      }

      setLoadingCanonical(true);
      try {
        const res = await solveQuestionWithAi(questionId, {});
        setCanonicalResult({
          solution: res.solution,
          cached: res.cached,
          updatedAt: res.updatedAt,
          groundedResourcesCount: res.groundedResourcesCount,
          groundedDocumentsCount: res.groundedDocumentsCount,
          groundedExamplesCount: res.groundedExamplesCount,
        });
        onSolutionLoaded?.(res);
      } catch (err) {
        setLastFailedMode('canonical');
        setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
      } finally {
        setLoadingCanonical(false);
      }
    },
    [onSolutionLoaded, questionId, studentAttemptImageDataUrl, studentAttemptText, t]
  );

  useEffect(() => {
    if (
      triggerSolveNonce > 0 &&
      triggerSolveNonce !== lastHandledNonceRef.current
    ) {
      lastHandledNonceRef.current = triggerSolveNonce;
      if (!canonicalResult && !loadingCanonical) {
        void requestAiSolve('canonical');
      }
    }
  }, [canonicalResult, loadingCanonical, requestAiSolve, triggerSolveNonce]);

  const trimmedAttempt = studentAttemptText.trim();
  const hasAnyAttempt = Boolean(trimmedAttempt || studentAttemptImageDataUrl);

  return (
    <div
      data-testid={`ai-tutor-panel-${questionId}`}
      className={`rounded-xl border border-[var(--ph-primary)]/30 bg-[var(--ph-primary-soft)]/35 ${
        compact ? 'p-3.5 space-y-3' : 'p-4 space-y-3.5'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ph-primary)]">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>{t('practice.aiTutorTitle')}</span>
            </span>
            {!hasOfficialCorrige ? (
              <span
                data-testid="sans-corrige-badge"
                className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] text-[11px] font-semibold"
              >
                {t('practice.sansCorrigeBadge')}
              </span>
            ) : null}
          </div>
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('practice.aiTutorCourseGroundedNote')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!canonicalResult ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid={`ai-solve-btn-${questionId}`}
              disabled={loadingCanonical || loadingAttemptEval}
              onClick={() => void requestAiSolve('canonical')}
            >
              {loadingCanonical ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <BookOpen className="w-3.5 h-3.5" />
              )}
              <span>
                {loadingCanonical ? t('practice.aiTutorSolvingBtn') : t('practice.aiTutorSolveBtn')}
              </span>
            </Button>
          ) : null}

          {allowAttemptEvaluation ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid={`ai-grade-attempt-btn-${questionId}`}
              disabled={loadingCanonical || loadingAttemptEval || !hasAnyAttempt}
              title={!hasAnyAttempt ? t('practice.aiTutorAttemptRequired') : undefined}
              onClick={() => void requestAiSolve('attempt')}
            >
              {loadingAttemptEval ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {loadingAttemptEval
                  ? t('practice.aiTutorGradingBtn')
                  : t('practice.aiTutorGradeAttemptBtn')}
              </span>
            </Button>
          ) : null}
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-3 py-2.5 text-xs text-[var(--ph-danger)] flex flex-wrap items-center justify-between gap-2"
        >
          <span>{errorMsg}</span>
          {lastFailedMode ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loadingCanonical || loadingAttemptEval}
              onClick={() => void requestAiSolve(lastFailedMode)}
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t('practice.aiTutorRetryBtn')}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {canonicalResult ? (
        <div
          data-testid={`ai-canonical-solution-${questionId}`}
          className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)] pb-2">
            <span className="font-semibold text-[var(--ph-primary)]">
              {canonicalResult.cached
                ? t('practice.aiTutorCachedLabel')
                : t('practice.aiTutorFreshLabel')}
            </span>
            {canonicalResult.groundedResourcesCount !== undefined ? (
              <span className="font-mono-tabular">
                {t('practice.aiTutorGroundedStats', {
                  resources: canonicalResult.groundedResourcesCount,
                  documents: canonicalResult.groundedDocumentsCount ?? 0,
                  examples: canonicalResult.groundedExamplesCount ?? 0,
                })}
              </span>
            ) : null}
          </div>
          <RichMathText
            content={canonicalResult.solution}
            dir={questionLanguage === 'ar' ? 'rtl' : 'ltr'}
            className="text-sm"
          />
        </div>
      ) : null}

      {attemptEvaluation ? (
        <div
          data-testid={`ai-attempt-evaluation-${questionId}`}
          className="rounded-lg border border-[var(--ph-accent)]/40 bg-[var(--ph-surface)] p-4 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ph-accent)] border-b border-[var(--ph-border)] pb-1.5">
            <span className="font-semibold">{t('practice.aiTutorAttemptEvaluationTitle')}</span>
            <span className="font-mono-tabular">
              {t('practice.aiTutorGroundedStats', {
                resources: attemptEvaluation.groundedResourcesCount,
                documents: attemptEvaluation.groundedDocumentsCount,
                examples: attemptEvaluation.groundedExamplesCount,
              })}
            </span>
          </div>
          <RichMathText
            content={attemptEvaluation.solution}
            dir={questionLanguage === 'ar' ? 'rtl' : 'ltr'}
            className="text-sm"
          />
        </div>
      ) : null}
    </div>
  );
}
