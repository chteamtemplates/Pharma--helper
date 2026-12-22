import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAllowedGoogleRedirectHost,
  isValidStudyYear,
  validateGoogleDriveFolderUrl,
} from './driveYearLinks.ts';

test('accepts valid global and user-indexed Google Drive folder URLs', () => {
  const res1 = validateGoogleDriveFolderUrl(
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'
  );
  assert.equal(res1.valid, true);
  assert.equal(res1.folderId, '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(
    res1.normalizedUrl,
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz'
  );

  const res2 = validateGoogleDriveFolderUrl(
    'https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing'
  );
  assert.equal(res2.valid, true);
  assert.equal(
    res2.normalizedUrl,
    'https://drive.google.com/drive/u/0/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing'
  );
});

test('preserves resourcekey and strips fragments or unknown tracking params', () => {
  const res = validateGoogleDriveFolderUrl(
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz/?resourcekey=0-xyz123&foo=bar#section'
  );
  assert.equal(res.valid, true);
  assert.equal(
    res.normalizedUrl,
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?resourcekey=0-xyz123'
  );
});

test('rejects file links, docs links, and non-folder Drive URLs', () => {
  assert.equal(
    validateGoogleDriveFolderUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view')
      .errorCode,
    'NOT_A_FOLDER_URL'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('https://drive.google.com/drive/my-drive').errorCode,
    'NOT_A_FOLDER_URL'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQr/edit')
      .errorCode,
    'UNSUPPORTED_HOST'
  );
});

test('rejects unsafe schemes, embedded credentials, non-Drive hosts, and short IDs', () => {
  assert.equal(
    validateGoogleDriveFolderUrl('http://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr')
      .errorCode,
    'UNSAFE_SCHEME'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('javascript:alert(1)').errorCode,
    'UNSAFE_SCHEME'
  );
  assert.equal(
    validateGoogleDriveFolderUrl(
      'https://user:pass@drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQr'
    ).errorCode,
    'EMBEDDED_CREDENTIALS'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('https://127.0.0.1/drive/folders/1AbCdEfGhIjKlMnOpQr')
      .errorCode,
    'UNSUPPORTED_HOST'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('https://evil.example/drive/folders/1AbCdEfGhIjKlMnOpQr')
      .errorCode,
    'UNSUPPORTED_HOST'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('https://drive.google.com/drive/folders/short').errorCode,
    'INVALID_FOLDER_ID'
  );
  assert.equal(
    validateGoogleDriveFolderUrl('not a url').errorCode,
    'INVALID_URL'
  );
});

test('study year and redirect host helpers enforce strict bounds', () => {
  assert.equal(isValidStudyYear(1), true);
  assert.equal(isValidStudyYear(6), true);
  assert.equal(isValidStudyYear(0), false);
  assert.equal(isValidStudyYear(7), false);
  assert.equal(isValidStudyYear(2.5), false);

  assert.equal(isAllowedGoogleRedirectHost('drive.google.com'), true);
  assert.equal(isAllowedGoogleRedirectHost('accounts.google.com'), true);
  assert.equal(isAllowedGoogleRedirectHost('evil.com'), false);
  assert.equal(isAllowedGoogleRedirectHost('169.254.169.254'), false);
});
