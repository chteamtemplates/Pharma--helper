import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractErrorQuestionIds,
  formatSessionDuration,
  normalizeMathMarkdown,
} from './mathMarkdownNormalizer';
import { filterStudentFacingCurriculumNote } from './curriculumDisplay';

test('Phase 9.9 filterStudentFacingCurriculumNote strips internal curation logs while preserving real summaries', () => {
  assert.equal(filterStudentFacingCurriculumNote('Fixed casing and accents.'), '');
  assert.equal(
    filterStudentFacingCurriculumNote('34 extracted raw chapters -> 26 curated chapters across 6 Promos (306 Drive files preserved).'),
    ''
  );
  assert.equal(
    filterStudentFacingCurriculumNote('Étude des équilibres acido-basiques en solution aqueuse.'),
    'Étude des équilibres acido-basiques en solution aqueuse.'
  );
});

test('Phase 9.9 normalizeMathMarkdown wraps bare Analytical Chemistry LaTeX formulas cleanly', () => {
  const cachedSolution = [
    'L’équilibre est :',
    '\\text{Acide}_1 \\rightleftharpoons \\text{Base}_1 + \\text{H}^+',
    'Avec constante :',
    'K = \\frac{[\\text{Base}_1][\\text{Acide}_2]}{[\\text{Acide}_1][\\text{Base}_2]}',
    'On en déduit K = 10^{\\text{pK}_{a2}-\\text{pK}_{a1}} selon \\text{pK}_a.',
  ].join('\n');

  const out = normalizeMathMarkdown(cachedSolution);

  // Standalone formula lines wrapped in display math $$...$$
  assert.ok(
    out.includes('$$\\text{Acide}_1 \\rightleftharpoons \\text{Base}_1 + \\text{H}^+$$'),
    `Expected display equilibrium formula, got:\n${out}`
  );
  assert.ok(
    out.includes('$$K = \\frac{[\\text{Base}_1][\\text{Acide}_2]}{[\\text{Acide}_1][\\text{Base}_2]}$$'),
    `Expected display K fraction formula, got:\n${out}`
  );
  // Mixed prose line wraps inline bare formulas without breaking French prose
  assert.ok(
    out.includes('$K = 10^{\\text{pK}_{a2}-\\text{pK}_{a1}}$'),
    `Expected inline power expression wrapped, got:\n${out}`
  );
  assert.ok(
    out.includes('$\\text{pK}_a$'),
    `Expected inline \\text{pK}_a wrapped, got:\n${out}`
  );
});

test('Phase 9.9 normalizeMathMarkdown converts \\(...\\) / \\[...\\], preserves existing $...$/$$...$$/code, and guards against Setext --- headings', () => {
  const raw = [
    'Voici une formule inline \\(E = mc^2\\) et bloc :',
    '\\[pH = pK_a + \\log\\frac{[A^-]}{[HA]}\\]',
    'Déjà encadré : $\\frac{1}{2}$ et ```latex\n\\text{KeepMeRaw}\n```',
    'Titre ou phrase collée',
    '---',
    'Suite du texte.',
  ].join('\n');

  const out = normalizeMathMarkdown(raw);

  assert.ok(out.includes('$E = mc^2$'));
  assert.ok(out.includes('$$pH = pK_a + \\log\\frac{[A^-]}{[HA]}$$'));
  // Already-delimited $...$ is untouched (not double-wrapped as $$...$$)
  assert.ok(out.includes('$\\frac{1}{2}$'));
  assert.equal(out.includes('$$\\frac{1}{2}$$'), false);
  // Fenced code stays untouched
  assert.ok(out.includes('```latex\n\\text{KeepMeRaw}\n```'));
  // "---" preceded by non-empty text gets a blank line inserted so it renders as <hr> not <h2>
  assert.ok(out.includes('Titre ou phrase collée\n\n---'));
});

test('Phase 9.9 formatSessionDuration and extractErrorQuestionIds work accurately', () => {
  assert.equal(formatSessionDuration(0), '00:00');
  assert.equal(formatSessionDuration(65), '01:05');
  assert.equal(formatSessionDuration(3661), '01:01:01');

  const errorIds = extractErrorQuestionIds([
    { question: { id: 'q1' }, answeredAt: '2026-01-01T00:00:00Z', isCorrect: true, earnedScore: 1 },
    { question: { id: 'q2' }, answeredAt: '2026-01-01T00:01:00Z', isCorrect: false, earnedScore: 0 },
    { question: { id: 'q3' }, answeredAt: '2026-01-01T00:02:00Z', isCorrect: false, earnedScore: 0.5 },
    { question: { id: 'q4' }, answeredAt: null, isCorrect: false, earnedScore: 0 },
    { question: { id: 'q2' }, answeredAt: '2026-01-01T00:03:00Z', isCorrect: false, earnedScore: 0 },
  ]);
  assert.deepEqual(errorIds, ['q2', 'q3']);
});

test('Phase 9.9 FR and AR i18n dictionaries maintain 100% key parity including new practice UI keys', () => {
  const fr = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')
  ) as Record<string, unknown>;
  const ar = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')
  ) as Record<string, unknown>;

  function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
    const out: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out.push(...collectKeys(v as Record<string, unknown>, fullKey));
      } else {
        out.push(fullKey);
      }
    }
    return out.sort();
  }

  const frKeys = collectKeys(fr);
  const arKeys = collectKeys(ar);
  assert.deepEqual(frKeys, arKeys);

  // Spot check Phase 9.9 keys
  const frKeySet = new Set(frKeys);
  for (const requiredKey of [
    'common.close',
    'practice.chemToolbarLabel',
    'practice.paperModeBtn',
    'practice.sketchPadBtn',
    'practice.courseBtn',
    'practice.quickFavori',
    'practice.quickNote',
    'practice.quickSignaler',
    'practice.quickIndice',
    'practice.floatingChatAiBtn',
    'practice.cumulativeDuration',
    'practice.recapStatsBtn',
    'practice.recapReplayQuizBtn',
    'practice.recapReplayErrorsBtn',
    'practice.recapErrorCardsTitle',
  ]) {
    assert.ok(frKeySet.has(requiredKey), `Missing i18n key: ${requiredKey}`);
  }
});
