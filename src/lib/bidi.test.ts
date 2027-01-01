import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTextDirection, hasArabicText, splitBidiRuns } from './bidi';

test('bidi: pure French/Latin stems, formulas, Greek letters, and units stay strictly LTR', () => {
  const frenchStem = 'Quelles sont les propriétés des glucides (C1–C5) ?';
  assert.equal(hasArabicText(frenchStem), false);
  assert.equal(detectTextDirection(frenchStem), 'ltr');
  assert.deepEqual(splitBidiRuns(frenchStem), [{ text: frenchStem, isolateLtr: false }]);

  const optionGreek = 'Liaison α(1→4) et anomérie β en représentation de Haworth';
  assert.equal(detectTextDirection(optionGreek), 'ltr');

  const optionUnits = 'Taille du fichier : 12.5 Mo / MB (PH-1042)';
  assert.equal(detectTextDirection(optionUnits), 'ltr');
});

test('bidi: pure Arabic text returns RTL without spurious LTR runs', () => {
  const arabic = 'السكريات الأحادية هي أبسط الكربوهيدرات في الطبيعة.';
  assert.equal(hasArabicText(arabic), true);
  assert.equal(detectTextDirection(arabic), 'rtl');
  assert.deepEqual(splitBidiRuns(arabic), [{ text: arabic, isolateLtr: false }]);
});

test('bidi: Mix Arabic explanation heavily loaded with Latin scientific terms stays RTL and isolates LTR runs', () => {
  const mix = 'الـ glucose يتكون من 6 atomes de carbone (aldose / C6H12O6) في شكل Haworth.';
  assert.equal(hasArabicText(mix), true);
  assert.equal(detectTextDirection(mix), 'rtl');

  const runs = splitBidiRuns(mix);
  // Reconstructing the runs must preserve the exact original string character-for-character
  assert.equal(runs.map((r) => r.text).join(''), mix);

  const isolated = runs.filter((r) => r.isolateLtr).map((r) => r.text);
  assert.ok(isolated.includes('glucose'), `Expected "glucose" to be isolated, got: ${JSON.stringify(isolated)}`);
  assert.ok(
    isolated.some((t) => t.includes('C6H12O6') && t.includes('aldose')),
    `Expected formula/aldose to be isolated, got: ${JSON.stringify(isolated)}`
  );
  assert.ok(isolated.includes('Haworth'), `Expected "Haworth" to be isolated, got: ${JSON.stringify(isolated)}`);
  // Trailing period should remain in RTL flow, not inside the isolated "Haworth" run
  assert.equal(runs[runs.length - 1].isolateLtr, false);
  assert.equal(runs[runs.length - 1].text, '.');
});

test('bidi: isolates codes (PH-XXXX), carbon ranges (C1–C5), and units (Mo/MB) and stays safe against HTML strings', () => {
  const codeLine = 'الرمز PH-2048 للسلسلة C1–C5 بحجم 4.2 Mo.';
  assert.equal(detectTextDirection(codeLine), 'rtl');
  const runs = splitBidiRuns(codeLine);
  assert.equal(runs.map((r) => r.text).join(''), codeLine);
  const isolated = runs.filter((r) => r.isolateLtr).map((r) => r.text);
  assert.ok(isolated.some((t) => t.includes('PH-2048')));
  assert.ok(isolated.some((t) => t.includes('C1–C5')));
  assert.ok(isolated.some((t) => t.includes('Mo')));

  const untrusted = '<script>alert(1)</script> مرحبا';
  const safeRuns = splitBidiRuns(untrusted);
  assert.equal(safeRuns.map((r) => r.text).join(''), untrusted);
  assert.equal(detectTextDirection('', 'ltr'), 'ltr');
  assert.equal(detectTextDirection('   ', 'rtl'), 'rtl');
});
