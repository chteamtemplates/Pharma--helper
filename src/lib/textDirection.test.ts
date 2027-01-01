import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTextDirection, hasArabicText } from './textDirection';

test('hasArabicText and detectTextDirection keep French/Latin LTR and Arabic/Mix RTL', () => {
  assert.equal(hasArabicText("Quelles sont les propriétés de l'ATP ?"), false);
  assert.equal(detectTextDirection("Quelles sont les propriétés de l'ATP ?"), 'ltr');
  assert.equal(detectTextDirection('pH = pKa + log([A-]/[HA])'), 'ltr');

  assert.equal(hasArabicText('الـ ATP هو مصدر الطاقة الأساسي في الخلية.'), true);
  assert.equal(detectTextDirection('الـ ATP هو مصدر الطاقة الأساسي في الخلية.'), 'rtl');
  assert.equal(detectTextDirection('هذا التفاعل يتم عبر l’enzyme hexokinase.'), 'rtl');

  assert.equal(detectTextDirection(''), 'ltr');
  assert.equal(detectTextDirection('   ', 'rtl'), 'rtl');
  assert.equal(detectTextDirection(null, 'rtl'), 'rtl');
});
