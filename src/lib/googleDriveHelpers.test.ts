import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDriveListQuery,
  classifyDriveMimeType,
  DRIVE_DOC_MIME,
  DRIVE_FOLDER_MIME,
  DRIVE_SHEET_MIME,
  DRIVE_SLIDE_MIME,
  escapeDriveQueryTerm,
  formatDriveBytes,
  getWorkspaceExportMime,
  GOOGLE_DRIVE_SCOPES,
  isDriveTextEditable,
  isDriveTextReadable,
  sanitizeFolderId,
} from './googleDriveHelpers.ts';

describe('Google Drive Helpers', () => {
  it('registers all 13 requested Google Drive scopes', () => {
    assert.equal(GOOGLE_DRIVE_SCOPES.length, 13);
    assert.ok(GOOGLE_DRIVE_SCOPES.includes('https://www.googleapis.com/auth/drive'));
    assert.ok(GOOGLE_DRIVE_SCOPES.includes('https://www.googleapis.com/auth/drive.file'));
    assert.ok(GOOGLE_DRIVE_SCOPES.includes('https://www.googleapis.com/auth/drive.activity'));
    assert.ok(GOOGLE_DRIVE_SCOPES.includes('https://www.googleapis.com/auth/drive.readonly'));
  });

  it('escapes quotes and backslashes in Drive search queries', () => {
    assert.equal(escapeDriveQueryTerm("Cours d'immuno\\2025"), "Cours d\\'immuno\\\\2025");
  });

  it('sanitizes invalid folder IDs back to root', () => {
    assert.equal(sanitizeFolderId('root'), 'root');
    assert.equal(sanitizeFolderId('1AbC_dEf-90'), '1AbC_dEf-90');
    assert.equal(sanitizeFolderId("bad'id"), 'root');
    assert.equal(sanitizeFolderId(''), 'root');
  });

  it('builds valid queries for sections, folders, search, and MIME filters', () => {
    assert.equal(
      buildDriveListQuery({ section: 'my-drive', folderId: 'folder123' }),
      "trashed = false and 'folder123' in parents"
    );
    assert.equal(
      buildDriveListQuery({ section: 'my-drive', folderId: 'folder123', searchText: "galen'ic" }),
      "trashed = false and name contains 'galen\\'ic'"
    );
    assert.equal(
      buildDriveListQuery({ section: 'starred', typeFilter: 'pdf' }),
      "trashed = false and starred = true and mimeType = 'application/pdf'"
    );
    assert.equal(
      buildDriveListQuery({ section: 'shared', typeFilter: 'folder' }),
      `trashed = false and sharedWithMe = true and mimeType = '${DRIVE_FOLDER_MIME}'`
    );
    assert.equal(buildDriveListQuery({ section: 'trash' }), 'trashed = true');
  });

  it('classifies Drive MIME types and export formats accurately', () => {
    assert.equal(classifyDriveMimeType(DRIVE_FOLDER_MIME), 'folder');
    assert.equal(classifyDriveMimeType('application/pdf'), 'pdf');
    assert.equal(classifyDriveMimeType(DRIVE_DOC_MIME), 'doc');
    assert.equal(classifyDriveMimeType(DRIVE_SHEET_MIME), 'sheet');
    assert.equal(classifyDriveMimeType(DRIVE_SLIDE_MIME), 'slide');
    assert.equal(classifyDriveMimeType('text/markdown'), 'text');
    assert.equal(classifyDriveMimeType('image/png'), 'image');

    assert.equal(isDriveTextReadable(DRIVE_DOC_MIME), true);
    assert.equal(isDriveTextReadable('application/pdf'), false);
    assert.equal(isDriveTextEditable('text/markdown'), true);
    assert.equal(isDriveTextEditable(DRIVE_DOC_MIME), false);

    assert.deepEqual(getWorkspaceExportMime(DRIVE_DOC_MIME, 'preview'), {
      exportMime: 'text/plain',
      extension: '.txt',
    });
    assert.deepEqual(getWorkspaceExportMime(DRIVE_DOC_MIME, 'download'), {
      exportMime: 'application/pdf',
      extension: '.pdf',
    });
    assert.deepEqual(getWorkspaceExportMime(DRIVE_SHEET_MIME, 'download'), {
      exportMime: 'text/csv',
      extension: '.csv',
    });
    assert.equal(getWorkspaceExportMime('application/pdf', 'download'), null);
  });

  it('formats byte sizes in French and Arabic', () => {
    assert.equal(formatDriveBytes(undefined, 'fr'), '—');
    assert.equal(formatDriveBytes(0, 'fr'), '0 o');
    assert.equal(formatDriveBytes(2048, 'fr'), '2.00 Ko');
    assert.equal(formatDriveBytes(15 * 1024 * 1024, 'fr'), '15.0 Mo');
    assert.equal(formatDriveBytes(1024, 'ar'), '1.00 ك.ب');
  });
});
