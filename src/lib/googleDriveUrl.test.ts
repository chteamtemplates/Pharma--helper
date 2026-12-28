import assert from 'node:assert/strict';
import test from 'node:test';
import { parseGoogleDriveUrl } from './googleDriveUrl';

const SAMPLE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz_12345';

test('parseGoogleDriveUrl normalizes /file/d/<ID>/view URLs', () => {
  const result = parseGoogleDriveUrl(
    `https://drive.google.com/file/d/${SAMPLE_ID}/view?usp=sharing`
  );
  assert.deepEqual(result, {
    driveFileId: SAMPLE_ID,
    viewUrl: `https://drive.google.com/file/d/${SAMPLE_ID}/view`,
    previewUrl: `https://drive.google.com/file/d/${SAMPLE_ID}/preview`,
    downloadUrl: `https://drive.google.com/uc?export=download&id=${SAMPLE_ID}`,
  });
});

test('parseGoogleDriveUrl normalizes /file/d/<ID>/preview URLs', () => {
  const result = parseGoogleDriveUrl(
    `https://drive.google.com/file/d/${SAMPLE_ID}/preview`
  );
  assert.equal(result.driveFileId, SAMPLE_ID);
  assert.equal(result.previewUrl, `https://drive.google.com/file/d/${SAMPLE_ID}/preview`);
  assert.equal(result.downloadUrl, `https://drive.google.com/uc?export=download&id=${SAMPLE_ID}`);
});

test('parseGoogleDriveUrl normalizes /open?id=<ID> and /uc?id=<ID> URLs', () => {
  const openRes = parseGoogleDriveUrl(`https://drive.google.com/open?id=${SAMPLE_ID}`);
  assert.equal(openRes.driveFileId, SAMPLE_ID);
  assert.equal(openRes.viewUrl, `https://drive.google.com/file/d/${SAMPLE_ID}/view`);

  const ucRes = parseGoogleDriveUrl(
    `https://drive.google.com/uc?export=download&id=${SAMPLE_ID}`
  );
  assert.equal(ucRes.driveFileId, SAMPLE_ID);
  assert.equal(ucRes.downloadUrl, `https://drive.google.com/uc?export=download&id=${SAMPLE_ID}`);
});

test('parseGoogleDriveUrl falls back safely for non-Drive https links and ignores spoofed hosts', () => {
  const external = parseGoogleDriveUrl('https://example.edu/files/cours1.pdf');
  assert.deepEqual(external, {
    driveFileId: null,
    viewUrl: 'https://example.edu/files/cours1.pdf',
    previewUrl: null,
    downloadUrl: null,
  });

  const spoofed = parseGoogleDriveUrl(
    `https://evil-drive.google.com/file/d/${SAMPLE_ID}/view`
  );
  assert.equal(spoofed.driveFileId, null);
  assert.equal(spoofed.previewUrl, null);
  assert.equal(spoofed.downloadUrl, null);
});

test('parseGoogleDriveUrl rejects javascript:, data:, file:, empty, and malformed URLs', () => {
  for (const bad of [
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:void(0)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'not-a-url',
  ]) {
    assert.throws(() => parseGoogleDriveUrl(bad), `Expected rejection for: ${bad}`);
  }
});
